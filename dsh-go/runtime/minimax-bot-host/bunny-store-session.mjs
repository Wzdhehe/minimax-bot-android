// SPDX-License-Identifier: AGPL-3.0-only
// Trusted composition only. Receive a *resolved* policy decision and the
// already bound official lazy store. Never infer eligibility from stored data.
const failure = code => Object.assign(new Error(code), { code });

export function createBunnyStoreSession({ store, enabled, readWorklines }) {
  if (typeof enabled !== 'function' || typeof readWorklines !== 'function' ||
      typeof store?.open !== 'function' || typeof store.close !== 'function') {
    throw failure('bunny_store_invalid');
  }
  let state = 'idle';
  function requireEnabled() {
    if (state === 'closed') throw failure('bunny_store_closed');
    if (state === 'failed') throw failure('bunny_store_unavailable');
    let allowed;
    try { allowed = enabled(); } catch { /* no policy, no access */ }
    if (allowed !== true) throw failure('bunny_disabled');
  }
  function open() {
    requireEnabled();
    if (state === 'open') return;
    if (state === 'opening') throw failure('bunny_store_unavailable');
    state = 'opening';
    try {
      store.open();
      if (store.unavailable !== undefined || store.rebuiltFrom !== undefined || store.path === ':memory:') {
        throw failure('bunny_store_unavailable');
      }
      if (state === 'opening') state = 'open';
    } catch {
      if (state === 'closed') throw failure('bunny_store_closed');
      state = 'failed';
      throw failure('bunny_store_unavailable');
    }
    requireEnabled();
  }
  return Object.freeze({
    async listSpaces() {
      open();
      let rows;
      try { rows = await readWorklines(store.db); }
      catch { requireEnabled(); throw failure('bunny_spaces_unavailable'); }
      requireEnabled();
      if (!Array.isArray(rows)) throw failure('bunny_spaces_unavailable');
      return rows;
    },
    close() {
      if (state === 'closed') return;
      state = 'closed';
      try { store.close(); } catch { throw failure('bunny_store_close_failed'); }
    },
  });
}
