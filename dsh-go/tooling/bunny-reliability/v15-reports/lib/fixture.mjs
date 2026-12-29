// SPDX-License-Identifier: AGPL-3.0-only
// Real-product-module world for V15 report delivery/reliability tests.
// Mirrors bunny-preview.mjs call sites without HTTP/Flutter/Android layers.
import {DatabaseSync} from 'node:sqlite';
import {existsSync, mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';

export const MODEL = Object.freeze({providerId: 'fixture', modelId: 'scripted', apiFormat: 'anthropic-messages', contextWindow: 128000});
const crashError = (where) => Object.assign(new Error('simulated_process_death:' + where), {code: 'V15_SIMULATED_DEATH'});

function makeDb(real, hooks, state) {
  const guard = () => { if (state.dead) throw crashError(state.deathWhere || 'closed'); };
  const wrapStatement = (stmt, sql) => ({
    run(...args) {
      guard();
      for (const fn of state.runListeners || []) fn(sql, args, real, state);
      if (hooks.onRun) hooks.onRun(sql, args, real, state);
      guard();
      return stmt.run(...args);
    },
    all(...args) {
      guard();
      if (hooks.onAll) hooks.onAll(sql, args, real, state);
      guard();
      return stmt.all(...args);
    },
    get(...args) {
      guard();
      if (hooks.onGet) hooks.onGet(sql, args, real, state);
      guard();
      return stmt.get(...args);
    },
  });
  const db = {
    exec(sql) {
      guard();
      if (hooks.onExec) hooks.onExec(sql, real, state);
      guard();
      return real.exec(sql);
    },
    prepare(sql) {
      guard();
      const stmt = real.prepare(sql);
      return wrapStatement(stmt, sql);
    },
    close() { return real.close(); },
    get raw() { return real; },
  };
  return db;
}

export async function createWorld({
  mods, clock, dir, file, name = 'world', mainSessionId = 'main-1',
  autoWake = true, reuse = false, scope = () => null,
  assess, artifacts, ready, onResult, beforeWake, startup = true,
  flushPendingOnStart = true, postMessage, annotateMessage, readTask, titles,
  initialTasks,
}) {
  if (!existsSync(dir)) mkdirSync(dir, {recursive: true});
  const dbFile = file || join(dir, name + '.db');
  const real = new DatabaseSync(dbFile);
  const state = {dead: false, deathWhere: null, closing: false, runListeners: []};
  const hooks = {onExec: null, onRun: null, onAll: null, onGet: null, afterPost: null};
  const db = makeDb(real, hooks, state);
  const log = [];
  const push = (type, detail = {}) => {
    const entry = {at: clock.now(), type, ...detail};
    log.push(entry);
    return entry;
  };
  real.exec(`CREATE TABLE IF NOT EXISTS preview_messages(
      id TEXT PRIMARY KEY, meta TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS local_runtime_message_rows(
      session_id TEXT NOT NULL, msg_id TEXT NOT NULL, turn_id TEXT, role TEXT,
      data_json TEXT, created_at_ms INTEGER, UNIQUE(session_id, msg_id));`);
  const board = mods.workbench.createWorkbench({db, session: {listSpaces: async () => []}});
  if (!reuse) {
    await board.change({op: 'settings', revision: 0, slots: 2, autoReview: false,
      autoWake, autoRework: false});
  }
  const meter = mods.chiefPolicy.createChiefMeter(db, () => board.read(), () => clock.now());
  const tasks = new Map(initialTasks || []);
  const titleOf = (sessionId) => titles?.[sessionId] || ('任务 ' + sessionId);
  const world = {
    mods, clock, db, raw: real, hooks, state, board, meter, log, push,
    file: dbFile, mainSessionId, tasks,
    modelCalls: [], modelReturns: [], modelErrors: [], claims: [],
    deliveries: [], postAttempts: [], annotations: [], results: [], notices: [],
    stateFlags: {current: false, saving: false, pendingTaskWrites: 0, enabled: true},
    closed: false,
  };
  state.runListeners.push((sql, args) => {
    if (/^UPDATE bunny_chief_queue SET claimed=\?/.test(sql.trim()) && args.length === 3) {
      const entry = {at: clock.now(), batch: args[1], key: args[2]};
      world.claims.push(entry);
      world.push('chief_claim', {batch: args[1], key: args[2]});
    }
  });
  world.setCurrent = (value) => { world.stateFlags.current = Boolean(value); };
  world.setSaving = (value) => { world.stateFlags.saving = Boolean(value); };
  world.setEnabled = (value) => { world.stateFlags.enabled = Boolean(value); };
  world.setAutoWake = async (value) => {
    const current = board.read();
    const next = await board.change({op: 'settings', revision: current.revision, slots: 2,
      autoReview: false, autoWake: value, autoRework: false});
    push('auto_wake', {value: next.autoWake});
    return next;
  };

  const defaultReadTask = async (sessionId) => {
    const info = tasks.get(sessionId) || {};
    const stateValue = info.state || 'completed';
    return {
      task: {sessionId, title: info.title || titleOf(sessionId), state: stateValue,
        ...(info.error ? {error: info.error} : {})},
      events: [{type: 'message.assistant', roundId: info.roundId || 'round-1',
        payload: {text: info.finalText || ('合成任务结果 ' + sessionId)}}],
    };
  };

  const defaultPostMessage = async (message) => {
    world.postAttempts.push({at: clock.now(), ...message});
    db.prepare(`INSERT INTO local_runtime_message_rows
        (session_id, msg_id, turn_id, role, data_json, created_at_ms)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(session_id, msg_id) DO UPDATE SET
          turn_id=excluded.turn_id, data_json=excluded.data_json`)
      .run(message.sessionId, message.messageId, message.turnId, 'assistant',
        JSON.stringify({msg_id: message.messageId, role: 'assistant', msg_content: message.text,
          taskReportId: message.taskSessionId}), clock.now());
    push('report_message_posted', {messageId: message.messageId, taskSessionId: message.taskSessionId});
    if (hooks.afterPost) hooks.afterPost(message, real, state, world);
  };
  const defaultAnnotate = (messageId, meta) => {
    world.annotations.push({at: clock.now(), messageId, meta});
    db.prepare(`INSERT INTO preview_messages(id, meta) VALUES (?,?)
        ON CONFLICT(id) DO UPDATE SET meta=excluded.meta`).run(messageId, JSON.stringify(meta));
    push('report_message_annotated', {messageId, reportKey: meta?.reportKey});
  };

  let chiefWake;
  let wakes;

  const reports = mods.reports.createBunnyTaskReports({
    rawDb: db, mainSessionId, now: () => clock.now(),
    readTask: readTask || defaultReadTask,
    postMessage: postMessage ? (message) => postMessage(world, message) : defaultPostMessage,
    annotateMessage: annotateMessage ? (id, meta) => annotateMessage(world, id, meta) : defaultAnnotate,
    onDelivered(report) {
      world.deliveries.push({at: clock.now(), reportKey: report.reportKey,
        sessionId: report.sessionId, state: report.state});
      world.push('report_on_delivered', {reportKey: report.reportKey, sessionId: report.sessionId, state: report.state});
      chiefWake?.schedule();
    },
  });
  world.reports = reports;

  const schedules = mods.schedules.createSchedules({
    db, now: () => clock.now(), dispatch: async () => { throw Error('synthetic_dispatch_unused'); },
  });
  world.schedules = schedules;

  if (beforeWake) await beforeWake(world, db, board);

  const defaultReady = () => (!world.closed && !world.stateFlags.current && !world.stateFlags.saving &&
    !world.stateFlags.pendingTaskWrites && world.stateFlags.enabled && meter.allowed('wake')) ? MODEL : null;
  const assessImpl = async (model, rows, signal) => {
    // Real assess() receives data rows without queue keys; recover the member
    // key from the product's own claim UPDATE (same batch, same session).
    const latestBatch = world.claims.length ? world.claims.at(-1).batch : null;
    const batchClaims = latestBatch ? world.claims.filter((c) => c.batch === latestBatch) : [];
    const usedKeys = new Set();
    const infoFor = (key) => {
      try {
        return db.prepare('SELECT session_id,state,title FROM bunny_task_reports WHERE report_key=?').get(key);
      } catch { return null; }
    };
    const mapKey = (row) => {
      if (row.key) return row.key;
      const matches = batchClaims.filter((c) => {
        if (usedKeys.has(c.key)) return false;
        const r = infoFor(c.key);
        return r && r.session_id === row.id && r.state === row.state &&
          (r.title === row.title || row.title === undefined);
      });
      const pick = matches.at(-1) || batchClaims.find((c) => {
        const r = infoFor(c.key);
        return r && r.session_id === row.id && !usedKeys.has(c.key);
      });
      if (pick) usedKeys.add(pick.key);
      return pick?.key || null;
    };
    const snapshot = rows.map((row) => ({id: row.id, key: mapKey(row), state: row.state,
      title: row.title, scheduledFor: row.scheduledFor}));
    world.modelCalls.push({at: clock.now(), batchKey: latestBatch, rows: snapshot});
    world.push('model_call', {batchKey: latestBatch, keys: snapshot.map((r) => r.key), count: snapshot.length});
    try {
      const reply = await (assess ? assess(world, model, rows, signal)
        : ('综合结论：' + snapshot.map((r) => r.id + ':' + r.state).join(', ')));
      world.modelReturns.push({at: clock.now(), keys: snapshot.map((r) => r.key), reply});
      world.push('model_return', {keys: snapshot.map((r) => r.key), reply: typeof reply === 'string' ? reply.slice(0, 80) : reply});
      return reply;
    } catch (error) {
      world.modelErrors.push({at: clock.now(), keys: snapshot.map((r) => r.key), error: error?.message || String(error)});
      world.push('model_error', {keys: snapshot.map((r) => r.key), error: error?.message || String(error)});
      throw error;
    }
  };

  wakes = mods.wakeRuntime.wakeRuntime({
    clock: () => clock.now(), monotonic: () => clock.monotonic(),
    busy: () => Boolean(world.stateFlags.current || world.stateFlags.saving ||
      world.stateFlags.pendingTaskWrites || !world.stateFlags.enabled),
    handlers: {reports: () => chiefWake.drain()},
  });
  chiefWake = mods.chiefWake.createChiefWake({
    requestWake: () => wakes.request('reports', 2000),
    cronFor: schedules.runForReport,
    db, main: mainSessionId, now: () => clock.now(), scope,
    artifacts: artifacts || (() => []),
    markDelivered: reports.markModelDelivered,
    onResult(batch, silent) {
      const lastKey = batch.at(-1)?.key;
      world.results.push({at: clock.now(), keys: batch.map((r) => r.key), batchKey: lastKey, silent});
      world.push('chief_result', {keys: batch.map((r) => r.key), batchKey: lastKey, silent});
      if (onResult) onResult(world, batch, silent);
    },
    ready: async () => (ready ? await ready(world) : defaultReady()),
    assess: assessImpl,
  });
  world.chiefWake = chiefWake;
  world.wakes = wakes;

  if (startup) {
    if (flushPendingOnStart) {
      try { world.flushPendingResult = await reports.flushPending(); }
      catch (error) { world.flushPendingError = error?.message || String(error); }
    }
    chiefWake.schedule();
  }

  world.deliver = async ({sessionId, state = 'completed', dedupeKey, roundId, dispatch,
    error, title, finalText, track = true, skipReport = false}) => {
    const info = tasks.get(sessionId) || {};
    tasks.set(sessionId, {...info, state, roundId: roundId || dedupeKey,
      ...(title ? {title} : {}), ...(finalText ? {finalText} : {}), ...(error ? {error} : {})});
    if (dispatch && track) chiefWake.track(sessionId, dispatch);
    if (skipReport) return undefined;
    const result = await reports.deliver({sessionId, state, dedupeKey,
      ...(roundId ? {roundId} : {}), ...(error ? {error} : {})});
    push('deliver', {sessionId, state, dedupeKey, reportKey: result.reportKey});
    return result;
  };

  world.reportView = (reportKey) => {
    const record = reports.get(reportKey);
    const queue = db.prepare('SELECT key,batch,claimed,reply FROM bunny_chief_queue WHERE key=?').get(reportKey);
    const batch = queue?.batch ? db.prepare('SELECT key,batch,claimed,reply FROM bunny_chief_queue WHERE key=?').get(queue.batch) : null;
    const message = db.prepare('SELECT COUNT(*) AS total FROM local_runtime_message_rows WHERE msg_id=?').get(record?.messageId || '');
    const preview = db.prepare('SELECT meta FROM preview_messages WHERE id=?').get(record?.messageId || '');
    return {
      reportKey,
      record: record ? {reportKey: record.reportKey, sessionId: record.sessionId, state: record.state,
        title: record.title, deliveredAtMs: record.deliveredAtMs, modelDelivered: record.modelDelivered,
        textLength: record.text?.length ?? 0} : null,
      queue: queue || null,
      batch: batch || null,
      batchReply: batch?.reply ?? null,
      chiefReply: chiefWake.reply(reportKey) ?? null,
      messageRows: Number(message?.total ?? 0),
      annotated: Boolean(preview?.meta && JSON.parse(preview.meta).reportKey === reportKey),
    };
  };
  world.queueRows = () => db.prepare('SELECT key,batch,claimed,reply FROM bunny_chief_queue ORDER BY rowid').all();
  world.queueRowsForMain = (mainId) => db.prepare(`SELECT q.key,q.batch,q.claimed,q.reply FROM bunny_chief_queue q
    JOIN bunny_task_reports r ON r.report_key=q.key WHERE r.main_session_id=? ORDER BY q.rowid`).all(mainId);
  world.journalEntries = () => db.prepare("SELECT item,target,proof FROM bunny_chief_delivery WHERE owner=? AND kind='report' ORDER BY item").all(mainSessionId);
  world.messageRows = () => db.prepare('SELECT session_id,msg_id,turn_id,data_json FROM local_runtime_message_rows ORDER BY rowid').all();
  world.advance = (ms) => clock.advance(ms);
  world.abandon = () => {
    world.closed = true;
    try { wakes.close(); } catch {}
    state.dead = true;
    state.deathWhere = 'abandoned';
    try { real.close(); } catch {}
  };
  world.close = async () => {
    if (world.closed) return;
    world.closed = true;
    try { await chiefWake.close(); } catch {}
    try { await wakes.close(); } catch {}
    try { real.close(); } catch {}
  };
  return world;
}

export async function reopenWorld({mods, clock, dir, file, ...options}) {
  if (!existsSync(file)) throw new Error('reopen_db_missing');
  return createWorld({mods, clock, dir, file, reuse: true, ...options});
}
