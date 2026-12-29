#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Minimal failure repro (expected exit 1 on V13 baseline): POST /notifications
// calls tasks.hasWakeWork(), which lists every task and reads wake state per
// task even when no task/approval/notice changed. Uses untouched scheduler module.
// Usage: node repro/notification-full-scan.mjs --product-root /path/to/product
import {createWorld} from '../lib/scheduler-world.mjs';
import {instrumentDb} from '../lib/measure.mjs';
import {resolveRoot} from '../lib/source.mjs';

const args = process.argv.slice(2);
resolveRoot(args[args.indexOf('--product-root') + 1] || '/workspace/repo');
const world = createWorld();
for (let i = 0; i < 64; i++) world.addTask('task-' + i, {content: 'task ' + i});
const meter = instrumentDb(world.rawDb);
const scheduler = world.scheduler();
await scheduler.hasWakeWork(); // cold: initializes missing runtime rows
meter.reset();
for (let i = 0; i < 5; i++) await scheduler.hasWakeWork();
const snap = meter.snapshot();
const perPoll = snap.total / 5;
console.log(JSON.stringify({case: 'notification-full-scan', baseline: 'V13', tasks: 64,
  dbCallsPerWarmPoll: perPoll, top: snap.top.slice(0, 3)}, null, 2));
await scheduler.close();
if (perPoll <= 2) process.exit(0);
console.error('DEFECT: every notification poll performs per-task DB work (' + perPoll + ' calls for 64 tasks)');
process.exit(1);
