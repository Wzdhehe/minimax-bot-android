// SPDX-License-Identifier: AGPL-3.0-only
import {createChecks} from '../lib/checks.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {join} from 'node:path';

function mixEvents(n) {
  const states = [];
  if (n === 1) return ['completed'];
  if (n === 5) return ['completed', 'failed', 'stopped', 'completed', 'failed'];
  for (let i = 0; i < n; i++) {
    if (i < 8) states.push('completed');
    else if (i < 15) states.push('failed');
    else states.push('stopped');
  }
  return states;
}

export const busyScenario = {
  id: 'busy-main-injection-1-5-20',
  title: '主聊忙时注入 1/5/20 个完成、失败、停止事件：不抢占、结果可查、空闲后独立投递',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'busy');
    const subcases = [];
    try {
      for (const n of [1, 5, 20]) {
        const states = mixEvents(n);
        const world = await createWorld({mods: ctx.mods, clock, dir, name: 'busy-' + n,
          mainSessionId: 'main-' + n, autoWake: true, scope: () => 'project-busy'});
        try {
          world.setCurrent(true);
          const keys = [];
          for (let i = 0; i < n; i++) {
            const state = states[i];
            const r = await world.deliver({sessionId: 'b' + n + '-' + i, state,
              dedupeKey: 'round-' + i, ...(state === 'failed' ? {error: 'task_failed'} : {})});
            keys.push({key: r.reportKey, sessionId: 'b' + n + '-' + i, state});
          }
          const firesBefore = clock.stats().fired;
          const busyStart = clock.now();
          await clock.advance(30000);
          const busyTimerFires = clock.stats().fired - firesBefore;
          const callsWhileBusy = world.modelCalls.length;
          const viewsWhileBusy = keys.map((k) => ({...k, view: world.reportView(k.key)}));
          const allCardsQueryable = viewsWhileBusy.every((x) => x.view.record?.deliveredAtMs > 0 &&
            x.view.messageRows === 1 && x.view.annotated && x.view.record.state === x.state);
          const mainStillBusy = world.stateFlags.current === true;
          const idleAt = clock.now();
          world.setCurrent(false);
          await clock.advance(8000);
          const callsAfterIdle = world.modelCalls;
          const eligible = keys.filter((k) => k.state === 'completed' || k.state === 'failed');
          const stopped = keys.filter((k) => k.state === 'stopped');
          const covered = callsAfterIdle.flatMap((call) => call.rows.map((r) => r.key));
          const uniqueCovered = new Set(covered);
          const allEligibleCoveredOnce = eligible.every((k) => uniqueCovered.has(k.key)) &&
            covered.length === eligible.length && uniqueCovered.size === eligible.length;
          const stoppedNotSynthesized = stopped.every((k) => !uniqueCovered.has(k.key));
          const afterViews = keys.map((k) => ({...k, view: world.reportView(k.key)}));
          const eligibleBatchReplies = afterViews.filter((x) => x.state !== 'stopped')
            .every((x) => Boolean(x.view.batchReply));
          const eligibleModelDelivered = afterViews.filter((x) => x.state !== 'stopped')
            .every((x) => x.view.record?.modelDelivered === true);
          const firstCallDelay = callsAfterIdle[0]?.at !== undefined ? callsAfterIdle[0].at - idleAt : null;
          const batchSizes = callsAfterIdle.map((call) => call.rows.length);
          const result = {
            n,
            states,
            busyStart,
            busyDurationMs: 30000,
            busyTimerFires,
            idleAt,
            callsWhileBusy,
            callsAfterIdle: callsAfterIdle.length,
            batchSizes,
            firstCallDelayMs: firstCallDelay,
            eligibleCount: eligible.length,
            stoppedCount: stopped.length,
            allCardsQueryable,
            mainStillBusy,
            allEligibleCoveredOnce,
            stoppedNotSynthesized,
            eligibleBatchReplies,
            eligibleModelDelivered,
            calls: callsAfterIdle,
            results: world.results,
            views: afterViews.map((x) => ({sessionId: x.sessionId, state: x.state,
              record: x.view.record, queue: x.view.queue, batchReply: x.view.batchReply,
              chiefReply: x.view.chiefReply})),
            timeline: world.log,
          };
          subcases.push(result);
          c.check('busy.' + n + '.no-model-call-while-busy', callsWhileBusy === 0, 0, callsWhileBusy,
            {busyTimerFires});
          c.check('busy.' + n + '.main-turn-not-preempted', mainStillBusy, true, mainStillBusy);
          c.check('busy.' + n + '.all-cards-queryable', allCardsQueryable, true,
            viewsWhileBusy.filter((x) => !(x.view.record?.deliveredAtMs > 0 && x.view.messageRows === 1 && x.view.annotated)).map((x) => x.sessionId));
          c.check('busy.' + n + '.all-eligible-covered-once-after-idle', allEligibleCoveredOnce,
            {eligible: eligible.length}, {covered: covered.length, unique: uniqueCovered.size});
          c.check('busy.' + n + '.delivered-after-idle-within-500ms', firstCallDelay !== null && firstCallDelay <= 500,
            '<=500ms', firstCallDelay);
          c.check('busy.' + n + '.batch-sizes-within-unlimited-' + n, batchSizes.every((s) => s <= 5) &&
            batchSizes.reduce((a, b) => a + b, 0) === eligible.length, eligible.length, batchSizes);
          c.check('busy.' + n + '.eligible-results-queryable', eligibleBatchReplies && eligibleModelDelivered,
            true, {eligibleBatchReplies, eligibleModelDelivered});
          c.check('busy.' + n + '.stopped-not-synthesized-baseline-observed', stoppedNotSynthesized,
            true, stoppedNotSynthesized);
        } finally {
          await world.close();
        }
      }
      return {status: c.status(), checks: c.checks, evidence: {subcases}};
    } finally {
      clock.restore();
    }
  },
};

export const batchScenario = {
  id: 'batch-sizes-and-queryable',
  title: '1/5/20 事件的分批边界（未分组 5、同派工组 20）与结果可查',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'batch');
    const subcases = [];
    try {
      for (const spec of [
        {n: 1, grouped: true},
        {n: 5, grouped: true},
        {n: 20, grouped: true},
        {n: 20, grouped: false},
      ]) {
        const {n, grouped} = spec;
        const world = await createWorld({mods: ctx.mods, clock, dir,
          name: 'batch-' + (grouped ? 'g' : 'u') + n, mainSessionId: 'main-' + (grouped ? 'g' : 'u') + n,
          autoWake: true, scope: () => 'project-batch'});
        try {
          const keys = [];
          for (let i = 0; i < n; i++) {
            const state = i % 5 === 0 ? 'failed' : 'completed';
            const r = await world.deliver({sessionId: 'x-' + n + '-' + i, state,
              dedupeKey: 'round-' + i, ...(grouped ? {dispatch: 'dispatch-' + n} : {}),
              ...(state === 'failed' ? {error: 'task_failed'} : {})});
            keys.push({key: r.reportKey, sessionId: 'x-' + n + '-' + i, state});
          }
          const expectedBatches = grouped ? 1 : Math.ceil(n / 5);
          for (let i = 0; i < expectedBatches; i++) await clock.advance(2000);
          const calls = world.modelCalls;
          const batchSizes = calls.map((x) => x.rows.length);
          const covered = calls.flatMap((x) => x.rows.map((r) => r.key));
          const views = keys.map((k) => ({...k, view: world.reportView(k.key)}));
          const cardsOk = views.every((x) => x.view.record?.deliveredAtMs > 0 &&
            x.view.record.textLength > 0 && x.view.messageRows === 1 && x.view.annotated);
          const batchRepliesOk = views.every((x) => Boolean(x.view.batchReply));
          const modelDeliveredOk = views.every((x) => x.view.record?.modelDelivered === true);
          const uniqueCovered = new Set(covered);
          const noDup = covered.length === n && uniqueCovered.size === n;
          const expectedSizes = grouped ? [n] : Array.from({length: expectedBatches}, (_, i) =>
            Math.min(5, n - i * 5));
          const sizesOk = JSON.stringify(batchSizes) === JSON.stringify(expectedSizes);
          const messages = world.messageRows();
          const messageTextOk = messages.length === n && messages.every((m) =>
            m.data_json.includes('合成任务结果'));
          const lastKeys = calls.map((x) => x.rows.at(-1).key);
          const directReplyKeysOk = keys.every((k) => {
            const isLast = lastKeys.includes(k.key);
            return isLast ? Boolean(views.find((v) => v.key === k.key).view.chiefReply)
              : views.find((v) => v.key === k.key).view.chiefReply === null;
          });
          subcases.push({n, grouped, expectedBatches, batchSizes, calls, results: world.results,
            cardsOk, batchRepliesOk, modelDeliveredOk, noDup, sizesOk, messageTextOk, directReplyKeysOk});
          c.check('batch.' + (grouped ? 'grouped' : 'ungrouped') + '.' + n + '.sizes', sizesOk, expectedSizes, batchSizes);
          c.check('batch.' + (grouped ? 'grouped' : 'ungrouped') + '.' + n + '.covered-once', noDup, n, covered.length);
          c.check('batch.' + (grouped ? 'grouped' : 'ungrouped') + '.' + n + '.cards-queryable', cardsOk && messageTextOk,
            true, {cardsOk, messageTextOk});
          c.check('batch.' + (grouped ? 'grouped' : 'ungrouped') + '.' + n + '.batch-replies-queryable',
            batchRepliesOk && modelDeliveredOk, true, {batchRepliesOk, modelDeliveredOk});
          c.check('batch.' + (grouped ? 'grouped' : 'ungrouped') + '.' + n + '.reply-on-last-key-only',
            directReplyKeysOk, true, directReplyKeysOk);
        } finally {
          await world.close();
        }
      }
      return {status: c.status(), checks: c.checks, evidence: {subcases}};
    } finally {
      clock.restore();
    }
  },
};
