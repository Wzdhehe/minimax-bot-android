#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Actual product FD transport/ingress concurrency over Python-created socketpairs."""
import argparse, http.client, json, os, socket, subprocess, sys, threading, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORKER = HERE.parent / 'lib' / 'fd_worker.mjs'

def percentile(values, p):
    a = sorted(values)
    if not a: return None
    return a[min(len(a)-1, max(0, int((len(a)*p + 0.999999)) - 1))]

def run_level(root, count, delay=15):
    pairs = [socket.socketpair() for _ in range(count)]
    child_fds = [b.fileno() for a, b in pairs]
    proc = subprocess.Popen(['node', str(WORKER), str(root), *map(str, child_fds)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, pass_fds=tuple(child_fds))
    for a, b in pairs: b.close()
    ready = proc.stdout.readline().strip()
    if not ready or json.loads(ready).get('event') != 'ready':
        err = proc.stderr.read()
        raise RuntimeError('worker not ready: ' + ready + ' ' + err)
    results = [None] * count
    def request(i, sock):
        t0 = time.perf_counter()
        try:
            sock.settimeout(5)
            body = b''
            sock.sendall((f'GET /bunny/progress?delay={delay} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n').encode())
            chunks = []
            while True:
                b = sock.recv(65536)
                if not b: break
                chunks.append(b)
            raw = b''.join(chunks)
            ok = raw.startswith(b'HTTP/1.1 200')
            results[i] = {'ok': ok, 'ms': (time.perf_counter()-t0)*1000, 'bytes': len(raw)}
        except Exception as e:
            results[i] = {'ok': False, 'error': type(e).__name__, 'ms': (time.perf_counter()-t0)*1000}
    threads = [threading.Thread(target=request, args=(i, pairs[i][0])) for i in range(count)]
    t0 = time.perf_counter()
    for t in threads: t.start()
    for t in threads: t.join()
    wall = (time.perf_counter()-t0)*1000
    for a, b in pairs: a.close()
    try:
        proc.stdin.write('stats\n'); proc.stdin.flush()
    except Exception: pass
    time.sleep(0.05)
    proc.stdin.write('close\n'); proc.stdin.flush()
    try:
        out, err = proc.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill(); out, err = proc.communicate()
    stats = None
    for line in out.splitlines():
        try:
            obj = json.loads(line)
            if obj.get('event') == 'stats': stats = obj
        except Exception: pass
    lat = [r['ms'] for r in results if r and r.get('ok')]
    return {'concurrency': count, 'requests': count, 'ok': sum(1 for r in results if r and r.get('ok')),
            'failed': sum(1 for r in results if not (r and r.get('ok'))),
            'wallMs': round(wall, 2), 'latencyMs': {'median': round(percentile(lat,.5),2) if lat else None,
            'p95': round(percentile(lat,.95),2) if lat else None, 'min': round(min(lat),2) if lat else None,
            'max': round(max(lat),2) if lat else None}, 'childStats': stats,
            'errors': sorted(set(str(r.get('error')) for r in results if r and not r.get('ok')))}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--product-root', default=os.environ.get('PRODUCT_ROOT', '/workspace/repo'))
    ap.add_argument('--runs', type=int, default=5)
    ap.add_argument('--out', default='')
    args = ap.parse_args()
    root = Path(args.product_root).resolve()
    levels = [1, 4, 8, 16, 32, 64]
    samples = {}
    for level in levels:
        run_level(root, level)  # warm-up
        samples[level] = [run_level(root, level) for _ in range(args.runs)]
    summary = {}
    for level, rows in samples.items():
        keys = ['ok', 'failed', 'wallMs']
        summary[level] = {
            'concurrency': level,
            'runs': args.runs,
            'ok': [r['ok'] for r in rows],
            'failed': [r['failed'] for r in rows],
            'wallMsMedian': round(percentile([r['wallMs'] for r in rows], .5), 2),
            'wallMsRange': [round(min(r['wallMs'] for r in rows),2), round(max(r['wallMs'] for r in rows),2)],
            'p95Median': round(percentile([r['latencyMs']['p95'] for r in rows if r['latencyMs']['p95'] is not None], .5), 2),
            'peakChildActive': max((r['childStats'] or {}).get('peak', 0) for r in rows),
            'maxErrors': rows[0]['errors'],
        }
    boundary = run_level(root, 65)
    result = {'module': 'bot-fd-transport.mjs + bot-fd-ingress.mjs', 'maxConnections': 64,
              'summary': summary, 'boundary65': boundary}
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out: Path(args.out).write_text(text, encoding='utf-8')
    print(text)

if __name__ == '__main__':
    main()
