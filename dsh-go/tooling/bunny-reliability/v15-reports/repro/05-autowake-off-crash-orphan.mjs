#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Shortest repro: process dies while model runs, user had auto_wake off during
// restart; fallback update is blocked by auto_wake=1 and re-enabling never
// recovers the claimed queue row.
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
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
const dir = mkdtempSync(join(scratch, 'repro-aw-'));
const file = join(dir, 'autowake.db');
const mods = await loadProduct(root);
const clock = createVirtualClock();
clock.install();
let code = 0;
let first;
try {
  first = await createWorld({mods, clock, dir, file, mainSessionId: 'main-1',
    autoWake: true, scope: () => 'proj', assess: () => new Promise(() => {})});
  const r = await first.deliver({sessionId: 'aw-task', state: 'completed', dedupeKey: 'round-1'});
  await clock.advance(2000);
  const startedCalls = first.modelCalls.length;
  first.abandon();
  first = null;
  const raw = new DatabaseSync(file);
  raw.exec('UPDATE bunny_workbench SET auto_wake=0 WHERE singleton=1');
  raw.close();
  const restarted = await createWorld({mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
    autoWake: false, scope: () => 'proj'});
  try {
    const recovery = {queue: restarted.queueRows(), journal: restarted.journalEntries()};
    await restarted.setAutoWake(true);
    await clock.advance(5000);
    const view = restarted.reportView(r.reportKey);
    const stranded = Boolean(view.queue && view.queue.claimed !== null && !view.batchReply &&
      recovery.journal.length === 0 && restarted.journalEntries().length === 0);
    const defect = stranded && restarted.modelCalls.length === 0;
    code = defect ? 1 : 0;
    console.log('REPRO autowake-off-crash: modelStartedBeforeCrash=' + (startedCalls === 1) +
      ' recoveryQueue=' + JSON.stringify(recovery.queue.map((q) => ({claimed: q.claimed, reply: q.reply}))) +
      ' recoveryJournal=' + recovery.journal.length +
      ' afterReenable=' + JSON.stringify({queue: view.queue ? {claimed: view.queue.claimed, reply: view.queue.reply} : null,
        batchReply: view.batchReply, calls: restarted.modelCalls.length}) +
      (defect ? ' DEFECT_REPRODUCED' : ' OK'));
  } finally {
    await restarted.close();
  }
} finally {
  first?.abandon();
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
process.exitCode = code;
