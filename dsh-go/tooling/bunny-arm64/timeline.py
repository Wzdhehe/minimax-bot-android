# SPDX-License-Identifier: AGPL-3.0-only
"""Summarize Flutter timeline durations without emitting args, labels or chat data."""
import argparse
import json
from pathlib import Path

from device import stats


def analyze(trace, hz):
    if not 1 <= hz <= 500:
        raise ValueError('invalid refresh rate')
    groups = {'Frame': [], 'GPURasterizer::Draw': [], 'Rasterizer::Draw': []}
    pending = {}
    incomplete = 0
    events = trace if isinstance(trace, list) else trace['traceEvents']
    for e in events:
        name = e.get('name')
        key = (e.get('pid'), e.get('tid'))
        phase = e.get('ph')
        if phase == 'B':
            pending.setdefault(key, []).append((name, e.get('ts')))
            continue
        if phase == 'E' and pending.get(key):
            name, start = pending[key].pop()
            if name not in groups:
                continue
            duration = e['ts'] - start
        elif phase == 'X' and name in groups:
            duration = e['dur']
        else:
            continue
        if 0 <= duration < 1e10:
            groups[name].append(duration / 1000)
        else:
            incomplete += 1
    incomplete += sum(name in groups for stack in pending.values() for name, _ in stack)
    return {'hz': hz, 'invalid_or_unclosed': incomplete,
            'tracks': {k: dict(ms=stats(v), over_budget_fraction=sum(t > 1000/hz for t in v)/len(v))
                       for k, v in groups.items() if v}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('trace', type=Path)
    parser.add_argument('--hz', type=float, required=True)
    args = parser.parse_args()
    result = analyze(json.loads(args.trace.read_text(encoding='utf8')), args.hz)
    if not result['tracks']:
        raise SystemExit('No supported Flutter frame events')
    print(json.dumps(result, indent=2))
