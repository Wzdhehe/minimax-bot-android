// SPDX-License-Identifier: AGPL-3.0-only
// Reused fixture kernel from dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs
// (createWorld/permissionAsk), extracted without product changes for independent V12
// acceptance scenarios. Keep attribution when modifying.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const productRoot = process.env.PRODUCT_ROOT ? path.resolve(process.env.PRODUCT_ROOT) : path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const { createBunnyTaskScheduler, TASK_LIMITS } = await import(pathToFileURL(path.join(productRoot, 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs')).href);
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
export { clone, flush, waitFor, permissionAsk, askCard, createWorld };
