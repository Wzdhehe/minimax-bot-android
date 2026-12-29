#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Minimal failure repro (expected exit 1 on V13 baseline): every progress
// increment reloads /state with refreshInbox=true, which immediately refreshes
// /task/inbox and resets its idle backoff. Mirrors bunny_home.dart:1400-1402,
// 1114/1307-1311, 1480-1484 and measures the 60s/120-token scenario.
// Usage: node repro/progress-token-amplification.mjs
import {simulate} from '../lib/sim.mjs';

const r = simulate('token_by_token_60s', {seed: 1});
const counts = Object.fromEntries(Object.entries(r.stats).map(([k, v]) => [k, v.requests]));
console.log(JSON.stringify({case: 'progress-token-amplification', baseline: 'V13', counts,
  note: '60s / 120 progress increments; behavior mirror of untouched Dart source'}, null, 2));
const defect = counts.progress >= 120 && counts.state >= 120 && counts.inbox >= 120;
if (!defect) process.exit(0);
console.error('DEFECT: each token causes one full /state reload plus one immediate /task/inbox request and resets inbox idle');
process.exit(1);
