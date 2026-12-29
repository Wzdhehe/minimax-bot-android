// SPDX-License-Identifier: AGPL-3.0-only
// Independent task scheduling for the mobile Bunny runtime. The official
// Assignment repository stays the source of task identity and round facts;
// this module owns the mobile execution state, bounded session slots and durable
// wait requests; completion reports are delivered through an injected callback
// so task state transitions never depend on main-chat message writes.
import { createHash, randomUUID } from 'node:crypto';
import { projectAskCard, TASK_EVENT_TYPES } from './bunny-task-events.mjs';

const failure = code => Object.assign(new Error(code), { code });

const isPlainObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const nonEmptyText = value => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function cleanText(value, max) {
  if (!nonEmptyText(value)) throw failure('bunny_task_invalid');
  const trimmed = value.trim();
  if (trimmed.length > max) throw failure('bunny_task_invalid');
  return trimmed;
}

function cleanRequestId(value) {
  if (!nonEmptyText(value) || value.trim().length > 64 || !/^[A-Za-z0-9_-]+$/.test(value.trim())) {
    throw failure('bunny_task_invalid');
  }
  return value.trim();
}

export const TASK_RUNTIME_TABLE = 'bunny_task_runtime';
export const TASK_INPUTS_TABLE = 'bunny_task_inputs';
export const TASK_REQUESTS_TABLE = 'bunny_task_requests';

export const TASK_STATES = Object.freeze({
  queued: 'queued',
  running: 'running',
  waitingApproval: 'waiting_approval',
  waitingAnswer: 'waiting_answer',
  completed: 'completed',
  failed: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
});

export const TASK_INPUT_KINDS = Object.freeze({
  append: 'append',
  answer: 'answer',
  permission: 'permission',
});

export const TASK_INPUT_STATES = Object.freeze({
  pending: 'pending',
  held: 'held',
  submitting: 'submitting',
  submitted: 'submitted',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
});

export const TASK_REQUEST_KINDS = Object.freeze({ ask: 'ask', permission: 'permission' });

export const TASK_REQUEST_STATUSES = Object.freeze({
  pending: 'pending',
  answered: 'answered',
  skipped: 'skipped',
  expired: 'expired',
  cancelled: 'cancelled',
});

export const TASK_LIMITS = Object.freeze({
  text: 16000,
  answer: 16000,
  requestId: 128,
  pendingInputs: 32,
  askTimeoutMs: 60_000,
});

const WAITING_STATES = new Set([TASK_STATES.waitingApproval, TASK_STATES.waitingAnswer]);
const TERMINAL_INPUT_STATES = new Set([TASK_INPUT_STATES.done, TASK_INPUT_STATES.failed, TASK_INPUT_STATES.cancelled]);
const API_FORMATS = new Set(['anthropic-messages', 'openai-completions', 'openai-responses', 'google-generative-ai']);

const RUNTIME_DDL = `CREATE TABLE IF NOT EXISTS ${TASK_RUNTIME_TABLE} (
  session_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  error TEXT,
  turn_id TEXT,
  request_id TEXT,
  input_id INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
)`;

const INPUTS_DDL = `CREATE TABLE IF NOT EXISTS ${TASK_INPUTS_TABLE} (
  input_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  request_ref TEXT,
  permission_json TEXT,
  state TEXT NOT NULL,
  queue_request_id TEXT NOT NULL,
  queue_item_id TEXT,
  turn_id TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(session_id, queue_request_id)
)`;

const REQUESTS_DDL = `CREATE TABLE IF NOT EXISTS ${TASK_REQUESTS_TABLE} (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER,
  resolved_at_ms INTEGER,
  answer TEXT,
  decision TEXT,
  outcome TEXT,
  version INTEGER NOT NULL DEFAULT 1
)`;

function queueKey(prefix, ...parts) {
  const digest = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 48);
  return `${prefix}-${digest}`;
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createStore(rawDb, now) {
  if (!rawDb || typeof rawDb.exec !== 'function' || typeof rawDb.prepare !== 'function') {
    throw failure('bunny_task_unavailable');
  }
  try {
    rawDb.exec(RUNTIME_DDL);
    rawDb.exec(`CREATE INDEX IF NOT EXISTS ${TASK_RUNTIME_TABLE}_inbox ON ${TASK_RUNTIME_TABLE} (state, session_id)`);
    rawDb.exec(INPUTS_DDL);
    rawDb.exec(`CREATE TABLE IF NOT EXISTS bunny_task_input_extras (
      input_id INTEGER PRIMARY KEY REFERENCES ${TASK_INPUTS_TABLE}(input_id) ON DELETE CASCADE,
      payload TEXT NOT NULL)`);
    rawDb.exec(`CREATE INDEX IF NOT EXISTS ${TASK_INPUTS_TABLE}_pending ON ${TASK_INPUTS_TABLE} (session_id, state)`);
    rawDb.exec(`CREATE TABLE IF NOT EXISTS bunny_task_order (
      input_id INTEGER PRIMARY KEY REFERENCES ${TASK_INPUTS_TABLE}(input_id) ON DELETE CASCADE,
      position INTEGER NOT NULL)`);
    rawDb.exec(REQUESTS_DDL);
    rawDb.exec(`CREATE INDEX IF NOT EXISTS ${TASK_REQUESTS_TABLE}_expiry ON ${TASK_REQUESTS_TABLE} (status, expires_at_ms)`);
    rawDb.exec(`CREATE INDEX IF NOT EXISTS ${TASK_REQUESTS_TABLE}_pending ON ${TASK_REQUESTS_TABLE} (session_id, status)`);
  } catch {
    throw failure('bunny_task_unavailable');
  }

  const selectRuntime = rawDb.prepare(`SELECT * FROM ${TASK_RUNTIME_TABLE} WHERE session_id = ?`);
  const insertRuntime = rawDb.prepare(`INSERT INTO ${TASK_RUNTIME_TABLE}
    (session_id, state, error, turn_id, request_id, input_id, created_at_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const upsertRuntime = rawDb.prepare(`INSERT INTO ${TASK_RUNTIME_TABLE}
    (session_id, state, error, turn_id, request_id, input_id, created_at_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      state = excluded.state, error = excluded.error, turn_id = excluded.turn_id,
      request_id = excluded.request_id, input_id = excluded.input_id,
      updated_at_ms = excluded.updated_at_ms`);
  const listRunningRuntime = rawDb.prepare(`SELECT * FROM ${TASK_RUNTIME_TABLE} WHERE state = ?`);
  const listWaitingRuntime = rawDb.prepare(`SELECT * FROM ${TASK_RUNTIME_TABLE} WHERE state IN (?, ?)`);

  const selectInput = rawDb.prepare(`SELECT * FROM ${TASK_INPUTS_TABLE} WHERE input_id = ?`);
  const selectInputByQueue = rawDb.prepare(`SELECT * FROM ${TASK_INPUTS_TABLE} WHERE session_id = ? AND queue_request_id = ?`);
  const insertInput = rawDb.prepare(`INSERT INTO ${TASK_INPUTS_TABLE}
    (session_id, kind, content, request_ref, permission_json, state, queue_request_id, queue_item_id, turn_id, created_at_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const listPendingInputs = rawDb.prepare(`SELECT * FROM ${TASK_INPUTS_TABLE}
    WHERE session_id = ? AND state IN (?, ?)
    ORDER BY CASE kind WHEN 'answer' THEN 0 WHEN 'permission' THEN 0 ELSE 1 END,
      COALESCE((SELECT position FROM bunny_task_order WHERE input_id=${TASK_INPUTS_TABLE}.input_id), input_id), input_id`);
  const held = rawDb.prepare(`SELECT * FROM ${TASK_INPUTS_TABLE}
    WHERE session_id=? AND state='held' ORDER BY input_id`);
  const countPendingInputs = rawDb.prepare(`SELECT COUNT(*) AS total FROM ${TASK_INPUTS_TABLE}
    WHERE session_id = ? AND state IN (?, ?)`);
  const updateInputState = rawDb.prepare(`UPDATE ${TASK_INPUTS_TABLE}
    SET state = ?, queue_item_id = COALESCE(?, queue_item_id), turn_id = COALESCE(?, turn_id), updated_at_ms = ?
    WHERE input_id = ?`);
  const cancelPendingInputs = rawDb.prepare(`UPDATE ${TASK_INPUTS_TABLE}
    SET state = ?, updated_at_ms = ? WHERE session_id = ? AND state IN (?, ?)`);
  const resetSubmittingInputs = rawDb.prepare(`UPDATE ${TASK_INPUTS_TABLE}
    SET state = ?, updated_at_ms = ? WHERE state = ?`);
  const failPendingInputs = rawDb.prepare(`UPDATE ${TASK_INPUTS_TABLE}
    SET state = ?, updated_at_ms = ? WHERE session_id = ? AND state IN (?, ?)`);

  const selectRequest = rawDb.prepare(`SELECT * FROM ${TASK_REQUESTS_TABLE} WHERE request_id = ?`);
  const selectSessionRequests = rawDb.prepare(`SELECT * FROM ${TASK_REQUESTS_TABLE} WHERE session_id = ? ORDER BY created_at_ms, request_id`);
  const selectAllRequests = rawDb.prepare(`SELECT * FROM ${TASK_REQUESTS_TABLE} ORDER BY created_at_ms, request_id`);
  const insertRequest = rawDb.prepare(`INSERT INTO ${TASK_REQUESTS_TABLE}
    (request_id, session_id, kind, status, turn_id, message_id, payload_json, created_at_ms, expires_at_ms, resolved_at_ms, answer, decision, outcome, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  const resolveRequest = rawDb.prepare(`UPDATE ${TASK_REQUESTS_TABLE}
    SET status = ?, resolved_at_ms = ?, answer = COALESCE(?, answer), decision = COALESCE(?, decision), version = version + 1
    WHERE request_id = ? AND status = ?`);
  const resolveRequestStatuses = rawDb.prepare(`UPDATE ${TASK_REQUESTS_TABLE}
    SET status = ?, resolved_at_ms = ?, answer = COALESCE(?, answer), decision = COALESCE(?, decision), version = version + 1
    WHERE request_id = ? AND status IN (?, ?)`);
  const updateRequestOutcome = rawDb.prepare(`UPDATE ${TASK_REQUESTS_TABLE}
    SET outcome = ?, version = version + 1 WHERE request_id = ?`);
  const expireRequest = rawDb.prepare(`UPDATE ${TASK_REQUESTS_TABLE}
    SET status = ?, resolved_at_ms = ?, version = version + 1 WHERE request_id = ? AND status = ?`);
  const wakeStates = rawDb.prepare(`SELECT session_id,state FROM ${TASK_RUNTIME_TABLE}
    WHERE session_id IN (SELECT value FROM json_each(?))`);
  const waiting = rawDb.prepare(`SELECT session_id AS sessionId, state FROM ${TASK_RUNTIME_TABLE}
    WHERE state IN ('waiting_answer', 'waiting_approval')`);
  const active = rawDb.prepare(`SELECT 1 FROM ${TASK_RUNTIME_TABLE}
    WHERE state IN ('queued', 'running', 'waiting_answer', 'waiting_approval') LIMIT 1`);
  const listExpiredRequests = rawDb.prepare(`SELECT * FROM ${TASK_REQUESTS_TABLE}
    WHERE status IN (?, ?) AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?`);
  const cancelSessionRequests = rawDb.prepare(`UPDATE ${TASK_REQUESTS_TABLE}
    SET status = ?, resolved_at_ms = ?, version = version + 1
    WHERE session_id = ? AND status IN (?, ?)`);

  const runtimeRow = row => row ? {
    sessionId: row.session_id,
    state: row.state,
    ...(row.error !== null && row.error !== undefined ? { error: row.error } : {}),
    ...(row.turn_id !== null && row.turn_id !== undefined ? { turnId: row.turn_id } : {}),
    ...(row.request_id !== null && row.request_id !== undefined ? { requestId: row.request_id } : {}),
    ...(row.input_id !== null && row.input_id !== undefined ? { inputId: Number(row.input_id) } : {}),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  } : undefined;

  const getExtras = rawDb.prepare('SELECT payload FROM bunny_task_input_extras WHERE input_id=?');
  const putExtras = rawDb.prepare('INSERT INTO bunny_task_input_extras VALUES (?,?)');
  const inputRow = row => row ? {
    extras: JSON.parse(getExtras.get(row.input_id)?.payload ?? 'null') ?? undefined,
    inputId: Number(row.input_id),
    sessionId: row.session_id,
    kind: row.kind,
    content: row.content,
    ...(row.request_ref !== null && row.request_ref !== undefined ? { requestRef: row.request_ref } : {}),
    ...(row.permission_json !== null && row.permission_json !== undefined ? { permissionJson: row.permission_json } : {}),
    state: row.state,
    queueRequestId: row.queue_request_id,
    ...(row.queue_item_id !== null && row.queue_item_id !== undefined ? { queueItemId: row.queue_item_id } : {}),
    ...(row.turn_id !== null && row.turn_id !== undefined ? { turnId: row.turn_id } : {}),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  } : undefined;

  const requestRow = row => row ? {
    requestId: row.request_id,
    sessionId: row.session_id,
    kind: row.kind,
    status: row.status,
    turnId: row.turn_id,
    messageId: row.message_id,
    payloadJson: row.payload_json,
    createdAtMs: Number(row.created_at_ms),
    ...(row.expires_at_ms !== null && row.expires_at_ms !== undefined ? { expiresAtMs: Number(row.expires_at_ms) } : {}),
    ...(row.resolved_at_ms !== null && row.resolved_at_ms !== undefined ? { resolvedAtMs: Number(row.resolved_at_ms) } : {}),
    ...(row.answer !== null && row.answer !== undefined ? { answer: row.answer } : {}),
    ...(row.decision !== null && row.decision !== undefined ? { decision: row.decision } : {}),
    ...(row.outcome !== null && row.outcome !== undefined ? { outcome: row.outcome } : {}),
    version: Number(row.version),
  } : undefined;

  function atomic(run) {
    if (typeof rawDb.transaction === 'function') return rawDb.transaction(run)();
    rawDb.exec('BEGIN IMMEDIATE');
    try {
      const value = run();
      rawDb.exec('COMMIT');
      return value;
    } catch (error) {
      try { rawDb.exec('ROLLBACK'); } catch { /* keep original failure */ }
      throw error;
    }
  }

  return {
    atomic,
    runtimes(ids) {
      return new Map(rawDb.prepare(`SELECT * FROM ${TASK_RUNTIME_TABLE}
        WHERE session_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids))
        .map(row=>[row.session_id,runtimeRow(row)]));
    },
    seed(rows,timestamp) {
      rawDb.prepare(`INSERT OR IGNORE INTO ${TASK_RUNTIME_TABLE}
        (session_id,state,created_at_ms,updated_at_ms)
        SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),?,? FROM json_each(?)`)
        .run(timestamp,timestamp,JSON.stringify(rows));
    },
    runtime(sessionId) { return runtimeRow(selectRuntime.get(sessionId)); },
    runtimeInsert(row) {
      insertRuntime.run(row.sessionId, row.state, row.error ?? null, row.turnId ?? null,
        row.requestId ?? null, row.inputId ?? null, row.createdAtMs, row.updatedAtMs);
    },
    runtimeSave(row) {
      upsertRuntime.run(row.sessionId, row.state, row.error ?? null, row.turnId ?? null,
        row.requestId ?? null, row.inputId ?? null, row.createdAtMs, row.updatedAtMs);
    },
    runningRuntimes() { return listRunningRuntime.all(TASK_STATES.running).map(runtimeRow); },
    waitingRuntimes() {
      return listWaitingRuntime.all(TASK_STATES.waitingApproval, TASK_STATES.waitingAnswer).map(runtimeRow);
    },
    input(inputId) { return inputRow(selectInput.get(inputId)); },
    inputByQueue(sessionId, queueRequestId) {
      return inputRow(selectInputByQueue.get(sessionId, queueRequestId));
    },
    inputInsert(row) {
      const result = insertInput.run(row.sessionId, row.kind, row.content, row.requestRef ?? null,
        row.permissionJson ?? null, row.state ?? TASK_INPUT_STATES.pending, row.queueRequestId,
        row.queueItemId ?? null, row.turnId ?? null, row.createdAtMs, row.updatedAtMs);
      if (row.extras) putExtras.run(Number(result.lastInsertRowid), JSON.stringify(row.extras));
      return this.input(Number(result.lastInsertRowid));
    },
    heldInputs(sessionId) { return held.all(sessionId).map(inputRow); },
    holdAppends(sessionId, nowMs) {
      for (const input of this.pendingInputs(sessionId)) {
        if (input.state === 'pending' && input.kind === TASK_INPUT_KINDS.append &&
            input.queueRequestId.startsWith('task-append-')) {
          this.inputState(input.inputId, TASK_INPUT_STATES.held, {nowMs});
        }
      }
    },
    pendingInputs(sessionId) {
      return listPendingInputs.all(sessionId, TASK_INPUT_STATES.pending, TASK_INPUT_STATES.submitting).map(inputRow);
    },
    pendingInputCount(sessionId) {
      const row = countPendingInputs.get(sessionId, TASK_INPUT_STATES.pending, TASK_INPUT_STATES.submitting);
      return Number(row?.total ?? 0);
    },
    inputState(inputId, state, { queueItemId, turnId, nowMs } = {}) {
      updateInputState.run(state, queueItemId ?? null, turnId ?? null, nowMs ?? now(), inputId);
      return this.input(inputId);
    },
    cancelPendingInputs(sessionId, nowMs) {
      cancelPendingInputs.run(TASK_INPUT_STATES.cancelled, nowMs, sessionId,
        TASK_INPUT_STATES.pending, TASK_INPUT_STATES.submitting);
    },
    resetSubmittingInputs(nowMs) {
      resetSubmittingInputs.run(TASK_INPUT_STATES.pending, nowMs, TASK_INPUT_STATES.submitting);
    },
    failPendingInputs(sessionId, nowMs) {
      failPendingInputs.run(TASK_INPUT_STATES.failed, nowMs, sessionId,
        TASK_INPUT_STATES.pending, TASK_INPUT_STATES.submitting);
    },
    request(requestId) { return requestRow(selectRequest.get(requestId)); },
    sessionRequests(sessionId) { return selectSessionRequests.all(sessionId).map(requestRow); },
    allRequests() { return selectAllRequests.all().map(requestRow); },
    requestInsert(row) {
      insertRequest.run(row.requestId, row.sessionId, row.kind, row.status, row.turnId, row.messageId,
        row.payloadJson, row.createdAtMs, row.expiresAtMs ?? null, row.resolvedAtMs ?? null,
        row.answer ?? null, row.decision ?? null, row.outcome ?? null);
      return this.request(row.requestId);
    },
    resolveRequest(requestId, status, resolvedAtMs, { answer, decision } = {}) {
      const result = resolveRequestStatuses.run(status, resolvedAtMs, answer ?? null, decision ?? null,
        requestId, TASK_REQUEST_STATUSES.pending, TASK_REQUEST_STATUSES.skipped);
      return result.changes === 1;
    },
    resolvePendingRequest(requestId, status, resolvedAtMs, { answer, decision } = {}) {
      const result = resolveRequest.run(status, resolvedAtMs, answer ?? null, decision ?? null,
        requestId, TASK_REQUEST_STATUSES.pending);
      return result.changes === 1;
    },
    requestOutcome(requestId, outcome) {
      updateRequestOutcome.run(outcome, requestId);
    },
    expireRequest(requestId, status, resolvedAtMs, statusBefore = TASK_REQUEST_STATUSES.pending) {
      return expireRequest.run(status, resolvedAtMs, requestId, statusBefore).changes === 1;
    },
    wakeStates(ids) {
      return new Map(wakeStates.all(JSON.stringify(ids)).map(row => [row.session_id, row.state]));
    },
    waitingTasks() { return waiting.all().map(row => ({ ...row })); },
    hasActiveTasks() { return Boolean(active.get()); },
    expiredRequests(nowMs) {
      return listExpiredRequests.all(TASK_REQUEST_STATUSES.pending, TASK_REQUEST_STATUSES.skipped, nowMs).map(requestRow);
    },
    cancelSessionRequests(sessionId, nowMs) {
      cancelSessionRequests.run(TASK_REQUEST_STATUSES.cancelled, nowMs, sessionId,
        TASK_REQUEST_STATUSES.pending, TASK_REQUEST_STATUSES.skipped);
    },
  };
}

function projectRequest(row) {
  if (!row) return undefined;
  let payload;
  try { payload = JSON.parse(row.payloadJson); } catch { payload = undefined; }
  return {
    requestId: row.requestId,
    sessionId: row.sessionId,
    kind: row.kind,
    status: row.status,
    turnId: row.turnId,
    messageId: row.messageId,
    ...(isPlainObject(payload) && payload.ask !== undefined ? { ask: cloneJson(payload.ask) } : {}),
    createdAtMs: row.createdAtMs,
    ...(row.expiresAtMs !== undefined ? { expiresAtMs: row.expiresAtMs } : {}),
    ...(row.resolvedAtMs !== undefined ? { resolvedAtMs: row.resolvedAtMs } : {}),
    ...(row.answer !== undefined ? { answer: row.answer } : {}),
    ...(row.decision !== undefined ? { decision: row.decision } : {}),
    ...(row.outcome !== undefined ? { outcome: row.outcome } : {}),
    version: row.version,
  };
}

export function createBunnyTaskScheduler({
  mainSessionId,
  rawDb,
  tasks,
  repo,
  ingress,
  executor,
  resolveModel,
  systemPrompt,
  permissionMode,
  createPermission,
  claimPermission, closePermission, visiblePermission, reviewPermission,
  readPermission,
  recordRoundEnded,
  recoverDispatch,
  resumeReadOnly,
  validPeerWake,
  liveSteering = false,
  turnStatus,
  events,
  onTaskEnded,
  concurrency = () => 1,
  releaseInput,
  now = Date.now,
  createId = () => randomUUID().replaceAll('-', ''),
} = {}) {
  if (!identifier(mainSessionId) ||
      typeof tasks?.listTasks !== 'function' || typeof tasks?.getTask !== 'function' ||
      typeof repo?.clearPendingStart !== 'function' || typeof repo?.close !== 'function' ||
      typeof ingress?.submit !== 'function' || typeof ingress?.abort !== 'function' ||
      typeof ingress?.cancelQueued !== 'function' ||
      typeof executor?.stage !== 'function' || typeof resolveModel !== 'function' ||
      typeof now !== 'function' || typeof createId !== 'function') {
    throw failure('bunny_task_unavailable');
  }
  if (events !== undefined && events !== null && typeof events?.append !== 'function') {
    throw failure('bunny_task_unavailable');
  }
  const eventSink = events && typeof events.append === 'function' ? events : null;
  const store = createStore(rawDb, now);
  // A receipt references the original queue row. No second copy of user text.
  rawDb.exec('CREATE TABLE IF NOT EXISTS bunny_task_steering(input_id INTEGER UNIQUE NOT NULL,turn_id TEXT NOT NULL)');
  const recordSteer=rawDb.prepare('INSERT INTO bunny_task_steering VALUES(?,?)');
  const settleSteer=rawDb.prepare(`UPDATE bunny_task_inputs SET state=?,updated_at_ms=?
    WHERE session_id=? AND turn_id=? AND state='submitted'
    AND input_id IN (SELECT input_id FROM bunny_task_steering WHERE turn_id=?)`);
  const listSteer=rawDb.prepare(`SELECT i.turn_id,i.content FROM bunny_task_inputs i
    JOIN bunny_task_steering s ON s.input_id=i.input_id AND s.turn_id=i.turn_id
    WHERE i.session_id=? AND i.state='done' AND i.content!='' AND i.turn_id IN (SELECT value FROM json_each(?))
    ORDER BY s.rowid`);
  function restoreSteering(sessionId,turns) {
    const byId=new Map(turns.filter(t=>t.userMsgId).map(t=>[t.turnId,t]));
    if (!byId.size) return;
    for(const row of listSteer.all(sessionId,JSON.stringify([...byId.keys()]))) {
      const turn=byId.get(row.turn_id);
      if (!turn) continue;
      turn.userContent+='\n\n[用户在本轮补充] '+row.content;
      turn.messages[0].content=turn.userContent;
    }
  }
  // Consume only at a model/tool boundary. Queue edits, stop and admission
  // are serialized with this transaction. A crash before it leaves a normal
  // queued input; after it the input must never start another round.
  function canSteer(active) {
    return liveSteering && eventSink && active?.turnId && !active.permission && !active.extras &&
      !active.cancelRequested && !active.interrupting && !active.finished &&
      !active.queueRequestId.startsWith('resume-read-') && !active.queueRequestId.startsWith('peer-wake-');
  }
  function takeSteering(sessionId,runId) {
    const round=rounds.get(sessionId);
    if (!round?.steerIds?.size || round.id!==runId) return [];
    return withControl(()=>{
      requireOpen();
      if (rounds.get(sessionId)!==round || round.finished || round.cancelRequested || round.interrupting ||
          !round.turnId || store.runtime(sessionId)?.state!==TASK_STATES.running) return [];
      const items=editable(store.pendingInputs(sessionId)).filter(i=>round.steerIds.has(i.inputId));
      store.atomic(()=>{
        for(const item of items) {
          const messageId='steering-'+item.inputId;
          recordSteer.run(item.inputId,round.turnId);
          store.inputState(item.inputId,TASK_INPUT_STATES.submitted,{turnId:round.turnId,nowMs:now()});
          eventSink.append(sessionId,{type:TASK_EVENT_TYPES.messageUser,roundId:runId,
            payload:{messageId,turnId:round.turnId,kind:'steering',text:item.content},
            dedupeKey:'message:'+messageId,maxString:16000});
        }
      });
      round.steerIds.clear();
      return items.map(i=>i.content);
    });
  }
  let closed = false;
  let closePromise;
  // Admission and settlement stay serialized. Model calls overlap only across sessions.
  const rounds = new Map();
  const capacity = () => {
    const count = concurrency();
    if (count === 0) return Infinity;
    return Number.isInteger(count) && count >= 1 && count <= 4 ? count : 1;
  };
  function releaseSlot(round) {
    if (rounds.get(round.sessionId) === round) rounds.delete(round.sessionId);
  }
  let controlChain = Promise.resolve();

  // Track only handles leased in this process. An epoch change invalidates
  // every native handle, so persisted inputs cannot resurrect a stale lease.
  const reservations = new Map();
  const inputStatus = rawDb.prepare(`SELECT state FROM ${TASK_INPUTS_TABLE} WHERE input_id=?`);
  async function sweepGrants() {
    for (const [id, extras] of reservations) {
      const state = inputStatus.get(id)?.state;
      if (!closed && [TASK_INPUT_STATES.pending, TASK_INPUT_STATES.submitting,
          TASK_INPUT_STATES.submitted].includes(state)) continue;
      try {
        await releaseInput(extras);
        reservations.delete(id);
      } catch { /* retry after the next operation, or retire with the runtime */ }
    }
  }

  function withControl(run) {
    const next = controlChain.then(run, run).finally(sweepGrants);
    controlChain = next.then(() => {}, () => {});
    return next;
  }

  function requireOpen() {
    if (closed) throw failure('bunny_task_closed');
  }

  function recordTaskEvent(sessionId, type, payload = {}, options = {}) {
    if (!eventSink) return undefined;
    try {
      const value = eventSink.append(sessionId, {
        type,
        payload,
        ...(options.roundId ? { roundId: options.roundId } : {}),
        ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
        ...(options.maxString !== undefined ? { maxString: options.maxString } : {}),
        ...(options.createdAtMs !== undefined ? { createdAtMs: options.createdAtMs } : {}),
      });
      if (value && typeof value.catch === 'function') value.catch(() => {});
      return value;
    } catch {
      return undefined;
    }
  }

  function recordTaskEnded(sessionId, state, { error, roundId, dedupeKey, extra } = {}) {
    recordTaskEvent(sessionId, TASK_EVENT_TYPES.taskEnded, {
      state,
      ...(error ? { error } : {}),
      ...(extra ?? {}),
    }, { roundId, dedupeKey });
    if (typeof onTaskEnded === 'function') {
      const effectiveKey = dedupeKey ?? ('task.ended:' + state + ':' + (roundId ?? sessionId));
      try {
        const value = onTaskEnded({
          sessionId,
          state,
          ...(error ? { error } : {}),
          ...(roundId ? { roundId } : {}),
          dedupeKey: effectiveKey,
          ...(extra && typeof extra.reason === 'string' ? { reason: extra.reason } : {}),
          ...(extra && extra.recovered === true ? { recovered: true } : {}),
        });
        if (value && typeof value.catch === 'function') value.catch(() => {});
      } catch { /* report delivery is isolated from task state transitions */ }
    }
  }

  function initialState(view) {
    const completion = view.assignment?.completion;
    let state = TASK_STATES.stopped;
    if (completion?.state === 'cancelled' || completion?.state === 'taken_over') state = TASK_STATES.cancelled;
    else if (completion?.state === 'completed') state = TASK_STATES.completed;
    else if (view.assignment?.pendingStart) state = TASK_STATES.queued;
    return state;
  }
  function ensureRuntime(view, timestamp = now()) {
    const existing = store.runtime(view.sessionId);
    if (existing) return existing;
    const row = { sessionId: view.sessionId, state:initialState(view), createdAtMs: timestamp, updatedAtMs: timestamp };
    store.runtimeInsert(row);
    return store.runtime(view.sessionId);
  }

  function saveRuntime(sessionId, patch) {
    const current = store.runtime(sessionId);
    if (!current) {
      const row = { sessionId, state: patch.state, createdAtMs: now(), updatedAtMs: now(), ...patch };
      store.runtimeInsert(row);
      return store.runtime(sessionId);
    }
    const next = {
      ...current,
      ...patch,
      error: patch.error === undefined ? (patch.state ? null : current.error) : patch.error,
      updatedAtMs: patch.updatedAtMs ?? now(),
    };
    if (patch.state !== undefined && patch.error === undefined && !TERMINAL_INPUT_STATES.has(patch.state) && patch.state !== TASK_STATES.cancelled) {
      next.error = patch.state === TASK_STATES.failed ? (current.error ?? 'bunny_task_failed') : null;
    }
    if (next.error === undefined) delete next.error;
    store.runtimeSave({ ...next, createdAtMs: next.createdAtMs ?? now() });
    return store.runtime(sessionId);
  }

  async function requireTaskView(sessionId) {
    if (!identifier(sessionId)) throw failure('bunny_task_invalid');
    let view;
    try {
      view = await tasks.getTask({ callerSessionId: mainSessionId, sessionId });
    } catch {
      throw failure('bunny_task_unavailable');
    }
    if (!view) throw failure('bunny_task_not_found');
    return view;
  }

  // Called inside the same SQLite transaction as the task transition.
  function closeApprovals(sessionId) {
    if (!closePermission) return;
    const active = rounds.get(sessionId)?.requestRef;
    const queued = new Set(store.pendingInputs(sessionId).map(input=>input.requestRef));
    for (const request of store.sessionRequests(sessionId)) {
      if (request.kind!==TASK_REQUEST_KINDS.permission) continue;
      if (request.status===TASK_REQUEST_STATUSES.pending || request.requestId===active || queued.has(request.requestId))
        closePermission(request, request.requestId===active);
    }
  }

  function expireRequestsLocked() {
    const timestamp = now();
    const expired = store.expiredRequests(timestamp);
    if (!expired.length) return [];
    const changed = [];
    const resolutions = [];
    store.atomic(() => {
      for (const request of expired) {
        if (request.kind === TASK_REQUEST_KINDS.permission) {
          if (!store.expireRequest(request.requestId, TASK_REQUEST_STATUSES.expired, request.expiresAtMs ?? timestamp)) continue;
          const runtime = store.runtime(request.sessionId);
          let failed = false;
          if (runtime && runtime.state === TASK_STATES.waitingApproval && runtime.requestId === request.requestId) {
            store.holdAppends(request.sessionId, timestamp);
            saveRuntime(request.sessionId, { state: TASK_STATES.failed, error: 'permission_expired', requestId: null, updatedAtMs: timestamp });
            failed = true;
          }
          changed.push({ ...request, status: TASK_REQUEST_STATUSES.expired });
          resolutions.push({ request, status: TASK_REQUEST_STATUSES.expired, failed });
        } else {
          if (!store.expireRequest(request.requestId, TASK_REQUEST_STATUSES.expired, request.expiresAtMs ?? timestamp, request.status)) continue;
          const runtime = store.runtime(request.sessionId);
          const stopped = runtime?.state === TASK_STATES.waitingAnswer && runtime.requestId === request.requestId;
          if (stopped) store.holdAppends(request.sessionId,timestamp);
          if (stopped) saveRuntime(request.sessionId, {
            state: TASK_STATES.stopped, requestId: null, updatedAtMs: timestamp,
          });
          changed.push({ ...request, status: TASK_REQUEST_STATUSES.expired });
          resolutions.push({ request, status: TASK_REQUEST_STATUSES.expired, stopped });
        }
      }
    });
    for (const item of resolutions) {
      recordTaskEvent(item.request.sessionId, TASK_EVENT_TYPES.requestResolved, {
        requestId: item.request.requestId,
        kind: item.request.kind,
        status: item.status,
      }, { dedupeKey: 'request:' + item.request.requestId + ':status:' + item.status });
      if (item.stopped) recordTaskEnded(item.request.sessionId, TASK_STATES.stopped, {
        dedupeKey: 'task:ended:request:' + item.request.requestId,
      });
      if (item.failed) {
        recordTaskEnded(item.request.sessionId, TASK_STATES.failed, {
          error: 'permission_expired',
          dedupeKey: 'task:ended:request:' + item.request.requestId,
        });
      }
    }
    return changed;
  }

  function permissionView(view) {
    const spaceId = view.worklineId ?? view.space?.id;
    if (!spaceId) return null;
    return { id: spaceId, name: view.space?.name ?? spaceId, goal: view.space?.goal ?? '' };
  }

  function currentPermissionMode() {
    let value;
    try { value = typeof permissionMode === 'function' ? permissionMode() : 'default'; }
    catch { value = 'default'; }
    return ['default', 'auto', 'bypassPermissions'].includes(value) ? value : 'default';
  }

  async function modelForSession(session) {
    let model;
    try { model = await resolveModel(session); }
    catch { throw failure('bunny_model_unavailable'); }
    if (!model || typeof model !== 'object' ||
        typeof model.providerId !== 'string' || !model.providerId.trim() ||
        typeof model.modelId !== 'string' || !model.modelId.trim() ||
        !API_FORMATS.has(model.apiFormat)) throw failure('bunny_model_unavailable');
    return model;
  }

  async function failCandidateLocked(view, runtime, errorCode) {
    const timestamp = now();
    const marker = store.pendingInputs(view.sessionId)[0]?.queueRequestId
      ?? view.assignment?.pendingStart?.queuedAt ?? timestamp;
    store.atomic(() => {
      closeApprovals(view.sessionId);
      store.holdAppends(view.sessionId, timestamp);
      store.failPendingInputs(view.sessionId, timestamp);
      saveRuntime(view.sessionId, {
        state: TASK_STATES.failed, error: errorCode, requestId: null, inputId: null, updatedAtMs: timestamp,
      });
    });
    recordTaskEnded(view.sessionId, TASK_STATES.failed, {
      error: errorCode,
      dedupeKey: 'task:ended:start:' + marker,
    });
    if (view.assignment?.pendingStart) {
      try {
        await repo.clearPendingStart(view.sessionId, {
          startFailed: true,
          ...(view.worklineId ? { spaceId: view.worklineId } : {}),
        });
      } catch { /* local failed state stays authoritative */ }
    }
    return { view, errorCode };
  }

  // The permission store settles interrupted claims before the task queue
  // starts. A saved input is not proof that the operation can still run.
  function permissionReceipt(sessionId, requestId) {
    if (!readPermission) return;
    let row;
    try { row = readPermission(requestId); } catch { return; }
    if (row?.requestId === requestId && row.source?.kind === 'task' &&
        row.source.sessionId === sessionId) return row;
  }
  function settledOutcome(row) {
    return row?.status === 'completed' && ['executed','failed','denied','queue_expired','queue_cancelled'].includes(row.outcome)
      ? row.outcome : 'needs_review';
  }

  async function startNextTaskLocked() {
    let views;
    try { views = await tasks.listTasks({ callerSessionId: mainSessionId }); }
    catch { return false; }
    if (!Array.isArray(views)) return false;
    const timestamp = now();
    const candidates = [];
    for (const view of views) {
      if (!view || !identifier(view.sessionId) || rounds.has(view.sessionId)) continue;
      let runtime = ensureRuntime(view, timestamp);
      if (runtime.state === TASK_STATES.cancelled) continue;
      if (runtime.state === TASK_STATES.running) {
        // A running row without an in-memory round is an interrupted turn; never replay it.
        const interruptedKey = runtime.turnId ?? runtime.updatedAtMs;
        runtime = saveRuntime(view.sessionId, {
          state: TASK_STATES.failed, error: 'bunny_task_interrupted', requestId: null, inputId: null, updatedAtMs: timestamp,
        });
        recordTaskEnded(view.sessionId, TASK_STATES.failed, {
          error: 'bunny_task_interrupted',
          dedupeKey: 'task:ended:interrupted:' + interruptedKey,
        });
      }
      if (WAITING_STATES.has(runtime.state)) continue;
      const completion = view.assignment?.completion;
      if (completion?.state === 'cancelled' || completion?.state === 'taken_over') {
        saveRuntime(view.sessionId, { state: TASK_STATES.cancelled, error: null, requestId: null, updatedAtMs: timestamp });
        recordTaskEnded(view.sessionId, TASK_STATES.cancelled, {
          dedupeKey: 'task:ended:official-cancelled',
          extra: { reason: 'official' },
        });
        continue;
      }
      const pendingStart = view.assignment?.pendingStart;
      const pendingInputs = store.pendingInputs(view.sessionId);
      if (!pendingStart && !pendingInputs.length) continue;
      const orderMs = pendingStart?.queuedAt ?? pendingInputs[0]?.createdAtMs ?? timestamp;
      candidates.push({ view, runtime, pendingStart, pendingInputs, orderMs });
    }
    // Resume an already admitted conversation before another fresh dispatch.
    // Never exceed the configured slot count or reorder inputs within a task.
    const continuation = item => !item.pendingStart &&
      [TASK_INPUT_KINDS.answer,TASK_INPUT_KINDS.permission].includes(item.pendingInputs[0]?.kind);
    candidates.sort((left, right) => Number(continuation(right))-Number(continuation(left)) || left.orderMs - right.orderMs || left.view.sessionId.localeCompare(right.view.sessionId));
    for (const candidate of candidates) {
      const { view } = candidate;
      const freshRuntime = store.runtime(view.sessionId);
      if (!freshRuntime || freshRuntime.state === TASK_STATES.cancelled || WAITING_STATES.has(freshRuntime.state)) continue;
      if (closed || rounds.size >= capacity()) return false;
      if (rounds.has(view.sessionId)) continue;
      const pendingStart = view.assignment?.pendingStart;
      const pendingInputs = store.pendingInputs(view.sessionId);
      let model;
      try { model = await modelForSession(view.session); }
      catch {
        await failCandidateLocked(view, freshRuntime, 'bunny_model_unavailable');
        continue;
      }
      let selectedInput;
      let content;
      let kind;
      let permission;
      let queueRequestId;
      let requestRef;
      if (pendingStart) {
        content = pendingStart.content;
        kind = 'start';
        queueRequestId = queueKey('task-start', view.sessionId, String(pendingStart.queuedAt ?? view.assignment?.assignedAt ?? timestamp));
      } else {
        selectedInput = pendingInputs[0];
        if (!selectedInput) continue;
        content = selectedInput.content;
        kind = selectedInput.kind;
        requestRef = selectedInput.requestRef;
        if (selectedInput.queueRequestId.startsWith('peer-wake-') &&
            (pendingInputs.length!==1 || view.assignment?.completion || !validPeerWake?.(view.sessionId,requestRef))) {
          store.inputState(selectedInput.inputId,TASK_INPUT_STATES.cancelled,{nowMs:now()});
          if (pendingInputs.length!==1) return true;
          saveRuntime(view.sessionId,{state:TASK_STATES.completed,updatedAtMs:now()});
          continue;
        }
        if(selectedInput.queueRequestId.startsWith('resume-read-') &&
          (!resumeReadOnly?.(view.sessionId,requestRef,model) || pendingInputs.length!==1 ||
           selectedInput.permissionJson || selectedInput.extras)){
          store.inputState(selectedInput.inputId,TASK_INPUT_STATES.cancelled,{nowMs:now()});
          if(pendingInputs.length===1)saveRuntime(view.sessionId,{state:TASK_STATES.failed,error:'bunny_task_interrupted',updatedAtMs:now()});
          else return true;
          continue;
        }
        queueRequestId = selectedInput.queueRequestId;
        if (selectedInput.permissionJson) {
          try { permission = JSON.parse(selectedInput.permissionJson); } catch { permission = undefined; }
          if (!isPlainObject(permission) || typeof permission.allow !== 'boolean' ||
              typeof permission.requestId !== 'string' || typeof permission.action !== 'string' ||
              !isPlainObject(permission.params)) {
            const timestampNow = now();
            store.inputState(selectedInput.inputId, TASK_INPUT_STATES.failed, { nowMs: timestampNow });
            saveRuntime(view.sessionId, { state: TASK_STATES.failed, error: 'bunny_task_request_unavailable', inputId: null, updatedAtMs: timestampNow });
            recordTaskEnded(view.sessionId, TASK_STATES.failed, {
              error: 'bunny_task_request_unavailable',
              dedupeKey: 'task:ended:input:' + selectedInput.inputId,
            });
            continue;
          }
          if (permission.allow && readPermission) {
            const receipt = permissionReceipt(view.sessionId, requestRef);
            if (receipt?.status !== 'claimed' || receipt.decision !== 'allow' ||
                permission.requestId !== requestRef || permission.digest !== receipt.digest ||
                permission.action !== receipt.action || permission.targetVersion !== (receipt.targetVersion ?? null)) {
              const outcome = settledOutcome(receipt);
              const updatedAtMs = now();
              store.atomic(() => {
                store.inputState(selectedInput.inputId, TASK_INPUT_STATES.failed, { nowMs: updatedAtMs });
                store.requestOutcome(requestRef, outcome);
                saveRuntime(view.sessionId, { state: TASK_STATES.failed, error: 'bunny_task_interrupted',
                  inputId: null, requestId: null, updatedAtMs });
              });
              recordTaskEnded(view.sessionId, TASK_STATES.failed, {
                error: 'bunny_task_interrupted', extra: { recovered:true, outcome },
                dedupeKey: 'task:ended:approval:' + selectedInput.inputId,
              });
              continue;
            }
            permission.params = receipt.params;
          }
        }
      }
      if (kind !== 'start') {
        let assignment;
        try { assignment = typeof repo.get === 'function' ? await repo.get(view.sessionId) : view.assignment; }
        catch { assignment = view.assignment; }
        if (assignment?.completion?.state === 'cancelled' || assignment?.completion?.state === 'taken_over') {
          const timestampNow = now();
          if (selectedInput) store.inputState(selectedInput.inputId, TASK_INPUT_STATES.cancelled, { nowMs: timestampNow });
          saveRuntime(view.sessionId, { state: TASK_STATES.cancelled, error: null, inputId: null, requestId: null, updatedAtMs: timestampNow });
          recordTaskEnded(view.sessionId, TASK_STATES.cancelled, {
            dedupeKey: 'task:ended:official-cancelled',
            extra: { reason: 'official' },
          });
          continue;
        }
        if (assignment?.completion?.state === 'completed' && typeof repo.reopen === 'function') {
          try { await repo.reopen(view.sessionId, now()); } catch { /* starting a new round does not require reopening if already open */ }
        }
      }
      let prompt;
      if (typeof systemPrompt === 'function') {
        try { prompt = await systemPrompt({ session: view.session, assignment: view.assignment, space: view.space, worklineId: view.worklineId }); }
        catch { prompt = undefined; }
      }
      const round = {
        id: createId(),
        extras: selectedInput?.extras,
        sessionId: view.sessionId,
        inputId: selectedInput?.inputId ?? null,
        kind,
        queueRequestId,
        requestRef: requestRef ?? null,
        permission: permission ? cloneJson(permission) : undefined,
        permissionMode: currentPermissionMode(),
        systemPrompt: typeof prompt === 'string' && prompt.trim() ? prompt : undefined,
        startedAtMs: now(),
        finished: false,
        cancelRequested: false,
        replyIds: [],
      };
      let release;
      try {
        release = executor.stage({
          sessionId: view.sessionId, requestId: queueRequestId, text: content, model,
          space: permissionView(view),
        });
        if (typeof release !== 'function') throw Error('bunny_submission_unavailable');
      } catch (error) {
        const code = error?.message === 'bunny_submission_unavailable' || error?.message === 'bunny_model_unavailable'
          ? 'bunny_model_unavailable' : 'bunny_task_unavailable';
        if (permission?.allow) reviewPermission?.(requestRef);
        store.holdAppends(view.sessionId, now());
        if (selectedInput) store.inputState(selectedInput.inputId,
          selectedInput.queueRequestId.startsWith('task-append-') ? TASK_INPUT_STATES.held : TASK_INPUT_STATES.failed,
          { nowMs: now() });
        saveRuntime(view.sessionId, { state: TASK_STATES.failed, error: code, inputId: null, requestId: null, updatedAtMs: now() });
        recordTaskEnded(view.sessionId, TASK_STATES.failed, {
          error: code, roundId: round.id, dedupeKey: 'task:ended:round:' + round.id,
        });
        continue;
      }
      round.release = release;
      rounds.set(round.sessionId, round);
      const startedAt = now();
      if (selectedInput) store.inputState(selectedInput.inputId, TASK_INPUT_STATES.submitting, { nowMs: startedAt });
      saveRuntime(view.sessionId, {
        state: TASK_STATES.running, error: null, turnId: null, requestId: null,
        inputId: selectedInput?.inputId ?? null, updatedAtMs: startedAt,
      });
      recordTaskEvent(view.sessionId, TASK_EVENT_TYPES.roundStarted, {
        kind: round.kind,
        inputId: round.inputId,
        dispatch: round.kind === 'start',
        ...(round.permission?.requestId ? { permissionRequestId: round.permission.requestId } : {}),
      }, { roundId: round.id, dedupeKey: 'round:' + round.id + ':started' });
      let accepted;
      try {
        accepted = await ingress.submit({
          sessionId: view.sessionId, source: 'api', message: { content },
          allowQueue: true, clientRequestId: queueRequestId,
        });
        if (!accepted || typeof accepted.turnId !== 'string' || !accepted.turnId ||
            !accepted.completion || typeof accepted.completion.then !== 'function') {
          throw Error('bunny_task_unavailable');
        }
      } catch (error) {
        releaseSlot(round);
        try { release(); } catch {}
        const code = typeof error?.message === 'string' && /^bunny_[a-z_]+$/.test(error.message)
          ? error.message : 'bunny_task_unavailable';
        if (permission?.allow) reviewPermission?.(requestRef);
        store.holdAppends(view.sessionId, now());
        if (selectedInput) store.inputState(selectedInput.inputId, TASK_INPUT_STATES.failed, { nowMs: now() });
        saveRuntime(view.sessionId, { state: TASK_STATES.failed, error: code, requestId: null, inputId: null, updatedAtMs: now() });
        recordTaskEvent(view.sessionId, TASK_EVENT_TYPES.roundEnded, {
          status: 'failed', state: TASK_STATES.failed, error: code,
        }, { roundId: round.id, dedupeKey: 'round:' + round.id + ':ended' });
        recordTaskEnded(view.sessionId, TASK_STATES.failed, {
          error: code, roundId: round.id, dedupeKey: 'task:ended:round:' + round.id,
        });
        if (pendingStart) {
          try {
            await repo.clearPendingStart(view.sessionId, {
              startFailed: true, ...(view.worklineId ? { spaceId: view.worklineId } : {}),
            });
          } catch { /* local failed state stays authoritative */ }
        }
        continue;
      }
      round.turnId = accepted.turnId;
      round.mode = accepted.mode;
      round.itemId = accepted.queue?.itemId;
      round.completion = accepted.completion;
      const acceptedAt = now();
      if (selectedInput) {
        store.inputState(selectedInput.inputId, TASK_INPUT_STATES.submitted, {
          queueItemId: round.itemId, turnId: round.turnId, nowMs: acceptedAt,
        });
      }
      saveRuntime(view.sessionId, {
        state: TASK_STATES.running, error: null, turnId: round.turnId, requestId: null,
        inputId: selectedInput?.inputId ?? null, updatedAtMs: acceptedAt,
      });
      if (pendingStart) {
        try {
          await repo.clearPendingStart(view.sessionId, {
            ...(view.worklineId ? { spaceId: view.worklineId } : {}),
          });
        } catch { /* the round is admitted; recovery clears a stale pendingStart */ }
      }
      round.settled = Promise.resolve(accepted.completion).then(
        result => finishRound(round, result),
        error => finishRound(round, { status: 'failed', error }),
      ).catch(() => {});
      round.settled.catch(() => {});
      return true;
    }
    return false;
  }

  async function pumpLocked() {
    if (closed || rounds.size >= capacity()) return;
    expireRequestsLocked();
    while (!closed && rounds.size < capacity()) {
      const started = await startNextTaskLocked();
      if (!started) break;
    }
  }

  function askKindOf(ask) {
    if (!isPlainObject(ask)) return undefined;
    if (Object.prototype.hasOwnProperty.call(ask, 'permission') && ask.permission !== undefined) {
      if (!isPlainObject(ask.permission) || typeof ask.permission.action !== 'string' ||
          typeof ask.permission.requestId !== 'string') throw failure('bunny_task_unavailable');
      return TASK_REQUEST_KINDS.permission;
    }
    if (ask.blocking === false) return undefined;
    return TASK_REQUEST_KINDS.ask;
  }

  function emitRoundEnded(round, status) {
    const state = status === 'completed' ? 'completed' : status === 'aborted' ? 'aborted' : 'failed';
    if (typeof recordRoundEnded === 'function') {
      return Promise.resolve().then(() => recordRoundEnded({
        sessionId: round.sessionId, turnId: round.turnId, state,
      })).catch(() => {});
    }
    if (typeof repo.appendEvent === 'function' && round.turnId) {
      return Promise.resolve().then(() => repo.appendEvent(round.sessionId, {
        type: 'task.round_ended',
        payload: { turnId: round.turnId, state },
        dedupeKey: 'round:' + round.turnId,
      })).catch(() => {});
    }
    return Promise.resolve();
  }

  async function finishRound(round, result) {
    if (round.finished) return;
    const status = result?.status === 'completed' || result?.status === 'failed' || result?.status === 'aborted'
      ? result.status : 'failed';
    await withControl(async () => {
      if (round.finished) return;
      round.finished = true;
      const timestamp = now();
      let finalized = false;
      try {
        const runtime = store.runtime(round.sessionId);
        const cancelled = round.cancelRequested || !runtime || runtime.state === TASK_STATES.cancelled;
        settleSteer.run(cancelled?'cancelled':status==='completed'?'done':'failed',timestamp,
          round.sessionId,round.turnId??null,round.turnId??null);
        if (round.inputId) {
          const inputState = cancelled ? TASK_INPUT_STATES.cancelled
            : status === 'failed' ? TASK_INPUT_STATES.failed : TASK_INPUT_STATES.done;
          store.inputState(round.inputId, inputState, { nowMs: timestamp });
        }
        if (cancelled) {
          recordTaskEvent(round.sessionId, TASK_EVENT_TYPES.roundEnded, {
            status: 'cancelled', state: TASK_STATES.cancelled,
            ...(round.turnId ? { turnId: round.turnId } : {}),
          }, { roundId: round.id, dedupeKey: 'round:' + round.id + ':ended' });
          recordTaskEnded(round.sessionId, TASK_STATES.cancelled, {
            dedupeKey: 'task:ended:cancelled', extra: { reason: 'cancelled' },
          });
          finalized = true;
          releaseSlot(round);
          try { round.release?.(); } catch {}
          await pumpLocked();
          return;
        }
        await emitRoundEnded(round, status);
        let roundOutcome;
        if (round.requestRef && round.kind === TASK_INPUT_KINDS.permission) {
          const request = store.request(round.requestRef);
          if (request) {
            // An aborted model reply can follow a committed tool write.
            // Prefer the durable receipt over inference from the model turn.
            reviewPermission?.(request.requestId);
            const outcome = readPermission
              ? settledOutcome(permissionReceipt(round.sessionId, request.requestId))
              : round.permissionOutcome?.outcome
                ?? (request.decision === 'deny' ? 'denied' : status === 'completed' ? 'executed' : 'failed');
            store.requestOutcome(request.requestId, outcome);
            roundOutcome = outcome;
          }
        }
        const ask = round.ask;
        const kind = status === 'completed' ? askKindOf(ask) : undefined;
        let stateAfter;
        let terminalError;
        let requestCreated;
        if (kind) {
          const messageId = (Array.isArray(round.replyIds) && round.replyIds.length
            ? round.replyIds.at(-1) : 'task:' + round.turnId + ':ask');
          const requestId = kind === TASK_REQUEST_KINDS.permission
            ? ask.permission.requestId : 'ask_' + randomUUID().replaceAll('-', '');
          const expiresAtMs = kind === TASK_REQUEST_KINDS.permission && Number.isFinite(ask.permission.expiresAt)
            ? ask.permission.expiresAt
            : Number.isFinite(ask.createdAt) ? ask.createdAt + TASK_LIMITS.askTimeoutMs : timestamp + TASK_LIMITS.askTimeoutMs;
          try {
            store.atomic(() => {
              if (kind === TASK_REQUEST_KINDS.permission) {
                if (typeof createPermission !== 'function') throw failure('bunny_task_request_unavailable');
                const created = createPermission({ messageId, permission: ask.permission, nowMs: timestamp,
                  sessionId:round.sessionId,runId:round.id,turnId:round.turnId });
                if (created && typeof created.then === 'function') throw failure('bunny_task_request_unavailable');
              }
              store.requestInsert({
                requestId, sessionId: round.sessionId, kind, status: TASK_REQUEST_STATUSES.pending,
                turnId: round.turnId, messageId, payloadJson: JSON.stringify({ ask, selections:round.extras?.selections }),
                createdAtMs: Number.isFinite(ask.createdAt) ? ask.createdAt : timestamp,
                expiresAtMs,
              });
              saveRuntime(round.sessionId, {
                state: kind === TASK_REQUEST_KINDS.permission ? TASK_STATES.waitingApproval : TASK_STATES.waitingAnswer,
                error: null, turnId: round.turnId, requestId, inputId: null, updatedAtMs: timestamp,
              });
            });
            stateAfter = kind === TASK_REQUEST_KINDS.permission
              ? TASK_STATES.waitingApproval : TASK_STATES.waitingAnswer;
            requestCreated = {
              requestId, kind, status: TASK_REQUEST_STATUSES.pending,
              turnId: round.turnId, messageId,
              ...(Number.isFinite(expiresAtMs) ? { expiresAtMs } : {}),
              ...projectAskCard(ask),
            };
          } catch {
            saveRuntime(round.sessionId, {
              state: TASK_STATES.failed, error: 'bunny_task_request_unavailable',
              turnId: round.turnId, requestId: null, inputId: null, updatedAtMs: timestamp,
            });
            stateAfter = TASK_STATES.failed;
            terminalError = 'bunny_task_request_unavailable';
          }
        } else {
          if (status === 'failed') store.holdAppends(round.sessionId, timestamp);
          const continuing = status !== 'failed' && store.pendingInputCount(round.sessionId) > 0;
          const nextState = continuing ? TASK_STATES.queued : status === 'completed' ? TASK_STATES.completed
            : status === 'aborted' ? TASK_STATES.stopped : TASK_STATES.failed;
          saveRuntime(round.sessionId, {
            state: nextState,
            // Chief keys recovery on this state code. Detail belongs to the replay events.
            error: nextState === TASK_STATES.failed ? 'bunny_task_failed' : null,
            turnId: round.turnId, requestId: null, inputId: null, updatedAtMs: timestamp,
          });
          stateAfter = nextState;
          terminalError = nextState === TASK_STATES.failed ? (round.failure ?? 'bunny_task_failed') : undefined;
        }
        recordTaskEvent(round.sessionId, TASK_EVENT_TYPES.roundEnded, {
          ...(round.turnId ? { turnId: round.turnId } : {}),
          status,
          state: stateAfter,
          ...(requestCreated ? { requestId: requestCreated.requestId } : {}),
          ...(terminalError ? { error: terminalError } : {}),
          ...(roundOutcome ? { outcome: roundOutcome } : {}),
        }, { roundId: round.id, dedupeKey: 'round:' + round.id + ':ended' });
        if (requestCreated) {
          recordTaskEvent(round.sessionId, TASK_EVENT_TYPES.requestCreated, requestCreated, {
            roundId: round.id,
            dedupeKey: 'request:' + requestCreated.requestId + ':created',
          });
        } else if (stateAfter !== TASK_STATES.queued && !WAITING_STATES.has(stateAfter)) {
          recordTaskEnded(round.sessionId, stateAfter, {
            ...(terminalError ? { error: terminalError } : {}),
            roundId: round.id,
            dedupeKey: 'task:ended:round:' + round.id,
          });
        }
        finalized = true;
        releaseSlot(round);
        try { round.release?.(); } catch {}
        await pumpLocked();
      } catch {
        if (!finalized) {
          recordTaskEvent(round.sessionId, TASK_EVENT_TYPES.roundEnded, {
            ...(round.turnId ? { turnId: round.turnId } : {}),
            status: 'failed', state: TASK_STATES.failed, error: 'bunny_task_unavailable',
          }, { roundId: round.id, dedupeKey: 'round:' + round.id + ':ended' });
          recordTaskEnded(round.sessionId, TASK_STATES.failed, {
            error: 'bunny_task_unavailable', roundId: round.id,
            dedupeKey: 'task:ended:round:' + round.id,
          });
        }
        releaseSlot(round);
        try { round.release?.(); } catch {}
        try {
          if (!finalized && store.runtime(round.sessionId)) {
            saveRuntime(round.sessionId, {
              state: TASK_STATES.failed, error: 'bunny_task_unavailable',
              turnId: round.turnId, requestId: null, inputId: null, updatedAtMs: now(),
            });
          }
        } catch {}
      }
    });
  }

  function publicRequest(row) {
    if (row.kind===TASK_REQUEST_KINDS.permission && visiblePermission &&
        !visiblePermission(permissionReceipt(row.sessionId,row.requestId))) return undefined;
    return projectRequest(row);
  }

  async function visibleTaskViews() {
    let views;
    try { views = await tasks.listTasks({ callerSessionId: mainSessionId }); }
    catch { throw failure('bunny_task_unavailable'); }
    if (!Array.isArray(views)) throw failure('bunny_task_unavailable');
    expireRequestsLocked();
    return views;
  }

  // Notification polls need a boolean, not every task's presentation model.
  // Keep the same owner filter, expiry pass and initialization of missing rows.
  // hasActiveTasks also counts approvals and cannot replace this predicate.
  async function hasWakeWork() {
    const views = await visibleTaskViews();
    const timestamp = now();
    const ids = views.map(view => view?.sessionId).filter(id => identifier(id));
    if (!ids.length) return false;
    const states = store.wakeStates(ids);
    let found = false;
    for (const view of views) {
      if (!view || !identifier(view.sessionId)) continue;
      const state = states.get(view.sessionId) ?? ensureRuntime(view, timestamp).state;
      if (state === 'running' || state === 'queued' || state === 'starting' || state === 'recovering') found = true;
    }
    return found;
  }

  async function listTasks({includePreview=false}={}) {
    const views = await visibleTaskViews();
    const timestamp = now();
    const result = [];
    const ids=views.map(v=>v?.sessionId).filter(id=>identifier(id));
    let existing=store.runtimes(ids);
    const missing=views.filter(v=>identifier(v?.sessionId)&&!existing.has(v.sessionId));
    if(missing.length){
      store.seed(missing.map(v=>[v.sessionId,initialState(v)]),timestamp);
      existing=store.runtimes(ids);
    }
    for (const view of views) {
      if (!view || !identifier(view.sessionId)) continue;
      const runtime = existing.get(view.sessionId);
      result.push({
        sessionId: view.sessionId,
        title: view.title ?? '',
        ...(includePreview ? {preview:String(view.assignment?.userWords || view.assignment?.goal || '').slice(0,160)} : {}),
        state: runtime.state,
        ...(runtime.error ? { error: runtime.error } : {}),
        ...(runtime.turnId ? { turnId: runtime.turnId } : {}),
        ...(runtime.requestId ? { requestId: runtime.requestId } : {}),
        updatedAtMs: runtime.updatedAtMs,
        createdAtMs: runtime.createdAtMs,
        ...(view.space ? { space: { ...view.space } } : {}),
        ...(view.worklineId ? { worklineId: view.worklineId } : {}),
        ...(view.model ? { model: view.model } : {}),
        ...(view.modelError ? { modelError: view.modelError } : {}),
      });
    }
    return result;
  }

  // An interruption targets the displayed round and its exact input queue.
  // A stale tap must never stop the next turn or discard a later message.
  function editable(inputs) {
    return inputs.filter(input => !input.queueRequestId.startsWith('peer-wake-') && input.kind === TASK_INPUT_KINDS.append && [TASK_INPUT_STATES.pending,TASK_INPUT_STATES.held].includes(input.state));
  }

  const setPosition = rawDb.prepare('INSERT OR REPLACE INTO bunny_task_order VALUES (?,?)');
  function move(inputs, from, to) {
    const ordered = editable(inputs);
    if (!Number.isInteger(from) || !ordered[from] || !Number.isInteger(to) || !ordered[to]) {
      throw failure('version_conflict');
    }
    const [item] = ordered.splice(from, 1);
    ordered.splice(to, 0, item);
    store.atomic(() => ordered.forEach((input, index) => setPosition.run(input.inputId, index + 1)));
  }

  function controlSnapshot(view, runtime) {
    const saved = store.heldInputs(view.sessionId);
    if (![TASK_STATES.queued, TASK_STATES.running].includes(runtime.state) &&
        !WAITING_STATES.has(runtime.state) &&
        !(saved.length && ['failed','stopped','completed'].includes(runtime.state))) return {};
    const inputs = [...store.pendingInputs(view.sessionId), ...saved];
    const version = queueKey('interrupt', view.sessionId, runtime.state, runtime.turnId,
      runtime.requestId, runtime.updatedAtMs, view.assignment?.pendingStart?.queuedAt,
      ...inputs.map(input => input.state + ':' + input.inputId));
    return {
      interruptVersion: version,
      queuedHeld: editable(inputs).map(input => input.state === TASK_INPUT_STATES.held),
      queuedMessages: editable(inputs).map(input => input.content.slice(0, 240)),
      ...(editable(inputs).some(i=>i.extras?.selections)?{queuedSelections:editable(inputs).map(i=>i.extras?.selections??[])}:{}),
      queuedFiles: editable(inputs).map(input => input.extras?.name ?? ''),
    };
  }

  async function changeQueue({ sessionId, version, index, to, op }) {
    if (!identifier(sessionId) || !identifier(version) || !Number.isInteger(index)) throw failure('bunny_task_invalid');
    return withControl(async () => {
      requireOpen();
      const view = await requireTaskView(sessionId);
      const runtime = ensureRuntime(view);
      if (controlSnapshot(view, runtime).interruptVersion !== version) throw failure('version_conflict');
      const inputs = store.pendingInputs(sessionId);
      const input = editable([...inputs,...store.heldInputs(sessionId)])[index];
      if (!input) throw failure('version_conflict');
      if (op === 'move') {
        if (input.state === 'held') throw failure('version_conflict');
        move(inputs, index, to);
        return { moved:true };
      }
      if (!['cancel', 'edit'].includes(op)) throw failure('bunny_task_invalid');
      const timestamp = now();
      store.atomic(() => {
        store.inputState(input.inputId, TASK_INPUT_STATES.cancelled, { nowMs:timestamp });
        if (input.state !== 'held' && runtime.state === TASK_STATES.queued && inputs.length === 1 && !view.assignment?.pendingStart) {
          saveRuntime(sessionId, { state:TASK_STATES.stopped, updatedAtMs:timestamp, inputId:null });
        }
      });
      return op === 'edit' ? { text:input.content, ...(input.extras?.selections?{selections:input.extras.selections}:{}), quote:input.extras?.quote, file:input.extras?.name } : { cancelled:true };
    });
  }

  async function interrupt({ sessionId, version, advance = false, index = 0 } = {}) {
    if (!identifier(sessionId) || !identifier(version) || typeof advance !== 'boolean') {
      throw failure('bunny_task_invalid');
    }
    let settling;
    await withControl(async () => {
      requireOpen();
      const view = await requireTaskView(sessionId);
      expireRequestsLocked();
      const runtime = ensureRuntime(view);
      const snapshot = controlSnapshot(view, runtime);
      if (version !== snapshot.interruptVersion) throw failure('version_conflict');
      const timestamp = now();
      if (!advance && ['failed','stopped','completed'].includes(runtime.state)) throw failure('version_conflict');
      if (advance && snapshot.queuedHeld[index]) {
        if (!Number.isInteger(index) || !['failed','stopped','completed'].includes(runtime.state) ||
            rounds.has(sessionId) || view.assignment?.completion?.state === 'cancelled' ||
            view.assignment?.completion?.state === 'taken_over') throw failure('version_conflict');
        const item = editable([...store.pendingInputs(sessionId),...store.heldInputs(sessionId)])[index];
        store.atomic(()=>{
          store.inputState(item.inputId, TASK_INPUT_STATES.pending, {nowMs:timestamp});
          saveRuntime(sessionId,{state:TASK_STATES.queued,error:null,updatedAtMs:timestamp});
        });
        await pumpLocked();
        return;
      }
      if (runtime.state === TASK_STATES.running) {
        const round = rounds.get(sessionId);
        if (!round || round.sessionId !== sessionId || round.turnId !== runtime.turnId ||
            !round.turnId || round.finished || round.interrupting ||
            (advance && !snapshot.queuedMessages.length)) throw failure('version_conflict');
        const inputs = store.pendingInputs(sessionId);
        const selected=advance && editable(inputs)[index];
        if (advance && (!selected || round.permission)) throw failure('version_conflict');
        if (selected && !selected.extras && selected.queueRequestId.startsWith('task-append-') && canSteer(round)) {
          (round.steerIds??=new Set()).add(selected.inputId);
          return;
        }
        const aborted = await ingress.abort(sessionId, 'user_stop', round.turnId);
        if (aborted !== true && !(round.itemId && await ingress.cancelQueued(sessionId, round.itemId))) {
          throw failure('bunny_task_busy');
        }
        if (advance && index !== 0) move(inputs, index, 0);
        round.interrupting = true;
        if (!advance) store.atomic(()=>{
          store.holdAppends(sessionId, timestamp);
          closeApprovals(sessionId);
          store.cancelPendingInputs(sessionId, timestamp);
        });
        settling = round.settled;
        // finishRound owns the terminal state. Do not wait under the control lock.
        return;
      }
      if (advance) throw failure('version_conflict');
      if (view.assignment?.pendingStart) {
        await repo.clearPendingStart(sessionId, view.worklineId ? { spaceId: view.worklineId } : {});
      }
      const request = runtime.requestId && store.request(runtime.requestId);
      store.atomic(() => {
        store.holdAppends(sessionId, timestamp);
        closeApprovals(sessionId);
        store.cancelPendingInputs(sessionId, timestamp);
        store.cancelSessionRequests(sessionId, timestamp);
        saveRuntime(sessionId, { state: TASK_STATES.stopped, error: null,
          requestId: null, inputId: null, updatedAtMs: timestamp });
      });
      if (request) {
        recordTaskEvent(sessionId, TASK_EVENT_TYPES.requestResolved, {
          requestId: request.requestId, kind: request.kind, status: TASK_REQUEST_STATUSES.cancelled,
        }, { dedupeKey: 'request:' + request.requestId + ':status:cancelled' });
      }
      recordTaskEnded(sessionId, TASK_STATES.stopped, { dedupeKey: 'task:ended:' + version });
      await pumpLocked();
    });
    if (settling) await settling;
    return { sessionId, state: store.runtime(sessionId)?.state };
  }


  function chiefVersion(view,runtime) {
    return controlSnapshot(view,runtime).interruptVersion ||
      [runtime.state,runtime.turnId,runtime.updatedAtMs].join(':');
  }

  async function accept(sessionId,version,summary,stillValid=()=>true) {
    if (summary!==undefined && (typeof summary!=='string'||!summary.trim()||summary.length>1000))
      throw failure('bunny_task_invalid');
    return withControl(async () => {
      requireOpen();
      const view=await requireTaskView(sessionId);
      const runtime=ensureRuntime(view);
      if (runtime.state!==TASK_STATES.completed || !runtime.turnId || view.assignment?.completion ||
          rounds.has(sessionId) || store.pendingInputCount(sessionId) || chiefVersion(view,runtime)!==version || !stillValid())
        throw failure('version_conflict');
      const closed=await repo.close(sessionId,{state:'completed',by:'user',at:now(),reason:'user_marked',...(summary?{summary:summary.trim()}:{})});
      if (closed?.completion?.state!=='completed') throw failure('bunny_task_unavailable');
    });
  }

  async function getTask(sessionId) {
    let view;
    try { view = await requireTaskView(sessionId); }
    catch (error) {
      if (error?.code === 'bunny_task_not_found' || error?.message === 'bunny_task_not_found') return undefined;
      throw error;
    }
    expireRequestsLocked();
    const runtime = ensureRuntime(view);
    const request = runtime.requestId ? store.request(runtime.requestId) : undefined;
    return {
      ...controlSnapshot(view, runtime),
      sessionId: view.sessionId,
      title: view.title ?? '',
      state: runtime.state,
      ...(runtime.error ? { error: runtime.error } : {}),
      ...(runtime.turnId ? { turnId: runtime.turnId } : {}),
      ...(runtime.requestId ? { requestId: runtime.requestId } : {}),
      ...(request && WAITING_STATES.has(runtime.state) &&
          (request.status === TASK_REQUEST_STATUSES.pending ||
            (request.kind === TASK_REQUEST_KINDS.ask && request.status === TASK_REQUEST_STATUSES.skipped))
        ? { pendingRequest: publicRequest(request) } : {}),
      updatedAtMs: runtime.updatedAtMs,
      createdAtMs: runtime.createdAtMs,
      ...(view.space ? { space: { ...view.space } } : {}),
      ...(view.worklineId ? { worklineId: view.worklineId } : {}),
      ...(view.model ? { model: view.model } : {}),
      ...(view.modelError ? { modelError: view.modelError } : {}),
      assignment: cloneJson(view.assignment),
    };
  }

  function listRequests(sessionId) {
    if (sessionId !== undefined && !identifier(sessionId)) throw failure('bunny_task_invalid');
    expireRequestsLocked();
    const rows = sessionId === undefined ? store.allRequests() : store.sessionRequests(sessionId);
    return rows.map(publicRequest).filter(Boolean);
  }

  async function append({ sessionId, text, requestId, extras, interruptVersion, preferSteering, rework, expectedVersion, scheduled, peerWake, onPeerQueued, onUserAppend, onUserConstraint } = {}) {
    if (!identifier(sessionId)) throw failure('bunny_task_invalid');
    const content = cleanText(text, TASK_LIMITS.text);
    const id = requestId === undefined || requestId === null || requestId === ''
      ? randomUUID().replaceAll('-', '') : cleanRequestId(requestId);
    let steer;
    const result = await withControl(async () => {
      requireOpen();
      const view = await requireTaskView(sessionId);
      expireRequestsLocked();
      let runtime = ensureRuntime(view);
      if (expectedVersion !== undefined && chiefVersion(view,runtime) !== expectedVersion) throw failure('version_conflict');
      if (runtime.state === TASK_STATES.cancelled) throw failure('bunny_task_cancelled');
      const completion = view.assignment?.completion;
      if (completion?.state === 'cancelled' || completion?.state === 'taken_over') {
        saveRuntime(sessionId, { state: TASK_STATES.cancelled, error: null, requestId: null, updatedAtMs: now() });
        throw failure('bunny_task_cancelled');
      }
      // Only the internal review hook can request a rework. Recheck inside
      // the scheduler lock to avoid crossing a user append, stop or cleanup.
      if (rework && (runtime.state !== (rework.recovery === true ? TASK_STATES.failed : TASK_STATES.completed) || runtime.turnId !== rework.turnId ||
          rounds.has(sessionId) || store.pendingInputCount(sessionId) || store.heldInputs(sessionId).length || !rework.valid())) {
        throw failure('version_conflict');
      }
      if (peerWake && (!expectedVersion || !requestId || extras || scheduled || rework || completion ||
          runtime.state!==TASK_STATES.completed || rounds.has(sessionId) || store.pendingInputCount(sessionId) ||
          !validPeerWake?.(sessionId,id))) throw failure('version_conflict');
      const queueRequestId = peerWake ? queueKey('peer-wake',sessionId,id) : rework ? queueKey('review-rework', sessionId, rework.turnId) : queueKey('task-append', sessionId, id);
      const existing = store.inputByQueue(sessionId, queueRequestId);
      if (existing) {
        if (existing.kind === TASK_INPUT_KINDS.append && existing.content === content &&
            JSON.stringify(existing.extras) === JSON.stringify(extras)) {
          await pumpLocked();
          return { sessionId, requestId: id, kind: TASK_INPUT_KINDS.append, reused: true };
        }
        throw failure('bunny_task_invalid');
      }
      if (store.pendingInputCount(sessionId) + store.heldInputs(sessionId).length >= TASK_LIMITS.pendingInputs) throw failure('bunny_task_busy');
      const timestamp = now();
      const activeHere = rounds.has(sessionId);
      const immediate = interruptVersion && activeHere && runtime.state === TASK_STATES.running &&
        controlSnapshot(view, runtime).interruptVersion === interruptVersion;
      let inserted;
      store.atomic(() => {
        if (scheduled) {
          if (!['completed','failed','stopped'].includes(runtime.state) ||
              rounds.has(sessionId) || store.pendingInputCount(sessionId) || !scheduled.valid(view))
            throw failure('bunny_task_busy');
          scheduled.bind();
        }
        rework?.reserve?.();
        inserted = store.inputInsert({
          sessionId, kind: TASK_INPUT_KINDS.append, content, queueRequestId, extras,
          ...(peerWake ? {requestRef:id} : {}),
          state: TASK_INPUT_STATES.pending, createdAtMs: timestamp, updatedAtMs: timestamp,
        });
        if (peerWake) onPeerQueued?.(view);
        if (!peerWake && !scheduled && !rework) {
          // Notify the host of direct user input before
          // admission, including turns with a quote or an attachment.
          onUserConstraint?.(sessionId, content);
          if (!extras) onUserAppend?.(inserted);
        }
        const nextState = WAITING_STATES.has(runtime.state)
          ? runtime.state
          : activeHere ? TASK_STATES.running : TASK_STATES.queued;
        saveRuntime(sessionId, { state: nextState, error: null, updatedAtMs: timestamp });
      });
      if (extras?.scope && typeof releaseInput === 'function') reservations.set(inserted.inputId, inserted.extras);
      runtime = store.runtime(sessionId);
      // Chief may steer an approved, version-bound instruction. It must
      // never force-cancel a running tool or a pending permission to do so.
      const soft = preferSteering === true && expectedVersion && activeHere &&
        runtime.state === TASK_STATES.running;
      if (immediate || soft) {
        const active=rounds.get(sessionId);
        if (canSteer(active) && !extras && !scheduled && !peerWake && !rework) {
          (active.steerIds??=new Set()).add(inserted.inputId);
          return {sessionId,requestId:id,kind:TASK_INPUT_KINDS.append,reused:false,advanced:true,steering:'pending'};
        }
        if (!immediate || active?.permission) return {sessionId,requestId:id,kind:TASK_INPUT_KINDS.append,reused:false};
        const snapshot = controlSnapshot(view, runtime);
        steer = { sessionId, version:snapshot.interruptVersion, advance:true, index:editable(store.pendingInputs(sessionId)).findIndex(i=>i.inputId===inserted.inputId) };
      }
      await pumpLocked();
      return { sessionId, requestId: id, kind: TASK_INPUT_KINDS.append, reused: false };
    });
    // Enqueue first. Never abort a newer turn or retry a committed append.
    if (steer) {
      try { await interrupt(steer); return { ...result, advanced:true }; }
      catch { return { ...result, advanced:false }; }
    }
    return result;
  }

  async function answerRequest({ requestId, text } = {}) {
    if (!identifier(requestId)) throw failure('bunny_task_invalid');
    const answer = cleanText(text, TASK_LIMITS.answer);
    return withControl(async () => {
      requireOpen();
      expireRequestsLocked();
      const request = store.request(requestId);
      if (!request) throw failure('bunny_task_request_closed');
      if (request.kind !== TASK_REQUEST_KINDS.ask) throw failure('bunny_task_request_mismatch');
      if (request.status === TASK_REQUEST_STATUSES.expired) throw failure('bunny_task_request_expired');
      if (request.status !== TASK_REQUEST_STATUSES.pending) {
        throw failure('bunny_task_request_closed');
      }
      const view = await requireTaskView(request.sessionId);
      const runtime = ensureRuntime(view);
      if (runtime.state === TASK_STATES.cancelled) throw failure('bunny_task_cancelled');
      if (runtime.state !== TASK_STATES.waitingAnswer || runtime.requestId !== requestId) {
        throw failure('bunny_task_request_mismatch');
      }
      const timestamp = now();
      if (timestamp >= request.expiresAtMs) {
        expireRequestsLocked();
        throw failure('bunny_task_request_expired');
      }
      const {selections}=JSON.parse(request.payloadJson);
      const queueRequestId = queueKey('task-answer', request.sessionId, requestId);
      store.atomic(() => {
        if (!store.resolveRequest(requestId, TASK_REQUEST_STATUSES.answered, timestamp, { answer })) {
          throw failure('bunny_task_request_closed');
        }
        store.inputInsert({
          sessionId: request.sessionId, kind: TASK_INPUT_KINDS.answer, content: answer, requestRef: requestId,
          ...(selections?{extras:{selections}}:{}),
          queueRequestId, state: TASK_INPUT_STATES.pending, createdAtMs: timestamp, updatedAtMs: timestamp,
        });
        saveRuntime(request.sessionId, {
          state: TASK_STATES.queued, error: null, requestId: null, inputId: null, updatedAtMs: timestamp,
        });
      });
      recordTaskEvent(request.sessionId, TASK_EVENT_TYPES.requestResolved, {
        requestId, kind: request.kind, status: TASK_REQUEST_STATUSES.answered, answer,
      }, {
        dedupeKey: 'request:' + requestId + ':status:' + TASK_REQUEST_STATUSES.answered,
        maxString: TASK_LIMITS.answer,
      });
      await pumpLocked();
      return { requestId, sessionId: request.sessionId, status: TASK_REQUEST_STATUSES.answered };
    });
  }

  async function resolvePermission({ requestId, decision, sessionId, version, automaticMode, digest, targetVersion, turnId } = {}) {
    if (!identifier(requestId)) throw failure('bunny_task_invalid');
    if (decision !== 'allow' && decision !== 'deny') throw failure('bunny_task_decision_invalid');
    // Independent owner lookups must not block decisions for other sessions.
    // Re-read the mutable request and runtime under the scheduler lock.
    requireOpen();
    const prior=store.request(requestId);
    if (!prior) throw failure('bunny_task_request_closed');
    const view=await requireTaskView(prior.sessionId);
    if (view.sessionId!==prior.sessionId || view.assignment?.assignerSessionId!==mainSessionId)
      throw failure('bunny_task_request_mismatch');
    return withControl(async () => {
      requireOpen();
      expireRequestsLocked();
      const request = store.request(requestId);
      if (!request) throw failure('bunny_task_request_closed');
      if ((sessionId !== undefined && sessionId !== request.sessionId) ||
          (version !== undefined && version !== request.version)) throw failure('bunny_task_request_mismatch');
      if (request.kind !== TASK_REQUEST_KINDS.permission) throw failure('bunny_task_request_mismatch');
      if (request.status === TASK_REQUEST_STATUSES.expired) throw failure('bunny_task_request_expired');
      if (request.status !== TASK_REQUEST_STATUSES.pending) throw failure('bunny_task_request_closed');
      if (request.expiresAtMs !== undefined && now() >= request.expiresAtMs) {
        expireRequestsLocked();
        throw failure('bunny_task_request_expired');
      }
      let payload;
      try { payload = JSON.parse(request.payloadJson); } catch { payload = undefined; }
      const ask = payload?.ask;
      if (!isPlainObject(ask) || !isPlainObject(ask.permission)) throw failure('bunny_task_request_unavailable');
      if ((digest!==undefined && digest!==ask.permission.digest) ||
          (targetVersion!==undefined && targetVersion!==ask.permission.targetVersion) ||
          (turnId!==undefined && turnId!==request.turnId)) throw failure('bunny_task_request_mismatch');
      if (typeof claimPermission !== 'function') throw failure('bunny_task_request_unavailable');
      if (request.sessionId!==prior.sessionId || request.turnId!==prior.turnId) throw failure('bunny_task_request_mismatch');
      const runtime = ensureRuntime(view);
      if (runtime.state === TASK_STATES.cancelled) throw failure('bunny_task_cancelled');
      if (runtime.state !== TASK_STATES.waitingApproval || runtime.requestId !== requestId || runtime.turnId!==request.turnId) {
        throw failure('bunny_task_request_mismatch');
      }
      const timestamp = now();
      if (automaticMode !== undefined && automaticMode !== currentPermissionMode())
        throw failure('bunny_task_request_mismatch');
      const queueRequestId = queueKey('task-permission', request.sessionId, requestId);
      const allow = decision === 'allow';
      store.atomic(() => {
        if (!store.resolvePendingRequest(requestId, TASK_REQUEST_STATUSES.answered, timestamp, { decision })) {
          throw failure('bunny_task_request_closed');
        }
        const projection = projectRequest(store.request(requestId));
        let claimed;
        try { claimed = claimPermission({ request: projection, ask: cloneJson(ask), decision, automaticMode, nowMs: timestamp }); }
        catch (error) {
          if (typeof error?.message === 'string' && error.message.startsWith('permission_')) {
            throw failure(error.message === 'permission_expired' ? 'bunny_task_request_expired' : 'bunny_task_request_closed');
          }
          throw failure('bunny_task_request_unavailable');
        }
        if (claimed && typeof claimed.then === 'function') throw failure('bunny_task_request_unavailable');
        if (!claimed || typeof claimed !== 'object' ||
            typeof claimed.action !== 'string' || !isPlainObject(claimed.params) ||
            typeof claimed.digest !== 'string' || typeof claimed.allow !== 'boolean' ||
            claimed.allow !== allow) throw failure('bunny_task_request_unavailable');
        const permission = {
          requestId, action: claimed.action, params: cloneJson(claimed.params),
          digest: claimed.digest, targetVersion: claimed.targetVersion ?? null, allow,
        };
        const content = allow ? '允许该操作，请继续。' : '拒绝该操作，请不要再执行它。';
        store.inputInsert({
          sessionId: request.sessionId, kind: TASK_INPUT_KINDS.permission, content, requestRef: requestId,
          permissionJson: JSON.stringify(permission), queueRequestId,
          ...(allow && payload.selections?{extras:{selections:payload.selections}}:{}),
          state: TASK_INPUT_STATES.pending, createdAtMs: timestamp, updatedAtMs: timestamp,
        });
        store.requestOutcome(requestId, allow ? null : 'denied');
        saveRuntime(request.sessionId, {
          state: TASK_STATES.queued, error: null, requestId: null, inputId: null, updatedAtMs: timestamp,
        });
      });
      recordTaskEvent(request.sessionId, TASK_EVENT_TYPES.requestResolved, {
        requestId, kind: request.kind, status: TASK_REQUEST_STATUSES.answered, decision,
        ...(allow ? {} : { outcome: 'denied' }),
      }, { dedupeKey: 'request:' + requestId + ':status:' + TASK_REQUEST_STATUSES.answered });
      await pumpLocked();
      return { requestId, sessionId: request.sessionId, status: TASK_REQUEST_STATUSES.answered, decision,
        accepted:true, outcome:allow?'claimed':'denied', expiresAt:request.expiresAtMs };
    });
  }

  async function cancelTask(sessionId, expectedVersion) {
    if (!identifier(sessionId)) throw failure('bunny_task_invalid');
    let stoppedRound;
    let stopResult = 'none';
    let result;
    result = await withControl(async () => {
      requireOpen();
      const view = await requireTaskView(sessionId);
      expireRequestsLocked();
      let runtime = ensureRuntime(view);
      if (expectedVersion !== undefined && chiefVersion(view,runtime) !== expectedVersion) throw failure('version_conflict');
      if (runtime.state === TASK_STATES.cancelled) {
        const completion = view.assignment?.completion;
        if (completion?.state !== 'cancelled' && completion?.state !== 'taken_over') {
          try {
            await repo.close(sessionId, { state: 'cancelled', by: 'user', at: now(), reason: 'cancelled' });
          } catch { /* local cancellation remains authoritative */ }
        }
        return { sessionId, state: TASK_STATES.cancelled, reused: true, stop: 'none' };
      }
      if (runtime.state === TASK_STATES.completed || runtime.state === TASK_STATES.failed ||
          runtime.state === TASK_STATES.stopped) {
        // A late stop must never rewrite a single terminal state or its official closure.
        return { sessionId, state: runtime.state, reused: true, stop: 'none' };
      }
      const timestamp = now();
      const requestsToCancel = store.sessionRequests(sessionId).filter(item =>
        item.status === TASK_REQUEST_STATUSES.pending || item.status === TASK_REQUEST_STATUSES.skipped);
      store.atomic(() => {
        closeApprovals(sessionId);
        store.cancelPendingInputs(sessionId, timestamp);
        store.cancelSessionRequests(sessionId, timestamp);
        if (!runtime) {
          runtime = ensureRuntime(view, timestamp);
        }
        saveRuntime(sessionId, {
          state: TASK_STATES.cancelled, error: null, requestId: null, inputId: null, updatedAtMs: timestamp,
        });
      });
      recordTaskEnded(sessionId, TASK_STATES.cancelled, {
        dedupeKey: 'task:ended:cancelled', extra: { reason: 'user' },
      });
      for (const request of requestsToCancel) {
        recordTaskEvent(sessionId, TASK_EVENT_TYPES.requestResolved, {
          requestId: request.requestId, kind: request.kind, status: TASK_REQUEST_STATUSES.cancelled,
        }, { dedupeKey: 'request:' + request.requestId + ':status:' + TASK_REQUEST_STATUSES.cancelled });
      }
      const round = rounds.get(sessionId);
      if (round) {
        round.cancelRequested = true;
        stoppedRound = round;
        if (round.turnId) {
          try {
            const aborted = await ingress.abort(sessionId, 'user_stop', round.turnId);
            if (aborted === true) stopResult = 'aborted';
          } catch { stopResult = 'unconfirmed'; }
        }
        if (stopResult !== 'aborted' && round.itemId) {
          try {
            const removed = await ingress.cancelQueued(sessionId, round.itemId);
            if (removed) stopResult = 'cancelled';
          } catch { /* fall through to close */ }
        }
      }
      if (round) {
        // finishRound owns releasing the slot and starting the next task.
      } else {
        await pumpLocked();
      }
      const completion = view.assignment?.completion;
      if (completion?.state !== 'cancelled' && completion?.state !== 'taken_over') {
        try {
          await repo.close(sessionId, { state: 'cancelled', by: 'user', at: now(), reason: 'cancelled' });
        } catch { /* local cancellation remains authoritative */ }
      }
      return { sessionId, state: TASK_STATES.cancelled, reused: false, stop: stopResult };
    });
    if (stoppedRound && (stopResult === 'aborted' || stopResult === 'cancelled') && stoppedRound.settled) {
      await stoppedRound.settled.catch(() => {});
    }
    return result;
  }

  async function recover() {
    return withControl(async () => {
      requireOpen();
      const summary = { completed: 0, failed: 0, stopped: 0, waiting: 0, cleanedQueue: 0 };
      if (typeof recoverDispatch === 'function') await recoverDispatch();
      const timestamp = now();
      store.resetSubmittingInputs(timestamp);
      for (const row of store.runningRuntimes()) {
        if (rounds.has(row.sessionId)) continue;
        let view;
        try { view = await requireTaskView(row.sessionId); }
        catch { continue; }
        let actual;
        if (row.turnId && typeof turnStatus === 'function') {
          try { actual = await turnStatus(row.sessionId, row.turnId); } catch { actual = undefined; }
        }
        const steered=row.turnId && settleSteer.run(actual==='completed'?'done':'failed',timestamp,row.sessionId,row.turnId,row.turnId).changes;
        const input = row.inputId ? store.input(row.inputId) : undefined;
        let recoveredOutcome;
        if (input?.kind === TASK_INPUT_KINDS.permission && input.requestRef && readPermission) {
          recoveredOutcome = settledOutcome(permissionReceipt(row.sessionId, input.requestRef));
          store.requestOutcome(input.requestRef, recoveredOutcome);
        }
        if (input && input.queueItemId && actual !== 'completed') {
          try {
            const removed = await ingress.cancelQueued(row.sessionId, input.queueItemId);
            if (removed) summary.cleanedQueue += 1;
          } catch { /* recovery never replays */ }
        }
        if (input) {
          store.inputState(input.inputId, actual === 'completed' ? TASK_INPUT_STATES.done : TASK_INPUT_STATES.failed, { nowMs: timestamp });
        }
        // A fresh, read-only continuation can only follow an orphaned model
        // boundary. Never resubmit the original input or an approved action.
        if(!steered && actual==='failed' && row.turnId && !row.requestId && !view.assignment?.pendingStart &&
           !view.assignment?.completion && !input?.extras && !input?.permissionJson &&
           (!input || input.kind===TASK_INPUT_KINDS.append) &&
           !store.pendingInputCount(row.sessionId) && resumeReadOnly?.(row.sessionId,row.turnId)){
          const queueRequestId=queueKey('resume-read',row.sessionId,row.turnId);
          if(!store.inputByQueue(row.sessionId,queueRequestId)){
            store.atomic(()=>{
              store.inputInsert({sessionId:row.sessionId,kind:TASK_INPUT_KINDS.append,
                content:'[系统恢复] 上轮在只读分析时中断。根据原任务核对已有结果并汇报。需要新操作时请询问用户。本条不是用户授权。',
                requestRef:row.turnId,queueRequestId,state:TASK_INPUT_STATES.pending,
                createdAtMs:timestamp,updatedAtMs:timestamp});
              saveRuntime(row.sessionId,{state:TASK_STATES.queued,error:null,requestId:null,inputId:null,updatedAtMs:timestamp});
            });
            summary.resumed=(summary.resumed??0)+1;
            continue;
          }
        }
        const next = actual === 'completed'
          ? { state: TASK_STATES.completed, error: null }
          : actual === 'aborted'
            ? { state: TASK_STATES.stopped, error: null }
            : { state: TASK_STATES.failed, error: 'bunny_task_interrupted' };
        if (actual === 'completed') summary.completed += 1;
        else if (actual === 'aborted') summary.stopped += 1;
        else summary.failed += 1;
        if (actual !== 'completed') store.holdAppends(row.sessionId,timestamp);
        saveRuntime(row.sessionId, { ...next, requestId: null, inputId: null, updatedAtMs: timestamp });
        recordTaskEnded(row.sessionId, next.state, {
          ...(next.error ? { error: next.error } : {}),
          dedupeKey: 'task:ended:recovered:' + (row.turnId ?? row.sessionId),
          extra: {
            recovered: true,
            ...(recoveredOutcome ? {outcome:recoveredOutcome} : {}),
            ...(row.turnId ? { turnId: row.turnId } : {}),
          },
        });
        if (view.assignment?.pendingStart) {
          try {
            await repo.clearPendingStart(row.sessionId, {
              ...(view.worklineId ? { spaceId: view.worklineId } : {}),
            });
          } catch { /* pendingStart will be reconciled on the next recovery */ }
        }
      }
      expireRequestsLocked();
      for (const row of store.waitingRuntimes()) {
        const request = row.requestId ? store.request(row.requestId) : undefined;
        if (!request) {
          const pendingInputs = store.pendingInputs(row.sessionId);
          saveRuntime(row.sessionId, pendingInputs.length
            ? { state: TASK_STATES.queued, error: null, requestId: null, updatedAtMs: timestamp }
            : { state: TASK_STATES.failed, error: 'bunny_task_request_unavailable', requestId: null, updatedAtMs: timestamp });
          if (!pendingInputs.length) {
            recordTaskEnded(row.sessionId, TASK_STATES.failed, {
              error: 'bunny_task_request_unavailable',
              dedupeKey: 'task:ended:recovery-missing:' + (row.requestId ?? row.sessionId),
              extra: { recovered: true },
            });
          }
          continue;
        }
        if (request.kind === TASK_REQUEST_KINDS.ask &&
            (request.status === TASK_REQUEST_STATUSES.pending || request.status === TASK_REQUEST_STATUSES.skipped)) {
          summary.waiting += 1;
          continue;
        }
        if (request.kind === TASK_REQUEST_KINDS.permission && request.status === TASK_REQUEST_STATUSES.pending) {
          summary.waiting += 1;
          continue;
        }
        if (request.status === TASK_REQUEST_STATUSES.answered &&
            store.pendingInputs(row.sessionId).length > 0) {
          saveRuntime(row.sessionId, { state: TASK_STATES.queued, error: null, requestId: null, updatedAtMs: timestamp });
          continue;
        }
        if (request.kind === TASK_REQUEST_KINDS.permission && request.status === TASK_REQUEST_STATUSES.expired) {
          store.holdAppends(row.sessionId,timestamp);
          saveRuntime(row.sessionId, { state: TASK_STATES.failed, error: 'permission_expired', requestId: null, updatedAtMs: timestamp });
          recordTaskEnded(row.sessionId, TASK_STATES.failed, {
            error: 'permission_expired',
            dedupeKey: 'task:ended:request:' + request.requestId,
            extra: { recovered: true },
          });
        } else {
          saveRuntime(row.sessionId, { state: TASK_STATES.failed, error: 'bunny_task_request_unavailable', requestId: null, updatedAtMs: timestamp });
          recordTaskEnded(row.sessionId, TASK_STATES.failed, {
            error: 'bunny_task_request_unavailable',
            dedupeKey: 'task:ended:recovery-unavailable:' + (row.requestId ?? row.sessionId),
            extra: { recovered: true },
          });
        }
      }
      await pumpLocked();
      return summary;
    });
  }

  async function close() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      // Wait for in-flight admission to publish its receipt, but never hold
      // the control lock while awaiting finishRound.
      await controlChain;
      await Promise.all([...rounds.values()].map(async round => {
        try {
          if (round.turnId) await ingress.abort(round.sessionId, 'user_stop', round.turnId);
        } catch { /* shutdown continues */ }
        try {
          if (round.itemId) await ingress.cancelQueued(round.sessionId, round.itemId);
        } catch { /* shutdown continues */ }
        await round.settled?.catch(() => {});
      }));
      await controlChain;
      await sweepGrants();
    })();
    return closePromise;
  }

  function noteRun(sessionId, run) {
    const activeRound = rounds.get(sessionId);
    if (!activeRound || activeRound.sessionId !== sessionId || activeRound.finished) return;
    if (run?.failure) activeRound.failure=run.failure;
    activeRound.ask = run?.ask;
    activeRound.fileIds = Array.isArray(run?.fileIds) ? [...run.fileIds] : [];
    const outcome = run?.permissionResultOutcome;
    const recorded = run?.permissionOutcome;
    activeRound.permissionOutcome = typeof outcome === 'string' && !recorded?.outcome
      ? { ...(recorded ?? {}), outcome }
      : recorded;
  }

  function noteReply(sessionId, turnId, ids) {
    const activeRound = rounds.get(sessionId);
    if (!activeRound || activeRound.sessionId !== sessionId) return;
    if (activeRound.turnId && turnId && activeRound.turnId !== turnId) return;
    if (Array.isArray(ids)) activeRound.replyIds = ids.filter(id => typeof id === 'string' && id);
  }

  function roundFor(sessionId) {
    const round = rounds.get(sessionId);
    if (!round || round.sessionId !== sessionId || round.finished) throw failure('bunny_task_unavailable');
    return {
      runId: round.id,
      ...(round.queueRequestId.startsWith('peer-wake-')?{peerWake:round.requestRef}:{}),
      ...(round.queueRequestId.startsWith('resume-read-')?{recovery:round.requestRef}:{}),
      ...(round.extras ? { extras: cloneJson(round.extras) } : {}),
      kind: round.kind,
      role: 'task',
      permissionMode: round.permissionMode,
      ...(round.systemPrompt ? { systemPrompt: round.systemPrompt } : {}),
      ...(round.permission ? { permission: cloneJson(round.permission) } : {}),
    };
  }

  function dispatchReady(item) {
    const activeRound = rounds.get(item?.sessionId);
    if (!activeRound || activeRound.finished) return false;
    return item?.sessionId === activeRound.sessionId && item?.clientRequestId === activeRound.queueRequestId;
  }

  return Object.freeze({
    append,
    answerRequest,
    interrupt, changeQueue, accept, takeSteering, restoreSteering,
    // Admission is already durable but fenced. Serialize the final CAS with
    // user append, cancellation and restart without taking over a live round.
    closeForSuccessor(id,version,child,valid) {
      return withControl(async()=>{
        requireOpen();
        const view=await requireTaskView(id);
        const runtime=ensureRuntime(view);
        if(![TASK_STATES.failed,TASK_STATES.stopped].includes(runtime.state) ||
          runtime.requestId || rounds.has(id) || store.pendingInputCount(id) || view.assignment?.completion ||
          chiefVersion(view,runtime)!==version || !valid()) throw failure('version_conflict');
        const result=await repo.close(id,{state:'taken_over',reason:'taken_over',by:'assigner',at:now(),successorSessionId:child});
        if(result?.completion?.successorSessionId!==child) throw failure('bunny_task_unavailable');
        saveRuntime(id,{state:TASK_STATES.cancelled,requestId:null,updatedAtMs:now()});
      });
    },
    cancelTask,
    close,
    dispatchReady,
    getTask,
    async composerModel(sessionId) {
      requireOpen();
      const view=await requireTaskView(sessionId);
      if(view.sessionId!==sessionId || ['taken_over','cancelled'].includes(view.assignment?.completion?.state) ||
         store.runtime(sessionId)?.state===TASK_STATES.cancelled) throw failure('bunny_task_closed');
      return modelForSession(view.session);
    },
    kick() {
      if (closed) return Promise.resolve();
      return withControl(async () => { if (!closed) await pumpLocked(); });
    },
    listRequests,
    pendingPermissionVersion({sessionId,requestId,turnId}) {
      const current=store.runtime(sessionId);
      const request=store.request(requestId);
      if (current?.state===TASK_STATES.waitingApproval && current.requestId===requestId &&
          current.turnId===turnId && request?.sessionId===sessionId && request.turnId===turnId &&
          request.kind===TASK_REQUEST_KINDS.permission && request.status===TASK_REQUEST_STATUSES.pending)
        return request.version;
    },
    listWaitingTasks() {
      expireRequestsLocked();
      return store.waitingTasks();
    },
    hasActiveTasks() { return store.hasActiveTasks(); },
    listTasks,
    hasWakeWork,
    noteReply,
    noteRun,
    recover,
    resolvePermission,
    roundFor,
  });
}
