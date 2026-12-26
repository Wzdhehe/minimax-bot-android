# SPDX-License-Identifier: AGPL-3.0-only
import base64
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys

work = Path(sys.argv[1])
if len(sys.argv)==5:
    start = ctypes.CDLL(str(work/'libbunny_vm_bridge.so')).Java_bunny_ubuntu_WorkerService_boot
    start.restype = None
    start(None, None, int(sys.argv[2]), int(sys.argv[3]), 0, 1)
    sys.exit(0)

def launch(k, r):
    return subprocess.Popen([sys.executable, __file__, str(work), str(k), str(r), 'child'],
                            stdin=subprocess.PIPE,stdout=subprocess.PIPE,pass_fds=(k,r))

with (work/'boot/Image').open('rb') as k, (work/'boot/root.zst').open('rb') as r:
    with (work/'writable').open('w+b') as wrong:
        wrong.write(b'wrong')
        wrong.flush()
        with launch(wrong.fileno(),r.fileno()) as p:
            assert p.communicate(timeout=5)==(b'',None) and p.returncode==0
    with launch(k.fileno(),r.fileno()) as p:
        try:
            assert p.stdout.readline() in (b'BUNNY1\n', b'BUNNY2\n')
            req={'name':'python','args':{'code':"import os;print(os.uname().machine,6*7)"}}
            p.stdin.write(b'+'+base64.b64encode(json.dumps(req).encode())+b'\n')
            p.stdin.flush()
            assert p.stdout.readline()==b'ACK\n'
            p.stdin.write(b'!\n')
            p.stdin.flush()
            result=json.loads(base64.b64decode(p.stdout.readline()[1:]))
            assert result['stdout']=='aarch64 42\n' and p.stdout.readline()==b'END\n'
        finally:
            p.kill()
            p.wait()
print('PASS native fd/ABI bridge, writeable FD rejected, ARM64 output via Linux test loader')
