// SPDX-License-Identifier: AGPL-3.0-only
import {permissionDigest} from './bunny-actions.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';
import {automaticAllowed} from './bunny-approval-policy.mjs';
import {isUbuntu} from './bunny-ubuntu-runtime.mjs';

// All callbacks are synchronous. The task request, receipt and continuation
// share the scheduler transaction on the same SQLite connection.
export function taskApprovalPorts({permissions,scope,now,diagnostics}) {
  return {
    createPermission({ messageId, permission: card, nowMs, sessionId, runId, turnId }) {
      if (card.source?.kind!=='task' || card.source.sessionId!==sessionId || card.source.runId!==runId)
        throw Error('permission_source_mismatch');
      return permissions.create({ messageId, permission: {...card,source:{...card.source,turnId}}, nowMs });
    },
    readPermission: permissions.get,
    visiblePermission: row => permissions.visible(row),
    reviewPermission: id => permissions.markUncertain(id,now()),
    closePermission(request, active) {
      const row=permissions.get(request.requestId);
      if (row?.source.kind!=='task' || row.source.sessionId!==request.sessionId ||
          row.messageId!==request.messageId) return;
      if (row.status==='pending') permissions.cancelPending(row.requestId,row.messageId);
      if (row.status==='claimed') {
        if (active) permissions.markUncertain(row.requestId,now());
        else permissions.finish(row.requestId,'queue_cancelled',null,now());
      }
    },
    claimPermission({ request, ask, decision, nowMs, automaticMode }) {
      const card = validatePermissionCard(ask?.permission);
      const record = permissions.get(card.requestId);
      if (!permissions.visible(record) || record.messageId !== request?.messageId ||
          record.source.turnId!==request.turnId || request.requestId!==card.requestId || card.source.kind!=='task' ||
          card.source.sessionId!==request.sessionId) throw Error('permission_missing');
      if (automaticMode!==undefined && !automaticAllowed(record,automaticMode,isUbuntu))
        throw Error('permission_changed');
      const claimed = permissions.claim({
        requestId: card.requestId, messageId: request.messageId, schemaVersion: card.schemaVersion,
        decision, digest: card.digest, targetVersion: card.targetVersion, source: {kind:'task',sessionId:request.sessionId,runId:card.source.runId,
          accountScope:scope(),automaticMode}, nowMs,
      });
      diagnostics.decision('task',claimed.requestId,decision==='allow'?'allowed':'denied');
      return { requestId: claimed.requestId, claimedAt:claimed.claimedAt, action: claimed.action, params: claimed.params,
        digest: claimed.digest, targetVersion: claimed.targetVersion,
        allow: claimed.decision === 'allow' };
    },
  };
}

export function claimGuard({permissions,now,mode}) {
  return function checkClaim(grant, actor) {
    const row=permissions.get(grant.requestId);
    if (actor && (row?.source.kind!==actor.kind || row.source.sessionId!==actor.sessionId ||
        (actor.kind==='main' && row.claimedBy?.runId!==actor.runId))) throw Error('permission_closed');
    if (row?.status==='claimed' && !permissions.visible(row)) {
      permissions.finish(row.requestId,'queue_cancelled',null,now());
      throw Error('permission_closed');
    }
    if (!permissions.visible(row) || row.status!=='claimed' || row.decision!=='allow' ||
        row.digest!==grant.digest || row.action!==grant.action ||
        row.digest!==permissionDigest(grant.action,grant.params) ||
        (row.targetVersion??null)!==(grant.targetVersion??null)) throw Error('permission_closed');
    if (row.claimedBy?.automaticMode!==undefined && row.claimedBy.automaticMode!==mode()) {
      permissions.finish(row.requestId,'queue_cancelled',null,now());
      throw Error('permission_changed');
    }
    return now()<row.expiresAt;
  };
}
