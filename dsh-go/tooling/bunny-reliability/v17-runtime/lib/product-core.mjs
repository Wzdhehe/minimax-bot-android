// SPDX-License-Identifier: AGPL-3.0-only
// Real baseline Node modules + counting SQLite behind mirrors of the two
// preview.mjs handlers that Android wake/inbox polling calls. The mirrors
// follow bunny-preview.mjs:2130-2270 and 2030-2037; any divergence is called
// out in docs/research/v17-runtime/REPORT.md.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import { countingDb, snapshotDbStats, diffDbStats } from './db.mjs';

export const ASK_TIMEOUT_MS = 60000;

let hooksInstalled = false;
function installDependencyHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const shim = new URL('./re2js-shim.mjs', import.meta.url).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try { return nextResolve(specifier, context); }
      catch (error) {
        if (/re2js[\\/]build[\\/]index\.js$/.test(specifier)) return { url: shim, shortCircuit: true };
        throw error;
      }
    },
  });
}

export async function loadProduct(root) {
  installDependencyHooks();
  const mod = (rel) => import(pathToFileURL(root + '/' + rel).href);
  const [schedules, scheduler, events, reports, permissions, actions] = await Promise.all([
    mod('dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs'),
    mod('dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs'),
    mod('dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs'),
    mod('dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs'),
    mod('dsh-go/tooling/android-node-probe/bunny-permissions.mjs'),
    mod('dsh-go/tooling/android-node-probe/bunny-actions.mjs'),
  ]);
  return { schedules, scheduler, events, reports, permissions, actions };
}

function emptyCounters() {
  return {
    notificationsHandler: 0,
    notificationsWithWake: 0,
    notificationsOffline: 0,
    taskQueryListPendingRequests: 0,
    scheduleWakeState: 0,
    tasksHasWakeWork: 0,
    tasksHasActiveTasks: 0,
    mainQuestionMetaReads: 0,
    mainQuestionMetaWrites: 0,
    wakesCheckTime: 0,
    wakesRequestClock: 0,
    chiefWakeSchedule: 0,
    notifyIdle: 0,
    taskInboxHandler: 0,
    taskReportsFlushPending: 0,
    recallSweepStub: 0,
    taskReportsStats: 0,
    chiefWakeRevision: 0,
    scheduleCreateCalls: 0,
    scheduleTickManual: 0,
    dispatchCalls: 0,
    scheduleNotify: 0,
    eventsReturned: 0,
    pendingReturned: 0,
    mainQuestionsLoaded: 0,
    notificationsSqlReads: 0,
    notificationsSqlWrites: 0,
    taskInboxSqlReads: 0,
    taskInboxSqlWrites: 0,
    noticeQueueInserts: 0,
    noticeQueueDeletes: 0,
    noticeCapEvictions: 0,
    noticeStartupDeleted: 0,
  };
}

export async function createCore({ root, dbPath = ':memory:', now = () => Date.now(), mainSessionId = 'main-session' }) {
  const product = await loadProduct(root);
  const raw = new DatabaseSync(dbPath);
  const { db, stats: dbStats } = countingDb(raw);
  const counters = emptyCounters();
  const taskViews = new Map();

  const tasksStub = {
    async listTasks() { return [...taskViews.values()]; },
    async getTask(arg) {
      const sessionId = typeof arg === 'string' ? arg : arg?.sessionId;
      const view = taskViews.get(sessionId);
      if (!view) throw Error('bunny_task_not_found');
      return view;
    },
    async listWaitingTasks() {
      return [...taskViews.values()]
        .filter((v) => v.state === 'waiting_approval' || v.state === 'waiting_answer')
        .map((v) => ({ sessionId: v.sessionId, state: v.state, title: v.title, updatedAtMs: v.updatedAtMs }));
    },
  };

  const eventStore = product.events.createBunnyTaskEventStore({ rawDb: db, now });
  let networkReady = true;
  const notices = new Map();
  raw.exec('CREATE TABLE IF NOT EXISTS bunny_notice_queue(id TEXT PRIMARY KEY,kind TEXT,sessionId TEXT,created INTEGER)');
  {
    const removed = raw.prepare('DELETE FROM bunny_notice_queue WHERE created<?').run(now() - 86400000);
    counters.noticeStartupDeleted = Number(removed.changes || 0);
    for (const row of raw.prepare('SELECT id,kind,sessionId FROM bunny_notice_queue ORDER BY rowid').all()) {
      notices.set(row.id, { sessionId: row.sessionId, kind: row.kind, id: row.id });
    }
  }
  function addNotice(event) {
    const inserted = db.prepare('INSERT OR IGNORE INTO bunny_notice_queue VALUES(?,?,?,?)')
      .run(event.id, event.kind, event.sessionId, now());
    counters.noticeQueueInserts++;
    notices.set(event.id, event);
    if (notices.size > 256) {
      const oldest = notices.keys().next().value;
      notices.delete(oldest);
      db.prepare('DELETE FROM bunny_notice_queue WHERE id=?').run(oldest);
      counters.noticeQueueDeletes++;
      counters.noticeCapEvictions++;
    }
    return Number(inserted.changes || 0);
  }
  const wakeRequests = [];
  const wakes = {
    checkTime() { counters.wakesCheckTime++; },
    request(kind) { counters.wakesRequestClock++; wakeRequests.push({ at: now(), kind }); },
  };
  let current = null, saving = false, pendingTaskWrites = 0;
  let deferredNotices = 0;
  const deferredNoticesSize = () => deferredNotices;

  const tasks = product.scheduler.createBunnyTaskScheduler({
    mainSessionId, rawDb: db, tasks: tasksStub,
    repo: {
      clearPendingStart: async () => {},
      close: async () => ({ completion: { state: 'completed' } }),
    },
    ingress: {
      submit: async () => {},
      abort: async () => {},
      cancelQueued: async () => {},
    },
    executor: { stage: async () => {} },
    resolveModel: () => ({ providerId: 'synthetic', modelId: 'synthetic' }),
    events: eventStore,
    now,
  });

  const schedules = product.schedules.createSchedules({
    db, now,
    dispatch: async () => {
      counters.dispatchCalls++;
      return { status: 'accepted', sessionId: 'synthetic-dispatched' };
    },
    lookup: () => null,
    followup: { valid: () => false },
    online: () => networkReady,
    notify: (event) => {
      counters.scheduleNotify++;
      addNotice(event);
    },
    retire: () => {},
  });

  const taskQuery = product.events.createBunnyTaskQuery({
    tasks, events: eventStore, mainSessionId,
    scheduleOrigin: (request) => schedules.origin(request),
  });

  const taskReports = product.reports.createBunnyTaskReports({
    rawDb: db, mainSessionId,
    readTask: async (sessionId) => {
      const page = await taskQuery.getTask({ sessionId, limit: 100 });
      return { task: page.task, events: page.events };
    },
    postMessage: async () => {},
    annotateMessage: async () => {},
    onDelivered: async () => {},
    recordOfficialReport: async () => false,
    now,
  });
  const chiefWake = product.reports.createReportWake({
    db, mainSessionId, summarize: async () => '', busy: () => false, now,
  });
  const permissions = product.permissions.createPermissionStore({ db, now });

  raw.exec(`CREATE TABLE IF NOT EXISTS preview_messages (
    id TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'assistant', meta TEXT NOT NULL DEFAULT '{}')`);

  const mainQuestions = new Set(raw.prepare(
    "SELECT id FROM preview_messages WHERE json_valid(meta) AND json_extract(meta,'$.ask.status')='pending'"
  ).all().map((row) => row.id));
  counters.mainQuestionsLoaded = mainQuestions.size;

  function readMainQuestion(id) {
    counters.mainQuestionMetaReads++;
    const row = db.prepare('SELECT meta FROM preview_messages WHERE id=?').get(id);
    if (!row) return null;
    let meta;
    try { meta = JSON.parse(row.meta); } catch { return null; }
    const ask = meta.ask;
    if (ask && ask.status === 'pending') {
      const deadline = ask.permission !== undefined && ask.expiresAt > 0
        ? ask.expiresAt : (ask.createdAt > 0 ? ask.createdAt + ASK_TIMEOUT_MS : 0);
      if (deadline > 0 && now() >= deadline) {
        ask.status = 'expired';
        counters.mainQuestionMetaWrites++;
        db.prepare('UPDATE preview_messages SET meta=? WHERE id=?').run(JSON.stringify(meta), id);
      }
    }
    return meta;
  }

  function validAskTime(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  function askDeadline(ask) {
    if (ask && typeof ask.permission !== 'undefined' && validAskTime(ask.expiresAt)) return ask.expiresAt;
    return validAskTime(ask?.createdAt) ? ask.createdAt + ASK_TIMEOUT_MS : null;
  }

  async function notifications(body = {}) {
    counters.notificationsHandler++;
    const sqlRead0 = dbStats.read, sqlWrite0 = dbStats.write;
    const expiry = (value) => typeof body?.online === 'boolean' && validAskTime(value)
      ? { expiresAtMs: value } : {};
    counters.taskQueryListPendingRequests++;
    const requests = await taskQuery.listPendingRequests();
    const pending = requests.filter((x) => x.request.status === 'pending' &&
      (!x.request.expiresAtMs || x.request.expiresAtMs > now()))
      .map(({ task, request }) => ({
        sessionId: task.sessionId, kind: request.kind, id: request.requestId,
        ...expiry(request.expiresAtMs),
      }));
    for (const id of [...mainQuestions]) {
      const meta = readMainQuestion(id);
      const ask = meta?.ask;
      if (ask?.status !== 'pending') { mainQuestions.delete(id); continue; }
      pending.push({
        sessionId: mainSessionId, id, kind: ask.permission ? 'mainPermission' : 'mainAsk',
        ...expiry(askDeadline(ask)),
      });
    }
    if (typeof body?.online === 'boolean') {
      if (body.online === false) counters.notificationsOffline++;
      counters.wakesCheckTime++;
      const restored = !networkReady && body.online;
      networkReady = body.online;
      if (restored || body.wake === true) wakes.request('clock');
      if (restored) { counters.chiefWakeSchedule++; counters.notifyIdle++; }
    }
    const events = [...notices.values()];
    if (typeof body?.online !== 'boolean') {
      counters.eventsReturned += events.length;
      counters.pendingReturned += pending.length;
      counters.notificationsSqlReads += dbStats.read - sqlRead0;
      counters.notificationsSqlWrites += dbStats.write - sqlWrite0;
      return { events, pending };
    }
    counters.scheduleWakeState++;
    const wake = schedules.wakeState();
    counters.tasksHasWakeWork++;
    wake.active ||= Boolean(current || saving || pendingTaskWrites || deferredNoticesSize() ||
      await tasks.hasWakeWork());
    counters.notificationsWithWake++;
    counters.eventsReturned += events.length;
    counters.pendingReturned += pending.length;
    counters.notificationsSqlReads += dbStats.read - sqlRead0;
    counters.notificationsSqlWrites += dbStats.write - sqlWrite0;
    return { events, pending, wake };
  }

  async function taskInbox() {
    counters.taskInboxHandler++;
    const sqlRead0 = dbStats.read, sqlWrite0 = dbStats.write;
    counters.taskReportsFlushPending++;
    await taskReports.flushPending();
    counters.recallSweepStub++;
    counters.taskQueryListPendingRequests++;
    const requests = await taskQuery.listPendingRequests();
    counters.tasksHasActiveTasks++;
    const active = tasks.hasActiveTasks();
    counters.taskReportsStats++;
    const reports = taskReports.stats();
    counters.chiefWakeRevision++;
    const replies = chiefWake.revision();
    counters.taskInboxSqlReads += dbStats.read - sqlRead0;
    counters.taskInboxSqlWrites += dbStats.write - sqlWrite0;
    return { confirmed: true, active, requests, reports: { ...reports, replies } };
  }

  // ---- Fixture loaders (raw, separate from product counters) ----
  const fixtureLog = { ops: 0, writes: 0 };

  function fixtureWaitingTask({ sessionId, title = 'Synthetic task', requestId, kind = 'ask', createdAtMs, expiresAtMs = null }) {
    fixtureLog.ops++;
    const state = kind === 'permission' ? 'waiting_approval' : 'waiting_answer';
    const view = { sessionId, title, state, updatedAtMs: createdAtMs, createdAtMs, assignment: {} };
    taskViews.set(sessionId, view);
    raw.prepare(`INSERT OR REPLACE INTO bunny_task_runtime
      (session_id, state, error, turn_id, request_id, input_id, created_at_ms, updated_at_ms)
      VALUES (?,?,?,?,?,?,?,?)`).run(sessionId, state, null, 'turn-1', requestId, null, createdAtMs, createdAtMs);
    raw.prepare(`INSERT OR REPLACE INTO bunny_task_requests
      (request_id, session_id, kind, status, turn_id, message_id, payload_json, created_at_ms, expires_at_ms, resolved_at_ms, answer, decision, outcome, version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
      .run(requestId, sessionId, kind, 'pending', 'turn-1', 'msg-' + requestId, '{}', createdAtMs, expiresAtMs, null, null, null, null);
    fixtureLog.writes += 2;
    return requestId;
  }

  function fixtureTask({ sessionId, title = 'Synthetic task', state = 'completed', createdAtMs = now() }) {
    fixtureLog.ops++;
    taskViews.set(sessionId, { sessionId, title, state, updatedAtMs: createdAtMs, createdAtMs, assignment: {} });
    raw.prepare(`INSERT OR REPLACE INTO bunny_task_runtime
      (session_id, state, error, turn_id, request_id, input_id, created_at_ms, updated_at_ms)
      VALUES (?,?,?,?,?,?,?,?)`).run(sessionId, state, null, 'turn-1', null, null, createdAtMs, createdAtMs);
    fixtureLog.writes++;
    return sessionId;
  }

  function fixtureMainQuestion({ id, kind = 'mainAsk', createdAt, expiresAt = null, permission = false, status = 'pending' }) {
    fixtureLog.ops++;
    if (status === 'pending') mainQuestions.add(id);
    const ask = { status, createdAt: createdAt ?? now() };
    if (expiresAt != null) ask.expiresAt = expiresAt;
    if (kind === 'mainPermission' || permission) ask.permission = { action: 'synthetic.action', params: {}, source: { kind: 'task', runId: 'run-1' }, schemaVersion: 1, requestId: 'perm-' + id, digest: 'd', risk: 'low', createdAt: createdAt ?? now(), expiresAt: expiresAt ?? (createdAt ?? now()) + ASK_TIMEOUT_MS };
    raw.prepare('INSERT OR REPLACE INTO preview_messages (id,role,meta) VALUES (?,?,?)')
      .run(id, 'assistant', JSON.stringify({ ask }));
    fixtureLog.writes++;
    return id;
  }

  function fixtureNotice({ sessionId = mainSessionId, kind = 'completed', id }) {
    fixtureLog.ops++;
    addNotice({ sessionId, kind, id });
  }

  function fixtureCreateReminder({ requestId, runAtMs, kind = 'reminder', scheduleType = 'once', prompt = 'synthetic reminder' }) {
    fixtureLog.ops++;
    counters.scheduleCreateCalls++;
    return schedules.handle({
      op: 'create', kind, scheduleType, runAtMs, timezone: 'UTC', prompt, requestId,
    });
  }

  function fixtureDeliveredReport({ sessionId, state = 'completed', deliveredAtMs, createdAtMs = deliveredAtMs }) {
    fixtureLog.ops++;
    const key = 'tr_' + String(sessionId + ':' + state).padEnd(40, '0').replace(/[^a-f0-9]/g, '0').slice(0, 40);
    raw.prepare(`INSERT OR IGNORE INTO bunny_task_reports
      (report_key, session_id, main_session_id, dedupe_key, message_id, turn_id, state, error, title, text, meta_json, artifact_count, created_at_ms, delivered_at_ms, model_delivered, model_delivered_at_ms)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL)`)
      .run(key, sessionId, mainSessionId, 'synthetic-' + sessionId, 'm-' + sessionId, 't-' + sessionId, state, null, 'Synthetic', 'Synthetic report', '{}', 0, createdAtMs, deliveredAtMs);
    fixtureLog.writes++;
    return key;
  }

  function dbRows() {
    const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const counts = {};
    for (const name of tables) counts[name] = Number(raw.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n);
    return counts;
  }

  return {
    root, product, raw, db, dbStats, counters, fixtureLog,
    taskViews, tasks, eventStore, schedules, taskQuery, taskReports, chiefWake, permissions,
    mainQuestions, notices, wakeRequests,
    setNetworkReady(value) { networkReady = value; },
    setBusy({ current: c = null, saving: s = false, pendingWrites = 0, deferred = 0 } = {}) { current = c; saving = s; pendingTaskWrites = pendingWrites; deferredNotices = deferred; },
    notifications, taskInbox,
    fixtureWaitingTask, fixtureTask, fixtureMainQuestion, fixtureNotice, fixtureCreateReminder, fixtureDeliveredReport,
    dbRows,
    snapshotDb: () => snapshotDbStats(dbStats),
    diffDb: (before) => diffDbStats(before, dbStats),
    resetCounters() { Object.assign(counters, emptyCounters()); },
    close() { raw.close(); },
  };
}

// Faithful Flutter inbox-refresh model (bunny_home.dart:1673-1735).
// Needs only parsed server response; no Dart VM is required.
export class FlutterInboxModel {
  constructor() {
    this.baseline = null;
    this.confirmedIdle = 0;
    this.seconds = 4;
    this.reloads = 0;
    this.polls = 0;
    this.fetching = false;
    this.lastRequests = [];
  }
  resetOwner() { this.baseline = null; this.confirmedIdle = 0; this.seconds = 4; }
  parse(response) {
    const reports = response.reports || {};
    return {
      active: response.active === true,
      requests: Array.isArray(response.requests) ? response.requests : [],
      reports: {
        total: Number(reports.total || 0),
        latestAtMs: Number(reports.latestAtMs || 0),
        replies: Number(reports.replies || 0),
      },
    };
  }
  async poll(fetchInbox, { busy = false, sending = false, waiting = false } = {}) {
    if (this.fetching) return { trailing: true };
    this.fetching = true;
    this.polls++;
    let response;
    try {
      response = await fetchInbox();
    } catch {
      this.confirmedIdle = 0;
      this.seconds = 4;
      this.fetching = false;
      return { error: true, seconds: 4 };
    }
    const inbox = this.parse(response);
    const signature = `${inbox.reports.total}:${inbox.reports.latestAtMs}:${inbox.reports.replies}`;
    const baseline = this.baseline;
    const changed = baseline != null && baseline !== signature;
    const idle = response.active === false && inbox.requests.length === 0 && !changed && !busy && !sending;
    this.confirmedIdle = idle && baseline != null && !waiting ? this.confirmedIdle + 1 : 0;
    this.seconds = this.confirmedIdle >= 5 ? 30 : this.confirmedIdle >= 2 ? 16 : this.confirmedIdle === 1 ? 8 : 4;
    this.lastRequests = inbox.requests;
    let reload = false;
    if (baseline == null) {
      this.baseline = signature;
    } else if (changed && !sending && !busy) {
      this.reloads++;
      reload = true;
      this.baseline = signature;
    }
    this.fetching = false;
    return { signature, changed, reload, idle, confirmedIdle: this.confirmedIdle, seconds: this.seconds };
  }
}
