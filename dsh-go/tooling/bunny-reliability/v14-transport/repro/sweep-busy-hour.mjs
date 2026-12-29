#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Minimal failure repro (expected exit 1 on V13 baseline): a busy() transition
// during sweep's await tasks() consumes the 1h slot and delays cleanup by 1h.
// Usage: node repro/sweep-busy-hour.mjs --product-root /path/to/product
import {run} from '../tests/history-sweep.mjs';
import {resolveRoot} from '../lib/source.mjs';

const args = process.argv.slice(2);
const root = resolveRoot(args[args.indexOf('--product-root') + 1] || '/workspace/repo');
const result = await run({root});
const c = result.cases.busyRace;
console.log(JSON.stringify({case: 'sweep-busy-hour', baseline: 'V13', ...c}, null, 2));
if (!c.defect) process.exit(0);
console.error('DEFECT: job remains after one full hour because nextSweep was set before await tasks()/busy() recheck');
process.exit(1);
