// SPDX-License-Identifier: AGPL-3.0-only
// In-memory port of the message repository calls used by bunny-text-executor.mjs.
// It is a test double for the official runtime repository; every write is logged
// so steering attribution and duplicate bubbles can be counted deterministically.
export function createMessageStore({sessionId, now = () => 0}) {
  const rows = [];
  const byId = new Map();
  const events = [];
  let seq = 0;
  let upserts = 0;
  const hooks = {onUpsert: null};

  function snapshot(row) {
    return {
      seq: row.seq, sessionId: row.sessionId, turnId: row.turnId, msgId: row.msgId,
      role: row.role, text: row.text, kind: row.kind ?? null,
      bunnyTurn: row.bunnyTurn ?? null, bunnySpace: row.bunnySpace ?? null,
      source: row.source ?? null, meta: row.meta ? {...row.meta} : null,
    };
  }
  function officialRow(row) {
    return {
      msg_id: row.msgId, role: row.role, msg_content: row.text,
      ...(row.kind ? {kind: row.kind} : {}),
      ...(row.bunnyTurn !== null ? {bunnyTurn: row.bunnyTurn} : {}),
      bunnySpace: row.bunnySpace ?? null,
      ...(row.createdAtMs !== undefined ? {createdAtMs: row.createdAtMs} : {}),
    };
  }
  return {
    sessionId, hooks, events,
    rows() { return rows.map(snapshot); },
    get upserts() { return upserts; },
    async list(sid, {limit = 100, before} = {}) {
      if (sid !== sessionId) return {messages: [], hasMore: false};
      const all = rows.filter(row => before === undefined || row.seq < before);
      const batch = all.slice(-limit);
      const hasMore = all.length > batch.length;
      return {
        messages: batch.map(officialRow),
        hasMore,
        ...(hasMore ? {nextCursor: String(batch[0].seq)} : {}),
      };
    },
    async commitUserMessage({sessionId: sid, turnId, source, message}) {
      if (sid !== sessionId) throw Error('invalid_session');
      if (!message || typeof message.msg_id !== 'string' || !message.msg_id) throw Error('invalid_message');
      if (byId.has(message.msg_id)) return {created: false, msgId: message.msg_id};
      const row = {
        seq: ++seq, sessionId: sid, turnId: turnId ?? message.bunnyTurn ?? null,
        msgId: message.msg_id, role: 'user', text: String(message.msg_content ?? ''),
        kind: message.kind ?? null, bunnyTurn: message.bunnyTurn ?? turnId ?? null,
        bunnySpace: message.bunnySpace ?? null, source: source ?? 'api',
        createdAtMs: now(),
      };
      rows.push(row); byId.set(row.msgId, row);
      events.push({at: now(), type: 'commitUserMessage', msgId: row.msgId, turnId: row.turnId, text: row.text});
      return {created: true, msgId: row.msgId};
    },
    async upsert({sessionId: sid, turnId, message}, {signal} = {}) {
      if (sid !== sessionId) throw Error('invalid_session');
      if (signal?.aborted) throw Error('aborted');
      if (!message || typeof message.msg_id !== 'string' || !message.msg_id) throw Error('invalid_message');
      const existing = byId.get(message.msg_id);
      const row = existing ?? {
        seq: ++seq, sessionId: sid, turnId: turnId ?? message.bunnyTurn ?? null,
        msgId: message.msg_id, role: message.role ?? 'assistant', text: '',
        kind: message.kind ?? null, bunnyTurn: message.bunnyTurn ?? turnId ?? null,
        bunnySpace: message.bunnySpace ?? null, source: message.role === 'assistant' ? 'executor' : 'report',
        createdAtMs: now(),
      };
      if (existing && existing.text === message.msg_content && existing.turnId === (turnId ?? message.bunnyTurn ?? null)) {
        events.push({at: now(), type: 'upsert_same', msgId: row.msgId, turnId: row.turnId, text: row.text});
        upserts += 1;
        await hooks.onUpsert?.(snapshot(row), {same: true});
        return snapshot(row);
      }
      if (existing) {
        events.push({at: now(), type: 'upsert_replace', msgId: row.msgId, from: row.text, to: message.msg_content});
        row.text = String(message.msg_content ?? '');
        row.turnId = turnId ?? message.bunnyTurn ?? row.turnId;
        row.bunnyTurn = message.bunnyTurn ?? row.turnId;
        row.role = message.role ?? row.role;
      } else {
        row.text = String(message.msg_content ?? '');
        rows.push(row); byId.set(row.msgId, row);
      }
      upserts += 1;
      events.push({at: now(), type: 'upsert', msgId: row.msgId, turnId: row.turnId, role: row.role, text: row.text});
      await hooks.onUpsert?.(snapshot(row), {same: false});
      return snapshot(row);
    },
    setMeta(msgId, meta) {
      const row = byId.get(msgId);
      if (row) row.meta = {...(row.meta ?? {}), ...meta};
    },
  };
}

// Routes the executor repository calls by session id. Each session still has
// its own exact row table so cross-session steering cannot see another turn.
export function createMessageHub({sessionIds, now = () => 0}) {
  const stores = new Map(sessionIds.map(id => [id, createMessageStore({sessionId: id, now})]));
  function storeOf(sessionId) {
    const store = stores.get(sessionId);
    if (!store) throw Error('invalid_session');
    return store;
  }
  return {
    stores,
    store(sessionId) { return stores.get(sessionId); },
    async list(sessionId, options) { return storeOf(sessionId).list(sessionId, options); },
    async commitUserMessage(input) {
      const store = storeOf(input.sessionId);
      return store.commitUserMessage(input);
    },
    async upsert(input, options) {
      const store = storeOf(input.sessionId);
      return store.upsert(input, options);
    },
  };
}
