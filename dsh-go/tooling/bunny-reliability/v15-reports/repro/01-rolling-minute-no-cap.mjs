#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Shortest repro: Preview wakeRuntime entry never enforces the official
// rolling 60s / 3-batch cap (legacy createReportWake is not wired).
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveRoot, loadProduct} from '../lib/source.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const rootArg = args.includes('--root') ? args[args.indexOf('--root') + 1] : join(here, '../../../..');
const root = resolveRoot(rootArg);
const scratch = process.env.V15_SCRATCH || join(here, '.scratch');
if (!existsSync(scratch)) mkdirSync(scratch, {recursive: true});
const dir = mkdtempSync(join(scratch, 'repro-roll-'));
const mods = await loadProduct(root);
const clock = createVirtualClock();
clock.install();
let code = 0;
try {
  const world = await createWorld({mods, clock, dir, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'project-a'});
  try {
    for (let i = 0; i < 5; i++) {
      await world.deliver({sessionId: 'roll-' + i, state: 'completed', dedupeKey: 'round-' + i});
      await clock.advance(2000);
      await clock.advance(1);
    }
    const times = world.modelCalls.map((x) => x.at);
    let withinMinute = 0;
    for (let i = 0; i < times.length; i++) {
      let n = 0;
      for (let j = i; j < times.length; j++) if (times[j] - times[i] < 60000) n++;
      withinMinute = Math.max(withinMinute, n);
    }
    const defect = withinMinute > 3;
    code = defect ? 1 : 0;
    console.log('REPRO rolling-minute: batchesWithin60s=' + withinMinute +
      ' totalBatches=' + times.length + ' callTimes=' + JSON.stringify(times) +
      ' expectedMax=3' + (defect ? ' DEFECT_REPRODUCED' : ' OK'));
  } finally {
    await world.close();
  }
} finally {
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
