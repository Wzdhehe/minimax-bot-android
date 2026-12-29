// SPDX-License-Identifier: AGPL-3.0-only
// One bounded soak segment. Modes:
//   bounded    - approval history is bounded by the product retention API when
//                present, otherwise by a clearly counted fixture-side cap.
//   no-cleanup - control: never deletes product approval rows.
//   empty      - empty-fixture control: opens the schema and only samples.
// Synthetic data only; no network, real accounts or paid models.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs, resolveProductRoot, loadProduct } from '../lib/product.mjs';
import { SYNTHETIC_SECRETS, scanSecrets, openDb, memorySnapshot, forceGc } from '../lib/fixture.mjs';
import { discoverCleanup, describeCleanup, invokeCleanup } from '../lib/retention.mjs';

const args = parseArgs(process.argv.slice(2));
const mode = String(args.mode || 'bounded');
if (!['bounded', 'no-cleanup', 'empty'].includes(mode)) throw Error('invalid_mode: ' + mode);
const tag = String(args.tag || mode).replace(/[^A-Za-z0-9_-]/g, '_');
const outDir = path.resolve(String(args.out || path.join(process.cwd(), 'evidence')));
fs.mkdirSync(outDir, { recursive: true });
const segment = Number(args.segment ?? 0);
const durationSec = Number(args.duration ?? 900);
const intervalMs = Number(args.interval ?? 15) * 1000;
const maxRate = Number(args['max-rate'] ?? 9);
const retentionMs = Number(args.retention ?? 30) * 86400_000;
const maxRows = Number(args['max-rows'] ?? 120000);
const root = resolveProductRoot(process.argv.slice(2));
const product = await loadProduct(root);
const { permissions, actions, diagnostics: diagnosticsModule } = product.modules;

const dbPath = args.db ? path.resolve(String(args.db)) : path.join(outDir, tag + '.sqlite');
const db = openDb(dbPath);
let synthNow = Date.now();
const perms = permissions.createPermissionStore({ db, now: () => synthNow });
const recoveredAtStart = mode === 'empty' ? 0 : (perms.recoverInterrupted(synthNow) ?? 0);
const cleanupApis = mode === 'bounded' ? discoverCleanup(perms, permissions) : [];
const cleanupApi = cleanupApis[0] ?? null;

const startedAt = Date.now();
const deadline = startedAt + durationSec * 1000;
const samplesPath = path.join(outDir, tag + '-samples.jsonl');
const segPath = path.join(outDir, tag + '-seg' + String(segment).padStart(3, '0') + '.json');
const diag = diagnosticsModule.runtimeDiagnostics(Date.now);
const ttl = actions.PERMISSION_TTL_MS;
const OLD_MS = 45 * 86400_000;

let iterations = 0;
let errors = 0;
let createdTotal = 0;
let historyCreated = 0;
let needsReviewCreated = 0;
let fixturePruned = 0;
let productPruned = 0;
let pruneCalls = 0;
let capReached = false;
let fatal = null;
let lastSample = null;
let secretChecks = 0;
let secretLeaks = 0;
let recoveredAcrossSegments = recoveredAtStart;
const errorList = [];
const features = {};
const pending = [];
const claimed = [];
const receipts = [];
function tick(name, n = 1) { features[name] = (features[name] ?? 0) + n; }

function safeError(error) {
  const raw = String(error?.message ?? error ?? 'error');
  const hits = scanSecrets(raw);
  return hits.length ? 'redacted_secret_error' : raw.slice(0, 160);
}
function recordError(stage, error) {
  errors++;
  if (errorList.length < 12) errorList.push({ at: Date.now(), stage, code: safeError(error) });
}

function reqId(kind, n) {
  return 'perm_' + mode.slice(0, 4) + '-' + segment + '-' + kind + '-' + String(n).padStart(8, '0');
}

function makeCard({ requestId, createdAt, action = 'delete_deliverable', params, source }) {
  return {
    schemaVersion: 1,
    requestId,
    action,
    params,
    risk: action.startsWith('delete_') ? 'high' : 'normal',
    digest: actions.permissionDigest(action, params),
    targetVersion: null,
    createdAt,
    expiresAt: createdAt + ttl,
    source: source ?? { kind: 'main', sessionId: 'soak-main' },
  };
}

function cleanupBounded() {
  pruneCalls++;
  if (cleanupApi) {
    try {
      const result = invokeCleanup(cleanupApi, { store: perms, db, nowMs: synthNow, retentionMs, limit: 400 });
      const n = typeof result === 'number' ? result
        : Number(result?.deleted ?? result?.removed ?? result?.count ?? result?.changes ?? 0);
      productPruned += Number.isFinite(n) ? n : 0;
      tick('product_prune_calls');
    } catch (error) {
      recordError('product_cleanup', error);
      tick('product_prune_errors');
    }
    return;
  }
  // V13 baseline has no retention API. The fixture-side cap is explicit and
  // counted so its memory effect is never attributed to product retention.
  const res = db.prepare(`DELETE FROM preview_permission_requests
    WHERE request_id IN (SELECT request_id FROM preview_permission_requests
      WHERE status='completed' AND (outcome IS NULL OR outcome<>'needs_review')
      ORDER BY created_at ASC LIMIT 400)`).run();
  fixturePruned += Number(res.changes ?? 0);
  tick('fixture_prune_calls');
}

function countFds() {
  try { return fs.readdirSync('/proc/self/fd').length; } catch { return -1; }
}

function sqliteStats() {
  const size = p => { try { return fs.statSync(p).size; } catch { return 0; } };
  return { dbBytes: size(dbPath), walBytes: size(dbPath + '-wal'), shmBytes: size(dbPath + '-shm') };
}

function approvalStats() {
  const rows = db.prepare(`SELECT status, COALESCE(outcome,'') AS outcome, COUNT(*) AS n
    FROM preview_permission_requests GROUP BY status, outcome`).all();
  const byState = {};
  let total = 0;
  for (const row of rows) {
    const key = row.status === 'completed' ? 'completed_' + (row.outcome || 'none') : row.status;
    byState[key] = (byState[key] ?? 0) + Number(row.n);
    total += Number(row.n);
  }
  let pendingExpired = 0;
  try {
    pendingExpired = db.prepare(`SELECT COUNT(*) AS n FROM preview_permission_requests
      WHERE status='pending' AND expires_at <= ?`).get(synthNow).n;
  } catch {}
  let needsReview = byState.completed_needs_review ?? 0;
  return {
    total,
    byState,
    pending: byState.pending ?? 0,
    claimed: byState.claimed ?? 0,
    completed: Object.entries(byState).filter(([k]) => k.startsWith('completed_')).reduce((a, [, v]) => a + v, 0),
    needsReview,
    pendingExpired,
  };
}

function activeResourceCounts() {
  const info = process.getActiveResourcesInfo();
  const counts = {};
  for (const name of info) counts[name] = (counts[name] ?? 0) + 1;
  return { total: info.length, counts };
}

function sample(reason) {
  const before = memorySnapshot();
  const gc = forceGc();
  const after = memorySnapshot();
  const sqlite = sqliteStats();
  const approvals = approvalStats();
  const resources = activeResourceCounts();
  const fixture = {
    createdRows: createdTotal,
    historyCreated,
    needsReviewCreated,
    fixturePruned,
    productPruned,
    pruneCalls,
    capReached,
    retainedRows: approvals.total,
    inMemory: pending.length + claimed.length + receipts.length,
    pendingTracked: pending.length,
    claimedTracked: claimed.length,
    receiptRing: receipts.length,
  };
  const row = {
    tag, mode, segment, pid: process.pid, reason,
    at: Date.now(), elapsedMs: Date.now() - startedAt,
    iterations, errors,
    gcAvailable: gc.available, gcMs: gc.ms,
    rss: before.rss,
    heapTotalBeforeGc: before.heapTotal,
    heapUsedBeforeGc: before.heapUsed,
    externalBeforeGc: before.external,
    arrayBuffersBeforeGc: before.arrayBuffers,
    heapTotalAfterGc: after.heapTotal,
    heapUsedAfterGc: after.heapUsed,
    externalAfterGc: after.external,
    arrayBuffersAfterGc: after.arrayBuffers,
    rssAfterGc: after.rss,
    fdCount: countFds(),
    activeResources: resources.total,
    activeResourceCounts: resources.counts,
    sqlite,
    approvals,
    fixture,
  };
  fs.appendFileSync(samplesPath, JSON.stringify(row) + '\n');
  lastSample = row;
  return row;
}

async function iteration() {
  const i = iterations;
  synthNow += 1000;
  const old = synthNow - OLD_MS;
  const action = i % 2 === 0 ? 'move_deliverable' : 'delete_deliverable';
  const params = action === 'move_deliverable'
    ? { id: 'file-' + (i % 50), folder: i % 3 === 0 ? 'Trash' : 'Folder' }
    : { id: 'file-' + (i % 50) };
  const source = i % 3 === 0 ? { kind: 'task', sessionId: 'soak-task' } : { kind: 'main', sessionId: 'soak-main' };
  const messageId = 'msg-' + mode.slice(0, 4) + '-' + segment + '-' + i;

  // 1. Historical terminal approval rows (rotating executed/failed/denied/expired,
  //    plus an old needs_review row retained for manual review).
  if (createdTotal < maxRows) {
    const rid = reqId('h', i);
    const card = makeCard({ requestId: rid, createdAt: old, action, params, source });
    const created = perms.create({ messageId, permission: card, nowMs: old });
    createdTotal++;
    historyCreated++;
    if (i % 50 === 0) {
      const c = perms.create({ messageId, permission: card, nowMs: old });
      if (c.requestId !== rid || c.status !== 'pending') throw Error('idempotent_create_mismatch');
      tick('idempotent_create');
      const c1 = perms.claim({ requestId: rid, messageId, schemaVersion: 1, decision: 'allow',
        digest: card.digest, targetVersion: null, source, nowMs: old + 1 });
      if (c1.status !== 'claimed') throw Error('needs_review_claim');
      if (!perms.markUncertain(rid, old + 2, { error: 'executor_unknown' })) throw Error('mark_uncertain');
      const rec = perms.get(rid);
      if (rec.status !== 'completed' || rec.outcome !== 'needs_review') throw Error('needs_review_state');
      needsReviewCreated++;
      tick('needs_review');
    } else {
      const kind = i % 5;
      let rec;
      if (kind === 2) {
        const r = perms.claim({ requestId: rid, messageId, schemaVersion: 1, decision: 'deny',
          digest: card.digest, targetVersion: null, source, nowMs: old + 1 });
        if (r.status !== 'completed' || r.outcome !== 'denied') throw Error('deny_state');
        rec = r;
        tick('denied');
      } else if (kind === 3) {
        let expired = false;
        try {
          perms.claim({ requestId: rid, messageId, schemaVersion: 1, decision: 'allow',
            digest: card.digest, targetVersion: null, source, nowMs: old + ttl + 10 });
        } catch (error) { expired = /permission_expired/.test(String(error.message)); }
        if (!expired) throw Error('expire_not_rejected');
        rec = perms.get(rid);
        if (rec.outcome !== 'expired') throw Error('expire_state');
        tick('expired');
      } else {
        const c1 = perms.claim({ requestId: rid, messageId, schemaVersion: 1, decision: 'allow',
          digest: card.digest, targetVersion: null, source, nowMs: old + 1 });
        if (c1.status !== 'claimed') throw Error('allow_claim');
        const outcome = kind === 1 ? 'failed' : 'executed';
        if (!perms.finish(rid, outcome, JSON.stringify({ ok: outcome === 'executed' }), old + 2)) throw Error('finish');
        rec = perms.get(rid);
        if (rec.outcome !== outcome) throw Error('finish_state');
        tick(outcome);
      }
      const receipt = permissions.permissionReceipt(rec, { ...source, requestId: rid, askId: messageId }, old + 3);
      if (typeof receipt.accepted !== 'boolean') throw Error('receipt_shape');
      const projected = permissions.projectPermissionAsk({ status: 'pending', permission: card }, rec, old + 3);
      const expectedProjection = rec.decision ? 'answered' : 'skipped';
      if (projected.status !== expectedProjection) throw Error('projection_state');
      receipts.push(JSON.stringify(receipt));
      if (receipts.length > 32) receipts.shift();
    }
    if (created.status !== 'pending' && created.status !== 'completed') throw Error('create_shape');
  } else if (!capReached) {
    capReached = true;
    tick('row_cap_reached');
  }

  // 2. Active in-progress rows: bounded rings of pending and claimed approvals.
  if (i % 2 === 0) {
    const rid = reqId('p', i);
    const card = makeCard({ requestId: rid, createdAt: synthNow, action, params, source });
    perms.create({ messageId: messageId + '-p', permission: card, nowMs: synthNow });
    createdTotal++;
    pending.push({ requestId: rid, messageId: messageId + '-p', card });
    while (pending.length > 2) {
      const oldest = pending.shift();
      const r = perms.claim({ requestId: oldest.requestId, messageId: oldest.messageId, schemaVersion: 1,
        decision: 'deny', digest: oldest.card.digest, targetVersion: null, source: oldest.card.source, nowMs: synthNow + 1 });
      if (r.outcome !== 'denied') throw Error('pending_resolve');
      tick('pending_resolved');
    }
  } else {
    const rid = reqId('c', i);
    const card = makeCard({ requestId: rid, createdAt: synthNow, action, params, source });
    perms.create({ messageId: messageId + '-c', permission: card, nowMs: synthNow });
    createdTotal++;
    const c = perms.claim({ requestId: rid, messageId: messageId + '-c', schemaVersion: 1,
      decision: 'allow', digest: card.digest, targetVersion: null, source, nowMs: synthNow + 1 });
    if (c.status !== 'claimed') throw Error('claimed_state');
    claimed.push({ requestId: rid, messageId: messageId + '-c' });
    while (claimed.length > 2) {
      const oldest = claimed.shift();
      if (!perms.finish(oldest.requestId, 'executed', '{"ok":true}', synthNow + 2)) throw Error('claimed_resolve');
      tick('claimed_resolved');
    }
  }

  // 3. Diagnostics with synthetic secret strings; rings stay bounded and raw
  //    payloads/errors must never appear in snapshots.
  if (i % 2 === 0) {
    const t = diag.begin({
      role: i % 4 === 0 ? 'task' : 'assistant',
      permissionMode: ['default', 'auto', 'bypassPermissions'][i % 3],
      permission: { requestId: reqId('d', i), allow: i % 5 !== 0, claimedAt: Date.now() - 2,
        action: action },
    });
    const m = t.model();
    m.retry({ code: 'provider_rate_limit', message: SYNTHETIC_SECRETS.sk + ' ' + SYNTHETIC_SECRETS.bearer });
    m.event({ response: { error: { code: 'rate_limit_exceeded' } } });
    m.finish({ message: SYNTHETIC_SECRETS.password });
    t.tool({ phase: 'started', name: 'web_search', sequence: 1, args: { query: SYNTHETIC_SECRETS.raw } });
    t.tool({ phase: 'finished', name: 'web_search', sequence: 1, status: 'failed',
      result: JSON.stringify({ ok: false, error: 'search_unavailable', detail: SYNTHETIC_SECRETS.apiKey }) });
    t.finish('failed', { code: 'provider_timeout', message: SYNTHETIC_SECRETS.privateKey });
    diag.decision(i % 4 === 0 ? 'task' : 'assistant', reqId('d', i), i % 5 ? 'allowed' : 'denied');
    diag.failure(i % 4 === 0 ? 'task' : 'assistant', { code: 'provider_rejected', message: SYNTHETIC_SECRETS.cookie });
    if (i % 100 === 0) {
      const snap = diag.snapshot();
      const hits = scanSecrets(JSON.stringify(snap));
      secretChecks++;
      if (hits.length) { secretLeaks++; recordError('diagnostic_secret_leak', Error('secret_in_snapshot')); }
      tick('diagnostic_snapshot');
    }
    tick('diagnostics');
  }

  // 4. Periodic approval-history cleanup (bounded mode only).
  if (mode === 'bounded' && i % 50 === 0) cleanupBounded();
  tick('iteration');
}

// Optional throttle so three arms share 2 vCPUs without starving sampling.
const minIterMs = maxRate > 0 ? 1000 / maxRate : 0;
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, Math.max(1, ms))); }

sample('start');
let nextSampleAt = startedAt + intervalMs;
if (mode === 'empty') {
  while (Date.now() < deadline) {
    await sleep(Math.min(1000, Math.max(1, deadline - Date.now())));
    if (Date.now() >= nextSampleAt) {
      sample('periodic');
      nextSampleAt += intervalMs;
      if (nextSampleAt <= Date.now()) nextSampleAt = Date.now() + intervalMs;
    }
  }
} else {
  while (Date.now() < deadline) {
    const t0 = performance.now();
    try {
      await iteration();
    } catch (error) {
      recordError('iteration', error);
      if (errors > 1000) { fatal = 'too_many_errors'; break; }
    }
    iterations++;
    if (Date.now() >= nextSampleAt) {
      sample('periodic');
      nextSampleAt += intervalMs;
      if (nextSampleAt <= Date.now()) nextSampleAt = Date.now() + intervalMs;
    }
    const spent = performance.now() - t0;
    if (minIterMs > spent) await sleep(minIterMs - spent);
  }
}
const finalSample = sample('end');
const endedAt = Date.now();
const approvalFinal = approvalStats();
const sqliteFinal = sqliteStats();
const summary = {
  tag, mode, segment, pid: process.pid, node: process.version,
  productRoot: root, dbPath,
  requestedDurationMs: durationSec * 1000,
  startedAt, endedAt, actualMs: endedAt - startedAt,
  iterations, errors, errorList, fatal,
  features,
  cleanupApi: describeCleanup(cleanupApi),
  recoveredAtStart, recoveredAcrossSegments,
  secretChecks, secretLeaks,
  fixture: {
    createdRows: createdTotal, historyCreated, needsReviewCreated,
    fixturePruned, productPruned, pruneCalls, capReached,
    retainedInMemory: pending.length + claimed.length + receipts.length,
    pendingTracked: pending.length, claimedTracked: claimed.length, receiptRing: receipts.length,
  },
  approvals: approvalFinal,
  sqlite: sqliteFinal,
  finalSample: {
    rss: finalSample.rss,
    heapUsedBeforeGc: finalSample.heapUsedBeforeGc,
    heapUsedAfterGc: finalSample.heapUsedAfterGc,
    externalBeforeGc: finalSample.externalBeforeGc,
    externalAfterGc: finalSample.externalAfterGc,
    arrayBuffersBeforeGc: finalSample.arrayBuffersBeforeGc,
    arrayBuffersAfterGc: finalSample.arrayBuffersAfterGc,
    fdCount: finalSample.fdCount,
    activeResources: finalSample.activeResources,
  },
};
fs.writeFileSync(segPath, JSON.stringify(summary, null, 2));
try { db.close(); } catch {}
process.stdout.write(JSON.stringify(summary) + '\n');
