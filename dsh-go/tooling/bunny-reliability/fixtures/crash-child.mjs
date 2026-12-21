// SPDX-License-Identifier: AGPL-3.0-only
// Child-process driver for real SIGKILL crash/recovery scenarios. Each mode
// uses the real SQLite task scheduler, deliverable store, task reports and/or
// action loop; only the external assignment/queue boundary is persisted in a
// JSON fixture so a restarted process sees the same official state.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { coordinate } from '../../android-node-probe/bunny-actions.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createPermissionStore } from '../../android-node-probe/bunny-permissions.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import { createBunnyTaskReports } from '../../../runtime/minimax-bot-host/bunny-task-reports.mjs';
import { openDatabase, createTaskWorld } from '../helpers/task-world.mjs';
import { makePermissionCard } from '../helpers/permission-cards.mjs';
import { attachTransactions, delay } from '../helpers/common.mjs';

const env = process.env;
const mode = env.BUNNY_MODE;
const dbPath = env.BUNNY_DB;
const statePath = env.BUNNY_STATE;
const markerPath = env.BUNNY_MARKER;
const outPath = env.BUNNY_OUT;
const now = () => Date.now();

function marker(data) {
  if (markerPath) writeFileSync(markerPath, JSON.stringify({ ...data, atMs: now() }));
}
function out(data) {
  const text = JSON.stringify(data);
  if (outPath) writeFileSync(outPath, text);
  else process.stdout.write(text + '\n');
}
function hold() {
  // Keep the child alive until the parent sends SIGKILL; an unresolved promise
  // alone does not keep the Node event loop alive.
  setInterval(() => {}, 1000);
}
function logEvent(filename, data) {
  if (!filename) return;
  appendFileSync(filename, JSON.stringify(data) + '\n');
}
async function waitState(sch, sessionId, states, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = await sch.getTask(sessionId);
    if (states.includes(task?.state)) return task;
    if (Date.now() > deadline) throw Error('state_timeout:' + sessionId + ':' + task?.state);
    await delay(5);
  }
}
function makeWorld(extra = {}) {
  return createTaskWorld({ dbPath, statePath, now, ...extra });
}
function newDb() {
  return openDatabase(dbPath);
}
function appendDeliveredLog(message) {
  if (env.BUNNY_DELIVERED_LOG) appendFileSync(env.BUNNY_DELIVERED_LOG, JSON.stringify(message) + '\n');
}

const promptFor = id => env.BUNNY_PROMPT || ('完成任务 ' + id);
const taskId = env.BUNNY_TASK_ID || 'task-a';

if (mode === 'queued_hold') {
  const world = makeWorld();
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  world.scheduler();
  marker({ ready: true, phase: 'queued' });
  hold();
} else if (mode === 'recover_kick') {
  const world = makeWorld();
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    setTimeout(() => {
      sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']);
      submission.resolveOutcome('completed', [{ role: 'assistant', content: '已恢复调度' }]);
    }, 5);
  });
  const summary = await sch.recover();
  await sch.kick();
  const task = await waitState(sch, taskId, ['completed', 'failed']);
  out({
    summary, state: task.state, turnId: task.turnId,
    submits: world.calls.submitsLog, stages: world.calls.stages.length, ended,
    pendingStart: Boolean(world.assignmentState[taskId]?.pendingStart),
    completion: world.assignmentState[taskId]?.completion ?? null,
  });
  world.db.close();
} else if (mode === 'dispatch_before_accept') {
  const world = makeWorld();
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  const sch = world.scheduler();
  world.holdAcceptance(new Promise(() => {}));
  world.setSubmitHandler(({ sessionId, turnId, submission }) => {
    logEvent(env.BUNNY_SUBMIT_LOG, { sessionId, turnId, content: submission.content, atMs: now() });
    marker({ phase: 'awaiting_acceptance', sessionId, turnId });
  });
  void sch.kick();
  hold();
} else if (mode === 'dispatch_after_accept') {
  const world = makeWorld();
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  const sch = world.scheduler();
  world.setSubmitHandler(({ sessionId, turnId, submission }) => {
    logEvent(env.BUNNY_SUBMIT_LOG, { sessionId, turnId, content: submission.content, atMs: now() });
  });
  await sch.kick();
  const task = await waitState(sch, taskId, ['running']);
  marker({ phase: 'running', sessionId: taskId, turnId: task.turnId, state: task.state });
  hold();
} else if (mode === 'recover_only') {
  const world = makeWorld();
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  world.setSubmitHandler(({ sessionId, turnId, submission }) => {
    logEvent(env.BUNNY_SUBMIT_LOG, { sessionId, turnId, content: submission.content, atMs: now() });
    setTimeout(() => submission.resolveOutcome('completed'), 5);
  });
  const summary = await sch.recover();
  await delay(30);
  const task = await sch.getTask(taskId);
  out({
    summary, state: task?.state, error: task?.error ?? null, turnId: task?.turnId ?? null,
    submits: world.calls.submitsLog, ended,
    pendingStart: Boolean(world.assignmentState[taskId]?.pendingStart),
    completion: world.assignmentState[taskId]?.completion ?? null,
  });
  world.db.close();
} else if (mode === 'write_before_receipt' || mode === 'recover_write_receipt') {
  const db = newDb();
  const files = createDeliverableStore({db});
  const permissions = createPermissionStore({db,now});
  const world = makeWorld({db,permissionStore:permissions});
  const requestId = env.BUNNY_REQUEST_ID;
  const sch = world.scheduler({readPermission:permissions.get});
  if (mode === 'write_before_receipt') {
    world.addTask(taskId,{content:promptFor(taskId),queuedAt:100});
    files.deliver({name:'units.csv',content:'draft'});
    const ask = makePermissionCard({
      requestId,action:'deliver_file',params:{name:'units.csv',content:'rows,units\n2,42'},
      risk:'high',source:{kind:'task',sessionId:taskId},createdAt:now(),files,
    });
    world.setSubmitHandler(({submission,turnId})=>{
      setTimeout(()=>{
        const permission = sch.roundFor(taskId)?.permission;
        if (!permission) {
          world.finish(sch,submission,'completed',{ask,replyIds:['assistant-'+turnId+'-0']});
          return;
        }
        if (!permission.allow || permission.requestId!==requestId) throw Error('wrong_permission');
        const saved=files.deliver({...permission.params,baseVersion:permission.targetVersion,source:'task:'+taskId});
        // Simulate the narrow gap after commit but before permissions.finish.
        marker({phase:'write_committed',version:saved.version,status:permissions.get(requestId).status});
      },5);
    });
    await sch.kick();
    await waitState(sch,taskId,['waiting_approval']);
    await sch.resolvePermission({requestId,decision:'allow'});
    hold();
  } else {
    const recovered=permissions.recoverInterrupted(now());
    await sch.recover();
    await sch.kick();
    const [file]=files.list({}).files;
    out({recovered,receipt:permissions.get(requestId).outcome,request:sch.listRequests(taskId)[0].outcome,
      state:(await sch.getTask(taskId)).state,submits:world.calls.submitsLog.length,
      file:files.read(file.id),count:files.list({}).files.length});
    db.close();
  }
} else if (mode === 'waiting_approval_hold') {
  const db = newDb();
  const permissions = createPermissionStore({ db, now });
  const world = makeWorld({ db, permissionStore: permissions });
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  const requestId = env.BUNNY_REQUEST_ID || 'perm_11111111-1111-4111-8111-111111111111';
  const card = makePermissionCard({
    requestId, action: 'browser', params: { action: 'open', url: 'https://example.test/page' },
    risk: 'high', source: { kind: 'task', sessionId: taskId }, createdAt: now(),
  });
  const sch = world.scheduler();
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    setTimeout(() => {
      world.finish(sch, submission, 'completed', { ask: card, replyIds: ['assistant-' + turnId + '-0'] });
    }, 5);
  });
  await sch.kick();
  const task = await waitState(sch, taskId, ['waiting_approval']);
  marker({ phase: 'waiting_approval', state: task.state, requestId: task.pendingRequest?.requestId,
    permissionStatus: permissions.get(requestId)?.status ?? null });
  hold();
} else if (mode === 'approval_after_restart') {
  const db = newDb();
  const permissions = createPermissionStore({ db, now });
  const world = makeWorld({ db, permissionStore: permissions });
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  let round = null;
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    setTimeout(() => {
      try { round = sch.roundFor(sessionId); } catch (error) { round = { error: error?.message }; }
      sch.noteRun(sessionId, {
        fileIds: [],
        permissionOutcome: { requestId: round?.permission?.requestId, outcome: 'executed', result: '{"ok":true}' },
        permissionResultOutcome: 'executed',
      });
      sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']);
      if (round?.permission?.requestId) {
        try { permissions.finish(round.permission.requestId, 'executed', '{"ok":true}', now()); } catch {}
      }
      submission.resolveOutcome('completed', [{ role: 'assistant', content: '已按批准继续' }]);
    }, 5);
  });
  const summary = await sch.recover();
  const before = await sch.getTask(taskId);
  const pending = sch.listRequests(taskId).find(item => item.kind === 'permission' && item.status === 'pending');
  const resolved = pending ? await sch.resolvePermission({ requestId: pending.requestId, decision: 'allow' }) : null;
  const task = await waitState(sch, taskId, ['completed', 'failed']);
  out({
    summary, beforeState: before.state, beforePending: before.pendingRequest?.requestId ?? null,
    requestId: pending?.requestId ?? null, resolved, state: task.state,
    permission: pending ? permissions.get(pending.requestId) : null,
    round, submits: world.calls.submitsLog, ended,
  });
  world.db.close();
} else if (mode === 'waiting_answer_hold') {
  const db = newDb();
  const world = makeWorld({ db });
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  const card = {
    steps: [{ question: '选哪个？', multiple: false, options: [{ label: '甲', description: '' }, { label: '乙', description: '' }] }],
    createdAt: now(), status: 'pending',
  };
  const sch = world.scheduler();
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    setTimeout(() => {
      world.finish(sch, submission, 'completed', { ask: card, replyIds: ['assistant-' + turnId + '-0'] });
    }, 5);
  });
  await sch.kick();
  const task = await waitState(sch, taskId, ['waiting_answer']);
  marker({ phase: 'waiting_answer', state: task.state, requestId: task.pendingRequest?.requestId });
  hold();
} else if (mode === 'answer_after_restart') {
  const db = newDb();
  const world = makeWorld({ db });
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  world.setSubmitHandler(({ submission, sessionId, turnId, input }) => {
    setTimeout(() => {
      sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']);
      submission.resolveOutcome('completed', [{ role: 'assistant', content: '收到回答' }]);
    }, 5);
  });
  const summary = await sch.recover();
  const before = await sch.getTask(taskId);
  const pending = sch.listRequests(taskId).find(item => item.kind === 'ask' && (item.status === 'pending' || item.status === 'skipped'));
  const resolved = pending ? await sch.answerRequest({ requestId: pending.requestId, text: '甲' }) : null;
  const task = await waitState(sch, taskId, ['completed', 'failed']);
  out({
    summary, beforeState: before.state, beforePending: before.pendingRequest?.requestId ?? null,
    requestId: pending?.requestId ?? null, resolved, state: task.state,
    submits: world.calls.submitsLog, ended,
  });
  world.db.close();
} else if (mode === 'coordinate_turn_hold') {
  const db = newDb();
  const world = makeWorld({ db });
  world.addTask(taskId, { content: promptFor(taskId), queuedAt: 100 });
  const store = createDeliverableStore({ db });
  const client = createModelBrokerClient({ baseUrl: env.BUNNY_BROKER_URL, token: env.BUNNY_BROKER_TOKEN });
  const model = {
    providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-responses',
    contextWindow: 128000, maxTokens: 2048,
  };
  let sch;
  let reports = null;
  if (env.BUNNY_REPORT_HOLD === '1' || env.BUNNY_REPORT_FLUSH === '1') {
    async function readTask(sessionId) {
      const task = await sch.getTask(sessionId);
      const page = world.eventStore.list(sessionId, { afterSeq: 0, limit: 100 });
      return { task, events: page.events };
    }
    reports = createBunnyTaskReports({
      rawDb: db, mainSessionId: 'root', readTask, now,
      postMessage: async message => {
        if (env.BUNNY_REPORT_HOLD === '1') {
          marker({ phase: 'report_post', message });
          await new Promise(() => {});
        }
        appendDeliveredLog(message);
      },
    });
  }
  sch = world.scheduler({ onTaskEnded: event => reports ? reports.deliver(event) : undefined });
  world.setSubmitHandler(async ({ submission, sessionId, turnId, input }) => {
    const controller = new AbortController();
    const run = { role: 'task', model, source: { kind: 'task', sessionId }, permissionMode: 'default' };
    try {
      const value = await coordinate(run, {
        client,
        input: [{ role: 'user', content: input.message.content }],
        files: { store, taskSource: 'task:' + sessionId },
        signal: controller.signal,
        check() {},
        onToolCall(event) {
          logEvent(env.BUNNY_TOOL_LOG, { sessionId, turnId, ...event });
        },
        onPermissionOutcome(requestId, outcome, result) {
          logEvent(env.BUNNY_PERMISSION_LOG, { requestId, outcome, result });
        },
      }, () => {});
      const segments = Array.isArray(value) ? value : [value];
      const text = segments.filter(part => typeof part === 'string').join('\n');
      world.eventStore.append(sessionId, { type: 'message.assistant', payload: { text, turnId } });
      try { sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']); } catch {}
      submission.resolveOutcome('completed', segments.map(part => ({ role: 'assistant', content: part })));
    } catch (error) {
      submission.fail(error);
    }
  });
  if (env.BUNNY_REPORT_FLUSH === '1') {
    const summary = await sch.recover();
    const flushed = await reports.flushPending();
    let redelivered = null;
    let row = db.prepare('SELECT * FROM bunny_task_reports LIMIT 1').get();
    if (row) {
      for (let i = 0; i < 2; i++) {
        try {
          redelivered = await reports.deliver({
            sessionId: row.session_id, state: row.state,
            ...(row.error ? { error: row.error } : {}), dedupeKey: row.dedupe_key,
          });
        } catch (error) { redelivered = { error: error?.message }; }
      }
    }
    row = db.prepare('SELECT report_key, session_id, state, delivered_at_ms, message_id FROM bunny_task_reports LIMIT 1').get();
    const task = await sch.getTask(taskId);
    const files = store.list({}).files;
    const deliveredLines = env.BUNNY_DELIVERED_LOG && existsSync(env.BUNNY_DELIVERED_LOG)
      ? readFileSync(env.BUNNY_DELIVERED_LOG, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      : [];
    out({
      summary, flushed, redelivered, reportRow: row ?? null, taskState: task?.state ?? null,
      files: files.map(file => ({ name: file.name, folder: file.folder, version: file.version })),
      delivered: deliveredLines,
    });
    world.db.close();
  } else {
    await sch.kick();
    hold();
  }
} else if (mode === 'recover_report') {
  const db = newDb();
  const world = makeWorld({ db });
  const store = createDeliverableStore({ db });
  let sch;
  async function readTask(sessionId) {
    const task = await sch.getTask(sessionId);
    const page = world.eventStore.list(sessionId, { afterSeq: 0, limit: 100 });
    return { task, events: page.events };
  }
  const reports = createBunnyTaskReports({
    rawDb: db, mainSessionId: 'root', readTask, now,
    postMessage: async message => { appendDeliveredLog(message); },
  });
  sch = world.scheduler({ onTaskEnded: event => reports.deliver(event) });
  const summary = await sch.recover();
  const flushed = await reports.flushPending();
  let row = db.prepare('SELECT * FROM bunny_task_reports LIMIT 1').get();
  let redelivered = null;
  if (row) {
    redelivered = await reports.deliver({
      sessionId: row.session_id, state: row.state,
      ...(row.error ? { error: row.error } : {}), dedupeKey: row.dedupe_key,
    });
  }
  row = db.prepare('SELECT report_key, session_id, state, delivered_at_ms, message_id FROM bunny_task_reports LIMIT 1').get();
  const task = await sch.getTask(taskId);
  const files = store.list({}).files;
  const deliveredLines = env.BUNNY_DELIVERED_LOG && existsSync(env.BUNNY_DELIVERED_LOG)
    ? readFileSync(env.BUNNY_DELIVERED_LOG, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  out({
    summary, flushed, redelivered, reportRow: row ?? null, taskState: task?.state ?? null,
    files: files.map(file => ({ name: file.name, folder: file.folder, version: file.version })),
    delivered: deliveredLines,
  });
  world.db.close();
} else {
  throw Error('unknown_mode:' + mode);
}
