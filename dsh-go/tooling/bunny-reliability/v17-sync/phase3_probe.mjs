// SPDX-License-Identifier: AGPL-3.0-only
// V17 phase 3 offline probe: replays the bunny-preview.mjs progress/state/taskInbox
// route bodies against real runtime stores and a real in-memory SQLite database.
// The full preview server cannot start without Android native deps/re2js, so the
// route shells and the task-scheduler SQL subset are replicas; every module named
// in realModules below is the unmodified runtime source from --root.
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { root: path.resolve(SCRIPT_DIR, '..', '..', '..'), repeats: 5, warmup: 1, seed: 1717, variant: 'baseline', out: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--root') { out.root = path.resolve(value); i++; }
    else if (key === '--repeats') { out.repeats = Number(value); i++; }
    else if (key === '--warmup') { out.warmup = Number(value); i++; }
    else if (key === '--seed') { out.seed = Number(value); i++; }
    else if (key === '--variant') { out.variant = value; i++; }
    else if (key === '--out') { out.out = path.resolve(value); i++; }
    else throw new Error('unknown argument: ' + key);
  }
  if (!Number.isInteger(out.repeats) || out.repeats < 1) throw new Error('bad --repeats');
  if (!Number.isInteger(out.warmup) || out.warmup < 0) throw new Error('bad --warmup');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const root = args.root;
const moduleUrl = (...parts) => pathToFileURL(path.join(root, ...parts)).href;

const [reportsModulePath, historyModulePath, eventsModulePath, wakeModulePath] = args.variant === 'candidate'
  ? [path.join(SCRIPT_DIR, 'candidate', 'bunny-task-reports.mjs'), path.join(root, 'runtime', 'minimax-bot-host', 'bunny-history.mjs'), path.join(root, 'runtime', 'minimax-bot-host', 'bunny-task-events.mjs'), path.join(root, 'tooling', 'android-node-probe', 'bunny-chief-wake.mjs')]
  : [path.join(root, 'runtime', 'minimax-bot-host', 'bunny-task-reports.mjs'), path.join(root, 'runtime', 'minimax-bot-host', 'bunny-history.mjs'), path.join(root, 'runtime', 'minimax-bot-host', 'bunny-task-events.mjs'), path.join(root, 'tooling', 'android-node-probe', 'bunny-chief-wake.mjs')];

const { createBunnyTaskReports } = await import(pathToFileURL(reportsModulePath).href);
const { createBunnyHistory } = await import(pathToFileURL(historyModulePath).href);
const { createBunnyTaskEventStore, createBunnyTaskQuery } = await import(pathToFileURL(eventsModulePath).href);
const { createChiefWake } = await import(pathToFileURL(wakeModulePath).href);

const BASE_TIME = 1800000000000;
const MAIN = 'main';
const DAY_MS = 86400000;

function tableOf(sql) {
  const match = /\b(?:FROM|INTO|UPDATE|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(sql);
  return match ? match[1] : 'other';
}

class CountingDb {
  constructor() {
    this.raw = new DatabaseSync(':memory:');
    this.capturing = false;
    this.reset();
  }
  reset() {
    this.statements = 0;
    this.prepares = 0;
    this.execs = 0;
    this.rows = 0;
    this.byTable = {};
    this.byKind = { get: 0, all: 0, run: 0, iterate: 0, exec: 0, prepare: 0 };
    this.ops = [];
    this.elapsedNs = 0n;
  }
  _bump(sql, kind, rows, elapsedNs) {
    if (!this.capturing) return;
    this.statements += 1;
    this.byKind[kind] += 1;
    this.rows += rows;
    const table = tableOf(sql);
    const entry = this.byTable[table] ?? { statements: 0, rows: 0 };
    entry.statements += 1;
    entry.rows += rows;
    this.byTable[table] = entry;
    this.elapsedNs += elapsedNs;
    if (this.ops.length < 400) this.ops.push({ kind, table, rows, sql: sql.replace(/\s+/g, ' ').trim().slice(0, 240) });
  }
  exec(sql) {
    const t0 = process.hrtime.bigint();
    if (this.capturing) { this.execs += 1; this.byKind.exec += 1; }
    const result = this.raw.exec(sql);
    this._bump(sql, 'exec', 0, process.hrtime.bigint() - t0);
    return result;
  }
  prepare(sql) {
    if (this.capturing) { this.prepares += 1; this.byKind.prepare += 1; }
    const stmt = this.raw.prepare(sql);
    const self = this;
    return {
      get(...params) { const t0 = process.hrtime.bigint(); const row = stmt.get(...params); self._bump(sql, 'get', row === undefined ? 0 : 1, process.hrtime.bigint() - t0); return row; },
      all(...params) { const t0 = process.hrtime.bigint(); const rows = stmt.all(...params); self._bump(sql, 'all', rows.length, process.hrtime.bigint() - t0); return rows; },
      run(...params) { const t0 = process.hrtime.bigint(); const result = stmt.run(...params); self._bump(sql, 'run', 0, process.hrtime.bigint() - t0); return result; },
      iterate(...params) {
        const sqlText = sql;
        const selfRef = self;
        return (function* () {
          const t0 = process.hrtime.bigint();
          let count = 0;
          // Count the statement on first pull, then accumulate yielded rows.
          try {
            for (const row of stmt.iterate(...params)) {
              count += 1;
              yield row;
            }
          } finally {
            const elapsed = process.hrtime.bigint() - t0;
            if (selfRef.capturing) {
              selfRef.statements += 1;
              selfRef.byKind.iterate += 1;
              selfRef.rows += count;
              const table = tableOf(sqlText);
              const entry = selfRef.byTable[table] ?? { statements: 0, rows: 0 };
              entry.statements += 1;
              entry.rows += count;
              selfRef.byTable[table] = entry;
              selfRef.elapsedNs += elapsed;
              if (selfRef.ops.length < 400) selfRef.ops.push({ kind: 'iterate', table, rows: count, sql: sqlText.replace(/\s+/g, ' ').trim().slice(0, 240) });
            }
          }
        })();
      },
    };
  }
  snapshot() {
    return {
      statements: this.statements,
      prepares: this.prepares,
      execs: this.execs,
      rows: this.rows,
      byTable: sortedMap(this.byTable),
      byKind: { ...this.byKind },
      elapsedMs: Number(this.elapsedNs) / 1e6,
    };
  }
  close() { this.raw.close(); }
}

function sortedMap(map) {
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}

function median(values) {
  const list = [...values].sort((a, b) => a - b);
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}
function summarize(values) {
  return { n: values.length, min: Math.min(...values), median: median(values), max: Math.max(...values) };
}

function baseSchema(db) {
  db.capturing = false;
  db.raw.exec(`
    CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL);
    CREATE TABLE preview_attachments (id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, created_at INTEGER);
    CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, msg_id TEXT, session_id TEXT, role TEXT, data_json TEXT, created_at_ms INTEGER);
    CREATE TABLE bunny_main_steering (owner TEXT, session TEXT, run TEXT, request TEXT, message TEXT, body TEXT, status TEXT);
    CREATE TABLE bunny_task_inputs (input_id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
      request_ref TEXT, permission_json TEXT, state TEXT NOT NULL, queue_request_id TEXT NOT NULL, queue_item_id TEXT,
      turn_id TEXT, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
    CREATE TABLE bunny_task_input_extras (input_id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE bunny_task_requests (request_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      turn_id TEXT, message_id TEXT, payload_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER,
      resolved_at_ms INTEGER, answer TEXT, decision TEXT, outcome TEXT, version INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE bunny_task_runtime (session_id TEXT PRIMARY KEY, state TEXT NOT NULL, error TEXT, turn_id TEXT, request_id TEXT,
      input_id INTEGER, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
    CREATE TABLE bunny_workbench (singleton INTEGER PRIMARY KEY, auto_wake INTEGER);
    INSERT INTO bunny_workbench VALUES (1, 0);
    CREATE TABLE bunny_task_receipts (session TEXT);
    CREATE TABLE bunny_plan_v4 (session TEXT);
    CREATE TABLE bunny_todos_v12 (session TEXT);
    CREATE TABLE bunny_progress_v2 (session TEXT, phase TEXT, safe INTEGER);
    CREATE TABLE bunny_effect_v2 (session TEXT);
    CREATE TABLE bunny_commit_v2 (session TEXT);
    CREATE TABLE bunny_usage_v2 (session TEXT);
    CREATE TABLE bunny_context_cost_v3 (session TEXT);
    CREATE TABLE bunny_mobile_segments (session TEXT, space TEXT, boundary INTEGER);
    CREATE TABLE bunny_memory_review (id INTEGER);
    CREATE TABLE bunny_candidates (id INTEGER);
    CREATE TABLE bunny_upkeep (cursor INTEGER);
    CREATE TABLE bunny_origins_v12 (owner TEXT, kind TEXT, key TEXT);
    CREATE TABLE bunny_assignment_creates (request_id TEXT, caller_session_id TEXT, session_id TEXT);
    CREATE TABLE bunny_reviews (session_id TEXT);
    CREATE TABLE bunny_review_runs (session_id TEXT);
    CREATE TABLE bunny_verdict_receipts (session_id TEXT);
    CREATE TABLE bunny_children (session_id TEXT);
  `);
}

function seedHistory(db, now, reportKey) {
  db.capturing = false;
  const insertMeta = db.raw.prepare('INSERT INTO preview_messages VALUES (?,?)');
  const insertRow = db.raw.prepare('INSERT INTO local_runtime_message_rows (msg_id, session_id, role, data_json, created_at_ms) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 30; i++) {
    const id = 'm' + String(i).padStart(2, '0');
    const role = i % 2 === 0 ? 'user' : 'assistant';
    const meta = i === 29
      ? { taskReport: { reportKey, taskId: 'task-delivered', title: '已完成后台任务', state: 'completed', createdAtMs: now - 5000 } }
      : i === 28
        ? { ask: { status: 'answered', question: '合成问答卡（已关闭）' } }
        : {};
    insertMeta.run(id, JSON.stringify(meta));
    const text = i % 2 === 0 ? '合成用户输入 #' + i + ' ' + 'x'.repeat(60) : '合成助手回复 #' + i + ' ' + 'y'.repeat(140);
    const data = { bunnyTurn: 't' + Math.floor(i / 2), msg_id: id, role, msg_content: text, bunnySpace: null };
    insertRow.run(id, MAIN, role, JSON.stringify(data), now - (30 - i) * 1000);
  }
}

function createTasksAdapter(db, nowFn, views) {
  const stmts = {
    expire: db.prepare("SELECT * FROM bunny_task_requests WHERE status IN ('pending','skipped') AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?"),
    waiting: db.prepare("SELECT session_id AS sessionId, state FROM bunny_task_runtime WHERE state IN ('waiting_answer','waiting_approval')"),
    active: db.prepare("SELECT 1 FROM bunny_task_runtime WHERE state IN ('queued','running','waiting_answer','waiting_approval') LIMIT 1"),
    runtime: db.prepare('SELECT * FROM bunny_task_runtime WHERE session_id = ?'),
    request: db.prepare('SELECT * FROM bunny_task_requests WHERE request_id = ?'),
    pendingInputs: db.prepare("SELECT * FROM bunny_task_inputs WHERE session_id = ? AND state IN ('pending','submitting') ORDER BY input_id"),
    held: db.prepare("SELECT * FROM bunny_task_inputs WHERE session_id = ? AND state='held' ORDER BY input_id"),
    allRuntime: db.prepare('SELECT * FROM bunny_task_runtime ORDER BY session_id'),
  };
  const expire = () => stmts.expire.all(nowFn());
  const rowRequest = (row) => {
    if (!row) return undefined;
    let payload = {};
    try { payload = JSON.parse(row.payload_json); } catch {}
    return {
      requestId: row.request_id, sessionId: row.session_id, kind: row.kind, status: row.status,
      ...(row.turn_id ? { turnId: row.turn_id } : {}), ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(payload && payload.ask !== undefined ? { ask: payload.ask } : {}),
      createdAtMs: Number(row.created_at_ms),
      ...(row.expires_at_ms !== null && row.expires_at_ms !== undefined ? { expiresAtMs: Number(row.expires_at_ms) } : {}),
      ...(row.resolved_at_ms !== null && row.resolved_at_ms !== undefined ? { resolvedAtMs: Number(row.resolved_at_ms) } : {}),
      ...(row.answer !== null && row.answer !== undefined ? { answer: row.answer } : {}),
      ...(row.decision !== undefined && row.decision !== null ? { decision: row.decision } : {}),
      ...(row.outcome !== undefined && row.outcome !== null ? { outcome: row.outcome } : {}),
      version: Number(row.version ?? 1),
    };
  };
  const runtimeRow = (row) => row ? ({
    sessionId: row.session_id, state: row.state, ...(row.error ? { error: row.error } : {}),
    ...(row.turn_id ? { turnId: row.turn_id } : {}), ...(row.request_id ? { requestId: row.request_id } : {}),
    createdAtMs: Number(row.created_at_ms), updatedAtMs: Number(row.updated_at_ms),
  }) : undefined;
  const adapter = {
    async listWaitingTasks() {
      expire();
      return stmts.waiting.all().map((row) => ({ ...row }));
    },
    async listTasks() {
      return stmts.allRuntime.all().map((row) => ({
        sessionId: row.session_id, title: views.get(row.session_id)?.title ?? ('任务 ' + row.session_id),
        state: row.state, updatedAtMs: Number(row.updated_at_ms), createdAtMs: Number(row.created_at_ms),
        preview: '合成任务预览', assignment: views.get(row.session_id)?.assignment ?? {},
      }));
    },
    async getTask(sessionId) {
      expire();
      const runtime = runtimeRow(stmts.runtime.get(sessionId));
      if (!runtime) return undefined;
      const requestRow = runtime.requestId ? stmts.request.get(runtime.requestId) : undefined;
      const pendingInputs = stmts.pendingInputs.all(sessionId);
      const heldInputs = stmts.held.all(sessionId);
      const request = rowRequest(requestRow);
      const view = {
        sessionId, title: views.get(sessionId)?.title ?? ('任务 ' + sessionId), state: runtime.state,
        ...(runtime.requestId ? { requestId: runtime.requestId } : {}),
        updatedAtMs: runtime.updatedAtMs, createdAtMs: runtime.createdAtMs,
        ...(request && ['waiting_approval', 'waiting_answer'].includes(runtime.state) &&
          (request.status === 'pending' || (request.kind === 'ask' && request.status === 'skipped'))
          ? { pendingRequest: request } : {}),
        assignment: views.get(sessionId)?.assignment ?? {},
        inputs: pendingInputs.length + heldInputs.length,
      };
      return view;
    },
    hasActiveTasks() { return Boolean(stmts.active.get()); },
  };
  return adapter;
}

async function createEnv({ reportsCtor, seed, options = {} }) {
  const db = new CountingDb();
  baseSchema(db);
  const state = { now: BASE_TIME, busy: false, postCalls: 0, failPosts: 0, delivered: [], annotated: 0, official: 0 };
  const nowFn = () => state.now;
  const events = createBunnyTaskEventStore({ rawDb: db, now: nowFn });
  const readTask = async (sessionId) => ({
    task: { sessionId, title: options.taskTitle ?? '任务 ' + sessionId, state: options.taskState ?? 'completed', createdAtMs: BASE_TIME - 10000, updatedAtMs: BASE_TIME - 5000 },
    events: [{ type: 'message.assistant', payload: { text: '合成最终回复：' + sessionId + ' 已完成。' } }],
  });
  const reports = reportsCtor({
    rawDb: db, mainSessionId: MAIN, readTask,
    postMessage: async () => { state.postCalls += 1; if (state.failPosts > 0) { state.failPosts -= 1; throw new Error('synthetic_post_failure'); } },
    annotateMessage: () => { state.annotated += 1; },
    onDelivered: (record) => { state.delivered.push(record.reportKey); },
    recordOfficialReport: async () => { state.official += 1; },
    now: nowFn,
  });
  const chiefWake = createChiefWake({
    db, main: MAIN, ready: async () => null, scope: () => null,
    assess: async () => null, inspect: () => undefined, compare: async () => null, supplement: async () => null,
    autonomy: {}, recipients: null, requestWake: null, waitIdle: async () => {},
    cronFor: () => null, artifacts: () => [], markDelivered: () => {}, onResult: () => {}, now: nowFn,
  });
  const views = new Map();
  const tasks = createTasksAdapter(db, nowFn, views);
  const contextStore = {
    getSummary: () => null, listNotes: () => [], generation: () => 1, invalidateHistory: () => {},
  };
  const history = createBunnyHistory({
    db, main: MAIN, tasks: () => tasks.listTasks(), projectDirectory: () => {},
    segmentWindow: undefined, reviewing: () => false, listSpaces: async () => [],
    getModels: async () => ({ assistant: null, task: null }), contextStore,
    budget: () => 1000000, busy: () => state.busy, invalidate: () => {}, filesMeta: () => [], now: nowFn,
  });
  const taskQuery = createBunnyTaskQuery({ tasks, events, mainSessionId: MAIN });

  // Seed one delivered report + history rows (capture off).
  db.capturing = false;
  let reportKey = null;
  if (options.withDeliveredReport !== false) {
    if (options.deliverFails) state.failPosts = options.deliverFails;
    try {
      const result = await reports.deliver({ sessionId: 'task-delivered', state: 'completed', dedupeKey: 'v17-phase3-done' });
      reportKey = result.reportKey;
    } catch {
      reportKey = null;
    }
    state.failPosts = 0;
    if (reportKey) {
      db.raw.prepare('INSERT OR REPLACE INTO bunny_chief_queue (key,batch,claimed,reply) VALUES (?,?,?,?)').run(reportKey, null, null, '已核验报告');
    }
  }
  seedHistory(db, BASE_TIME, reportKey ?? 'rk-placeholder');
  if (options.waiting) {
    const reqId = 'req-v17-waiting';
    db.raw.prepare("INSERT INTO bunny_task_runtime VALUES ('task-wait', 'waiting_approval', NULL, 'turn-wait', ?, NULL, ?, ?)").run(reqId, BASE_TIME - 9000, BASE_TIME - 3000);
    views.set('task-wait', { title: '等待审批的后台任务', assignment: { goal: '合成等待审批目标' } });
    const ask = {
      question: '任务 B 请求写入输出文件', steps: [{ question: '任务 B 请求写入输出文件', options: [] }],
      permission: { requestId: reqId, action: 'write_file', risk: 'high', expiresAt: BASE_TIME + 3600000, deviceVersion: 'dev-1' },
    };
    db.raw.prepare('INSERT INTO bunny_task_requests (request_id, session_id, kind, status, turn_id, message_id, payload_json, created_at_ms, expires_at_ms, version) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(reqId, 'task-wait', 'permission', 'pending', 'turn-wait', 'msg-wait', JSON.stringify({ ask }), BASE_TIME - 2500, BASE_TIME + 3600000, 3);
    events.append('task-wait', { type: 'task.created', payload: { title: '等待审批的后台任务' }, createdAtMs: BASE_TIME - 9000 });
    events.append('task-wait', { type: 'request.created', payload: { requestId: reqId, kind: 'permission' }, createdAtMs: BASE_TIME - 2500 });
  }
  if (options.expiryDays !== undefined) {
    db.raw.prepare('INSERT OR REPLACE INTO bunny_history_rules (id, archive, expiry, changed) VALUES (1,?,?,?)')
      .run(7, options.expiryDays, BASE_TIME - 20 * DAY_MS);
    const old = BASE_TIME - (options.expiredDaysAgo ?? 20) * DAY_MS;
    db.raw.prepare("INSERT INTO bunny_task_runtime VALUES ('task-archive', 'completed', NULL, NULL, NULL, NULL, ?, ?)").run(old, old);
    views.set('task-archive', { title: '已归档任务', assignment: {} });
    db.raw.prepare('INSERT INTO local_runtime_message_rows (msg_id, session_id, role, data_json, created_at_ms) VALUES (?,?,?,?,?)')
      .run('ta1', 'task-archive', 'assistant', JSON.stringify({ bunnyTurn: 'ta0', msg_id: 'ta1', role: 'assistant', msg_content: '归档消息' }), old);
    db.raw.prepare('INSERT INTO preview_messages VALUES (?,?)').run('ta1', '{}');
    events.append('task-archive', { type: 'task.created', payload: { title: '已归档任务' }, createdAtMs: old });
  }
  if (options.pendingReport) {
    state.failPosts = 1;
    try { await reports.deliver({ sessionId: 'task-pending', state: 'completed', dedupeKey: 'v17-phase3-pending' }); } catch {}
    state.failPosts = 0;
  }
  db.capturing = false;
  return { db, state, nowFn, events, reports, chiefWake, tasks, history, taskQuery, views, reportKey };
}

function buildProgress(env, { active }) {
  // Preview lines 2529-2532: controls.list() + active(), no database access.
  return { active };
}

function buildStateReplica(env, { active, progress = 0 }) {
  const { db, chiefWake } = env;
  // session.history({limit:30,before}) replica: one page read from message rows (see report).
  const rows = db.prepare("SELECT msg_id, session_id, role, data_json, created_at_ms FROM local_runtime_message_rows WHERE session_id=? ORDER BY id DESC LIMIT 30").all(MAIN);
  // steering.history: presence probe + IN read, same SQL as bunny-main-steering.mjs history().
  const hasSteering = db.prepare('SELECT 1 FROM bunny_main_steering WHERE session=? LIMIT 1').get(MAIN);
  const userIds = rows.map((r) => JSON.parse(r.data_json)).filter((m) => m.role === 'user').map((m) => m.msg_id);
  if (hasSteering && userIds.length) {
    db.prepare(`SELECT message, request AS requestId, run AS id, body AS text, status FROM bunny_main_steering WHERE owner=? AND session=? AND message IN (${userIds.map(() => '?').join(',')}) AND status!='withdrawn' ORDER BY rowid`).all('acct-a', MAIN, ...userIds);
  }
  const metaStmt = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const messages = rows.map((row) => {
    const data = JSON.parse(row.data_json);
    const metaRaw = metaStmt.get(row.msg_id)?.meta ?? '{}';
    let meta = {};
    try { meta = JSON.parse(metaRaw); } catch {}
    const value = { id: row.msg_id, role: row.role, text: data.msg_content, createdAtMs: row.created_at_ms };
    if (meta.taskReport) {
      const { reportKey, taskId, title, state: reportState, createdAtMs } = meta.taskReport;
      return {
        id: row.msg_id, role: 'assistant', text: '', createdAtMs: createdAtMs,
        chiefReply: chiefWake.reply(reportKey) ?? undefined,
        files: [],
        taskReport: { reportKey, taskId, title, state: reportState, createdAtMs },
      };
    }
    if (meta.ask) value.ask = meta.ask;
    if (meta.files) value.files = meta.files;
    return value;
  });
  return {
    preview: true,
    mainSessionId: MAIN,
    historyScope: 'acct-a',
    historyEpoch: 'epoch-v17',
    before: undefined,
    assistant: { providerId: 'p', modelId: 'M', name: 'Local' },
    task: { providerId: 'p', modelId: 'W', name: 'Local' },
    permission: 'default',
    active,
    terminal: undefined,
    messages,
    nextCursor: null,
  };
}

async function runTaskInbox(env) {
  // Preview lines 2030-2035 (verbatim call order; confirmHistory is a pure hash check).
  try { await env.reports.flushPending(); } catch { /* pending reports retry on the next poll */ }
  await env.history.sweep().catch(() => {});
  const requests = await env.taskQuery.listPendingRequests();
  return {
    mainSessionId: MAIN, historyScope: 'acct-a', historyEpoch: 'epoch-v17',
    active: env.tasks.hasActiveTasks(),
    requests,
    reports: { ...env.reports.stats(), replies: env.chiefWake.revision() },
  };
}

async function measure(db, fn) {
  db.reset();
  db.capturing = true;
  const t0 = performance.now();
  let result;
  try { result = await fn(); }
  finally {
    const elapsed = performance.now() - t0;
    db.capturing = false;
    var metrics = db.snapshot();
    var durationMs = elapsed;
  }
  const text = result === undefined ? '' : JSON.stringify(result);
  return { result, metrics, durationMs, bytes: Buffer.byteLength(text, 'utf8') };
}

async function singleCallSuite(reportsCtor, seed) {
  const results = {};
  {
    const env = await createEnv({ reportsCtor, seed });
    const progress = buildProgress(env, { active: null });
    const m = await measure(env.db, async () => progress);
    results.progress = { ...m.metrics, bytes: m.bytes, durationMs: m.durationMs, result: progress };
    env.db.close();
  }
  {
    const env = await createEnv({ reportsCtor, seed });
    const first = await measure(env.db, () => runTaskInbox(env));
    results.taskInboxIdleFirst = { ...first.metrics, bytes: first.bytes, durationMs: first.durationMs, result: first.result };
    env.state.now += 4000;
    const second = await measure(env.db, () => runTaskInbox(env));
    results.taskInboxIdleSteady = { ...second.metrics, bytes: second.bytes, durationMs: second.durationMs, result: second.result };
    env.db.close();
  }
  {
    const env = await createEnv({ reportsCtor, seed, options: { waiting: true } });
    const first = await measure(env.db, () => runTaskInbox(env));
    results.taskInboxWaiting = { ...first.metrics, bytes: first.bytes, durationMs: first.durationMs, result: first.result };
    env.db.close();
  }
  {
    const env = await createEnv({ reportsCtor, seed });
    const active = { id: 'turn-main', read: true, progress: 1, activity: { tool: 'browser', title: '读取网页' } };
    const m = await measure(env.db, async () => buildStateReplica(env, { active }));
    results.stateActive = { ...m.metrics, bytes: m.bytes, durationMs: m.durationMs, messageCount: m.result.messages.length };
    env.db.close();
  }
  return results;
}

function buildSchedule(scenario) {
  const events = [];
  if (scenario === 'idle60s') {
    for (const t of [0, 4, 12, 28, 44, 60]) events.push({ tMs: t * 1000, route: 'taskInbox' });
  } else if (scenario === 'waitingApproval60s') {
    for (let t = 0; t <= 60; t += 4) events.push({ tMs: t * 1000, route: 'taskInbox' });
  } else if (scenario === 'continuousOutput60s') {
    for (let i = 1; i <= 171; i++) {
      const t = i * 350;
      events.push({ tMs: t, route: 'progress', progress: i });
      events.push({ tMs: t, route: 'state', progress: i });
    }
    for (let t = 0; t <= 60; t += 4) events.push({ tMs: t * 1000, route: 'taskInbox' });
  }
  events.sort((a, b) => a.tMs - b.tMs || a.route.localeCompare(b.route));
  return events;
}

async function scenarioSuite(reportsCtor, seed, scenario) {
  const env = await createEnv({ reportsCtor, seed, options: scenario === 'waitingApproval60s' ? { waiting: true } : {} });
  const schedule = buildSchedule(scenario);
  const byRoute = { progress: { calls: 0, statements: 0, rows: 0, bytes: 0 }, state: { calls: 0, statements: 0, rows: 0, bytes: 0 }, taskInbox: { calls: 0, statements: 0, rows: 0, bytes: 0 } };
  let totalStatements = 0, totalRows = 0, totalBytes = 0, elapsedMs = 0;
  const active = { id: 'turn-main', read: true, progress: 0, activity: { tool: 'browser', title: '读取网页' } };
  for (const item of schedule) {
    env.state.now = BASE_TIME + item.tMs;
    let fn;
    if (item.route === 'taskInbox') fn = () => runTaskInbox(env);
    else if (item.route === 'progress') {
      const value = { ...active, progress: item.progress ?? 0 };
      fn = async () => buildProgress(env, { active: value });
    } else {
      const value = { ...active, progress: item.progress ?? 0 };
      fn = async () => buildStateReplica(env, { active: value });
    }
    const m = await measure(env.db, fn);
    const bucket = byRoute[item.route];
    bucket.calls += 1;
    bucket.statements += m.metrics.statements;
    bucket.rows += m.metrics.rows;
    bucket.bytes += m.bytes;
    totalStatements += m.metrics.statements;
    totalRows += m.metrics.rows;
    totalBytes += m.bytes;
    elapsedMs += m.durationMs;
  }
  // Expiry sweep probe closed in separate function.
  env.db.close();
  return { scenario, virtualWindowMs: 60000, calls: schedule.length, byRoute, totals: { statements: totalStatements, rows: totalRows, bytes: totalBytes, elapsedMs } };
}

async function sweepSuite(reportsCtor, seed) {
  const out = {};
  // expiry=0: first sweep reads rules once and arms a 1h backoff.
  {
    const env = await createEnv({ reportsCtor, seed });
    env.state.now = BASE_TIME;
    const first = await measure(env.db, () => env.history.sweep());
    env.state.now = BASE_TIME + 5000;
    const second = await measure(env.db, () => env.history.sweep());
    out.expiry0First = { ...first.metrics, cleared: 0 };
    out.expiry0Second = { ...second.metrics, cleared: 0 };
    env.db.close();
  }
  // expiry=7 with a task older than retention: first sweep archives+clears.
  {
    const env = await createEnv({ reportsCtor, seed, options: { waiting: true, expiryDays: 7, expiredDaysAgo: 20 } });
    const beforeRows = env.db.raw.prepare("SELECT COUNT(*) AS n FROM local_runtime_message_rows WHERE session_id='task-archive'").get().n;
    env.state.now = BASE_TIME;
    const first = await measure(env.db, () => env.history.sweep());
    const afterRows = env.db.raw.prepare("SELECT COUNT(*) AS n FROM local_runtime_message_rows WHERE session_id='task-archive'").get().n;
    env.state.now = BASE_TIME + 5000;
    const second = await measure(env.db, () => env.history.sweep());
    out.expiry7ExpiredFirst = { ...first.metrics, rowsBefore: beforeRows, rowsAfter: afterRows };
    out.expiry7ExpiredSecond = { ...second.metrics, rowsBefore: afterRows, rowsAfter: afterRows };
    env.db.close();
  }
  // expiry=7 with a fresh task: no deletion, backoff armed.
  {
    const env = await createEnv({ reportsCtor, seed, options: { expiryDays: 7, expiredDaysAgo: 1 } });
    env.views.set('task-archive', { title: '未过期任务', assignment: {} });
    env.state.now = BASE_TIME;
    const first = await measure(env.db, () => env.history.sweep());
    const afterRows = env.db.raw.prepare("SELECT COUNT(*) AS n FROM local_runtime_message_rows WHERE session_id='task-archive'").get().n;
    out.expiry7Fresh = { ...first.metrics, rowsAfter: afterRows };
    env.db.close();
  }
  return out;
}

async function retrySuite(reportsCtor, seed) {
  // 1 pending report whose first post fails; next inbox poll must deliver exactly once.
  const env = await createEnv({ reportsCtor, seed, options: { withDeliveredReport: false, pendingReport: true } });
  const before = env.reports.stats();
  const first = await measure(env.db, () => runTaskInbox(env));
  const afterFirst = env.reports.stats();
  env.state.now += 4000;
  const second = await measure(env.db, () => runTaskInbox(env));
  const afterSecond = env.reports.stats();
  const result = {
    statsBefore: before,
    firstInbox: { statements: first.metrics.statements, rows: first.metrics.rows, bytes: first.bytes, result: first.result },
    statsAfterFirst: afterFirst,
    secondInbox: { statements: second.metrics.statements, rows: second.metrics.rows, bytes: second.bytes, result: second.result },
    statsAfterSecond: afterSecond,
    postCalls: env.state.postCalls,
    onDeliveredCalls: env.state.delivered.length,
    annotatedCalls: env.state.annotated,
    officialReportCalls: env.state.official,
    deliveredKeys: env.state.delivered,
  };
  env.db.close();
  return result;
}

function mergeMetrics(list) {
  const pick = (fn) => list.map(fn);
  return {
    statements: summarize(pick((m) => m.statements)),
    rows: summarize(pick((m) => m.rows)),
    bytes: summarize(pick((m) => m.bytes)),
    durationMs: summarize(pick((m) => m.durationMs)),
  };
}

async function oneRun(seed) {
  const single = await singleCallSuite(createBunnyTaskReports, seed);
  const scenarios = {};
  for (const name of ['idle60s', 'waitingApproval60s', 'continuousOutput60s']) scenarios[name] = await scenarioSuite(createBunnyTaskReports, seed, name);
  const sweeps = await sweepSuite(createBunnyTaskReports, seed);
  const retry = await retrySuite(createBunnyTaskReports, seed);
  return { single, scenarios, sweeps, retry };
}

const runs = [];
for (let i = 0; i < args.warmup; i++) await oneRun(args.seed);
for (let i = 0; i < args.repeats; i++) runs.push(await oneRun(args.seed + i));

const first = runs[0];
const summary = {
  single: {},
  scenarios: {},
};
for (const key of Object.keys(first.single)) {
  summary.single[key] = mergeMetrics(runs.map((r) => ({
    statements: r.single[key].statements, rows: r.single[key].rows, bytes: r.single[key].bytes, durationMs: r.single[key].durationMs,
    byTable: r.single[key].byTable, byKind: r.single[key].byKind, prepares: r.single[key].prepares,
  })));
  summary.single[key].byTable = first.single[key].byTable;
  summary.single[key].byKind = first.single[key].byKind;
  summary.single[key].prepares = first.single[key].prepares;
  if (key !== 'stateActive') summary.single[key].result = first.single[key].result;
}
for (const name of ['idle60s', 'waitingApproval60s', 'continuousOutput60s']) {
  summary.scenarios[name] = {
    calls: first.scenarios[name].calls,
    byRoute: first.scenarios[name].byRoute,
    totals: {
      statements: summarize(runs.map((r) => r.scenarios[name].totals.statements)),
      rows: summarize(runs.map((r) => r.scenarios[name].totals.rows)),
      bytes: summarize(runs.map((r) => r.scenarios[name].totals.bytes)),
      elapsedMs: summarize(runs.map((r) => r.scenarios[name].totals.elapsedMs)),
    },
  };
}

const report = {
  tool: 'v17-phase3-node',
  variant: args.variant,
  root,
  node: process.version,
  platform: process.platform,
  seed: args.seed,
  warmup: args.warmup,
  repeats: args.repeats,
  clock: 'DB statement/row/byte counts deterministic; durationMs is host wall time only',
  realModules: [
    'runtime/minimax-bot-host/bunny-task-reports.mjs createBunnyTaskReports (or candidate copy)',
    'runtime/minimax-bot-host/bunny-history.mjs createBunnyHistory + bunny-history-directory.mjs',
    'runtime/minimax-bot-host/bunny-task-events.mjs createBunnyTaskEventStore/createBunnyTaskQuery',
    'tooling/android-node-probe/bunny-chief-wake.mjs createChiefWake',
  ],
  replicas: [
    'bunny-preview.mjs state()/history()/progress()/taskInbox() route shells: full preview cannot load on Windows without re2js and Android native descriptor; route bodies replay exact call order/source lines 2017-2035, 1133-1180, 2529-2532',
    'state session.history(limit:30) is a single SELECT replica on local_runtime_message_rows (official lazy store unavailable); steering.history SQL matches bunny-main-steering.mjs',
    'task scheduler adapter executes the scheduler SQL subset for waiting/active/expired requests/request lookup/pending+held inputs (source bunny-task-scheduler.mjs lines 141-225, 2047-2052)',
    'state top-level envelope is a minimal replica; tool catalog/settings reads are excluded from DB counts (actual state cost >= reported)',
  ],
  fixtures: {
    mainMessages: 30,
    previewMetaRows: 30,
    deliveredReports: 1,
    waitingRequests: 0,
    chiefReplies: 1,
  },
  summary,
  runs,
};

if (args.out) {
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n', 'utf8');
}
console.log(JSON.stringify({
  variant: report.variant,
  repeats: report.repeats,
  single: Object.fromEntries(Object.entries(summary.single).map(([k, v]) => [k, { statements: v.statements.median, rows: v.rows.median, bytes: v.bytes.median, byTable: v.byTable }])),
  scenarios: Object.fromEntries(Object.entries(summary.scenarios).map(([k, v]) => [k, { calls: v.calls, statements: v.totals.statements.median, rows: v.totals.rows.median, bytes: v.totals.bytes.median }])),
  sweeps: first.sweeps,
  retry: {
    before: first.retry.statsBefore, afterFirst: first.retry.statsAfterFirst, afterSecond: first.retry.statsAfterSecond,
    postCalls: first.retry.postCalls, onDeliveredCalls: first.retry.onDeliveredCalls,
  },
}, null, 2));
if (args.out) console.error('WROTE ' + args.out);
