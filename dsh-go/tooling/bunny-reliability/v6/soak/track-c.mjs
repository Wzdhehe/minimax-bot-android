// SPDX-License-Identifier: AGPL-3.0-only
// Track C soak: >= 10000 full-lifecycle rounds against real product modules.
// Each round drives the real preview send controller / approval queue /
// permission store through a lifecycle variant (allow+execute, deny, cancel
// mid-run, fail mid-run, expiry, permission-mode switch), and every 4th round
// drives the real task scheduler through create -> guidance -> interrupt ->
// resume -> complete. Schedules, notes, briefs, task events and diagnostics
// run on the same file-backed SQLite database. Every restartEvery rounds a
// process restart is simulated: the SQLite handle and every store are closed
// and rebuilt on the same database file. Wall clock is real; synthetic data
// only; no network, model, account or device is touched.
// Usage: node --expose-gc soak/track-c.mjs --rounds=10000 --label=trackC-10k
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import {
  createLifecycleWorld, makePermissionAsk, decisionBody, createBunnyTaskEventStore,
  createBunnyNotes, createBriefs, createSchedules, createWorld, runtimeDiagnostics,
  dispatchReceipts, browserPolicy, flush, sleep,
} from '../helpers/world.mjs';
import { memorySnapshot, activeResources, activeRequests, fdCount, runsDir, tmpDir, parseArgs, gcIfAvailable, isoNow } from '../helpers/env.mjs';
import { openDb, walPragmas, sidecarBytes, countRows, checkpoint } from '../helpers/sqlite.mjs';

const args = parseArgs();
const targetRounds = Number(args.rounds ?? 10000);
const maxMinutes = Number(args.maxMinutes ?? 90);
const label = args.label ?? ('trackC-' + targetRounds);
const sampleEveryMs = Number(args.sampleMs ?? 30000);
const restartEvery = Number(args.restartEvery ?? 500);
const durationMs = Math.round(maxMinutes * 60 * 1000);
const runRoot = path.join(runsDir(), 'soak', label);
fs.mkdirSync(runRoot, { recursive: true });
const jsonl = path.join(runRoot, 'samples.jsonl');
const summaryPath = path.join(runRoot, 'summary.json');
fs.writeFileSync(jsonl, '');

const tmp = tmpDir('soak-' + label);
const dbFile = path.join(tmp, 'main.db');
const clock = () => Date.now();

let db, world, schedules, notes, briefs, events;
const scheduleNotices = [];
function openStores() {
  db = openDb(dbFile, { pragmas: walPragmas() });
  db.exec('PRAGMA wal_autocheckpoint=1000');
  world = createLifecycleWorld({ db });
  schedules = createSchedules({ db, now: clock,
    dispatch: async () => ({ sessionId: 'sched-soak-session' }),
    lookup: async () => undefined, followup: { valid: () => false }, notify: n => scheduleNotices.push(n) });
  notes = createBunnyNotes({ db, now: clock });
  briefs = createBriefs(db, clock);
  events = createBunnyTaskEventStore({ rawDb: db, now: clock });
  schedules.start();
}
openStores();

const diag = runtimeDiagnostics(clock);
const receipts = dispatchReceipts();

const counters = {
  rounds: 0, permissionTransitions: 0, approvalSends: 0, approvalAcks: 0, approvalExecuted: 0,
  approvalDenied: 0, approvalCancelled: 0, approvalFailed: 0, approvalExpired: 0, modeSwitches: 0,
  diagnosticsTurns: 0, browserGateCalls: 0, dispatchClaims: 0, taskEvents: 0, noteOps: 0, briefOps: 0,
  scheduleOps: 0, schedulerCycles: 0, schedulerSubmits: 0, restarts: 0, restartRecovered: 0,
  expectedErrors: 0, unexpectedErrors: 0, gcRetainedRss: null,
};
const errors = [];

async function waitFinished(id, attempts = 400) {
  for (let i = 0; i < attempts; i++) {
    if (world.finished.some(f => f.id === id)) return true;
    await flush();
  }
  return false;
}

async function finishRound(run, status = 'completed') {
  const id = run.id;
  if (!world.complete(id, status)) { await flush(); if (world.current !== run) return true; throw Error('complete_rejected'); }
  if (!(await waitFinished(id))) throw Error('finish_timeout:' + status);
  return true;
}

async function drainRuns(max = 4) {
  for (let i = 0; i < max; i++) {
    const run = world.current;
    if (!run) { await flush(); if (!world.current) return; continue; }
    if (run.permission?.allow) {
      world.permissions.finish(run.permission.requestId, 'executed', JSON.stringify({ ok: true }), world.time.now());
    }
    await finishRound(run, 'completed');
  }
}

// variants: 0 allow+execute | 1 deny | 2 allow then cancel | 3 allow then fail |
//           4 expired before claim | 5 permission-mode switch + allow+execute
async function lifecycleRound(r) {
  await drainRuns(4);
  const v = r % 6;
  const askId = 'm-ask-' + (r % 64); // bounded fixture ask map (product rows are unique per request)
  const ask = makePermissionAsk(world.time.now(), { requestId: 'perm_' + randomUUID() });
  world.seedPermission(askId, ask);
  counters.permissionTransitions++;
  if (v === 4) {
    world.advance(PERMISSION_TTL_MS + 1);
    const res = await world.send(decisionBody(askId, ask, 'allow'));
    counters.approvalSends++;
    if (res.ok) throw Error('expired_claim_accepted');
    if (res.error !== 'permission_expired') throw Error('expired_wrong_error:' + res.error);
    counters.approvalExpired++;
    counters.expectedErrors++;
    return;
  }
  let expectedMode = null;
  if (v === 5) {
    expectedMode = r % 12 === 5 ? 'bypassPermissions' : 'default';
    world.setMode(expectedMode);
    counters.modeSwitches++;
  }
  const decision = v === 1 ? 'deny' : 'allow';
  const acknowledge = v === 2 || v === 3;
  const res = await world.send({ ...decisionBody(askId, ask, decision), ...(acknowledge ? { acknowledge: true } : {}) });
  counters.approvalSends++;
  if (!res.ok) throw Error('send_failed_round_' + r + '_v' + v + ':' + res.error);
  if (acknowledge) counters.approvalAcks++;
  await flush();
  if (v === 1) {
    counters.approvalDenied++;
    const rec = world.permissions.get(ask.permission.requestId);
    if (!rec || rec.decision !== 'deny' || rec.status !== 'completed' || rec.outcome !== 'denied') throw Error('deny_not_recorded_round_' + r);
    if (!world.current) throw Error('deny_run_missing_round_' + r);
    if (world.current.permission?.allow !== false) throw Error('deny_run_marked_allow_round_' + r);
    await drainRuns(2);
    return;
  }
  const run = world.current;
  if (!run) throw Error('no_started_run_round_' + r + '_v' + v);
  if (run.permission?.requestId !== ask.permission.requestId) throw Error('run_permission_mismatch_round_' + r);
  if (expectedMode !== null && run.permissionMode !== expectedMode) {
    throw Error('mode_mismatch_round_' + r + ':' + run.permissionMode + '!=' + expectedMode);
  }
  if (v === 2) {
    await finishRound(run, 'cancelled');
    counters.approvalCancelled++;
    const rec = world.permissions.get(ask.permission.requestId);
    if (rec.outcome !== 'needs_review') throw Error('cancel_outcome_round_' + r + ':' + rec.outcome);
    await drainRuns(2);
    return;
  }
  if (v === 3) {
    await finishRound(run, 'failed');
    counters.approvalFailed++;
    const rec = world.permissions.get(ask.permission.requestId);
    if (rec.outcome !== 'needs_review') throw Error('fail_outcome_round_' + r + ':' + rec.outcome);
    await drainRuns(2);
    return;
  }
  world.permissions.finish(run.permission.requestId, 'executed', JSON.stringify({ ok: true }), world.time.now());
  await finishRound(run, 'completed');
  counters.approvalExecuted++;
}

async function schedulerCycle(r) {
  const w = createWorld();
  try {
    const sid = 'task-soak-' + (r % 16);
    w.addTask(sid, { queuedAt: 100, content: '长测任务 ' + r });
    const sch = w.scheduler();
    await sch.kick();
    if (w.submissions.length !== 1) throw Error('kick_no_submit');
    counters.schedulerSubmits++;
    const guidance = await sch.append({ sessionId: sid, text: '补充：先做合成步骤 ' + r, requestId: 'guide-' + r });
    if (guidance.reused) throw Error('append_reused');
    const running = await sch.getTask(sid);
    await sch.interrupt({ sessionId: sid, version: running.interruptVersion, advance: false });
    for (let i = 0; i < 300; i++) { if ((await sch.getTask(sid)).state === 'stopped') break; await flush(); }
    const stopped = await sch.getTask(sid);
    if (stopped.state !== 'stopped') throw Error('stop_timeout');
    await sch.interrupt({ sessionId: sid, version: stopped.interruptVersion, advance: true, index: 0 });
    for (let i = 0; i < 300; i++) { if (w.submissions.length === 2) break; await flush(); }
    if (w.submissions.length !== 2) throw Error('resume_timeout');
    counters.schedulerSubmits++;
    w.finish(sch, w.submissions[1]);
    for (let i = 0; i < 300; i++) { if ((await sch.getTask(sid)).state === 'completed') break; await flush(); }
    await sch.close();
    counters.schedulerCycles++;
  } finally {
    try { w.rawDb.close(); } catch {}
  }
}

async function restart() {
  await drainRuns(6);
  try { await schedules.close(); } catch {}
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
  try { db.close(); } catch {}
  openStores();
  counters.restarts++;
  try {
    const recovered = world.permissions.recoverInterrupted(world.time.now());
    counters.restartRecovered += recovered;
  } catch (error) {
    errors.push({ kind: 'restart_recover', message: error?.message ?? String(error) });
  }
}

function batch(round) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error('batch_timeout')), 15000);
    t.unref?.();
    Promise.resolve().then(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        await lifecycleRound(round);
        // diagnostics: one turn with model + one tool event
        const turn = diag.begin({ role: 'task', permissionMode: 'default',
          ...(round % 2 ? { permission: { allow: round % 4 === 0, action: 'browser' } } : {}) });
        const m = turn.model();
        m.event({ type: 'text', index: 0 });
        if (round % 17 === 0) m.finish(Error('provider_network')); else m.finish();
        turn.tool({ phase: 'started', name: 'browser', sequence: 0 });
        turn.tool({ phase: 'finished', name: 'browser', sequence: 0,
          status: round % 13 === 0 ? 'failed' : 'executed',
          result: round % 13 === 0 ? '{"error":"permission_denied"}' : '{"ok":true}' });
        turn.finish(round % 29 === 0 ? 'failed' : 'completed');
        counters.diagnosticsTurns++;
        // browser gate: latch blocks capability within a run
        const g = browserPolicy();
        if (round % 2) g.block();
        if (g.allowed() !== (round % 2 === 0)) throw Error('browser_gate');
        counters.browserGateCalls++;
        // dispatch receipts
        receipts.claims(['普通回复 ' + round]);
        receipts.claims(['已为你派发任务']);
        counters.dispatchClaims += 2;
        // task events on a bounded session rotation
        events.append('soak-' + (round % 16), {
          type: round % 2 ? 'message.assistant' : 'message.user',
          payload: { text: '合成消息 ' + round + ' ' + '长内容'.repeat(40) },
          createdAtMs: clock(),
        });
        counters.taskEvents++;
        // notes: toggle on, save, delete (bounded one item)
        if (round % 15 === 0) {
          const cur = notes.handle({ op: 'list' });
          if (!cur.enabled) notes.handle({ op: 'toggle', version: cur.version, enabled: true });
          else {
            const state = notes.handle({ op: 'list' });
            notes.handle({ op: 'save', kind: 'constraint', key: 'soak', text: '合成约束 ' + round, version: state.version });
            const state2 = notes.handle({ op: 'list' });
            notes.handle({ op: 'delete', kind: 'constraint', key: 'soak', version: state2.version });
            counters.noteOps += 2;
          }
        }
        // briefs: write progress section
        if (round % 20 === 0) {
          const cur = briefs.read('space-1');
          briefs.write('space-1', { revision: cur.revision, sections: [{ heading: '进展', content: '合成进展 ' + round }] });
          counters.briefOps++;
        }
        // schedules: create then delete
        if (round % 25 === 0) {
          const job = schedules.handle({ op: 'create', requestId: 'sched-' + round + '-' + randomUUID().slice(0, 8),
            kind: 'task', timezone: 'Asia/Shanghai', scheduleType: 'once', runAtMs: clock() + 3600000,
            prompt: '合成定时任务 ' + round });
          schedules.handle({ op: 'list' });
          schedules.handle({ op: 'delete', id: job.id, version: job.version });
          counters.scheduleOps += 2;
        }
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
      counters.rounds = round + 1;
      resolve();
    }).catch(error => { clearTimeout(t); reject(error); });
  });
}

// --- sampling ---
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
const samples = [];
let peakRss = 0, peakHeap = 0, maxLag = 0;
let prevCpu = process.cpuUsage();
let prevWall = Date.now();
function sample() {
  const cpu = process.cpuUsage(prevCpu);
  const wall = Date.now() - prevWall;
  prevCpu = process.cpuUsage();
  prevWall = Date.now();
  const mem = memorySnapshot();
  const lagMean = loop.mean / 1e6, lagMax = loop.max / 1e6;
  if (lagMax > maxLag) maxLag = lagMax;
  loop.reset();
  const files = sidecarBytes(dbFile);
  const row = {
    at: isoNow(), elapsedMs: Date.now() - startedAt, rounds: counters.rounds,
    rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, arrayBuffers: mem.arrayBuffers,
    cpuUserMs: Math.round(cpu.user / 1000), cpuSystemMs: Math.round(cpu.system / 1000), wallMs: wall,
    cpuPercentOneCore: wall > 0 ? +(((cpu.user + cpu.system) / 1000) / wall * 100).toFixed(2) : null,
    loopDelayMeanMs: +lagMean.toFixed(3), loopDelayMaxMs: +lagMax.toFixed(3),
    activeResources: activeResources().length, resourceNames: [...new Set(activeResources())].sort(),
    activeRequests: activeRequests(), handles: activeHandlesCount(), fds: fdCount(),
    dbBytes: files.main, walBytes: files.wal, dbTotalBytes: files.total,
    taskEventRows: countRows(db, 'bunny_task_events'), permissionRows: countRows(db, 'preview_permission_requests'),
    counters: { ...counters },
    fixture: { started: world.started.length, finished: world.finished.length, submissions: world.submissions.length, events: world.events.length },
  };
  world.trim(8);
  if (gcIfAvailable()) {
    const after = memorySnapshot();
    row.gcRss = after.rss; row.gcHeapUsed = after.heapUsed; counters.gcRetainedRss = after.rss;
  }
  if (mem.rss > peakRss) peakRss = mem.rss;
  if (mem.heapUsed > peakHeap) peakHeap = mem.heapUsed;
  samples.push(row);
  fs.appendFileSync(jsonl, JSON.stringify(row) + '\n');
  return row;
}
function activeHandlesCount() { return typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : null; }

const startedAt = Date.now();
const startedAtIso = isoNow();
let round = 0;
let nextSample = startedAt + sampleEveryMs;
let lastSample = sample();
try {
  while (round < targetRounds && Date.now() - startedAt < durationMs) {
    if (round > 0 && round % restartEvery === 0) await restart();
    await batch(round);
    round++;
    if (round % 4 === 0) await schedulerCycle(round);
    if (Date.now() >= nextSample) {
      lastSample = sample();
      nextSample = Date.now() + sampleEveryMs;
      checkpoint(db, 'PASSIVE');
    }
    await sleep(round % 3 === 0 ? 2 : 5);
  }
} catch (error) {
  counters.unexpectedErrors++;
  errors.push({ kind: 'soak_abort', message: error?.message ?? String(error), round });
}
const final = sample();
const actualMs = Date.now() - startedAt;
try { await schedules.close(); } catch {}
try { checkpoint(db, 'TRUNCATE'); } catch {}
const finalFiles = sidecarBytes(dbFile);
const summary = {
  label, node: process.version, startedAt: startedAtIso, finishedAt: isoNow(), targetRounds, plannedMaxMs: durationMs, actualMs,
  minutesActual: +(actualMs / 60000).toFixed(2), rounds: counters.rounds, counters,
  errors: errors.slice(0, 50), errorCount: errors.length,
  samples: samples.length, sampleEveryMs, restartEvery,
  peakRss, peakHeap, finalRss: final.rss, finalHeap: final.heapUsed, maxLoopDelayMs: +maxLag.toFixed(3),
  finalGcRss: final.gcRss ?? null, finalGcHeap: final.gcHeapUsed ?? null,
  db: { file: dbFile, bytesBeforeCheckpoint: finalFiles.total, mainBytes: finalFiles.main, walBytes: finalFiles.wal,
        taskEventRows: countRows(db, 'bunny_task_events'), permissionRows: countRows(db, 'preview_permission_requests') },
  scheduleNotices: scheduleNotices.length,
  samplePaths: { jsonl, summary: summaryPath },
};
fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(runRoot, 'done.json'), JSON.stringify({ finishedAt: isoNow(), actualMs }) + '\n');
try { db.close(); } catch {}
console.log(JSON.stringify({ label, rounds: counters.rounds, actualMinutes: summary.minutesActual, errors: errors.length,
  errorSample: errors.slice(0, 3), restarts: counters.restarts, finalRssMiB: +(final.rss / 1048576).toFixed(1),
  peakRssMiB: +(peakRss / 1048576).toFixed(1), heapMiB: +(final.heapUsed / 1048576).toFixed(1),
  gcRssMiB: final.gcRss ? +(final.gcRss / 1048576).toFixed(1) : null,
  dbMiB: +(finalFiles.total / 1048576).toFixed(2), samples: samples.length }, null, 1));
