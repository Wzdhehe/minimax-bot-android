// SPDX-License-Identifier: AGPL-3.0-only
// V6 real-time soak (track A continuous process / track B 5-minute segments).
// Wall clock is real: no simulated clock is used to shorten the run. Every
// round exercises real product modules with synthetic data. The SQLite file
// lives in the run directory; writes are grouped in one transaction per round
// because the sandbox workspace is a network mount where each autocommit costs
// ~50 ms (measured in 17-ENVIRONMENT.md). That only changes fsync cadence.
// Usage: node soak/soak.mjs --minutes=120 --label=trackA-120m [--gc]
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { browserPolicy, dispatchReceipts, runtimeDiagnostics, createBunnyTaskEventStore, createBunnyNotes, createBriefs, createSchedules, createWorld, flush, sleep } from '../helpers/world.mjs';
import { createLifecycleWorld, makePermissionAsk, decisionBody } from '../helpers/world.mjs';
import { memorySnapshot, activeResources, activeRequests, activeHandles, fdCount, runsDir, tmpDir, parseArgs, gcIfAvailable, isoNow } from '../helpers/env.mjs';
import { openDb, walPragmas, sidecarBytes, countRows, checkpoint } from '../helpers/sqlite.mjs';

const args = parseArgs();
const minutes = Number(args.minutes ?? 120);
const label = args.label ?? ('soak-' + minutes + 'm');
const durationMs = Math.round(minutes * 60 * 1000);
const sampleEveryMs = Number(args.sampleMs ?? 30000);
const runRoot = path.join(runsDir(), 'soak', label);
fs.mkdirSync(runRoot, { recursive: true });
const jsonl = path.join(runRoot, 'samples.jsonl');
const summaryPath = path.join(runRoot, 'summary.json');
fs.writeFileSync(jsonl, '');

const tmp = tmpDir('soak-' + label);
const dbFile = path.join(tmp, 'main.db');
const db = openDb(dbFile, { pragmas: walPragmas() });
db.exec('PRAGMA wal_autocheckpoint=1000');

const clock = () => Date.now();
const world = createLifecycleWorld({ db });
const diag = runtimeDiagnostics(clock);
const receipts = dispatchReceipts();
const gate = browserPolicy();
const events = createBunnyTaskEventStore({ rawDb: db, now: clock });
const notes = createBunnyNotes({ db, now: clock });
const briefs = createBriefs(db, clock);
const scheduleNotices = [];
const schedules = createSchedules({ db, now: clock,
  dispatch: async () => ({ sessionId: 'sched-soak-session' }),
  lookup: async () => undefined, followup: { valid: () => false }, notify: n => scheduleNotices.push(n) });

const counters = {
  rounds: 0, permissionTransitions: 0, approvalSends: 0, approvalAcks: 0, queueAdvanceStarts: 0,
  diagnosticsTurns: 0, browserGateCalls: 0, dispatchClaims: 0, taskEvents: 0, noteOps: 0, briefOps: 0,
  scheduleOps: 0, schedulerCycles: 0, schedulerSubmits: 0, expectedErrors: 0, unexpectedErrors: 0,
  streams: 0, gcRetainedRss: null,
};
const errors = [];

function expectError(kind, promise) {
  return promise.then(value => { counters.unexpectedErrors++; errors.push({ kind, result: 'resolved', at: Date.now() }); return value; },
    error => { counters.expectedErrors++; return error?.message ?? String(error); });
}

async function waitFinished(w, id, attempts = 200) {
  for (let i = 0; i < attempts; i++) {
    if (w.finished.some(f => f.id === id)) return true;
    await flush();
  }
  return false;
}

async function drainRuns(w, max = 5) {
  for (let i = 0; i < max; i++) {
    const run = w.current;
    if (!run) { await flush(); if (!w.current) return; continue; }
    if (run.permission?.allow) {
      w.permissions.finish(run.permission.requestId, 'executed', JSON.stringify({ ok: true }), clock());
    }
    const id = run.id;
    if (!w.complete(id, 'completed')) { await flush(); continue; }
    const ok = await waitFinished(w, id);
    if (!ok) { errors.push({ kind: 'finish_timeout', id, at: Date.now() }); return; }
  }
}

async function approvalRound(r) {
  // 1. create one structured permission request and decide it through the
  //    real send controller (ack path queues behind a busy run, mirroring UI).
  const mode = r % 5;
  await drainRuns(world, 4);
  const askId = 'm-ask-' + r;
  const ask = makePermissionAsk(world.time.now(), { requestId: 'perm_' + randomUUID() });
  world.seedPermission(askId, ask);
  counters.permissionTransitions++;
  if (mode === 4) {
    // expired approval: advance past TTL, claim must fail without execution
    world.advance(PERMISSION_TTL_MS + 1);
    const res = await world.send(decisionBody(askId, ask, 'allow'));
    counters.approvalSends++;
    if (res.ok) { counters.unexpectedErrors++; errors.push({ kind: 'expired_claim_accepted', r }); }
    else if (res.error !== 'permission_expired') { counters.unexpectedErrors++; errors.push({ kind: 'expired_claim_wrong_error', r, error: res.error }); }
    else counters.expectedErrors++;
    return;
  }
  const decision = mode === 1 ? 'deny' : 'allow';
  const acknowledge = mode === 2 || mode === 3;
  const res = await world.send({ ...decisionBody(askId, ask, decision), ...(acknowledge ? { acknowledge: true } : {}) });
  counters.approvalSends++;
  if (!res.ok) { counters.unexpectedErrors++; errors.push({ kind: 'send_failed', r, error: res.error }); return; }
  if (acknowledge) counters.approvalAcks++;
  await drainRuns(world, 3);
  if (r % 11 === 0) {
    // duplicate decision on a closed request must be rejected
    const dup = await world.send(decisionBody(askId, ask, decision));
    if (dup.ok) { counters.unexpectedErrors++; errors.push({ kind: 'duplicate_claim_accepted', r }); }
  }
}

async function schedulerCycle(r) {
  // Real bunny-task-scheduler + real task-events over the V3 double world.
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

function batch(round) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error('batch_timeout')), 10000);
    t.unref?.();
    Promise.resolve().then(async () => {
      // --- business work of one round (DB writes share one transaction) ---
      db.exec('BEGIN IMMEDIATE');
      try {
        await approvalRound(round);
        // diagnostics: 2 turns with one model + 2 tools
        for (let k = 0; k < 2; k++) {
          const turn = diag.begin({ role: k ? 'task' : 'assistant', permissionMode: 'default',
            ...(k === 0 ? { permission: { allow: round % 2 === 0, action: 'browser' } } : {}) });
          const m = turn.model();
          m.event({ type: 'text', index: k });
          if (round % 17 === 0 && k === 1) m.finish(Error('provider_network')); else m.finish();
          turn.tool({ phase: 'started', name: 'browser', sequence: k });
          turn.tool({ phase: 'finished', name: 'browser', sequence: k,
            status: round % 13 === 0 ? 'failed' : 'executed',
            result: round % 13 === 0 ? '{"error":"permission_denied"}' : '{"ok":true}' });
          turn.finish(round % 29 === 0 && k === 1 ? 'failed' : 'completed');
          counters.diagnosticsTurns++;
        }
        // browser gate: latch blocks capability within a run
        const g = browserPolicy();
        if (round % 2) g.block();
        if (g.allowed() !== (round % 2 === 0)) throw Error('browser_gate');
        counters.browserGateCalls++;
        // dispatch receipts
        receipts.claims(['普通回复 ' + round]);
        receipts.claims(['已为你派发任务']);
        counters.dispatchClaims += 2;
        // task event append (bounded session rotation)
        events.append('soak-' + (round % 16), {
          type: round % 2 ? 'message.assistant' : 'message.user',
          payload: { text: '合成消息 ' + round + ' ' + '长内容'.repeat(40) },
          createdAtMs: clock(),
        });
        counters.taskEvents++;
        // notes: save then delete every 20 rounds (bounded one item)
        if (round % 20 === 0) {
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
        // briefs: write progress section every 25 rounds
        if (round % 25 === 0) {
          const cur = briefs.read('space-1');
          briefs.write('space-1', { revision: cur.revision, sections: [{ heading: '进展', content: '合成进展 ' + round }] });
          counters.briefOps++;
        }
        // schedules: create once then delete every 40 rounds
        if (round % 40 === 0) {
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
    activeRequests: activeRequests(), handles: activeHandles(), fds: fdCount(),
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

const startedAt = Date.now();
const startedAtIso = isoNow();
let round = 0;
let nextSample = startedAt + sampleEveryMs;
let lastSample = null;
fs.writeFileSync(jsonl, '');
// first sample (cold baseline)
lastSample = sample();
schedules.start();
try {
  while (Date.now() - startedAt < durationMs) {
    await batch(round);
    round++;
    if (round % 10 === 0) await schedulerCycle(round);
    if (Date.now() >= nextSample) {
      lastSample = sample();
      nextSample = Date.now() + sampleEveryMs;
      // light checkpoint so WAL does not grow across the entire soak
      checkpoint(db, 'PASSIVE');
    }
    await sleep(round % 3 === 0 ? 5 : 15);
  }
} catch (error) {
  counters.unexpectedErrors++;
  errors.push({ kind: 'soak_abort', message: error?.message ?? String(error), round });
}
const final = sample();
const actualMs = Date.now() - startedAt;
schedules.close();
try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
const finalFiles = sidecarBytes(dbFile);
const summary = {
  label, node: process.version, startedAt: startedAtIso, finishedAt: isoNow(), plannedMs: durationMs, actualMs,
  minutesActual: +(actualMs / 60000).toFixed(2), rounds: counters.rounds, counters,
  errors: errors.slice(0, 50), errorCount: errors.length,
  samples: samples.length, sampleEveryMs,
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
  finalRssMiB: +(final.rss / 1048576).toFixed(1), peakRssMiB: +(peakRss / 1048576).toFixed(1),
  heapMiB: +(final.heapUsed / 1048576).toFixed(1), gcRssMiB: final.gcRss ? +(final.gcRss / 1048576).toFixed(1) : null,
  dbMiB: +(finalFiles.total / 1048576).toFixed(2), samples: samples.length }, null, 1));
