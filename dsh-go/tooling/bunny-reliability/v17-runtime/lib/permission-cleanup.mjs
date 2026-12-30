// SPDX-License-Identifier: AGPL-3.0-only
// Verifies a minimal preview_permission_requests pruning proposal on a fresh
// throwaway SQLite DB. Does not modify the running product schema or the soak DB.
import fs from 'node:fs';
import path from 'node:path';
import { createCore } from './product-core.mjs';

function card(core, id, createdAt, overrides = {}) {
  const action = overrides.action || 'browser';
  const params = overrides.params || { url: `https://example.test/${id}` };
  return {
    requestId: id, schemaVersion: 1, action, params,
    digest: core.product.actions.permissionDigest(action, params),
    targetVersion: null, risk: 'normal', createdAt, expiresAt: createdAt + 60000,
    source: overrides.source || { kind: 'task', sessionId: 'task-cleanup', runId: 'run-1', turnId: 'turn-1' },
  };
}

export async function verifyCleanup({ root, tmpDir }) {
  const dir = path.join(tmpDir, 'cleanup-verify'); fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'verify.sqlite');
  for (const s of ['', '-wal', '-shm']) { try { fs.rmSync(dbPath + s, { force: true }); } catch {} }
  let now = 1_800_000_000_000;
  const core = await createCore({ root, dbPath, now: () => now });
  const store = core.permissions;
  const checks = [];
  const assert = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) });
  // 1) expired pending row: never actionable, safe to delete.
  store.create({ messageId: 'm-expired', permission: card(core, 'perm_expired0001', now), nowMs: now });
  // 3) claimed (in-flight) row: must survive past expiresAt for crash recovery.
  const claimedCard = card(core, 'perm_claimed0001', now);
  store.create({ messageId: 'm-claimed', permission: claimedCard, nowMs: now });
  store.claim({ requestId: claimedCard.requestId, messageId: 'm-claimed', schemaVersion: 1, decision: 'allow', digest: claimedCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now + 1000 });
  // 4) completed executed receipt (same status/outcome/decision that mediaLookup consumes for mmx): must survive.
  const executedCard = card(core, 'perm_executed001', now, { params: { url: 'https://example.test/executed' } });
  let executedCreated = false;
  try {
    store.create({ messageId: 'm-executed', permission: executedCard, nowMs: now });
    store.claim({ requestId: executedCard.requestId, messageId: 'm-executed', schemaVersion: 1, decision: 'allow', digest: executedCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now + 1000 });
    store.finish(executedCard.requestId, 'executed', JSON.stringify({ ok: true, untrusted: true, command: 'vision describe', text: 'synthetic text' }), now + 2000);
    executedCreated = true;
  } catch {}
  // 5) denied row: must be retained within retention window (audit).
  const deniedCard = card(core, 'perm_denied00001', now);
  store.create({ messageId: 'm-denied', permission: deniedCard, nowMs: now });
  try { store.claim({ requestId: deniedCard.requestId, messageId: 'm-denied', schemaVersion: 1, decision: 'deny', digest: deniedCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now + 1000 }); } catch {}
  // 6) revoked pending row: sets status=completed/outcome=expired; late action must stay closed.
  const revokedCard = card(core, 'perm_revoked0001', now);
  store.create({ messageId: 'm-revoked', permission: revokedCard, nowMs: now });
  const revoked = store.revoke(revokedCard.requestId, 'm-revoked');
  // Scheduling must not be touched by permission pruning: create a real schedule row in the same DB.
  try { core.fixtureCreateReminder({ requestId: 'cleanup-sched-1', kind: 'reminder', runAtMs: now + 300000, prompt: 'synthetic cleanup schedule' }); } catch {}
  const schedRows = () => ({
    origins: Number(core.raw.prepare('SELECT COUNT(*) AS n FROM bunny_mobile_origins').get().n),
    schedules: Number(core.raw.prepare('SELECT COUNT(*) AS n FROM bunny_mobile_schedules').get().n),
    receipts: Number(core.raw.prepare('SELECT COUNT(*) AS n FROM bunny_schedule_receipts').get().n),
  });
  const schedBefore = schedRows();
  now += 61000;
  // 2) unexpired pending row created after the clock advance: must survive pruning and remain claimable.
  const unexpiredCard = card(core, 'perm_unexpired0001', now, { params: { url: 'https://example.test/keep' } });
  store.create({ messageId: 'm-unexpired', permission: unexpiredCard, nowMs: now });
  const beforeRows = Number(core.raw.prepare('SELECT COUNT(*) AS n FROM preview_permission_requests').get().n);
  // Proposed minimal cleanup: only expired rows that never received a decision.
  const breaksFK = core.raw.prepare("PRAGMA foreign_key_list('preview_permission_requests')").all();
  const deleted = Number(core.raw.prepare("DELETE FROM preview_permission_requests WHERE status='pending' AND expires_at<=?").run(now).changes || 0);
  const exists = (id) => core.raw.prepare('SELECT 1 AS x FROM preview_permission_requests WHERE request_id=?').get(id) !== undefined;
  const afterRows = Number(core.raw.prepare('SELECT COUNT(*) AS n FROM preview_permission_requests').get().n);
  assert('expired-pending-deleted', !exists('perm_expired0001') && deleted === 1);
  assert('unexpired-pending-retained', exists('perm_unexpired0001'));
  assert('claimed-inflight-retained-past-expiry', exists('perm_claimed0001'));
  assert('executed-created', executedCreated === true);
  assert('executed-receipt-retained', executedCreated === true && exists('perm_executed001'));
  assert('denied-receipt-retained', exists('perm_denied00001'));
  assert('revoked-retained', revoked === true && exists('perm_revoked0001'));
  assert('schedules-untouched-by-prune', schedBefore.schedules >= 1 && JSON.stringify(schedRows()) === JSON.stringify(schedBefore));
  assert('no-foreign-keys-to-permissions', breaksFK.length === 0);
  // Unexpired card still claimable after pruning (decision flow unaffected).
  let unexpiredClaim = null;
  try {
    unexpiredClaim = store.claim({ requestId: unexpiredCard.requestId, messageId: 'm-unexpired', schemaVersion: 1, decision: 'allow', digest: unexpiredCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now });
  } catch (e) { unexpiredClaim = { error: e.message }; }
  assert('unexpired-still-claimable-after-prune', unexpiredClaim?.status === 'claimed' && unexpiredClaim?.decision === 'allow');
  // Claimed row still recoverable after crash (session recovery).
  const recovered = store.recoverInterrupted(now + 1000);
  const claimedAfter = store.get('perm_claimed0001');
  assert('claimed-recoverable-after-prune', recovered >= 1 && claimedAfter?.outcome === 'needs_review' && claimedAfter?.status === 'completed');
  // mediaLookup shape still present for executed receipt.
  assert('executed-outcome-intact', core.raw.prepare("SELECT outcome FROM preview_permission_requests WHERE request_id='perm_executed001'").get()?.outcome === 'executed');
  // Claim/revocation semantics: expired pending now missing -> permission_missing vs permission_expired; both reject execution.
  let expiredAction = null;
  try { store.claim({ requestId: 'perm_expired0001', messageId: 'm-expired', schemaVersion: 1, decision: 'allow', digest: card(core, 'perm_expired0001', now - 61000).digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now }); } catch (e) { expiredAction = e.message; }
  assert('expired-missing-action-rejected', expiredAction === 'permission_missing' && !exists('perm_expired0001'));
  // 撤权/拒绝后的迟到点击必须继续被拒（保留的记录让状态可判定）。
  let revokedClaim = null;
  try {
    store.claim({ requestId: revokedCard.requestId, messageId: 'm-revoked', schemaVersion: 1, decision: 'allow', digest: revokedCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now });
  } catch (e) { revokedClaim = e.message; }
  assert('revoked-late-claim-closed', revokedClaim === 'permission_closed');
  let deniedClaim = null;
  try {
    store.claim({ requestId: deniedCard.requestId, messageId: 'm-denied', schemaVersion: 1, decision: 'allow', digest: deniedCard.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-cleanup', originRunId: 'run-1' }, nowMs: now });
  } catch (e) { deniedClaim = e.message; }
  assert('denied-late-claim-closed', deniedClaim === 'permission_closed');
  // 负对照：过宽的“只按过期时间删”会连带删掉 claimed/denied/revoked/executed；
  // 用事务回滚，不改变已验证结果。
  const overbroadBefore = Number(core.raw.prepare('SELECT COUNT(*) AS n FROM preview_permission_requests WHERE expires_at<=?').get(now).n);
  let overbroad = null;
  try {
    core.raw.exec('BEGIN');
    const wouldDelete = Number(core.raw.prepare('DELETE FROM preview_permission_requests WHERE expires_at<=?').run(now).changes || 0);
    const lostClaimed = !exists('perm_claimed0001');
    const lostExecuted = !exists('perm_executed001');
    core.raw.exec('ROLLBACK');
    overbroad = { wouldDelete, lostClaimed, lostExecuted, rollbackRestored: exists('perm_claimed0001') && exists('perm_executed001') };
  } catch (e) { try { core.raw.exec('ROLLBACK'); } catch {} overbroad = { error: e.message }; }
  assert('overbroad-delete-would-lose-protected-rows', overbroad?.wouldDelete >= 4 && overbroad?.lostClaimed === true && overbroad?.lostExecuted === true && overbroad?.rollbackRestored === true);
  // 清理后调度仍按原时间触发一次（保持调度）。
  now = 1_800_000_000_000 + 300_001;
  await core.schedules.tick();
  const scheduleFired = core.counters.scheduleNotify === 1 && core.notices.size === 1 && core.counters.dispatchCalls === 0;
  assert('schedule-fires-once-after-prune', scheduleFired);
  const counts = { beforeRows, deleted, afterRows, claimedRecovered: recovered, executedCreated, revoked, schedBefore, schedAfter: schedRows(), overbroadBefore, overbroad, scheduleFired };
  return { mode: 'fresh throwaway SQLite DB; proposed cleanup SQL verified', checks, counts };
}
