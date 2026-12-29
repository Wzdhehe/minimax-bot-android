// SPDX-License-Identifier: AGPL-3.0-only
import {createChecks} from '../lib/checks.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {join} from 'node:path';

function rollingMax(times, windowMs = 60000) {
  let max = 0;
  for (let i = 0; i < times.length; i++) {
    let n = 0;
    for (let j = i; j < times.length; j++) if (times[j] - times[i] < windowMs) n++;
    max = Math.max(max, n);
  }
  return max;
}

export const aggregateScenario = {
  id: 'aggregate-2s-real-entry',
  title: '真实 wakeRuntime(2000) 入口：2 秒聚合、忙时让路、结果可查',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'aggregate');
    let world;
    try {
      world = await createWorld({mods: ctx.mods, clock, dir, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'project-a'});
      const r1 = await world.deliver({sessionId: 't1', state: 'completed', dedupeKey: 'round-1'});
      await clock.advance(1200);
      const r2 = await world.deliver({sessionId: 't2', state: 'failed', error: 'task_failed', dedupeKey: 'round-1'});
      const atBefore = clock.now();
      await clock.advance(799);
      const callsAt1999 = world.modelCalls.length;
      const pendingAt1999 = clock.pending();
      await clock.advance(1);
      const callsAt2000 = world.modelCalls.length;
      const call = world.modelCalls[0];
      const v1 = world.reportView(r1.reportKey);
      const v2 = world.reportView(r2.reportKey);
      c.check('no-model-call-before-2000ms', callsAt1999 === 0, 0, callsAt1999,
        {at: atBefore + 799, pendingTimers: pendingAt1999});
      c.check('single-aggregated-call-at-2000ms', callsAt2000 === 1, 1, callsAt2000);
      c.check('batch-contains-both-reports', call?.rows.length === 2 &&
        call.rows.some((r) => r.id === 't1') && call.rows.some((r) => r.id === 't2'),
        2, call?.rows.map((r) => r.id) || []);
      const expectedAt = 1700000000000 + 2000;
      c.check('batch-time-equals-first-due', call?.at === expectedAt && world.results[0]?.at === expectedAt,
        expectedAt, {callAt: call?.at, resultAt: world.results[0]?.at});
      c.check('no-later-report-extends-window', call?.at === clock.now(), clock.now(), call?.at);
      c.check('both-cards-queryable-while-pending-and-after', v1.record?.deliveredAtMs > 0 && v2.record?.deliveredAtMs > 0 &&
        v1.messageRows === 1 && v2.messageRows === 1 && v1.annotated && v2.annotated,
        'both records delivered + 1 message + annotated', {v1: {record: v1.record, messageRows: v1.messageRows, annotated: v1.annotated}, v2: {record: v2.record, messageRows: v2.messageRows, annotated: v2.annotated}});
      c.check('batch-reply-queryable-for-both', Boolean(v1.batchReply) && Boolean(v2.batchReply) && v1.batchReply === v2.batchReply,
        'same non-empty batch reply', {v1: v1.batchReply, v2: v2.batchReply});
      c.check('both-reports-model-delivered-acked', v1.record?.modelDelivered === true && v2.record?.modelDelivered === true,
        true, {v1: v1.record?.modelDelivered, v2: v2.record?.modelDelivered});
      return {
        status: c.status(), checks: c.checks,
        evidence: {
          virtualStart: 1700000000000,
          reportKeys: [r1.reportKey, r2.reportKey],
          calls: world.modelCalls,
          results: world.results,
          timeline: world.log,
          queue: world.queueRows(),
        },
      };
    } finally {
      await world?.close();
      clock.restore();
    }
  },
};

export const rollingScenario = {
  id: 'rolling-minute-three-batches',
  title: '滚动 60 秒最多 3 批的真实入口（对照官方 report.service schedule）',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'rolling');
    let world;
    try {
      world = await createWorld({mods: ctx.mods, clock, dir, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'project-a'});
      const keys = [];
      // Deliver one batch at a time through the real 2000 ms wakeRuntime entry.
      for (let i = 0; i < 5; i++) {
        const r = await world.deliver({sessionId: 'roll-' + i, state: 'completed', dedupeKey: 'round-' + i});
        keys.push(r.reportKey);
        await clock.advance(2000);
        await clock.advance(1);
      }
      const callTimes = world.modelCalls.map((x) => x.at);
      const withinMinute = rollingMax(callTimes, 60000);
      const first = callTimes[0];
      const fourthWait = callTimes[3] !== undefined && first !== undefined ? callTimes[3] - first : null;
      c.check('rolling-minute-three-batch-limit', withinMinute <= 3, '<=3 model batches in any rolling 60s',
        withinMinute, {callTimes});
      c.check('fourth-batch-waits-for-window', fourthWait !== null && fourthWait >= 60000,
        '>=60000ms after first batch', fourthWait, {callTimes});
      // Ensure delayed reports are not starved: advance well past one minute and check all 5 answered.
      await clock.advance(120000);
      const replies = keys.map((k) => world.reportView(k).chiefReply ?? world.reportView(k).batchReply);
      c.check('all-delayed-batches-eventually-answered', replies.every(Boolean) && world.modelCalls.length === 5,
        '5 batches answered after window', {calls: world.modelCalls.length, answers: replies.filter(Boolean).length});
      return {
        status: c.status(), checks: c.checks,
        evidence: {
          virtualNowAtEnd: clock.now(),
          callTimes, withinMinute, fourthWait,
          calls: world.modelCalls,
          results: world.results,
          queue: world.queueRows(),
          timeline: world.log,
        },
      };
    } finally {
      await world?.close();
      clock.restore();
    }
  },
};

export const stoppedScenario = {
  id: 'stopped-report-parity',
  title: '停止事件作为任务报告进入异步汇报（官方 REPORTED_ROUND_STATES 含 stopped）',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'stopped');
    let world;
    try {
      world = await createWorld({mods: ctx.mods, clock, dir, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'project-a'});
      const stopped = await world.deliver({sessionId: 'stop-1', state: 'stopped', dedupeKey: 'round-stop'});
      const done = await world.deliver({sessionId: 'done-1', state: 'completed', dedupeKey: 'round-done'});
      await clock.advance(2000);
      const vStop = world.reportView(stopped.reportKey);
      const vDone = world.reportView(done.reportKey);
      c.check('stopped-card-queryable', vStop.record?.state === 'stopped' && vStop.record?.deliveredAtMs > 0 &&
        vStop.messageRows === 1 && vStop.annotated, true,
        {record: vStop.record, messageRows: vStop.messageRows, annotated: vStop.annotated});
      c.check('stopped-enqueued-for-chief-wake', Boolean(vStop.queue),
        true, vStop.queue || null);
      c.check('stopped-included-in-model-batch', world.modelCalls.some((call) => call.rows.some((r) => r.id === 'stop-1')),
        true, world.modelCalls.map((x) => x.rows.map((r) => r.id)));
      c.check('stopped-has-chief-reply', Boolean(vStop.batchReply),
        'non-empty reply', vStop.batchReply);
      c.check('completed-still-reported', Boolean(vDone.batchReply) || Boolean(vDone.chiefReply),
        true, {queue: vDone.queue, batchReply: vDone.batchReply});
      return {
        status: c.status(), checks: c.checks,
        evidence: {
          stopped: vStop, completed: vDone,
          calls: world.modelCalls, queue: world.queueRows(), timeline: world.log,
        },
      };
    } finally {
      await world?.close();
      clock.restore();
    }
  },
};
