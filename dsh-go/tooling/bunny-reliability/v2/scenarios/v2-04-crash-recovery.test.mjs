// SPDX-License-Identifier: AGPL-3.0-only
// V2.2 crash & restart recovery: at least 200 real SIGKILL injections across
// 8 durable stages. Each injection kills a child process holding real SQLite
// and task state, then a fresh child process recovers and reports the outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crashInjection, CRASH_STAGES } from '../helpers/crash-runner.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const PER_STAGE = Number(process.env.V2_CRASH_PER_STAGE ?? 26);
const BASE_SEED = Number(process.env.V2_SEED ?? 20261226);

function checkStage(result) {
  const { stage, out } = result;
  assert.ok(Array.isArray(out.integrity) && out.integrity.length === 1 && out.integrity[0] === 'ok',
    stage + ': PRAGMA integrity_check must be ok');
  if (stage === 'before_create') {
    assert.equal(out.taskExistedBefore, false, 'before_create: no task before the crash');
    assert.equal(out.afterCreate.state, 'completed', 'before_create: task created after restart runs once');
    assert.equal(out.afterCreate.submissions, 1);
  } else if (stage === 'after_create') {
    assert.equal(out.before?.state, 'queued', 'after_create: queued task survives the crash');
    assert.equal(out.after?.state, 'completed');
    assert.equal(out.after?.submissions, 1, 'after_create: recovered queued task starts exactly once');
  } else if (stage === 'running') {
    assert.equal(out.before?.state, 'running', 'running: task was running when killed');
    assert.equal(out.after?.state, 'failed', 'running: restart marks the interrupted task explicitly failed');
    assert.equal(out.after?.error, 'bunny_task_interrupted');
    assert.equal(out.after?.submissions, 0, 'running: interrupted turn is never replayed');
  } else if (stage === 'approval_waiting') {
    assert.equal(out.before?.state, 'waiting_approval');
    assert.equal(out.afterRecoverState, 'waiting_approval', 'approval_waiting: pending approval survives restart');
    assert.equal(out.afterResolve.state, 'completed', 'approval_waiting: one approval resumes and completes');
    assert.equal(out.afterResolve.submissions, 1, 'approval_waiting: exactly one fresh round after approval');
    assert.equal(out.requests[0].status, 'answered');
    assert.equal(out.requests[0].decision, 'allow');
  } else if (stage === 'approval_resolved') {
    assert.equal(out.before?.state, 'running');
    assert.equal(out.afterRecoverState, 'failed', 'approval_resolved: consumed approval round is not replayed');
    assert.notEqual(out.secondResolve, 'accepted', 'approval_resolved: an already consumed approval cannot be re-applied');
    assert.equal(out.requests[0].decision, 'allow');
    assert.equal(out.requests[0].status, 'answered');
  } else if (stage === 'approval_denied') {
    assert.equal(out.afterRecoverState, 'failed');
    assert.notEqual(out.secondResolve, 'accepted', 'approval_denied: a denied approval stays closed');
    assert.equal(out.requests[0].decision, 'deny', 'approval_denied: denial survives restart');
    assert.equal(out.requests[0].outcome, 'denied');
  } else if (stage === 'completed') {
    assert.equal(out.before?.state, 'completed');
    assert.equal(out.after?.state, 'completed', 'completed: completed task stays completed');
    assert.equal(out.after?.submissions, 0, 'completed: completed task is never re-executed');
  } else if (stage === 'compaction_committed') {
    assert.equal(out.summary?.version, 1, 'compaction_committed: committed summary survives restart');
    assert.equal(out.summary?.hasMarker, true);
    assert.equal(out.notes?.length, 1, 'compaction_committed: ledger items survive restart');
    assert.equal(out.duplicateCommit, 'conflict', 'compaction_committed: a stale-version duplicate commit is rejected');
    assert.equal(out.summaryVersionAfter, 1);
  } else {
    throw Error('unknown stage ' + stage);
  }
}

test('V2-04 crash recovery: at least 200 SIGKILL injections across 8 durable stages', { timeout: 290000 }, async () => {
  const perStage = PER_STAGE;
  if (process.env.V2_CRASH_ALLOW_SMALL !== '1') {
    assert.ok(perStage * CRASH_STAGES.length >= 200, 'insufficient injections configured: ' + perStage * CRASH_STAGES.length);
  }
  const stats = {};
  const started = Date.now();
  let total = 0;
  for (let s = 0; s < CRASH_STAGES.length; s++) {
    const stage = CRASH_STAGES[s];
    const stat = { injections: 0, killed: 0, failures: [] };
    for (let i = 0; i < perStage; i++) {
      const iter = BASE_SEED + s * 1000 + i;
      let result;
      try {
        result = await crashInjection({ stage, iter });
      } catch (error) {
        stat.failures.push(String(error?.message ?? error).slice(0, 500));
        continue;
      }
      total++;
      stat.injections++;
      if (result.killed) stat.killed++;
      assert.equal(result.killed, true, stage + ' #' + i + ': the child must actually die by SIGKILL');
      try {
        checkStage(result);
      } catch (error) {
        stat.failures.push('#' + i + ': ' + String(error?.message ?? error).slice(0, 500));
      }
    }
    stats[stage] = stat;
    assert.equal(stat.failures.length, 0, stage + ' failures: ' + stat.failures.slice(0, 3).join(' | '));
  }
  if (process.env.V2_CRASH_ALLOW_SMALL !== '1') assert.ok(total >= 200, 'cumulative fault injections at least 200, got ' + total);
  const summary = {
    totalInjections: total, perStage, stages: CRASH_STAGES.length,
    wallMs: Date.now() - started, seed: BASE_SEED,
    stats: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { injections: v.injections, killed: v.killed, failures: v.failures.length }])),
  };
  console.log('V2BENCH ' + JSON.stringify({ kind: 'crash-recovery', ...summary }));
  const dir = process.env.V2_RESULT_DIR;
  if (dir) {
    try { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'crash-recovery.json'), JSON.stringify({ kind: 'crash-recovery', ...summary }, null, 2) + '\n'); } catch {}
  }
});
