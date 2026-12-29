// SPDX-License-Identifier: AGPL-3.0-only
import {DatabaseSync} from 'node:sqlite';
import {createChecks} from '../lib/checks.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {join} from 'node:path';

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return {promise, resolve};
}

export const staleUngroupedScenario = {
  id: 'stale-during-assess-ungrouped',
  title: '模型返回前同一任务出现新一轮报告：未分组批次仍写入旧结论（过时结果）',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'stale-ungrouped');
    let world;
    try {
      const gate = deferred();
      let call = 0;
      world = await createWorld({mods: ctx.mods, clock, dir, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj',
        assess: async () => {
          const index = call++;
          if (index === 0) return gate.promise.then(() => 'STALE-OLD-REPLY');
          return 'FRESH-NEW-REPLY';
        }});
      const r1 = await world.deliver({sessionId: 't1', state: 'completed', dedupeKey: 'round-1'});
      await clock.advance(2000);
      const call1At = world.modelCalls[0]?.at;
      const r2 = await world.deliver({sessionId: 't1', state: 'completed', dedupeKey: 'round-2'});
      const deliveredAt = clock.now();
      gate.resolve();
      await clock.advance(1);
      const afterRelease = {
        results: world.results.slice(),
        journal: world.journalEntries(),
        oldView: world.reportView(r1.reportKey),
        newView: world.reportView(r2.reportKey),
      };
      await clock.advance(2500);
      const v1 = world.reportView(r1.reportKey);
      const v2 = world.reportView(r2.reportKey);
      const staleSaved = v1.chiefReply === 'STALE-OLD-REPLY';
      c.check('stale-old-summary-not-written-after-new-round', !staleSaved, false, staleSaved,
        {oldChiefReply: v1.chiefReply, oldBatchReply: v1.batchReply, newChiefReply: v2.chiefReply});
      c.check('stale-new-round-processed', v2.chiefReply === 'FRESH-NEW-REPLY', 'FRESH-NEW-REPLY', v2.chiefReply);
      c.check('stale-old-card-still-queryable', Boolean(v1.record?.deliveredAtMs) && v1.messageRows === 1,
        true, {record: v1.record, messageRows: v1.messageRows});
      return {status: c.status(), checks: c.checks,
        evidence: {call1At, deliveredAt, afterRelease, v1, v2,
          modelCalls: world.modelCalls, results: world.results, timeline: world.log}};
    } finally {
      await world?.close();
      clock.restore();
    }
  },
};

export const staleGroupOrphanScenario = {
  id: 'stale-race-claimed-orphan',
  title: '同组派工模型返回前证据变更：批次被判过时后 claimed 行永久无结论、重启不恢复（饥饿）',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'stale-group');
    const file = join(dir, 'group.db');
    let world, restarted;
    try {
      const gate = deferred();
      let call = 0;
      world = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj',
        assess: async () => {
          const index = call++;
          if (index === 0) return gate.promise.then(() => 'STALE-GROUP-REPLY');
          return 'FRESH-GROUP-REPLY';
        }});
      const r1 = await world.deliver({sessionId: 'g1', state: 'completed', dedupeKey: 'round-1', dispatch: 'dispatch-1'});
      const r2 = await world.deliver({sessionId: 'g2', state: 'completed', dedupeKey: 'round-1', dispatch: 'dispatch-1'});
      await clock.advance(2000);
      const call1Rows = world.modelCalls[0]?.rows.map((r) => r.id);
      const r3 = await world.deliver({sessionId: 'g2', state: 'completed', dedupeKey: 'round-2', dispatch: 'dispatch-1'});
      gate.resolve();
      await clock.advance(1);
      const afterStale = {
        old1: world.reportView(r1.reportKey),
        old2: world.reportView(r2.reportKey),
        new3: world.reportView(r3.reportKey),
        journal: world.journalEntries(),
        queue: world.queueRows(),
        results: world.results.slice(),
      };
      await clock.advance(2500);
      const beforeRestart = {
        old1: world.reportView(r1.reportKey),
        old2: world.reportView(r2.reportKey),
        new3: world.reportView(r3.reportKey),
        calls: world.modelCalls,
        journal: world.journalEntries(),
        queue: world.queueRows(),
      };
      await world.close();
      world = null;
      restarted = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      await clock.advance(4000);
      const afterRestart = {
        old1: restarted.reportView(r1.reportKey),
        old2: restarted.reportView(r2.reportKey),
        new3: restarted.reportView(r3.reportKey),
        calls: restarted.modelCalls.length,
        journal: restarted.journalEntries(),
        queue: restarted.queueRows(),
      };
      const orphan = (view) => view.queue && view.queue.claimed !== null && !view.batchReply;
      const anyOrphan = orphan(beforeRestart.old1) || orphan(beforeRestart.old2) ||
        orphan(afterRestart.old1) || orphan(afterRestart.old2);
      const newReplyOk = afterRestart.new3.chiefReply === 'FRESH-GROUP-REPLY';
      c.check('stale-group-no-claimed-orphan-after-stale', !anyOrphan, false,
        {old1: beforeRestart.old1.queue, old2: beforeRestart.old2.queue,
          batchReply1: beforeRestart.old1.batchReply, batchReply2: beforeRestart.old2.batchReply,
          journal: beforeRestart.journal});
      c.check('stale-group-no-orphan-after-restart', !orphan(afterRestart.old1) && !orphan(afterRestart.old2),
        false, {old1: afterRestart.old1.queue, old2: afterRestart.old2.queue,
          journal: afterRestart.journal, callsAfterRestart: afterRestart.calls});
      c.check('stale-group-new-round-answered', newReplyOk, 'FRESH-GROUP-REPLY', afterRestart.new3.chiefReply);
      c.check('stale-group-old-batch-had-no-fallback-result', !orphan(beforeRestart.old2), false,
        {batchReply: beforeRestart.old2.batchReply, chiefReplyOld2: beforeRestart.old2.chiefReply});
      return {status: c.status(), checks: c.checks,
        evidence: {call1Rows, afterStale, beforeRestart, afterRestart, timelineBefore: world?.log || []}};
    } finally {
      await world?.close();
      await restarted?.close();
      clock.restore();
    }
  },
};

export const autoWakeCrashOrphanScenario = {
  id: 'autowake-off-crash-orphan',
  title: '模型执行中关闭自动唤醒并终止：恢复时 fallback 被自动唤醒开关拦截且重新开启后永久饥饿',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'autowake-crash');
    const file = join(dir, 'autowake.db');
    let first, restarted;
    try {
      first = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj', assess: () => new Promise(() => {})});
      const r = await first.deliver({sessionId: 'aw-task', state: 'completed', dedupeKey: 'round-1'});
      await clock.advance(2000);
      const firstCalls = first.modelCalls.length;
      first.abandon();
      const raw = new DatabaseSync(file);
      raw.exec('UPDATE bunny_workbench SET auto_wake=0 WHERE singleton=1');
      raw.close();
      restarted = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
        autoWake: false, scope: () => 'proj'});
      const afterRecovery = {
        queue: restarted.queueRows(),
        journal: restarted.journalEntries(),
        view: restarted.reportView(r.reportKey),
        undelivered: restarted.reports.undelivered(20).length,
        autoWake: restarted.board.read().autoWake,
      };
      await restarted.setAutoWake(true);
      await clock.advance(5000);
      const afterReenable = {
        queue: restarted.queueRows(),
        journal: restarted.journalEntries(),
        view: restarted.reportView(r.reportKey),
        calls: restarted.modelCalls.length,
        undelivered: restarted.reports.undelivered(20).length,
        autoWake: restarted.board.read().autoWake,
      };
      const stranded = afterReenable.view.queue && afterReenable.view.queue.claimed !== null &&
        !afterReenable.view.batchReply && afterReenable.journal.length === 0;
      c.check('autowake-off-recovery-does-not-strand-claimed-row', !stranded, false,
        {afterRecovery, afterReenable});
      c.check('autowake-off-no-model-call', firstCalls === 1 && afterReenable.calls === 0,
        {firstCalls: 1, calls: 0}, {firstCalls, calls: afterReenable.calls});
      c.check('autowake-off-result-or-explicit-drop-queryable', Boolean(afterReenable.view.batchReply) ||
        afterReenable.view.queue === null, 'reply or explicit drop', afterReenable.view);
      return {status: c.status(), checks: c.checks,
        evidence: {firstCalls, afterRecovery, afterReenable, timeline: restarted.log}};
    } finally {
      first?.abandon();
      await restarted?.close();
      clock.restore();
    }
  },
};

export const autoWakeDisableGuardScenario = {
  id: 'auto-wake-disabled-guard',
  title: '用户明确关闭自动唤醒：不调用模型、队列清退；重新开启不追溯旧报告，仅处理新报告',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'autowake-guard');
    let world;
    try {
      world = await createWorld({mods: ctx.mods, clock, dir, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      const old = [];
      for (let i = 0; i < 3; i++) {
        old.push(await world.deliver({sessionId: 'old-' + i, state: 'completed', dedupeKey: 'round-' + i}));
      }
      await world.setAutoWake(false);
      await clock.advance(5000);
      const disabled = {
        calls: world.modelCalls.length,
        queue: world.queueRows(),
        views: old.map((r) => world.reportView(r.reportKey)),
      };
      await world.setAutoWake(true);
      await clock.advance(5000);
      const reenabledBeforeNew = {
        calls: world.modelCalls.length,
        views: old.map((r) => world.reportView(r.reportKey)),
      };
      const fresh = await world.deliver({sessionId: 'new-1', state: 'completed', dedupeKey: 'round-new'});
      await clock.advance(2000);
      const freshView = world.reportView(fresh.reportKey);
      const calls = world.modelCalls;
      const ok = disabled.calls === 0 && disabled.queue.length === 0 &&
        disabled.views.every((v) => v.record?.deliveredAtMs > 0 && v.messageRows === 1) &&
        reenabledBeforeNew.calls === 0 && freshView.chiefReply &&
        calls.length === 1 && calls[0].rows.length === 1 && calls[0].rows[0].id === 'new-1';
      c.check('auto-wake-off-respected-and-no-retroactive-run', ok, true,
        {disabled: {calls: disabled.calls, queue: disabled.queue}, reenabledBeforeNew,
          freshReply: freshView.chiefReply, calls});
      c.check('auto-wake-off-cards-still-queryable', disabled.views.every((v) => v.record?.deliveredAtMs > 0 && v.messageRows === 1),
        true, disabled.views.map((v) => ({record: v.record, messageRows: v.messageRows})));
      return {status: c.status(), checks: c.checks, evidence: {disabled, reenabledBeforeNew, freshView, calls}};
    } finally {
      await world?.close();
      clock.restore();
    }
  },
};
