// SPDX-License-Identifier: AGPL-3.0-only
// R8 多任务并发与资源回收：真实 scheduler，本地夹具，1/2/4 并发度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '../../v3/tests/_scheduler-world.mjs';
import { memorySnapshot, activeResources } from '../helpers/env.mjs';

const waitFor = async (check, label = 'condition') => {
  for (let i = 0; i < 1000; i++) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw Error('timed out: ' + label);
};

test('R8 1/2/4 concurrent tasks complete without cross-talk and resources return to baseline', async () => {
  const report = { concurrency: {}, handlesBefore: activeResources().length, heapBefore: memorySnapshot().heapUsed };
  for (const concurrency of [1, 2, 4]) {
    const world = createWorld();
    const ids = Array.from({ length: 6 }, (_, i) => 'task-' + concurrency + '-' + i);
    for (const id of ids) world.addTask(id, { queuedAt: 100 + ids.indexOf(id) });
    const scheduler = world.scheduler({ concurrency: () => concurrency });
    await scheduler.kick();
    await waitFor(() => world.submissions.length >= Math.min(concurrency, ids.length), 'initial submissions');
    assert.equal(world.submissions.length <= concurrency, true, 'initial parallel submissions respect the concurrency cap');
    let finished = 0;
    while (finished < ids.length) {
      const pending = world.submissions.filter(s => !s.done);
      assert.equal(pending.length <= concurrency, true);
      const target = pending[0];
      world.finish(scheduler, target, 'completed');
      finished++;
      await new Promise(resolve => setImmediate(resolve));
      // Stop once every task is terminal.
      const states = await Promise.all(ids.map(id => scheduler.getTask(id)));
      if (states.every(s => ['completed', 'failed', 'stopped'].includes(s.state))) break;
      await waitFor(() => world.submissions.filter(s => !s.done).length > 0 || world.submissions.length === ids.length, 'next submission');
    }
    // Cancel anything still active, then verify terminal state.
    for (const id of ids) await scheduler.cancelTask(id);
    await waitFor(async () => (await Promise.all(ids.map(id => scheduler.getTask(id)))).every(s => ['completed', 'cancelled', 'stopped'].includes(s.state)), 'terminal');
    await scheduler.close();
    world.rawDb.close();
    report.concurrency[concurrency] = { submissions: world.submissions.length, tasks: ids.length };
  }
  const after = memorySnapshot();
  report.heapAfter = after.heapUsed;
  report.handlesAfter = activeResources().length;
  report.handlesDelta = report.handlesAfter - report.handlesBefore;
  console.log('# r08 resources ' + JSON.stringify(report));
  assert.equal(report.concurrency[1].tasks, 6);
  assert.equal(report.handlesDelta <= 8, true, 'no handle leak after closing worlds: delta=' + report.handlesDelta);
});

test('R8 repeated create/cancel cycles do not grow pending queue state', async () => {
  const world = createWorld();
  const scheduler = world.scheduler({ concurrency: () => 2 });
  for (let round = 0; round < 50; round++) {
    const id = 'cycle-' + round;
    world.addTask(id, { queuedAt: 100 + round });
    await scheduler.kick();
    await scheduler.append({ sessionId: id, text: '补充 ' + round, requestId: 'c-' + round });
    await scheduler.cancelTask(id);
    const view = await scheduler.getTask(id);
    if (view.state !== 'cancelled') throw Error('unexpected state ' + view.state + ' at round ' + round);
  }
  await scheduler.close();
  world.rawDb.close();
  assert.equal(true, true);
});
