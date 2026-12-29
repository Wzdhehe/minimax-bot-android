// SPDX-License-Identifier: AGPL-3.0-only
// Actual bunny-task-scheduler.mjs driven by the V12 independent fixture kernel
// (attribution kept in lib/scheduler-world.mjs; extracted, not merged).
import {createWorld} from '../lib/scheduler-world.mjs';
import {instrumentDb, bytes, summarize, nowMs} from '../lib/measure.mjs';

export async function run({root, runs = 5}) {
  const out = {module: 'bunny-task-scheduler.mjs', cases: {}, payloads: {}};

  // Notification poll with online=true calls hasWakeWork() (bunny-preview.mjs:2166-2168),
  // which enumerates all visible task views and reads per-task runtime state.
  for (const taskCount of [0, 1, 4, 64, 256]) {
    const coldSamples = [], warmSamples = [], coldDb = [], warmDb = [];
    let top = [];
    for (let round = 0; round < runs + 1; round++) {
      const world = createWorld();
      for (let i = 0; i < taskCount; i++) {
        world.addTask('task-' + i, {content: '后台任务 ' + i, queuedAt: 1000 + i});
      }
      const meter = instrumentDb(world.rawDb);
      const sch = world.scheduler();
      meter.reset();
      const t0 = nowMs();
      const cold = await sch.hasWakeWork();
      const coldMs = nowMs() - t0;
      const coldSnap = meter.snapshot();
      meter.reset();
      const t1 = nowMs();
      let warm = false;
      for (let i = 0; i < 10; i++) warm = await sch.hasWakeWork();
      const warmMs = (nowMs() - t1) / 10;
      const warmSnap = meter.snapshot();
      // Warm-up round discarded.
      if (round === 0) {
        await sch.close();
        continue;
      }
      coldSamples.push(coldMs);
      warmSamples.push(warmMs);
      coldDb.push(coldSnap.total);
      warmDb.push(warmSnap.total / 10);
      top = warmSnap.top.slice(0, 5).map(x => ({n: x.n / 10, sql: x.sql}));
      if (round === 1) {
        out.cases['wake' + taskCount] = {
          taskCount, coldResult: cold, warmResult: warm,
          coldDbCalls: coldSnap.total, coldDbWrites: coldSnap.run,
          warmDbCallsPerPoll: warmSnap.total / 10, warmReadsPerPoll: warmSnap.get / 10,
          warmWritesPerPoll: warmSnap.run / 10,
          coldMs: summarize([coldMs]), warmMs: summarize(warmSamples),
          coldDbCallsSummary: summarize(coldDb), warmDbCallsSummary: summarize(warmDb),
          top,
        };
      }
      await sch.close();
    }
    const c = out.cases['wake' + taskCount];
    c.coldMs = summarize(coldSamples);
    c.warmMs = summarize(warmSamples);
    c.coldDbCallsSummary = summarize(coldDb);
    c.warmDbCallsSummary = summarize(warmDb);
  }

  // Inbox path itself: listWaitingTasks + listRequests (no historical task scan).
  for (const waiting of [0, 4]) {
    const world = createWorld();
    for (let i = 0; i < waiting; i++) world.addTask('wait-' + i, {content: '等待 ' + i});
    for (let i = 0; i < 60; i++) world.addTask('done-' + i, {content: '历史 ' + i, completion: {state: 'completed', by: 'worker', at: 1000, reason: 'ok'}});
    const meter = instrumentDb(world.rawDb);
    const sch = world.scheduler();
    // Force creation/initialization of runtime rows for all tasks, then simulate
    // a waiting state only for the first 'waiting' tasks.
    await sch.hasWakeWork();
    for (let i = 0; i < waiting; i++) {
      world.rawDb.prepare('UPDATE bunny_task_runtime SET state=? WHERE session_id=?').run('waiting_approval', 'wait-' + i);
    }
    meter.reset();
    const waitingRows = await sch.listWaitingTasks();
    const active = await sch.hasActiveTasks();
    const snap = meter.snapshot();
    out.cases['inboxDb' + waiting] = {
      waitingTasks: waiting, historyTasks: 60, waitingRows: waitingRows.length,
      active, dbCalls: snap.total, dbReads: snap.get, dbWrites: snap.run,
      top: snap.top.map(x => ({n: x.n, sql: x.sql})),
    };
    await sch.close();
  }

  // Notification response payload: full events array up to 256 retained notices
  // (bunny-preview.mjs:1481-1484,2144-2169). No revision or unchanged form exists.
  for (const count of [0, 16, 64, 256]) {
    const events = Array.from({length: count}, (_, i) => ({
      id: 'notice_' + i, kind: i % 2 ? 'completed' : 'mainAsk', sessionId: i % 2 ? 'task-' + i : 'main',
    }));
    const pending = Array.from({length: 4}, (_, i) => ({
      sessionId: 'task-' + i, kind: 'permission', id: 'perm_' + i, expiresAtMs: 1800000000000,
    }));
    const response = {events, pending, wake: {active: true, at: 0, nextAtMs: 0, networkAtMs: 0}};
    out.payloads['notifications' + count] = {events: count, pending: 4, bytes: bytes(response)};
  }
  return out;
}
