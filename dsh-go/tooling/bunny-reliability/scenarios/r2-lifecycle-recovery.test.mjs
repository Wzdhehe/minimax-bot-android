// SPDX-License-Identifier: AGPL-3.0-only
// R2: task lifecycle and crash recovery against the real SQLite task scheduler
// and real task report store. Core kill windows use real child processes and
// SIGKILL so a second process must recover from durable state alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, createTaskWorld } from '../helpers/task-world.mjs';
import { makeTempDir, delay, waitFor, attachTransactions } from '../helpers/common.mjs';
import { makePermissionCard } from '../helpers/permission-cards.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createPermissionStore } from '../../android-node-probe/bunny-permissions.mjs';
import { createBunnyTaskReports, taskReportKey } from '../../../runtime/minimax-bot-host/bunny-task-reports.mjs';
import { createFakeBroker, responsesFunctionCall, responsesTextEvents } from '../fixtures/fake-broker.mjs';

const childScript = fileURLToPath(new URL('../fixtures/crash-child.mjs', import.meta.url));

function spawnChild(mode, env) {
  const child = spawn(process.execPath, [childScript], {
    env: { ...process.env, ...env, BUNNY_MODE: mode },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child, exited, getStdout: () => stdout, getStderr: () => stderr };
}

async function waitJson(path, predicate = () => true, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path)) {
      try {
        const value = JSON.parse(readFileSync(path, 'utf8'));
        if (predicate(value)) return value;
      } catch { /* file write may be in progress */ }
    }
    if (Date.now() > deadline) throw Error('timed out waiting for marker ' + path);
    await delay(15);
  }
}

async function killAndWait(run) {
  run.child.kill('SIGKILL');
  const result = await run.exited;
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0, 'child was actually killed by SIGKILL');
  return result;
}

async function runToCompletion(mode, env, timeoutMs = 12000) {
  const run = spawnChild(mode, env);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      run.child.kill('SIGKILL');
      reject(Error('child timeout ' + mode));
    }, timeoutMs);
  });
  const result = await Promise.race([run.exited, timeout]).finally(() => clearTimeout(timer));
  assert.equal(result.code, 0, 'child ' + mode + ' failed: ' + run.getStderr() + run.getStdout());
  return JSON.parse(readFileSync(env.BUNNY_OUT, 'utf8'));
}

function baseEnv(dir) {
  return {
    BUNNY_DB: join(dir, 'bunny.sqlite'),
    BUNNY_STATE: join(dir, 'official-state.json'),
    BUNNY_MARKER: join(dir, 'marker.json'),
    BUNNY_OUT: join(dir, 'out.json'),
    BUNNY_SUBMIT_LOG: join(dir, 'submits.jsonl'),
  };
}

test('R2 SIGKILL before dispatch keeps the task queued and it starts exactly once after restart', async t => {
  const temp = makeTempDir('r2-queued-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  const run = spawnChild('queued_hold', { ...env, BUNNY_TASK_ID: 'task-a' });
  const ready = await waitJson(env.BUNNY_MARKER, value => value.ready === true);
  assert.equal(ready.phase, 'queued');
  await killAndWait(run);

  const out = await runToCompletion('recover_kick', { ...env, BUNNY_TASK_ID: 'task-a' });
  assert.equal(out.state, 'completed');
  assert.equal(out.submits.length, 1, 'one explicit dispatch after restart');
  assert.equal(out.submits[0].sessionId, 'task-a');
  assert.equal(out.pendingStart, false);
  assert.equal(out.completion?.state, undefined, 'local completion does not rewrite official assignment');
  assert.doesNotMatch(JSON.stringify(out), /Bearer\s+[A-Za-z0-9]{8,}|sk-[A-Za-z0-9]{8,}/);
});

test('R2 SIGKILL while dispatch acceptance is pending never replays the interrupted turn', async t => {
  const temp = makeTempDir('r2-before-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  const run = spawnChild('dispatch_before_accept', { ...env, BUNNY_TASK_ID: 'task-b' });
  const marker = await waitJson(env.BUNNY_MARKER, value => value.phase === 'awaiting_acceptance');
  assert.equal(marker.sessionId, 'task-b');
  await killAndWait(run);

  const out = await runToCompletion('recover_only', { ...env, BUNNY_TASK_ID: 'task-b' });
  assert.equal(out.state, 'failed');
  assert.equal(out.error, 'bunny_task_interrupted');
  assert.equal(out.submits.length, 0, 'recovery must not resubmit an uncertain dispatch');
  assert.equal(out.pendingStart, false, 'stale pendingStart is cleared after recording failure');
  assert.equal(out.ended.length, 1);
  assert.equal(out.ended[0].state, 'failed');
  assert.equal(out.ended[0].recovered, true);
  assert.ok(out.summary.failed >= 1);
});

test('R2 SIGKILL after dispatch acceptance leaves a running turn; restart marks it interrupted without replay', async t => {
  const temp = makeTempDir('r2-after-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  const run = spawnChild('dispatch_after_accept', { ...env, BUNNY_TASK_ID: 'task-b2' });
  const marker = await waitJson(env.BUNNY_MARKER, value => value.phase === 'running');
  assert.equal(marker.state, 'running');
  assert.ok(marker.turnId);
  await killAndWait(run);

  const out = await runToCompletion('recover_only', { ...env, BUNNY_TASK_ID: 'task-b2' });
  assert.equal(out.state, 'failed');
  assert.equal(out.error, 'bunny_task_interrupted');
  assert.equal(out.submits.length, 0, 'the accepted paid turn is not executed twice');
  assert.equal(out.turnId, marker.turnId, 'recovered record keeps the original turn identity');
  assert.equal(out.ended.length, 1);
  assert.equal(out.ended[0].error, 'bunny_task_interrupted');
});

test('R2 SIGKILL while waiting approval preserves one pending permission and resumes only after restart approval', async t => {
  const temp = makeTempDir('r2-approval-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  const requestId = 'perm_22222222-2222-4222-8222-222222222222';
  const run = spawnChild('waiting_approval_hold', {
    ...env, BUNNY_TASK_ID: 'task-c', BUNNY_REQUEST_ID: requestId,
  });
  const marker = await waitJson(env.BUNNY_MARKER, value => value.phase === 'waiting_approval');
  assert.equal(marker.state, 'waiting_approval');
  assert.equal(marker.requestId, requestId);
  assert.equal(marker.permissionStatus, 'pending');
  await killAndWait(run);

  // While waiting, the durable SQLite record still has no decision.
  const raw = attachTransactions(openDatabase(env.BUNNY_DB));
  const pendingRow = raw.prepare('SELECT status, decision FROM preview_permission_requests WHERE request_id=?').get(requestId);
  assert.deepEqual({ ...pendingRow }, { status: 'pending', decision: null });
  raw.close();

  const out = await runToCompletion('approval_after_restart', {
    ...env, BUNNY_TASK_ID: 'task-c', BUNNY_REQUEST_ID: requestId,
  });
  assert.equal(out.beforeState, 'waiting_approval');
  assert.equal(out.beforePending, requestId);
  assert.equal(out.summary.waiting, 1);
  assert.equal(out.requestId, requestId);
  assert.equal(out.resolved.decision, 'allow');
  assert.equal(out.state, 'completed');
  assert.equal(out.permission.status, 'completed');
  assert.equal(out.permission.decision, 'allow');
  assert.equal(out.permission.outcome, 'executed');
  assert.equal(out.round.permission.allow, true);
  assert.equal(out.round.permission.action, 'browser');
  assert.equal(out.round.permission.requestId, requestId);
  assert.equal(out.submits.length, 1, 'approval creates exactly one fresh round');
  assert.equal(out.ended.length, 1);
  assert.equal(out.ended[0].state, 'completed');
});

test('R2 SIGKILL while waiting for Ask preserves the request and accepts one answer after restart', async t => {
  const temp = makeTempDir('r2-ask-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  const run = spawnChild('waiting_answer_hold', { ...env, BUNNY_TASK_ID: 'task-e' });
  const marker = await waitJson(env.BUNNY_MARKER, value => value.phase === 'waiting_answer');
  assert.equal(marker.state, 'waiting_answer');
  assert.ok(marker.requestId);
  await killAndWait(run);

  const out = await runToCompletion('answer_after_restart', { ...env, BUNNY_TASK_ID: 'task-e' });
  assert.equal(out.beforeState, 'waiting_answer');
  assert.equal(out.beforePending, marker.requestId);
  assert.equal(out.requestId, marker.requestId);
  assert.equal(out.resolved.status, 'answered');
  assert.equal(out.state, 'completed');
  assert.equal(out.submits.length, 1);
  assert.equal(out.submits[0].content, '甲');
});

test('R2 SIGKILL during a real model call before tool execution writes nothing and never replays', async t => {
  const temp = makeTempDir('r2-tool-before-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  let requested;
  const requestSeen = new Promise(resolve => { requested = resolve; });
  const broker = await createFakeBroker({
    async handler({ req, res }) {
      requested();
      await new Promise(resolve => {
        res.once('close', resolve);
        req.once('aborted', resolve);
      });
    },
  });
  t.after(() => broker.close());
  const run = spawnChild('coordinate_turn_hold', {
    ...env, BUNNY_TASK_ID: 'task-d', BUNNY_PROMPT: '请生成 summary.csv',
    BUNNY_BROKER_URL: broker.baseUrl, BUNNY_BROKER_TOKEN: broker.token,
  });
  await Promise.race([
    requestSeen,
    delay(6000).then(() => { throw Error('model request never reached fake broker'); }),
  ]);
  await delay(30);
  assert.equal(broker.requests.length, 1);
  await killAndWait(run);

  const db = attachTransactions(openDatabase(env.BUNNY_DB));
  const store = createDeliverableStore({ db });
  assert.deepEqual(store.list({}).files, [], 'no deliverable exists before the model returned a tool call');
  db.close();

  const out = await runToCompletion('recover_only', { ...env, BUNNY_TASK_ID: 'task-d' });
  assert.equal(out.state, 'failed');
  assert.equal(out.error, 'bunny_task_interrupted');
  assert.equal(out.submits.length, 0);
  assert.equal(broker.requests.length, 1, 'restart did not send a second model request');
});

test('R2 tool result survives SIGKILL before the report receipt; restart flushes exactly one report', async t => {
  const temp = makeTempDir('r2-tool-after-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  env.BUNNY_DELIVERED_LOG = join(temp.directory, 'delivered.jsonl');
  env.BUNNY_TOOL_LOG = join(temp.directory, 'tools.jsonl');
  const broker = await createFakeBroker({
    async handler({ index, startSse, sendEvent, endSse }) {
      startSse();
      if (index === 0) {
        sendEvent(responsesFunctionCall({
          callId: 'call_deliver_summary', name: 'deliver_file',
          args: { name: 'summary.csv', content: 'month,total\n1,10\n2,20\n' },
        }));
      } else {
        for (const event of responsesTextEvents('已生成 summary.csv', { chunks: 2 })) sendEvent(event);
      }
      endSse();
    },
  });
  t.after(() => broker.close());
  const run = spawnChild('coordinate_turn_hold', {
    ...env, BUNNY_TASK_ID: 'task-d', BUNNY_PROMPT: '请生成 summary.csv',
    BUNNY_BROKER_URL: broker.baseUrl, BUNNY_BROKER_TOKEN: broker.token,
    BUNNY_REPORT_HOLD: '1',
  });
  const marker = await waitJson(env.BUNNY_MARKER, value => value.phase === 'report_post', 10000);
  assert.ok(marker.message.messageId, 'report message identity was generated before the crash');
  await killAndWait(run);

  // Deliverable exists, report row is pending, and the message was never recorded as delivered.
  const db = attachTransactions(openDatabase(env.BUNNY_DB));
  const store = createDeliverableStore({ db });
  const files = store.list({}).files;
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'summary.csv');
  assert.equal(store.read(files[0].id).text, 'month,total\n1,10\n2,20\n');
  const reportRow = { ...db.prepare('SELECT report_key, state, delivered_at_ms, message_id FROM bunny_task_reports').get() };
  assert.equal(reportRow.state, 'completed');
  assert.equal(reportRow.delivered_at_ms, null);
  assert.equal(reportRow.message_id, marker.message.messageId);
  const toolEvents = readFileSync(env.BUNNY_TOOL_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(toolEvents.some(event => event.phase === 'finished' && event.name === 'deliver_file' && event.status === 'completed'));
  db.close();

  const out = await runToCompletion('recover_report', {
    ...env, BUNNY_TASK_ID: 'task-d', BUNNY_DELIVERED_LOG: env.BUNNY_DELIVERED_LOG,
  });
  assert.equal(out.summary.completed, 0);
  assert.equal(out.flushed.delivered, 1);
  assert.equal(out.flushed.failed, 0);
  assert.equal(out.delivered.length, 1, 'completion report is posted once');
  assert.equal(out.delivered[0].messageId, marker.message.messageId);
  assert.equal(out.delivered[0].taskSessionId, 'task-d');
  assert.equal(out.redelivered.reused, true);
  assert.equal(out.redelivered.dispatched, undefined);
  assert.equal(out.files.length, 1);
  assert.ok(out.reportRow.delivered_at_ms > 0);
  assert.equal(out.taskState, 'completed');
});

test('R2 late result after cancellation and double recovery never rewrite the single terminal state', async t => {
  const temp = makeTempDir('r2-late-');
  t.after(() => temp.cleanup());
  const env = baseEnv(temp.directory);
  // First process: cancelled while a round is pending and late completion arrives.
  const db1 = openDatabase(env.BUNNY_DB);
  const world1 = createTaskWorld({ db: db1, statePath: env.BUNNY_STATE });
  const ended1 = [];
  world1.addTask('task-late', { content: '任务 late', queuedAt: 100 });
  const sch1 = world1.scheduler({ onTaskEnded: event => ended1.push(event) });
  let heldSubmission;
  world1.setSubmitHandler(({ submission }) => { heldSubmission = submission; });
  await sch1.kick();
  const running = await sch1.getTask('task-late');
  assert.equal(running.state, 'running');
  const cancelled = await sch1.cancelTask('task-late');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(heldSubmission.resolveOutcome('completed', [{ role: 'assistant', content: 'late' }]), false,
    'abort already completed the submission; a late completion cannot resolve it twice');
  await delay(20);
  const afterCancel = await sch1.getTask('task-late');
  assert.equal(afterCancel.state, 'cancelled');
  assert.ok(ended1.length >= 1);
  assert.ok(ended1.every(event => event.state === 'cancelled'));
  assert.equal(new Set(ended1.map(event => event.dedupeKey)).size, 1,
    'cancel and late settlement share one dedupe key so report delivery stays single');

  // Second process: recovery twice must not create a second terminal event.
  const db2 = openDatabase(env.BUNNY_DB);
  const world2 = createTaskWorld({ db: db2, statePath: env.BUNNY_STATE });
  const ended2 = [];
  const sch2 = world2.scheduler({ onTaskEnded: event => ended2.push(event) });
  const summaryA = await sch2.recover();
  const summaryB = await sch2.recover();
  assert.deepEqual(Object.values(summaryA).every(value => Number.isInteger(value)), true);
  assert.deepEqual(Object.values(summaryB).every(value => value === 0), true, 'second recovery is a no-op');
  assert.equal(ended2.length, 0);
  assert.equal((await sch2.getTask('task-late')).state, 'cancelled');
  db2.close();
  // db1 has no pending work and can be closed now.
  db1.close();
});

test('R2 SQLite running rows reconcile with official turn status and dedupe completion reports across restarts', async t => {
  const temp = makeTempDir('r2-mismatch-');
  t.after(() => temp.cleanup());
  const dbPath = join(temp.directory, 'mismatch.sqlite');
  const statePath = join(temp.directory, 'state.json');
  const db1 = openDatabase(dbPath);
  const world1 = createTaskWorld({ db: db1, statePath, concurrency: () => 2 });
  world1.addTask('task-ok', { content: '完成的任务', queuedAt: 100 });
  world1.addTask('task-unknown', { content: '中断的任务', queuedAt: 110 });
  const sch1 = world1.scheduler({ concurrency: () => 2 });
  world1.setSubmitHandler(() => { /* accepted turns never complete before the crash */ });
  await sch1.kick();
  await waitFor(async () => {
    const a = await sch1.getTask('task-ok');
    const b = await sch1.getTask('task-unknown');
    return a.state === 'running' && b.state === 'running';
  });
  const turnOk = (await sch1.getTask('task-ok')).turnId;
  const turnUnknown = (await sch1.getTask('task-unknown')).turnId;
  assert.ok(turnOk && turnUnknown);
  db1.close();

  const db2 = openDatabase(dbPath);
  const world2 = createTaskWorld({ db: db2, statePath });
  const posts = [];
  let sch2;
  async function readTask(sessionId) {
    const task = await sch2.getTask(sessionId);
    const page = world2.eventStore.list(sessionId, { afterSeq: 0, limit: 100 });
    return { task, events: page.events };
  }
  const reports = createBunnyTaskReports({
    rawDb: db2, mainSessionId: 'root', now: () => 5000, readTask,
    postMessage: async message => { posts.push(message); },
  });
  const ended = [];
  sch2 = world2.scheduler({
    onTaskEnded: event => { ended.push(event); return reports.deliver(event); },
    turnStatus: async (sessionId, turnId) => turnId === turnOk && sessionId === 'task-ok' ? 'completed' : undefined,
  });
  const summary = await sch2.recover();
  assert.equal(summary.completed, 1);
  assert.equal(summary.failed, 1);
  assert.equal((await sch2.getTask('task-ok')).state, 'completed');
  assert.equal((await sch2.getTask('task-unknown')).state, 'failed');
  assert.equal((await sch2.getTask('task-unknown')).error, 'bunny_task_interrupted');
  await delay(30);
  assert.equal(posts.length, 2, 'one report per terminal task');
  const firstKeys = new Set(posts.map(post => post.messageId));
  assert.equal(firstKeys.size, 2);
  assert.equal(world2.calls.submitsLog.length, 0, 'no replay');

  // Repeating recovery and report delivery after a third process start stays idempotent.
  const summaryAgain = await sch2.recover();
  assert.deepEqual(Object.values(summaryAgain).every(value => value === 0), true);
  const reused = await Promise.all([
    reports.deliver({ sessionId: 'task-ok', state: 'completed', dedupeKey: ended.find(e => e.sessionId === 'task-ok').dedupeKey }),
    reports.deliver({ sessionId: 'task-ok', state: 'completed', dedupeKey: ended.find(e => e.sessionId === 'task-ok').dedupeKey }),
  ]);
  assert.equal(posts.length, 2, 'duplicate delivery attempts reuse the deterministic report without posting again');
  assert.ok(reused.every(result => result.delivered === true && result.reused === true));
  assert.equal(reused[0].messageId, reused[1].messageId);
  db2.close();
});

test('R2 SIGKILL after file commit and before approval receipt requires review without another write', async t => {
  const temp = makeTempDir('r2-write-receipt-');
  t.after(() => temp.cleanup());
  const env = {...baseEnv(temp.directory), BUNNY_TASK_ID:'task-write',
    BUNNY_REQUEST_ID:'perm_33333333-3333-4333-8333-333333333333'};
  const run = spawnChild('write_before_receipt',env);
  t.after(()=>{ if(run.child.exitCode===null && !run.child.signalCode) run.child.kill('SIGKILL'); });
  const marker = await waitJson(env.BUNNY_MARKER, value=>value.phase==='write_committed');
  assert.equal(marker.status,'claimed');
  assert.ok(marker.version);
  assert.equal((await killAndWait(run)).signal,'SIGKILL');
  for (const recovered of [1,0]) {
    const result=await runToCompletion('recover_write_receipt',env);
    assert.equal(result.recovered,recovered);
    assert.equal(result.receipt,'needs_review');
    assert.equal(result.request,'needs_review');
    assert.equal(result.state,'failed');
    assert.equal(result.submits,0);
    assert.equal(result.count,1);
    assert.equal(result.file.version,marker.version);
    assert.equal(result.file.text,'rows,units\n2,42');
  }
});
