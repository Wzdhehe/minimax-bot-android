// SPDX-License-Identifier: AGPL-3.0-only
// Test-only world around the real task scheduler, SQLite runtime, event store
// and optional real permission store. Only the official Assignment/queue
// boundary is doubled; no scheduling/recovery algorithm is reimplemented here.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createBunnyTaskScheduler } from '../../../runtime/minimax-bot-host/bunny-task-scheduler.mjs';
import { createBunnyTaskEventStore } from '../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { attachTransactions } from './common.mjs';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

export function openDatabase(path) {
  const db = path ? new DatabaseSync(path) : new DatabaseSync(':memory:');
  return attachTransactions(db);
}

export function createTaskWorld({
  dbPath,
  statePath,
  db = openDatabase(dbPath),
  now = Date.now,
  permissionStore = null,
  concurrency = () => 1,
  permissionMode = () => 'default',
  events,
} = {}) {
  let state = { assignments: {}, views: {} };
  if (statePath && existsSync(statePath)) {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  }
  const assignments = new Map(Object.entries(state.assignments ?? {}));
  const views = new Map(Object.entries(state.views ?? {}));
  function persist() {
    if (!statePath) return;
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify({
      assignments: Object.fromEntries(assignments),
      views: Object.fromEntries(views),
    }));
  }
  const calls = {
    stages: [], releases: [], submits: [], aborts: [], cancelQueued: [],
    clearPendingStart: [], closes: [], reopens: [], appendedEvents: [], submitsLog: [],
  };
  const submissions = [];
  const pending = new Map();
  let submitHandler = null;
  let acceptanceGate = null;
  let idSeq = 0;
  let abortBehavior = () => true;
  let cancelQueuedBehavior = () => true;

  function addTask(sessionId, {
    title, content = '完成任务 ' + sessionId, queuedAt,
    completion, view: viewOverrides = {}, doneWhen = ['给出结果'], userWords,
  } = {}) {
    const queued = queuedAt ?? now();
    const assignment = {
      assignerSessionId: 'root', assignerAgentName: 'bunny', assignerWasRoot: true, reportBack: true,
      assignedAt: queued, via: 'create', depth: 1, requestId: 'req-' + sessionId,
      requestAssignerSessionId: 'root', goal: content,
      doneWhen, userWords: userWords ?? ('用户原话 ' + sessionId),
      ...(completion ? { completion } : { pendingStart: { content, queuedAt: queued } }),
    };
    if (assignments.get(sessionId)?.pendingStart || assignments.get(sessionId)?.completion || submissions.some(s => s.sessionId === sessionId)) {
      // Re-adding an existing task in a restarted process must stay idempotent.
      if (assignments.has(sessionId)) return clone(assignments.get(sessionId));
    }
    assignments.set(sessionId, assignment);
    views.set(sessionId, {
      sessionId, title: title ?? '任务 ' + sessionId,
      session: {
        sessionId, agentName: 'bunny', sessionType: 'branch', sessionKind: 'conversation',
        visibility: 'hidden', purpose: 'bunny-assignment:root',
        effectiveModel: 'native/work', effectiveModelThinking: { effort: 'high' },
        effectiveModelContextWindow: 200000, effectiveModelMaxOutputTokens: 4096,
      },
      space: { id: 'space-1', name: '内部空间' },
      worklineId: 'space-1',
      model: { providerId: 'native', modelId: 'work', available: true },
      ...viewOverrides,
    });
    persist();
    return clone(assignment);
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
      persist();
      return clone(rest);
    },
    async close(sessionId, completion) {
      calls.closes.push({ sessionId, completion: clone(completion) });
      const current = assignments.get(sessionId);
      if (!current) throw Error('missing');
      const { pendingStart, ...rest } = current;
      const saved = { ...rest, completion: clone(completion) };
      assignments.set(sessionId, saved);
      persist();
      return clone(saved);
    },
    async reopen(sessionId, startedAt) {
      calls.reopens.push({ sessionId, startedAt });
      const current = assignments.get(sessionId);
      if (!current) return false;
      if (!current.completion || current.completion.state !== 'completed' || current.completion.at > startedAt) return false;
      const { completion, ...rest } = current;
      assignments.set(sessionId, rest);
      persist();
      return true;
    },
    async appendEvent(sessionId, event) {
      calls.appendedEvents.push({ sessionId, event: clone(event) });
      return true;
    },
  };

  const tasks = {
    async listTasks({ callerSessionId } = {}) {
      if (callerSessionId !== undefined && callerSessionId !== 'root') throw Error('unexpected_caller');
      return [...views.values()].map(view => ({
        ...clone(view),
        assignment: clone(assignments.get(view.sessionId)),
      })).filter(view => view.assignment);
    },
    async getTask({ sessionId, callerSessionId } = {}) {
      if (callerSessionId !== undefined && callerSessionId !== 'root') throw Error('unexpected_caller');
      if (!views.has(sessionId) || !assignments.has(sessionId)) return undefined;
      return { ...clone(views.get(sessionId)), assignment: clone(assignments.get(sessionId)) };
    },
  };

  const ingress = {
    async submit(input) {
      const turnId = 'turn-' + (++idSeq);
      const itemId = 'item-' + idSeq;
      let resolve;
      let reject;
      const completion = new Promise((res, rej) => { resolve = res; reject = rej; });
      const submission = {
        sessionId: input.sessionId, turnId, itemId, clientRequestId: input.clientRequestId,
        content: input.message.content, input, done: false, resolve, reject, completion, startedAt: now(),
      };
      submission.resolveOutcome = (status = 'completed', messages = []) => {
        if (submission.done) return false;
        submission.done = true;
        submission.finishedAt = now();
        submission.resolve({ turnId, status, messages });
        return true;
      };
      submission.fail = error => {
        if (submission.done) return false;
        submission.done = true;
        submission.reject(error);
        return true;
      };
      submissions.push(submission);
      pending.set(turnId, submission);
      calls.submits.push({ ...input, content: input.message.content, turnId, itemId });
      calls.submitsLog.push({ sessionId: input.sessionId, turnId, itemId, content: input.message.content, atMs: now() });
      if (submitHandler) {
        // Real ingress accepts immediately and executes in the background.
        Promise.resolve().then(() => submitHandler({
          input, submission, world, turnId, itemId, sessionId: input.sessionId,
        }))
          .catch(error => submission.fail(error));
      }
      if (acceptanceGate) await acceptanceGate;
      return { turnId, mode: 'queued', queue: { itemId, position: 1, ahead: 0 }, completion };
    },
    async abort(sessionId, reason, turnId) {
      calls.aborts.push({ sessionId, reason, turnId });
      const submission = pending.get(turnId);
      if (!submission || submission.done) return false;
      if (!abortBehavior({ sessionId, reason, turnId, submission })) return false;
      submission.resolveOutcome('aborted', []);
      return true;
    },
    async cancelQueued(sessionId, itemId) {
      calls.cancelQueued.push({ sessionId, itemId });
      const submission = submissions.find(item => item.itemId === itemId && !item.done);
      if (!submission) return undefined;
      if (!cancelQueuedBehavior({ sessionId, itemId, submission })) return undefined;
      if (submission.sessionId !== sessionId) return undefined;
      submission.resolveOutcome('aborted', []);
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

  const eventStore = events === null ? null : (events ?? createBunnyTaskEventStore({ rawDb: db, now }));
  const ports = {
    createPermission({ messageId, permission, nowMs }) {
      calls.permissionCreates ??= [];
      calls.permissionCreates.push({ messageId, permission: clone(permission), nowMs });
      if (!permission?.requestId) throw Error('permission_card_invalid');
      if (permissionStore) return permissionStore.create({ messageId, permission, nowMs });
      if (world.permissionRecords.has(permission.requestId)) throw Error('permission_duplicate_conflict');
      const record = { ...clone(permission), messageId, status: 'pending', decision: null, outcome: null };
      world.permissionRecords.set(permission.requestId, record);
      return clone(record);
    },
    claimPermission({ request, ask, decision, nowMs }) {
      calls.permissionClaims ??= [];
      calls.permissionClaims.push({ requestId: request.requestId, decision, nowMs });
      if (permissionStore) {
        const card = ask?.permission;
        const record = permissionStore.get(card?.requestId);
        if (!record || record.messageId !== request?.messageId) throw Error('permission_missing');
        const claimed = permissionStore.claim({
          requestId: card.requestId, messageId: request.messageId, schemaVersion: card.schemaVersion,
          decision, digest: card.digest, targetVersion: card.targetVersion, source: card.source, nowMs,
        });
        return {
          requestId: claimed.requestId, action: claimed.action, params: claimed.params,
          digest: claimed.digest, targetVersion: claimed.targetVersion,
          allow: claimed.decision === 'allow',
        };
      }
      const record = world.permissionRecords.get(request.requestId);
      if (!record) throw Error('permission_missing');
      if (record.status !== 'pending') throw Error('permission_closed');
      if (record.expiresAt <= nowMs) throw Error('permission_expired');
      record.status = decision === 'allow' ? 'claimed' : 'completed';
      record.decision = decision;
      return {
        action: record.action, params: clone(record.params), digest: record.digest,
        targetVersion: record.targetVersion ?? null, allow: decision === 'allow',
      };
    },
  };

  function scheduler(options = {}) {
    return createBunnyTaskScheduler({
      mainSessionId: 'root', rawDb: db, tasks, repo, ingress, executor,
      resolveModel: session => {
        if (world.modelUnavailable.has(session.sessionId)) throw Error('bunny_model_unavailable');
        return { providerId: 'native', modelId: 'work', apiFormat: 'anthropic-messages',
          effort: 'high', contextWindow: 200000, maxTokens: 4096 };
      },
      systemPrompt: ({ session }) => 'TASK SYSTEM ' + session.sessionId,
      permissionMode,
      now,
      recoverDispatch: options.recoverDispatch,
      turnStatus: options.turnStatus,
      events: options.events === undefined ? eventStore : options.events,
      onTaskEnded: options.onTaskEnded,
      concurrency: options.concurrency ?? concurrency,
      releaseInput: options.releaseInput,
      createPermission: options.createPermission ?? ports.createPermission,
      claimPermission: options.claimPermission ?? ports.claimPermission,
      readPermission: options.readPermission,
      createId: options.createId,
    });
  }

  function finish(sch, submission, status = 'completed', { ask, replyIds, permissionOutcome, permissionResultOutcome } = {}) {
    if (ask !== undefined || replyIds !== undefined || permissionOutcome !== undefined || permissionResultOutcome !== undefined) {
      sch.noteRun(submission.sessionId, {
        ask,
        fileIds: ask ? (ask.permission?.action === 'deliver_file' ? [] : ['file-1']) : [],
        ...(permissionOutcome !== undefined ? { permissionOutcome } : {}),
        ...(permissionResultOutcome !== undefined ? { permissionResultOutcome } : {}),
      });
      sch.noteReply(submission.sessionId, submission.turnId, replyIds ?? ['assistant-' + submission.turnId + '-0']);
    }
    return submission.resolveOutcome(status);
  }

  const world = {
    db, tasks, repo, ingress, executor, ports, submissions, calls,
    permissionRecords: new Map(),
    modelUnavailable: new Set(),
    eventStore,
    addTask, scheduler, finish,
    advance() {},
    setSubmitHandler(fn) { submitHandler = fn; },
    holdAcceptance(promise) { acceptanceGate = promise; },
    releaseAcceptance() { acceptanceGate = null; },
    setAbortBehavior(fn) { abortBehavior = fn; },
    setCancelQueuedBehavior(fn) { cancelQueuedBehavior = fn; },
    get assignmentState() { return Object.fromEntries(assignments); },
    get viewState() { return Object.fromEntries(views); },
    persist, clone,
  };
  return world;
}
