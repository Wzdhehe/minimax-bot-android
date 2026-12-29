#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Shortest repro: ungrouped batch already in assess() still writes its old
// synthesis after the same task reports a newer round.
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
const dir = mkdtempSync(join(scratch, 'repro-stale-u-'));
const mods = await loadProduct(root);
const clock = createVirtualClock();
clock.install();
let code = 0;
let release;
const gate = new Promise((resolve) => { release = resolve; });
try {
  let call = 0;
  const world = await createWorld({mods, clock, dir, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'proj',
    assess: async () => (call++ === 0 ? gate.then(() => 'STALE-OLD-REPLY') : 'FRESH-NEW-REPLY')});
  try {
    const r1 = await world.deliver({sessionId: 't1', state: 'completed', dedupeKey: 'round-1'});
    await clock.advance(2000);
    const startedCall = world.modelCalls.length;
    const r2 = await world.deliver({sessionId: 't1', state: 'completed', dedupeKey: 'round-2'});
    release();
    await clock.advance(1);
    await clock.advance(2500);
    const oldView = world.reportView(r1.reportKey);
    const newView = world.reportView(r2.reportKey);
    const staleWritten = oldView.chiefReply === 'STALE-OLD-REPLY' || oldView.batchReply === 'STALE-OLD-REPLY';
    const defect = staleWritten;
    code = defect ? 1 : 0;
    console.log('REPRO stale-ungrouped: firstBatchStarted=' + (startedCall === 1) +
      ' oldReply=' + JSON.stringify(oldView.chiefReply || oldView.batchReply) +
      ' newReply=' + JSON.stringify(newView.chiefReply || newView.batchReply) +
      (defect ? ' DEFECT_REPRODUCED' : ' OK'));
  } finally {
    release();
    await world.close();
  }
} finally {
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
