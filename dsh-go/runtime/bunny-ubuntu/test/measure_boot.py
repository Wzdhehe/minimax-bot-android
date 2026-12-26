# SPDX-License-Identifier: AGPL-3.0-only
"""Alternate Linux QEMU boots. Measures process spawn to UART greeting only."""
import argparse
import json
import os
from pathlib import Path
import select
import statistics
import subprocess
import time


def measure(qemu, kernel, root):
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
            if greeting not in (b'BUNNY1\n', b'BUNNY2\n'):
                raise RuntimeError('unexpected_greeting')
            info = Path(f'/proc/{process.pid}/status').read_text().splitlines()
            peak = next(int(line.split()[1]) for line in info if line.startswith('VmHWM:'))
            return dict(seconds=round(elapsed, 3), peak_kib_at_ready=peak)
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
    opts = ap.parse_args()
    data = {'old': [], 'new': []}
    for i in range(opts.rounds):
        for label in (['old','new'] if i % 2 == 0 else ['new','old']):
            result = measure(opts.qemu.absolute(), opts.kernel, getattr(opts, label))
            data[label].append(result)
            print(label, json.dumps(result), flush=True)
    for label, rows in data.items():
        print(label, 'median', json.dumps({k: statistics.median(r[k] for r in rows) for k in rows[0]}))
