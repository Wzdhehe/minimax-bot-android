// SPDX-License-Identifier: AGPL-3.0-only
// Adapts the old transport QA busy-race check for V14: the old fixture set
// busy()=true on EVERY tasks() call, so it could not observe the V14 retry.
// This probe triggers busy() once during the first await tasks().
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const outFile = args.out ? path.resolve(String(args.out)) : null;
const DAY = 86400000;
const { createBunnyHistory } = await import(pathToFileURL(path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-history.mjs')).href);
const { createContextStore } = await import(pathToFileURL(path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs')).href);

function fixture({ now, taskHook }) {
  const db = new DatabaseSync(':memory:');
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
  const config = { now, capacity: 2000, model: 'one', taskCalls: 0, busy: false, views: [{ sessionId: 'job', title: 'Review', state: 'completed', updatedAtMs: 1 }] };
  const api = createBunnyHistory({
    db, main: 'chat', now: () => config.now,
    tasks: async () => { config.taskCalls++; if (taskHook) taskHook(config); return config.views; },
    getModels: async () => ({ assistant: config.model, task: 'worker' }),
    budget: () => config.capacity,
    contextStore: createContextStore({ db }),
    busy: () => config.busy,
    invalidate: () => {},
  });
  const m = { role: 'user', msg_id: 'j1', msg_content: 'job message', bunnyTurn: 'j1', bunnySpace: null };
  db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)').run('job', 'j1', config.now, JSON.stringify(m));
  const rows = () => db.prepare('SELECT session_id FROM local_runtime_message_rows ORDER BY id').all().map(x => x.session_id);
  return { db, api, config, rows };
}

const results = { root, node: process.version, at: new Date().toISOString(), cases: {}, assertions: [] };
const check = (name, ok, detail) => { results.assertions.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) }); if (!ok) results.failed = (results.failed || 0) + 1; };

{
  // one-shot busy race during await tasks(): arm the hook only for the first sweep,
  // after the fixture setup handles (which also call tasks()) have finished.
  let armed = false;
  let fired = false;
  const f = fixture({ now: DAY * 100, taskHook: (c) => { if (armed && !fired) { c.busy = true; fired = true; } } });
  await f.api.handle({ op: 'renameTask', task: 'job', title: 'Weekly review' });
  await f.api.handle({ op: 'historyPolicy', archive: 7, expiry: 1 });
  f.config.busy = false;
  f.config.now = DAY * 101;
  armed = true;
  await f.api.sweep(); // tasks() sets busy once -> should not consume the hourly slot
  armed = false;
  f.config.busy = false;
  const afterRace = f.rows();
  await f.api.sweep(); // same time retry should clear job on V14
  const sameSlot = f.rows();
  results.cases.busyRaceOneShot = { taskCalls: f.config.taskCalls, armed, fired, busyAfterRace: f.config.busy, rowAfterRace: afterRace, rowAfterSameSlotRetry: sameSlot, jobClearedSameSlot: !sameSlot.includes('job') };
  check('busy race retry clears job in same slot', !sameSlot.includes('job'), results.cases.busyRaceOneShot);
}
{
  // Adapted static check: V14 no longer contains the V13 literal
  // 'if(!rule.expiry||busy())return;' — verify nextSweep is not consumed before the
  // post-await busy() recheck, while the no-expiry early branch may set it directly.
  const src = fs.readFileSync(path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-history.mjs'), 'utf8');
  const sweepStart = src.indexOf('async function sweep(){');
  const body = sweepStart >= 0 ? src.slice(sweepStart, sweepStart + 1400) : '';
  const noExpiryEarly = /if\(!directory\.get\(\)\.expiry\)\{\s*nextSweep=now\(\)\+3600000;\s*return;\s*\}/.test(body);
  const retrySafe = /const views=await tasks\(\);\s*if\(busy\(\)\)return;\s*sweepViews\(views\);\s*nextSweep=now\(\)\+3600000;/.test(body);
  const oldLiteralPresent = src.includes('if(!rule.expiry||busy())return;');
  results.cases.staticSweepOrder = { sweepStart, noExpiryEarly, retrySafe, oldLiteralPresent };
  check('V14 sweep retries same slot after busy during await tasks()', retrySafe && noExpiryEarly, results.cases.staticSweepOrder);
  check('old static literal is gone (original static-audit check is obsolete)', !oldLiteralPresent);
}
{
  // control without busy race
  const f = fixture({ now: DAY * 100 });
  await f.api.handle({ op: 'renameTask', task: 'job', title: 'Weekly review' });
  await f.api.handle({ op: 'historyPolicy', archive: 7, expiry: 1 });
  f.config.now = DAY * 101;
  await f.api.sweep();
  results.cases.control = { row: f.rows(), cleared: !f.rows().includes('job') };
  check('control clears job without race', !f.rows().includes('job'));
}
{
  // batch cap 8 remains
  const f = fixture({ now: DAY * 100 });
  f.config.views = Array.from({ length: 10 }, (_, i) => ({ sessionId: 'job-' + i, title: 'Task ' + i, state: 'completed', updatedAtMs: 1 }));
  for (const v of f.config.views) {
    const m = { role: 'user', msg_id: v.sessionId, msg_content: 'x', bunnyTurn: v.sessionId, bunnySpace: null };
    f.db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)').run(v.sessionId, v.sessionId, f.config.now, JSON.stringify(m));
  }
  await f.api.handle({ op: 'historyPolicy', archive: 7, expiry: 1 });
  f.config.now = DAY * 101;
  await f.api.sweep();
  const remainingAfterFirst = f.rows().filter(x => x.startsWith('job-')).length;
  await f.api.sweep();
  const remainingSameSlot = f.rows().filter(x => x.startsWith('job-')).length;
  results.cases.batchCap = { remainingAfterFirst, remainingSameSlot, perSweepCap: 8 };
  check('batch cap 8 preserved', remainingAfterFirst === 2 && remainingSameSlot === 2, results.cases.batchCap);
}
results.summary = { assertions: results.assertions.length, passed: results.assertions.filter(a => a.ok).length, failed: results.assertions.filter(a => !a.ok).length };
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n'); }
console.log(JSON.stringify(results, null, 2));
process.exitCode = results.summary.failed ? 1 : 0;
