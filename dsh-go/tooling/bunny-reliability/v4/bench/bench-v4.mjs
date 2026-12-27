// SPDX-License-Identifier: AGPL-3.0-only
// V4 host microbenchmarks. These measure the Linux Node sandbox only. They do
// not estimate phone power, thermal behavior or Android WebView cost.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { runtimeDiagnostics } from '../../../../tooling/android-node-probe/bunny-runtime-diagnostics.mjs';
import { browserPolicy } from '../../../../tooling/android-node-probe/bunny-browser.mjs';
import { dispatchReceipts } from '../../../../tooling/android-node-probe/bunny-dispatch-receipts.mjs';
import { tmpDir, pct, summarize, memorySnapshot } from '../helpers/env.mjs';

const OUT = new URL('../results/benchmarks-raw.json', import.meta.url);
const BASE = 1_800_000_000_000;
const result = { environment: { node: process.version, platform: process.platform, arch: process.arch,
  cpuCount: (await import('node:os')).cpus().length, measuredAt: new Date().toISOString() }, benchmarks: {} };

function timeIt(fn, iterations, warmup = Math.min(100, iterations)) {
  for (let i = 0; i < warmup; i++) fn(i);
  const samples = [];
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const s = performance.now();
    fn(i);
    samples.push(performance.now() - s);
  }
  return { iterations, totalMs: +(performance.now() - t0).toFixed(2), perOpUs: +(((performance.now() - t0) / iterations) * 1000).toFixed(2),
    p50Us: +(pct(samples, 0.5) * 1000).toFixed(2), p95Us: +(pct(samples, 0.95) * 1000).toFixed(2), p99Us: +(pct(samples, 0.99) * 1000).toFixed(2) };
}

// 1. Permission store: 1000 create + claim + finish/deny transitions.
{
  const db = new DatabaseSync(':memory:');
  const store = createPermissionStore({ db, now: () => BASE });
  let i = 0;
  const card = () => {
    const params = { id: 'f' + i, folder: 'Trash' };
    return { schemaVersion: 1, requestId: 'perm_' + randomUUID(), action: 'move_deliverable', params, risk: 'high',
      digest: permissionDigest('move_deliverable', params), targetVersion: null,
      createdAt: BASE, expiresAt: BASE + PERMISSION_TTL_MS, source: { kind: 'main', sessionId: 'main-1' } };
  };
  const cards = [];
  result.benchmarks.permissionTransitions = timeIt(() => {
    const c = card(); i++;
    store.create({ messageId: 'm' + i, permission: c, nowMs: BASE });
    store.claim({ requestId: c.requestId, messageId: 'm' + i, decision: i % 2 ? 'allow' : 'deny',
      digest: c.digest, targetVersion: null, source: { ...c.source, runId: 'r' + i }, nowMs: BASE });
    if (i % 2) store.finish(c.requestId, 'executed', null, BASE + 1);
    if (i % 100 === 0) cards.push(c.requestId);
  }, 1000);
  result.benchmarks.permissionRows = { rows: i, dbBytesMemoryDbNotComparable: null,
    sampleReceiptBytes: JSON.stringify({ requestId: cards[0], accepted: true, decision: 'allow', outcome: 'executed' }).length };
  db.close();
}

// 2. Durable permission rows: file-backed SQLite on the sandbox filesystem.
{
  const dir = tmpDir('v4-bench-');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'bench-permissions-' + process.pid + '.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;');
  const store = createPermissionStore({ db, now: () => BASE });
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) {
    const params = { id: 'f' + i, folder: 'Trash' };
    const c = { schemaVersion: 1, requestId: 'perm_' + randomUUID(), action: 'move_deliverable', params, risk: 'high',
      digest: permissionDigest('move_deliverable', params), targetVersion: null,
      createdAt: BASE, expiresAt: BASE + PERMISSION_TTL_MS, source: { kind: 'main', sessionId: 'main-1' } };
    store.create({ messageId: 'm' + i, permission: c, nowMs: BASE });
    if (i % 2) { store.claim({ requestId: c.requestId, messageId: 'm' + i, decision: 'allow', digest: c.digest,
      targetVersion: null, source: { ...c.source, runId: 'r' + i }, nowMs: BASE }); store.finish(c.requestId, 'executed', null, BASE + 1); }
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const dbBytes = fs.statSync(file).size;
  result.benchmarks.permissionFileDb = { rows: 200, totalMs: +(performance.now() - t0).toFixed(2),
    bytesPerRowApprox: Math.round(dbBytes / 200), note: 'sandbox filesystem, synchronous=OFF, 200 rows' };
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  fs.rmdirSync(dir);
}

// 3. Diagnostics: 10000 turns with tool + model events; bounded snapshot.
{
  let clock = BASE;
  const diag = runtimeDiagnostics(() => clock);
  result.benchmarks.diagnosticsTurns = timeIt(i => {
    clock += 50;
    const turn = diag.begin({ role: i % 2 ? 'task' : 'assistant', permissionMode: 'default' });
    const model = turn.model();
    model.event({ type: 'text' }); model.finish();
    turn.tool({ phase: 'started', name: 'browser', sequence: i });
    turn.tool({ phase: 'finished', name: 'browser', sequence: i, status: 'executed' });
    turn.finish('completed');
  }, 10000);
  const snap = diag.snapshot();
  result.benchmarks.diagnosticsSnapshot = { events: snap.events.length, failures: snap.failures.length,
    samples: snap.samples.length, jsonBytes: Buffer.byteLength(JSON.stringify(snap)) };
  let snapMs = [];
  for (let i = 0; i < 200; i++) { const s = performance.now(); diag.snapshot(); snapMs.push(performance.now() - s); }
  result.benchmarks.diagnosticsSnapshotMs = { p50: +pct(snapMs, 0.5).toFixed(3), p95: +pct(snapMs, 0.95).toFixed(3) };
}

// 4. Run-local capability check.
result.benchmarks.browserGate = timeIt(() => browserPolicy().allowed(), 10000);

// 5. Dispatch receipt claim regex over 100 ordinary assistant sentences.
{
  const texts = Array.from({ length: 100 }, (_, i) => i % 10 === 0 ? '已为你派发任务' : '这是第 ' + i + ' 段普通说明，没有问题需要处理。');
  result.benchmarks.dispatchClaims = timeIt(i => dispatchReceipts().claims([texts[i % texts.length]]), 2000);
}

// 6. Derived polling schedule (not measured on a device): idle task inbox requests per hour.
{
  // e0703ca: 4 -> 8 -> 16 (cap 16s). 9c938a9: 4 -> 8 -> 16 -> 16 -> 16 -> 30 (cap 30s, 5 confirmed idle polls).
  result.benchmarks.derivedPolling = {
    note: 'DERIVED from bunny_home.dart task-inbox backoff; task/inbox HTTP requests only; not a phone power measurement',
    newSteadySeconds: 30,
    newIdleRequestsPerHourSteady: 120,
    oldSteadySeconds: 16,
    oldIdleRequestsPerHourSteady: 225,
    reductionRatioSteady: +(225 / 120).toFixed(2),
  };
}

result.memory = memorySnapshot();
fs.mkdirSync(new URL('../results/', import.meta.url), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
