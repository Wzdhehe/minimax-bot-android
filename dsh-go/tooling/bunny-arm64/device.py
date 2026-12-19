# SPDX-License-Identifier: AGPL-3.0-only
"""Explicit-device Debug diagnostics. No root, data reset, prompt injection or raw logs."""
import argparse
import json
import math
from pathlib import Path
import re
import statistics
import subprocess
import time

from gate import PKG, apk_gate, common, require, runner

MAIN = PKG + '/io.github.ccch1mneyyy.dsh_app.MainActivity'
ROLES = {PKG: 'main', PKG + ':mbot_runtime': 'guest', PKG + ':sqlite_backup': 'backup'}
START = ['bot_assets_manifest_verified', 'bot_isolated_peer_verified', 'bot_grants_sent', 'bot_ready']
PHASES = ['assets_loading', 'assets_loaded', 'filesystem_loading', 'filesystem_installed',
          'runtime_importing', 'runtime_imported', 'runtime_factory_starting', 'runtime_factory_started',
          'native_catalog_starting', 'native_catalog_projected', 'bot_service_starting',
          'bot_service_started', 'ingress_started']


def identities(ps):
    result = {}
    for line in ps.splitlines():
        fields = line.split()
        if len(fields) != 3 or fields[2] not in ROLES:
            continue
        role = ROLES[fields[2]]
        require(role not in result and all(x.isdecimal() for x in fields[:2]), 'ambiguous_pid_uid')
        result[role] = tuple(map(int, fields[:2]))
    require({'main', 'guest'} <= result.keys(), 'missing_runtime')
    require(len({uid for _, uid in result.values()}) == len(result), 'shared_uid')
    owner = result['main'][1]
    for role, (_, uid) in result.items():
        if role != 'main':
            require(uid // 100000 == owner // 100000 and 90000 <= uid % 100000 <= 99999,
                    'unexpected_guest_uid')
    return result


def milestones(main, guest, since):
    if not runner['boot_complete'](main, since):
        return None
    events = {}
    for lines, allowed in ((main, START), (guest, ['bot_start_' + s for s in PHASES])):
        for line in lines.splitlines():
            hit = re.match(r'^\s*(\d+\.\d+)\s+.*?MiniMaxBotRuntime\s*:\s*(bot_[a-z_]+)\s*$', line)
            if hit and hit[2] in allowed and float(hit[1]) >= since:
                require(hit[2] not in events, 'duplicate_boot_event')
                events[hit[2]] = round((float(hit[1]) - since) * 1000)
    require([events[k] for k in START] == sorted(events[k] for k in START), 'clock_changed')
    return events


def phases(events):
    # Times share the device log clock. Only pair events with both endpoints.
    spans = {'peer': START[:2], 'grant': START[1:3], 'guest_start': START[2:4]}
    for key, start, end in [('assets', 0, 1), ('filesystem', 2, 3), ('import', 4, 5),
                            ('factory', 6, 7), ('catalog', 8, 9), ('service', 10, 11)]:
        spans[key] = ['bot_start_' + PHASES[i] for i in (start, end)]
    result = {}
    for key, (a, b) in spans.items():
        if a in events and b in events:
            require(events[b] >= events[a], 'clock_changed')
            result[key] = events[b] - events[a]
    return result


def foreground(output):
    # Never persist the activity dump or identifiers belonging to other apps.
    rows = re.findall(r'(?m)^\s*(?:mResumedActivity|topResumedActivity|ResumedActivity)[:=]\s*'
                      r'ActivityRecord\{[^\n]*?\bu\d+\s+([\w.]+)/', output)
    if not rows:
        return None
    return PKG in rows


def process_totals(samples, roles):
    # RSS is deliberately excluded: shared mappings would be counted twice.
    totals = {}
    for field in ('pss_kib', 'cpu_pct_one_core'):
        combined = []
        for sample in samples:
            values = [sample[role][field] for role in roles]
            combined.append(round(sum(values), 3) if all(v is not None for v in values) else None)
        totals[field] = stats([v for v in combined if v is not None])
    return totals


def quality(report):
    missing = []
    if 'cold' in report:
        ready = [s['elapsed_ms']['bot_ready'] for s in report['cold']]
        hot = [s['am_ms']['WaitTime'] for s in report['hot'] if 'WaitTime' in s['am_ms']]
        report.update(ready_ms=stats(ready), hot_wait_ms=stats(hot))
        if len(hot) != len(ready):
            missing.append('hot_wait_ms')
        parts = [phases(s['elapsed_ms']) for s in report['cold']]
        report['stage_ms'] = {k: stats([row[k] for row in parts if k in row])
                              for k in ('peer', 'grant', 'guest_start', 'assets', 'filesystem', 'import')}
        for key, value in report['stage_ms'].items():
            if not value or value['n'] < len(ready):
                missing.append('stage_ms.' + key)
    if 'summary' in report:
        n = len(report['samples'])
        for role, counts in report['summary'].items():
            for key, value in counts.items():
                expected = n - int(key == 'cpu_pct_one_core')
                if not value or value['n'] < expected:
                    missing.append(role + '.' + key)
            if len({s[role]['cpu_source'] for s in report['samples']}) > 1:
                missing.append(role + '.cpu_source_changed')
        if report['scene'] == 'scroll' and not report['hwui']:
            missing.append('hwui')
        if n < 2:
            missing.append('sample_window')
        if 'interval' in report:
            times = [s['seconds'] for s in report['samples']]
            gaps = [b-a for a, b in zip(times, times[1:])]
            report['sample_gap_seconds'] = stats(gaps)
            if (times[0] > report['interval'] or report['requested_seconds']-times[-1] > report['interval']
                    or any(t <= 0 or t > 1.5 * report['interval'] for t in gaps)):
                missing.append('sampling_gap')
            if report['scene'] in ('idle', 'background', 'scroll'):
                expected = report['scene'] != 'background'
                observed = [s.get('foreground') for s in report['samples']]
                if None in observed:
                    missing.append('foreground_unknown')
                if any(v is not None and v != expected for v in observed):
                    missing.append('scene_mismatch')
    if report['scene'] == 'battery' and report['device_mah_per_hour'] is None:
        missing.append('device_mah_per_hour')
    report.update(missing=missing, status='partial' if missing else 'collected')


def memory(report):
    def metric(pattern):
        m = re.search(pattern, report, re.M)
        return int(m[1]) if m else None
    total = metric(r'TOTAL PSS:\s*(\d+)')
    return dict(pss_kib=total if total is not None else metric(r'^\s*TOTAL\s+(\d+)'),
                rss_kib=metric(r'TOTAL RSS:\s*(\d+)'), java_pss_kib=metric(r'Java Heap:\s*(\d+)'),
                native_pss_kib=metric(r'Native Heap:\s*(\d+)'))


def cpu(stat):
    # comm may contain spaces and parentheses. Fields 14,15,20,22 after comm.
    data = stat.rpartition(') ')[2].split()
    if len(data) < 20 or not all(data[i].isdecimal() for i in (11, 12, 17, 19)):
        return None
    return int(data[11]) + int(data[12]), int(data[17]), int(data[19])


def ps_cpu(output):
    # Fallback when SELinux denies /proc/PID/stat. TIME is coarse whole seconds.
    match = re.search(r'(?m)^\s*(?:(\d+)-)?(\d+):(\d+):(\d+)\s*$', output)
    if match:
        days, hours, minutes, seconds = [int(v or 0) for v in match.groups()]
        return days * 86400 + hours * 3600 + minutes * 60 + seconds
    return None


def stats(values):
    if not values:
        return None
    return dict(n=len(values), median=statistics.median(values), maximum=max(values),
                p95=sorted(values)[math.ceil(len(values) * .95) - 1] if len(values) >= 20 else None)


def frames(report):
    by_id = {}
    indexes = None
    for line in report.splitlines():
        parts = line.strip().split(',')
        if parts[0] == 'Flags':
            indexes = [parts.index(k) for k in ('IntendedVsync', 'FrameCompleted')] if all(
                k in parts for k in ('IntendedVsync', 'FrameCompleted')) else None
        elif indexes and parts[0] == '0' and len(parts) > max(indexes):
            a, b = [parts[i] for i in indexes]
            if a.isdecimal() and b.isdecimal() and 0 < int(a) < int(b) < 2**63 - 1:
                by_id[int(a)] = (int(b) - int(a)) / 1e6
    return by_id


def battery(report):
    def value(k):
        match = re.search(r'^\s*' + k + r':\s*(true|false|-?\d+)\s*$', report, re.M)
        return match[1] if match else None
    powered = [value(k + ' powered') for k in ('AC', 'USB', 'Wireless')]
    charge = value('Charge counter')
    return dict(unplugged=all(v == 'false' for v in powered) and value('Dock powered') != 'true'
                and value('status') == '3', uah=int(charge) if charge and int(charge) > 0 else None,
                temperature_tenths=value('temperature'), level=value('level'))


def rate(start, end, seconds):
    if seconds <= 0 or not all(x['unplugged'] and x['uah'] for x in (start, end)):
        return None
    diff = start['uah'] - end['uah']
    return round(diff * 3.6 / seconds, 3) if diff > 0 else None


class Phone:
    def __init__(self, args):
        cert, digest = apk_gate(args.sdk, args.apk)
        require(cert == args.certificate_sha256.lower(), 'wrong_certificate')
        self.adb = runner['device'](args.sdk, args.serial)
        self.digest = digest
        self.page = int(self.shell('getconf', 'PAGE_SIZE'))
        require(not args.page or self.page == args.page, 'wrong_page_size')
        if args.install:
            require(common.digest(args.apk) == digest, 'changed_apk')
            require('Success' in common.output(*self.adb, 'install', '-r', args.apk, timeout=300), 'install_failed')
        path = self.shell('pm', 'path', PKG)
        require(re.fullmatch(r'package:/[a-zA-Z0-9_./+=~-]+/base.apk', path), 'expected_single_apk')
        require(self.shell('sha256sum', path[8:]).split()[0] == digest, 'installed_bytes_differ')

    def shell(self, *args):
        return common.output(*self.adb, 'shell', *map(str, args))

    def optional(self, *args):
        try:
            return subprocess.check_output([*self.adb, 'shell', *map(str, args)], stderr=subprocess.DEVNULL,
                                           text=True, errors='replace', timeout=15).strip()
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            return ''

    def ids(self):
        return identities(self.shell('ps', '-A', '-o', 'PID,UID,NAME'))

    def launch(self, cold):
        if cold:
            self.shell('am', 'force-stop', PKG)
        else:
            original = self.ids()
            self.shell('input', 'keyevent', 'KEYCODE_HOME')
            time.sleep(2)
        since = float(self.shell('date', '+%s.%N'))
        result = self.shell('am', 'start', '-W', '-n', MAIN)
        require('Status: ok' in result, 'launch_failed')
        times = {k: int(v) for k, v in re.findall(r'(TotalTime|WaitTime):\s*(\d+)', result)}
        if not cold:
            require(original == self.ids(), 'hot_process_changed')
            return dict(am_ms=times)
        deadline = time.monotonic() + 210
        first_seen = None
        while time.monotonic() < deadline:
            try:
                ids = self.ids()
            except ValueError as error:
                if first_seen is not None or str(error) != 'missing_runtime':
                    raise
                time.sleep(1)
                continue
            if first_seen is None:
                first_seen = ids
            require(ids == first_seen, 'restarted_before_ready')

            def log(role):
                return common.output(*self.adb, 'logcat', '-d', '-v', 'epoch', '--pid=' + str(ids[role][0]),
                                     'MiniMaxBotRuntime:I', '*:S')
            events = milestones(log('main'), log('guest'), since)
            if events:
                time.sleep(2)
                require(ids == self.ids(), 'restarted_after_ready')
                events = milestones(log('main'), log('guest'), since)
                require(events, 'lost_ready')
                return dict(am_ms=times, elapsed_ms=events, roles=ids)
            time.sleep(1)
        raise ValueError('startup_timeout')

    def collect(self, args):
        ids = self.ids()
        power = args.scene == 'battery'
        if power:
            require('Wakefulness=Asleep' in self.shell('dumpsys', 'power'), 'screen_not_asleep')
        start = battery(self.shell('dumpsys', 'battery'))
        begin = time.monotonic()
        if power:
            require(start['unplugged'], 'external_power_or_unknown')
            time.sleep(args.seconds)
            end = battery(self.shell('dumpsys', 'battery'))
            elapsed = time.monotonic() - begin
            require(end['unplugged'] and 'Wakefulness=Asleep' in self.shell('dumpsys', 'power'),
                    'invalid_battery_endpoint')
            require(self.ids() == ids, 'process_changed')
            return dict(seconds=elapsed, start=start, end=end, roles=ids,
                        device_mah_per_hour=rate(start, end, elapsed))
        hz = self.optional('getconf', 'CLK_TCK')
        samples, previous = [], {}
        tick_rate = int(hz) if hz.isdecimal() else 0
        baseline = frames(self.optional('dumpsys', 'gfxinfo', PKG, 'framestats')) if args.scene == 'scroll' else {}
        durations = {}
        while True:
            require(ids == self.ids(), 'process_changed')
            sample = {'seconds': round(time.monotonic() - begin, 3)}
            if args.scene in ('idle', 'background', 'scroll'):
                sample['foreground'] = foreground(self.optional('dumpsys', 'activity', 'activities'))
            for role, (pid, uid) in ids.items():
                item = memory(self.optional('dumpsys', 'meminfo', pid))
                reading = cpu(self.optional('cat', f'/proc/{pid}/stat'))
                item['cpu_pct_one_core'] = None
                item['cpu_source'] = None
                if reading and tick_rate:
                    item['cpu_source'] = 'proc_ticks'
                    unit = tick_rate
                else:
                    seconds = ps_cpu(self.optional('ps', '-p', pid, '-o', 'TIME'))
                    reading = (seconds, None, None) if seconds is not None else None
                    if reading:
                        item['cpu_source'] = 'ps_seconds'
                    unit = 1
                now = time.monotonic()
                if reading:
                    ticks, item['threads'], born = reading
                    key = (role, item['cpu_source'])
                    if key in previous:
                        last, before, birth = previous[key]
                        require(birth == born and ticks >= last, 'process_changed')
                        item['cpu_pct_one_core'] = round(100 * (ticks-last) / unit / (now-before), 2)
                    previous[key] = ticks, now, born
                sample[role] = item
            samples.append(sample)
            if args.scene == 'scroll':
                current = frames(self.optional('dumpsys', 'gfxinfo', PKG, 'framestats'))
                durations.update({k: v for k, v in current.items() if k not in baseline})
            # Target a monotonic grid. A slow adb call must not accumulate
            # an extra interval for every sample or cause a burst of catch-up.
            elapsed = time.monotonic() - begin
            if elapsed >= args.seconds:
                break
            next_tick = min(args.seconds, (int(elapsed / args.interval) + 1) * args.interval)
            time.sleep(next_tick - elapsed)
        require(ids == self.ids(), 'process_changed')
        metrics = {role: {k: stats([s[role][k] for s in samples if s[role][k] is not None])
                          for k in ('pss_kib', 'rss_kib', 'cpu_pct_one_core')} for role in ids}
        ms = list(durations.values())
        return dict(roles=ids, samples=samples, summary=metrics, hwui_ms=ms, hwui=stats(ms),
                    observed_process_totals=process_totals(samples, ids),
                    budget_exceeded=sum(d > 1000 / args.hz for d in ms) / len(ms) if ms else None,
                    battery_start=start, battery_end=battery(self.shell('dumpsys', 'battery')))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', type=Path, required=True)
    parser.add_argument('--apk', type=Path, required=True)
    parser.add_argument('--serial', required=True)
    parser.add_argument('--certificate-sha256', required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--page', type=int, choices=[4096, 16384])
    parser.add_argument('--install', action='store_true')
    parser.add_argument('--allow-stop', action='store_true')
    parser.add_argument('--scene', choices=['startup', 'idle', 'background', 'battery', 'scroll',
                                            'tasks1', 'tasks2', 'tasks4'], default='startup')
    parser.add_argument('--seconds', type=int, default=60)
    parser.add_argument('--interval', type=int, default=10)
    parser.add_argument('--rounds', type=int, default=1)
    parser.add_argument('--hz', type=float)
    args = parser.parse_args()
    args.sdk, args.apk = args.sdk.resolve(), args.apk.resolve()
    if not re.fullmatch('[0-9a-fA-F]{64}', args.certificate_sha256):
        parser.error('expected trusted certificate SHA-256')
    if args.scene == 'startup' and not args.allow_stop:
        parser.error('startup requires --allow-stop on an idle test device')
    if args.scene != 'startup' and (args.install or args.rounds != 1):
        parser.error('installation and rounds require startup')
    if not (1 <= args.rounds <= 100 and 1 <= args.interval <= args.seconds <= 86400):
        parser.error('invalid sampling parameters')
    if (args.scene == 'scroll' and args.hz is None) or (args.hz is not None and not 1 <= args.hz <= 500):
        parser.error('provide measured display --hz')
    with args.report.open('x', encoding='utf8') as out:
        report = dict(scene=args.scene, build='debug', status='incomplete', hz=args.hz,
                      git=common.output('git', 'rev-parse', 'HEAD'))
        try:
            phone = Phone(args)
            report.update(page_bytes=phone.page, apk_sha256=phone.digest,
                          requested_seconds=args.seconds if args.scene != 'startup' else None,
                          requested_rounds=args.rounds, interval=args.interval,
                          sdk=int(phone.shell('getprop', 'ro.build.version.sdk')))
            if args.scene == 'startup':
                report.update(cold=[], hot=[])
                for _ in range(args.rounds):
                    report['cold'].append(phone.launch(True))
                    report['hot'].append(phone.launch(False))
            else:
                report.update(phone.collect(args))
            quality(report)
        except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
            # Never serialize an adb command, serial, URL or arbitrary diagnostics.
            report['error'] = str(error) if (isinstance(error, (ValueError, RuntimeError))
                and re.fullmatch('[a-z_]{3,64}', str(error))) else type(error).__name__
            raise
        finally:
            json.dump(report, out, indent=2)


if __name__ == '__main__':
    main()
