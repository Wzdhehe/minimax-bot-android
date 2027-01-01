# SPDX-License-Identifier: AGPL-3.0-only
import unittest
from pathlib import Path
import xml.etree.ElementTree as ET

SRC = Path(__file__).resolve().parents[2] / 'app/android/app/src'
A = '{http://schemas.android.com/apk/res/android}'
PKG = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'


class LaunchDiagnosticsTest(unittest.TestCase):
    def test_shortcuts(self):
        base = ET.parse(SRC / 'main/res/xml/shortcuts.xml').getroot()
        bunny = ET.parse(SRC / 'bunny/res/xml/shortcuts.xml').getroot()
        self.assertEqual(len(bunny), 3)
        self.assertEqual([s.get(A+'shortcutId') for s in bunny[1:]],
                         [s.get(A+'shortcutId') for s in base])
        for entry in bunny:
            self.assertEqual(entry.find('intent').get(A+'targetPackage'), PKG)
        self.assertTrue(bunny[0].find('intent').get(A+'targetClass').endswith('.LaunchDiagnosticsActivity'))
        for folder in ('values', 'values-zh'):
            label = ET.parse(SRC / f'bunny/res/{folder}/launch_diagnostics.xml').find('string')
            self.assertEqual(bunny[0].get(A+'shortcutShortLabel'), '@string/'+label.get('name'))

    def test_isolation(self):
        app = ET.parse(SRC / 'bunny/AndroidManifest.xml').find('application')
        activity = next(x for x in app.findall('activity') if x.get(A+'name').endswith('.LaunchDiagnosticsActivity'))
        self.assertEqual(activity.get(A+'process'), ':launch_diagnostics')
        self.assertEqual(activity.get(A+'exported'), 'false')
        probe = next(x for x in app.findall('provider') if x.get(A+'name').endswith('.LaunchProbe'))
        self.assertEqual(probe.get(A+'exported'), 'false')
        self.assertIsNone(probe.get(A+'process'))
        self.assertEqual(probe.get(A+'authorities'), '${applicationId}.launchprobe')
        self.assertNotIn('LaunchProbe', (SRC / 'main/AndroidManifest.xml').read_text())
