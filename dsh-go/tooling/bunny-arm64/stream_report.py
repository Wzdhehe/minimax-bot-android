# SPDX-License-Identifier: AGPL-3.0-only
"""Summarize complete replay.mjs runs. Quantiles are per independent group."""
import argparse
import json
import math
from pathlib import Path

from device import stats
from gate import require


def number(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def summarize(rows, rounds):
    require(1 <= rounds <= 100, 'wrong_round_count')
    groups = {n: [] for n in (1, 2, 4)}
    seen = set()
    for row in rows:
        n, r = row['width'], row['round']
        require(row['kind'] == 'host-synthetic' and type(n) is int and n in groups and
                type(r) is int and 1 <= r <= rounds and (n, r) not in seen, 'unexpected_group')
        seen.add((n, r))
        streams = row['streams']
        require(len(streams) == n, 'stream_count_mismatch')
        values = {k: row[k] for k in ['elapsedMs', 'eventsPerSecond', 'cpuPercentOneCore', 'peakRssKiB']}
        require(all(number(v) for v in values.values()), 'invalid_metric')
        require(math.isclose(row['elapsedMs'] * row['eventsPerSecond'], 100000*n), 'rate_mismatch')
        for stream in streams:
            times = [stream[k] for k in ['queueMs', 'firstMs', 'lastMs', 'closedMs']]
            require(all(number(t) for t in times) and times == sorted(times) and times[-1] <= row['elapsedMs'],
                    'invalid_times')
            gaps = stream['gapsMs']
            require(len(gaps) == 99 and all(number(v) for v in gaps) and
                    math.isclose(sum(gaps), times[2]-times[1], abs_tol=1e-5), 'invalid_gaps')
        for key in ('queueMs', 'firstMs', 'closedMs'):
            values['max_' + key] = max(s[key] for s in streams)
        values['max_gap_ms'] = max(max(s['gapsMs']) for s in streams)
        groups[n].append(values)
    require(len(seen) == 3*rounds, 'incomplete_run')
    return {n: {k: stats([row[k] for row in items]) for k in items[0]} for n, items in groups.items()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--rounds', type=int, required=True)
    args = parser.parse_args()
    with args.input.open(encoding='utf8') as f:
        print(json.dumps(summarize(map(json.loads, f), args.rounds), indent=2))
