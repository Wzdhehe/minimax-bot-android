// SPDX-License-Identifier: AGPL-3.0-only
// Inputs are owned by the trusted runtime assembly. Neither raw policy nor
// model authorization can come from a chat message or a Space.
import { projectNativeCatalog } from './model-catalog-projection.mjs';
import { catalogFromDescriptor } from './runtime-descriptor.mjs';

export function createBunnyPolicyGate(api, readSnapshot) {
  // A new account or policy generation requires a fresh gate. A missing or
  // revoked decision retires the old one, including already staged requests.
  let retired = false, generation, account;
  return () => {
    if (retired) return false;
    try {
      const snapshot = readSnapshot();
      const context = { buildEnv: 'prod', internalBuild: false, insideBuild: false };
      const missing = api.getBunnyMissingPolicy(context);
      let policy = missing;
      if (snapshot && Number.isSafeInteger(snapshot.generation) && snapshot.generation >= 0 &&
          typeof snapshot.userId === 'string' && snapshot.userId.trim() &&
          (snapshot.explicit === undefined || typeof snapshot.explicit === 'boolean') &&
          snapshot.remote && Object.getPrototypeOf(snapshot.remote) === Object.prototype &&
          Object.keys(snapshot.remote).length > 0) {
        generation ??= snapshot.generation;
        account ??= snapshot.userId.trim();
        if (generation === snapshot.generation && account === snapshot.userId.trim()) {
          context.userId = snapshot.userId.trim();
          let invalid = false;
          const parsed = api.parseBunnyRemotePolicy(snapshot.remote, () => { invalid = true; });
          if (!invalid && Object.keys(parsed).length) policy = parsed;
        }
      }
      const resolved = api.withEffectiveBunny({ bunny: { enabled: snapshot?.explicit } }, policy, context);
      if (policy !== missing && api.isBunnyEnabledInConfig(resolved) === true) return true;
    } catch { /* No raw policy or user identifier in diagnostics. */ }
    retired = true;
    return false;
  };
}

// The trusted UI can toggle only the built-in row already supplied by Android.
export function subscriptionCatalog(descriptor, visible) {
  const catalog = catalogFromDescriptor(descriptor);
  if (typeof visible !== 'boolean' || !catalog?.providers.some(p => p.providerId === 'bunny-subscription'))
    throw Error('bunny_model_unavailable');
  return {...descriptor, catalog:{...catalog, providers:catalog.providers.map(p =>
    p.providerId === 'bunny-subscription' ? {...p, enabled:visible} : p)}};
}

export function resolveBunnyModel(descriptor, selection) {
  const catalog = catalogFromDescriptor(descriptor);
  const projection = projectNativeCatalog(catalog);
  const target = selection === undefined ? projection.defaultSelection : selection;
  const { providerId, modelId } = target ?? {};
  const rows = catalog?.providers?.filter(row => row.providerId === providerId) ?? [];
  const row = projection.upserts.find(item => item.providerId === providerId);
  if (!row || rows.length !== 1 || rows[0].enabled !== true || !row.models.includes(modelId)) {
    throw Error('bunny_model_unavailable');
  }
  return Object.freeze({ providerId, modelId, apiFormat: row.apiFormat });
}
