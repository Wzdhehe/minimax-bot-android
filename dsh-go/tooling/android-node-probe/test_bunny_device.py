# SPDX-License-Identifier: AGPL-3.0-only
import runpy
import unittest
from pathlib import Path

device = runpy.run_path(str(Path(__file__).with_name('run-bunny-device.py')))
passed = device['passed']
SAMPLE = f"""INSTRUMENTATION_STATUS: test={device['METHOD']}
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS: test={device['METHOD']}
INSTRUMENTATION_STATUS_CODE: 0
INSTRUMENTATION_RESULT: stream=

Time: 11.42

OK (1 test)

INSTRUMENTATION_CODE: -1
"""


class BunnyDeviceTest(unittest.TestCase):
    def test_requires_one_completed_named_test(self):
        self.assertTrue(passed(SAMPLE.replace('\n', '\r\n')))
        for bad in ('', SAMPLE + SAMPLE, SAMPLE.replace(device['METHOD'], 'old'),
                    SAMPLE.replace('OK (1 test)', 'OK (0 tests)'), SAMPLE.replace('CODE: -1', 'CODE: 0'),
                    SAMPLE + 'Process crashed', SAMPLE.replace('CODE: 0', 'CODE: -3'),
                    SAMPLE.replace('CODE: 0', 'CODE: -2')):
            with self.subTest(bad=bad):
                self.assertFalse(passed(bad))

    def test_preview_requires_a_new_exact_milestone_and_observes_late_failure(self):
        event = device['startup_event']
        row = '100.023  1234  1256 I MiniMaxBotRuntime: '
        log = '99.999  1234  1256 I MiniMaxBotRuntime: bot_ready\n'
        log += row + 'bot_ready extra\n' + row + 'bot_not_a_milestone\n'
        self.assertIsNone(event(log, 100))
        log += row + 'bot_grants_sent\r\n'
        self.assertEqual(event(log, 100), 'bot_grants_sent')
        log += row + 'bot_ready\r\n'
        self.assertEqual(event(log, 100), 'bot_ready')
        self.assertEqual(event(log + row + 'bot_runtime_exited', 100), 'bot_runtime_exited')
