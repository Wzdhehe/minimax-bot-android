# SPDX-License-Identifier: AGPL-3.0-only
import base64
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import bunny_skill, bunny_office, init


def row(name, data=b'hello'):
    return {'path': name, 'base64': base64.b64encode(data).decode(),
            'sha256': hashlib.sha256(data).hexdigest()}


class Phase3(unittest.TestCase):
    def test_bundle_names_and_hashes(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for files in [[row(name)] for name in ('assets/../oops','/etc/passwd',
                          'scripts/a.py','unlisted/data','assets/deep\\x')]+[
                    [row('assets/x'),row('assets/X')], [row('templates/a',bytes(122881))],
                    [dict(row('assets/hash'),sha256='0'*64)]]:
                with self.assertRaises(ValueError):
                    bunny_skill.materialize(root, 'scripts/a.py', files)

    def test_no_external_installer(self):
        for line in ('--index-url https://invalid.example', 'file:///tmp/x',
                     'x>=2','pip==0.0.0','not-an-installed-bunny-package==1'):
            with self.assertRaises(ValueError):
                bunny_skill.validate_requirements(line)

    def test_compatibility_and_cleanup(self):
        data = dict(source='print(42)',script='run.py',arguments=['a b','*'],engine='python',
                    sha256=hashlib.sha256(b'print(42)').hexdigest(), files=[row('assets/file')])
        seen = []
        def inspect(argv, skill_dir):
            seen.append(Path(skill_dir))
            self.assertEqual(argv[-2:],['a b','*'])
            self.assertEqual((seen[0]/'assets/file').read_bytes(),b'hello')
            self.assertEqual((seen[0]/'scripts/run.py').read_text(),'print(42)')
            raise RuntimeError()
        with self.assertRaises(RuntimeError):
            bunny_skill.run(data,inspect)
        self.assertFalse(seen[0].exists())

    def test_encoding_detection_crosses_buffer(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/'sales.csv'
            for code in ('utf-8','utf-8-sig','gb18030','utf-16','utf-32'):
                p.write_text('1'*65535+'数据',encoding=code)
                self.assertEqual(bunny_office.csv_encoding(p),code)

    def test_subset_is_atomic(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as d, patch.object(init,'ROOT',Path(d)):
            with zipfile.ZipFile(Path(d)/'a.zip','w') as z:
                z.writestr('ok/data.txt',b'42')
                z.writestr('../outside',b'bad')
            args=dict(path='a.zip',destination='result')
            for members in [[],['missing'],['../outside'],['ok/data.txt','ok/data.txt']]:
                with self.assertRaises(ValueError):
                    init.unzip(dict(args,members=members))
                self.assertFalse((Path(d)/'result').exists())
            self.assertEqual(init.unzip(dict(args,members=['ok/data.txt'])),dict(entries=1,bytes=2))

    def test_approved_import(self):
        from io import BytesIO
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as d, patch.object(init,'ROOT',Path(d)):
            directory=Path(d)/'input'
            directory.mkdir()
            raw=b'a'*768+b'42'
            digest=hashlib.sha256(raw).hexdigest().encode()
            frames=b'+'+base64.b64encode(raw[:768])+b'\n+NDI=\n'
            def receive(name, data=frames, h=digest):
                replies=[]
                init.receive_input(b'@'+name+b' 770 '+h+b'\n',BytesIO(data),replies.append)
                return replies
            self.assertEqual(receive(b'a.csv'),[b'ACK\n',b'ACK\n',b'IMPORTED\n'])
            self.assertEqual((directory/'a.csv').read_bytes(),raw)
            self.assertEqual((directory/'a.csv').stat().st_mode & 0o777,0o444)
            with self.assertRaises(FileExistsError): receive(b'a.csv')
            with self.assertRaises(ValueError): receive(b'../x')
            with self.assertRaises(ValueError): receive(b'cut',frames[:-3])
            with self.assertRaises(ValueError): receive(b'bad',h=b'0'*64)
            self.assertEqual(list(directory.iterdir()),[directory/'a.csv'])
