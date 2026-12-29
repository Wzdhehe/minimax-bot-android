// SPDX-License-Identifier: AGPL-3.0-only
import {DatabaseSync} from 'node:sqlite';
import {createChecks} from '../lib/checks.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {join} from 'node:path';

function crashNow(where) {
  return Object.assign(new Error('simulated_process_death:' + where), {code: 'V15_SIMULATED_DEATH'});
}
function snapshotDb(file) {
  const db = new DatabaseSync(file);
  try {
    const has = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    const out = {};
    if (has('bunny_chief_queue')) out.queue = db.prepare('SELECT key,batch,claimed,reply FROM bunny_chief_queue ORDER BY rowid').all();
    if (has('bunny_chief_delivery')) out.journal = db.prepare('SELECT owner,kind,item,target,proof FROM bunny_chief_delivery ORDER BY owner,item').all();
    if (has('bunny_task_reports')) out.reports = db.prepare('SELECT report_key,session_id,state,delivered_at_ms,model_delivered FROM bunny_task_reports ORDER BY rowid').all();
    if (has('local_runtime_message_rows')) out.messages = db.prepare('SELECT session_id,msg_id,turn_id FROM local_runtime_message_rows ORDER BY rowid').all();
    if (has('preview_messages')) out.previewMessages = db.prepare('SELECT id FROM preview_messages ORDER BY rowid').all();
    return out;
  } finally {
    db.close();
  }
}

export const crashClaimScenario = {
  id: 'crash-at-claim',
  title: 'claim 提交后终止：重启 prepared 复位、重启后仅一次模型调用、结果可查',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'crash-claim');
    const file = join(dir, 'claim.db');
    let first, restarted;
    try {
      first = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      first.hooks.onExec = (sql, real, state) => {
        if (state.crashAtClaim && sql.trim() === 'COMMIT') {
          real.exec(sql);
          state.crashAtClaim = false;
          state.dead = true;
          state.deathWhere = 'claim_commit';
          real.close();
          throw crashNow('claim');
        }
      };
      first.state.crashAtClaim = true;
      const r = await first.deliver({sessionId: 'claim-task', state: 'completed', dedupeKey: 'round-1'});
      await clock.advance(2000);
      const oldCalls = first.modelCalls.length;
      first.abandon();
      const afterCrash = snapshotDb(file);
      restarted = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      const afterRecovery = {
        queue: restarted.queueRows(),
        journal: restarted.journalEntries(),
      };
      await clock.advance(2000);
      const view = restarted.reportView(r.reportKey);
      const newCalls = restarted.modelCalls.length;
      const ok = oldCalls === 0 && afterCrash.queue.length === 1 &&
        afterCrash.queue[0].claimed !== null && afterCrash.queue[0].reply === null &&
        afterCrash.journal.length === 1 && afterCrash.journal[0].proof === 'prepared' &&
        afterRecovery.queue[0].claimed === null && afterRecovery.queue[0].reply === null &&
        afterRecovery.journal.length === 0 && newCalls === 1 &&
        Boolean(view.batchReply) && view.record?.modelDelivered === true &&
        restarted.messageRows().length === 1;
      c.check('claim.crash-state-prepared', afterCrash.queue[0]?.claimed !== null &&
        afterCrash.journal[0]?.proof === 'prepared', true, afterCrash);
      c.check('claim.recovery-resets-and-single-model-call', ok, true,
        {oldCalls, newCalls, afterRecovery, view, rows: restarted.messageRows().length});
      return {status: c.status(), checks: c.checks,
        evidence: {afterCrash, afterRecovery, oldCalls, newCalls, view, calls: restarted.modelCalls, timeline: restarted.log}};
    } finally {
      first?.abandon();
      await restarted?.close();
      clock.restore();
    }
  },
};

export const crashModelScenario = {
  id: 'crash-at-model-return-and-writeback',
  title: '模型返回前/写回前终止：重启写中断兜底、不重放付费调用、不写过期结论',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'crash-model');
    const out = {};
    try {
      // (1) Terminate while the model request is in flight (after claim/executing proof).
      {
        const file = join(dir, 'model.db');
        let releaseBarrier;
        const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
        const first = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
          autoWake: true, scope: () => 'proj',
          assess: async () => barrier.then(() => 'never-used-reply')});
        const r1 = await first.deliver({sessionId: 'm1', state: 'completed', dedupeKey: 'round-1'});
        const r2 = await first.deliver({sessionId: 'm2', state: 'failed', error: 'task_failed', dedupeKey: 'round-1'});
        await clock.advance(2000);
        const firstCalls = first.modelCalls.length;
        first.abandon();
        const afterCrash = snapshotDb(file);
        const restarted = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
          autoWake: true, scope: () => 'proj'});
        const afterRecovery = {queue: restarted.queueRows(), journal: restarted.journalEntries()};
        await clock.advance(2000);
        const views = [r1, r2].map((r) => ({key: r.reportKey, ...restarted.reportView(r.reportKey)}));
        const secondCalls = restarted.modelCalls.length;
        const batchReply = views[0].batchReply;
        const ok = firstCalls === 1 && afterCrash.journal.length === 1 &&
          afterCrash.journal[0].proof === 'executing' && afterCrash.queue.every((q) => q.claimed !== null && q.reply === null) &&
          secondCalls === 0 && /综合核验中断/.test(batchReply || '') &&
          views.some((v) => v.record?.modelDelivered === false) &&
          restarted.messageRows().length === 2;
        out.modelFlight = {firstCalls, secondCalls, afterCrash, afterRecovery, views, ok};
        c.check('model-return.crash-state-executing', afterCrash.journal[0]?.proof === 'executing' &&
          afterCrash.queue.every((q) => q.claimed !== null && q.reply === null), true, afterCrash);
        c.check('model-return.no-replay-fallback-queryable', ok, true, out.modelFlight);
        await restarted.close();
      }
      // (2) Terminate at writeback, before the reply UPDATE executes/commits.
      {
        const file = join(dir, 'writeback.db');
        const first = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
          autoWake: true, scope: () => 'proj', assess: async () => 'WRITEBACK-REPLY-MUST-NOT-PERSIST'});
        first.hooks.onRun = (sql, args, real, state) => {
          if (state.crashAtWriteback && /^UPDATE bunny_chief_queue SET reply=\? WHERE key=\? AND batch=\?/.test(sql.trim())) {
            state.crashAtWriteback = false;
            state.dead = true;
            state.deathWhere = 'writeback_before_save';
            real.close();
            throw crashNow('writeback');
          }
        };
        first.state.crashAtWriteback = true;
        const r = await first.deliver({sessionId: 'w1', state: 'completed', dedupeKey: 'round-1'});
        await clock.advance(2000);
        const firstCalls = first.modelCalls.length;
        first.abandon();
        const afterCrash = snapshotDb(file);
        const restarted = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
          autoWake: true, scope: () => 'proj'});
        const afterRecovery = {queue: restarted.queueRows(), journal: restarted.journalEntries()};
        await clock.advance(2000);
        const view = restarted.reportView(r.reportKey);
        const secondCalls = restarted.modelCalls.length;
        const combined = JSON.stringify({afterCrash, afterRecovery, view});
        const ok = firstCalls === 1 && secondCalls === 0 &&
          afterCrash.journal[0]?.proof === 'executing' &&
          afterCrash.queue[0]?.reply === null &&
          /综合核验中断/.test(view.batchReply || '') &&
          !combined.includes('WRITEBACK-REPLY-MUST-NOT-PERSIST') &&
          restarted.messageRows().length === 1;
        out.writeback = {firstCalls, secondCalls, afterCrash, afterRecovery, view, ok};
        c.check('writeback.crash-state-executing-no-saved-reply', afterCrash.journal[0]?.proof === 'executing' &&
          afterCrash.queue[0]?.reply === null, true, afterCrash);
        c.check('writeback.no-replay-no-stale-reply-fallback', ok, true, out.writeback);
        await restarted.close();
      }
      c.check('model-return-and-writeback-no-paid-replay', out.modelFlight?.ok === true && out.writeback?.ok === true,
        true, {modelFlight: out.modelFlight?.ok, writeback: out.writeback?.ok});
      return {status: c.status(), checks: c.checks, evidence: out};
    } finally {
      clock.restore();
    }
  },
};

export const crashAckScenario = {
  id: 'crash-before-ack',
  title: '报告消息已写入、确认前终止：重启去重、补发一次、再次重启不重复',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'crash-ack');
    const file = join(dir, 'ack.db');
    let first, second, third;
    try {
      first = await createWorld({mods: ctx.mods, clock, dir, file, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      first.hooks.afterPost = (message, real, state) => {
        if (state.crashAfterPost) {
          state.crashAfterPost = false;
          state.dead = true;
          state.deathWhere = 'after_post_before_annotate_ack';
          real.close();
          throw crashNow('after_post');
        }
      };
      first.state.crashAfterPost = true;
      let deliverError = null;
      try {
        await first.deliver({sessionId: 'ack-task', state: 'completed', dedupeKey: 'round-1'});
      } catch (error) {
        deliverError = error?.message || String(error);
      }
      const oldCalls = first.modelCalls.length;
      first.abandon();
      const afterCrash = snapshotDb(file);
      const afterCrashRaw = new DatabaseSync(file);
      const pendingRow = afterCrashRaw.prepare('SELECT report_key,delivered_at_ms,model_delivered FROM bunny_task_reports').get();
      const messageRowsAtCrash = afterCrashRaw.prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get().n;
      const previewRowsAtCrash = afterCrashRaw.prepare('SELECT COUNT(*) AS n FROM preview_messages').get().n;
      afterCrashRaw.close();
      const reportKey = pendingRow?.report_key;

      second = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      const afterReopen = {
        queue: second.queueRows(),
        reports: second.reports.get(reportKey),
        messageRows: second.messageRows().length,
        previewRows: second.db.prepare('SELECT COUNT(*) AS n FROM preview_messages').get().n,
        postAttempts: second.postAttempts.length,
      };
      await clock.advance(2000);
      const view = second.reportView(reportKey);
      const secondCalls = second.modelCalls.length;
      const secondPostAttempts = second.postAttempts.length;
      const secondDeliveries = second.deliveries.length;
      await second.close();
      second = null;

      third = await createWorld({mods: ctx.mods, clock, dir, file, reuse: true, mainSessionId: 'main-1',
        autoWake: true, scope: () => 'proj'});
      await clock.advance(2000);
      const view3 = third.reportView(reportKey);
      const thirdCalls = third.modelCalls.length;
      const messageRowsFinal = third.messageRows().length;
      const ok = deliverError !== null && oldCalls === 0 &&
        pendingRow?.delivered_at_ms === null && messageRowsAtCrash === 1 && previewRowsAtCrash === 0 &&
        afterReopen.reports?.deliveredAtMs > 0 && afterReopen.queue.length === 1 &&
        afterReopen.queue[0].claimed === null && afterReopen.messageRows === 1 && afterReopen.previewRows === 1 &&
        afterReopen.postAttempts === 1 && secondPostAttempts === 1 &&
        secondCalls === 1 && secondDeliveries === 1 &&
        Boolean(view.batchReply) && view.record?.modelDelivered === true &&
        thirdCalls === 0 && messageRowsFinal === 1 && view3.batchReply === view.batchReply;
      c.check('ack.crash-before-ack-leaves-pending-message-once', deliverError !== null && oldCalls === 0 &&
        pendingRow?.delivered_at_ms === null && messageRowsAtCrash === 1 && previewRowsAtCrash === 0,
        true, {deliverError, oldCalls, pendingRow, messageRowsAtCrash, previewRowsAtCrash});
      c.check('ack.restart-reposts-same-id-and-acks-once', ok, true,
        {afterCrash, afterReopen, view, secondCalls, secondPostAttempts, secondDeliveries,
          thirdCalls, messageRowsFinal, view3Reply: view3.batchReply});
      return {status: c.status(), checks: c.checks,
        evidence: {deliverError, afterCrash, afterReopen, view, secondCalls, secondDeliveries,
          thirdCalls, messageRowsFinal, secondLog: second?.log, timeline: third.log, oldCalls}};
    } finally {
      first?.abandon();
      await second?.close();
      await third?.close();
      clock.restore();
    }
  },
};
