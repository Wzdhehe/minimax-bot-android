# SPDX-License-Identifier: AGPL-3.0-only
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

import device as d
import gate
import timeline


def ps(guest=99001):
    return f'PID UID NAME\n100 10100 {d.PKG}\n111 {guest} {d.PKG}:mbot_runtime\n'


def logs(names):
    return '\n'.join(f'{100+i}.000 100 88 I MiniMaxBotRuntime: {event}' for i, event in enumerate(names))


class Device(unittest.TestCase):
    def test_identity(self):
        self.assertEqual(d.identities(ps())['guest'], (111, 99001))
        for bad in [ps(10100), ps(11000), ps(199001), ps()+ps(), '', ps()+f'112 99001 {d.PKG}:sqlite_backup']:
            with self.assertRaises(ValueError):
                d.identities(bad)

    def test_boot(self):
        log = logs(d.START)
        self.assertEqual(d.milestones(log, '', 99.5)['bot_ready'], 3500)
        self.assertIsNone(d.milestones(log, '', 101))
        self.assertIsNone(d.milestones(logs(d.START[::-1]), '', 90))
        self.assertNotIn('private', json.dumps(d.milestones(log, logs(['private']), 90)))
        with self.assertRaises(RuntimeError):
            d.milestones(logs(d.START+['bot_runtime_exited']), '', 90)
        with self.assertRaises(ValueError):
            d.milestones(log + '\n' + log, '', 90)

    def test_no_adb_on_cert_mismatch(self):
        args = SimpleNamespace(sdk=None, apk=None, certificate_sha256='a'*64)
        with patch.object(d, 'apk_gate', return_value=('b'*64, 'digest')), patch.dict(d.runner, device=None):
            with self.assertRaisesRegex(ValueError, 'wrong_certificate'):
                d.Phone(args)

    def test_hot_relaunch_rejected(self):
        phone = d.Phone.__new__(d.Phone)
        phone.ids = unittest.mock.Mock(side_effect=[d.identities(ps()), d.identities(ps(99002))])
        phone.shell = unittest.mock.Mock(side_effect=['', '999.2', 'Status: ok'])
        with patch.object(d.time, 'sleep'), self.assertRaisesRegex(ValueError, 'hot_process_changed'):
            phone.launch(False)

    def test_cpu(self):
        data = [0]*20
        data[11], data[12], data[17], data[19] = 33, 17, 9, 300
        self.assertEqual(d.cpu('12 (a) b) ' + ' '.join(map(str, data))), (50, 9, 300))
        self.assertIsNone(d.cpu('Permission denied'))

    def test_memory(self):
        m = d.memory('Java Heap: 120\n TOTAL PSS: 432 TOTAL RSS: 800')
        self.assertEqual((m['pss_kib'], m['rss_kib'], m['java_pss_kib']), (432, 800, 120))
        self.assertIsNone(d.memory('')['rss_kib'])
        self.assertEqual(d.memory('  TOTAL  100 45 12')['pss_kib'], 100)

    def test_coarse_cpu(self):
        self.assertEqual(d.ps_cpu('TIME\n01:02:03'), 3723)
        self.assertIsNone(d.ps_cpu('not supported'))

    def test_non_numeric_uid_fails_closed(self):
        with self.assertRaises(ValueError):
            d.identities(ps().replace('99001', 'u0_i1'))

    def test_unavailable_samples_are_not_zero(self):
        phone = d.Phone.__new__(d.Phone)
        phone.ids = lambda: d.identities(ps())
        phone.shell = lambda *args: ''
        phone.optional = lambda *args: ''
        args = SimpleNamespace(scene='tasks4', seconds=1, interval=1)
        with patch.object(d.time, 'monotonic', side_effect=range(10)):
            report = phone.collect(args)
        self.assertIsNone(report['summary']['guest']['cpu_pct_one_core'])
        self.assertIsNone(report['summary']['main']['pss_kib'])

    def test_charge_blocks_power_sampling(self):
        phone = d.Phone.__new__(d.Phone)
        phone.ids = lambda: d.identities(ps())
        phone.shell = lambda *args: 'mWakefulness=Asleep' if args[-1]=='power' else 'USB powered: true'
        with self.assertRaisesRegex(ValueError, 'external_power'):
            phone.collect(SimpleNamespace(scene='battery'))

    def test_installed_apk_wrong_digest(self):
        args = SimpleNamespace(sdk=None, apk=None, certificate_sha256='a'*64,
                               serial='explicit', install=False, page=16384)
        with patch.object(d, 'apk_gate', return_value=('a'*64, 'b'*64)), \
                patch.dict(d.runner, device=lambda *args: ['adb']), \
                patch.object(d.Phone, 'shell', side_effect=['16384', 'package:/data/app/example/base.apk', 'c'*64]):
            with self.assertRaisesRegex(ValueError, 'installed_bytes'):
                d.Phone(args)

    def test_no_small_p95(self):
        self.assertIsNone(d.stats([]))
        self.assertIsNone(d.stats(range(19))['p95'])
        self.assertEqual(d.stats(range(1, 21))['p95'], 19)

    def test_frames(self):
        frame = 'Flags,IntendedVsync,FrameCompleted\n0,500,21000500\n1,300,700\n0,400,9223372036854775807\n'
        self.assertEqual(d.frames(frame+frame), {500:21.0})

    def test_power(self):
        text = 'status: 3\nAC powered: false\nUSB powered: false\nWireless powered: false\nCharge counter: 2300000'
        a = d.battery(text)
        b = d.battery(text.replace('2300000', '2280000'))
        self.assertEqual(d.rate(a, b, 3600), 20)
        for bad in ['', text.replace('USB powered: false', 'USB powered: true'), text.replace('status: 3', 'status: 2')]:
            self.assertIsNone(d.rate(d.battery(bad), b, 3600))

    def test_timeline(self):
        events = [dict(name='Frame', ph='B', ts=0), dict(name='private', ph='B', ts=100),
                  dict(ph='E', ts=900), dict(ph='E', ts=19000),
                  dict(name='Rasterizer::Draw', ph='X', dur=11000)]
        output = timeline.analyze(events, 60)
        self.assertEqual(output['tracks']['Frame']['over_budget_fraction'], 1)
        self.assertEqual(output['tracks']['Rasterizer::Draw']['ms']['maximum'], 11)
        self.assertNotIn('private', json.dumps(output))


class Build(unittest.TestCase):
    def test_service(self):
        tree = ('E: service\n A: android:name=".isolation.SqliteBackupService"\n'
                ' A: android:isolatedProcess(0x10)=(type 0x12)0xffffffff\n A: android:exported=false\n')
        missing = tree
        tree += ' A: android:process(0x12)=":sqlite_backup"\n'
        gate.backup_manifest(tree)
        gate.backup_manifest(tree.replace(':sqlite_backup', gate.PKG + ':sqlite_backup'))
        for bad in [missing, tree.replace(':sqlite_backup', ':other'), tree+tree, tree.replace('false', 'true'), tree.replace('0xffffffff', '0x0'),
                    tree.replace(' A: android:isolated', 'E: service\n A: android:isolated')]:
            with self.assertRaises(ValueError):
                gate.backup_manifest(bad)

    def test_ndk_exact(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp)/'source.properties'
            f.write_text('Pkg.Revision = ' + gate.consumer.NDK_REVISION)
            gate.check_ndk(f.parent)
            f.write_text(f.read_text()+'0')
            with self.assertRaises(ValueError):
                gate.check_ndk(f.parent)

    def test_wrong_archive(self):
        with self.assertRaises(RuntimeError):
            gate.inspect_archive(Path(__file__), {'archiveSize': 123, 'archiveSha256': '0'*64}, {})

    def test_staging_requires_both_adapters(self):
        with patch.object(gate.product, 'admitted_native_arm64', return_value=(None,None,{})), \
                patch.object(gate.product, 'verify', return_value={}), \
                patch.object(gate.product, 'document', return_value={'adapters': {'fd_vfs.cpp':'x'}}):
            with self.assertRaisesRegex(ValueError, 'missing_fd_source'):
                gate.verify_staging({'archiveSha256':'x'})


class Quality(unittest.TestCase):
    def test_startup_missing_optional_data(self):
        report = dict(scene='startup', cold=[dict(elapsed_ms=d.milestones(logs(d.START), '', 100))],
                      hot=[dict(am_ms={})])
        d.quality(report)
        self.assertEqual(report['status'], 'partial')
        self.assertIn('hot_wait_ms', report['missing'])
        self.assertIn('stage_ms.import', report['missing'])
        self.assertEqual(report['stage_ms']['guest_start']['median'], 1000)

    def test_reverse_clock(self):
        with self.assertRaisesRegex(ValueError, 'clock_changed'):
            d.phases(dict(bot_start_assets_loading=100, bot_start_assets_loaded=99))

    def test_partial_series(self):
        report = dict(scene='idle', samples=[{'guest': {'cpu_source': 'proc_ticks'}}]*3,
                      summary={'guest': {'pss_kib': d.stats([1,2]), 'cpu_pct_one_core':d.stats([0,1])}})
        d.quality(report)
        self.assertEqual(report['missing'], ['guest.pss_kib'])

    def test_replay_rejects_incomplete_duplicate_and_gaps(self):
        from stream_report import summarize
        stream = dict(queueMs=1, firstMs=2, lastMs=101, closedMs=102, gapsMs=[1]*99)
        rows = [dict(kind='host-synthetic', width=n, round=1, streams=[stream]*n, elapsedMs=103,
                     eventsPerSecond=n*100000/103, cpuPercentOneCore=0, peakRssKiB=20) for n in (1,2,4)]
        self.assertEqual(summarize(rows, 1)[4]['max_firstMs']['median'], 2)
        for invalid in (rows[:2], rows+rows, [dict(rows[0], streams=[])]+rows[1:]):
            with self.assertRaises(ValueError):
                summarize(invalid, 1)
        stream['gapsMs'] = [1]*98
        with self.assertRaisesRegex(ValueError, 'invalid_gaps'):
            summarize(rows, 1)

    def test_wrong_gitlink(self):
        with patch.object(gate.consumer, 'git', side_effect=[b'hash', b'160000 commit other node']):
            with self.assertRaisesRegex(ValueError, 'wrong_node_gitlink'):
                gate.recipes(None, {}, {'mobileCommit':'hash', 'nodeCommit':'expected'})

    def test_foreground(self):
        self.assertTrue(d.foreground(' topResumedActivity=ActivityRecord{abc u0 '+d.PKG+'/.MainActivity t1}'))
        self.assertFalse(d.foreground(' mResumedActivity: ActivityRecord{abc u0 '+d.PKG+'.other/.Main t1}'))
        self.assertIsNone(d.foreground('Permission denied'))

    def test_scene_change_and_gap(self):
        report = dict(scene='idle', requested_seconds=30, interval=10, summary={},
                      samples=[dict(seconds=0, foreground=True), dict(seconds=29, foreground=False)])
        d.quality(report)
        self.assertEqual(report['status'], 'partial')
        self.assertIn('sampling_gap', report['missing'])
        self.assertIn('scene_mismatch', report['missing'])

    def test_total_requires_every_process(self):
        first = dict(pss_kib=30, cpu_pct_one_core=10)
        second = dict(pss_kib=None, cpu_pct_one_core=3)
        result = d.process_totals([dict(main=first, guest=second)], ['main', 'guest'])
        self.assertIsNone(result['pss_kib'])
        self.assertEqual(result['cpu_pct_one_core']['median'], 13)
        self.assertNotIn('rss_kib', result)

    def test_cold_process_change(self):
        phone = d.Phone.__new__(d.Phone)
        phone.ids = unittest.mock.Mock(side_effect=[d.identities(ps()), d.identities(ps(99002))])
        phone.shell = unittest.mock.Mock(side_effect=['', '999.2', 'Status: ok'])
        phone.adb = ['adb']
        with patch.object(d.time, 'sleep'), patch.object(d.common, 'output', return_value=''), \
                self.assertRaisesRegex(ValueError, 'restarted_before_ready'):
            phone.launch(True)
