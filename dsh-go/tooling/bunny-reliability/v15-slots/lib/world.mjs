// SPDX-License-Identifier: AGPL-3.0-only
// V15 task-slot QA fixture. Uses the real product scheduler and workbench
// modules from --root; ingress, executor and the host permission port are
// synthetic doubles with deterministic barriers and a virtual clock.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export async function loadProduct(root) {
  const importAt = rel => import(pathToFileURL(path.join(root, rel)).href);
  const scheduler = await importAt('dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs');
  const workbench = await importAt('dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs');
  const events = await importAt('dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs');
  return { ...scheduler, ...workbench, ...events };
}

export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function permissionDigest(action, params) {
  return createHash('sha256')
    .update(action + ':' + JSON.stringify(canonical(params ?? {})))
    .digest('hex');
}

export function askCard(createdAt, options = {}) {
  const card = {
    steps: [{
      question: '请选择继续方式？', multiple: false,
      options: [{ label: '甲', description: '' }, { label: '乙', description: '' }],
    }],
    createdAt, status: 'pending',
  };
  if (Object.prototype.hasOwnProperty.call(options, 'blocking')) card.blocking = options.blocking;
  return card;
}

export function permissionAsk({
  sessionId = 'task-a', sourceKind = 'task', childSessionId,
  requestId, createdAt, expiresAt, now = 1000,
  action = 'deliver_file', params = { name: 'report.md', content: 'synthetic' },
} = {}) {
  const created = createdAt ?? now;
  const exp = expiresAt ?? created + 60_000;
  const id = requestId ?? ('perm_' + createHash('sha256')
    .update(sessionId + ':' + sourceKind + ':' + created).digest('hex').slice(0, 24));
  const targetVersion = 'b'.repeat(64);
  const source = sourceKind === 'task'
    ? { kind: 'task', sessionId }
    : { kind: sourceKind, sessionId: childSessionId ?? 'child-1', parentSessionId: sessionId };
  return {
    steps: [{
      question: '允许该操作？', multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt: created, expiresAt: exp, status: 'pending',
    permission: {
      schemaVersion: 1, requestId: id, action, params, risk: 'high',
      digest: permissionDigest(action, params), targetVersion,
      createdAt: created, expiresAt: exp, source,
    },
  };
}

// Host permission port double matching the real bunny-permissions contract
// used by bunny-preview: source identity, one claim, exact digest and expiry.
export class PermissionHost {
  constructor() { this.rows = new Map(); }
  create({ messageId, permission, nowMs }) {
    if (!permission || typeof permission !== 'object') throw Error('permission_card_invalid');
    if (!/^perm_[A-Za-z0-9-]{8,64}$/.test(permission.requestId || '')) throw Error('permission_card_invalid');
    if (typeof messageId !== 'string' || !messageId.trim()) throw Error('permission_message_invalid');
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    if (permission.expiresAt !== permission.createdAt + 60_000) throw Error('permission_card_invalid');
    if (permission.digest !== permissionDigest(permission.action, permission.params)) {
      throw Error('permission_card_invalid');
    }
    if (!permission.source || typeof permission.source.kind !== 'string' ||
        typeof permission.source.sessionId !== 'string') throw Error('permission_card_invalid');
    const existing = this.rows.get(permission.requestId);
    if (existing) {
      if (existing.messageId === messageId && existing.action === permission.action &&
          existing.digest === permission.digest && existing.targetVersion === permission.targetVersion &&
          existing.createdAt === permission.createdAt && existing.expiresAt === permission.expiresAt &&
          JSON.stringify(existing.source) === JSON.stringify(permission.source)) return clone(existing);
      throw Error('permission_duplicate_conflict');
    }
    const record = {
      requestId: permission.requestId, messageId, schemaVersion: permission.schemaVersion,
      source: clone(permission.source), action: permission.action, params: clone(permission.params),
      digest: permission.digest, targetVersion: permission.targetVersion ?? null,
      risk: permission.risk, createdAt: permission.createdAt, expiresAt: permission.expiresAt,
      status: 'pending', decision: null, decisionAt: null, claimedAt: null, outcome: null,
    };
    this.rows.set(record.requestId, record);
    return clone(record);
  }
  claim({ request, ask, decision, nowMs }) {
    const card = ask?.permission;
    const record = this.rows.get(card?.requestId);
    if (!record) throw Error('permission_missing');
    if (record.messageId !== request?.messageId) throw Error('permission_message_mismatch');
    if (record.action !== card.action || record.digest !== card.digest) throw Error('permission_digest_mismatch');
    if (JSON.stringify(record.source) !== JSON.stringify(card.source)) throw Error('permission_source_mismatch');
    if (record.status !== 'pending') throw Error('permission_closed');
    if (nowMs >= record.expiresAt) {
      record.status = 'completed'; record.outcome = 'expired';
      throw Error('permission_expired');
    }
    record.decision = decision;
    record.decisionAt = nowMs;
    if (decision === 'allow') {
      record.status = 'claimed'; record.claimedAt = nowMs; record.outcome = null;
    } else {
      record.status = 'completed'; record.outcome = 'denied';
    }
    return {
      requestId: record.requestId, claimedAt: record.claimedAt, action: record.action,
      params: clone(record.params), digest: record.digest,
      targetVersion: record.targetVersion, allow: decision === 'allow',
    };
  }
  get(requestId) {
    const record = this.rows.get(requestId);
    return record ? clone(record) : null;
  }
  recoverInterrupted(nowMs) {
    let changed = 0;
    for (const record of this.rows.values()) {
      if (record.status !== 'claimed') continue;
      record.status = 'completed'; record.outcome = 'needs_review'; record.completedAt = nowMs;
      changed += 1;
    }
    return changed;
  }
}

export async function flush() {
  await new Promise(resolve => setImmediate(resolve));
  await Promise.resolve();
}

export async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) await flush();
}

export async function waitFor(check, label = 'condition', attempts = 800) {
  for (let i = 0; i < attempts; i++) {
    if (await check()) return true;
    await flush();
  }
  throw Error('timed out waiting for ' + label);
}

export async function expectReject(promise, pattern) {
  try {
    await promise;
    return { rejected: false, actual: 'resolved' };
  } catch (error) {
    const code = error?.code ?? error?.message ?? String(error);
    const text = String(code);
    const ok = pattern instanceof RegExp ? pattern.test(text) : text === pattern;
    return { rejected: true, ok, actual: text };
  }
}

export class World {
  constructor(mod) {
    this.mod = mod;
    this.rawDb = new DatabaseSync(':memory:');
    this.clock = 1000;
    this.ids = 0;
    this.createdAtHost = Date.now();
    this.assignments = new Map();
    this.views = new Map();
    this.processes = [];
    this.timeline = [];
    this.permissions = new PermissionHost();
    this.eventStore = mod.createBunnyTaskEventStore
      ? mod.createBunnyTaskEventStore({ rawDb: this.rawDb, now: () => this.clock }) : undefined;

    const world = this;
    this.repo = {
      async get(sessionId) { return clone(world.assignments.get(sessionId)); },
      async list() {
        return [...world.assignments].map(([sessionId, assignment]) => ({
          sessionId, assignment: clone(assignment),
        })).filter(({ sessionId }) => world.views.has(sessionId));
      },
      async clearPendingStart(sessionId, note) {
        world.clearPendingStartCalls.push({ sessionId, note: clone(note), at: world.clock });
        const current = world.assignments.get(sessionId);
        if (!current) return undefined;
        const { pendingStart, ...rest } = current;
        world.assignments.set(sessionId, rest);
        return clone(rest);
      },
      async close(sessionId, completion) {
        world.closeCalls.push({ sessionId, completion: clone(completion), at: world.clock });
        const current = world.assignments.get(sessionId);
        if (!current) throw Error('missing');
        const { pendingStart, ...rest } = current;
        const saved = { ...rest, completion: clone(completion) };
        world.assignments.set(sessionId, saved);
        return clone(saved);
      },
      async reopen(sessionId, startedAt) {
        world.reopenCalls.push({ sessionId, startedAt, at: world.clock });
        const current = world.assignments.get(sessionId);
        if (!current) return false;
        if (!current.completion || current.completion.state !== 'completed' ||
            current.completion.at > startedAt) return false;
        const { completion, ...rest } = current;
        world.assignments.set(sessionId, rest);
        return true;
      },
      async appendEvent(sessionId, event) {
        world.appendEventCalls.push({ sessionId, event: clone(event), at: world.clock });
        return true;
      },
    };
    this.clearPendingStartCalls = [];
    this.closeCalls = [];
    this.reopenCalls = [];
    this.appendEventCalls = [];

    this.tasks = {
      async listTasks({ callerSessionId } = {}) {
        if (callerSessionId !== undefined && callerSessionId !== 'root') throw Error('invalid_caller');
        return [...world.views.values()].map(view => ({
          ...clone(view), assignment: clone(world.assignments.get(view.sessionId)),
        })).filter(view => view.assignment);
      },
      async getTask({ callerSessionId, sessionId } = {}) {
        if (callerSessionId !== undefined && callerSessionId !== 'root') throw Error('invalid_caller');
        if (!world.views.has(sessionId) || !world.assignments.has(sessionId)) return undefined;
        return {
          ...clone(world.views.get(sessionId)), assignment: clone(world.assignments.get(sessionId)),
        };
      },
    };
  }

  get now() { return this.clock; }
  advance(ms) { this.clock += ms; }
  setClock(value) { this.clock = value; }

  addTask(sessionId, { queuedAt, content, completion } = {}) {
    const assignment = {
      assignerSessionId: 'root', assignerAgentName: 'bunny', assignerWasRoot: true,
      reportBack: true, assignedAt: queuedAt ?? this.clock, via: 'create', depth: 1,
      requestId: 'req-' + sessionId, requestAssignerSessionId: 'root',
      goal: content ?? ('完成任务 ' + sessionId), doneWhen: ['给出结果'],
      userWords: '用户原话 ' + sessionId,
      ...(completion ? { completion } : {
        pendingStart: { content: content ?? ('完成任务 ' + sessionId), queuedAt: queuedAt ?? this.clock },
      }),
    };
    this.assignments.set(sessionId, assignment);
    this.views.set(sessionId, {
      sessionId, title: '任务 ' + sessionId,
      session: {
        sessionId, agentName: 'bunny', sessionType: 'branch', sessionKind: 'conversation',
        visibility: 'hidden', purpose: 'bunny-assignment:root',
        effectiveModel: 'native/work', effectiveModelThinking: { effort: 'high' },
        effectiveModelContextWindow: 200000, effectiveModelMaxOutputTokens: 4096,
      },
      space: { id: 'space-1', name: '内部空间' },
      worklineId: 'space-1',
      model: { providerId: 'native', modelId: 'work', available: true },
    });
    return assignment;
  }

  createProcess(name, options = {}) {
    const world = this;
    const proc = {
      name, scheduler: undefined, submissions: [], stages: [], releases: [],
      aborts: [], cancelQueued: [], doubleRuns: [], overLimit: [],
      maxInFlight: 0, maxActivePerSession: 0, capacityFn: null,
    };
    const concurrencyOption = options.concurrency ?? 1;
    const concurrencyFn = typeof concurrencyOption === 'function'
      ? concurrencyOption : () => concurrencyOption;
    proc.capacityFn = concurrencyFn;
    proc.capacity = () => {
      const value = concurrencyFn();
      if (value === 0) return Infinity;
      return Number.isInteger(value) && value >= 1 && value <= 4 ? value : 1;
    };
    proc.activeCount = () => proc.submissions.filter(item => !item.done).length;
    proc.live = () => proc.submissions.filter(item => !item.done);
    proc.liveFor = sessionId => proc.submissions.filter(item => !item.done && item.sessionId === sessionId);
    proc.countFor = sessionId => proc.submissions.filter(item => item.sessionId === sessionId);
    proc.turnFor = sessionId => proc.liveFor(sessionId)[0];
    proc.observeInFlight = trigger => {
      const active = proc.activeCount();
      proc.maxInFlight = Math.max(proc.maxInFlight, active);
      const perSession = new Map();
      for (const item of proc.live()) {
        perSession.set(item.sessionId, (perSession.get(item.sessionId) ?? 0) + 1);
      }
      for (const count of perSession.values()) proc.maxActivePerSession = Math.max(proc.maxActivePerSession, count);
      if (active > proc.capacity()) {
        proc.overLimit.push({ trigger, active, capacity: proc.capacity(), at: world.clock });
      }
    };

    let ids = 0;
    const ingress = {
      async submit(input) {
        const sessionId = input.sessionId;
        const already = proc.liveFor(sessionId).length;
        if (already) proc.doubleRuns.push({ sessionId, at: world.clock, existing: already });
        const turnId = name + '-turn-' + (++ids);
        const itemId = name + '-item-' + ids;
        let resolve;
        let reject;
        const completion = new Promise((res, rej) => { resolve = res; reject = rej; });
        const sub = {
          process: name, sessionId, turnId, itemId, clientRequestId: input.clientRequestId,
          content: input.message.content, source: input.source, done: false,
          resolve, reject, completion,
        };
        proc.submissions.push(sub);
        proc.observeInFlight('submit');
        sub.resolveOutcome = (status = 'completed', messages = []) => {
          if (sub.done) return false;
          sub.done = true;
          sub.resolve({ turnId, status, messages });
          return true;
        };
        return {
          turnId, mode: 'queued',
          queue: { itemId, position: 1, ahead: 0 },
          completion,
        };
      },
      async abort(sessionId, reason, turnId) {
        proc.aborts.push({ sessionId, reason, turnId, at: world.clock });
        const sub = proc.submissions.find(item => item.turnId === turnId && !item.done);
        if (!sub) return false;
        sub.resolveOutcome('aborted', []);
        return true;
      },
      async cancelQueued(sessionId, itemId) {
        proc.cancelQueued.push({ sessionId, itemId, at: world.clock });
        const sub = proc.submissions.find(item => item.itemId === itemId && !item.done);
        if (!sub || sub.sessionId !== sessionId) return undefined;
        sub.resolveOutcome('aborted', []);
        return { itemId, sessionId, status: 'cancelled' };
      },
    };
    const staged = new Map();
    const executor = {
      stage(input) {
        if (staged.has(input.requestId)) throw Error('bunny_submission_unavailable');
        staged.set(input.requestId, input);
        proc.stages.push(clone(input));
        let released = false;
        return () => {
          if (released) return;
          released = true;
          staged.delete(input.requestId);
          proc.releases.push(input.requestId);
        };
      },
    };

    proc.finish = (sub, status = 'completed', extra = {}) => {
      const { ask, replyIds } = extra;
      if (ask !== undefined || replyIds !== undefined) {
        proc.scheduler.noteRun(sub.sessionId, { ask, fileIds: ask ? ['file-1'] : [] });
        proc.scheduler.noteReply(sub.sessionId, sub.turnId,
          replyIds ?? ['assistant-' + sub.turnId + '-0']);
      }
      return sub.resolveOutcome(status);
    };

    proc.scheduler = this.mod.createBunnyTaskScheduler({
      mainSessionId: 'root', rawDb: world.rawDb, tasks: world.tasks, repo: world.repo,
      ingress, executor,
      resolveModel(session) {
        if (options.modelUnavailable?.has?.(session?.sessionId)) throw Error('bunny_model_unavailable');
        return {
          providerId: 'native', modelId: 'work', apiFormat: 'anthropic-messages',
          effort: 'high', contextWindow: 200000, maxTokens: 4096,
        };
      },
      systemPrompt: ({ session }) => 'TASK SYSTEM ' + session.sessionId,
      permissionMode: () => options.permissionMode ?? 'default',
      now: () => world.clock,
      recoverDispatch: options.recoverDispatch,
      resumeReadOnly: options.resumeReadOnly,
      validPeerWake: options.validPeerWake,
      turnStatus: options.turnStatus,
      events: world.eventStore,
      onTaskEnded: options.onTaskEnded,
      concurrency: concurrencyFn,
      createPermission: args => world.permissions.create(args),
      claimPermission: args => world.permissions.claim(args),
      readPermission: id => world.permissions.get(id),
    });
    this.processes.push(proc);
    return proc;
  }

  async snapshot(proc, label, extra = {}) {
    const views = await proc.scheduler.listTasks();
    const states = Object.fromEntries(views.map(view => [view.sessionId, view.state]));
    const counts = {};
    for (const state of Object.values(states)) counts[state] = (counts[state] ?? 0) + 1;
    const record = {
      label, process: proc.name,
      virtualMs: this.clock,
      hostMs: Date.now() - this.createdAtHost,
      inFlight: proc.activeCount(),
      maxInFlight: proc.maxInFlight,
      activeSessions: proc.live().map(item => item.sessionId),
      overLimitEvents: proc.overLimit.length,
      doubleRunEvents: proc.doubleRuns.length,
      states, counts, ...extra,
    };
    this.timeline.push(record);
    return record;
  }

  eventsFor(sessionId, limit = 80) {
    if (!this.eventStore?.list) return [];
    try {
      return this.eventStore.list(sessionId, { limit }).events.map(event => ({
        type: event.type, roundId: event.roundId, at: event.createdAtMs,
        state: event.payload?.state, status: event.payload?.status,
        requestId: event.payload?.requestId, kind: event.payload?.kind,
      }));
    } catch { return []; }
  }
}
