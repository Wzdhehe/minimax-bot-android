// SPDX-License-Identifier: AGPL-3.0-only
// Builds host-validated permission cards for tests using the product digest
// and target-version helpers. Cards are inputs to the real permission store;
// decision checks and one-shot claims remain in product modules.
import {
  APPROVAL_ACTIONS, PERMISSION_TTL_MS, permissionDigest, permissionTargetVersion,
} from '../../android-node-probe/bunny-actions.mjs';

export function makePermissionCard({
  requestId, action, params = {}, risk = 'high', source,
  createdAt = Date.now(), expiresAt, files, targetVersion, question,
} = {}) {
  if (!APPROVAL_ACTIONS.has(action)) throw Error('approval_action_required');
  if (!source || typeof source.kind !== 'string' || typeof source.sessionId !== 'string') {
    throw Error('permission_source_required');
  }
  const created = createdAt;
  const expires = expiresAt ?? created + PERMISSION_TTL_MS;
  // Product helper reads files.store, callers may pass either the store or a
  // files context { store, taskSource }.
  const filesContext = files && typeof files.store === 'object' && files.store !== null
    ? files
    : (files ? { store: files } : undefined);
  const version = targetVersion !== undefined
    ? targetVersion
    : (['deliver_file', 'write', 'edit'].includes(action)
      ? permissionTargetVersion(action, params, filesContext)
      : null);
  if (['deliver_file', 'write', 'edit'].includes(action) &&
      (typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version))) {
    throw Error('permission_target_version_required');
  }
  return {
    steps: [{
      question: question ?? '是否允许该操作？',
      multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt: created,
    expiresAt: expires,
    status: 'pending',
    permission: {
      schemaVersion: 1,
      requestId,
      action,
      params,
      risk,
      digest: permissionDigest(action, params),
      targetVersion: version,
      createdAt: created,
      expiresAt: expires,
      source: { ...source },
    },
  };
}
