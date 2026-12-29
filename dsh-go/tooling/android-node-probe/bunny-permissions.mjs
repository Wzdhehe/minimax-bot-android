// SPDX-License-Identifier: AGPL-3.0-only
// Persistent structured permission requests for Bunny preview. The host owns
// the action, canonical params digest, target version, source and expiry; a
// UI decision can only reference them by request ID and exact version fields.
import {isRemote} from './bunny-mcp-catalog.mjs';
import { APPROVAL_ACTIONS, PERMISSION_TTL_MS, permissionDigest } from './bunny-actions.mjs';

const REQUEST_ID = /^perm_[A-Za-z0-9-]{8,64}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const FILE_VERSION = /^[a-f0-9]{64}$/;

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validatePermissionCard(permission) {
  if (!plainObject(permission)) throw Error('permission_card_invalid');
  if (permission.schemaVersion !== 1) throw Error('permission_card_invalid');
  if (typeof permission.requestId !== 'string' || !REQUEST_ID.test(permission.requestId)) throw Error('permission_card_invalid');
  if (typeof permission.action !== 'string' || !APPROVAL_ACTIONS.has(permission.action)) throw Error('permission_card_invalid');
  if (!plainObject(permission.params)) throw Error('permission_card_invalid');
  if (typeof permission.digest !== 'string' || !DIGEST.test(permission.digest) ||
      permission.digest !== permissionDigest(permission.action, permission.params)) throw Error('permission_card_invalid');
  if (!Object.prototype.hasOwnProperty.call(permission, 'targetVersion') ||
      (permission.targetVersion !== null &&
        (typeof permission.targetVersion !== 'string' || permission.targetVersion.length > 256))) throw Error('permission_card_invalid');
  if (!Number.isFinite(permission.createdAt) || permission.createdAt <= 0 ||
      !Number.isFinite(permission.expiresAt) || permission.expiresAt !== permission.createdAt + PERMISSION_TTL_MS) {
    throw Error('permission_card_invalid');
  }
  if (!plainObject(permission.source) || typeof permission.source.kind !== 'string' || !permission.source.kind ||
      typeof permission.source.sessionId !== 'string' || !permission.source.sessionId) throw Error('permission_card_invalid');
  if (permission.risk !== 'high' && permission.risk !== 'normal') throw Error('permission_card_invalid');
  // An overwrite card must bind the host-captured existing file version and
  // carry the high-risk label. New-file writes never produce a card.
  if ((isRemote(permission.action) || ['deliver_file','write','edit'].includes(permission.action)) &&
      (permission.risk !== 'high' || typeof permission.targetVersion !== 'string' ||
        !FILE_VERSION.test(permission.targetVersion))) throw Error('permission_card_invalid');
  return permission;
}

export function isStructuredPermission(permission) {
  try { validatePermissionCard(permission); return true; } catch { return false; }
}

export function permissionSourceMatches(recorded, current) {
  return plainObject(recorded) && plainObject(current) &&
    ['main','task'].includes(recorded.kind) && recorded.kind === current.kind &&
    recorded.accountScope === current.accountScope &&
    (recorded.runId === undefined || recorded.runId === (current.originRunId ?? current.runId)) &&
    typeof recorded.sessionId === 'string' && recorded.sessionId === current.sessionId;
}

export function createPermissionStore({ db, now = Date.now, scope }) {
  db.exec(`CREATE TABLE IF NOT EXISTS preview_permission_requests (
    request_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    source_json TEXT NOT NULL,
    action TEXT NOT NULL,
    params_json TEXT NOT NULL,
    digest TEXT NOT NULL,
    target_version TEXT,
    risk TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    decision TEXT,
    decision_at INTEGER,
    claimed_at INTEGER,
    claimed_by_json TEXT,
    outcome TEXT,
    result_json TEXT,
    completed_at INTEGER
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS preview_permission_open ON preview_permission_requests(status,expires_at)");
  const open = db.prepare(`SELECT request_id AS requestId, message_id AS messageId, source_json,
      expires_at AS expiresAt, digest, target_version AS targetVersion, action, status
    FROM preview_permission_requests WHERE status='pending' AND expires_at>? ORDER BY expires_at,request_id`);
  const cancel = db.prepare("UPDATE preview_permission_requests SET status='completed',outcome='queue_cancelled',completed_at=? WHERE request_id=? AND message_id=? AND status='pending'");
  function visible(record) {
    return !!record && (!scope || record.source.accountScope === scope());
  }
  function pending() {
    const time=now(), account=scope?.();
    const result=[];
    for (const {source_json,...r} of open.all(time)) {
      const source=JSON.parse(source_json);
      if (scope && source.accountScope!==account) continue;
      const {kind,sessionId,runId,turnId}=source;
      result.push({...r,kind,sessionId,runId,turnId});
    }
    return result;
  }
  function cancelPending(requestId,messageId) {
    return cancel.run(now(),requestId,messageId).changes===1;
  }
  const insert = db.prepare(`INSERT OR IGNORE INTO preview_permission_requests
    (request_id,message_id,schema_version,source_json,action,params_json,digest,target_version,risk,
     created_at,expires_at,status,decision,decision_at,claimed_at,claimed_by_json,outcome,result_json,completed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const select = db.prepare('SELECT * FROM preview_permission_requests WHERE request_id=?');
  const claimStmt = db.prepare(`UPDATE preview_permission_requests
    SET status=?, decision=?, decision_at=?, claimed_at=?, claimed_by_json=?, outcome=?, completed_at=?
    WHERE request_id=? AND status='pending' AND expires_at > ? AND message_id=? AND schema_version=?
      AND digest=? AND target_version IS ?`);
  const expireStmt = db.prepare(`UPDATE preview_permission_requests
    SET status='completed', outcome='expired', completed_at=? WHERE request_id=? AND status='pending'`);
  const finishStmt = db.prepare(`UPDATE preview_permission_requests
    SET status='completed', outcome=?, result_json=?, completed_at=?
    WHERE request_id=? AND status='claimed' AND decision='allow'`);
  const uncertainStmt = db.prepare(`UPDATE preview_permission_requests
    SET status='completed', outcome='needs_review', result_json=?, completed_at=?
    WHERE request_id=? AND status='claimed'`);
  const recoverStmt = db.prepare(`UPDATE preview_permission_requests
    SET status='completed', outcome='needs_review', completed_at=? WHERE status='claimed'`);

  function rowToRecord(row) {
    if (!row) return null;
    return {
      requestId: row.request_id,
      messageId: row.message_id,
      schemaVersion: row.schema_version,
      source: JSON.parse(row.source_json),
      action: row.action,
      params: JSON.parse(row.params_json),
      digest: row.digest,
      targetVersion: row.target_version,
      risk: row.risk,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      status: row.status,
      decision: row.decision,
      decisionAt: row.decision_at,
      claimedAt: row.claimed_at,
      claimedBy: row.claimed_by_json ? JSON.parse(row.claimed_by_json) : null,
      outcome: row.outcome,
      result: row.result_json ? JSON.parse(row.result_json) : null,
      completedAt: row.completed_at,
    };
  }

  function get(requestId) {
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return null;
    return rowToRecord(select.get(requestId));
  }

  function create({ messageId, permission, nowMs = now() }) {
    if (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 256) throw Error('permission_message_invalid');
    validatePermissionCard(permission);
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    if (scope && (!visible(permission) || !permission.source.runId ||
        !['main','task'].includes(permission.source.kind))) throw Error('permission_source_mismatch');
    const args = [
      permission.requestId, messageId, permission.schemaVersion, JSON.stringify(permission.source),
      permission.action, JSON.stringify(permission.params), permission.digest, permission.targetVersion,
      permission.risk, permission.createdAt, permission.expiresAt, 'pending', null, null, null, null, null, null, null,
    ];
    const result = insert.run(...args);
    if (result.changes === 1) return get(permission.requestId);
    const existing = get(permission.requestId);
    if (!existing || existing.messageId !== messageId || existing.action !== permission.action ||
        existing.digest !== permission.digest || existing.targetVersion !== permission.targetVersion ||
        existing.createdAt !== permission.createdAt || existing.expiresAt !== permission.expiresAt ||
        JSON.stringify(existing.source) !== JSON.stringify(permission.source)) {
      throw Error('permission_duplicate_conflict');
    }
    return existing;
  }

  function claim({ requestId, messageId, schemaVersion = 1, decision, digest, targetVersion, source, nowMs = now() }) {
    if (decision !== 'allow' && decision !== 'deny') throw Error('permission_decision_invalid');
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    const row = typeof requestId === 'string' && REQUEST_ID.test(requestId) ? rowToRecord(select.get(requestId)) : null;
    if (!visible(row)) throw Error('permission_missing');
    if (row.messageId !== messageId) throw Error('permission_message_mismatch');
    if (row.schemaVersion !== schemaVersion) throw Error('permission_schema_mismatch');
    if (row.digest !== digest) throw Error('permission_digest_mismatch');
    if (row.targetVersion !== targetVersion) throw Error('permission_version_mismatch');
    if (!permissionSourceMatches(row.source, source)) throw Error('permission_source_mismatch');
    if (row.status !== 'pending') throw Error('permission_closed');
    if (nowMs >= row.expiresAt) {
      expireStmt.run(nowMs, requestId);
      throw Error('permission_expired');
    }
    const allow = decision === 'allow';
    const status = allow ? 'claimed' : 'completed';
    const outcome = allow ? null : 'denied';
    const completedAt = allow ? null : nowMs;
    const result = claimStmt.run(
      status, decision, nowMs, nowMs, JSON.stringify(source), outcome, completedAt,
      requestId, nowMs, messageId, schemaVersion, digest, targetVersion,
    );
    if (result.changes !== 1) throw Error('permission_closed');
    return get(requestId);
  }

  function revoke(requestId, messageId) {
    const row = get(requestId);
    return row?.messageId === messageId && expireStmt.run(now(), requestId).changes === 1;
  }

  function finish(requestId, outcome, result, nowMs = now()) {
    if (!['executed','failed','queue_expired','queue_cancelled'].includes(outcome)) throw Error('permission_outcome_invalid');
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    const res = finishStmt.run(outcome, result ?? null, nowMs, requestId);
    return res.changes === 1;
  }

  function markUncertain(requestId, nowMs = now(), reason = null) {
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    const res = uncertainStmt.run(JSON.stringify(reason ?? null), nowMs, requestId);
    return res.changes === 1;
  }

  function recoverInterrupted(nowMs = now()) {
    if (!Number.isFinite(nowMs)) throw Error('permission_time_invalid');
    const res = recoverStmt.run(nowMs);
    return res.changes ?? 0;
  }

  return Object.freeze({ visible, pending, cancelPending, get, create, claim, revoke, finish, markUncertain, recoverInterrupted });
}

export function projectPermissionAsk(ask, record, nowMs = Date.now()) {
  if (!ask || typeof ask !== 'object' || !ask.permission || typeof ask.permission !== 'object') return ask;
  const permission = ask.permission;
  if (record) {
    const merged = {
      ...permission,
      schemaVersion: record.schemaVersion,
      requestId: record.requestId,
      action: record.action,
      params: record.params,
      risk: record.risk,
      digest: record.digest,
      targetVersion: record.targetVersion,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      source: record.source,
    };
    if (record.decision !== null) {
      merged.decision = record.decision;
      merged.outcome = record.outcome ?? (record.status === 'claimed' ? 'claimed' : null);
      return {
        ...ask,
        status: 'answered',
        answeredAt: record.decisionAt ?? record.claimedAt ?? ask.answeredAt,
        permission: merged,
      };
    }
    if (record.status === 'completed' || record.outcome === 'expired') {
      return { ...ask, status: 'skipped', skippedAt: record.completedAt ?? nowMs, permission: merged };
    }
    if (ask.status === 'pending' && Number.isFinite(record.expiresAt) && nowMs >= record.expiresAt) {
      return { ...ask, status: 'skipped', skippedAt: record.expiresAt, permission: merged };
    }
    return { ...ask, permission: merged };
  }
  return {
    ...ask,
    status: ask.status === 'answered' ? 'answered' : 'skipped',
    skippedAt: ask.skippedAt ?? (Number.isFinite(ask.createdAt) ? ask.createdAt + PERMISSION_TTL_MS : nowMs),
    permission: { ...permission, unavailable: 'reissue_required' },
  };
}

// Read-only reconciliation after a lost HTTP response. Never expose tool
// parameters, source text, raw result or another session's receipt.
export function permissionReceipt(record, owner, nowMs) {
  if (!record || record.requestId !== owner.requestId ||
      !permissionSourceMatches(record.source, owner) ||
      (owner.kind === 'main' && record.messageId !== owner.askId)) throw Error('permission_missing');
  return {
    requestId: record.requestId,
    accepted: Boolean(record.decision),
    // Unscoped legacy hosts retain their existing receipt contract.
    ...(record.source.accountScope ? {
      status: record.status === 'pending' && nowMs >= record.expiresAt ? 'completed' : record.status,
      expiresAt: record.expiresAt,
      originRunId: record.source.runId,
      ...(record.source.turnId ? {turnId:record.source.turnId} : {}),
    } : {}),
    decision: record.decision,
    outcome: record.outcome ?? (record.decision ? 'claimed' : nowMs >= record.expiresAt ? 'expired' : 'pending'),
    ...(owner.kind === 'main' && record.claimedBy?.runId ? {id:record.claimedBy.runId} : {}),
  };
}
