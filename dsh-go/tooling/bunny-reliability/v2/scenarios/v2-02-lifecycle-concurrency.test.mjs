// SPDX-License-Identifier: AGPL-3.0-only
// V2.1 lifecycle + concurrency matrix (1/2/4/8) on the real task scheduler and
// real SQLite state machines. Fake loopback model stream only; host numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLifecycleLimit } from '../helpers/lifecycle-runner.mjs';

const SEED = Number(process.env.V2_SEED ?? 20261226);
const TASKS_PER_LIMIT = Number(process.env.V2_LIFECYCLE_TASKS ?? 250);

test('V2-02 lifecycle matrix concurrency 1/2/4/8 completes at least 1000 tasks', { timeout: 280000 }, async () => {
  const limits = [1, 2, 4, 8];
  const runs = [];
  for (const limit of limits) {
    const result = await runLifecycleLimit({ limit, tasks: TASKS_PER_LIMIT, seed: SEED + limit, timeoutMs: 200000 });
    runs.push(result);
    assert.equal(result.stuck, 0, 'limit ' + limit + ': no task may stay unfinished');
    assert.equal(result.lostReports, 0, 'limit ' + limit + ': every terminal task reports once');
    assert.equal(result.duplicateEnded, 0, 'limit ' + limit + ': completed/failed tasks end once');
    assert.equal(result.duplicateTasks, 0, 'limit ' + limit + ': every task runs the expected number of rounds');
    assert.equal(result.errorCount, 0, 'limit ' + limit + ': no driver-level errors: ' + JSON.stringify(result.errors.slice(0, 3)));
    assert.ok(result.brokerMaxActive <= limit, 'limit ' + limit + ': broker overlap never exceeds the configured limit');
    assert.equal(result.observedMaxInflight <= limit, true, 'limit ' + limit + ': inflight rounds bounded');
    assert.ok(result.completed > 0);
  }
  const totalTasks = runs.reduce((sum, r) => sum + r.tasks, 0);
  assert.ok(totalTasks >= 1000, 'cumulative lifecycle tasks at least 1000, got ' + totalTasks);
  const summary = {
    seed: SEED, tasksPerLimit: TASKS_PER_LIMIT, totalTasks,
    limits: runs.map(r => ({
      limit: r.limit, tasks: r.tasks, wallMs: r.wallMs,
      completed: r.completed, failed: r.failed, cancelled: r.cancelled, stuck: r.stuck,
      queueWaitMs: r.queueWaitMs, durationMs: r.durationMs,
      brokerMaxActive: r.brokerMaxActive, observedMaxInflight: r.observedMaxInflight,
      duplicateTasks: r.duplicateTasks, lostReports: r.lostReports, duplicateEnded: r.duplicateEnded,
      errorCount: r.errorCount, outcomesByKind: r.outcomesByKind,
    })),
  };
  console.log('V2BENCH ' + JSON.stringify({ kind: 'lifecycle-matrix', ...summary }));
});
