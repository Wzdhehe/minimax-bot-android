// SPDX-License-Identifier: AGPL-3.0-only
// Discovery + invocation adapter for the approval-history retention API.
// V13 has no retention API; the V14 integration adapter is pinned here after
// reading the integration diff (callers fail closed with retention_api_missing).
const CLEANUP_RE = /(prune|cleanup|sweep|trim|retain|purge|compact)/i;
const MODULE_INTERNAL = new Set([
  'createPermissionStore', 'projectPermissionAsk', 'permissionReceipt',
  'validatePermissionCard', 'isStructuredPermission', 'permissionSourceMatches',
]);

export function discoverCleanup(store, permissionsModule) {
  const found = [];
  for (const [scope, target] of [['store', store], ['module', permissionsModule]]) {
    if (!target) continue;
    for (const [name, fn] of Object.entries(target)) {
      if (typeof fn !== 'function' || !CLEANUP_RE.test(name)) continue;
      if (scope === 'module' && MODULE_INTERNAL.has(name)) continue;
      found.push({ scope, name, fn });
    }
  }
  return found;
}

export function describeCleanup(api) {
  return api ? { scope: api.scope, name: api.name } : null;
}

export function invokeCleanup(api, { store, db, nowMs, retentionMs, limit }) {
  if (!api) throw Error('retention_api_missing');
  const options = {
    nowMs,
    now: nowMs,
    retentionMs,
    limit,
    olderThanMs: nowMs - retentionMs,
    cutoffMs: nowMs - retentionMs,
  };
  if (api.scope === 'store') return api.fn.call(store, options);
  return api.fn(db, options);
}
