// SPDX-License-Identifier: AGPL-3.0-only
import {createChecks} from '../lib/checks.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {join} from 'node:path';

export default {
  id: 'isolation-main-project-cron-account',
  title: '跨主聊/跨账号（独立库与同库）、跨项目、定时来源隔离',
  async run(ctx) {
    const c = createChecks();
    const clock = createVirtualClock();
    clock.install();
    const dir = join(ctx.tmpDir, 'isolation');
    const evidence = {};
    try {
      // (a) Two main sessions in one DB: each runtime only claims its own report.
      {
        const shared = join(dir, 'shared.db');
        const a = await createWorld({mods: ctx.mods, clock, dir, file: shared, mainSessionId: 'main-A',
          autoWake: true, scope: () => 'proj'});
        const b = await createWorld({mods: ctx.mods, clock, dir, file: shared, reuse: true, mainSessionId: 'main-B',
          autoWake: true, scope: () => 'proj'});
        try {
          const ra = await a.deliver({sessionId: 'same-session', state: 'completed', dedupeKey: 'same-round'});
          await clock.advance(2000);
          const bOwnedBefore = b.queueRowsForMain('main-B');
          const callsA1 = a.modelCalls.map((x) => x.rows.map((r) => r.key));
          const callsB1 = b.modelCalls.map((x) => x.rows.map((r) => r.key));
          const rb = await b.deliver({sessionId: 'same-session-b', state: 'completed', dedupeKey: 'same-round'});
          await clock.advance(2000);
          const callsA2 = a.modelCalls.map((x) => x.rows.map((r) => r.key));
          const callsB2 = b.modelCalls.map((x) => x.rows.map((r) => r.key));
          const aOwned = a.queueRowsForMain('main-A');
          const bOwned = b.queueRowsForMain('main-B');
          const valid = callsA1.length === 1 && callsA1[0].length === 1 && callsA1[0][0] === ra.reportKey &&
            callsB1.length === 0 && bOwnedBefore.length === 0 &&
            JSON.stringify(callsA2) === JSON.stringify(callsA1) &&
            callsB2.length === 1 && callsB2[0].length === 1 && callsB2[0][0] === rb.reportKey &&
            aOwned.length === 1 && bOwned.length === 1 &&
            aOwned[0].key === ra.reportKey && bOwned[0].key === rb.reportKey &&
            Boolean(a.reportView(ra.reportKey).batchReply) && Boolean(b.reportView(rb.reportKey).batchReply);
          evidence.sameDbTwoMains = {callsA1, callsB1, callsA2, callsB2,
            bOwnedBefore, aOwned, bOwned,
            aReply: a.reportView(ra.reportKey).batchReply,
            bReply: b.reportView(rb.reportKey).batchReply,
            revisionA: a.chiefWake.revision(), revisionB: b.chiefWake.revision()};
          c.check('main-isolation-same-db', valid, true, evidence.sameDbTwoMains);
          c.check('main-isolation-no-cross-claim', callsA1.length === 1 &&
            callsA1[0].length === 1 && callsA1[0][0] === ra.reportKey && callsB1.length === 0 &&
            callsB2.length === 1 && callsB2[0][0] === rb.reportKey &&
            JSON.stringify(callsA2) === JSON.stringify(callsA1) && bOwnedBefore.length === 0,
            true, {callsA1, callsB1, callsA2, callsB2, bOwnedBefore});
        } finally {
          await b.close();
          await a.close();
        }
      }

      // (b) Two independent DB files as account isolation proxy (Preview is one
      //     local main/DB per runtime; real MiniMax account switch is native-side).
      {
        const w1 = await createWorld({mods: ctx.mods, clock, dir, name: 'account-1.db', mainSessionId: 'main-account-1',
          autoWake: true, scope: () => 'proj',
          assess: (world, model, rows) => 'reply-' + world.mainSessionId + ':' + rows.map((r) => r.id).join(',')});
        const w2 = await createWorld({mods: ctx.mods, clock, dir, name: 'account-2.db', mainSessionId: 'main-account-2',
          autoWake: true, scope: () => 'proj',
          assess: (world, model, rows) => 'reply-' + world.mainSessionId + ':' + rows.map((r) => r.id).join(',')});
        try {
          const r1 = await w1.deliver({sessionId: 'shared-name', state: 'completed', dedupeKey: 'round'});
          const r2 = await w2.deliver({sessionId: 'shared-name', state: 'completed', dedupeKey: 'round'});
          await clock.advance(2000);
          const a1 = w1.reportView(r1.reportKey).batchReply;
          const a2 = w2.reportView(r2.reportKey).batchReply;
          const ok = a1 === 'reply-main-account-1:shared-name' && a2 === 'reply-main-account-2:shared-name' &&
            w1.messageRows().length === 1 && w2.messageRows().length === 1;
          evidence.separateDbAccounts = {reply1: a1, reply2: a2, rows1: w1.messageRows().length, rows2: w2.messageRows().length};
          c.check('account-isolation-separate-db', ok, true, evidence.separateDbAccounts);
          c.check('account-isolation-same-report-key-does-not-collide',
            r1.reportKey === r2.reportKey, true, {key1: r1.reportKey, key2: r2.reportKey});
        } finally {
          await w2.close();
          await w1.close();
        }
      }

      // (c) Project scope isolation (including same dispatch ID across projects).
      {
        const scopeMap = {p1a: 'proj-1', p2a: 'proj-2', p1b: 'proj-1', p2b: 'proj-2'};
        const w = await createWorld({mods: ctx.mods, clock, dir, name: 'projects.db', mainSessionId: 'main-proj',
          autoWake: true, scope: (id) => scopeMap[id] ?? null});
        try {
          const r1 = await w.deliver({sessionId: 'p1a', state: 'completed', dedupeKey: 'r1'});
          const r2 = await w.deliver({sessionId: 'p2a', state: 'completed', dedupeKey: 'r2'});
          await clock.advance(2000);
          const callsAfterFirst = w.modelCalls.map((x) => x.rows.map((r) => r.id));
          await clock.advance(2000);
          const callsAfterSecond = w.modelCalls.map((x) => x.rows.map((r) => r.id));
          const g1 = await w.deliver({sessionId: 'p1b', state: 'completed', dedupeKey: 'r3', dispatch: 'shared-dispatch'});
          const g2 = await w.deliver({sessionId: 'p2b', state: 'completed', dedupeKey: 'r4', dispatch: 'shared-dispatch'});
          await clock.advance(2000);
          const callAfterGroup1 = w.modelCalls.map((x) => x.rows.map((r) => r.id));
          await clock.advance(2000);
          const finalCalls = w.modelCalls.map((x) => x.rows.map((r) => r.id));
          const noMixed = finalCalls.every((ids) => {
            const projects = new Set(ids.map((id) => scopeMap[id]));
            return projects.size === 1;
          });
          const allCovered = ['p1a','p2a','p1b','p2b'].every((id) => finalCalls.flat().includes(id));
          const viewsOk = [r1,r2,g1,g2].every((r) => Boolean(w.reportView(r.reportKey).batchReply));
          evidence.projects = {callsAfterFirst, callsAfterSecond, callAfterGroup1, finalCalls, noMixed, allCovered, viewsOk};
          c.check('project-isolation-no-mixed-batch', noMixed && allCovered && viewsOk, true, evidence.projects);
          c.check('project-isolation-first-batch-only-p1a', callsAfterFirst.length === 1 &&
            callsAfterFirst[0].length === 1 && callsAfterFirst[0][0] === 'p1a', [['p1a']], callsAfterFirst);
          c.check('project-isolation-shared-dispatch-not-merged', callAfterGroup1.at(-1)?.length === 1,
            1, callAfterGroup1.at(-1));
        } finally {
          await w.close();
        }
      }

      // (d) Cron source isolation using real createSchedules mapping.
      {
        const w = await createWorld({mods: ctx.mods, clock, dir, name: 'cron.db', mainSessionId: 'main-cron',
          autoWake: true, scope: () => 'proj-cron',
          assess: (world, model, rows) => rows[0].scheduledFor ? 'cron-summary-' + rows[0].id : 'regular-summary'});
        try {
          const baseTime = clock.now();
          const insertRun = w.db.prepare(`INSERT INTO bunny_cron_runs
              (runId,cronId,scheduledFor,status,sessionId) VALUES(?,?,?,?,?)`);
          insertRun.run('cron-run-1', 'cron-a', baseTime + 1000, 'pending', null);
          insertRun.run('cron-run-2', 'cron-b', baseTime + 2000, 'pending', null);
          w.schedules.bindSession('cron-run-1', 'cron-task-1');
          w.schedules.bindSession('cron-run-2', 'cron-task-2');
          const key1 = ctx.mods.reports.taskReportKey('cron-task-1', 'cron-round-1', 'completed');
          const key2 = ctx.mods.reports.taskReportKey('cron-task-2', 'cron-round-2', 'completed');
          w.schedules.completeSession('cron-task-1', key1);
          w.schedules.completeSession('cron-task-2', key2);
          const reg = await w.deliver({sessionId: 'regular-task', state: 'completed', dedupeKey: 'reg-round'});
          const c1 = await w.deliver({sessionId: 'cron-task-1', state: 'completed', dedupeKey: 'cron-round-1'});
          const c2 = await w.deliver({sessionId: 'cron-task-2', state: 'completed', dedupeKey: 'cron-round-2'});
          const mapping = {
            c1: {expected: key1, actual: c1.reportKey, run: w.schedules.runForReport('cron-task-1', key1)},
            c2: {expected: key2, actual: c2.reportKey, run: w.schedules.runForReport('cron-task-2', key2)},
            reg: w.schedules.runForReport('regular-task', reg.reportKey) || null,
          };
          for (let i = 0; i < 3; i++) await clock.advance(2000);
          const calls = w.modelCalls.map((x) => ({ids: x.rows.map((r) => r.id),
            scheduledFor: x.rows.map((r) => r.scheduledFor)}));
          const sizes = calls.map((x) => x.ids.length);
          const replies = {
            reg: w.reportView(reg.reportKey).batchReply,
            c1: w.reportView(c1.reportKey).chiefReply,
            c2: w.reportView(c2.reportKey).chiefReply,
          };
          const ok = calls.length === 3 && sizes.every((s) => s === 1) &&
            calls[0].ids[0] === 'regular-task' && calls[0].scheduledFor[0] === undefined &&
            calls[1].ids[0] === 'cron-task-1' && calls[1].scheduledFor[0] === baseTime + 1000 &&
            calls[2].ids[0] === 'cron-task-2' && calls[2].scheduledFor[0] === baseTime + 2000 &&
            replies.reg === 'regular-summary' && replies.c1 === 'cron-summary-cron-task-1' &&
            replies.c2 === 'cron-summary-cron-task-2' &&
            mapping.c1.run?.runId === 'cron-run-1' && mapping.c2.run?.runId === 'cron-run-2' &&
            mapping.reg === null;
          evidence.cron = {calls, replies, mapping, sizes};
          c.check('cron-isolation-own-identity', ok, true, evidence.cron);
        } finally {
          await w.close();
        }
      }
      return {status: c.status(), checks: c.checks, evidence};
    } finally {
      clock.restore();
    }
  },
};
