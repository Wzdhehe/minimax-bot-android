# SPDX-License-Identifier: AGPL-3.0-only
"""Alternate Linux QEMU boots. Measure cold readiness, idle CPU and warm foreground calls."""
import argparse
import base64
import json
import os
from pathlib import Path
import select
import statistics
import subprocess
import time


def probe(process):
    def cpu():
        fields = Path(f'/proc/{process.pid}/stat').read_text().rsplit(')',1)[1].split()
        return (int(fields[11])+int(fields[12])) / os.sysconf('SC_CLK_TCK')
    start = cpu()
    time.sleep(3)
    idle = cpu()-start
    samples = []
    payload = base64.b64encode(b'{"name":"bash","args":{"command":"printf 42"}}')
    for _ in range(3):
        before = time.monotonic()
        def line():
            buf = bytearray()
            while len(buf)<16384:
                left = 30 - (time.monotonic()-before)
                if left <= 0 or not select.select([process.stdout],[],[],left)[0]:
                    raise TimeoutError('warm_command')
                ch = os.read(process.stdout.fileno(),1)
                if ch == b'\n':
                    return bytes(buf)
                if not ch:
                    raise RuntimeError('guest_eof')
                buf.extend(ch)
            raise RuntimeError('frame_limit')
        process.stdin.write(b'+'+payload+b'\n')
        process.stdin.flush()
        if line()!=b'ACK':
            raise RuntimeError('bad_ack')
        process.stdin.write(b'!\n')
        process.stdin.flush()
        frame = line()
        if not frame.startswith(b'=') or line()!=b'END':
            raise RuntimeError('bad_response')
        data = json.loads(base64.b64decode(frame[1:],validate=True))
        if data.get('stdout')!='42' or data.get('exit_code')!=0:
            raise RuntimeError('bash_failed')
        samples.append(time.monotonic()-before)
    return dict(idle_cpu_seconds_in_3s=round(idle,3),warm_bash_median_ms=round(statistics.median(samples)*1000,1))


def measure(qemu, kernel, root, warm=False):
    args = ['-machine', 'virt', '-cpu', 'cortex-a72', '-accel', 'tcg,tb-size=32',
            '-m', '1024', '-smp', '1', '-nodefaults', '-no-user-config', '-display', 'none',
            '-monitor', 'none', '-nic', 'none', '-no-reboot', '-serial', 'stdio',
            '-kernel', kernel, '-initrd', root, '-append', 'console=ttyAMA0 rdinit=/init panic=1 quiet loglevel=0']
    start = time.monotonic()
    with subprocess.Popen([qemu, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          env={'LD_LIBRARY_PATH': str(qemu.parent)}) as process:
        try:
            greeting = bytearray()
            while len(greeting) < 7:
                wait = 60 - (time.monotonic() - start)
                if wait <= 0 or not select.select([process.stdout], [], [], wait)[0]:
                    raise TimeoutError('guest_not_ready')
                chunk = os.read(process.stdout.fileno(), 7 - len(greeting))
                if not chunk:
                    raise RuntimeError('guest_died')
                greeting.extend(chunk)
            elapsed = time.monotonic() - start
            if greeting not in (b'BUNNY1\n', b'BUNNY2\n', b'BUNNY3\n'):
                raise RuntimeError('unexpected_greeting')
            info = Path(f'/proc/{process.pid}/status').read_text().splitlines()
            peak = next(int(line.split()[1]) for line in info if line.startswith('VmHWM:'))
            return dict(seconds=round(elapsed, 3), peak_kib_at_ready=peak, **(probe(process) if warm else {}))
        finally:
            process.kill()
            process.wait(timeout=10)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('qemu', type=Path)
    ap.add_argument('kernel', type=Path)
    ap.add_argument('old', type=Path)
    ap.add_argument('new', type=Path)
    ap.add_argument('--rounds', type=int, default=3, choices=range(1, 11))
    ap.add_argument('--warm',action='store_true')
    opts = ap.parse_args()
    data = {'old': [], 'new': []}
    for i in range(opts.rounds):
        for label in (['old','new'] if i % 2 == 0 else ['new','old']):
            result = measure(opts.qemu.absolute(), opts.kernel, getattr(opts, label),opts.warm)
            data[label].append(result)
            print(label, json.dumps(result), flush=True)
    for label, rows in data.items():
        print(label, 'median', json.dumps({k: statistics.median(r[k] for r in rows) for k in rows[0]}))
