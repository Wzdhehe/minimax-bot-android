// SPDX-License-Identifier: AGPL-3.0-only
// V6 Stage 2: session & database scale benchmark. Uses real product modules
// (bunny-task-events, bunny-permissions, bunny-notes, bunny-briefs,
// bunny-schedules, bunny-context-store) with node:sqlite and independent
// temporary databases. Synthetic messages only; no product database is read.
// Usage: node bench/db-scale.mjs [--sizes=100,1000,...] [--resume] [--keep]
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createBunnyTaskEventStore } from '../../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { permissionDigest } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { createBunnyNotes } from '../../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createBriefs } from '../../../../runtime/minimax-bot-host/bunny-briefs.mjs';
import { createSchedules } from '../../../../runtime/minimax-bot-host/bunny-schedules.mjs';
import { memorySnapshot, activeResources, activeRequests, fdCount, runsDir, tmpDir, parseArgs, writeResult, readResult, summarize, gcIfAvailable } from '../helpers/env.mjs';
import { openDb, walPragmas, dbBytes, sidecarBytes, countRows, checkpoint } from '../helpers/sqlite.mjs';

const args = parseArgs();
const allSizes = [100, 1000, 5000, 10000, 50000, 100000];
const sizes = args.sizes ? String(args.sizes).split(',').map(Number) : allSizes;
const resultName = args.result || 'db-scale.json';
const prior = args.resume ? readResult(resultName, null) : null;
const out = prior && prior.sizes ? prior : { startedAt: new Date().toISOString(), node: process.version, sizes: {}, errors: [] };
out.node = process.version;
const BASE = 1_800_000_000_000;
const TEXT = '合成消息内容用于规模基准，包含中文与标点。'.repeat(8) + ' ';
const LONG_MD = '## 标题\n- 列表项 合成内容\n'.repeat(100) + '\n```text\n' + 'x'.repeat(1200) + '\n```\n';

function stepsSession(n) {
  const main = 'main-scale';
  const tasks = Array.from({ length: 20 }, (_, i) => 'task-scale-' + i);
  const mainCount = Math.floor(n * 0.5);
  const rest = n - mainCount;
  const plan = [{ session: main, count: mainCount }];
  for (let i = 0; i < 20; i++) plan.push({ session: tasks[i], count: Math.floor(rest / 20) + (i < rest % 20 ? 1 : 0) });
  return { main, tasks, plan };
}

async function runSize(n) {
  const dir = tmpDir('scale-' + n);
  const file = path.join(dir, 'scale.db');
  const db = openDb(file, { pragmas: walPragmas() });
  db.exec('PRAGMA wal_autocheckpoint=1000');
  const now = () => BASE;
  const store = createBunnyTaskEventStore({ rawDb: db, now });
  const permissions = createPermissionStore({ db, now });
  const notes = createBunnyNotes({ db, now });
  const briefs = createBriefs(db, now);
  const schedules = createSchedules({ db, now, dispatch: async () => ({ sessionId: 'sched-scale' }),
    lookup: async () => undefined, followup: { valid: () => false }, notify: () => {} });
  const context = createContextStore({ db, now });
  const { main, tasks, plan } = stepsSession(n);
  const memBefore = memorySnapshot();
  const t0 = performance.now();
  let messages = 0, toolEvents = 0, permissionRows = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { session, count } of plan) {
      for (let i = 0; i < count; i++) {
        const long = i % 10 === 0;
        store.append(session, { type: i % 2 ? 'message.assistant' : 'message.user',
          payload: { text: TEXT + (long ? LONG_MD : '') + i }, createdAtMs: BASE + messages });
        messages++;
        if (i % 10 === 5) {
          store.append(session, { type: 'tool.started', payload: { name: 'browser', step: i }, createdAtMs: BASE + messages });
          store.append(session, { type: 'tool.finished', payload: { name: 'browser', step: i, ok: i % 40 !== 5,
            result: i % 40 === 5 ? { error: 'permission_denied' } : { ok: true } }, createdAtMs: BASE + messages + 1 });
          toolEvents += 2;
        }
        if (i % 50 === 0) {
          const requestId = 'perm_' + randomUUID();
          const params = { id: 'f' + i, folder: 'Trash' };
          permissions.create({ messageId: session + '-m' + i, permission: {
            schemaVersion: 1, requestId, action: 'move_deliverable', params, risk: 'high',
            digest: permissionDigest('move_deliverable', params), targetVersion: null,
            createdAt: BASE, expiresAt: BASE + 60000, source: { kind: 'task', sessionId: session } } });
          permissionRows++;
        }
      }
    }
    // bounded product tables: notes, briefs, schedules, context summaries
    notes.handle({ op: 'toggle', version: 0, enabled: true });
    let v = notes.handle({ op: 'list' }).version;
    for (let i = 0; i < 10; i++) {
      notes.handle({ op: 'save', kind: 'memory', key: 'k' + i, text: '合成记忆 ' + i, version: v });
      v = notes.handle({ op: 'list' }).version;
    }
    for (let i = 0; i < 10; i++) {
      const cur = briefs.read('space-' + i);
      briefs.write('space-' + i, { revision: cur.revision, sections: [{ heading: '进展', content: '合成进展 ' + i }] });
      briefs.read('space-' + i);
    }
    for (let i = 0; i < 10; i++) {
      schedules.handle({ op: 'create', requestId: 'scale-sched-' + i, kind: 'task', timezone: 'Asia/Shanghai',
        scheduleType: 'once', runAtMs: BASE + 3600000 + i, prompt: '规模化定时任务 ' + i });
    }
    db.exec('COMMIT');
    // context compactions open their own transaction inside the product module
    for (let i = 0; i < 5; i++) {
      context.commitCompaction({ sessionId: tasks[i], expectedVersion: 0, cutoffMsgId: 'm' + i, cutoffTurnId: 't' + i,
        coveredTurns: ['t' + i], summaryText: '合成摘要 '.repeat(30), sourceFingerprint: 'f'.repeat(64),
        summaryModel: 'synthetic-main', summaryBudgetTokens: 512, notes: [{ op: 'add', kind: 'decision', text: '合成决策 ' + i, sourceMsgIds: ['m' + i] }],
        nowMs: BASE });
    }
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  const buildMs = performance.now() - t0;
  const memAfterBuild = memorySnapshot();
  const filesAfterBuild = sidecarBytes(file);

  // --- measurement helpers ---
  const lat = {};
  const timeIt = (label, fn, iterations = 1) => {
    const arr = [];
    for (let i = 0; i < iterations; i++) {
      const s = performance.now();
      const value = fn(i);
      arr.push(performance.now() - s);
      if (value && typeof value.then === 'function') throw Error('use timeAsync');
    }
    lat[label] = summarize(arr);
    return arr.reduce((a, b) => a + b, 0);
  };

  // 1. recent page (latest 50) on main session, 50 samples
  timeIt('latestPage50_ms', () => {
    const latest = store.latestSeq(main);
    const page = store.list(main, { afterSeq: Math.max(0, latest - 50), limit: 50 });
    return page.events.length;
  }, 50);

  // 2. full pagination of main session (limit 100) - counts rows and time
  let pages = 0, pagedRows = 0, cursor = 0;
  const memBeforePage = memorySnapshot();
  const pageStart = performance.now();
  while (true) {
    const page = store.list(main, { afterSeq: cursor, limit: 100 });
    pages++; pagedRows += page.events.length; cursor = page.nextCursor;
    if (!page.hasMore) break;
  }
  const pageAllMs = performance.now() - pageStart;
  const memAfterPage = memorySnapshot();

  // 3. full pagination of one task session (limit 100)
  const taskSession = tasks[0];
  fcursor: {
    let tc = 0, tp = 0, tr = 0;
    const s = performance.now();
    while (true) {
      const page = store.list(taskSession, { afterSeq: tc, limit: 100 });
      tp++; tr += page.events.length; tc = page.nextCursor;
      if (!page.hasMore) break;
    }
    lat['taskSessionPageAll_ms'] = summarize([performance.now() - s]);
    lat.taskSessionRows = tr; lat.taskSessionPages = tp;
  }

  // 4. append latency (inside a transaction to isolate SQLite from NAS commit cost)
  const appendTimes = [];
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < 100; i++) {
    const s = performance.now();
    store.append(main, { type: 'message.user', payload: { text: TEXT + '新消息 ' + i }, createdAtMs: BASE + messages + i });
    appendTimes.push(performance.now() - s);
  }
  db.exec('COMMIT');
  lat.appendInTx_ms = summarize(appendTimes);
  messages += 100;

  // 5. autocommit cost on this storage (10 single appends)
  const autoTimes = [];
  for (let i = 0; i < 10; i++) {
    const s = performance.now();
    store.append(main, { type: 'message.assistant', payload: { text: '自动提交 ' + i }, createdAtMs: BASE + messages + 100 + i });
    autoTimes.push(performance.now() - s);
  }
  lat.appendAutocommit_ms = summarize(autoTimes);
  messages += 10;

  // 6. permission claim latency (20)
  const permRows = db.prepare("SELECT request_id, message_id, action, params_json, digest, target_version, created_at, expires_at, source_json FROM preview_permission_requests WHERE status='pending' LIMIT 20").all();
  const permTimes = [];
  for (const row of permRows) {
    const s = performance.now();
    permissions.claim({ requestId: row.request_id, messageId: row.message_id, schemaVersion: 1, decision: 'allow',
      digest: row.digest, targetVersion: row.target_version, source: { ...JSON.parse(row.source_json), runId: 'scale-run' }, nowMs: BASE });
    permTimes.push(performance.now() - s);
  }
  lat.permissionClaim_ms = summarize(permTimes);

  // 7. derived-context deletion path (invalidateHistory) + notes/briefs/schedules delete
  const gen = context.generation(taskSession);
  const delStart = performance.now();
  context.invalidateHistory(taskSession, gen, true);
  const contextDeleteMs = performance.now() - delStart;
  const job = schedules.handle({ op: 'list' }).items.find(item => item.kind === 'task');
  const schedDelStart = performance.now();
  schedules.handle({ op: 'delete', id: job.id, version: job.version });
  const scheduleDeleteMs = performance.now() - schedDelStart;
  const noteState = notes.handle({ op: 'list' });
  const noteDelStart = performance.now();
  notes.handle({ op: 'delete', kind: 'memory', key: 'k0', version: noteState.version });
  const noteDeleteMs = performance.now() - noteDelStart;

  // 8. reopen + first query time
  const walBeforeCheckpoint = sidecarBytes(file);
  checkpoint(db, 'TRUNCATE');
  const filesAfterCheckpoint = sidecarBytes(file);
  db.close();
  const reopenStart = performance.now();
  const db2 = openDb(file, { pragmas: walPragmas() });
  const store2 = createBunnyTaskEventStore({ rawDb: db2, now });
  const firstLatest = store2.latestSeq(main);
  const reopenFirstQueryMs = performance.now() - reopenStart;
  const firstPage = store2.list(main, { afterSeq: Math.max(0, firstLatest - 50), limit: 50 });
  const integrity = db2.prepare('PRAGMA integrity_check').get();
  const memAfterAll = memorySnapshot();
  const fs = sidecarBytes(file);

  const result = {
    messages, toolEvents, permissionRows, pages, pagedRows,
    buildMs: +buildMs.toFixed(1), buildMsPerMessage: +(buildMs / Math.max(1, messages)).toFixed(4),
    dbBytes: filesAfterCheckpoint.main, walBytesAfterBuild: filesAfterBuild.wal, walBytesAfterCheckpoint: filesAfterCheckpoint.wal,
    bytesPerMessage: +(filesAfterCheckpoint.main / Math.max(1, messages)).toFixed(1),
    pageAllMs: +pageAllMs.toFixed(1), pageAllPages: pages, pageAllRows: pagedRows,
    reopenFirstQueryMs: +reopenFirstQueryMs.toFixed(2),
    contextDeleteMs: +contextDeleteMs.toFixed(2), scheduleDeleteMs: +scheduleDeleteMs.toFixed(2), noteDeleteMs: +noteDeleteMs.toFixed(2),
    latencies: lat,
    memory: { rssBefore: memBefore.rss, rssAfterBuild: memAfterBuild.rss, rssAfterPage: memAfterPage.rss, rssAfterAll: memAfterAll.rss,
      heapUsedAfterAll: memAfterAll.heapUsed, externalAfterAll: memAfterAll.external, arrayBuffersAfterAll: memAfterAll.arrayBuffers },
    activeResources: activeResources().length, activeRequests: activeRequests(), fds: fdCount(),
    integrity: integrity?.integrity_check ?? null,
    rows: { taskEvents: countRows(db2, 'bunny_task_events'), permissions: countRows(db2, 'preview_permission_requests'),
      notes: countRows(db2, 'bunny_mobile_notes'), briefs: countRows(db2, 'bunny_mobile_briefs'), schedules: countRows(db2, 'bunny_mobile_schedules'),
      contextSummaries: countRows(db2, 'bunny_context_summaries'), contextNotes: countRows(db2, 'bunny_context_notes') },
    files: fs,
  };
  db2.close();
  gcIfAvailable();
  result.memory.gcRss = memorySnapshot().rss;
  result.memory.gcHeapUsed = memorySnapshot().heapUsed;
  if (!args.keep) { try { fsrm(dir); } catch {} }
  return result;
}

function fsrm(dir) { fs.rmSync(dir, { recursive: true, force: true }); }

for (const n of sizes) {
  if (out.sizes[n]) { console.log('skip (done)', n); continue; }
  console.log('size', n, '...');
  const started = Date.now();
  try {
    const result = await runSize(n);
    out.sizes[n] = result;
    console.log('size', n, 'done', JSON.stringify({ buildMs: result.buildMs, dbMiB: +(result.dbBytes / 1048576).toFixed(2),
      bytesPerMessage: result.bytesPerMessage, pageAllMs: result.pageAllMs, reopenFirstQueryMs: result.reopenFirstQueryMs,
      rssMiB: +(result.memory.rssAfterAll / 1048576).toFixed(1) }));
  } catch (error) {
    out.errors.push({ size: n, message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 500) });
    console.error('size', n, 'failed', error?.message);
  }
  out.sizes[n] = out.sizes[n] ?? { failed: true, ms: Date.now() - started };
  writeResult(resultName, out);
}
out.finishedAt = new Date().toISOString();
writeResult(resultName, out);
console.log('wrote', resultName);
