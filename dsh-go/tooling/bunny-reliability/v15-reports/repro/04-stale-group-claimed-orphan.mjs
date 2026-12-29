#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Shortest repro: grouped batch invalidated by a newer peer report leaves its
// claimed queue rows without reply or fallback; restart does not recover them.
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
const dir = mkdtempSync(join(scratch, 'repro-stale-g-'));
const file = join(dir, 'group.db');
const mods = await loadProduct(root);
const clock = createVirtualClock();
clock.install();
let code = 0;
let release;
const gate = new Promise((resolve) => { release = resolve; });
let world;
try {
  let call = 0;
  world = await createWorld({mods, clock, dir, file, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'proj',
    assess: async () => (call++ === 0 ? gate.then(() => 'STALE-GROUP-REPLY') : 'FRESH-GROUP-REPLY')});
  const r1 = await world.deliver({sessionId: 'g1', state: 'completed', dedupeKey: 'round-1', dispatch: 'dispatch-1'});
  const r2 = await world.deliver({sessionId: 'g2', state: 'completed', dedupeKey: 'round-1', dispatch: 'dispatch-1'});
  await clock.advance(2000);
  const r3 = await world.deliver({sessionId: 'g2', state: 'completed', dedupeKey: 'round-2', dispatch: 'dispatch-1'});
  release();
  await clock.advance(1);
  await clock.advance(2500);
  const orphanOf = (view) => Boolean(view.queue && view.queue.claimed !== null && !view.batchReply);
  const before = {r1: world.reportView(r1.reportKey), r2: world.reportView(r2.reportKey), r3: world.reportView(r3.reportKey)};
  await world.close();
  world = null;
  const restarted = await createWorld({mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'proj'});
  try {
    await clock.advance(4000);
    const after = {r1: restarted.reportView(r1.reportKey), r2: restarted.reportView(r2.reportKey), r3: restarted.reportView(r3.reportKey)};
    const orphanBefore = orphanOf(before.r1) || orphanOf(before.r2);
    const orphanAfter = orphanOf(after.r1) || orphanOf(after.r2);
    const defect = orphanBefore || orphanAfter;
    code = defect ? 1 : 0;
    const shape = (v) => ({claimed: v.queue?.claimed ?? null, reply: v.chiefReply, batchReply: v.batchReply});
    console.log('REPRO stale-group-orphan: orphanBeforeRestart=' + orphanBefore +
      ' orphanAfterRestart=' + orphanAfter +
      ' shape=' + JSON.stringify({before: {old1: shape(before.r1), old2: shape(before.r2)},
        after: {old1: shape(after.r1), old2: shape(after.r2), new3: shape(after.r3)}}) +
      (defect ? ' DEFECT_REPRODUCED' : ' OK'));
  } finally {
    await restarted.close();
  }
} finally {
  release();
  await world?.close();
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
