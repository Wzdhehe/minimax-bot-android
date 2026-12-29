// SPDX-License-Identifier: AGPL-3.0-only
// Mobile task event projection and read-only queries. Official Assignment
// tables stay authoritative for task identity/state and scalar lifecycle
// events; this module stores sanitized, displayable task detail events in a
// separate local table keyed by the same task session ID so cursor replay
// can never cross task boundaries.
import { criterionText } from './bunny-assignments.mjs';

const failure = code => Object.assign(new Error(code), { code });

const isPlainObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const finiteTimestamp = value => Number.isSafeInteger(value) && value > 0;

export const TASK_EVENT_TABLE = 'bunny_task_events';

export const TASK_EVENT_TYPES = Object.freeze({
  taskCreated: 'task.created',
  roundStarted: 'round.started',
  roundEnded: 'round.ended',
  taskEnded: 'task.ended',
  messageUser: 'message.user',
  messageAssistant: 'message.assistant',
  thinkingSummary: 'thinking.summary',
  toolStarted: 'tool.started',
  toolFinished: 'tool.finished',
  artifactDelivered: 'artifact.delivered',
  requestCreated: 'request.created',
  requestResolved: 'request.resolved',
});

const EVENT_TYPE_SET = new Set(Object.values(TASK_EVENT_TYPES));

export const TASK_EVENT_LIMITS = Object.freeze({
  defaultLimit: 50,
  maxLimit: 100,
  defaultTaskLimit: 100,
  maxTaskLimit: 200,
  maxString: 8000,
  maxMessageString: 16000,
  maxThinkingString: 4000,
  maxPayloadBytes: 60000,
  maxArray: 50,
  maxKeys: 64,
  maxDepth: 6,
  maxKeyLength: 128,
  maxDedupeLength: 128,
});

const SENSITIVE_KEYS = new Set([
  'authorization', 'proxyauthorization', 'apikey', 'xapikey', 'accesstoken', 'refreshtoken',
  'idtoken', 'token', 'secret', 'secretkey', 'clientsecret', 'privatekey', 'password',
  'passwd', 'credential', 'credentials', 'cookie', 'setcookie', 'headers', 'header',
  'reasoning', 'reasoningcontent', 'reasoningsummary', 'thinking', 'thought', 'thoughts',
  'hiddenthinking', 'systemprompt', 'system', 'raw', 'rawrequest', 'rawresponse',
  'requestheaders', 'responseheaders', 'workspacedir', 'workspace', 'workdir', 'hostpath',
  'absolutepath', 'privatepath', 'cwd', 'homedir', 'sessiontoken',
]);

const normalizeKey = key => key.toLowerCase().replace(/[^a-z0-9]/g, '');

function redactText(text) {
  let out = text;
  const rules = [
    [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[redacted]'],
    [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
    [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
    [/\b["']?(?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]'],
    [/\b["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|auth(?:orization)?|password|passwd|secret|cookie)["']?\s*[:=]\s*["']?[^\s"'`,;]+/gi, match => {
      const index = match.search(/[:=]/);
      return index >= 0 ? match.slice(0, index) + '=[redacted]' : '[redacted]';
    }],
    [/(\b(?:https?|ftp|wss?):\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@'],
    [/file:\/\/[^\s"'<>|,;)]+/gi, '[path]'],
    [/(^|[^A-Za-z0-9])([A-Za-z]:[\\/][^\s"'<>|,;)]*)/g, (_, lead) => lead + '[path]'],
    [/\\\\[^\s"'<>|,;)]+/g, '[path]'],
    [/(^|[\s"'(])(~\/[^\s"'<>|,;)]*)/g, (_, lead) => lead + '[path]'],
    [/(?<![A-Za-z0-9_:/])\/(?:Users|home|root|tmp|var|etc|data|storage|sdcard|mnt|opt|private|run|proc|system)\/[^\s"'<>|,;)]*/g, '[path]'],
  ];
  for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement);
  return out;
}

function sanitizeString(value, maxString, state) {
  let text = redactText(value);
  if (text.length > maxString) {
    state.truncated = true;
    text = maxString > 1 ? text.slice(0, maxString - 1) + '…' : '…';
  }
  return text;
}

export function safeText(value, maxString) {
  if (typeof value !== 'string') return '';
  return sanitizeString(value, maxString, { truncated: false });
}

function sanitizeValue(value, options, state, depth, seen) {
  if (typeof value === 'string') return sanitizeString(value, options.maxString, state);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw failure('bunny_task_event_invalid');
    return value;
  }
  if (typeof value !== 'object') throw failure('bunny_task_event_invalid');
  if (depth >= options.maxDepth) {
    state.truncated = true;
    return '[truncated]';
  }
  if (seen.has(value)) throw failure('bunny_task_event_invalid');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > options.maxArray) state.truncated = true;
      const out = [];
      for (const item of value.slice(0, options.maxArray)) {
        if (item === undefined) continue;
        out.push(sanitizeValue(item, options, state, depth + 1, seen));
      }
      return out;
    }
    if (!isPlainObject(value)) throw failure('bunny_task_event_invalid');
    const keys = Object.keys(value);
    if (keys.length > options.maxKeys) state.truncated = true;
    const entries = [];
    for (const key of keys.slice(0, options.maxKeys)) {
      const item = value[key];
      if (item === undefined || !key) continue;
      if (key.length > options.maxKeyLength) {
        state.truncated = true;
        continue;
      }
      if (SENSITIVE_KEYS.has(normalizeKey(key))) {
        entries.push([key, '[redacted]']);
        continue;
      }
      entries.push([key, sanitizeValue(item, options, state, depth + 1, seen)]);
    }
    return Object.fromEntries(entries);
  } finally {
    seen.delete(value);
  }
}

export function projectAskCard(ask) {
  if (!isPlainObject(ask)) return { steps: [] };
  const steps = [];
  if (Array.isArray(ask.steps)) {
    for (const rawStep of ask.steps.slice(0, 4)) {
      if (!isPlainObject(rawStep)) continue;
      const question = safeText(rawStep.question, 500);
      if (!question) continue;
      const options = [];
      if (Array.isArray(rawStep.options)) {
        for (const rawOption of rawStep.options.slice(0, 8)) {
          if (!isPlainObject(rawOption)) continue;
          const label = safeText(rawOption.label, 200);
          if (!label) continue;
          const description = safeText(rawOption.description ?? '', 300);
          options.push({ label, ...(description ? { description } : {}) });
        }
      }
      steps.push({ question, multiple: rawStep.multiple === true, options });
    }
  }
  const projected = { steps };
  if (steps.length) projected.question = steps[0].question;
  if (isPlainObject(ask.permission)) {
    const permission = ask.permission;
    const safePermission = {};
    if (typeof permission.requestId === 'string' && identifier(permission.requestId)) {
      safePermission.requestId = permission.requestId;
    }
    if (typeof permission.action === 'string' && /^[a-z0-9_]{1,64}$/.test(permission.action)) {
      safePermission.action = permission.action;
    }
    if (permission.risk === 'high' || permission.risk === 'normal') safePermission.risk = permission.risk;
    // Flutter needs only the opaque binding to authorize a native device card.
    if (['android_calendar_list','android_alarm_set','android_clock_read','android_location_get'].includes(safePermission.action) &&
        typeof permission.targetVersion === 'string' && /^[0-9a-f]{64}$/.test(permission.targetVersion)) {
      safePermission.deviceVersion = permission.targetVersion;
    }
    if (finiteTimestamp(permission.expiresAt)) safePermission.expiresAt = permission.expiresAt;
    if (Object.keys(safePermission).length) projected.permission = safePermission;
  }
  return projected;
}

const EVENTS_DDL = `CREATE TABLE IF NOT EXISTS ${TASK_EVENT_TABLE} (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  round_id TEXT,
  dedupe_key TEXT,
  truncated INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
)`;

export function createBunnyTaskEventStore({ rawDb, now = Date.now } = {}) {
  if (!rawDb || typeof rawDb.exec !== 'function' || typeof rawDb.prepare !== 'function' || typeof now !== 'function') {
    throw failure('bunny_task_unavailable');
  }
  let selectByDedupe; let nextSeq; let insertEvent; let selectBySeq; let listPage; let latestStmt;
  try {
    rawDb.exec(EVENTS_DDL);
    rawDb.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${TASK_EVENT_TABLE}_dedupe ON ${TASK_EVENT_TABLE} (session_id, dedupe_key) WHERE dedupe_key IS NOT NULL`);
    selectByDedupe = rawDb.prepare(`SELECT * FROM ${TASK_EVENT_TABLE} WHERE session_id = ? AND dedupe_key = ?`);
    nextSeq = rawDb.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM ${TASK_EVENT_TABLE} WHERE session_id = ?`);
    insertEvent = rawDb.prepare(`INSERT INTO ${TASK_EVENT_TABLE}
      (session_id, seq, type, payload_json, round_id, dedupe_key, truncated, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    selectBySeq = rawDb.prepare(`SELECT * FROM ${TASK_EVENT_TABLE} WHERE session_id = ? AND seq = ?`);
    listPage = rawDb.prepare(`SELECT * FROM ${TASK_EVENT_TABLE} WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`);
    latestStmt = rawDb.prepare(`SELECT COALESCE(MAX(seq), 0) AS latest FROM ${TASK_EVENT_TABLE} WHERE session_id = ?`);
  } catch {
    throw failure('bunny_task_unavailable');
  }
  function rowToEvent(row) {
    if (!row) return undefined;
    let payload;
    try { payload = JSON.parse(row.payload_json); } catch { throw failure('bunny_task_unavailable'); }
    if (!isPlainObject(payload)) throw failure('bunny_task_unavailable');
    return {
      eventId: `${row.session_id}:${Number(row.seq)}`,
      sessionId: row.session_id,
      seq: Number(row.seq),
      type: row.type,
      ...(row.round_id ? { roundId: row.round_id } : {}),
      ...(Number(row.truncated) === 1 ? { truncated: true } : {}),
      payload,
      createdAtMs: Number(row.created_at_ms),
    };
  }
  function append(sessionId, input) {
    if (!identifier(sessionId) || !isPlainObject(input)) throw failure('bunny_task_event_invalid');
    for (const key of Object.keys(input)) {
      if (!['type', 'payload', 'roundId', 'dedupeKey', 'createdAtMs', 'maxString'].includes(key)) {
        throw failure('bunny_task_event_invalid');
      }
    }
    if (typeof input.type !== 'string' || !EVENT_TYPE_SET.has(input.type)) {
      throw failure('bunny_task_event_invalid');
    }
    const payload = input.payload === undefined ? {} : input.payload;
    if (!isPlainObject(payload)) throw failure('bunny_task_event_invalid');
    let roundId;
    if (input.roundId !== undefined && input.roundId !== null) {
      if (!identifier(input.roundId)) throw failure('bunny_task_event_invalid');
      roundId = input.roundId;
    }
    let dedupeKey;
    if (input.dedupeKey !== undefined && input.dedupeKey !== null && input.dedupeKey !== '') {
      if (typeof input.dedupeKey !== 'string' || input.dedupeKey.length > TASK_EVENT_LIMITS.maxDedupeLength ||
          !/^[A-Za-z0-9_.:-]+$/.test(input.dedupeKey)) throw failure('bunny_task_event_invalid');
      dedupeKey = input.dedupeKey;
    }
    const maxString = input.maxString === undefined ? TASK_EVENT_LIMITS.maxString : input.maxString;
    if (!Number.isSafeInteger(maxString) || maxString < 1 || maxString > TASK_EVENT_LIMITS.maxMessageString) {
      throw failure('bunny_task_event_invalid');
    }
    const timestamp = input.createdAtMs === undefined ? now() : input.createdAtMs;
    if (!finiteTimestamp(timestamp)) throw failure('bunny_task_event_invalid');
    if (dedupeKey) {
      const existing = selectByDedupe.get(sessionId, dedupeKey);
      if (existing) return rowToEvent(existing);
    }
    const state = { truncated: false };
    const sanitized = sanitizeValue(payload, {
      maxString,
      maxArray: TASK_EVENT_LIMITS.maxArray,
      maxKeys: TASK_EVENT_LIMITS.maxKeys,
      maxDepth: TASK_EVENT_LIMITS.maxDepth,
      maxKeyLength: TASK_EVENT_LIMITS.maxKeyLength,
    }, state, 0, new WeakSet());
    let payloadJson;
    try { payloadJson = JSON.stringify(sanitized); } catch { throw failure('bunny_task_event_invalid'); }
    if (typeof payloadJson !== 'string' || Buffer.byteLength(payloadJson, 'utf8') > TASK_EVENT_LIMITS.maxPayloadBytes) {
      throw failure('bunny_task_event_invalid');
    }
    let seq;
    try {
      seq = Number(nextSeq.get(sessionId)?.next ?? 1);
      insertEvent.run(sessionId, seq, input.type, payloadJson, roundId ?? null, dedupeKey ?? null,
        state.truncated ? 1 : 0, timestamp);
    } catch {
      if (dedupeKey) {
        try {
          const existing = selectByDedupe.get(sessionId, dedupeKey);
          if (existing) return rowToEvent(existing);
        } catch { /* keep projection unavailable */ }
      }
      throw failure('bunny_task_unavailable');
    }
    return rowToEvent(selectBySeq.get(sessionId, seq));
  }
  function list(sessionId, options = {}) {
    if (!identifier(sessionId) || !isPlainObject(options)) throw failure('bunny_task_invalid');
    for (const key of Object.keys(options)) {
      if (key !== 'afterSeq' && key !== 'limit') throw failure('bunny_task_invalid');
    }
    const afterSeq = options.afterSeq === undefined ? 0 : options.afterSeq;
    const limit = options.limit === undefined ? TASK_EVENT_LIMITS.defaultLimit : options.limit;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw failure('bunny_task_invalid');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > TASK_EVENT_LIMITS.maxLimit) throw failure('bunny_task_invalid');
    let rows;
    try { rows = listPage.all(sessionId, afterSeq, limit + 1); } catch { throw failure('bunny_task_unavailable'); }
    if (!Array.isArray(rows)) throw failure('bunny_task_unavailable');
    const hasMore = rows.length > limit;
    const events = rows.slice(0, limit).map(rowToEvent);
    const nextCursor = events.length ? events.at(-1).seq : afterSeq;
    return { events, nextCursor, hasMore };
  }
  function latestSeq(sessionId) {
    if (!identifier(sessionId)) throw failure('bunny_task_invalid');
    try { return Number(latestStmt.get(sessionId)?.latest ?? 0); }
    catch { throw failure('bunny_task_unavailable'); }
  }
  function latestMany(ids) {
    // Indexed max per visible session in one SQLite call, no event bodies.
    const rows=rawDb.prepare(`SELECT value AS id, (SELECT MAX(seq) FROM ${TASK_EVENT_TABLE}
      WHERE session_id=value) AS latest FROM json_each(?)`).all(JSON.stringify(ids));
    return new Map(rows.map(r=>[r.id,Number(r.latest??0)]));
  }
  return Object.freeze({ append, list, latestSeq, latestMany });
}

function queryFailure(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  return /^bunny_task_[a-z_]+$/.test(message) ? error : failure('bunny_task_unavailable');
}

function projectSpace(space) {
  if (!isPlainObject(space)) return undefined;
  const id = typeof space.id === 'string' && space.id ? safeText(space.id, 128) : undefined;
  const name = typeof space.name === 'string' && space.name ? safeText(space.name, 200) : undefined;
  if (!id && !name) return undefined;
  return { ...(id ? { id } : {}), name: name ?? id };
}

function projectModel(model) {
  if (!isPlainObject(model)) return undefined;
  const projected = {};
  for (const key of ['providerId', 'modelId', 'effectiveModel', 'effort']) {
    if (typeof model[key] === 'string' && model[key].trim()) {
      projected[key] = safeText(model[key], key === 'effectiveModel' ? 400 : key === 'effort' ? 64 : 200);
    }
  }
  if (Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0) projected.contextWindow = model.contextWindow;
  if (Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0) projected.maxTokens = model.maxTokens;
  if (model.available === true || model.available === false) projected.available = model.available;
  return Object.keys(projected).length ? projected : undefined;
}

function projectSummary(view, latestSeq) {
  if (!isPlainObject(view) || !identifier(view.sessionId)) throw failure('bunny_task_unavailable');
  const space = projectSpace(view.space);
  const model = projectModel(view.model);
  const summary = {
    sessionId: view.sessionId,
    title: safeText(typeof view.title === 'string' ? view.title : '', 200),
    state: typeof view.state === 'string' && view.state ? safeText(view.state, 64) : 'queued',
    ...(typeof view.error === 'string' && view.error ? { error: safeText(view.error, 128) } : {}),
    ...(typeof view.turnId === 'string' && view.turnId ? { turnId: safeText(view.turnId, 128) } : {}),
    ...(typeof view.requestId === 'string' && view.requestId ? { requestId: safeText(view.requestId, 128) } : {}),
    createdAtMs: Number.isSafeInteger(view.createdAtMs) && view.createdAtMs > 0 ? view.createdAtMs : 0,
    updatedAtMs: Number.isSafeInteger(view.updatedAtMs) && view.updatedAtMs > 0 ? view.updatedAtMs : 0,
    ...(space ? { space } : {}),
    ...(typeof view.worklineId === 'string' && view.worklineId ? { worklineId: safeText(view.worklineId, 128) } : {}),
    ...(model ? { model } : {}),
    ...(typeof view.modelError === 'string' && view.modelError ? { modelError: safeText(view.modelError, 128) } : {}),
    latestSeq: Number.isSafeInteger(latestSeq) && latestSeq >= 0 ? latestSeq : 0,
  };
  return summary;
}

function projectCompletion(value) {
  if (!isPlainObject(value)) return undefined;
  const projected = {};
  if (typeof value.state === 'string' && value.state) projected.state = safeText(value.state, 64);
  if (typeof value.by === 'string' && value.by) projected.by = safeText(value.by, 64);
  if (Number.isFinite(value.at) && value.at > 0) projected.at = value.at;
  if (typeof value.reason === 'string' && value.reason) projected.reason = safeText(value.reason, 500);
  return Object.keys(projected).length ? projected : undefined;
}

function projectRequest(request, sessionId) {
  if (!isPlainObject(request)) return undefined;
  if (typeof request.sessionId === 'string' && request.sessionId !== sessionId) return undefined;
  const kind = request.kind === 'permission' ? 'permission' : 'ask';
  const status = typeof request.status === 'string' && request.status ? safeText(request.status, 32) : 'pending';
  const projected = {
    requestId: typeof request.requestId === 'string' ? safeText(request.requestId, 128) : '',
    sessionId,
    kind,
    status,
    ...(typeof request.turnId === 'string' && request.turnId ? { turnId: safeText(request.turnId, 128) } : {}),
    ...(typeof request.messageId === 'string' && request.messageId ? { messageId: safeText(request.messageId, 200) } : {}),
    ...(Number.isSafeInteger(request.createdAtMs) && request.createdAtMs > 0 ? { createdAtMs: request.createdAtMs } : {}),
    ...(Number.isSafeInteger(request.expiresAtMs) && request.expiresAtMs > 0 ? { expiresAtMs: request.expiresAtMs } : {}),
    ...(Number.isSafeInteger(request.resolvedAtMs) && request.resolvedAtMs > 0 ? { resolvedAtMs: request.resolvedAtMs } : {}),
    ...(typeof request.answer === 'string' ? { answer: safeText(request.answer, 16000) } : {}),
    ...(typeof request.decision === 'string' && request.decision ? { decision: safeText(request.decision, 32) } : {}),
    ...(typeof request.outcome === 'string' && request.outcome ? { outcome: safeText(request.outcome, 32) } : {}),
    ...(Number.isSafeInteger(request.version) && request.version >= 0 ? { version: request.version } : {}),
  };
  const card = projectAskCard(request.ask);
  if (card.steps.length) projected.steps = card.steps;
  if (card.question) projected.question = card.question;
  if (card.permission) projected.permission = card.permission;
  return projected;
}

function validateEventQuery(options) {
  if (!isPlainObject(options)) throw failure('bunny_task_invalid');
  for (const key of Object.keys(options)) {
    if (key !== 'afterSeq' && key !== 'limit') throw failure('bunny_task_invalid');
  }
  const afterSeq = options.afterSeq === undefined ? 0 : options.afterSeq;
  const limit = options.limit === undefined ? TASK_EVENT_LIMITS.defaultLimit : options.limit;
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw failure('bunny_task_invalid');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > TASK_EVENT_LIMITS.maxLimit) throw failure('bunny_task_invalid');
  return { afterSeq, limit };
}

export function createBunnyTaskEventRecorder({ events, now = Date.now } = {}) {
  if (typeof events?.append !== 'function' || typeof now !== 'function') {
    throw failure('bunny_task_unavailable');
  }
  const toolStarts = new Map();
  // One bounded, transient snapshot per active task. Never allocate a SQLite
  // sequence or advance a read cursor for individual provider deltas.
  const streaming = new Map();
  function clearThinking(sessionId, roundId) {
    if (streaming.get(sessionId)?.roundId === roundId) streaming.delete(sessionId);
  }
  function append(sessionId, event) {
    try {
      const value = events.append(sessionId, event);
      if (value && typeof value.catch === 'function') value.catch(() => {});
      return value;
    } catch {
      return undefined;
    }
  }
  return Object.freeze({
    append,
    taskCreated(sessionId, { title, mainSessionId, spaceName, spaceId, providerId, modelId, queued, reused, scheduleSource } = {}) {
      if (!identifier(sessionId)) return undefined;
      return append(sessionId, {
        type: TASK_EVENT_TYPES.taskCreated,
        payload: {
          title: typeof title === 'string' ? title : '',
          ...(identifier(mainSessionId) ? { mainSessionId } : {}),
          ...(typeof scheduleSource === 'string' ? {scheduleSource} : {}),
          ...(typeof spaceName === 'string' && spaceName ? { spaceName } : {}),
          ...(typeof spaceId === 'string' && spaceId ? { spaceId } : {}),
          ...(typeof providerId === 'string' && providerId ? { providerId } : {}),
          ...(typeof modelId === 'string' && modelId ? { modelId } : {}),
          ...(queued === true ? { queued: true } : {}),
          ...(reused === true ? { reused: true } : {}),
        },
        dedupeKey: 'task:created',
      });
    },
    userMessage(sessionId, { roundId, kind, turnId, messageId, text, quote, file, fileKind, fileSize, selections } = {}) {
      if (!identifier(sessionId) || typeof messageId !== 'string' || !messageId) return undefined;
      return append(sessionId, {
        type: TASK_EVENT_TYPES.messageUser,
        payload: {
          messageId, turnId, text,
          ...(selections?{selections}:{}),
          ...(quote ? { quote: { role: quote.role, text: quote.text,
            ...(typeof quote.messageId === 'string' && quote.messageId ? {messageId:quote.messageId} : {}) } } : {}),
          ...(file ? { file, fileKind, ...(Number.isSafeInteger(fileSize) ? { fileSize } : {}) } : {}),
          ...(typeof kind === 'string' && kind ? { kind } : {}),
        },
        ...(identifier(roundId) ? { roundId } : {}),
        dedupeKey: 'message:' + messageId,
        maxString: TASK_EVENT_LIMITS.maxMessageString,
      });
    },
    assistantMessage(sessionId, { roundId, turnId, messageId, text } = {}) {
      if (!identifier(sessionId) || typeof messageId !== 'string' || !messageId) return undefined;
      return append(sessionId, {
        type: TASK_EVENT_TYPES.messageAssistant,
        payload: { messageId, turnId, text },
        ...(identifier(roundId) ? { roundId } : {}),
        dedupeKey: 'message:' + messageId,
        maxString: TASK_EVENT_LIMITS.maxMessageString,
      });
    },
    clearThinking,
    thinkingProgress(sessionId, roundId, event) {
      if (identifier(sessionId) && identifier(roundId) && typeof event.text === 'string') {
        streaming.set(sessionId, { roundId, step: event.index, text: event.text.slice(0, TASK_EVENT_LIMITS.maxThinkingString),
          truncated: event.truncated || event.text.length > TASK_EVENT_LIMITS.maxThinkingString });
      }
    },
    liveThinking(sessionId) {
      const item = streaming.get(sessionId);
      if (!item) return;
      // Also cover incomplete credentials at a frame boundary.
      const text = item.text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----((?!-----END)[\s\S])*$/i, '[redacted]')
        .replace(/\bsk-[\w-]*$/i, '[redacted]');
      return { ...item, text: safeText(text, TASK_EVENT_LIMITS.maxThinkingString) };
    },
    thinkingSummary(sessionId, { roundId, turnId, index, text, truncated } = {}) {
      if (!identifier(sessionId) || !identifier(roundId)) return undefined;
      if (typeof text !== 'string' || !text.trim()) return undefined;
      clearThinking(sessionId, roundId);
      const step = Number.isSafeInteger(index) && index > 0 ? index : 1;
      return append(sessionId, {
        type: TASK_EVENT_TYPES.thinkingSummary,
        payload: {
          step, text,
          ...(typeof turnId === 'string' && turnId ? { turnId } : {}),
          truncated: truncated === true,
        },
        roundId,
        dedupeKey: 'thinking:' + roundId + ':' + step,
        maxString: TASK_EVENT_LIMITS.maxThinkingString,
      });
    },
    toolCall(sessionId, roundId, event = {}) {
      if (!identifier(sessionId) || !identifier(roundId) || !event || typeof event !== 'object' ||
          !Number.isSafeInteger(event.sequence) || event.sequence < 1) return undefined;
      const toolCallId = roundId + ':' + event.sequence;
      const parent = Number.isSafeInteger(event.parentSequence) && event.parentSequence>0 &&
        event.parentSequence<event.sequence ? {parentToolCallId:roundId+':'+event.parentSequence} : {};
      const name = typeof event.name === 'string' ? event.name : '';
      const permissionRequestId = typeof event.permissionRequestId === 'string' && identifier(event.permissionRequestId)
        ? event.permissionRequestId : undefined;
      if (event.phase === 'started') {
        if (!toolStarts.has(toolCallId)) toolStarts.set(toolCallId, now());
        append(sessionId, {
          type: TASK_EVENT_TYPES.toolStarted,
          payload: {
            toolCallId, ...parent, name, sequence: event.sequence, args: event.args ?? {},
            ...(typeof event.description === 'string' && event.description ? { description: event.description.slice(0, 240) } : {}),
            ...(permissionRequestId ? { permissionRequestId } : {}),
          },
          roundId,
          dedupeKey: 'tool:' + toolCallId + ':started',
          maxString: TASK_EVENT_LIMITS.maxString,
        });
        return toolCallId;
      }
      if (event.phase !== 'finished') return toolCallId;
      const startedAt = toolStarts.get(toolCallId);
      toolStarts.delete(toolCallId);
      const durationMs = typeof startedAt === 'number' && Number.isFinite(startedAt)
        ? Math.max(0, Number(now()) - startedAt) : undefined;
      const status = typeof event.status === 'string' && event.status ? event.status : 'completed';
      append(sessionId, {
        type: TASK_EVENT_TYPES.toolFinished,
        payload: {
          toolCallId, ...parent, name, sequence: event.sequence, status,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(event.error !== undefined ? { error: event.error } : {}),
          ...(event.result !== undefined ? { result: event.result } : {}),
          ...(event.replayed === true ? { replayed: true } : {}),
          ...(permissionRequestId ? { permissionRequestId } : {}),
        },
        roundId,
        dedupeKey: 'tool:' + toolCallId + ':finished',
        maxString: TASK_EVENT_LIMITS.maxMessageString,
      });
      if (status === 'completed') {
        let delivered;
        try { delivered = typeof event.result === 'string' ? JSON.parse(event.result) : event.result; } catch {}
        let artifacts = [];
        if (['deliver_file','write','edit','ubuntu_export'].includes(name) && delivered && typeof delivered === 'object' && delivered.ok === true &&
            typeof delivered.id === 'string' && delivered.id) {
          artifacts = [delivered];
        } else if (name === 'run_code' && delivered && typeof delivered === 'object' && delivered.ok === true &&
            Array.isArray(delivered.published)) {
          artifacts = delivered.published.slice(0, 16);
        }
        artifacts.forEach((artifact, index) => {
          if (!artifact || typeof artifact !== 'object' || typeof artifact.id !== 'string' || !artifact.id) return;
          append(sessionId, {
            type: TASK_EVENT_TYPES.artifactDelivered,
            payload: {
              toolCallId,
              artifactId: artifact.id,
              name: typeof artifact.name === 'string' ? artifact.name : '',
              folder: typeof artifact.folder === 'string' ? artifact.folder : '',
              ...(Number.isFinite(artifact.size) && artifact.size >= 0 ? { size: artifact.size } : {}),
              created: artifact.created === true,
            },
            roundId,
            dedupeKey: 'artifact:' + toolCallId + (name === 'run_code' ? ':' + index : ''),
          });
        });
      }
      return toolCallId;
    },
    close() { toolStarts.clear(); streaming.clear(); },
  });
}

export function createBunnyTaskQuery({ tasks, events, mainSessionId, scheduleOrigin, projectWorkbench } = {}) {
  if (typeof tasks?.listTasks !== 'function' || typeof tasks?.getTask !== 'function' ||
      typeof events?.list !== 'function' || typeof events?.latestSeq !== 'function' ||
      (mainSessionId !== undefined && !identifier(mainSessionId))) {
    throw failure('bunny_task_unavailable');
  }
  const sessionScope = mainSessionId;
  async function listTasks(options = {}, projectPage) {
    if (!isPlainObject(options)) throw failure('bunny_task_invalid');
    for (const key of Object.keys(options)) {
      if (key !== 'limit') throw failure('bunny_task_invalid');
    }
    const limit = options.limit === undefined ? TASK_EVENT_LIMITS.defaultTaskLimit : options.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > TASK_EVENT_LIMITS.maxTaskLimit) {
      throw failure('bunny_task_invalid');
    }
    let views;
    try { views = await tasks.listTasks(); } catch (error) { throw queryFailure(error); }
    if (!Array.isArray(views)) throw failure('bunny_task_unavailable');
    const summaries = [];
    let sequences;
    try { sequences=events.latestMany?.(views.filter(v=>identifier(v?.sessionId)).map(v=>v.sessionId)); }
    catch(error){throw queryFailure(error);}
    for (const view of views) {
      if (!isPlainObject(view) || !identifier(view.sessionId)) continue;
      let latest;
      try { latest = sequences?.get(view.sessionId) ?? events.latestSeq(view.sessionId); } catch (error) { throw queryFailure(error); }
      summaries.push(projectSummary(view, latest));
    }
    summaries.sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.sessionId.localeCompare(right.sessionId));
    if (projectPage) {
      projectWorkbench?.(summaries,false);
      return projectPage(summaries);
    }
    const total = summaries.length;
    const page = summaries.slice(0, limit);
    projectWorkbench?.(page,false);
    return { ...(sessionScope ? { mainSessionId: sessionScope } : {}), tasks: page, hasMore: total > page.length, total };
  }
  async function getTask(options = {}) {
    if (!isPlainObject(options)) throw failure('bunny_task_invalid');
    for (const key of Object.keys(options)) {
      if (key !== 'sessionId' && key !== 'afterSeq' && key !== 'limit') throw failure('bunny_task_invalid');
    }
    if (!identifier(options.sessionId)) throw failure('bunny_task_invalid');
    const sessionId = options.sessionId;
    const { afterSeq, limit } = validateEventQuery({
      ...(options.afterSeq !== undefined ? { afterSeq: options.afterSeq } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
    let view;
    try { view = await tasks.getTask(sessionId); } catch (error) {
      if (error?.message === 'bunny_task_not_found') throw failure('bunny_task_not_found');
      if (error?.message === 'bunny_task_invalid') throw failure('bunny_task_invalid');
      throw failure('bunny_task_unavailable');
    }
    if (!isPlainObject(view) || view.sessionId !== sessionId) throw failure('bunny_task_not_found');
    let latest;
    try { latest = events.latestSeq(sessionId); } catch (error) { throw queryFailure(error); }
    const task = projectSummary(view, latest);
    projectWorkbench?.([task],true);
    if (identifier(view.interruptVersion)) {
      task.interruptVersion = view.interruptVersion;
      if (Array.isArray(view.queuedHeld)) task.queuedHeld = view.queuedHeld.slice(0,32).map(v=>v===true);
      if (Array.isArray(view.queuedSelections)) task.queuedSelections=view.queuedSelections.slice(0,32);
      if (Array.isArray(view.queuedFiles)) task.queuedFiles = view.queuedFiles.slice(0, 32).map(v => safeText(v, 160));
      task.queuedMessages = Array.isArray(view.queuedMessages)
        ? view.queuedMessages.slice(0, 32).filter(v => typeof v === 'string').map(v => safeText(v, 240)) : [];
    }
    const assignment = isPlainObject(view.assignment) ? view.assignment : {};
    if (['routine','consequential'].includes(assignment.reviewRisk)) task.reviewRisk=assignment.reviewRisk;
    if (typeof assignment.goal === 'string' && assignment.goal) task.goal = safeText(assignment.goal, 16000);
    if (typeof assignment.userWords === 'string' && assignment.userWords) task.userWords = safeText(assignment.userWords, 16000);
    task.doneWhen = Array.isArray(assignment.doneWhen)
      ? assignment.doneWhen.slice(0, 32).map(item => criterionText(item)).filter(Boolean).map(text => safeText(text, 2000))
      : [];
    if (typeof assignment.requestId === 'string') {
      const origin = scheduleOrigin?.(assignment.requestId);
      if (Number.isSafeInteger(origin?.slot)) {
        task.scheduledAtMs = origin.slot;
        task.provenance = {source:'cron', producerId:'cron:'+origin.job,
          routingFingerprint:'cron:'+origin.job+':'+assignment.requestId, sourceContext:{cronId:origin.job,runId:assignment.requestId}};
      }
    }
    if (Number.isSafeInteger(assignment.assignedAt) && assignment.assignedAt > 0) task.assignedAtMs = assignment.assignedAt;
    const completion = projectCompletion(assignment.completion);
    if (completion) task.completion = completion;
    const pendingRequest = projectRequest(view.pendingRequest, sessionId);
    if (pendingRequest) task.pendingRequest = pendingRequest;
    let page;
    try { page = events.list(sessionId, { afterSeq, limit }); } catch (error) { throw queryFailure(error); }
    if (!page || !Array.isArray(page.events) || typeof page.hasMore !== 'boolean') {
      throw failure('bunny_task_unavailable');
    }
    let lastSeq = afterSeq;
    for (const event of page.events) {
      if (!isPlainObject(event) || event.sessionId !== sessionId ||
          !Number.isSafeInteger(event.seq) || event.seq <= lastSeq) {
        throw failure('bunny_task_unavailable');
      }
      lastSeq = event.seq;
    }
    const nextCursor = page.events.length ? lastSeq : afterSeq;
    return { ...(sessionScope ? { mainSessionId: sessionScope } : {}), task, events: page.events, nextCursor, hasMore: page.hasMore };
  }
  async function listPendingRequests() {
    let summaries;
    // Candidates only. getTask below rechecks session scope and current status.
    try {
      summaries = typeof tasks.listWaitingTasks === 'function'
        ? await tasks.listWaitingTasks() : await tasks.listTasks();
    } catch (error) { throw queryFailure(error); }
    if (!Array.isArray(summaries)) throw failure('bunny_task_unavailable');
    const pending = [];
    for (const summary of summaries) {
      if (!isPlainObject(summary) || !identifier(summary.sessionId)) continue;
      if (summary.state !== 'waiting_approval' && summary.state !== 'waiting_answer') continue;
      let view;
      try { view = await tasks.getTask(summary.sessionId); } catch { continue; }
      if (!isPlainObject(view) || view.sessionId !== summary.sessionId) continue;
      if (view.state !== 'waiting_approval' && view.state !== 'waiting_answer') continue;
      const request = projectRequest(view.pendingRequest, summary.sessionId);
      if (!request || !request.requestId) continue;
      if (request.status !== 'pending' && !(request.kind === 'ask' && request.status === 'skipped')) continue;
      let latest;
      try { latest = events.latestSeq(summary.sessionId); } catch (error) { throw queryFailure(error); }
      const task = projectSummary(view, latest);
      pending.push({
        task: {
          sessionId: task.sessionId,
          title: task.title,
          state: task.state,
          ...(task.error ? { error: task.error } : {}),
          ...(task.space ? { space: task.space } : {}),
          updatedAtMs: task.updatedAtMs,
          latestSeq: task.latestSeq,
        },
        request,
      });
    }
    pending.sort((left, right) =>
      (left.request.createdAtMs ?? 0) - (right.request.createdAtMs ?? 0) ||
      left.task.sessionId.localeCompare(right.task.sessionId) ||
      left.request.requestId.localeCompare(right.request.requestId));
    return pending;
  }
  return Object.freeze({ listTasks, getTask, listPendingRequests });
}
