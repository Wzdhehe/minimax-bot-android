// SPDX-License-Identifier: AGPL-3.0-only
// Phase 3 wall-clock soak: real Node modules + real SQLite files + real timers.
// Host metrics only; never converted to Android frame rate or battery claims.
import fs from 'node:fs';
import path from 'node:path';
import { createCore } from './product-core.mjs';
import { distribution, medianRange, elapsedMs, nowNs } from './stats.mjs';

const BENCH_T0 = 1_800_000_000_000;
const PERMISSION_TTL_MS = 60_000;

function fileBytes(p) {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try { total += fs.statSync(p + suffix).size; } catch {}
  }
  return total;
}
function dirCounts(dir) {
  let files = 0, bytes = 0;
  const walk = (p) => {
    let rows = [];
    try { rows = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const row of rows) {
      const full = path.join(p, row.name);
      if (row.isDirectory()) walk(full);
      else { files++; try { bytes += fs.statSync(full).size; } catch {} }
    }
  };
  walk(dir);
  return { files, bytes };
}
function histogram(list) {
  const out = {};
  for (const item of list) out[item] = (out[item] || 0) + 1;
  return out;
}
function sqlitePages(core) {
  const raw = core.raw;
  const one = (sql) => {
    try { const row = raw.prepare(sql).get(); return row ? Number(Object.values(row)[0]) : null; } catch { return null; }
  };
  return { pageCount: one('PRAGMA page_count'), pageSize: one('PRAGMA page_size'), freelistCount: one('PRAGMA freelist_count') };
}
function dbRowsRaw(core) {
  const names = core.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const out = {};
  for (const name of names) out[name] = Number(core.raw.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n);
  return out;
}
function appSample(core, extra = {}) {
  const mem = process.memoryUsage();
  let activeHandles = null;
  try { activeHandles = typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : null; } catch {}
  let activeResources = null;
  try { activeResources = typeof process.getActiveResourcesInfo === 'function' ? process.getActiveResourcesInfo() : null; } catch {}
  let libuvHandles = null;
  try { const rep = process.report?.getReport?.(); libuvHandles = Array.isArray(rep?.libuv) ? rep.libuv.length : null; } catch {}
  let fd = null;
  try { fd = fs.readdirSync('/proc/self/fd').length; } catch { fd = null; }
  const pages = sqlitePages(core);
  const rows = dbRowsRaw(core);
  const cache = extra.cacheDir ? dirCounts(extra.cacheDir) : null;
  return {
    at: new Date().toISOString(), elapsedSec: Math.round((Date.now() - extra.startedAt) / 100) / 10,
    memory: { rss: mem.rss, heapTotal: mem.heapTotal, heapUsed: mem.heapUsed, external: mem.external, arrayBuffers: mem.arrayBuffers },
    handles: { activeHandles, activeResources: activeResources ? histogram(activeResources) : null, libuvHandles },
    fd: { count: fd, note: fd == null ? 'N/A on win32 (no /proc/self/fd); see handles.libuvHandles/activeHandles' : 'procfs' },
    temp: {
      fixture: extra.fixtureDir ? dirCounts(extra.fixtureDir) : null,
      product: extra.productDir ? dirCounts(extra.productDir) : null,
      cache: cache ? { ...cache, note: cache.note } : null,
    },
    db: { fileBytes: extra.dbPath ? fileBytes(extra.dbPath) : null, ...pages, rows },
    cleanup: { ...(extra.cleanup?.() ?? {}) },
    product: { ...(extra.product?.() ?? {}) },
    fixture: { ...(extra.fixture?.() ?? {}) },
  };
}

function makePermission(core, n, now) {
  const params = { url: `https://example.test/soak/${n}` };
  const action = 'browser';
  return {
    requestId: 'perm_soak' + String(n).padStart(8, '0'),
    schemaVersion: 1, action, params,
    digest: core.product.actions.permissionDigest(action, params),
    targetVersion: null, risk: 'normal',
    createdAt: now, expiresAt: now + PERMISSION_TTL_MS,
    source: { kind: 'task', sessionId: 'task-soak', runId: 'run-1', turnId: 'turn-1' },
  };
}

async function runShortBenchRound(root, tmpDir, label, { n = 1000, notifications = 200, inbox = 100 } = {}) {
  const dir = path.join(tmpDir, 'bench'); fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, label + '.sqlite');
  for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(dbPath + suffix, { force: true }); } catch {} }
  const core = await createCore({ root, dbPath, now: () => BENCH_T0 });
  core.fixtureTask({ sessionId: 'task-soak', state: 'completed', createdAtMs: BENCH_T0 });
  core.fixtureMainQuestion({ id: 'bench-q', kind: 'mainPermission', createdAt: BENCH_T0, expiresAt: BENCH_T0 + 600000 });
  const dbBefore = fileBytes(dbPath);
  const inserts = [];
  const t0 = nowNs();
  for (let i = 1; i <= n; i++) {
    const s = nowNs();
    core.permissions.create({ messageId: 'bench-msg-' + i, permission: makePermission(core, i, BENCH_T0), nowMs: BENCH_T0 });
    inserts.push(elapsedMs(s));
  }
  const totalMs = elapsedMs(t0);
  const notifLat = [];
  for (let i = 0; i < notifications; i++) {
    const s = nowNs(); await core.notifications({ online: true, wake: false }); notifLat.push(elapsedMs(s));
  }
  const inboxLat = [];
  for (let i = 0; i < inbox; i++) {
    const s = nowNs(); await core.taskInbox(); inboxLat.push(elapsedMs(s));
  }
  const pages = sqlitePages(core);
  const latency = { inserts, notifications: notifLat, inbox: inboxLat };
  const dbAfter = fileBytes(dbPath);
  const rows = dbRowsRaw(core);
  core.close();
  return { label, n, totalMs, insertsPerOpMs: distribution(inserts), dbBytesDelta: dbAfter - dbBefore, dbBefore, dbAfter, pages, rows, notificationMs: distribution(notifLat), inboxMs: distribution(inboxLat), latency };
}

async function runPermissionCleanupExperiment(root, tmpDir) {
  const dir = path.join(tmpDir, 'bench'); fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'cleanup.sqlite');
  for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(dbPath + suffix, { force: true }); } catch {} }
  let now = BENCH_T0;
  const core = await createCore({ root, dbPath, now: () => now });
  core.fixtureTask({ sessionId: 'task-soak', state: 'completed', createdAtMs: BENCH_T0 });
  for (let i = 1; i <= 1000; i++) core.permissions.create({ messageId: 'cleanup-msg-' + i, permission: makePermission(core, i, BENCH_T0), nowMs: BENCH_T0 });
  const before = { rows: dbRowsRaw(core).preview_permission_requests, bytes: fileBytes(dbPath), ...sqlitePages(core) };
  now = BENCH_T0 + 61000;
  const pendingAfterExpiry = core.permissions.pending().length;
  // Late user tap on an expired card: claim must reject and mark expired, not execute.
  const rec = core.permissions.get('perm_soak00000001');
  let claimError = null;
  try {
    core.permissions.claim({ requestId: rec.requestId, messageId: rec.messageId, schemaVersion: rec.schemaVersion, decision: 'allow', digest: rec.digest, targetVersion: rec.targetVersion, source: { kind: 'task', sessionId: 'task-soak', originRunId: 'run-1' }, nowMs: now });
  } catch (e) { claimError = e.message; }
  const afterClaim = { rows: dbRowsRaw(core).preview_permission_requests, bytes: fileBytes(dbPath), ...sqlitePages(core) };
  // Proposed minimal fix shape: delete only expired pending rows, never unexpired or executed rows.
  const deleted = Number(core.raw.prepare("DELETE FROM preview_permission_requests WHERE status='pending' AND expires_at<=?").run(now).changes || 0);
  const afterDelete = { rows: dbRowsRaw(core).preview_permission_requests, bytes: fileBytes(dbPath), ...sqlitePages(core) };
  // Re-insert 1000 to show page reuse bounds file growth after pruning.
  for (let i = 1001; i <= 2000; i++) core.permissions.create({ messageId: 'cleanup-msg-' + i, permission: makePermission(core, i, now), nowMs: now });
  const afterRefill = { rows: dbRowsRaw(core).preview_permission_requests, bytes: fileBytes(dbPath), ...sqlitePages(core) };
  core.close();
  return { n: 1000, createdAt: BENCH_T0, expiresAt: BENCH_T0 + PERMISSION_TTL_MS, pendingAfterExpiry, claimError, before, afterClaim, deleted, afterDelete, afterRefill, refillRowsAdded: 1000 };
}

export async function runShortBench({ root, tmpDir, seed = 1, warmup = 1, repeats = 5 }) {
  const cold = await runShortBenchRound(root, tmpDir, 'cold');
  for (let i = 0; i < warmup; i++) await runShortBenchRound(root, tmpDir, 'warmup-' + i);
  const rounds = [];
  for (let i = 0; i < repeats; i++) rounds.push(await runShortBenchRound(root, tmpDir, 'round-' + i));
  const aggregate = (key) => rounds.flatMap((r) => r.latency[key]);
  const summary = {
    n: 1000, warmup, repeats, seed,
    per1000Ms: medianRange(rounds.map((r) => r.totalMs)),
    per1000DbBytesDelta: medianRange(rounds.map((r) => r.dbBytesDelta)),
    insertOpMs: { ...distribution(aggregate('inserts')), sampleN: aggregate('inserts').length },
    notificationOpMs: { ...distribution(aggregate('notifications')), sampleN: aggregate('notifications').length },
    inboxOpMs: { ...distribution(aggregate('inbox')), sampleN: aggregate('inbox').length },
    rowsPerRound: rounds[0].rows,
    coldStart: { per1000Ms: cold.totalMs, insertOpMs: { ...cold.insertsPerOpMs, sampleN: cold.insertsPerOpMs.n }, dbBytesDelta: cold.dbBytesDelta, rows: cold.rows },
    rounds, cleanupExperiment: await runPermissionCleanupExperiment(root, tmpDir),
  };
  return summary;
}

export async function runSoakSingle({ root, seed = 1, mode, durationMs, tmpDir, outDir, onSample, jsonlName = '' }) {
  const runRoot = path.join(tmpDir, 'soak-' + mode);
  fs.rmSync(runRoot, { recursive: true, force: true });
  const productDir = path.join(runRoot, 'product'); const fixtureDir = path.join(runRoot, 'fixture');
  const cacheDir = path.join(productDir, 'cache');
  fs.mkdirSync(fixtureDir, { recursive: true }); fs.mkdirSync(cacheDir, { recursive: true });
  const dbPath = path.join(productDir, 'bunny.sqlite');
  const core = await createCore({ root, dbPath, now: () => Date.now() });
  core.fixtureTask({ sessionId: 'task-soak', state: 'completed', createdAtMs: Date.now() });
  core.resetCounters();
  const startedAt = Date.now();
  const ops = {
    notifications: 0, inbox: 0, permissionsCreated: 0, permissionPendingQueries: 0,
    expiredClaimAttempts: 0, expiredClaimsRejected: 0, reportsDelivered: 0,
    schedulesCreated: 0, scheduleTicks: 0, noticesAdded: 0, mainQuestionsAdded: 0,
    fixtureFilesCreated: 0, fixtureFilesDeleted: 0, cacheCycles: 0, cacheUnpackRemoved: 0,
  };
  const fixture = { dbRowsInserted: { preview_messages: 0, bunny_task_runtime: 0 }, ops: 0, filesCreated: 0 };
  const cleanup = { permissionRowsDeleted: 0, permissionExpiredMarked: 0, noticeCapEvictions: 0, cacheUnpackRemoved: 0, fixtureFilesRemoved: 0, jobDirsRemoved: 0 };
  const lat = { notifications: [], inbox: [], permissionCreate: [], reportDeliver: [], scheduleCreate: [], scheduleTick: [] };
  const pendingTicks = []; const pendingFileDeletes = [];
  let sampleIndex = 0; const samples = [];
  const jsonlPath = path.join(outDir, jsonlName || `soak-${mode}-samples.jsonl`);
  fs.writeFileSync(jsonlPath, '');
  const sample = () => {
    const s = appSample(core, {
      cacheDir, fixtureDir, productDir, dbPath, startedAt, cleanup: () => ({
        ...cleanup, noticeQueueDeletes: core.counters.noticeQueueDeletes,
        noticeCapEvictions: core.counters.noticeCapEvictions,
        noticeStartupDeleted: core.counters.noticeStartupDeleted,
      }), product: () => ({
        notificationsHandler: core.counters.notificationsHandler, taskInboxHandler: core.counters.taskInboxHandler,
        taskQueryListPendingRequests: core.counters.taskQueryListPendingRequests,
        scheduleWakeState: core.counters.scheduleWakeState, tasksHasWakeWork: core.counters.tasksHasWakeWork,
        scheduleNotify: core.counters.scheduleNotify, dispatchCalls: core.counters.dispatchCalls,
        mainQuestionMetaWrites: core.counters.mainQuestionMetaWrites,
        taskInboxSqlReads: core.counters.taskInboxSqlReads, taskInboxSqlWrites: core.counters.taskInboxSqlWrites,
      }), fixture: () => ({ ...fixture, ops: core.fixtureLog.ops, mapTasks: core.taskViews.size, mainQuestions: core.mainQuestions.size, noticesInMemory: core.notices.size }),
    });
    s.index = sampleIndex++;
    samples.push(s); fs.appendFileSync(jsonlPath, JSON.stringify(s) + '\n');
    if (onSample) onSample(s);
    return s;
  };
  sample();
  const countersAtStart = { ...core.counters };

  let nSeq = 0;
  const step = async () => {
    if (mode === 'idle') {
      if (Date.now() - startedAt >= durationMs) return finish();
      return; // idle control has no application traffic; sampler timer below catches samples
    }
    const elapsed = Date.now() - startedAt;
    const sec = Math.floor(elapsed / 1000);
    nSeq++;
    // Fixture temp file rotating (separate fixture directory).
    if (sec > 0 && sec % 15 === 0) {
      const name = `in-${nSeq}.tmp`;
      fs.writeFileSync(path.join(fixtureDir, name), Buffer.alloc(4096));
      ops.fixtureFilesCreated++; fixture.filesCreated++;
      pendingFileDeletes.push({ at: Date.now() + 5000, file: path.join(fixtureDir, name) });
    }
    for (let i = pendingFileDeletes.length - 1; i >= 0; i--) {
      if (Date.now() >= pendingFileDeletes[i].at) {
        try { fs.rmSync(pendingFileDeletes[i].file, { force: true }); } catch {}
        ops.fixtureFilesDeleted++; cleanup.fixtureFilesRemoved++;
        pendingFileDeletes.splice(i, 1);
      }
    }
    // Ubuntu cache retention model: rootfs cache retained, unpack part replaced each cycle.
    if (sec > 0 && sec % 30 === 0) {
      const rootfs = path.join(cacheDir, 'rootfs.sha256');
      if (!fs.existsSync(rootfs)) fs.writeFileSync(rootfs, Buffer.alloc(4096));
      for (const f of fs.readdirSync(cacheDir)) if (f.startsWith('unpack-')) {
        fs.rmSync(path.join(cacheDir, f), { force: true }); ops.cacheUnpackRemoved++; cleanup.cacheUnpackRemoved++;
      }
      fs.writeFileSync(path.join(cacheDir, `unpack-${ops.cacheCycles}.part`), Buffer.alloc(128));
      ops.cacheCycles++;
    }
    // Main-chat pending ask fixture (expires after 60s via meta expiry write).
    if (sec > 0 && sec % 20 === 0) {
      const id = `soak-main-${seed}-${ops.mainQuestionsAdded}`;
      core.fixtureMainQuestion({ id, kind: 'mainAsk', createdAt: Date.now() });
      ops.mainQuestionsAdded++; fixture.ops++; fixture.dbRowsInserted.preview_messages++;
    }
    if (sec > 0 && sec % 2 === 0) {
      const s = nowNs();
      const p = core.permissions.create({ messageId: 'soak-msg-' + nSeq, permission: makePermission(core, nSeq, Date.now()), nowMs: Date.now() });
      lat.permissionCreate.push(elapsedMs(s)); ops.permissionsCreated++;
      const sn = nowNs(); await core.notifications({ online: true, wake: false }); lat.notifications.push(elapsedMs(sn)); ops.notifications++;
    }
    if (sec > 0 && sec % 4 === 0) {
      const s = nowNs(); await core.taskInbox(); lat.inbox.push(elapsedMs(s)); ops.inbox++;
    }
    if (sec > 0 && sec % 5 === 0) {
      const s = nowNs();
      try {
        await core.taskReports.deliver({ sessionId: 'task-soak', state: 'completed', dedupeKey: `soak-rep-${seed}-${ops.reportsDelivered}` });
        ops.reportsDelivered++;
      } catch {}
      lat.reportDeliver.push(elapsedMs(s));
      core.fixtureNotice({ sessionId: 'task-soak', kind: 'completed', id: `soak-notice-${seed}-${ops.noticesAdded}` });
      ops.noticesAdded++; fixture.ops++;
    }
    if (sec > 0 && sec % 10 === 0) {
      const s = nowNs();
      try {
        core.fixtureCreateReminder({ requestId: `soak-sched-${seed}-${ops.schedulesCreated}`, kind: 'task', runAtMs: Date.now() + 5000, prompt: `soak scheduled ${ops.schedulesCreated}` });
        ops.schedulesCreated++; fixture.ops++;
        pendingTicks.push({ at: Date.now() + 5000 });
      } catch {}
      lat.scheduleCreate.push(elapsedMs(s));
    }
    if (sec > 0 && sec % 30 === 0) {
      ops.permissionPendingQueries++;
      const pending = core.permissions.pending();
      const now = Date.now();
      const expired = core.raw.prepare("SELECT request_id FROM preview_permission_requests WHERE status='pending' AND expires_at<=? LIMIT 1").get(now);
      if (expired) {
        ops.expiredClaimAttempts++;
        const rec = core.permissions.get(expired.request_id);
        if (rec) {
          try {
            core.permissions.claim({ requestId: rec.requestId, messageId: rec.messageId, schemaVersion: rec.schemaVersion, decision: 'allow', digest: rec.digest, targetVersion: rec.targetVersion, source: { kind: 'task', sessionId: 'task-soak', originRunId: 'run-1' }, nowMs: now });
          } catch (e) {
            if (e.message === 'permission_expired') { ops.expiredClaimsRejected++; cleanup.permissionExpiredMarked++; }
          }
        }
      }
    }
    if (pendingTicks.length && Date.now() >= pendingTicks[0].at) {
      pendingTicks.shift();
      const s = nowNs(); try { await core.schedules.tick(); } catch {}
      lat.scheduleTick.push(elapsedMs(s)); ops.scheduleTicks++;
    }
    if (Date.now() - startedAt >= durationMs) return finish();
    const wait = Math.max(5, 1000 - ((Date.now() - startedAt) % 1000));
    timer = setTimeout(() => { step().catch((e) => fail(e)); }, wait);
  };
  const nextSample = { at: 60000 };
  let timer = null; let samplerTimer = null;
  const finish = async () => {
    if (timer) clearTimeout(timer);
    if (samplerTimer) clearInterval(samplerTimer);
    for (const item of pendingFileDeletes) { try { fs.rmSync(item.file, { force: true }); } catch {} ops.fixtureFilesDeleted++; cleanup.fixtureFilesRemoved++; }
    await new Promise((r) => setTimeout(r, 80));
    const finalSample = sample();
    const totalMs = Date.now() - startedAt;
    const result = {
      mode, durationMs, actualMs: totalMs, seed, startedAt: new Date(startedAt).toISOString(), finishedAt: new Date().toISOString(),
      ops,
      fixture: { ...fixture, ops: core.fixtureLog.ops, mapTasks: core.taskViews.size, mainQuestions: core.mainQuestions.size, noticesInMemory: core.notices.size },
      cleanup: { ...cleanup, noticeQueueDeletes: core.counters.noticeQueueDeletes, noticeCapEvictions: core.counters.noticeCapEvictions, noticeStartupDeleted: core.counters.noticeStartupDeleted },
      productCounters: { ...core.counters },
      latencyMs: {
        notifications: { ...distribution(lat.notifications), sampleN: lat.notifications.length },
        inbox: { ...distribution(lat.inbox), sampleN: lat.inbox.length },
        permissionCreate: { ...distribution(lat.permissionCreate), sampleN: lat.permissionCreate.length },
        reportDeliver: { ...distribution(lat.reportDeliver), sampleN: lat.reportDeliver.length },
        scheduleCreate: { ...distribution(lat.scheduleCreate), sampleN: lat.scheduleCreate.length },
        scheduleTick: { ...distribution(lat.scheduleTick), sampleN: lat.scheduleTick.length },
      },
      samples, finalSample, dbRowsFinal: dbRowsRaw(core), jsonlPath,
      notes: [
        'Real Node modules and real SQLite file under D: tmp; host wall clock.',
        'idle control performs no application traffic, only sampler ticks.',
        'cache rootfs/unpack files are a filesystem retention model of Ubuntu cache, not JVM execution.',
        'FD is N/A on win32 (no /proc/self/fd); libuv/active handle counts recorded instead.',
      ],
    };
    try { core.close(); } catch {}
    resolveDone(result);
    return result;
  };
  let resolveDone; const done = new Promise((r) => { resolveDone = r; });
  const fail = (e) => resolveDone({ error: String(e?.stack || e) });
  // Separate minute sampler timer (host-side only, not product traffic).
  samplerTimer = setInterval(() => {
    if (Date.now() - startedAt >= nextSample.at) {
      sample(); while (nextSample.at <= Date.now() - startedAt) nextSample.at += 60000;
    }
  }, 1000);
  if (mode === 'mixed') step().catch((e) => fail(e));
  else timer = setTimeout(() => { finish().catch((e) => fail(e)); }, durationMs);
  return done;
}

export async function runSoakSuite({ root, seed = 1, repeats = 5, warmup = 1, tmpDir, soakMs = 30 * 60 * 1000, idleMs = 5 * 60 * 1000, outDir }) {
  fs.mkdirSync(tmpDir, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
  const shortBench = await runShortBench({ root, tmpDir, seed, warmup, repeats });
  const mixed = await runSoakSingle({ root, seed, mode: 'mixed', durationMs: soakMs, tmpDir, outDir });
  const idle = await runSoakSingle({ root, seed, mode: 'idle', durationMs: idleMs, tmpDir, outDir });
  const per1000 = {
    permissionRowsPer1000Created: mixed.ops.permissionsCreated ? mixed.dbRowsFinal.preview_permission_requests / mixed.ops.permissionsCreated * 1000 : null,
    permissionRowsCreated: mixed.dbRowsFinal.preview_permission_requests,
    reportRowsPer1000Delivered: mixed.ops.reportsDelivered ? mixed.dbRowsFinal.bunny_task_reports / mixed.ops.reportsDelivered * 1000 : null,
    scheduleRowsPer1000Created: mixed.dbRowsFinal.bunny_mobile_schedules + mixed.dbRowsFinal.bunny_schedule_receipts + mixed.dbRowsFinal.bunny_cron_runs + mixed.dbRowsFinal.bunny_mobile_origins,
    noticeQueueRows: mixed.dbRowsFinal.bunny_notice_queue,
    noticeEvictionsPer1000: mixed.ops.noticesAdded ? mixed.cleanup.noticeCapEvictions / mixed.ops.noticesAdded * 1000 : null,
    bench: { per1000Ms: shortBench.per1000Ms, per1000DbBytesDelta: shortBench.per1000DbBytesDelta },
    cleanupExperiment: shortBench.cleanupExperiment,
  };
  return {
    mode: 'host-wall-clock (real timers + real SQLite files)', startedAt: new Date().toISOString(),
    requested: { soakMs, idleMs }, completed: !mixed.error && !idle.error,
    wallMs: (mixed.actualMs || 0) + (idle.actualMs || 0), shortBench, mixed, idle, per1000,
    notes: [
      'Host wall clock metrics; no conversion to Android FPS/power.',
      'Database rows are never manually deleted during soak; the permission cleanup experiment runs in runShortBench on its own throwaway DB before the mixed soak and never touches soak DBs.',
      'Short bench uses same seed/scale (N=1000 permission creates per round) with 1 warmup + 5 measured rounds; cold start is a separate round.',
    ],
  };
}
