#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Shortest repro: state='stopped' report card is delivered/queryable but the
// bunny_chief_queue trigger only enqueues completed/failed.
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
const dir = mkdtempSync(join(scratch, 'repro-stopped-'));
const mods = await loadProduct(root);
const clock = createVirtualClock();
clock.install();
let code = 0;
try {
  const world = await createWorld({mods, clock, dir, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'project-a'});
  try {
    const stopped = await world.deliver({sessionId: 'stop-1', state: 'stopped', dedupeKey: 'round-stop'});
    const done = await world.deliver({sessionId: 'done-1', state: 'completed', dedupeKey: 'round-done'});
    await clock.advance(2000);
    const view = world.reportView(stopped.reportKey);
    const inModel = world.modelCalls.some((call) => call.rows.some((r) => r.id === 'stop-1'));
    const cardQueryable = view.record?.deliveredAtMs > 0 && view.messageRows === 1 && view.annotated;
    const defect = !view.queue || !inModel || !view.batchReply;
    code = defect ? 1 : 0;
    console.log('REPRO stopped-report: cardQueryable=' + cardQueryable +
      ' queueRow=' + Boolean(view.queue) + ' inModelBatch=' + inModel +
      ' batchReply=' + JSON.stringify(view.batchReply) +
      ' completedReply=' + Boolean(world.reportView(done.reportKey).batchReply) +
      (defect ? ' DEFECT_REPRODUCED' : ' OK'));
  } finally {
    await world.close();
  }
} finally {
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
