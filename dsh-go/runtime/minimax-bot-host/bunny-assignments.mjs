// SPDX-License-Identifier: AGPL-3.0-only
// Mobile composition for the official Assignment repository. All task state
// lives in the official Bunny/primary stores; this module only adds the
// idempotency log and orchestration needed by the mobile host.
import { randomUUID } from 'node:crypto';
import { mkdir as fsMkdir, rm as fsRm } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

const failure = code => Object.assign(new Error(code), { code });
const assignmentError = code => failure(code);

export const DEFAULT_INTERNAL_SPACE_NAME = '内部空间';
export const SPACE_ARTIFACTS_DIR = 'artifacts';
export const ASSIGNMENT_CREATE_TABLE = 'bunny_assignment_creates';
export const ASSIGNMENT_CREATE_STATES = Object.freeze({
  prepared: 'prepared',
  sessionCreated: 'session_created',
  complete: 'complete',
  cleanupPending: 'cleanup_pending',
});

export const ASSIGNMENT_CREATE_LIMITS = Object.freeze({
  title: 200,
  content: 16000,
  userWords: 16000,
  doneWhenItems: 32,
  doneWhenItem: 2000,
  requestId: 128,
  space: 128,
  identifier: 128,
  providerId: 200,
  modelId: 200,
  effort: 64,
  contextWindow: 2147483647,
});

const CHECK_MARK = /\s*⟦check:(\{.*\})⟧\s*$/u;
const CHECK_KINDS = new Set(['file_exists', 'contains', 'not_contains', 'heading']);
const ALLOWED_INPUT_KEYS = new Set([
  'callerSessionId', 'title', 'content', 'doneWhen', 'userWords', 'requestId', 'space', 'model', 'reviewRisk',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function nonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
}

function checkIdentifier(value) {
  if (typeof value !== 'string' || value.length > ASSIGNMENT_CREATE_LIMITS.identifier ||
      !/^[A-Za-z0-9_-]+$/u.test(value)) throw assignmentError('bunny_assignment_invalid');
  return value;
}

function checkCheckObject(check) {
  if (!isPlainObject(check) || !CHECK_KINDS.has(check.kind)) {
    throw assignmentError('bunny_assignment_invalid');
  }
  const keys = Object.keys(check);
  if (keys.some(key => !['kind', 'file', 'all', 'any'].includes(key))) {
    throw assignmentError('bunny_assignment_invalid');
  }
  if (!nonEmptyText(check.file)) throw assignmentError('bunny_assignment_invalid');
  const texts = value => Array.isArray(value) && value.length > 0 &&
    value.every(item => nonEmptyText(item));
  if ((check.kind === 'contains' || check.kind === 'heading') && !texts(check.all)) {
    throw assignmentError('bunny_assignment_invalid');
  }
  if (check.kind === 'not_contains' && !texts(check.any)) {
    throw assignmentError('bunny_assignment_invalid');
  }
  if (check.kind === 'file_exists' && (check.all !== undefined || check.any !== undefined)) {
    throw assignmentError('bunny_assignment_invalid');
  }
  return {
    kind: check.kind,
    file: check.file.trim(),
    ...(check.all !== undefined ? { all: check.all.map(item => item.trim()) } : {}),
    ...(check.any !== undefined ? { any: check.any.map(item => item.trim()) } : {}),
  };
}

/** Official task-input.ts stored form: plain text or text plus its check mark. */
export function storedCriterion(item) {
  if (typeof item === 'string') {
    if (!nonEmptyText(item)) throw assignmentError('bunny_assignment_invalid');
    return item.trim();
  }
  if (!isPlainObject(item) || !nonEmptyText(item.text) || !isPlainObject(item.check)) {
    throw assignmentError('bunny_assignment_invalid');
  }
  if (Object.keys(item).some(key => !['text', 'check'].includes(key))) {
    throw assignmentError('bunny_assignment_invalid');
  }
  const check = checkCheckObject(item.check);
  const stored = `${item.text.trim()} ⟦check:${JSON.stringify(check)}⟧`;
  if (stored.length > ASSIGNMENT_CREATE_LIMITS.doneWhenItem) {
    throw assignmentError('bunny_assignment_invalid');
  }
  return stored;
}

/** Official done-checks.ts criterionText: strip a valid trailing check mark. */
export function criterionText(raw) {
  if (typeof raw !== 'string') return '';
  const match = CHECK_MARK.exec(raw);
  if (!match?.[1]) return raw.trim();
  try {
    const parsed = JSON.parse(match[1]);
    if (isPlainObject(parsed) && CHECK_KINDS.has(parsed.kind) && nonEmptyText(parsed.file)) {
      const texts = value => Array.isArray(value) && value.length > 0 &&
        value.every(item => nonEmptyText(item));
      const valid = parsed.kind === 'file_exists' ||
        ((parsed.kind === 'contains' || parsed.kind === 'heading') && texts(parsed.all)) ||
        (parsed.kind === 'not_contains' && texts(parsed.any));
      if (valid) return raw.slice(0, match.index).trim();
    }
  } catch { /* malformed mark stays plain text */ }
  return raw.trim();
}

/** Official task-input.ts assignmentEntryName: `<sid8>-<slug>`. */
export function assignmentEntryName(sessionId, title) {
  const slug = String(title)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'task';
  return `${String(sessionId).replace(/^mvs_/, '').slice(0, 8)}-${slug}`;
}

export function normalizeCreateInput(input, { allowModel = true } = {}) {
  if (!isPlainObject(input)) throw assignmentError('bunny_assignment_invalid');
  for (const key of Object.keys(input)) {
    if (!ALLOWED_INPUT_KEYS.has(key) || (!allowModel && key === 'model')) {
      throw assignmentError('bunny_assignment_invalid');
    }
  }
  if (input.reviewRisk !== undefined && !['routine','consequential'].includes(input.reviewRisk))
    throw assignmentError('bunny_assignment_invalid');
  const callerSessionId = checkIdentifier(input.callerSessionId);
  const text = (value, limit, name) => {
    if (!nonEmptyText(value)) throw assignmentError('bunny_assignment_invalid');
    const trimmed = value.trim();
    if (trimmed.length > limit) throw assignmentError('bunny_assignment_invalid');
    return trimmed;
  };
  const title = text(input.title, ASSIGNMENT_CREATE_LIMITS.title, 'title');
  const content = text(input.content, ASSIGNMENT_CREATE_LIMITS.content, 'content');
  const userWords = text(input.userWords, ASSIGNMENT_CREATE_LIMITS.userWords, 'userWords');
  if (!Array.isArray(input.doneWhen) || input.doneWhen.length < 1 ||
      input.doneWhen.length > ASSIGNMENT_CREATE_LIMITS.doneWhenItems) {
    throw assignmentError('bunny_assignment_invalid');
  }
  const doneWhen = input.doneWhen.map(item => {
    const stored = storedCriterion(item);
    if (stored.length > ASSIGNMENT_CREATE_LIMITS.doneWhenItem) {
      throw assignmentError('bunny_assignment_invalid');
    }
    return stored;
  });
  if (!nonEmptyText(input.requestId)) throw assignmentError('bunny_assignment_invalid');
  const requestId = input.requestId.trim();
  if (requestId.length > ASSIGNMENT_CREATE_LIMITS.requestId) {
    throw assignmentError('bunny_assignment_invalid');
  }
  let space;
  if (input.space !== undefined) {
    if (!nonEmptyText(input.space)) throw assignmentError('bunny_assignment_invalid');
    space = input.space.trim();
    if (space.length > ASSIGNMENT_CREATE_LIMITS.space) {
      throw assignmentError('bunny_assignment_invalid');
    }
  }
  return {
    callerSessionId, title, content, doneWhen, userWords, requestId,
    ...(space !== undefined ? { space } : {}),
    ...(input.reviewRisk ? {reviewRisk:input.reviewRisk} : {}),
    ...(allowModel && input.model !== undefined ? { model: input.model } : {}),
  };
}

export function normalizeModel(input) {
  if (!isPlainObject(input)) throw failure('bunny_model_unavailable');
  const providerId = input.providerId;
  const modelId = input.modelId;
  if (!nonEmptyText(providerId) || !nonEmptyText(modelId)) {
    throw failure('bunny_model_unavailable');
  }
  const provider = providerId.trim();
  const model = modelId.trim();
  if (provider.length > ASSIGNMENT_CREATE_LIMITS.providerId ||
      model.length > ASSIGNMENT_CREATE_LIMITS.modelId) {
    throw failure('bunny_model_unavailable');
  }
  let effort;
  const rawEffort = input.effort ?? input.thinking?.effort;
  if (rawEffort !== undefined && rawEffort !== null) {
    if (typeof rawEffort !== 'string' || !rawEffort.trim() ||
        rawEffort.trim().length > ASSIGNMENT_CREATE_LIMITS.effort) {
      throw failure('bunny_model_unavailable');
    }
    effort = rawEffort.trim();
  }
  const positiveInt = (value, max) => {
    if (value === undefined || value === null) return undefined;
    if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
      throw failure('bunny_model_unavailable');
    }
    return value;
  };
  const contextWindow = positiveInt(input.contextWindow, ASSIGNMENT_CREATE_LIMITS.contextWindow);
  const maxTokens = positiveInt(input.maxTokens, ASSIGNMENT_CREATE_LIMITS.contextWindow);
  return Object.freeze({
    providerId: provider, modelId: model,
    ...(effort !== undefined ? { effort } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  });
}

function modelSelection(model) {
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    ...(model.effort !== undefined ? { thinking: { effort: model.effort } } : {}),
    ...(model.contextWindow !== undefined ? { contextLimit: model.contextWindow } : {}),
  };
}

function modelFromSession(session) {
  const effectiveModel = typeof session?.effectiveModel === 'string' ? session.effectiveModel : '';
  const slash = effectiveModel.indexOf('/');
  const providerId = slash > 0 ? effectiveModel.slice(0, slash) : '';
  const modelId = slash > 0 ? effectiveModel.slice(slash + 1) : '';
  if (!nonEmptyText(providerId) || !nonEmptyText(modelId)) {
    return { effectiveModel: effectiveModel || null, available: false, error: 'bunny_model_unavailable' };
  }
  const thinking = isPlainObject(session.effectiveModelThinking) ? session.effectiveModelThinking : undefined;
  const effort = typeof thinking?.effort === 'string' && thinking.effort.trim() ? thinking.effort.trim() : undefined;
  const contextWindow = Number.isSafeInteger(session.effectiveModelContextWindow) &&
    session.effectiveModelContextWindow > 0 ? session.effectiveModelContextWindow : undefined;
  const maxTokens = Number.isSafeInteger(session.effectiveModelMaxOutputTokens) &&
    session.effectiveModelMaxOutputTokens > 0 ? session.effectiveModelMaxOutputTokens : undefined;
  return {
    providerId, modelId, effectiveModel,
    ...(effort !== undefined ? { effort } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
  };
}

const CREATE_LOG_SQL = `CREATE TABLE IF NOT EXISTS ${ASSIGNMENT_CREATE_TABLE} (
  caller_session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  state TEXT NOT NULL,
  session_id TEXT,
  space_id TEXT,
  workspace_dir TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (caller_session_id, request_id)
)`;

function createCreationLog(rawDb) {
  if (typeof rawDb?.exec !== 'function' || typeof rawDb?.prepare !== 'function') {
    throw failure('bunny_assignment_unavailable');
  }
  try {
    rawDb.exec(CREATE_LOG_SQL);
  } catch {
    throw failure('bunny_assignment_unavailable');
  }
  const rowFrom = row => row ? {
    callerSessionId: row.caller_session_id,
    requestId: row.request_id,
    state: row.state,
    sessionId: row.session_id ?? undefined,
    spaceId: row.space_id ?? undefined,
    workspaceDir: row.workspace_dir ?? undefined,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  } : undefined;
  return {
    get(callerSessionId, requestId) {
      try {
        return rowFrom(rawDb.prepare(
          `SELECT caller_session_id, request_id, state, session_id, space_id, workspace_dir, created_at_ms, updated_at_ms FROM ${ASSIGNMENT_CREATE_TABLE} WHERE caller_session_id = ? AND request_id = ?`,
        ).get(callerSessionId, requestId));
      } catch { throw failure('bunny_assignment_unavailable'); }
    },
    list() {
      try {
        const rows = rawDb.prepare(
          `SELECT caller_session_id, request_id, state, session_id, space_id, workspace_dir, created_at_ms, updated_at_ms FROM ${ASSIGNMENT_CREATE_TABLE} ORDER BY created_at_ms, caller_session_id, request_id`,
        ).all();
        return Array.isArray(rows) ? rows.map(rowFrom) : [];
      } catch { throw failure('bunny_assignment_unavailable'); }
    },
    insert(row) {
      try {
        rawDb.prepare(
          `INSERT INTO ${ASSIGNMENT_CREATE_TABLE} (caller_session_id, request_id, state, session_id, space_id, workspace_dir, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(row.callerSessionId, row.requestId, row.state,
          row.sessionId ?? null, row.spaceId ?? null, row.workspaceDir ?? null,
          row.createdAtMs, row.updatedAtMs);
      } catch { throw failure('bunny_assignment_unavailable'); }
    },
    update(row) {
      try {
        rawDb.prepare(
          `UPDATE ${ASSIGNMENT_CREATE_TABLE} SET state = ?, session_id = ?, space_id = ?, workspace_dir = ?, updated_at_ms = ? WHERE caller_session_id = ? AND request_id = ?`,
        ).run(row.state, row.sessionId ?? null, row.spaceId ?? null, row.workspaceDir ?? null,
          row.updatedAtMs, row.callerSessionId, row.requestId);
      } catch { throw failure('bunny_assignment_unavailable'); }
    },
    remove(callerSessionId, requestId) {
      try {
        rawDb.prepare(
          `DELETE FROM ${ASSIGNMENT_CREATE_TABLE} WHERE caller_session_id = ? AND request_id = ?`,
        ).run(callerSessionId, requestId);
      } catch { throw failure('bunny_assignment_unavailable'); }
    },
  };
}

export function createBunnyAssignments({
  repo, records, sessions, worklines, rawDb, now = Date.now, createId, held = () => false, heldRequests, spaceLinks,
  createPurpose, parsePurpose, renderTaskFirstMessage, checkModel,
  defaultSpaceName = DEFAULT_INTERNAL_SPACE_NAME,
  mkdir = path => fsMkdir(path, { recursive: true }),
  removeDir = path => fsRm(path, { recursive: true, force: true }),
  storeAvailable = () => true,
} = {}) {
  if (typeof repo?.get !== 'function' || typeof repo?.list !== 'function' ||
      typeof repo?.openInSpace !== 'function' || typeof repo?.deleteForSession !== 'function' ||
      typeof records?.createSession !== 'function' ||
      typeof sessions?.get !== 'function' || typeof sessions?.delete !== 'function' ||
      typeof worklines?.list !== 'function' || typeof worklines?.directory !== 'function' ||
      typeof worklines?.sessionSpace !== 'function' ||
      typeof createPurpose !== 'function' || typeof parsePurpose !== 'function' ||
      typeof renderTaskFirstMessage !== 'function' || typeof now !== 'function' ||
      typeof mkdir !== 'function' || typeof removeDir !== 'function') {
    throw failure('bunny_assignment_unavailable');
  }
  if (!nonEmptyText(defaultSpaceName)) throw failure('bunny_assignment_unavailable');
  const makeId = createId ?? (() => randomUUID().replaceAll('-', ''));
  const log = createCreationLog(rawDb);
  const locks = new Map();

  async function withLock(key, run) {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise(done => { release = done; });
    locks.set(key, current);
    await previous;
    try { return await run(); }
    finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  }

  const lockKey = (callerSessionId, requestId) => callerSessionId + '\u0000' + requestId;

  async function listSpaces() {
    let rows;
    try { rows = await worklines.list(); }
    catch { throw failure('bunny_assignment_space_unavailable'); }
    if (!Array.isArray(rows)) throw failure('bunny_assignment_space_unavailable');
    return rows;
  }

  async function resolveSpace(selector) {
    const rows = await listSpaces();
    if (selector !== undefined) {
      const match = rows.find(row => row?.id === selector) ?? rows.find(row => row?.name === selector);
      if (!match) throw failure('bunny_assignment_space_missing');
      return match;
    }
    const existing = rows.find(row => row?.name === defaultSpaceName);
    if (existing) return existing;
    try {
      const created = await worklines.create({ name: defaultSpaceName, goal: '' });
      if (!created?.id) throw failure('bunny_assignment_space_unavailable');
      return created;
    } catch (error) {
      if (error?.code === 'WORKLINE_ALREADY_EXISTS' && error.status === 409) {
        const again = await listSpaces();
        const found = again.find(row => row?.name === defaultSpaceName);
        if (found) return found;
      }
      if (error?.code === 'bunny_assignment_space_unavailable') throw error;
      throw failure('bunny_assignment_space_unavailable');
    }
  }

  async function requireCaller(callerSessionId) {
    let caller;
    try { caller = await sessions.get(callerSessionId); }
    catch { throw failure('bunny_assignment_forbidden'); }
    if (!caller || caller.archived === true || caller.agentName !== 'bunny' ||
        caller.sessionType !== 'root' || caller.sessionKind !== 'conversation' ||
        (caller.parentSessionId !== null && caller.parentSessionId !== undefined)) {
      throw failure('bunny_assignment_forbidden');
    }
    let asTask;
    try { asTask = await repo.get(callerSessionId); }
    catch { throw failure('bunny_assignment_unavailable'); }
    if (asTask !== undefined) throw failure('bunny_assignment_forbidden');
    return caller;
  }

  function safeSessionSpace(sessionId) {
    try {
      const value = worklines.sessionSpace(sessionId);
      return typeof value === 'string' && value ? value : undefined;
    } catch { return undefined; }
  }

  async function spaceView(spaceId,spaces) {
    if (!spaceId) return undefined;
    let rows;
    try { rows = spaces ?? await listSpaces(); } catch { return { id: spaceId, name: spaceId }; }
    const row = spaces ? spaces.get(spaceId) : rows.find(item => item?.id === spaceId);
    return row ? { id: row.id, name: row.name ?? row.id, ...(row.goal ? {goal:row.goal} : {}) } : { id: spaceId, name: spaceId };
  }

  async function acceptedFor(session, assignment, reused, spaceIdHint) {
    const spaceId = safeSessionSpace(session.sessionId) ?? spaceIdHint;
    const space = await spaceView(spaceId);
    return {
      sessionId: session.sessionId,
      title: session.title ?? '',
      ...(space ? { space } : {}),
      executionLocation: { directory: session.workspaceDir, label: space?.name ?? 'space' },
      worklineId: spaceId,
      agentName: session.agentName,
      status: 'accepted',
      reused,
      reportBack: assignment.reportBack === true,
      ...(assignment.pendingStart ? { queued: true } : {}),
    };
  }

  function assertConfinedWorkspace(spaceId, workspaceDir, sessionId) {
    if (typeof workspaceDir !== 'string' || !workspaceDir) return false;
    let spaceDir;
    try { spaceDir = worklines.directory(spaceId); }
    catch { return false; }
    if (typeof spaceDir !== 'string' || !spaceDir) return false;
    const root = resolve(join(spaceDir, SPACE_ARTIFACTS_DIR));
    const target = resolve(workspaceDir);
    if (!target.startsWith(root + sep)) return false;
    const sid8 = String(sessionId ?? '').replace(/^mvs_/, '').slice(0, 8);
    if (!/^[0-9a-f]{8}$/u.test(sid8)) return false;
    return basename(target).startsWith(sid8 + '-');
  }

  async function cleanupLogRow(row, knownSession) {
    if (!row?.sessionId) return true;
    if (!storeAvailable()) throw failure('bunny_assignment_unavailable');
    let session = knownSession;
    if (session === undefined) {
      try { session = await sessions.get(row.sessionId); }
      catch { return false; }
    }
    try { await repo.deleteForSession(row.sessionId); }
    catch { return false; }
    if (!storeAvailable()) throw failure('bunny_assignment_unavailable');
    if (session) {
      try { await sessions.delete(row.sessionId); }
      catch { return false; }
    }
    if (row.spaceId && row.workspaceDir) {
      if (assertConfinedWorkspace(row.spaceId, row.workspaceDir, row.sessionId)) {
        try { await removeDir(row.workspaceDir); }
        catch { return false; }
      }
    }
    return true;
  }

  async function completeLog(callerSessionId, requestId, sessionId, spaceId, workspaceDir, existing) {
    const timestamp = now();
    const row = {
      callerSessionId, requestId, state: ASSIGNMENT_CREATE_STATES.complete,
      sessionId, spaceId, workspaceDir,
      createdAtMs: existing?.createdAtMs ?? timestamp, updatedAtMs: timestamp,
    };
    if (existing) log.update(row);
    else log.insert(row);
    return row;
  }

  async function reconcileLocked(callerSessionId, requestId) {
    let existingLog = log.get(callerSessionId, requestId);
    let matches = [];
    try {
      matches = await repo.list({ request: { assignerSessionId: callerSessionId, requestId } });
      if (!Array.isArray(matches)) throw Error('invalid_list');
    } catch { throw failure('bunny_assignment_unavailable'); }
    if (matches.length) {
      const chosen = matches.find(item => existingLog && item.sessionId === existingLog.sessionId) ?? matches[0];
      if (existingLog && existingLog.sessionId && existingLog.sessionId !== chosen.sessionId) {
        const cleaned = await cleanupLogRow(existingLog);
        if (!cleaned) {
          try { log.update({ ...existingLog, state: ASSIGNMENT_CREATE_STATES.cleanupPending, updatedAtMs: now() }); }
          catch { /* keep original error */ }
          throw failure('bunny_assignment_outcome_unknown');
        }
        log.remove(callerSessionId, requestId);
        existingLog = undefined;
      }
      const session = await sessions.get(chosen.sessionId);
      if (!session) {
        const row = existingLog ?? {
          callerSessionId, requestId, state: ASSIGNMENT_CREATE_STATES.sessionCreated,
          sessionId: chosen.sessionId, spaceId: safeSessionSpace(chosen.sessionId),
          workspaceDir: undefined, createdAtMs: now(), updatedAtMs: now(),
        };
        const cleaned = await cleanupLogRow(row, null);
        if (!cleaned) throw failure('bunny_assignment_outcome_unknown');
        const fresh = log.get(callerSessionId, requestId);
        if (fresh) log.remove(callerSessionId, requestId);
        return { status: 'cleared' };
      }
      await completeLog(callerSessionId, requestId, chosen.sessionId,
        safeSessionSpace(chosen.sessionId) ?? existingLog?.spaceId,
        session.workspaceDir, existingLog);
      return { status: 'reused', session, assignment: chosen.assignment,
        spaceId: safeSessionSpace(chosen.sessionId) ?? existingLog?.spaceId };
    }
    if (!existingLog) return { status: 'none' };
    let session;
    if (existingLog.sessionId) {
      try { session = await sessions.get(existingLog.sessionId); }
      catch { throw failure('bunny_assignment_unavailable'); }
    }
    let task;
    if (existingLog.sessionId) {
      try { task = await repo.get(existingLog.sessionId); }
      catch { throw failure('bunny_assignment_unavailable'); }
      if (!storeAvailable()) throw failure('bunny_assignment_unavailable');
    }
    if (task && session) {
      log.update({ ...existingLog, state: ASSIGNMENT_CREATE_STATES.complete, updatedAtMs: now() });
      return { status: 'reused', session, assignment: task, spaceId: safeSessionSpace(session.sessionId) ?? existingLog.spaceId };
    }
    const cleaned = await cleanupLogRow(existingLog, session);
    if (!cleaned) {
      try { log.update({ ...existingLog, state: ASSIGNMENT_CREATE_STATES.cleanupPending, updatedAtMs: now() }); }
      catch { /* keep original error */ }
      throw failure('bunny_assignment_outcome_unknown');
    }
    log.remove(callerSessionId, requestId);
    return { status: 'cleared' };
  }

  function newSessionId() {
    let suffix;
    try { suffix = makeId(); } catch { throw failure('bunny_assignment_unavailable'); }
    if (typeof suffix !== 'string' || !/^[0-9a-f]{32}$/u.test(suffix)) {
      throw failure('bunny_assignment_unavailable');
    }
    return 'mvs_' + suffix;
  }

  function verifySession(session, expected) {
    if (!isPlainObject(session) || session.sessionId !== expected.sessionId ||
        session.agentName !== 'bunny' || session.sessionType !== 'branch' ||
        session.sessionKind !== 'conversation' || session.parentSessionId != null ||
        session.visibility !== 'hidden' || session.archived === true ||
        session.purpose !== expected.purpose || session.workspaceDir !== expected.workspaceDir ||
        session.effectiveModel !== expected.effectiveModel) {
      throw failure('bunny_assignment_unavailable');
    }
    if (expected.effort !== undefined && session.effectiveModelThinking?.effort !== expected.effort) {
      throw failure('bunny_assignment_unavailable');
    }
    if (expected.contextWindow !== undefined &&
        session.effectiveModelContextWindow !== expected.contextWindow) {
      throw failure('bunny_assignment_unavailable');
    }
  }

  async function checkedModel(input) {
    let model;
    try { model = normalizeModel(input); }
    catch { throw failure('bunny_model_unavailable'); }
    if (typeof checkModel === 'function') {
      try { await checkModel(model); }
      catch { throw failure('bunny_model_unavailable'); }
    }
    return model;
  }

  function buildAssignment(caller, normalized, instruction, timestamp) {
    return {
      assignerSessionId: caller.sessionId,
      assignerAgentName: caller.agentName,
      assignerWasRoot: caller.sessionType === 'root',
      reportBack: true,
      assignedAt: timestamp,
      via: 'create',
      depth: 1,
      requestId: normalized.requestId,
      requestAssignerSessionId: caller.sessionId,
      goal: normalized.content,
      ...(normalized.reviewRisk ? {reviewRisk:normalized.reviewRisk} : {}),
      doneWhen: [...normalized.doneWhen],
      userWords: normalized.userWords,
      pendingStart: { content: instruction, queuedAt: timestamp },
    };
  }

  async function readModelAvailability(session) {
    const snapshot = modelFromSession(session);
    if (snapshot.available === false) return snapshot;
    if (typeof checkModel !== 'function') return { ...snapshot, available: true };
    const resolved = {
      providerId: snapshot.providerId, modelId: snapshot.modelId,
      ...(snapshot.effort !== undefined ? { effort: snapshot.effort } : {}),
      ...(snapshot.contextWindow !== undefined ? { contextWindow: snapshot.contextWindow } : {}),
      ...(snapshot.maxTokens !== undefined ? { maxTokens: snapshot.maxTokens } : {}),
    };
    try {
      await checkModel(resolved);
      return { ...snapshot, available: true };
    } catch {
      return { ...snapshot, available: false, error: 'bunny_model_unavailable' };
    }
  }

  async function taskView(session, assignment, spaceIdHint, batch) {
    const spaceId = batch ? spaceIdHint : safeSessionSpace(session.sessionId) ?? spaceIdHint;
    const space = await spaceView(spaceId,batch?.spaces);
    const model = await readModelAvailability(session);
    return {
      sessionId: session.sessionId,
      title: session.title ?? '',
      assignment,
      session,
      space,
      worklineId: spaceId,
      model,
      ...(model.available === false ? { modelError: 'bunny_model_unavailable' } : {}),
    };
  }

  async function create(input, authorizeProject) {
    const normalized = normalizeCreateInput(input);
    const key = lockKey(normalized.callerSessionId, normalized.requestId);
    return withLock(key, async () => {
      const caller = await requireCaller(normalized.callerSessionId);
      const reconciled = await reconcileLocked(normalized.callerSessionId, normalized.requestId);
      if (reconciled.status === 'reused') {
        return acceptedFor(reconciled.session, reconciled.assignment, true, reconciled.spaceId);
      }
      const model = await checkedModel(input.model);
      const space = await resolveSpace(normalized.space);
      // Internal capability only, never part of normalized tool arguments.
      if (authorizeProject && authorizeProject(space, caller.sessionId)!==true)
        throw failure('bunny_assignment_space_unavailable');
      const sessionId = newSessionId();
      let workspaceDir;
      try {
        workspaceDir = join(worklines.directory(space.id), SPACE_ARTIFACTS_DIR,
          assignmentEntryName(sessionId, normalized.title));
      } catch { throw failure('bunny_assignment_space_unavailable'); }
      const timestamp = now();
      const logRow = {
        callerSessionId: caller.sessionId, requestId: normalized.requestId,
        state: ASSIGNMENT_CREATE_STATES.prepared,
        sessionId, spaceId: space.id, workspaceDir,
        createdAtMs: timestamp, updatedAtMs: timestamp,
      };
      log.insert(logRow);
      let opened = false;
      try {
        await mkdir(workspaceDir);
        const purpose = createPurpose(caller.sessionId);
        if (typeof purpose !== 'string' || !purpose) throw failure('bunny_assignment_unavailable');
        const selection = modelSelection(model);
        const expectedModel = {
          sessionId, purpose, workspaceDir,
          effectiveModel: `${model.providerId}/${model.modelId}`,
          ...(model.effort !== undefined ? { effort: model.effort } : {}),
          ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
        };
        const session = await records.createSession({
          sessionId,
          agentName: 'bunny',
          workspaceDir,
          isDefaultWorkspace: true,
          preserveDefaultWorkspaceIdentity: true,
          title: normalized.title,
          sessionKind: 'conversation',
          parentSessionId: null,
          purpose,
          visibility: 'hidden',
          model: selection,
          ...(model.maxTokens !== undefined ? { effectiveModelMaxOutputTokens: model.maxTokens } : {}),
        });
        verifySession(session, expectedModel);
        log.update({ ...logRow, state: ASSIGNMENT_CREATE_STATES.sessionCreated, updatedAtMs: now() });
        const instruction = renderTaskFirstMessage({
          content: normalized.content,
          criteria: normalized.doneWhen.map(criterionText),
          userWords: normalized.userWords,
        });
        if (typeof instruction !== 'string' || !instruction.trim()) {
          throw failure('bunny_assignment_unavailable');
        }
        const assignment = buildAssignment(caller, normalized, instruction, timestamp);
        const saved = await repo.openInSpace(sessionId, assignment, space.id, {
          spaceId: space.id, execLocation: 'space',
        });
        if (!saved || saved.goal !== normalized.content ||
            saved.assignerSessionId !== caller.sessionId || saved.via !== 'create' ||
            saved.depth !== 1 || saved.requestId !== normalized.requestId) {
          throw failure('bunny_assignment_unavailable');
        }
        opened = true;
        log.update({ ...logRow, state: ASSIGNMENT_CREATE_STATES.complete, updatedAtMs: now() });
        return acceptedFor(session, saved, false, space.id);
      } catch (error) {
        let currentSession;
        try { currentSession = await sessions.get(sessionId); }
        catch { currentSession = undefined; }
        let cleaned = false;
        try { cleaned = await cleanupLogRow(logRow, currentSession); }
        catch { cleaned = false; }
        if (cleaned) {
          try { log.remove(caller.sessionId, normalized.requestId); }
          catch { /* recovery will reconcile this row */ }
        } else {
          try {
            log.update({ ...logRow, state: ASSIGNMENT_CREATE_STATES.cleanupPending, updatedAtMs: now() });
          } catch { /* keep original failure */ }
        }
        if (!cleaned) throw failure('bunny_assignment_outcome_unknown');
        if (error?.code && String(error.code).startsWith('bunny_')) throw error;
        throw failure(opened ? 'bunny_assignment_outcome_unknown' : 'bunny_assignment_unavailable');
      }
    });
  }

  async function recoverPending() {
    const summary = { completed: 0, cleaned: 0, pending: 0, skipped: false };
    let rows;
    try { rows = log.list(); }
    catch { throw failure('bunny_assignment_unavailable'); }
    if (!storeAvailable()) { summary.skipped = true; return summary; }
    for (const row of rows) {
      const key = lockKey(row.callerSessionId, row.requestId);
      try {
        await withLock(key, async () => {
          const current = log.get(row.callerSessionId, row.requestId);
          if (!current) return;
          let session;
          if (current.sessionId) {
            try { session = await sessions.get(current.sessionId); }
            catch { throw failure('bunny_assignment_unavailable'); }
          }
          let task;
          if (current.sessionId) {
            try { task = await repo.get(current.sessionId); }
            catch { throw failure('bunny_assignment_unavailable'); }
            if (!storeAvailable()) throw failure('bunny_assignment_unavailable');
          }
          if (task && session) {
            if (current.state !== ASSIGNMENT_CREATE_STATES.complete) {
              log.update({ ...current, state: ASSIGNMENT_CREATE_STATES.complete, updatedAtMs: now() });
            }
            summary.completed += 1;
            return;
          }
          const cleaned = await cleanupLogRow(current, session);
          if (!cleaned) {
            try { log.update({ ...current, state: ASSIGNMENT_CREATE_STATES.cleanupPending, updatedAtMs: now() }); }
            catch { /* count pending */ }
            summary.pending += 1;
            return;
          }
          log.remove(current.callerSessionId, current.requestId);
          summary.cleaned += 1;
        });
      } catch {
        summary.pending += 1;
      }
    }
    return summary;
  }

  async function getTask({ callerSessionId, sessionId } = {}) {
    checkIdentifier(callerSessionId);
    checkIdentifier(sessionId);
    await requireCaller(callerSessionId);
    let assignment;
    try { assignment = await repo.get(sessionId); }
    catch { throw failure('bunny_assignment_unavailable'); }
    if (!assignment || held(assignment.requestId) || assignment.assignerSessionId !== callerSessionId) return undefined;
    let session;
    try { session = await sessions.get(sessionId); }
    catch { throw failure('bunny_assignment_unavailable'); }
    if (!session) return undefined;
    if (session.agentName !== 'bunny' || session.sessionType !== 'branch' ||
        session.sessionKind !== 'conversation' || session.parentSessionId != null ||
        session.visibility !== 'hidden') return undefined;
    let parsed;
    try { parsed = parsePurpose(session.purpose); }
    catch { parsed = undefined; }
    if (parsed !== assignment.assignerSessionId) return undefined;
    return taskView(session, assignment, safeSessionSpace(sessionId));
  }

  async function listTasks({ callerSessionId } = {}) {
    checkIdentifier(callerSessionId);
    await requireCaller(callerSessionId);
    let rows;
    try {
      rows = await repo.list({ assignerAgentName: 'bunny', assignerSessionId: callerSessionId });
      if (!Array.isArray(rows)) throw Error('invalid_list');
    } catch { throw failure('bunny_assignment_unavailable'); }
    const tasks = [];
    const visible=rows.filter(row=>row?.sessionId && row.assignment?.assignerSessionId===callerSessionId);
    const byId=new Map();
    if(sessions.getMany) {
      for(let i=0;i<visible.length;i+=400) {
        const batch=await sessions.getMany(visible.slice(i,i+400).map(row=>row.sessionId));
        for(const record of batch)if(record)byId.set(record.sessionId,record);
      }
    }
    const links=spaceLinks?.();
    const pending=heldRequests?.();
    const spaces=new Map((await listSpaces().catch(()=>[])).map(s=>[s.id,s]));
    for (const row of visible) {
      if (pending ? pending.has(row.assignment.requestId) : held(row.assignment.requestId)) continue;
      let session;
      try { session = sessions.getMany ? byId.get(row.sessionId) : await sessions.get(row.sessionId); }
      catch { throw failure('bunny_assignment_unavailable'); }
      if (!session) continue;
      if (session.agentName !== 'bunny' || session.sessionType !== 'branch' ||
          session.sessionKind !== 'conversation' || session.parentSessionId != null ||
          session.visibility !== 'hidden') continue;
      let parsed;
      try { parsed = parsePurpose(session.purpose); }
      catch { parsed = undefined; }
      if (parsed !== row.assignment.assignerSessionId) continue;
      tasks.push(await taskView(session,row.assignment,links ? links.get(row.sessionId) : safeSessionSpace(row.sessionId),{spaces}));
    }
    return tasks;
  }

  // Unlike create/recoverPending this lookup cannot start or repair a task.
  async function findCreated({callerSessionId, requestId}) {
    checkIdentifier(callerSessionId);
    checkIdentifier(requestId);
    const row = log.get(callerSessionId, requestId);
    if (row?.state !== ASSIGNMENT_CREATE_STATES.complete || !row.sessionId) return;
    const task = await getTask({callerSessionId, sessionId:row.sessionId});
    if (task?.assignment?.requestId === requestId &&
        task.assignment.requestAssignerSessionId === callerSessionId) return task.sessionId;
  }

  return Object.freeze({ create, getTask, findCreated, listTasks, recoverPending });
}
