// SPDX-License-Identifier: AGPL-3.0-only
// Windows-runnable coverage for the mobile task scheduler. The official
// Assignment repository, ingress and executor are represented by small fakes
// so the serial slot, wait states, atomic decisions and recovery rules can be
// exercised without the Linux FD store.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBunnyTaskScheduler, TASK_LIMITS } from './bunny-task-scheduler.mjs';
import { createBunnyTaskEventStore, createBunnyTaskQuery } from './bunny-task-events.mjs';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Promise.resolve(); };
async function waitFor(check, message = 'condition') {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await flush();
  }
  throw Error('timed out waiting for ' + message);
}

function permissionAsk({
  sessionId = 'task-a',
  requestId = 'perm_11111111-2222-3333-4444-555555555555',
  createdAt = 1000,
  expiresAt = createdAt + TASK_LIMITS.askTimeoutMs,
  action = 'deliver_file',
  params = { name: 'report.md', content: 'x' },
} = {}) {
  return {
    steps: [{ question: '允许？', multiple: false, options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }] }],
    createdAt, expiresAt, status: 'pending',
    permission: {
      schemaVersion: 1, requestId, action, params, risk: 'normal',
      digest: 'a'.repeat(64), targetVersion: null, createdAt, expiresAt,
      source: { kind: 'task', sessionId },
    },
  };
}

function askCard(createdAt = 1000) {
  return { steps: [{ question: '选哪个？', multiple: false, options: [{ label: '甲', description: '' }, { label: '乙', description: '' }] }],
    createdAt, status: 'pending' };
}

function createWorld() {
  const rawDb = new DatabaseSync(':memory:');
  let clock = 1000;
  let ids = 0;
  const assignments = new Map();
  const views = new Map();
  const calls = {
    stages: [], releases: [], submits: [], aborts: [], cancelQueued: [],
    clearPendingStart: [], closes: [], reopens: [], events: [], recoverDispatch: [],
    permissionCreates: [], permissionClaims: [],
  };
  const modelUnavailable = new Set();
  const permissionRecords = new Map();
  let abortEnabled = true;
  let cancelQueuedEnabled = true;
  const submissions = [];

  function addTask(sessionId, { title, content = '完成任务 ' + sessionId, queuedAt, completion } = {}) {
    const assignment = {
      assignerSessionId: 'root', assignerAgentName: 'bunny', assignerWasRoot: true, reportBack: true,
      assignedAt: queuedAt ?? clock, via: 'create', depth: 1, requestId: 'req-' + sessionId,
      requestAssignerSessionId: 'root', goal: content,
      doneWhen: ['给出结果'], userWords: '用户原话 ' + sessionId,
      ...(completion ? { completion } : { pendingStart: { content, queuedAt: queuedAt ?? clock } }),
    };
    assignments.set(sessionId, assignment);
    views.set(sessionId, {
      sessionId, title: title ?? '任务 ' + sessionId,
      session: { sessionId, agentName: 'bunny', sessionType: 'branch', sessionKind: 'conversation',
        visibility: 'hidden', purpose: 'bunny-assignment:root',
        effectiveModel: 'native/work', effectiveModelThinking: { effort: 'high' },
        effectiveModelContextWindow: 200000, effectiveModelMaxOutputTokens: 4096 },
      space: { id: 'space-1', name: '内部空间' },
      worklineId: 'space-1',
      model: { providerId: 'native', modelId: 'work', available: true },
    });
    return assignment;
  }

  const repo = {
    async get(sessionId) { return clone(assignments.get(sessionId)); },
    async list() {
      return [...assignments].map(([sessionId, assignment]) => ({ sessionId, assignment: clone(assignment) }))
        .filter(({ sessionId }) => views.has(sessionId));
    },
    async clearPendingStart(sessionId, note) {
      calls.clearPendingStart.push({ sessionId, note: clone(note) });
      const current = assignments.get(sessionId);
      if (!current) return undefined;
      const { pendingStart, ...rest } = current;
      assignments.set(sessionId, rest);
      return clone(rest);
    },
    async close(sessionId, completion) {
      calls.closes.push({ sessionId, completion: clone(completion) });
      const current = assignments.get(sessionId);
      if (!current) throw Error('missing');
      const { pendingStart, ...rest } = current;
      const saved = { ...rest, completion: clone(completion) };
      assignments.set(sessionId, saved);
      return clone(saved);
    },
    async reopen(sessionId, startedAt) {
      calls.reopens.push({ sessionId, startedAt });
      const current = assignments.get(sessionId);
      if (!current) return false;
      if (!current.completion || current.completion.state !== 'completed' || current.completion.at > startedAt) return false;
      const { completion, ...rest } = current;
      assignments.set(sessionId, rest);
      return true;
    },
    async appendEvent(sessionId, event) {
      calls.events.push({ sessionId, event: clone(event) });
      return true;
    },
  };

  const tasks = {
    async listTasks({ callerSessionId }) {
      assert.equal(callerSessionId, 'root');
      return [...views.values()].map(view => ({
        ...clone(view),
        assignment: clone(assignments.get(view.sessionId)),
      })).filter(view => view.assignment);
    },
    async getTask({ callerSessionId, sessionId }) {
      assert.equal(callerSessionId, 'root');
      if (!views.has(sessionId) || !assignments.has(sessionId)) return undefined;
      return {
        ...clone(views.get(sessionId)),
        assignment: clone(assignments.get(sessionId)),
      };
    },
  };

  const ingress = {
    async submit(input) {
      assert.equal(input.source, 'api');
      assert.equal(input.allowQueue, true);
      const turnId = 'turn-' + (++ids);
      const itemId = 'item-' + ids;
      let resolve;
      let reject;
      const completion = new Promise((res, rej) => { resolve = res; reject = rej; });
      const submission = {
        sessionId: input.sessionId, turnId, itemId, clientRequestId: input.clientRequestId,
        content: input.message.content, done: false, resolve, reject, completion,
      };
      submissions.push(submission);
      calls.submits.push({ ...input, content: input.message.content, turnId, itemId });
      submission.resolveOutcome = (status = 'completed', messages = []) => {
        if (submission.done) return false;
        submission.done = true;
        submission.resolve({ turnId, status, messages });
        return true;
      };
      return {
        turnId, mode: 'queued',
        queue: { itemId, position: 1, ahead: 0 },
        completion,
      };
    },
    async abort(sessionId, reason, turnId) {
      calls.aborts.push({ sessionId, reason, turnId });
      const submission = submissions.find(item => item.turnId === turnId && !item.done);
      if (!submission || !abortEnabled) return false;
      submission.done = true;
      submission.resolve({ turnId, status: 'aborted', messages: [] });
      return true;
    },
    async cancelQueued(sessionId, itemId) {
      calls.cancelQueued.push({ sessionId, itemId });
      const submission = submissions.find(item => item.itemId === itemId && !item.done);
      if (!submission) return undefined;
      if (!cancelQueuedEnabled) return undefined;
      if (submission.sessionId !== sessionId) return undefined;
      submission.done = true;
      submission.resolve({ turnId: submission.turnId, status: 'aborted', messages: [] });
      return { itemId, sessionId, status: 'cancelled' };
    },
  };

  const staged = new Map();
  const executor = {
    stage(input) {
      if (staged.has(input.requestId)) throw Error('bunny_submission_unavailable');
      staged.set(input.requestId, input);
      calls.stages.push(clone(input));
      let released = false;
      return () => {
        if (released) return;
        released = true;
        staged.delete(input.requestId);
        calls.releases.push(input.requestId);
      };
    },
  };

  const ports = {
    createPermission({ messageId, permission, nowMs }) {
      calls.permissionCreates.push({ messageId, permission: clone(permission), nowMs });
      if (!permission?.requestId) throw Error('permission_card_invalid');
      if (permissionRecords.has(permission.requestId)) throw Error('permission_duplicate_conflict');
      const record = { ...clone(permission), messageId, status: 'pending', decision: null, outcome: null };
      permissionRecords.set(permission.requestId, record);
      return clone(record);
    },
    claimPermission({ request, decision, nowMs }) {
      calls.permissionClaims.push({ requestId: request.requestId, decision, nowMs });
      const record = permissionRecords.get(request.requestId);
      if (!record) throw Error('permission_missing');
      if (record.status !== 'pending') throw Error('permission_closed');
      if (record.expiresAt <= nowMs) throw Error('permission_expired');
      record.status = decision === 'allow' ? 'claimed' : 'completed';
      record.decision = decision;
      return { action: record.action, params: clone(record.params), digest: record.digest,
        targetVersion: record.targetVersion ?? null, allow: decision === 'allow' };
    },
  };

  function scheduler(options = {}) {
    return createBunnyTaskScheduler({
      mainSessionId: 'root', rawDb, tasks, repo, ingress, executor,
      resolveModel: session => {
        if (modelUnavailable.has(session.sessionId)) throw Error('bunny_model_unavailable');
        return { providerId: 'native', modelId: 'work', apiFormat: 'anthropic-messages',
          effort: 'high', contextWindow: 200000, maxTokens: 4096 };
      },
      systemPrompt: ({ session }) => 'TASK SYSTEM ' + session.sessionId,
      permissionMode: () => 'default',
      now: () => clock,
      recoverDispatch: options.recoverDispatch,
      resumeReadOnly: options.resumeReadOnly,
      validPeerWake: options.validPeerWake,
      liveSteering: options.liveSteering,
      turnStatus: options.turnStatus,
      events: options.events,
      onTaskEnded: options.onTaskEnded,
      concurrency: options.concurrency,
      releaseInput: options.releaseInput,
      createPermission: ports.createPermission,
      claimPermission: ports.claimPermission,
      readPermission: options.readPermission,
      closePermission: options.closePermission,
    });
  }

  function finish(sch, submission, status = 'completed', { ask, replyIds } = {}) {
    if (ask !== undefined || replyIds !== undefined) {
      sch.noteRun(submission.sessionId, { ask, fileIds: ask ? ['file-1'] : [] });
      sch.noteReply(submission.sessionId, submission.turnId, replyIds ?? ['assistant-' + submission.turnId + '-0']);
    }
    return submission.resolveOutcome(status);
  }

  return {
    rawDb, assignments, views, calls, modelUnavailable, permissionRecords, submissions, ports,
    get now() { return clock; },
    advance(ms) { clock += ms; },
    setAbortEnabled(value) { abortEnabled = value; },
    setCancelQueuedEnabled(value) { cancelQueuedEnabled = value; },
    addTask, scheduler, finish, repo, tasks, ingress, executor,
    setClock(value) { clock = value; },
  };
}

test('tasks start serially, consume pendingStart and keep the next task queued', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '任务 A' });
  world.addTask('task-b', { queuedAt: 90, content: '任务 B' });
  const scheduler = world.scheduler();
  await scheduler.kick();
  assert.equal(world.calls.submits.length, 1);
  assert.equal(world.calls.submits[0].sessionId, 'task-b', 'oldest queued task starts first');
  assert.equal(world.calls.stages[0].text, '任务 B');
  assert.deepEqual(world.calls.stages[0].model, {
    providerId: 'native', modelId: 'work', apiFormat: 'anthropic-messages',
    effort: 'high', contextWindow: 200000, maxTokens: 4096,
  });
  assert.equal(world.assignments.get('task-b').pendingStart, undefined);
  assert.equal(world.calls.clearPendingStart.length, 1);
  assert.equal(world.calls.clearPendingStart[0].note.spaceId, 'space-1');
  let taskB = await scheduler.getTask('task-b');
  let taskA = await scheduler.getTask('task-a');
  assert.equal(taskB.state, 'running');
  assert.equal(taskA.state, 'queued');
  assert.equal(world.calls.submits.length, 1, 'second task does not start in parallel');

  const first = world.submissions[0];
  assert.equal(scheduler.dispatchReady({ sessionId: 'task-b', clientRequestId: first.clientRequestId }), true);
  assert.equal(scheduler.dispatchReady({ sessionId: 'task-a', clientRequestId: first.clientRequestId }), false);
  const round = scheduler.roundFor('task-b');
  assert.equal(round.role, 'task');
  assert.equal(round.permissionMode, 'default');
  assert.equal(round.systemPrompt, 'TASK SYSTEM task-b');
  assert.throws(() => scheduler.roundFor('task-a'), { message: 'bunny_task_unavailable' });

  world.finish(scheduler, first);
  await waitFor(async () => world.calls.submits.length === 2, 'task A to start');
  taskB = await scheduler.getTask('task-b');
  assert.equal(taskB.state, 'completed');
  assert.equal(world.calls.submits[1].sessionId, 'task-a');
  assert.equal(world.calls.stages[1].text, '任务 A');
  world.finish(scheduler, world.submissions[1]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task A completion');
  assert.deepEqual(world.calls.events.map(event => [event.sessionId, event.event.type, event.event.payload.state]), [
    ['task-b', 'task.round_ended', 'completed'],
    ['task-a', 'task.round_ended', 'completed'],
  ]);
  assert.equal(scheduler.dispatchReady({ sessionId: 'task-a', clientRequestId: 'none' }), false);
  await scheduler.close();
});

test('deadline closes the original Ask but a fresh instruction can resume work', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  world.finish(scheduler, world.submissions[0], 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await scheduler.getTask('task-a')).pendingRequest, 'ask ready');
  const { requestId } = (await scheduler.getTask('task-a')).pendingRequest;
  world.advance(TASK_LIMITS.askTimeoutMs);
  await assert.rejects(scheduler.answerRequest({requestId,text:'late'}), /bunny_task_request_expired/);
  const task = await scheduler.getTask('task-a');
  assert.equal(task.state, 'stopped');
  assert.ok(!task.pendingRequest);
  assert.equal(world.submissions.length, 1);
  await scheduler.append({sessionId:'task-a',text:'new',requestId:'fresh'});
  await waitFor(() => world.submissions.length === 2, 'new instruction');
  await scheduler.close();
});

test('an ask waits, releases the slot and resumes only after an atomic answer', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '任务 A' });
  world.addTask('task-b', { queuedAt: 200, content: '任务 B' });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const first = world.submissions[0];
  assert.equal(first.sessionId, 'task-a');
  world.finish(scheduler, first, 'completed', { ask: askCard(world.now) });
  await waitFor(async () => world.calls.submits.length === 2, 'task B to start after ask');
  let taskA = await scheduler.getTask('task-a');
  const taskB = await scheduler.getTask('task-b');
  assert.equal(taskA.state, 'waiting_answer');
  assert.equal(taskB.state, 'running');
  assert.equal(taskA.pendingRequest.kind, 'ask');
  assert.equal(taskA.pendingRequest.expiresAtMs, world.now + TASK_LIMITS.askTimeoutMs);
  const requestId = taskA.pendingRequest.requestId;
  assert.match(requestId, /^ask_[a-f0-9]{32}$/);
  assert.equal(taskA.pendingRequest.messageId, 'assistant-' + first.turnId + '-0');

  const answered = await scheduler.answerRequest({ requestId, text: '选甲' });
  assert.equal(answered.status, 'answered');
  taskA = await scheduler.getTask('task-a');
  assert.equal(taskA.state, 'queued');
  assert.equal(world.calls.submits.length, 2, 'answering never interrupts the running task');
  await assert.rejects(() => scheduler.answerRequest({ requestId, text: 'again' }), { message: 'bunny_task_request_closed' });

  world.finish(scheduler, world.submissions[1]);
  await waitFor(async () => world.calls.submits.length === 3, 'answered task A to resume');
  assert.equal(world.calls.submits[2].sessionId, 'task-a');
  assert.equal(world.calls.stages[2].text, '选甲');
  assert.equal((await scheduler.getTask('task-a')).state, 'running');
  world.finish(scheduler, world.submissions[2]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task A completion');

  const all = scheduler.listRequests();
  assert.equal(all.length, 1);
  assert.equal(all[0].requestId, requestId);
  assert.equal(all[0].answer, '选甲');
  assert.equal(scheduler.listRequests('task-a').length, 1);
  assert.deepEqual(scheduler.listRequests('task-b'), []);
  await scheduler.close();
});

test('permission waits, claims once and resumes with the exact approved action', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const first = world.submissions[0];
  const ask = permissionAsk({ createdAt: world.now, sessionId: 'task-a' });
  world.finish(scheduler, first, 'completed', { ask });
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'waiting_approval', 'permission wait');
  const requestId = ask.permission.requestId;
  const waiting = await scheduler.getTask('task-a');
  assert.equal(waiting.pendingRequest.kind, 'permission');
  assert.equal(waiting.pendingRequest.status, 'pending');
  assert.equal(world.calls.permissionCreates.length, 1);
  await assert.rejects(() => scheduler.answerRequest({ requestId, text: '允许' }), { message: 'bunny_task_request_mismatch' });

  // Append while waiting does not run before the decision.
  await scheduler.append({ sessionId: 'task-a', text: '补充要求', requestId: 'append-wait' });
  assert.equal((await scheduler.getTask('task-a')).state, 'waiting_approval');
  assert.equal(world.calls.submits.length, 1);

  for (const stale of [{sessionId:'task-b'}, {version:waiting.pendingRequest.version+1}, {automaticMode:'bypassPermissions'}]) {
    await assert.rejects(scheduler.resolvePermission({requestId,decision:'allow',...stale}),
      {message:'bunny_task_request_mismatch'});
  }
  const resolved = await scheduler.resolvePermission({ requestId, decision: 'allow',
    sessionId:'task-a', version:waiting.pendingRequest.version });
  assert.equal(resolved.decision, 'allow');
  await waitFor(() => world.calls.submits.length === 2, 'approved round to start');
  assert.equal(world.calls.submits[1].content, '允许该操作，请继续。');
  const round = scheduler.roundFor('task-a');
  assert.deepEqual(round.permission, {
    requestId, action: 'deliver_file', params: { name: 'report.md', content: 'x' },
    digest: 'a'.repeat(64), targetVersion: null, allow: true,
  });
  await assert.rejects(() => scheduler.resolvePermission({ requestId, decision: 'allow' }), { message: 'bunny_task_request_closed' });
  assert.equal(world.calls.permissionClaims.length, 1);

  const second = world.submissions[1];
  scheduler.noteRun('task-a', { fileIds: [], permissionOutcome: { requestId, outcome: 'executed', result: '{"ok":true}' } });
  scheduler.noteReply('task-a', second.turnId, ['assistant-' + second.turnId + '-0']);
  world.finish(scheduler, second);
  await waitFor(() => world.calls.submits.length === 3, 'pending append to start after answered round');
  assert.equal(world.calls.submits[2].content, '补充要求');
  const third = world.submissions[2];
  world.finish(scheduler, third);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task completion');

  let requests = scheduler.listRequests('task-a');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].status, 'answered');
  assert.equal(requests[0].decision, 'allow');
  assert.equal(requests[0].outcome, 'executed');
  assert.equal(world.permissionRecords.get(requestId).status, 'claimed');
  assert.equal(world.permissionRecords.get(requestId).decision, 'allow');

  // A denied decision never executes and marks the source request denied.
  world.addTask('task-b', { queuedAt: 300 });
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 4, 'task B start');
  const denyId = 'perm_22222222-2222-3333-4444-555555555555';
  world.finish(scheduler, world.submissions[3], 'completed', {
    ask: permissionAsk({ requestId: denyId, createdAt: world.now, sessionId: 'task-b' }),
  });
  await waitFor(async () => (await scheduler.getTask('task-b')).state === 'waiting_approval', 'deny wait');
  await scheduler.resolvePermission({ requestId: denyId, decision: 'deny' });
  await waitFor(() => world.calls.submits.length === 5, 'denied round to start');
  assert.equal(scheduler.roundFor('task-b').permission.allow, false);
  world.finish(scheduler, world.submissions[4], 'completed');
  await waitFor(async () => (await scheduler.getTask('task-b')).state === 'completed', 'task B completion');
  requests = scheduler.listRequests('task-b');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].decision, 'deny');
  assert.equal(requests[0].outcome, 'denied');
  assert.equal(world.permissionRecords.get(denyId).status, 'completed');

  // A failed allowed action records failed, not the completed-round fallback.
  world.addTask('task-c', { queuedAt: 400 });
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 6, 'task C start');
  const failId = 'perm_33333333-3333-4444-5555-666666666666';
  world.finish(scheduler, world.submissions[5], 'completed', {
    ask: permissionAsk({ requestId: failId, createdAt: world.now, sessionId: 'task-c' }),
  });
  await waitFor(async () => (await scheduler.getTask('task-c')).state === 'waiting_approval', 'failed permission wait');
  await scheduler.resolvePermission({ requestId: failId, decision: 'allow' });
  await waitFor(() => world.calls.submits.length === 7, 'failed permission round to start');
  scheduler.noteRun('task-c', { fileIds: [], permissionOutcome: { result: '{"ok":false}' }, permissionResultOutcome: 'failed' });
  world.finish(scheduler, world.submissions[6], 'completed');
  await waitFor(async () => (await scheduler.getTask('task-c')).state === 'completed', 'task C completion');
  requests = scheduler.listRequests('task-c');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].outcome, 'failed');
  await scheduler.close();
});

test('append is idempotent, queues behind the active round and reopens a completed assignment', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const first = world.submissions[0];
  const sources=[];
  const onUserAppend=input=>sources.push(input);
  const one = await scheduler.append({ sessionId: 'task-a', text: '补充一', requestId: 'req-1',onUserAppend });
  assert.deepEqual(one, { sessionId: 'task-a', requestId: 'req-1', kind: 'append', reused: false });
  assert.equal((await scheduler.getTask('task-a')).state, 'running');
  const again = await scheduler.append({ sessionId: 'task-a', text: '补充一', requestId: 'req-1',onUserAppend });
  assert.equal(sources.length,1);
  assert.equal(sources[0].content,'补充一');
  assert.ok(sources[0].inputId>0);
  assert.equal(again.reused, true);
  await assert.rejects(
    () => scheduler.append({ sessionId: 'task-a', text: '不同的文字', requestId: 'req-1' }),
    { message: 'bunny_task_invalid' },
  );
  await scheduler.append({ sessionId: 'task-a', text: '补充二', requestId: 'req-2' });
  const pending = world.rawDb.prepare("SELECT COUNT(*) AS n FROM bunny_task_inputs WHERE session_id=? AND state='pending'").get('task-a');
  assert.equal(Number(pending.n), 2);
  await assert.rejects(() => scheduler.append({ sessionId: 'missing', text: 'x', requestId: 'req-3' }), { message: 'bunny_task_not_found' });
  await assert.rejects(() => scheduler.append({ sessionId: 'task-a', text: '   ' }), { message: 'bunny_task_invalid' });
  await assert.rejects(() => scheduler.append({ sessionId: 'task-a', text: 'x'.repeat(TASK_LIMITS.text + 1) }), { message: 'bunny_task_invalid' });

  world.finish(scheduler, first);
  await waitFor(() => world.calls.submits.length === 2, 'first append to start');
  assert.equal(world.calls.stages[1].text, '补充一');
  world.finish(scheduler, world.submissions[1]);
  await waitFor(() => world.calls.submits.length === 3, 'second append to start');
  assert.equal(world.calls.stages[2].text, '补充二');
  world.finish(scheduler, world.submissions[2]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task completion');

  world.assignments.get('task-a').completion = {
    state: 'completed', by: 'assigner', at: world.now, reason: 'review_passed',
  };
  await scheduler.append({ sessionId: 'task-a', text: '继续做', requestId: 'req-4' });
  await waitFor(() => world.calls.submits.length === 4, 'reopened round to start');
  assert.ok(world.calls.reopens.some(call => call.sessionId === 'task-a'));
  assert.equal(world.assignments.get('task-a').completion, undefined);
  assert.equal(world.calls.stages[3].text, '继续做');
  world.finish(scheduler, world.submissions[3]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'reopened completion');
  await scheduler.close();
});

test('cancel stops only the chosen task, closes its assignment and starts the next task', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  world.addTask('task-b', { queuedAt: 200 });
  world.addTask('task-c', { queuedAt: 300 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  assert.equal(world.submissions[0].sessionId, 'task-a');

  const cancelled = await scheduler.cancelTask('task-a');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.reused, false);
  assert.equal(cancelled.stop, 'aborted');
  assert.deepEqual(world.calls.aborts.map(call => call.sessionId), ['task-a']);
  assert.equal(world.calls.aborts[0].turnId, world.submissions[0].turnId);
  assert.equal(world.calls.closes[0].sessionId, 'task-a');
  assert.deepEqual(world.calls.closes[0].completion, {
    state: 'cancelled', by: 'user', at: world.now, reason: 'cancelled',
  });
  assert.equal(world.assignments.get('task-a').completion.state, 'cancelled');
  await waitFor(() => world.calls.submits.length === 2, 'task B to start after cancel');
  assert.equal(world.submissions[1].sessionId, 'task-b');
  assert.equal((await scheduler.getTask('task-b')).state, 'running');
  const repeated = await scheduler.cancelTask('task-a');
  assert.equal(repeated.reused, true);
  assert.equal(world.calls.aborts.length, 1);
  assert.equal(world.calls.closes.length, 1);

  // Cancelling a queued task never touches the running task and clears its pendingStart.
  const queuedCancel = await scheduler.cancelTask('task-c');
  assert.equal(queuedCancel.state, 'cancelled');
  assert.equal(world.calls.aborts.length, 1);
  assert.equal(world.assignments.get('task-c').pendingStart, undefined);
  assert.equal(world.assignments.get('task-c').completion.state, 'cancelled');
  world.finish(scheduler, world.submissions[1]);
  await waitFor(async () => (await scheduler.getTask('task-b')).state === 'completed', 'task B completion');
  assert.equal(world.calls.submits.length, 2, 'cancelled task C never starts');

  // A queued claim is removed through cancelQueued when abort reports not-running.
  world.addTask('task-d', { queuedAt: 400 });
  world.addTask('task-e', { queuedAt: 500 });
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 3, 'task D start');
  assert.equal(world.submissions[2].sessionId, 'task-d');
  world.setAbortEnabled(false);
  const queuedClaim = await scheduler.cancelTask('task-d');
  assert.equal(queuedClaim.stop, 'cancelled');
  assert.equal(world.calls.cancelQueued.length, 1);
  assert.equal(world.calls.cancelQueued[0].itemId, world.submissions[2].itemId);
  await waitFor(() => world.calls.submits.length === 4, 'task E to start after queued cancel');
  assert.equal(world.submissions[3].sessionId, 'task-e');
  world.finish(scheduler, world.submissions[3]);
  await waitFor(async () => (await scheduler.getTask('task-e')).state === 'completed', 'task E completion');
  await scheduler.close();
});

test('an unavailable task model fails truthfully without falling back or submitting', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  world.addTask('task-b', { queuedAt: 200 });
  world.modelUnavailable.add('task-a');
  const scheduler = world.scheduler();
  await scheduler.kick();
  let taskA = await scheduler.getTask('task-a');
  assert.equal(taskA.state, 'failed');
  assert.equal(taskA.error, 'bunny_model_unavailable');
  assert.equal(world.assignments.get('task-a').pendingStart, undefined);
  assert.deepEqual(world.calls.clearPendingStart[0], {
    sessionId: 'task-a', note: { startFailed: true, spaceId: 'space-1' },
  });
  assert.equal(world.calls.stages.length, 1);
  assert.equal(world.calls.stages[0].sessionId, 'task-b');
  assert.equal(world.calls.submits.length, 1);
  assert.equal(world.calls.submits[0].sessionId, 'task-b');
  await scheduler.kick();
  assert.equal(world.calls.submits.length, 1);
  world.finish(scheduler, world.submissions[0]);
  await waitFor(async () => (await scheduler.getTask('task-b')).state === 'completed', 'task B completion');
  assert.equal(world.calls.submits.filter(call => call.sessionId === 'task-a').length, 0);
  await scheduler.close();
});

test('recovery never replays an interrupted round and still starts unattempted tasks', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '不能重放' });
  world.addTask('task-b', { queuedAt: 200, content: '可以启动' });
  const first = world.scheduler();
  await first.kick();
  assert.equal(world.submissions.length, 1);
  assert.equal(world.submissions[0].sessionId, 'task-a');
  const oldTurnId = world.submissions[0].turnId;

  const recoverDispatchCalls = [];
  const second = world.scheduler({
    recoverDispatch: async () => { recoverDispatchCalls.push('run'); },
    turnStatus: async (sessionId, turnId) => {
      assert.equal(sessionId, 'task-a');
      assert.equal(turnId, oldTurnId);
      return 'failed';
    },
  });
  const summary = await second.recover();
  assert.deepEqual(recoverDispatchCalls, ['run']);
  assert.equal(summary.failed, 1);
  let taskA = await second.getTask('task-a');
  assert.equal(taskA.state, 'failed');
  assert.equal(taskA.error, 'bunny_task_interrupted');
  assert.equal(world.calls.stages.length, 2, 'the interrupted round is never staged again');
  assert.equal(world.calls.stages[1].sessionId, 'task-b');
  assert.equal(world.calls.submits.length, 2, 'only the unattempted task starts after recovery');
  assert.equal(world.calls.submits[1].sessionId, 'task-b');
  assert.equal(world.submissions[1].content, '可以启动');
  world.finish(second, world.submissions[1]);
  await waitFor(async () => (await second.getTask('task-b')).state === 'completed', 'recovered task B completion');
  await second.close();
});

test('waiting requests survive restart and expired permissions fail closed', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const first = world.scheduler();
  await first.kick();
  const ask = askCard(world.now);
  world.finish(first, world.submissions[0], 'completed', { ask });
  await waitFor(async () => (await first.getTask('task-a')).state === 'waiting_answer', 'ask waiting');
  const requestId = (await first.getTask('task-a')).requestId;

  const second = world.scheduler();
  const summary = await second.recover();
  assert.equal(summary.waiting, 1);
  const restored = await second.getTask('task-a');
  assert.equal(restored.state, 'waiting_answer');
  assert.equal(restored.requestId, requestId);
  assert.deepEqual(second.listWaitingTasks(), [{ sessionId: 'task-a', state: 'waiting_answer' }]);
  assert.equal(second.hasActiveTasks(), true);
  assert.equal(schedulerStatus(second, requestId), 'pending');
  await second.answerRequest({ requestId, text: '重启后回答' });
  await waitFor(() => world.calls.submits.length === 2, 'answered round after restart');
  assert.equal(world.calls.submits[1].content, '重启后回答');
  world.finish(second, world.submissions[1]);
  await waitFor(async () => (await second.getTask('task-a')).state === 'completed', 'completion after restart');
  assert.deepEqual(second.listWaitingTasks(), []);
  assert.equal(second.hasActiveTasks(), false);
  await second.close();

  function schedulerStatus(sch, id) {
    return sch.listRequests('task-a').find(item => item.requestId === id)?.status;
  }

  // A permission that expires before the next process starts becomes failed, never auto-approved.
  world.addTask('task-p', { queuedAt: 400 });
  const continuation = world.scheduler();
  await continuation.kick();
  await waitFor(() => world.calls.submits.length === 3, 'permission task start');
  const permission = permissionAsk({ requestId: 'perm_33333333-2222-3333-4444-555555555555', createdAt: world.now, sessionId: 'task-p' });
  world.finish(continuation, world.submissions[2], 'completed', { ask: permission });
  await waitFor(async () => (await continuation.getTask('task-p')).state === 'waiting_approval', 'permission wait');
  world.advance(TASK_LIMITS.askTimeoutMs + 1);
  const third = world.scheduler();
  await third.recover();
  const failed = await third.getTask('task-p');
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'permission_expired');
  const request = third.listRequests('task-p')[0];
  assert.equal(request.status, 'expired');
  assert.equal(world.calls.submits.length, 3);
  await assert.rejects(
    () => third.resolvePermission({ requestId: permission.permission.requestId, decision: 'allow' }),
    { message: 'bunny_task_request_expired' },
  );
  await third.close();
});

test('listRequests rejects an invalid filter and close stops an active round without switching to failed', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  assert.throws(() => scheduler.listRequests('../bad'), { message: 'bunny_task_invalid' });
  await scheduler.kick();
  const first = world.submissions[0];
  const closed = scheduler.close();
  await closed;
  assert.equal(world.calls.aborts.length, 1);
  assert.equal(world.calls.aborts[0].sessionId, 'task-a');
  const task = await scheduler.getTask('task-a');
  assert.equal(task.state, 'stopped');
  await scheduler.kick();
  assert.equal(world.calls.submits.length, 1);
  await assert.rejects(() => scheduler.append({ sessionId: 'task-a', text: '关闭后' }), { message: 'bunny_task_closed' });
});

test('a late cancel keeps terminal states and never rewrites the official completion', async () => {
  const world = createWorld();
  const official = { state: 'completed', by: 'assigner', at: 1200, reason: 'review_passed' };
  world.addTask('task-official', { completion: clone(official) });
  world.addTask('task-failed', { queuedAt: 900 });
  world.addTask('task-local', { queuedAt: 1100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 1, 'task-failed start');
  world.finish(scheduler, world.submissions[0], 'failed');
  await waitFor(async () => (await scheduler.getTask('task-failed')).state === 'failed', 'failed state');
  await waitFor(() => world.calls.submits.length === 2, 'task-local start');
  world.finish(scheduler, world.submissions[1], 'completed');
  await waitFor(async () => (await scheduler.getTask('task-local')).state === 'completed', 'local completed state');
  const closesBefore = world.calls.closes.length;
  const officialResult = await scheduler.cancelTask('task-official');
  assert.deepEqual(officialResult, { sessionId: 'task-official', state: 'completed', reused: true, stop: 'none' });
  const failedResult = await scheduler.cancelTask('task-failed');
  assert.deepEqual(failedResult, { sessionId: 'task-failed', state: 'failed', reused: true, stop: 'none' });
  const localResult = await scheduler.cancelTask('task-local');
  assert.deepEqual(localResult, { sessionId: 'task-local', state: 'completed', reused: true, stop: 'none' });
  assert.equal(world.calls.closes.length, closesBefore);
  assert.deepEqual(world.assignments.get('task-official').completion, official);
  assert.equal((await scheduler.getTask('task-official')).state, 'completed');
  assert.equal((await scheduler.getTask('task-failed')).state, 'failed');
  assert.equal((await scheduler.getTask('task-local')).state, 'completed');
  await scheduler.close();
});

test('scheduler records round, request, answer and result events through the projection store', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '任务 A' });
  const events = createBunnyTaskEventStore({ rawDb: world.rawDb, now: () => world.now });
  const scheduler = world.scheduler({ events });
  await scheduler.kick();
  const first = world.submissions[0];
  assert.equal(first.sessionId, 'task-a');
  const started = events.list('task-a').events;
  assert.equal(started.length, 1);
  assert.equal(started[0].type, 'round.started');
  assert.equal(started[0].seq, 1);
  assert.equal(started[0].eventId, 'task-a:1');
  assert.equal(started[0].roundId.length > 0, true);
  assert.deepEqual(started[0].payload, { kind: 'start', inputId: null, dispatch: true });
  const firstRoundId = started[0].roundId;

  world.finish(scheduler, first, 'completed', { ask: askCard(1000), replyIds: ['assistant-turn-1-0'] });
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'waiting_answer', 'ask waiting');
  const waiting = await scheduler.getTask('task-a');
  const requestId = waiting.pendingRequest.requestId;
  const afterAsk = events.list('task-a').events;
  assert.deepEqual(afterAsk.map(event => event.type), ['round.started', 'round.ended', 'request.created']);
  assert.equal(afterAsk[1].roundId, firstRoundId);
  assert.equal(afterAsk[1].payload.turnId, first.turnId);
  assert.equal(afterAsk[1].payload.status, 'completed');
  assert.equal(afterAsk[1].payload.state, 'waiting_answer');
  assert.equal(afterAsk[1].payload.requestId, requestId);
  assert.equal(afterAsk[2].payload.requestId, requestId);
  assert.equal(afterAsk[2].payload.kind, 'ask');
  assert.equal(afterAsk[2].payload.status, 'pending');
  assert.equal(afterAsk[2].payload.turnId, first.turnId);
  assert.equal(afterAsk[2].payload.messageId, 'assistant-turn-1-0');
  assert.equal(afterAsk[2].payload.expiresAtMs, 61000);
  assert.equal(afterAsk[2].payload.steps[0].question, '选哪个？');
  assert.equal(afterAsk[2].payload.permission, undefined);

  const answered = await scheduler.answerRequest({ requestId, text: '选甲' });
  assert.equal(answered.status, 'answered');
  await waitFor(() => world.calls.submits.length === 2, 'answered round');
  const second = world.submissions[1];
  const afterAnswer = events.list('task-a', { afterSeq: 3 }).events;
  assert.deepEqual(afterAnswer.map(event => event.type), ['request.resolved', 'round.started']);
  assert.deepEqual(afterAnswer[0].payload, {
    requestId, kind: 'ask', status: 'answered', answer: '选甲',
  });
  assert.equal(afterAnswer[1].payload.kind, 'answer');
  assert.equal(afterAnswer[1].payload.dispatch, false);
  assert.notEqual(afterAnswer[1].roundId, firstRoundId);

  world.finish(scheduler, second, 'completed');
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'completion');
  const tail = events.list('task-a', { afterSeq: 5 }).events;
  assert.deepEqual(tail.map(event => event.type), ['round.ended', 'task.ended']);
  assert.equal(tail[0].payload.status, 'completed');
  assert.equal(tail[0].payload.state, 'completed');
  assert.equal(tail[0].payload.turnId, second.turnId);
  assert.deepEqual(tail[1].payload, { state: 'completed' });

  const query = createBunnyTaskQuery({ tasks: scheduler, events, mainSessionId: 'root' });
  const page = await query.getTask({ sessionId: 'task-a', afterSeq: 2, limit: 2 });
  assert.equal(page.mainSessionId, 'root');
  assert.equal(page.task.sessionId, 'task-a');
  assert.equal(page.task.latestSeq, 7);
  assert.deepEqual(page.events.map(event => event.seq), [3, 4]);
  assert.equal(page.nextCursor, 4);
  assert.equal(page.hasMore, true);
  const next = await query.getTask({ sessionId: 'task-a', afterSeq: page.nextCursor, limit: 10 });
  assert.deepEqual(next.events.map(event => event.seq), [5, 6, 7]);
  assert.equal(next.nextCursor, 7);
  assert.equal(next.hasMore, false);
  await scheduler.close();
});

test('permission projections, denial and cancelled waiting requests are recorded without secrets', async () => {
  const world = createWorld();
  world.addTask('task-p', { queuedAt: 100 });
  const events = createBunnyTaskEventStore({ rawDb: world.rawDb, now: () => world.now });
  const scheduler = world.scheduler({ events });
  await scheduler.kick();
  const permission = permissionAsk({
    requestId: 'perm_aaaaaaaa-2222-3333-4444-555555555555', createdAt: world.now, sessionId: 'task-p',
    params: { name: 'report.md', content: 'TOP_SECRET_CONTENT' },
  });
  world.finish(scheduler, world.submissions[0], 'completed', { ask: permission });
  await waitFor(async () => (await scheduler.getTask('task-p')).state === 'waiting_approval', 'permission waiting');
  const created = events.list('task-p').events.find(event => event.type === 'request.created');
  assert.ok(created);
  assert.equal(created.payload.kind, 'permission');
  assert.equal(created.payload.permission.requestId, permission.permission.requestId);
  assert.equal(created.payload.permission.action, 'deliver_file');
  assert.equal(created.payload.permission.risk, 'normal');
  assert.equal(created.payload.permission.expiresAt, permission.permission.expiresAt);
  assert.equal(created.payload.permission.params, undefined);
  assert.equal(created.payload.permission.digest, undefined);
  assert.equal(created.payload.permission.source, undefined);
  assert.equal(JSON.stringify(created.payload).includes('TOP_SECRET_CONTENT'), false);

  const resolved = await scheduler.resolvePermission({ requestId: permission.permission.requestId, decision: 'deny' });
  assert.equal(resolved.decision, 'deny');
  await waitFor(() => world.calls.submits.length === 2, 'permission follow-up');
  const afterDecision = events.list('task-p').events;
  const decisionEvent = afterDecision.find(event => event.type === 'request.resolved');
  assert.deepEqual(decisionEvent.payload, {
    requestId: permission.permission.requestId, kind: 'permission', status: 'answered',
    decision: 'deny', outcome: 'denied',
  });
  const followUp = afterDecision.filter(event => event.type === 'round.started').at(-1);
  assert.equal(followUp.payload.kind, 'permission');
  assert.equal(followUp.payload.permissionRequestId, permission.permission.requestId);
  assert.equal(world.calls.submits[1].content, '拒绝该操作，请不要再执行它。');
  world.finish(scheduler, world.submissions[1], 'completed');
  await waitFor(async () => (await scheduler.getTask('task-p')).state === 'completed', 'permission task completion');
  const endedRound = events.list('task-p').events.filter(event => event.type === 'round.ended').at(-1);
  assert.equal(endedRound.payload.outcome, 'denied');
  await scheduler.close();

  const cancelWorld = createWorld();
  cancelWorld.addTask('task-w', { queuedAt: 100 });
  const cancelEvents = createBunnyTaskEventStore({ rawDb: cancelWorld.rawDb, now: () => cancelWorld.now });
  const cancelScheduler = cancelWorld.scheduler({ events: cancelEvents });
  await cancelScheduler.kick();
  cancelWorld.finish(cancelScheduler, cancelWorld.submissions[0], 'completed', { ask: askCard(1000) });
  await waitFor(async () => (await cancelScheduler.getTask('task-w')).state === 'waiting_answer', 'cancel waiting ask');
  const waitingRequest = (await cancelScheduler.getTask('task-w')).pendingRequest.requestId;
  await cancelScheduler.cancelTask('task-w');
  const cancelled = cancelEvents.list('task-w').events;
  const terminal = cancelled.find(event => event.type === 'task.ended');
  const resolvedRequest = cancelled.find(event => event.type === 'request.resolved');
  assert.deepEqual(terminal.payload, { state: 'cancelled', reason: 'user' });
  assert.deepEqual(resolvedRequest.payload, { requestId: waitingRequest, kind: 'ask', status: 'cancelled' });
  await cancelScheduler.close();

  const expireWorld = createWorld();
  expireWorld.addTask('task-e', { queuedAt: 100 });
  const expireEvents = createBunnyTaskEventStore({ rawDb: expireWorld.rawDb, now: () => expireWorld.now });
  const expireScheduler = expireWorld.scheduler({ events: expireEvents });
  await expireScheduler.kick();
  const expiring = permissionAsk({ requestId: 'perm_bbbbbbbb-2222-3333-4444-555555555555', createdAt: expireWorld.now, sessionId: 'task-e' });
  expireWorld.finish(expireScheduler, expireWorld.submissions[0], 'completed', { ask: expiring });
  await waitFor(async () => (await expireScheduler.getTask('task-e')).state === 'waiting_approval', 'expiring permission');
  expireWorld.advance(TASK_LIMITS.askTimeoutMs + 1);
  const expiredTask = await expireScheduler.getTask('task-e');
  assert.equal(expiredTask.state, 'failed');
  assert.equal(expiredTask.error, 'permission_expired');
  const expiryEvents = expireEvents.list('task-e').events;
  const expiryResolved = expiryEvents.find(event => event.type === 'request.resolved');
  const expiryEnded = expiryEvents.filter(event => event.type === 'task.ended').at(-1);
  assert.equal(expiryResolved.payload.status, 'expired');
  assert.equal(expiryResolved.payload.kind, 'permission');
  assert.deepEqual(expiryEnded.payload, { state: 'failed', error: 'permission_expired' });
  await expireScheduler.close();
});

test('terminal transitions notify onTaskEnded and isolate a failing callback', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  world.addTask('task-b', { queuedAt: 200 });
  const seen = [];
  const scheduler = world.scheduler({
    onTaskEnded: payload => {
      seen.push(payload);
      throw Error('report sink down');
    },
  });
  await scheduler.kick();
  world.finish(scheduler, world.submissions[0], 'completed');
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task a completed');
  await waitFor(() => seen.some(item => item.sessionId === 'task-a'), 'task a callback');
  const completed = seen.find(item => item.sessionId === 'task-a');
  assert.equal(completed.state, 'completed');
  assert.equal(typeof completed.roundId, 'string');
  assert.match(completed.dedupeKey, /^task:ended:round:/);
  assert.equal(completed.error, undefined);

  await waitFor(() => world.calls.submits.length === 2, 'task b start');
  const cancelled = await scheduler.cancelTask('task-b');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal((await scheduler.getTask('task-b')).state, 'cancelled');
  await waitFor(() => seen.some(item => item.sessionId === 'task-b'), 'task b callback');
  const cancelledCallbacks = seen.filter(item => item.sessionId === 'task-b');
  assert.ok(cancelledCallbacks.length >= 1 && cancelledCallbacks.length <= 2);
  for (const entry of cancelledCallbacks) {
    assert.equal(entry.state, 'cancelled');
    assert.equal(entry.dedupeKey, 'task:ended:cancelled');
    assert.ok(entry.reason === 'user' || entry.reason === 'cancelled');
  }
  const before = seen.length;
  const late = await scheduler.cancelTask('task-b');
  assert.equal(late.reused, true);
  await flush();
  assert.equal(seen.length, before, 'late stop on an already cancelled task emits no terminal callback');
  await scheduler.close();
});

test('task follow-up keeps its own quote and attachment through the queue and retry', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '任务 A' });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const extras = { quote: { role: 'assistant', text: 'select one' }, attachmentId: 'asset-1' };
  const request = { sessionId: 'task-a', text: 'read this', requestId: 'attach-1', extras };
  await scheduler.append(request);
  assert.equal((await scheduler.append(request)).reused, true);
  await assert.rejects(scheduler.append({ ...request, extras: { attachmentId: 'asset-2' } }), /bunny_task_invalid/);
  assert.equal(scheduler.roundFor('task-a').extras, undefined);
  world.finish(scheduler, world.submissions[0]);
  await waitFor(() => world.calls.submits.length === 2, 'follow-up');
  assert.deepEqual(scheduler.roundFor('task-a').extras, extras);
  world.finish(scheduler, world.submissions[1]);
});

test('task file grants survive the queue and retire once after execution or cancellation', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const released = [];
  const scheduler = world.scheduler({ releaseInput: async extras => released.push(extras.scope) });
  await scheduler.kick();
  for (const id of ['first', 'second']) {
    await scheduler.append({ sessionId: 'task-a', requestId: id, text: id, extras: { scope: 'task-a:' + id } });
  }
  assert.deepEqual(released, []);
  world.finish(scheduler, world.submissions[0]);
  await waitFor(() => world.calls.submits.length === 2, 'first');
  assert.deepEqual(released, []);
  world.finish(scheduler, world.submissions[1]);
  await waitFor(() => released.length === 1, 'release first');
  assert.deepEqual(released, ['task-a:first']);
  await scheduler.append({ sessionId: 'task-a', requestId: 'third', text: 'third', extras: { scope: 'task-a:third' } });
  await scheduler.cancelTask('task-a');
  await scheduler.close();
  assert.deepEqual(released.sort(), ['task-a:first', 'task-a:second', 'task-a:third']);
});

test('interrupt advances queued messages in order without closing the conversation or reporting early', async () => {
  const world = createWorld();
  const sessionId = 'task-a';
  world.addTask(sessionId, { queuedAt: 100 });
  const reports = [];
  const events = createBunnyTaskEventStore({ rawDb: world.rawDb, now: () => world.now });
  const scheduler = world.scheduler({ events, onTaskEnded: row => reports.push(row.state) });
  const query = createBunnyTaskQuery({ tasks: scheduler, events, mainSessionId: 'root' });
  const read = async () => (await query.getTask({sessionId})).task;
  await scheduler.kick();
  const old = await read();
  await scheduler.append({sessionId, text:'换个方向', requestId:'a1'});
  await scheduler.append({sessionId, text:'继续', requestId:'a2'});
  const { interruptVersion: version, queuedMessages } = await read();
  assert.deepEqual(queuedMessages, ['换个方向', '继续']);
  await assert.rejects(scheduler.interrupt({sessionId, version:old.interruptVersion}), /version_conflict/);
  assert.equal(world.calls.aborts.length, 0);
  await scheduler.interrupt({sessionId, version, advance:true});
  assert.equal(world.calls.stages[1].text, '换个方向');
  assert.deepEqual((await read()).queuedMessages, ['继续']);
  await assert.rejects(scheduler.interrupt({sessionId, version, advance:true}), /version_conflict/);
  assert.equal(world.calls.aborts.length, 1);
  world.finish(scheduler, world.submissions[1]);
  await waitFor(() => world.submissions.length === 3, 'next follow-up');
  assert.equal(world.calls.stages[2].text, '继续');
  assert.deepEqual(reports, []);
  world.finish(scheduler, world.submissions[2]);
  await waitFor(() => reports.length === 1, 'final report');
  assert.deepEqual(reports, ['completed']);
  assert.deepEqual(world.calls.closes, []);
  await scheduler.close();
});

test('stop preserves the task, drops only its pending inputs and allows a fresh turn', async () => {
  const world = createWorld();
  const sessionId = 'task-a';
  world.addTask(sessionId, { queuedAt: 100 });
  world.addTask('task-b', { queuedAt: 200 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const stop = async id => scheduler.interrupt({sessionId:id, version:(await scheduler.getTask(id)).interruptVersion});
  await stop('task-b');
  assert.equal((await scheduler.getTask('task-b')).state, 'stopped');
  assert.equal(world.calls.aborts.length, 0);
  await scheduler.append({sessionId, text:'不要执行', requestId:'a1'});
  await stop(sessionId);
  assert.equal((await scheduler.getTask(sessionId)).state, 'stopped');
  assert.equal(world.submissions.length, 1);
  await scheduler.append({sessionId, text:'重试', requestId:'a2'});
  assert.equal(world.calls.stages[1].text, '重试');
  world.finish(scheduler, world.submissions[1], 'completed', {ask:askCard(world.now)});
  await waitFor(async () => (await scheduler.getTask(sessionId)).state === 'waiting_answer', 'question');
  const requestId = (await scheduler.getTask(sessionId)).pendingRequest.requestId;
  await stop(sessionId);
  await assert.rejects(scheduler.answerRequest({requestId,text:'迟到'}), /bunny_task_request_closed/);
  await scheduler.append({sessionId,text:'继续',requestId:'a3'});
  assert.equal(world.calls.stages[2].text, '继续');
  assert.deepEqual(world.calls.closes, []);
  world.finish(scheduler, world.submissions[2]);
  await scheduler.close();
});

test('queue edits use exact versions, full text and durable order, immediate append takes priority', async () => {
  const world = createWorld();
  const sessionId = 'task-a';
  world.addTask(sessionId, {queuedAt:100});
  const scheduler = world.scheduler();
  const read = () => scheduler.getTask(sessionId);
  const change = async (op,index,to) => scheduler.changeQueue({sessionId, version:(await read()).interruptVersion,op,index,to});
  await scheduler.kick();
  const long = 'abc'.repeat(110);
  for (const text of ['A','B',long,'C']) await scheduler.append({sessionId,text});
  const initial = await read();
  await change('move',3,0);
  assert.deepEqual((await read()).queuedMessages,['C','A','B',long.slice(0,240)]);
  await assert.rejects(scheduler.changeQueue({sessionId, op:'cancel',index:0,version:initial.interruptVersion}),/version_conflict/);
  await change('cancel',1);
  assert.equal((await change('edit',2)).text,long);
  assert.deepEqual((await read()).queuedMessages,['C','B']);
  await scheduler.interrupt({sessionId,advance:true,index:1,version:(await read()).interruptVersion});
  assert.equal(world.calls.stages[1].text,'B');
  const result=await scheduler.append({sessionId,text:'now',interruptVersion:(await read()).interruptVersion});
  assert.equal(result.advanced,true);
  assert.equal(world.calls.stages[2].text,'now');
  assert.deepEqual((await read()).queuedMessages,['C']);
  await scheduler.close();
});

test('drag applies to normal dispatch and editing or cancelling releases only the selected grant', async () => {
  const world = createWorld();
  const sessionId = 'task-a';
  world.addTask(sessionId, { queuedAt: 100 });
  const released = [];
  const scheduler = world.scheduler({ releaseInput: async extras => released.push(extras.scope) });
  const read = () => scheduler.getTask(sessionId);
  const change = async (op, index, to) => scheduler.changeQueue({
    sessionId, version: (await read()).interruptVersion, op, index, to,
  });
  await scheduler.kick();
  for (const text of ['first', 'second', 'third', 'fourth']) {
    await scheduler.append({
      sessionId, text, requestId: text,
      extras: { name: text + '.txt', scope: sessionId + ':' + text },
    });
  }
  await change('move', 3, 0);
  await change('move', 1, 2);
  assert.deepEqual((await read()).queuedFiles, ['fourth.txt', 'second.txt', 'first.txt', 'third.txt']);
  assert.deepEqual(released, []);
  assert.equal((await change('edit', 1)).file, 'second.txt');
  await change('cancel', 2);
  assert.deepEqual(released, ['task-a:second', 'task-a:third']);
  await scheduler.append({sessionId, text: 'new'});
  for (const [i, text] of ['fourth', 'first', 'new'].entries()) {
    world.finish(scheduler, world.submissions[i]);
    await waitFor(() => world.submissions.length === i + 2, text);
    assert.equal(world.calls.stages[i + 1].text, text);
  }
  assert.deepEqual(world.calls.aborts, []);
  await scheduler.close();
  assert.deepEqual(released, ['task-a:second', 'task-a:third', 'task-a:fourth', 'task-a:first']);
});

test('bounded parallelism fills independent slots, preserves waits and drains on shrink', async () => {
  const w=createWorld();
  for(const name of ['a','b','c','d']) w.addTask(name);
  let slots=2;
  const s=w.scheduler({concurrency:()=>slots});
  await Promise.all([s.kick(),s.kick()]);
  assert.deepEqual(w.submissions.map(t=>t.sessionId),['a','b']);
  const [a,b]=w.submissions;
  assert.equal(s.dispatchReady({sessionId:'a',clientRequestId:b.clientRequestId}),false);
  w.finish(s,b,'completed',{ask:askCard()});
  await waitFor(()=>w.submissions.length===3);
  assert.equal((await s.getTask('b')).state,'waiting_answer');
  assert.equal((await s.getTask('a')).state,'running');
  slots=1;
  w.finish(s,a);
  await waitFor(async()=>(await s.getTask('a')).state==='completed');
  await s.kick();
  assert.equal(w.submissions.length,3);
  slots=2;
  await s.kick();
  assert.equal(w.submissions[3].sessionId,'d');
  await s.close();
  assert.deepEqual(w.calls.aborts.map(a=>a.sessionId).sort(),['c','d']);
});

test('a queued follow-up never overlaps its own turn and cancellation stays local', async () => {
  const w=createWorld();
  w.addTask('a');w.addTask('b');
  const s=w.scheduler({concurrency:()=>3});
  await s.kick();
  await s.append({sessionId:'a',text:'next',requestId:'follow'});
  await s.kick();
  assert.equal(w.submissions.length,2);
  await s.cancelTask('b');
  assert.equal((await s.getTask('a')).state,'running');
  assert.equal(w.submissions[0].done,false);
  w.finish(s,w.submissions[0]);
  await waitFor(()=>w.submissions.length===3);
  assert.equal(w.submissions[2].content,'next');
  await s.close();
});

test('unlimited admits six independent sessions without parallel turns on one session', async () => {
  const w=createWorld();
  for (const id of ['a','b','c','d','e','f']) w.addTask(id);
  const s=w.scheduler({concurrency:()=>0});
  await s.kick();
  assert.equal(w.submissions.length,6);
  await s.append({sessionId:'a',text:'later',requestId:'again'});
  await s.kick();
  assert.equal(w.submissions.length,6);
  await s.close();
});

test('Chief mutation versions protect new queue entries and acceptance closes only the completed turn',async t=>{
  const w=createWorld();
  w.addTask('job',{queuedAt:100,content:'Research'});
  const s=w.scheduler();
  t.after(()=>s.close());
  await s.kick();
  const active=await s.getTask('job');
  await assert.rejects(s.cancelTask('job','stale'),/version_conflict/);
  await assert.rejects(s.append({sessionId:'job',text:'stale',expectedVersion:'old'}),/version_conflict/);
  await assert.rejects(s.accept('job',active.interruptVersion),/version_conflict/);
  w.finish(s,w.submissions[0]);
  await waitFor(async ()=>(await s.getTask('job')).state==='completed');
  const done=await s.getTask('job');
  await assert.rejects(s.accept('job',active.interruptVersion),/version_conflict/);
  const version=[done.state,done.turnId,done.updatedAtMs].join(':');
  await assert.rejects(s.accept('job',version,'outdated',()=>false),/version_conflict/);
  await s.accept('job',version,'Verified A against the accepted evidence');
  assert.equal(w.assignments.get('job').completion.summary,'Verified A against the accepted evidence');
  assert.equal(w.assignments.get('job').completion.reason,'user_marked');
  await assert.rejects(s.accept('job',version),/version_conflict/);
});

test('automatic revision counts each completed turn once and permits further rounds',async t=>{
  const w=createWorld();
  w.addTask('job',{queuedAt:100,content:'Produce a report'});
  const s=w.scheduler();
  t.after(()=>s.close());
  await s.kick();
  w.finish(s,w.submissions[0]);
  await waitFor(async ()=>(await s.getTask('job')).state==='completed');
  const turnId=(await s.getTask('job')).turnId;
  const append=reserve=>s.append({sessionId:'job',text:'add sources',rework:{turnId,valid:()=>true,reserve}});
  await assert.rejects(append(()=>{throw Error('chief_automation_disabled');}),/chief_automation_disabled/);
  assert.equal((await s.getTask('job')).state,'completed');
  assert.equal(w.submissions.length,1);
  let charges=0;
  await append(()=>charges++);
  assert.equal(w.submissions.length,2);
  await assert.rejects(append(()=>charges++),/version_conflict/);
  assert.equal(charges,1);
  for (let round=1;round<=5;round++) {
    w.finish(s,w.submissions[round]);
    await waitFor(async ()=>(await s.getTask('job')).state==='completed');
    await assert.rejects(append(()=>charges++),/version_conflict/);
    if (round===5) break;
    const next=(await s.getTask('job')).turnId;
    await s.append({sessionId:'job',text:'add sources',rework:{turnId:next,valid:()=>true,reserve:()=>charges++}});
    assert.equal(w.submissions.length,round+2);
  }
  assert.equal(charges,5);
});

test('orphaned model read continues once without replay or approval',async()=>{
  const world=createWorld();
  world.addTask('task-a',{queuedAt:100,content:'original user input'});
  const first=world.scheduler();
  await first.kick();
  const original=world.submissions[0];
  const second=world.scheduler({turnStatus:async()=>'failed',
    resumeReadOnly:(id,turn)=>id==='task-a'&&turn===original.turnId});
  assert.equal((await second.recover()).resumed,1);
  assert.equal(world.submissions.length,2);
  assert.equal(second.roundFor('task-a').recovery,original.turnId);
  assert.equal(second.roundFor('task-a').permission,undefined);
  assert.doesNotMatch(world.submissions[1].content,/original user input/);
  await second.recover();
  assert.equal(world.submissions.length,2);
  world.finish(second,world.submissions[1]);
  await waitFor(async()=>(await second.getTask('task-a')).state==='completed');
  await second.close();
});

test('resume admission rechecks the current model and respects settled or aborted turns',async()=>{
  for(const actual of ['failed','aborted','completed']){
    const world=createWorld();
    world.addTask('task-a',{queuedAt:100,content:'source'});
    await world.scheduler().kick();
    const next=world.scheduler({turnStatus:async()=>actual,resumeReadOnly:(_s,_t,current)=>!current});
    await next.recover();
    assert.equal(world.submissions.length,1);
    assert.equal((await next.getTask('task-a')).state,actual==='aborted'?'stopped':actual);
    await next.close();
  }
});
test('Chief V2 successor CAS rejects live, stale, revoked and already closed turns',async t=>{
  const w=createWorld();
  w.addTask('job',{queuedAt:100,content:'Research'});
  const s=w.scheduler();
  t.after(()=>s.close());
  await s.kick();
  const active=await s.getTask('job');
  await assert.rejects(s.closeForSuccessor('job',active.interruptVersion,'new',()=>true),/version_conflict/);
  w.finish(s,w.submissions[0],'failed');
  await waitFor(async ()=>(await s.getTask('job')).state==='failed');
  const failed=await s.getTask('job');
  const version=[failed.state,failed.turnId,failed.updatedAtMs].join(':');
  await assert.rejects(s.closeForSuccessor('job','stale','new',()=>true),/version_conflict/);
  await assert.rejects(s.closeForSuccessor('job',version,'new',()=>false),/version_conflict/);
  await s.closeForSuccessor('job',version,'new',()=>true);
  assert.equal(w.assignments.get('job').completion.successorSessionId,'new');
  assert.equal((await s.getTask('job')).state,'cancelled');
  await assert.rejects(s.closeForSuccessor('job',version,'other',()=>true),/version_conflict/);
  await assert.rejects(s.append({sessionId:'job',text:'old'}),/cancelled/);
});

test('peer wake has a private queue identity, rechecks eligibility and never enters memory capture',async t=>{
  for(const revoke of [false,true]) {
    const w=createWorld();
    w.addTask('job',{queuedAt:100,content:'Produce a report'});
    let checks=0;
    const s=w.scheduler({validPeerWake:(id,ref)=>id==='job' && ref==='peer1' && (++checks===1 || !revoke)});
    t.after(()=>s.close());
    await s.kick();
    w.finish(s,w.submissions[0]);
    await waitFor(async ()=>(await s.getTask('job')).state==='completed');
    const task=await s.getTask('job');
    const args={sessionId:'job',text:'核对',requestId:'peer1',peerWake:true,
      expectedVersion:['completed',task.turnId,task.updatedAtMs].join(':'),
      onUserAppend:()=>assert.fail('not user input')};
    await assert.rejects(s.append({...args,expectedVersion:'stale'}),/version_conflict/);
    await s.append(args);
    assert.equal(checks,2);
    assert.equal(w.submissions.length,revoke?1:2);
    if(revoke) assert.equal((await s.getTask('job')).state,'completed');
    else {
      assert.equal(s.roundFor('job').peerWake,'peer1');
      assert.equal(s.roundFor('job').permission,undefined);
    }
  }
});

test('live steering consumes only immediate plain text in the same round, restores history and honors queue edits',async t=>{
  const w=createWorld(),sessionId='active';
  w.addTask(sessionId,{queuedAt:100,content:'initial'});
  const events=createBunnyTaskEventStore({rawDb:w.rawDb});
  const s=w.scheduler({events,liveSteering:true});
  t.after(()=>s.close());
  await s.kick();
  const task=()=>s.getTask(sessionId);
  const original=await task(),run=s.roundFor(sessionId).runId;
  const insert=async text=>s.append({sessionId,text,requestId:text,interruptVersion:(await task()).interruptVersion});
  assert.equal((await insert('first')).steering,'pending');
  await insert('cancelled');
  await s.changeQueue({sessionId,version:(await task()).interruptVersion,op:'cancel',index:1});
  assert.deepEqual(await s.takeSteering(sessionId,'wrong'),[]);
  assert.deepEqual(await s.takeSteering(sessionId,run),['first']);
  assert.equal((await insert('first')).reused,true);
  assert.deepEqual(await s.takeSteering(sessionId,run),[]);
  assert.equal((await task()).turnId,original.turnId);
  assert.equal(w.submissions.length,1);
  assert.deepEqual(events.list(sessionId).events.filter(e=>e.payload.kind==='steering').map(e=>e.payload.text),['first']);
  w.finish(s,w.submissions[0]);
  await waitFor(async()=> (await task()).state==='completed');
  const turns=[{turnId:original.turnId,userMsgId:'u',userContent:'initial',messages:[{role:'user',content:'initial'}]}];
  s.restoreSteering('other',turns);
  assert.equal(turns[0].userContent,'initial');
  s.restoreSteering(sessionId,turns);
  assert.match(turns[0].userContent,/initial.*first/s);
  assert.equal(turns[0].messages[0].content,turns[0].userContent);
  assert.equal(w.submissions.length,1);
});

test('restart after steering receipt never repeats the input or resumes using outdated instructions',async()=>{
  const w=createWorld(),sessionId='job';
  w.addTask(sessionId,{queuedAt:100,content:'initial'});
  const events=createBunnyTaskEventStore({rawDb:w.rawDb});
  const first=w.scheduler({events,liveSteering:true});
  await first.kick();
  const task=await first.getTask(sessionId);
  await first.append({sessionId,text:'changed',requestId:'new',interruptVersion:task.interruptVersion});
  assert.deepEqual(await first.takeSteering(sessionId,first.roundFor(sessionId).runId),['changed']);
  const next=w.scheduler({events,liveSteering:true,turnStatus:async()=>'failed',resumeReadOnly:()=>true});
  await next.recover();
  await next.recover();
  assert.equal(w.submissions.length,1);
  assert.equal(w.rawDb.prepare('SELECT state FROM bunny_task_inputs WHERE content=?').get('changed').state,'failed');
  assert.equal((await next.getTask(sessionId)).state,'failed');
  await next.close();
});

test('a queued approval already marked uncertain on restart is not executed',async()=>{
  const w=createWorld();
  w.addTask('task-a',{queuedAt:100});
  w.addTask('task-b',{queuedAt:101});
  const first=w.scheduler({concurrency:()=>1});
  await first.kick();
  const ask=permissionAsk({createdAt:w.now,sessionId:'task-a'});
  w.finish(first,w.submissions[0],'completed',{ask});
  await waitFor(()=>w.calls.submits.length===2,'second task holds the slot');
  const requestId=ask.permission.requestId;
  await first.resolvePermission({requestId,decision:'allow'});
  assert.equal((await first.getTask('task-a')).state,'queued');
  assert.equal(w.calls.submits.length,2);
  // The host permission store recovers claimed actions before scheduling.
  Object.assign(w.permissionRecords.get(requestId),{status:'completed',outcome:'needs_review'});
  const second=w.scheduler({readPermission:id=>w.permissionRecords.get(id)});
  await second.recover();
  assert.equal(w.calls.submits.length,2);
  assert.equal(second.listRequests('task-a')[0].outcome,'needs_review');
  assert.equal((await second.getTask('task-a')).state,'failed');
  await second.kick();
  assert.equal(w.calls.submits.length,2);
  await second.close();
});

for (const outcome of ['needs_review','executed','failed']) {
  test('interrupted approved turn retains the authoritative result: '+outcome,async()=>{
    const w=createWorld();
    w.addTask('task-a',{queuedAt:100});
    const readPermission=id=>w.permissionRecords.get(id);
    const first=w.scheduler({readPermission});
    await first.kick();
    const ask=permissionAsk({createdAt:w.now,sessionId:'task-a'});
    w.finish(first,w.submissions[0],'completed',{ask});
    await waitFor(async()=>(await first.getTask('task-a')).state==='waiting_approval');
    const requestId=ask.permission.requestId;
    await first.resolvePermission({requestId,decision:'allow'});
    assert.equal(w.calls.submits.length,2);
    assert.equal(first.roundFor('task-a').permission.action,'deliver_file');
    Object.assign(readPermission(requestId),{status:'completed',outcome});
    const second=w.scheduler({readPermission});
    await second.recover();
    assert.equal(second.listRequests('task-a')[0].outcome,outcome);
    assert.equal(w.calls.submits.length,2);
    await second.close();
  });
}

import {createChief} from '../../tooling/android-node-probe/bunny-chief.mjs';
for(const mode of ['steer','queue','disabled','stale']) test('Chief approved assignment_send: '+mode,async t=>{
  const w=createWorld(),sessionId='active';
  w.addTask(sessionId,{queuedAt:100,content:'initial'});
  const events=createBunnyTaskEventStore({rawDb:w.rawDb});
  const s=w.scheduler({events,liveSteering:mode!=='disabled'});
  t.after(()=>s.close());
  await s.kick();
  const run=s.roundFor(sessionId).runId;
  const chief=createChief({tasks:s,inScope:id=>id===sessionId,review:async()=>null,check(){}});
  const action='assignment_send',args={session_id:sessionId,content:'correct price',reason:'decision'};
  for(const bad of [{reason:'other'},{next_turn:'false'},{sessionId:sessionId},{text:'override'},{attachments:['/private']}])
    assert.equal((await chief.invoke(action,{...args,...bad})).ok,false);
  const {body}=await chief.invoke(action,{...args,...(mode==='queue'?{next_turn:true}:{})});
  assert.equal((await s.getTask(sessionId)).queuedMessages.length,0);
  if(mode==='stale') await s.append({sessionId,text:'newer',requestId:'user1234'});
  const result=await chief.invoke(action,body,{action,allow:true,targetVersion:body.version,requestId:'id1234'});
  if(mode==='stale') assert.equal(result.error,'version_conflict');
  else assert.equal(result.delivery,mode==='steer'?'steering':'queued');
  assert.equal(s.roundFor(sessionId).runId,run);
  assert.deepEqual(await s.takeSteering(sessionId,run),mode==='steer'?['correct price']:[]);
  assert.deepEqual(await s.takeSteering(sessionId,run),[]);
  assert.equal((await s.getTask(sessionId)).queuedMessages.length,mode==='steer'?0:1);
});

test('D: stop during approval retains instructions, recovery waits for explicit resume once',async()=>{
  const w=createWorld(),sessionId='task-a',text='禁止浏览器，改用已有资料';
  w.addTask(sessionId,{queuedAt:100});
  const s=w.scheduler();
  await s.kick();
  const ask=permissionAsk({createdAt:w.now,sessionId});
  w.finish(s,w.submissions[0],'completed',{ask});
  await waitFor(async()=>!!(await s.getTask(sessionId)).pendingRequest,'approval');
  const policy=[];
  const command={sessionId,text,requestId:'d1',onUserConstraint:(id,value)=>policy.push([id,value])};
  await s.append(command);
  await s.append(command);
  assert.deepEqual(policy,[[sessionId,text]]);
  const view=await s.getTask(sessionId);
  assert.deepEqual(view.queuedMessages,[text]);
  await s.interrupt({sessionId,version:view.interruptVersion});
  await assert.rejects(s.resolvePermission({requestId:ask.permission.requestId,decision:'allow'}),/closed/);
  const cold=w.scheduler();
  await cold.recover();
  const stopped=await cold.getTask(sessionId);
  assert.equal(w.submissions.length,1);
  assert.deepEqual(stopped.queuedMessages,[text]);
  assert.deepEqual(stopped.queuedHeld,[true]);
  assert.deepEqual(policy,[[sessionId,text]]);
  const action={sessionId,version:stopped.interruptVersion,advance:true};
  await cold.interrupt(action);
  assert.deepEqual(policy,[[sessionId,text]]);
  await assert.rejects(cold.interrupt(action),/version_conflict/);
  assert.equal(w.submissions.length,2);
  assert.equal(w.calls.stages.at(-1).text,text);
  w.finish(cold,w.submissions[1]);
  await cold.close();
});

test('D: approval expiry cannot implicitly run a pending instruction on restart',async()=>{
  const w=createWorld(), sessionId='task-a';
  w.addTask(sessionId,{queuedAt:100});
  const s=w.scheduler();
  await s.kick();
  const ask=permissionAsk({createdAt:w.now,sessionId});
  w.finish(s,w.submissions[0],'completed',{ask});
  await waitFor(async()=>!!(await s.getTask(sessionId)).pendingRequest,'approval');
  await s.append({sessionId,text:'只能用本地文件',requestId:'d2'});
  w.advance(TASK_LIMITS.askTimeoutMs+1);
  const cold=w.scheduler();
  await cold.recover();
  assert.equal(w.submissions.length,1);
  const failed=await cold.getTask(sessionId);
  assert.equal(failed.error,'permission_expired');
  assert.deepEqual(failed.queuedHeld,[true]);
  await cold.changeQueue({sessionId,version:failed.interruptVersion,op:'cancel',index:0});
  assert.equal((await cold.getTask(sessionId)).interruptVersion,undefined);
  await cold.close();
});

test('D: failed model after approval preserves acknowledged follow-up without abort or replay',async()=>{
  const w=createWorld(),sessionId='task-a';
  w.addTask(sessionId,{queuedAt:100});
  const events=createBunnyTaskEventStore({rawDb:w.rawDb,now:()=>w.now});
  const s=w.scheduler({events});
  await s.kick();
  const ask=permissionAsk({createdAt:w.now,sessionId});
  w.finish(s,w.submissions[0],'completed',{ask});
  await waitFor(async()=>!!(await s.getTask(sessionId)).pendingRequest,'approval');
  await s.resolvePermission({requestId:ask.permission.requestId,decision:'allow'});
  const current=await s.getTask(sessionId);
  const body={sessionId,text:'禁止浏览器',requestId:'d3',interruptVersion:current.interruptVersion};
  await s.append(body);
  assert.equal((await s.append(body)).reused,true);
  assert.equal(w.calls.aborts.length,0);
  s.noteRun(sessionId,{failure:'provider_rate_limit'});
  w.finish(s,w.submissions[1],'failed');
  await waitFor(async()=> (await s.getTask(sessionId)).state==='failed','failure');
  const failed=await s.getTask(sessionId);
  assert.equal(failed.error,'bunny_task_failed');
  const ended=events.list(sessionId).events.filter(e=>e.type==='round.ended');
  assert.equal(ended.at(-1).payload.error,'provider_rate_limit');
  assert.deepEqual(failed.queuedMessages,['禁止浏览器']);
  assert.deepEqual(failed.queuedHeld,[true]);
  assert.equal(w.submissions.length,2);
  await s.close();
});


test('D: quoted guidance reaches the browser owner before admission, once and without quote text',async()=>{
  const w=createWorld(), sessionId='task-a';
  w.addTask(sessionId,{queuedAt:100});
  const s=w.scheduler();
  await s.kick();
  w.finish(s,w.submissions[0]);
  await waitFor(async()=> (await s.getTask(sessionId)).state==='completed','complete');
  const seen=[];
  const body={sessionId,text:'禁止浏览器',requestId:'d4',extras:{quote:{role:'assistant',text:'打开浏览器'}},
    onUserConstraint:(id,text)=>seen.push([id,text,w.submissions.length]),
    onUserAppend:()=>assert.fail('do not capture a quoted prompt for memory')};
  await s.append(body);
  await s.append(body);
  assert.deepEqual(seen,[[sessionId,'禁止浏览器',1]]);
  assert.equal(w.submissions.length,2);
  w.finish(s,w.submissions[1]);
  await s.close();
});

test('wake projection preserves work, waits, visibility and missing runtime initialization', async () => {
  const w = createWorld();
  const s = w.scheduler();
  assert.equal(await s.hasWakeWork(), false);
  w.addTask('a');
  w.addTask('b', {completion: {state: 'completed'}});
  assert.equal(await s.hasWakeWork(), true);
  assert.equal(w.rawDb.prepare('SELECT count(*) AS n FROM bunny_task_runtime').get().n, 2);
  for (const state of ['queued','running','waiting_approval','waiting_answer','failed','stopped','cancelled','completed']) {
    w.rawDb.prepare("UPDATE bunny_task_runtime SET state=? WHERE session_id='a'").run(state);
    const full = (await s.listTasks()).some(t => ['starting','running','queued','recovering'].includes(t.state));
    assert.equal(await s.hasWakeWork(), full, state);
  }
  w.rawDb.prepare("UPDATE bunny_task_runtime SET state='running' WHERE session_id='a'").run();
  w.views.delete('a');
  assert.equal(await s.hasWakeWork(), false);
  assert.equal(w.calls.submits.length, 0);
  w.rawDb.close();
});

test('V11 selected append stays intact through queue, approval, answer, then expires',async()=>{
  const world=createWorld();
  world.addTask('task-a',{queuedAt:100});
  const scheduler=world.scheduler();
  assert.equal((await scheduler.composerModel('task-a')).modelId,'work');
  await assert.rejects(scheduler.composerModel('missing'));
  assert.equal(world.submissions.length,0);
  await scheduler.kick();
  const selections=[{kind:'skill',id:'v11-demo',name:'v11-demo:outline',revision:'r1'}];
  const extras={selections,quote:{role:'user',text:'quote'}};
  const append={sessionId:'task-a',text:'原文',requestId:'selected',extras};
  await scheduler.append(append);
  assert.equal((await scheduler.append(append)).reused,true);
  await assert.rejects(scheduler.append({...append,extras:{selections:[]}}));
  assert.deepEqual((await scheduler.getTask('task-a')).queuedSelections,[selections]);
  world.finish(scheduler,world.submissions[0]);
  await waitFor(()=>world.submissions.length===2,'selected append');
  assert.deepEqual(scheduler.roundFor('task-a').extras,extras);
  const ask=permissionAsk({createdAt:world.now,sessionId:'task-a'});
  world.finish(scheduler,world.submissions[1],'completed',{ask});
  await waitFor(async()=>(await scheduler.getTask('task-a')).state==='waiting_approval','permission');
  await scheduler.resolvePermission({requestId:ask.permission.requestId,decision:'allow'});
  await waitFor(()=>world.submissions.length===3,'approval continuation');
  assert.deepEqual(scheduler.roundFor('task-a').extras,{selections});
  world.finish(scheduler,world.submissions[2],'completed',{ask:askCard(world.now)});
  await waitFor(async()=>(await scheduler.getTask('task-a')).state==='waiting_answer','question');
  const requestId=(await scheduler.getTask('task-a')).pendingRequest.requestId;
  await scheduler.answerRequest({requestId,text:'选甲'});
  await waitFor(()=>world.submissions.length===4,'answer continuation');
  assert.deepEqual(scheduler.roundFor('task-a').extras,{selections});
  await scheduler.append({sessionId:'task-a',text:'new',requestId:'new'});
  world.finish(scheduler,world.submissions[3]);
  await waitFor(()=>world.submissions.length===5,'legacy append');
  assert.equal(scheduler.roundFor('task-a').extras,undefined);
  world.finish(scheduler,world.submissions[4]);
  await waitFor(async()=>(await scheduler.getTask('task-a')).state==='completed','completion');
  await scheduler.close();
  world.rawDb.close();
});

test('wake poll batches all visible states in one query and sees changes immediately', async () => {
  const w = createWorld();
  const prepare = w.rawDb.prepare.bind(w.rawDb);
  let reads = 0;
  w.rawDb.prepare = sql => {
    const stmt = prepare(sql);
    if (/SELECT (session_id,)?state FROM bunny_task_runtime/i.test(sql)) {
      for (const method of ['all','get']) {
        const read = stmt[method].bind(stmt);
        stmt[method] = (...args) => { reads++; return read(...args); };
      }
    }
    return stmt;
  };
  const s = w.scheduler();
  for (let i=0;i<256;i++) w.addTask('job'+i,{completion:{state:'completed'}});
  assert.equal(await s.hasWakeWork(), false);
  reads = 0;
  assert.equal(await s.hasWakeWork(), false);
  assert.equal(reads,1);
  w.rawDb.exec("UPDATE bunny_task_runtime SET state='running' WHERE session_id='job255'");
  assert.equal(await s.hasWakeWork(),true);
  assert.equal(reads,2);
  w.rawDb.close();
});

test('V15 three slots: C waiting admits D, answered C resumes ahead of E',async()=>{
  const w=createWorld();
  for(const id of ['a','b','c','d','e'])w.addTask(id);
  const s=w.scheduler({concurrency:()=>3});
  await s.kick();
  assert.deepEqual(w.submissions.map(x=>x.sessionId),['a','b','c']);
  w.finish(s,w.submissions[2],'completed',{ask:askCard(w.now)});
  await waitFor(()=>w.submissions.length===4);
  assert.equal(w.submissions[3].sessionId,'d');
  w.advance(500);
  await s.answerRequest({requestId:(await s.getTask('c')).pendingRequest.requestId,text:'continue C'});
  assert.equal(w.submissions.length,4);
  w.finish(s,w.submissions[0]);
  await waitFor(()=>w.submissions.length===5);
  assert.equal(w.submissions[4].sessionId,'c');
  await s.close();
});

test('V15 nonblocking status does not park a task, permission always blocks',async()=>{
  const w=createWorld();
  w.addTask('a');
  const s=w.scheduler();
  await s.kick();
  w.finish(s,w.submissions[0],'completed',{ask:{...askCard(w.now),blocking:false}});
  await waitFor(async()=>(await s.getTask('a')).state==='completed');
  assert.equal((await s.getTask('a')).pendingRequest,undefined);
  await s.close();
});

test('V15 nested work projected onto C cannot bypass permission, waiting gives D a slot',async()=>{
  const w=createWorld();
  for(const id of ['a','b','c','d','e']) w.addTask(id);
  const s=w.scheduler({concurrency:()=>3});
  await s.kick();
  const ask=permissionAsk({sessionId:'c',createdAt:w.now});
  w.finish(s,w.submissions[2],'completed',{ask:{...ask,blocking:false}});
  await waitFor(()=>w.submissions.length===4);
  assert.equal(w.submissions[3].sessionId,'d');
  const {requestId,version}= (await s.getTask('c')).pendingRequest;
  w.advance(100);
  await s.resolvePermission({requestId,sessionId:'c',version,decision:'allow'});
  assert.equal(w.submissions.length,4);
  w.finish(s,w.submissions[1]);
  await waitFor(()=>w.submissions.length===5);
  assert.equal(w.submissions[4].sessionId,'c');
  assert.equal(s.roundFor('c').permission.requestId,requestId);
  assert.equal(w.calls.permissionClaims.length,1);
  await s.close();
});

test('V15 delayed owner A does not block B, cancellation wins against the late answer', async () => {
  const world=createWorld();
  const closed=[];
  world.addTask('task-a');
  world.addTask('task-b');
  const s=world.scheduler({concurrency:()=>2,closePermission:r=>closed.push(r.requestId)});
  await s.kick();
  assert.equal(world.submissions.length,2);
  const ids={};
  for(const item of world.submissions) {
    const sessionId=item.sessionId;
    const requestId=ids[sessionId]='perm_bunny-'+sessionId;
    world.finish(s,item,'completed',{ask:permissionAsk({sessionId,requestId,createdAt:world.now})});
  }
  await waitFor(()=>s.listRequests().length===2,'both cards');
  const pending=(await s.getTask('task-b')).pendingRequest;
  assert.equal(s.pendingPermissionVersion(pending),pending.version);
  assert.equal(s.pendingPermissionVersion({...pending,turnId:'other'}),undefined);
  const owner=world.tasks.getTask.bind(world.tasks);
  const entered=Promise.withResolvers(), wait=Promise.withResolvers();
  let hold=true;
  world.tasks.getTask=async args=>{
    const view=await owner(args);
    if(hold && args.sessionId==='task-a') {
      hold=false;
      entered.resolve();
      await wait.promise;
    }
    return view;
  };
  const late=s.resolvePermission({requestId:ids['task-a'],decision:'allow'});
  await entered.promise;
  const b={sessionId:'task-b',requestId:ids['task-b'],decision:'allow'};
  for(const stale of [{digest:'0'.repeat(64)},{turnId:'other'},{targetVersion:'other'}])
    await assert.rejects(s.resolvePermission({...b,...stale}),/mismatch/);
  const replies=await Promise.allSettled([s.resolvePermission(b),s.resolvePermission(b)]);
  assert.equal(replies.filter(r=>r.status==='fulfilled' && r.value.accepted).length,1);
  assert.equal(replies.filter(r=>r.status==='rejected' && /closed/.test(r.reason.message)).length,1);
  assert.equal(world.submissions.length,3);
  assert.equal(world.submissions[2].sessionId,'task-b');
  assert.equal(s.pendingPermissionVersion(pending),undefined);
  assert.equal((await s.getTask('task-a')).pendingRequest.requestId,ids['task-a']);
  await s.cancelTask('task-a');
  wait.resolve();
  await assert.rejects(late,/closed|cancelled/);
  assert.deepEqual(closed,[ids['task-a']]);
  assert.equal(world.calls.permissionClaims.length,1);
  assert.equal(world.submissions.length,3);
  world.finish(s,world.submissions[2]);
  await waitFor(async()=> (await s.getTask('task-b')).state==='completed');
});
