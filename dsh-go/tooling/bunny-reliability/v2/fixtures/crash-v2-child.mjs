// SPDX-License-Identifier: AGPL-3.0-only
// V2 crash child: reaches a durable state, writes a marker file and waits to be
// SIGKILLed by the parent. MODE=recover reopens the same SQLite file and state
// file in a fresh process, runs the real scheduler recover() and reports what
// the product state machine did. No product logic is re-implemented.
import { writeFileSync } from 'node:fs';
import { openDatabase, createTaskWorld } from '../../helpers/task-world.mjs';
import { delay } from '../../helpers/common.mjs';
import { makePermissionCard } from '../../helpers/permission-cards.mjs';
import { createPermissionStore } from '../../../android-node-probe/bunny-permissions.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { SEGMENT_SUMMARY_HEADINGS } from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';

const env = process.env;
const stage = env.BUNNY_V2_STAGE || 'running';
const mode = env.BUNNY_V2_MODE || 'crash';
const dbPath = env.BUNNY_V2_DB;
const statePath = env.BUNNY_V2_STATE;
const markerPath = env.BUNNY_V2_MARKER;
const outPath = env.BUNNY_V2_OUT;
const taskId = env.BUNNY_V2_TASK || 'crash-task';
const iter = env.BUNNY_V2_ITER || '0';
const requestId = 'perm_' + iter + '-v2crash-0001';
const hold = () => new Promise(() => setInterval(() => {}, 100000));
const marker = (phase, extra = {}) => writeFileSync(markerPath, JSON.stringify({ phase, ...extra }));
async function until(check, attempts = 4000) {
  for (let i = 0; i < attempts; i++) { if (await check()) return true; await delay(2); }
  throw Error('until_timeout');
}

function summaryText(tag) {
  const h = SEGMENT_SUMMARY_HEADINGS;
  return ['## ' + h[0], '目标：整理季度报表 ' + tag, '', '## ' + h[1], '继续整理。', '',
    '## ' + h[2], '已完成整理。', '', '## ' + h[3], '（无）', '', '## ' + h[4], '主题：季度报表 ' + tag].join('\n');
}

if (mode === 'crash') {
  const db = openDatabase(dbPath);
  const permissionStore = createPermissionStore({ db, now: () => Date.now() });
  const world = createTaskWorld({ db, statePath, concurrency: () => 1, permissionStore });
  const sch = world.scheduler();
  if (stage === 'before_create') { marker('before_create'); await hold(); }
  if (stage === 'compaction_committed') {
    const store = createContextStore({ db, now: () => Date.now() });
    const committed = store.commitCompaction({
      sessionId: 'chat', expectedVersion: 0, expectedCutoffMsgId: null,
      cutoffMsgId: 'a-9', cutoffTurnId: 'turn-9', coveredTurns: ['u-0', 'u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6', 'u-7', 'u-8', 'u-9'],
      summaryText: summaryText('COMPACT-COMMITTED'), sourceFingerprint: 'fp-v2', summaryModel: 'test-provider/test-model',
      summaryBudgetTokens: 512, nowMs: Date.now(),
      notes: [{ op: 'add', kind: 'constraint', text: '最终报告使用中文', sourceMsgIds: ['u-0'] }],
    });
    if (committed.status !== 'committed') throw Error('compaction_not_committed:' + committed.status);
    marker('compaction_committed');
    await hold();
  }
  world.addTask(taskId, { content: '崩溃测试任务 ' + iter, queuedAt: Date.now() });
  if (stage === 'after_create') { marker('after_create'); await hold(); }
  let round = 0;
  world.setSubmitHandler(async ({ submission, sessionId }) => {
    round++;
    if (stage === 'running') { marker('running', { round }); await hold(); }
    if (stage === 'completed') {
      world.finish(sch, submission, 'completed');
      await until(async () => (await sch.getTask(sessionId))?.state === 'completed');
      marker('completed', { round });
      await hold();
    }
    if (stage.startsWith('approval')) {
      if (round === 1) {
        const card = makePermissionCard({
          requestId, action: 'browser', params: { action: 'open', url: 'https://example.invalid/' + iter },
          risk: 'high', source: { kind: 'task', sessionId }, createdAt: Date.now(),
        });
        world.finish(sch, submission, 'completed', { ask: card, replyIds: ['assistant-ask-' + iter] });
        await until(async () => (await sch.getTask(sessionId))?.state === 'waiting_approval');
        if (stage === 'approval_waiting') { marker('approval_waiting', { round }); await hold(); }
        await sch.resolvePermission({ requestId, decision: stage === 'approval_denied' ? 'deny' : 'allow' });
        return;
      }
      marker(stage, { round });
      await hold();
    }
  });
  await sch.kick();
  await hold();
} else if (mode === 'recover') {
  const db = openDatabase(dbPath);
  const integrity = db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check);
  const permissionStore = createPermissionStore({ db, now: () => Date.now() });
  const world = createTaskWorld({ db, statePath, concurrency: () => 1, permissionStore });
  const sch = world.scheduler();
  let submissions = 0;
  const submitLog = [];
  world.setSubmitHandler(async ({ submission, sessionId }) => {
    submissions++;
    submitLog.push(sessionId);
    world.finish(sch, submission, 'completed');
  });
  const before = await sch.getTask(taskId).catch(() => undefined);
  let errorOnRecover = null;
  let summary = null;
  try { summary = await sch.recover(); } catch (error) { errorOnRecover = String(error?.message ?? error); }
  await sch.kick();
  await delay(60);
  const out = {
    stage, integrity, before: before ? { state: before.state, error: before.error ?? null } : null,
    summary, errorOnRecover, submissions, submitLog,
  };
  if (stage === 'before_create') {
    out.taskExistedBefore = Boolean(before);
    world.addTask(taskId, { content: '恢复后新建任务', queuedAt: Date.now() });
    await sch.kick();
    await delay(60);
    const after = await sch.getTask(taskId);
    out.afterCreate = { state: after?.state, submissions };
  } else if (stage === 'approval_waiting') {
    const t = await sch.getTask(taskId);
    out.afterRecoverState = t?.state;
    try {
      await sch.resolvePermission({ requestId, decision: 'allow' });
    } catch (error) { out.resolveError = String(error?.message ?? error); }
    await delay(60);
    const t2 = await sch.getTask(taskId);
    out.afterResolve = { state: t2?.state, submissions };
    out.requests = sch.listRequests(taskId).map(r => ({ requestId: r.requestId, kind: r.kind, status: r.status, decision: r.decision ?? null, outcome: r.outcome ?? null }));
  } else if (stage === 'approval_resolved' || stage === 'approval_denied') {
    out.afterRecoverState = (await sch.getTask(taskId))?.state;
    try {
      await sch.resolvePermission({ requestId, decision: 'allow' });
      out.secondResolve = 'accepted';
    } catch (error) { out.secondResolve = String(error?.message ?? error); }
    out.requests = sch.listRequests(taskId).map(r => ({ requestId: r.requestId, kind: r.kind, status: r.status, decision: r.decision ?? null, outcome: r.outcome ?? null }));
  } else if (stage === 'compaction_committed') {
    const store = createContextStore({ db, now: () => Date.now() });
    const s = store.getSummary('chat');
    out.summary = s ? { version: s.version, hasMarker: /COMPACT-COMMITTED/.test(s.summaryText) } : null;
    out.notes = store.listNotes('chat').map(n => ({ kind: n.kind, text: n.text, status: n.status }));
    let duplicate = 'unknown';
    try {
      const dupResult = store.commitCompaction({
        sessionId: 'chat', expectedVersion: 0, expectedCutoffMsgId: null, cutoffMsgId: 'a-12', cutoffTurnId: 'turn-12',
        coveredTurns: ['u-0', 'u-1'], summaryText: summaryText('DUP'), sourceFingerprint: 'fp-dup',
        summaryModel: 'test-provider/test-model', summaryBudgetTokens: 512, nowMs: Date.now(), notes: [],
      });
      duplicate = dupResult?.status ?? 'accepted';
    } catch (error) { duplicate = String(error?.message ?? error); }
    out.duplicateCommit = duplicate;
    out.summaryVersionAfter = store.getSummary('chat')?.version ?? null;
  } else {
    const t = await sch.getTask(taskId);
    out.after = { state: t?.state, error: t?.error ?? null, submissions };
    out.requests = sch.listRequests(taskId).map(r => ({ requestId: r.requestId, kind: r.kind, status: r.status, decision: r.decision ?? null }));
  }
  writeFileSync(outPath, JSON.stringify(out));
  await sch.close();
  db.close();
  process.exit(0);
} else {
  throw Error('unknown_mode:' + mode);
}
