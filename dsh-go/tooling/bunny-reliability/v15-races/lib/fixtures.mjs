// SPDX-License-Identifier: AGPL-3.0-only
// V15 races independent QA fixture. Loads real product modules from --root.
// Only model/network/ingress boundaries are doubled; permission validation,
// queueing, scheduling, persistence and action execution are product code.
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const BASE = 1_800_000_000_000;
export const MODEL = Object.freeze({
  providerId: 'synthetic', modelId: 'synthetic-main', apiFormat: 'anthropic-messages',
  efforts: ['low', 'medium', 'high'], contextWindow: 200000, maxTokens: 4096,
});

export function load(root, rel) {
  return import(pathToFileURL(join(root, rel)).href);
}

export async function loadModules(root) {
  const probe = 'dsh-go/tooling/android-node-probe/';
  const host = 'dsh-go/runtime/minimax-bot-host/';
  const actions = await load(root, probe + 'bunny-actions.mjs');
  const files = await load(root, probe + 'bunny-files.mjs');
  const permissions = await load(root, probe + 'bunny-permissions.mjs');
  const preview = await load(root, probe + 'bunny-preview.mjs');
  const scheduler = await load(root, host + 'bunny-task-scheduler.mjs');
  const events = await load(root, host + 'bunny-task-events.mjs');
  return { actions, files, permissions, preview, scheduler, events };
}

export function makeClock(start = BASE) {
  let value = start;
  const fn = () => value;
  fn.now = fn;
  fn.set = v => { value = v; };
  fn.advance = ms => { value += ms; };
  fn.peek = () => value;
  return fn;
}

export function attachTransactions(db) {
  let depth = 0;
  const run = (fn, immediate) => (...args) => {
    if (depth > 0) {
      const savepoint = 'v15r_sp_' + depth;
      db.exec('SAVEPOINT ' + savepoint);
      depth++;
      try {
        const value = fn(...args);
        db.exec('RELEASE ' + savepoint);
        return value;
      } catch (error) {
        try { db.exec('ROLLBACK TO ' + savepoint + '; RELEASE ' + savepoint); } catch {}
        throw error;
      } finally { depth--; }
    }
    db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
    depth++;
    try {
      const value = fn(...args);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    } finally { depth--; }
  };
  const transaction = fn => {
    const wrapped = (...args) => run(fn, false)(...args);
    wrapped.immediate = (...args) => run(fn, true)(...args);
    return wrapped;
  };
  db.transaction = transaction;
  return db;
}

export const flush = async () => {
  await new Promise(resolve => setImmediate(resolve));
  await Promise.resolve();
};

export async function waitFor(check, { attempts = 800, message = 'condition' } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (await check()) return true;
    await flush();
  }
  throw Error('timed out waiting for ' + message);
}

export function textEvents(value = '已完成') {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

export function toolEvents(name, args, id = 'tool_1') {
  return [
    { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop' },
  ];
}

export function scriptedClient(steps) {
  const calls = { requests: [] };
  const client = {
    calls,
    async stream({ request, onEvent }) {
      calls.requests.push(request);
      const events = steps.shift();
      if (!events) throw Error('missing_scripted_response');
      for (const event of events) onEvent(event);
    },
  };
  return client;
}

export function makeCard(mods, {
  requestId = 'perm_' + randomUUID(), action = 'move_deliverable',
  params = { id: 'f1', folder: '归档' }, risk = 'normal', source,
  createdAt = BASE, expiresAt, targetVersion, store = null,
} = {}) {
  if (!source || typeof source.kind !== 'string' || typeof source.sessionId !== 'string') {
    throw Error('source_required');
  }
  const expires = expiresAt ?? createdAt + mods.actions.PERMISSION_TTL_MS;
  const version = targetVersion !== undefined ? targetVersion
    : (['move_deliverable', 'rename_deliverable', 'delete_deliverable', 'edit_deliverable'].includes(action) && store
      ? mods.actions.permissionTargetVersion(action, params, { store }) : null);
  return {
    schemaVersion: 1, requestId, action, params, risk,
    digest: mods.actions.permissionDigest(action, params),
    targetVersion: version,
    createdAt, expiresAt: expires,
    source: { ...source },
  };
}

export function askFor(permission, question = '是否允许该操作？') {
  return {
    steps: [{
      question, multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt: permission.createdAt, expiresAt: permission.expiresAt,
    status: 'pending', permission,
  };
}

export function decision(permission, value = 'allow') {
  return {
    schemaVersion: 1, requestId: permission.requestId, decision: value,
    digest: permission.digest, targetVersion: permission.targetVersion,
  };
}

export function approvalBody(askId, ask, value = 'allow') {
  return {
    text: value === 'allow' ? '允许' : '拒绝',
    askId,
    permission: decision(ask.permission, value),
    acknowledge: true,
  };
}

// Shared persistent substrate: one SQLite DB, one real permission store and
// one real deliverable store. Main and task worlds share these like preview.
export function createShared({ mods, dbPath = ':memory:', clock = makeClock(BASE) }) {
  const raw = new DatabaseSync(dbPath);
  attachTransactions(raw);
  const permissions = mods.permissions.createPermissionStore({ db: raw, now: () => clock.now() });
  const realStore = mods.files.createDeliverableStore({ db: raw });
  const storeCalls = [];
  const storeContext = new AsyncLocalStorage();
  const mutationMethods = new Set(['deliver', 'editFile', 'moveFile', 'renameFile', 'deleteFile',
    'deleteFolder', 'renameFolder', 'moveFolder', 'trashFiles']);
  const store = new Proxy(realStore, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (!mutationMethods.has(prop)) return value.bind(target);
      return (...args) => {
        const result = value.apply(target, args);
        storeCalls.push({
          method: String(prop), args: JSON.parse(JSON.stringify(args)),
          requestId: storeContext.getStore() ?? null, at: clock.now(),
        });
        return result;
      };
    },
  });
  return {
    db: raw, permissions, store, realStore, storeCalls, storeContext, clock,
    close() { try { raw.close(); } catch {} },
  };
}

export function openSharedAgain({ mods, dbPath, clock }) {
  return createShared({ mods, dbPath, clock });
}

// Real bunny-preview send controller + approval queue + ask store wiring.
export function createMainWorld({ shared, mods, sourceSession, execute = true }) {
  const { db, permissions, clock } = shared;
  db.exec('CREATE TABLE IF NOT EXISTS preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  const readStmt = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const writeStmt = db.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)');
  const askStore = mods.preview.createPreviewAskStore({
    read: id => readStmt.get(id)?.meta,
    write: (id, json) => writeStmt.run(id, json),
    now: () => clock.now(),
  });
  const source = { kind: 'main', sessionId: sourceSession ?? 'main-session' };
  let mode = 'default';
  let closed = false;
  let current = null;
  let epoch = 0;
  let runSeq = 0;
  let executionGate = null;
  const approvals = mods.preview.createApprovalQueue(() => Boolean(current || closed));
  const submissions = [];
  const started = [];
  const finished = [];
  const outcomes = [];
  const events = [];
  const executions = [];

  function checkClaim(grant) {
    const row = permissions.get(grant.requestId);
    if (!row || row.status !== 'claimed' || row.decision !== 'allow' ||
        row.digest !== grant.digest || row.action !== grant.action ||
        (row.targetVersion ?? null) !== (grant.targetVersion ?? null)) throw Error('permission_closed');
    return clock.now() < row.expiresAt;
  }

  async function executeSubmission(rec) {
    if (executionGate) { try { await executionGate; } catch {} }
    const run = started.find(item => item.id === rec.id);
    if (!run) { rec.resolve({ status: 'failed', error: 'run_missing' }); return; }
    if (!run.permission || !execute) {
      // A normal main turn stays current until the caller completes it.
      if (!run.permission) return;
      rec.resolve({ status: 'completed' });
      return;
    }
    const requestId = run.permission.requestId;
    try {
      await shared.storeContext.run(requestId, async () => {
        await mods.actions.coordinate(run, {
          client: scriptedClient([textEvents('已处理')]),
          input: [{ role: 'user', content: rec.text }],
          check() {}, files: { store: shared.store },
          checkClaim,
          onPermissionOutcome(id, outcome, result) {
            records.push({ requestId: id, outcome, at: clock.now() });
            try {
              if (!permissions.finish(id, outcome, result, clock.now())) throw Error('permission_outcome_not_recorded');
            } catch (error) {
              outcomes.push({ requestId: id, outcome, at: clock.now(), finishError: error.message });
              throw error;
            }
          },
        }, () => {});
      });
      rec.resolve({ status: 'completed' });
      executions.push({ requestId, outcome: 'completed', at: clock.now() });
    } catch (error) {
      rec.resolve({ status: 'failed', error: error?.message ?? String(error) });
      executions.push({ requestId, outcome: 'failed', error: error?.message ?? String(error), at: clock.now() });
    }
  }
  const records = outcomes;

  const controller = mods.preview.createPreviewSendController({
    now: () => clock.now(),
    meta: askStore.meta,
    patch: askStore.patch,
    selection: async role => role === 'assistant' ? MODEL : null,
    approvalEpoch: () => epoch,
    permissionMode: () => mode,
    attachments: { get() { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => source,
    submitText: async (text, id) => {
      const rec = { id, text, done: false, createdAt: clock.now(), stopCalls: 0 };
      rec.completion = new Promise(resolve => { rec.resolve = result => { if (rec.done) return; rec.done = true; resolve(result); }; });
      rec.stop = async () => { rec.stopCalls += 1; return 'accepted'; };
      submissions.push(rec);
      queueMicrotask(() => { executeSubmission(rec).catch(() => {}); });
      return rec;
    },
    onStart(run) {
      run.widgetsEnabled = () => false;
      current = run; started.push(run);
      events.push({ kind: 'start', id: run.id, at: clock.now(), requestId: run.permission?.requestId ?? null });
    },
    onFinish(run, status) {
      finished.push({ id: run.id, status, at: clock.now(), requestId: run.permission?.requestId ?? null });
      events.push({ kind: 'finish', id: run.id, status, at: clock.now(), requestId: run.permission?.requestId ?? null });
      if (status !== 'completed' && run.ask?.permission && run.replyId) {
        permissions.revoke(run.ask.permission.requestId, run.replyId);
      }
      if (current === run) current = undefined;
      if (closed || run.stopRequested || status === 'stopped' || status === 'cancelled') approvals.cancel();
      else approvals.advance();
    },
    scheduleApproval: job => (current?.stopRequested || closed ? job.cancel() : approvals.schedule(job)),
    createId: () => 'run-' + (++runSeq),
  });

  function seedAsk(messageId, {
    permission, requestId, action, params, risk, createdAt, expiresAt, targetVersion,
    register = true, day = 0,
  } = {}) {
    const card = permission ?? makeCard(mods, {
      ...(requestId ? { requestId } : {}), ...(action ? { action } : {}),
      ...(params ? { params } : {}), ...(risk ? { risk } : {}),
      ...(targetVersion !== undefined ? { targetVersion } : {}),
      createdAt: createdAt ?? clock.now(), ...(expiresAt ? { expiresAt } : {}), source, store: shared.store,
    });
    const ask = askFor(card);
    askStore.save(messageId, { ask });
    if (register) permissions.create({ messageId, permission: card, nowMs: clock.now() });
    return ask;
  }

  return {
    source, askStore, controller, approvals, submissions, started, finished, executions, records, events,
    get current() { return current; },
    get busy() { return Boolean(current || closed); },
    get mode() { return mode; },
    setMode(value) { mode = value; },
    setClosed(value) { closed = value; if (value) approvals.cancel(); },
    advance(ms) { clock.advance(ms); },
    setExecutionGate(promise) { executionGate = promise; },
    clearExecutionGate() { executionGate = null; },
    bumpEpoch() { epoch += 1; },
    revokeCurrentAsk(requestId, messageId) { return permissions.revoke(requestId, messageId); },
    async startBusy(text = '普通对话') {
      const before = submissions.length;
      const result = await controller({ text });
      if (submissions.length <= before) throw Error('busy_not_started');
      return submissions.at(-1).id;
    },
    finishSubmission(id, status = 'completed') {
      const rec = submissions.find(item => item.id === id && !item.done);
      if (!rec) return false;
      rec.resolve({ status });
      return true;
    },
    async stop() {
      const turn = current;
      if (!turn) return { ok: false, error: 'no_current' };
      epoch += 1;
      turn.stopRequested = true;
      try { await turn.receipt?.stop?.(); } catch {}
      for (const rec of submissions) {
        if (!rec.done && rec.id === turn.id) rec.resolve({ status: 'aborted' });
      }
      if (turn.ask?.permission && turn.replyId) permissions.revoke(turn.ask.permission.requestId, turn.replyId);
      approvals.cancel();
      return { ok: true };
    },
    async send(body) {
      try { return { ok: true, value: await controller(body) }; }
      catch (error) { return { ok: false, error: error?.message ?? String(error) }; }
    },
    receipt(requestId, askId) {
      const owner = askId ? { kind: 'main', sessionId: source.sessionId, askId, requestId } : { kind: 'main', sessionId: source.sessionId, requestId };
      return mods.permissions.permissionReceipt(permissions.get(requestId), owner, clock.now());
    },
    seedAsk,
  };
}

// Real scheduler + task queues; product permission store and deliverable store
// are shared with the main world. Only repo/ingress/executor boundaries double.
export function createTaskWorld({
  shared, mods, statePath = null, now = null, concurrency = () => 1,
  permissionMode = () => 'default', execute = true,
} = {}) {
  const clock = shared.clock;
  const nowFn = now ?? (() => clock.now());
  let state = { assignments: {}, views: {} };
  if (statePath && existsSync(statePath)) state = JSON.parse(readFileSync(statePath, 'utf8'));
  const assignments = new Map(Object.entries(state.assignments ?? {}));
  const views = new Map(Object.entries(state.views ?? {}));
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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
    clearPendingStart: [], closes: [], reopens: [], appendedEvents: [],
    permissionCreates: [], permissionClaims: [],
  };
  const submissions = [];
  const pending = new Map();
  const staged = new Map();
  let submitHandler = null;
  let idSeq = 0;
  let abortBehavior = () => true;
  let cancelQueuedBehavior = () => true;
  let scheduler = null;
  const askCards = new Map();

  function addTask(sessionId, {
    title, content = '完成任务 ' + sessionId, queuedAt, completion, view: viewOverrides = {},
    doneWhen = ['给出结果'], userWords, ask = null,
  } = {}) {
    const queued = queuedAt ?? nowFn();
    const assignment = {
      assignerSessionId: 'root', assignerAgentName: 'bunny', assignerWasRoot: true, reportBack: true,
      assignedAt: queued, via: 'create', depth: 1, requestId: 'req-' + sessionId,
      requestAssignerSessionId: 'root', goal: content,
      doneWhen, userWords: userWords ?? ('用户原话 ' + sessionId),
      ...(completion ? { completion } : { pendingStart: { content, queuedAt: queued } }),
    };
    if (assignments.get(sessionId)?.pendingStart || assignments.get(sessionId)?.completion || submissions.some(s => s.sessionId === sessionId)) {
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
    if (ask) askCards.set(sessionId, ask);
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
        ...clone(view), assignment: clone(assignments.get(view.sessionId)),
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
        content: input.message.content, input, done: false, resolve, reject, completion, startedAt: nowFn(),
      };
      submission.resolveOutcome = (status = 'completed', messages = []) => {
        if (submission.done) return false;
        submission.done = true;
        submission.finishedAt = nowFn();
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
      calls.submits.push({ ...input, content: input.message.content, turnId, itemId, atMs: nowFn() });
      if (submitHandler) {
        Promise.resolve().then(() => submitHandler({
          input, submission, world, turnId, itemId, sessionId: input.sessionId,
        })).catch(error => submission.fail(error));
      }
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

  let eventStore = null;
  const ports = {
    createPermission({ messageId, permission, nowMs }) {
      calls.permissionCreates.push({ messageId, permission: clone(permission), nowMs });
      return shared.permissions.create({ messageId, permission, nowMs });
    },
    claimPermission({ request, ask, decision: value, nowMs }) {
      calls.permissionClaims.push({ requestId: request.requestId, decision: value, nowMs });
      const card = mods.permissions.validatePermissionCard(ask?.permission);
      const record = shared.permissions.get(card.requestId);
      if (!record || record.messageId !== request?.messageId) throw Error('permission_missing');
      const claimed = shared.permissions.claim({
        requestId: card.requestId, messageId: request.messageId, schemaVersion: card.schemaVersion,
        decision: value, digest: card.digest, targetVersion: card.targetVersion, source: card.source, nowMs,
      });
      return {
        requestId: claimed.requestId, claimedAt: claimed.claimedAt, action: claimed.action,
        params: claimed.params, digest: claimed.digest, targetVersion: claimed.targetVersion,
        allow: claimed.decision === 'allow',
      };
    },
  };

  function runFor(round, sessionId, input) {
    const model = resolveModelFor(sessionId);
    return {
      id: round.runId, role: 'task', recovery: false, read: false, model, worker: null,
      source: { kind: 'task', sessionId, runId: round.runId, userMessageId: 'fixture-user' },
      currentPermission: () => 'default', permissionMode: round.permissionMode,
      ...(round.systemPrompt ? { system: round.systemPrompt } : {}),
      ...(round.permission ? {
        permission: { ...round.permission, claimedAt: shared.permissions.get(round.permission.requestId)?.claimedAt },
      } : {}),
      quote: undefined, file: null, widgetsEnabled: () => false, requireBrowserSkill: false,
    };
  }

  function resolveModelFor() {
    return { providerId: 'native', modelId: 'work', apiFormat: 'anthropic-messages',
      effort: 'high', contextWindow: 200000, maxTokens: 4096 };
  }

  function checkClaim(grant) {
    const row = shared.permissions.get(grant.requestId);
    if (!row || row.status !== 'claimed' || row.decision !== 'allow' ||
        row.digest !== grant.digest || row.action !== grant.action ||
        (row.targetVersion ?? null) !== (grant.targetVersion ?? null)) throw Error('permission_closed');
    return nowFn() < row.expiresAt;
  }

  async function defaultSubmit({ input, submission, sessionId, turnId }) {
    const sch = scheduler;
    if (world.hold.has(sessionId)) return;
    if (world.executionGate) await world.executionGate;
    const round = sch.roundFor(sessionId);
    if (!round.permission) {
      const ask = askCards.get(sessionId) ?? null;
      if (execute) {
        // First round: report the scripted permission ask through the real
        // scheduler noteRun/noteReply path. Card fields stay host-validated.
        if (ask) {
          sch.noteRun(sessionId, { ask, fileIds: [] });
          sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']);
        }
      }
      submission.resolveOutcome('completed');
      return;
    }
    const requestId = round.permission.requestId;
    const run = runFor(round, sessionId, input);
    if (!execute) { submission.resolveOutcome('completed'); return; }
    const outcomes = [];
    try {
      await shared.storeContext.run(requestId, async () => {
        await mods.actions.coordinate(run, {
          client: scriptedClient([textEvents('已处理')]),
          input: [{ role: 'user', content: input.message.content }],
          check() {}, files: { store: shared.store },
          checkClaim,
          onPermissionOutcome(id, outcome, result) {
            outcomes.push({ requestId: id, outcome, at: nowFn() });
            world.records.push({ requestId: id, outcome, at: nowFn(), sessionId });
            if (!shared.permissions.finish(id, outcome, result, nowFn())) throw Error('permission_outcome_not_recorded');
          },
        }, () => {});
      });
      submission.resolveOutcome('completed');
    } catch (error) {
      const outcome = outcomes.at(-1)?.outcome ?? null;
      world.records.push({ requestId, error: error?.message ?? String(error), outcome, at: nowFn(), sessionId });
      sch.noteRun(sessionId, {
        failure: outcome === 'queue_expired' ? 'permission_expired' : (error?.message ?? 'bunny_task_failed'),
        permissionResultOutcome: outcome ?? undefined,
      });
      submission.resolveOutcome('failed');
    }
  }

  const world = {
    db: shared.db, permissions: shared.permissions, store: shared.store, clock,
    assignments, views, calls, submissions, records: [], addTask, sch: null, hold: new Set(), executionGate: null,
    clone, persist,
    pushRecord(record) { this.records.push(record); },
    setSubmitHandler(fn) { submitHandler = fn; },
    setAbortBehavior(fn) { abortBehavior = fn; },
    setCancelQueuedBehavior(fn) { cancelQueuedBehavior = fn; },
    seedCard(sessionId, permission) { askCards.set(sessionId, askFor(permission)); return askCards.get(sessionId); },
    get assignmentState() { return Object.fromEntries(assignments); },
    async makeScheduler(options = {}) {
      if (!eventStore) eventStore = mods.events.createBunnyTaskEventStore({ rawDb: shared.db, now: nowFn });
      const sch = mods.scheduler.createBunnyTaskScheduler({
        mainSessionId: 'root', rawDb: shared.db, tasks, repo, ingress, executor,
        resolveModel: session => resolveModelFor(session),
        systemPrompt: ({ session }) => 'TASK SYSTEM ' + session.sessionId,
        permissionMode,
        now: nowFn,
        recoverDispatch: options.recoverDispatch,
        turnStatus: options.turnStatus,
        events: eventStore,
        onTaskEnded: options.onTaskEnded,
        concurrency: options.concurrency ?? concurrency,
        releaseInput: options.releaseInput,
        createPermission: ports.createPermission,
        claimPermission: ports.claimPermission,
        readPermission: id => shared.permissions.get(id),
        createId: options.createId,
      });
      scheduler = sch;
      world.sch = sch;
      // The default handler is installed lazily so callers may override it.
      if (!submitHandler) submitHandler = defaultSubmit;
      return sch;
    },
    finish(submission, status = 'completed', meta = {}) {
      const sch = scheduler;
      if (meta.ask !== undefined || meta.replyIds !== undefined || meta.permissionOutcome !== undefined ||
          meta.permissionResultOutcome !== undefined || meta.failure !== undefined) {
        sch?.noteRun(submission.sessionId, {
          ask: meta.ask,
          fileIds: meta.ask ? ['file-1'] : [],
          ...(meta.failure ? { failure: meta.failure } : {}),
          ...(meta.permissionOutcome !== undefined ? { permissionOutcome: meta.permissionOutcome } : {}),
          ...(meta.permissionResultOutcome !== undefined ? { permissionResultOutcome: meta.permissionResultOutcome } : {}),
        });
        if (meta.replyIds !== undefined || meta.ask) {
          sch?.noteReply(submission.sessionId, submission.turnId, meta.replyIds ?? ['assistant-' + submission.turnId + '-0']);
        }
      }
      return submission.resolveOutcome(status);
    },
  };
  world.submissions = submissions;
  world.ports = ports;
  world.ingress = ingress;
  world.repo = repo;
  world.tasks = tasks;
  world.executor = executor;
  world.realSubmit = defaultSubmit;
  return world;
}
