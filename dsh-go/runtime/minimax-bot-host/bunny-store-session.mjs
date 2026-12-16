// SPDX-License-Identifier: AGPL-3.0-only
// Trusted composition only. Receive a *resolved* policy decision and the
// already bound official lazy store. Never infer eligibility from stored data.
const failure = code => Object.assign(new Error(code), { code });

function historyTime(row) {
  if (!row || typeof row !== 'object') return undefined;
  const candidates = [row.createdAtMs, row.raw?.createdAtMs, row.raw?.timestamp, row.raw?.created_at];
  for (const value of candidates) {
    const number = typeof value === 'string' && /^[0-9]{1,16}$/.test(value) ? Number(value) : value;
    if (typeof number === 'number' && Number.isSafeInteger(number) && number > 0 && number <= 8640000000000000) {
      return number;
    }
  }
  return undefined;
}

export function createBunnyStoreSession({ store, enabled, readWorklines, worklines, coordinator, ingress, query, textExecutor, resolveModel }) {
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
  // Only pass the reviewed mobile fields. In particular, saveSpace treats
  // input.id as an update, even when reached through worklines.create().
  function fields(input, creating) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw failure('bunny_space_invalid');
    const values = {};
    for (const key of Reflect.ownKeys(input)) {
      const value = Object.getOwnPropertyDescriptor(input, key)?.value;
      if (!['name', 'goal'].includes(key) || typeof value !== 'string') throw failure('bunny_space_invalid');
      values[key] = value;
    }
    if (!Object.keys(values).length || (creating && values.name === undefined)) throw failure('bunny_space_invalid');
    if (values.name !== undefined && (!values.name.trim() || values.name.trim().length > 80)) throw failure('bunny_space_invalid');
    if (values.goal !== undefined && values.goal.length > 10000) throw failure('bunny_space_invalid');
    return values;
  }
  function identifier(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw failure('bunny_space_invalid');
    return id;
  }
  let writing = false;
  async function change(operation, args) {
    if (writing) throw failure('bunny_space_busy');
    if (typeof worklines?.[operation] !== 'function') throw failure('bunny_spaces_unavailable');
    open();
    writing = true;
    try {
      const result = await worklines[operation](...args);
      requireEnabled();
      if (operation !== 'linkSession' && !result?.id) throw failure('bunny_space_outcome_unknown');
      return result;
    } catch (error) {
      // The service may already have committed when follow-up reads fail.
      // Only its explicit pre-write duplicate rejection is definitive.
      if (error?.code === 'WORKLINE_ALREADY_EXISTS' && error.status === 409) {
        requireEnabled();
        throw failure('bunny_space_conflict');
      }
      throw failure('bunny_space_outcome_unknown');
    } finally { writing = false; }
  }
  // A view selection is transient, not an assignment of the root session
  // to a Space. Resolve the current root inside Bunny's own serialization.
  function requestKey(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw failure('bunny_message_invalid');
    return value;
  }
  // A queue lookup must not change the selected Space.
  const keepView = Symbol('keepView');
  async function withMain(spaceId, run) {
    if (spaceId !== keepView && spaceId !== null) identifier(spaceId);
    if (typeof coordinator?.withMainSession !== 'function' || typeof coordinator.reportViewState !== 'function') {
      throw failure('bunny_main_unavailable');
    }
    open();
    let submitted = false;
    let missing = false;
    try {
      const result = await coordinator.withMainSession(async (sessionId) => {
        requireEnabled();
        if (typeof sessionId !== 'string' || !sessionId.trim()) throw failure('bunny_main_unavailable');
        let space;
        if (spaceId !== keepView && spaceId !== null) {
          const rows = await readWorklines(store.db);
          requireEnabled();
          space = rows.find(row => row.id === spaceId);
          if (!space) {
            missing = true;
            throw failure('bunny_space_missing');
          }
        }
        if (spaceId !== keepView) {
          coordinator.reportViewState(spaceId === null ? { panelOpen: false } : { panelOpen: false, spaceId });
        }
        requireEnabled();
        submitted = true;
        return run(sessionId, space);
      });
      requireEnabled();
      return result;
    } catch {
      if (submitted) throw failure('bunny_main_outcome_unknown');
      requireEnabled();
      throw failure(missing ? 'bunny_space_missing' : 'bunny_main_unavailable');
    }
  }
  async function queueRequest(clientRequestId, cancel) {
    requestKey(clientRequestId);
    if (typeof ingress?.findQueuedByClientRequestId !== 'function' ||
        (cancel && typeof ingress.cancelQueued !== 'function')) throw failure('bunny_main_unavailable');
    return withMain(keepView, async sessionId => {
      const matches = item => item?.sessionId === sessionId && item.agentName === 'bunny' &&
        item.clientRequestId === clientRequestId && item.source === 'api' &&
        typeof item.itemId === 'string' && item.itemId.trim().length > 0;
      const item = await ingress.findQueuedByClientRequestId(sessionId, clientRequestId);
      requireEnabled();
      // An absent queue item may already have started, failed or completed.
      if (item === undefined) return 'absent';
      if (!matches(item) || !['queued', 'claimed'].includes(item.status)) throw failure('bunny_main_outcome_unknown');
      if (!cancel || item.status === 'claimed') return item.status;
      const removed = await ingress.cancelQueued(sessionId, item.itemId);
      if (removed === undefined) return 'absent';
      if (removed === 'not_editable') return 'not_editable';
      if (!matches(removed) || removed.itemId !== item.itemId) throw failure('bunny_main_outcome_unknown');
      return 'cancelled';
    });
  }
  return Object.freeze({
    async history({ limit = 40, before } = {}) {
      if (typeof query?.listMessages !== 'function') throw failure('bunny_main_unavailable');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
          (before !== undefined && (typeof before !== 'string' || !before.trim() || before.length > 256))) {
        throw failure('bunny_history_invalid');
      }
      return withMain(keepView, async sessionId => {
        const page = await query.listMessages(sessionId, { limit, ...(before ? { before } : {}) });
        if (!Array.isArray(page?.messages) || page.messages.length > limit || typeof page.hasMore !== 'boolean' ||
            (page.hasMore && (typeof page.nextCursor !== 'string' || !page.nextCursor.trim() ||
              page.nextCursor === before || page.nextCursor.length > 256))) throw failure('bunny_history_invalid');
        // Display text only. Never export raw records, tool arguments, private
        // reasoning, attachment locations, or a session selected by the caller.
        // Time is the persisted row time when the query layer exposes it, or the
        // normalized display timestamp of that same row; untrusted values are
        // dropped so old rows without a reliable time render no timestamp.
        const messages = [];
        for (const row of page.messages) {
          if (!['user', 'assistant'].includes(row?.role) || row.kind || !row.text) continue;
          if (typeof row.msgId !== 'string' || !row.msgId.trim() || typeof row.text !== 'string') {
            throw failure('bunny_history_invalid');
          }
          const createdAtMs = historyTime(row);
          messages.push({ id: row.msgId, role: row.role, text: row.text,
            ...(createdAtMs !== undefined ? { createdAtMs } : {}) });
        }
        return { sessionId, messages, hasMore: page.hasMore, ...(page.hasMore ? { nextCursor: page.nextCursor } : {}) };
      });
    },
    queuedStatus(clientRequestId) { return queueRequest(clientRequestId, false); },
    cancelQueued(clientRequestId) { return queueRequest(clientRequestId, true); },
    async enterMain(spaceId = null) {
      return withMain(spaceId, sessionId => ({ sessionId, spaceId }));
    },

    // Submit while the coordinator holds the root generation. Return the
    // admission receipt immediately; completion must not block later turns.
    async submitText(spaceId, text, clientRequestId) {
      if (typeof ingress?.submit !== 'function') throw failure('bunny_main_unavailable');
      if (typeof text !== 'string' || !text.trim()) throw failure('bunny_message_invalid');
      requestKey(clientRequestId);
      return withMain(spaceId, async (sessionId, space) => {
        const release = textExecutor?.stage({ sessionId, space, text, requestId: clientRequestId, model: resolveModel() });
        try {
          const accepted = await ingress.submit({
            sessionId, source: 'api', message: { content: text }, allowQueue: true, clientRequestId,
          });
          const { turnId, mode, completion } = accepted;
          // Observe even a late rejection if the session is retired before
          // delivery. No upstream diagnostics or raw messages cross this seam.
          if (typeof completion?.then !== 'function') throw failure('bunny_main_outcome_unknown');
          let finished = false;
          const settled = Promise.resolve(completion).then(result => {
            requireEnabled();
            if (result?.turnId !== turnId || !['completed', 'failed', 'aborted'].includes(result.status)) {
              throw failure('bunny_main_outcome_unknown');
            }
            return { turnId, status: result.status };
          }).catch(() => { throw failure('bunny_main_outcome_unknown'); })
            .finally(() => { finished = true; release?.(); });
          settled.catch(() => {});
          if (!['started', 'queued'].includes(mode) || typeof turnId !== 'string' || !turnId.trim()) {
            throw failure('bunny_main_outcome_unknown');
          }
          // The pinned compatibility service stubs interruptTurn. Its abort
          // method forwards an exact turn ID. Never fall back to session-wide
          // abort, even when the queue has just handed off to the executor.
          let stopping;
          function stop() {
            if (stopping) return stopping;
            if (typeof ingress.abort !== 'function') return Promise.reject(failure('bunny_main_unavailable'));
            if (finished) return Promise.resolve('settled');
            stopping = withMain(keepView, async current => {
              if (current !== sessionId) return 'retired';
              if (finished) return 'settled';
              const result = await ingress.abort(sessionId, 'user_stop', turnId);
              // false can include an abort timeout. Only completion tells us
              // what finally happened. A queued item has its own cancel path.
              if (result !== true && result !== false) throw failure('bunny_main_outcome_unknown');
              return result ? 'accepted' : 'unconfirmed';
            }).finally(() => { stopping = undefined; });
            return stopping;
          }
          return Object.freeze({ sessionId, turnId, mode, completion: settled, stop });
        } catch (error) {
          release?.();
          throw error;
        }
      });
    },
    async createSpace(input) { return change('create', [fields(input, true)]); },
    async updateSpace(id, patch) { return change('update', [identifier(id), fields(patch, false)]); },
    async linkSession(id, sessionId) { return change('linkSession', [identifier(id), identifier(sessionId)]); },
    sessionSpace(sessionId) {
      const key = identifier(sessionId);
      open();
      if (typeof worklines?.sessionSpace !== 'function') throw failure('bunny_spaces_unavailable');
      let result;
      try { result = worklines.sessionSpace(key); }
      catch { throw failure('bunny_spaces_unavailable'); }
      requireEnabled();
      return result;
    },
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

// Mobile admits only Bunny's own primary conversation. Reset/adoption need
// separate backup and replacement authorities and are intentionally absent.
export function createBunnyRootAccess({ sessions, application }) {
  const agentName = 'bunny';
  if (typeof sessions?.list !== 'function' ||
      typeof application?.getRootSessionByAgent !== 'function') throw failure('bunny_main_unavailable');
  const valid = row => row?.agentName === agentName && row.runtime === 'pi-agent' &&
    row.sessionType === 'root' && row.sessionKind === 'conversation' && row.archived === false &&
    row.parentSessionId === null && typeof row.sessionId === 'string' && row.sessionId.trim().length > 0;
  function check(name) {
    if (name !== agentName) throw failure('bunny_main_unavailable');
  }
  return Object.freeze({
    async hasRoot(name) {
      check(name);
      const rows = await sessions.list({ agentName, runtime: 'pi-agent', sessionType: 'root',
        includeSessionKinds: ['conversation'], archived: false, includeHidden: true });
      return rows.some(valid);
    },
    async getRootSessionByAgent(name) {
      check(name);
      const root = await application.getRootSessionByAgent(agentName);
      if (!valid(root)) throw failure('bunny_main_unavailable');
      return { sessionId: root.sessionId };
    },
  });
}
