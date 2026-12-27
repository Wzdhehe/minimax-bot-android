// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic lifecycle world built from the REAL mobile product modules:
// bunny-permissions, bunny-preview (send controller, approval queue, ask
// store), bunny-actions (digest/TTL), bunny-runtime-diagnostics,
// bunny-dispatch-receipts, bunny-browser, bunny-task-events, bunny-notes,
// bunny-briefs, bunny-schedules and the V3 scheduler world (real
// bunny-task-scheduler). Test doubles are limited to model/network/ingress
// boundaries and never re-implement product algorithms.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { createPreviewSendController, createApprovalQueue, createPreviewAskStore } from '../../../../tooling/android-node-probe/bunny-preview.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { runtimeDiagnostics } from '../../../../tooling/android-node-probe/bunny-runtime-diagnostics.mjs';
import { browserPolicy } from '../../../../tooling/android-node-probe/bunny-browser.mjs';
import { dispatchReceipts } from '../../../../tooling/android-node-probe/bunny-dispatch-receipts.mjs';
import { createBunnyTaskEventStore } from '../../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { createBunnyNotes } from '../../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createBriefs } from '../../../../runtime/minimax-bot-host/bunny-briefs.mjs';
import { createSchedules } from '../../../../runtime/minimax-bot-host/bunny-schedules.mjs';
import { createWorld } from '../../v3/tests/_scheduler-world.mjs';
import { flush, sleep } from './env.mjs';

export const BASE = 1_800_000_000_000;
export const MODEL = Object.freeze({ providerId: 'synthetic', modelId: 'synthetic-main', apiFormat: 'anthropic-messages',
  efforts: ['low', 'medium', 'high'], contextWindow: 200000, maxTokens: 4096 });

export function makePermissionAsk(createdAt, { requestId = 'perm_' + randomUUID(), action = 'move_deliverable',
  params = { id: 'f1', folder: 'Trash' }, source = { kind: 'main', sessionId: 'main-1' },
  risk = 'high', targetVersion = null, expiresAt } = {}) {
  const exp = expiresAt ?? createdAt + PERMISSION_TTL_MS;
  return {
    steps: [{ question: 'Bunny 请求执行操作。是否允许？', multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }] }],
    createdAt, expiresAt: exp, status: 'pending',
    permission: { schemaVersion: 1, requestId, action, params, risk,
      digest: permissionDigest(action, params), targetVersion, createdAt, expiresAt: exp, source },
  };
}

export function makeAsk({ createdAt, question = '请选择？' } = {}) {
  return { steps: [{ question, multiple: false, options: [{ label: '甲', description: '' }, { label: '乙', description: '' }] }],
    createdAt, status: 'pending' };
}

export function decisionBody(askId, ask, decision = 'allow', text) {
  const p = ask.permission;
  return { text: text ?? (decision === 'allow' ? '允许' : '拒绝'), askId,
    permission: { schemaVersion: 1, requestId: p.requestId, decision, digest: p.digest, targetVersion: p.targetVersion } };
}

// One lifecycle world mirroring the preview wiring (bunny-preview.mjs:1759-1800).
export function createLifecycleWorld({ db = new DatabaseSync(':memory:'), now, askTimeoutMs, selection, approvalEpoch } = {}) {
  const clock = makeClock(BASE);
  const time = { now: now ?? clock };
  const permissions = createPermissionStore({ db, now: () => time.now() });
  const askStrings = new Map();
  const askStore = createPreviewAskStore({
    read: id => askStrings.get(id) ?? null,
    write: (id, value) => { askStrings.set(id, value); },
    now: () => time.now(),
    ...(askTimeoutMs ? { timeoutMs: askTimeoutMs } : {}),
  });
  let mode = 'default';
  let closed = false;
  let current = null;
  const approvals = createApprovalQueue(() => Boolean(current || closed));
  const submissions = [];
  const started = [];
  const finished = [];
  const events = [];
  let turnSeq = 0;
  let runSeq = 0;

  const controller = createPreviewSendController({
    now: () => time.now(),
    meta: askStore.meta,
    patch: askStore.patch,
    selection: selection ?? (async role => role === 'assistant' ? MODEL : null),
    approvalEpoch: approvalEpoch ?? (() => 0),
    permissionMode: () => mode,
    attachments: { get() { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => ({ kind: 'main', sessionId: 'main-1' }),
    submitText: async (text, id) => {
      const rec = { id, text, turnId: 'turn-' + (++turnSeq), done: false };
      rec.completion = new Promise(resolve => { rec.resolve = resolve; });
      rec.stop = async () => { rec.stopCalls = (rec.stopCalls ?? 0) + 1; return 'accepted'; };
      submissions.push(rec);
      return rec;
    },
    onStart(run) { current = run; started.push(run); events.push({ kind: 'start', id: run.id, at: time.now() }); },
    onFinish(run, status) {
      finished.push({ id: run.id, status, at: time.now() });
      if (current === run) current = undefined;
      if (closed || run.stopRequested || status === 'stopped' || status === 'cancelled') approvals.cancel();
      else approvals.advance();
    },
    scheduleApproval: job => (current?.stopRequested || closed ? job.cancel() : approvals.schedule(job)),
    createId: () => 'run-' + (++runSeq),
  });

  return {
    db, time, permissions, askStore, approvals, controller, submissions, started, finished, events,
    get current() { return current; },
    get closed() { return closed; },
    setClosed(v) { closed = v; if (v) approvals.cancel(); },
    setMode(v) { mode = v; },
    advance(ms) { clock.advance(ms); },
    // Test-fixture history only (never product state). Long-running callers
    // call trim() so harness bookkeeping cannot masquerade as a leak.
    trim(keep = 4) {
      for (const arr of [submissions, started, finished, events]) if (arr.length > keep) arr.splice(0, arr.length - keep);
    },
    putAsk(id, ask) { askStore.save(id, { ask }); },
    seedPermission(id, ask) { askStore.save(id, { ask }); permissions.create({ messageId: id, permission: ask.permission, nowMs: time.now() }); },
    async send(body) {
      try { const value = await controller(body); return { ok: true, value }; }
      catch (error) { return { ok: false, error: error?.message ?? String(error) }; }
    },
    complete(id, status = 'completed') {
      const rec = submissions.find(item => item.id === id && !item.done);
      if (!rec) return false;
      rec.done = true;
      rec.resolve({ status });
      return true;
    },
    async completeAndSettle(id, status = 'completed') {
      this.complete(id, status);
      for (let i = 0; i < 50; i++) {
        await flush();
        if (finished.some(f => f.id === id)) return true;
      }
      return false;
    },
  };
}

// Deterministic clock wrapper so advance() works with a plain function.
export function makeClock(start = BASE) {
  let value = start;
  const fn = () => value;
  fn.set = v => { value = v; };
  fn.advance = ms => { value += ms; };
  fn.peek = () => value;
  return fn;
}

export function createDiagnosticsHarness(clock) {
  const diag = runtimeDiagnostics(clock);
  return {
    diag,
    turn({ role = 'assistant', permissionMode = 'default', permission, tools = [], model = { events: 1, error }, status = 'completed' } = {}) {
      const turn = diag.begin({ role, permissionMode, ...(permission ? { permission } : {}) });
      if (tools.length || model) {
        const m = turn.model();
        for (let i = 0; i < model.events; i++) m.event({ type: 'text', i });
        if (model.error) m.finish(model.error); else m.finish();
        for (let i = 0; i < tools.length; i++) {
          const t = tools[i];
          turn.tool({ phase: 'started', name: t.name ?? 'browser', sequence: i });
          turn.tool({ phase: 'finished', name: t.name ?? 'browser', sequence: i, status: t.status ?? 'executed',
            ...(t.result !== undefined ? { result: t.result } : {}) });
        }
      }
      turn.finish(status, status === 'failed' ? (permission && permission.error) : undefined);
      return turn;
    },
  };
}

export { runtimeDiagnostics, browserPolicy, dispatchReceipts, createBunnyTaskEventStore, createBunnyNotes, createBriefs, createSchedules, createWorld, DatabaseSync, flush, sleep };
export const BASECLOCK = BASE;
