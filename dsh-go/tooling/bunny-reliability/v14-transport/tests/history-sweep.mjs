// SPDX-License-Identifier: AGPL-3.0-only
// Actual untouched product module: dsh-go/runtime/minimax-bot-host/bunny-history.mjs
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {instrumentDb} from '../lib/measure.mjs';

const DAY = 86400000;

async function load(root) {
  return import(pathToFileURL(join(root, 'dsh-go/runtime/minimax-bot-host/bunny-history.mjs')).href);
}

function fixture(root, createBunnyHistory, createContextStore, {now = DAY * 100, taskHook} = {}) {
  const db = new DatabaseSync(':memory:');
  const meter = instrumentDb(db);
  db.exec(`
    CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id,msg_id,created_at_ms,data_json);
    CREATE TABLE preview_messages(id PRIMARY KEY, meta);
    CREATE TABLE preview_attachments(id,size,name,mime,created_at);
    CREATE TABLE bunny_task_input_extras(input_id,payload);
    CREATE TABLE bunny_task_events(session_id,type,dedupe_key,payload_json,seq);
    CREATE TABLE bunny_task_inputs(input_id,session_id,content,permission_json);
    CREATE TABLE bunny_task_requests(session_id,payload_json,answer);
    CREATE TABLE bunny_task_reports(session_id,model_delivered,main_session_id,report_key);
    CREATE TABLE bunny_chief_queue(key,batch);
  `);
  const config = {
    now, sessionId: 'job', state: 'completed', capacity: 2000, model: 'one', invalidations: 0,
    views: [
      {sessionId: 'job', title: 'Review', state: 'completed', updatedAtMs: 1},
      {sessionId: 'live', title: 'Live', state: 'running', updatedAtMs: 1},
    ],
    taskCalls: 0, busy: false, reviewing: false,
  };
  const api = createBunnyHistory({
    db, main: 'chat', now: () => config.now,
    reviewing: () => config.reviewing,
    tasks: async () => {
      config.taskCalls += 1;
      if (taskHook) taskHook(config);
      return config.views;
    },
    getModels: async () => ({assistant: config.model, task: 'worker'}),
    budget: () => config.capacity,
    contextStore: createContextStore({db}),
    busy: () => config.busy,
    invalidate: () => config.invalidations++,
  });
  for (const [session, msg_id] of [['job', 'j1'], ['live', 'l1'], ['chat', 'c1']]) {
    const m = {role: 'user', msg_id, msg_content: session + ' message', bunnyTurn: msg_id, bunnySpace: null};
    db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)')
      .run(session, msg_id, config.now, JSON.stringify(m));
  }
  const rows = () => db.prepare('SELECT session_id FROM local_runtime_message_rows ORDER BY id').all().map(x => x.session_id);
  return {db, api, config, meter, rows};
}

export async function run({root}) {
  const {createBunnyHistory} = await load(root);
  const contextModule = await import(pathToFileURL(join(root, 'dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs')).href);
  const {createContextStore} = contextModule;
  const out = {module: 'bunny-history.mjs', gateMs: 3600000, cases: {}};

  // 1) Exact hourly gate: one tasks() call per 3,600,000 ms after a consumed slot.
  {
    const f = fixture(root, createBunnyHistory, createContextStore, {now: 1000});
    f.config.views = [
      {sessionId: 'job', title: 'Review', state: 'completed', updatedAtMs: 1},
    ];
    await f.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    const t0 = f.config.now;
    const base = f.config.taskCalls;      // historyPolicy handle itself enumerates tasks once
    await f.api.sweep();                  // consumes slot; job archives only after 7d, so not expired
    const first = f.config.taskCalls;
    f.config.now = t0 + 3599999;
    await f.api.sweep();
    const before = f.config.taskCalls;
    f.config.now = t0 + 3600000;
    await f.api.sweep();
    const at = f.config.taskCalls;
    out.cases.hourGate = {t0, baseTaskCalls: base, firstTaskCalls: first, callsBeforeGate: before, callsAtGate: at,
      gated: first === base + 1 && before === first && at === first + 1};
  }

  // 2) Policy reset (historyPolicy / archiveDays) resets the gate immediately.
  {
    const f = fixture(root, createBunnyHistory, createContextStore, {now: 1000});
    f.config.views = [];
    await f.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    await f.api.sweep();
    const afterFirst = f.config.taskCalls;
    await f.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    const beforeResetSweep = f.config.taskCalls;
    await f.api.sweep();
    const afterReset = f.config.taskCalls;
    await f.api.handle({op: 'archiveDays', archive: 0});
    const beforeDaysSweep = f.config.taskCalls;
    await f.api.sweep();
    const afterDays = f.config.taskCalls;
    out.cases.policyReset = {afterFirst, beforeResetSweep, afterReset, beforeDaysSweep, afterDays,
      resetWorks: afterReset === beforeResetSweep + 1, disableSkipsTasks: afterDays === beforeDaysSweep};
  }

  // 3) Busy race while awaiting tasks(): the hourly slot is consumed before the
  // second busy() check, so the eligible task is not swept for another full hour.
  {
    const day = DAY;
    let makeBusy = true;
    const f = fixture(root, createBunnyHistory, createContextStore, {
      now: day * 100,
      taskHook(config) { if (makeBusy) config.busy = true; },
    });
    // Rename only 'job'; policy opt-in sets rule.changed = day100, expires = day101.
    await f.api.handle({op: 'renameTask', task: 'job', title: 'Weekly review'});
    await f.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    f.config.now = day * 101;
    makeBusy = true;
    await f.api.sweep();                  // busy becomes true during await tasks()
    f.config.busy = false;
    const afterRace = f.rows();
    await f.api.sweep();                  // same time, slot already consumed
    const stillThere = f.rows().includes('job');
    f.config.now += 3600000;
    await f.api.sweep();
    const afterHour = f.rows();
    out.cases.busyRace = {
      rowAfterRace: afterRace, jobStillPresentSameSlot: stillThere,
      jobPresentAfterOneHour: afterHour.includes('job'),
      taskCalls: f.config.taskCalls,
      defect: stillThere && afterHour.includes('job'),
    };

    // Control: without the in-flight busy race the same task is cleared immediately.
    const c = fixture(root, createBunnyHistory, createContextStore, {now: day * 100});
    await c.api.handle({op: 'renameTask', task: 'job', title: 'Weekly review'});
    await c.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    c.config.now = day * 101;
    await c.api.sweep();
    out.cases.busyRace.controlCleared = !c.rows().includes('job');
  }

  // 4) Expired tasks per sweep are bounded at 8; next slots still wait an hour.
  {
    const day = DAY;
    const f = fixture(root, createBunnyHistory, createContextStore, {now: day * 100});
    f.config.views = Array.from({length: 10}, (_, i) => ({
      sessionId: 'job-' + i, title: 'Task ' + i, state: 'completed', updatedAtMs: 1,
    }));
    for (const v of f.config.views) {
      const m = {role: 'user', msg_id: v.sessionId, msg_content: 'x', bunnyTurn: v.sessionId, bunnySpace: null};
      f.db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)')
        .run(v.sessionId, v.sessionId, f.config.now, JSON.stringify(m));
    }
    await f.api.handle({op: 'historyPolicy', archive: 7, expiry: 1});
    f.config.now = day * 101;
    await f.api.sweep();
    const remainingAfterFirst = f.rows().filter(x => x.startsWith('job-')).length;
    await f.api.sweep();
    const remainingSameSlot = f.rows().filter(x => x.startsWith('job-')).length;
    out.cases.batchCap = {remainingAfterFirst, remainingSameSlot, perSweepCap: 8,
      batchCapConfirmed: remainingAfterFirst === 2 && remainingSameSlot === 2};
  }

  // 5) Sweep is endpoint-driven in Preview: task/inbox is its only caller.
  out.cases.hourGateMs = 3600000;
  return out;
}
