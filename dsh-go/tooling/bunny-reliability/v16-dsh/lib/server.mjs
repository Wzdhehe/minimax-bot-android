// SPDX-License-Identifier: AGPL-3.0-only
// Server-side offline model of the Bunny preview HTTP surface.
// The history projection and cursor validation call the REAL product module
// dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs loaded from --root.
// The remaining wiring (preview_messages meta read, steering history lookup,
// state/progress payload assembly) mirrors bunny-preview.mjs with documented
// line references and deterministic synthetic data. It is not the Android
// runtime and does not claim to be a byte-exact production payload.

export function createMetrics() {
  const ep = () => ({ requests: 0, requestBytes: 0, responseBytes: 0 });
  return {
    requests: 0,
    requestBytes: 0,
    responseBytes: 0,
    parses: 0,
    parseBytes: 0,
    byEndpoint: {
      state: ep(), progress: ep(), history: ep(), 'task/inbox': ep(), send: ep(),
    },
    client: {},
    server: {
      sessionHistoryCalls: 0,
      stateCalls: 0,
      progressCalls: 0,
      inboxCalls: 0,
      sendCalls: 0,
      dbQueries: 0,
      dbRowsRead: 0,
      hydrationRows: 0,
      metaReads: 0,
      metaParses: 0,
      metaExists: 0,
      steeringChecks: 0,
      steeringRows: 0,
      stateNonMessageBytesLast: 0,
    },
  };
}

const TOOL_CATALOG = Object.freeze(Array.from({ length: 14 }, (_, i) => ({
  name: ['read_file', 'write_file', 'edit_file', 'search_files', 'run_code', 'web_search', 'web_fetch', 'browser_status', 'notify', 'recall', 'notes', 'schedule', 'task', 'deliver_file'][i],
  description: 'Synthetic tool schema for V16 offline fixture. ' +
    'Models the fixed per-state catalog overhead; not copied from production or upstream. ' +
    'Parameter descriptions are intentionally repeated to approximate a realistic 6-12 KiB catalog.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative workspace path used by the synthetic fixture.' },
      query: { type: 'string', description: 'Search or lookup query for the synthetic fixture.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Optional bound.' },
      options: { type: 'object', properties: { timeoutMs: { type: 'integer' }, dryRun: { type: 'boolean' } } },
    },
    required: i % 2 === 0 ? ['path'] : ['query'],
    additionalProperties: false,
  },
})));

const MODELS = Object.freeze([
  { providerId: 'synthetic', providerName: 'Synthetic Provider', modelId: 'synthetic-main', name: 'Synthetic Main', apiFormat: 'anthropic-messages', efforts: ['low', 'medium', 'high'], contextWindow: 200000, maxTokens: 4096, enabled: true },
  { providerId: 'synthetic', providerName: 'Synthetic Provider', modelId: 'synthetic-fast', name: 'Synthetic Fast', apiFormat: 'openai-completions', efforts: ['low', 'medium'], contextWindow: 128000, maxTokens: 2048, enabled: true },
  { providerId: 'synthetic', providerName: 'Synthetic Provider', modelId: 'synthetic-vision', name: 'Synthetic Vision', apiFormat: 'openai-completions', efforts: ['medium', 'high'], contextWindow: 200000, maxTokens: 4096, enabled: true },
]);

export function createPreviewServer({ root, productModule, db, metrics, initialSession = 'acctA', log, cameras }) {
  const { createBunnyStoreSession } = productModule;
  if (typeof createBunnyStoreSession !== 'function') throw new Error('product module missing createBunnyStoreSession');
  const self = {
    db,
    metrics,
    currentSession: initialSession,
    running: false,
    turnId: 'turn-1',
    activeRead: false,
    progressValue: 0,
    widgetDraft: null,
    activity: null,
    projectCreated: false,
    terminal: null,
    reportTotal: 0,
    reportLatestAtMs: 0,
    overrideNextHistory: null,
    gateNextState: null,
    gateNextSend: null,
    failNextSend: false,
    lastStateEnvelope: null,
    steeringRequests: new Map(),
    stateBuiltCount: 0,
    log: log || [],
  };

  const stmtMeta = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const stmtSteerExists = db.prepare('SELECT 1 AS ok FROM steering WHERE session_id=? LIMIT 1');
  const stmtCount = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE session_id=?');
  const stmtOldestCheck = db.prepare('SELECT 1 AS ok FROM messages WHERE session_id=? AND seq < ? LIMIT 1');
  const stmtBefore = db.prepare('SELECT seq, msg_id, role, text, created_at_ms, kind FROM messages WHERE session_id=? AND seq < ? ORDER BY seq DESC LIMIT ?');
  const stmtLatest = db.prepare('SELECT seq, msg_id, role, text, created_at_ms, kind FROM messages WHERE session_id=? ORDER BY seq DESC LIMIT ?');

  function readMeta(id) {
    metrics.server.dbQueries++;
    metrics.server.metaReads++;
    const row = stmtMeta.get(id);
    metrics.server.metaParses++;
    if (row) metrics.server.metaExists++;
    return row ? JSON.parse(row.meta) : {};
  }

  function steeringHistory(ids) {
    const result = new Map();
    if (!ids.length) return result;
    metrics.server.dbQueries++;
    metrics.server.steeringChecks++;
    if (!stmtSteerExists.get(self.currentSession)) return result;
    for (let i = 0; i < ids.length; i += 256) {
      const page = ids.slice(i, i + 256);
      metrics.server.dbQueries++;
      const sql = 'SELECT message, request AS requestId, run AS id, body AS text, status FROM steering WHERE session_id=? AND message IN (' +
        page.map(() => '?').join(',') + ') AND status!=\'withdrawn\' ORDER BY rowid';
      const rows = db.prepare(sql).all(self.currentSession, ...page);
      for (const row of rows) {
        const key = row.message;
        if (!result.has(key)) result.set(key, []);
        result.get(key).push({ requestId: row.requestId, id: row.id, text: row.text, status: row.status });
        metrics.server.steeringRows++;
      }
    }
    return result;
  }

  const storeSession = createBunnyStoreSession({
    store: { open() {}, close() {}, db: {} },
    enabled: () => true,
    readWorklines: () => [],
    worklines: null,
    coordinator: {
      async withMainSession(run) {
        return await run(self.currentSession);
      },
      reportViewState() {},
    },
    query: {
      async listMessages(sessionId, options) {
        return await listMessages(sessionId, options || {});
      },
    },
    ingress: null,
    textExecutor: null,
    resolveModel: () => ({ modelId: 'synthetic-main' }),
  });

  async function listMessages(sessionId, options) {
    const limit = options.limit === undefined ? 40 : options.limit;
    const before = options.before;
    if (self.overrideNextHistory) {
      const fn = self.overrideNextHistory;
      self.overrideNextHistory = null;
      const custom = await fn({ sessionId, limit, before });
      metrics.server.dbQueries++;
      metrics.server.dbRowsRead += custom.messages.length;
      return custom;
    }
    let rows;
    metrics.server.dbQueries++;
    if (before !== undefined && before !== null) {
      const match = /^seq:([0-9]+)$/.exec(String(before));
      if (!match) throw new Error('invalid_cursor');
      const cut = Number(match[1]);
      rows = stmtBefore.all(sessionId, cut, limit).slice().reverse();
    } else {
      rows = stmtLatest.all(sessionId, limit).slice().reverse();
    }
    metrics.server.dbRowsRead += rows.length;
    let hasMore = false;
    if (rows.length) {
      const oldest = rows[0].seq;
      metrics.server.dbQueries++;
      hasMore = Boolean(stmtOldestCheck.get(sessionId, oldest));
      var nextCursor = hasMore ? 'seq:' + String(oldest) : undefined;
    }
    const messages = rows.map(row => {
      const item = {
        msgId: row.msg_id,
        role: row.role,
        text: row.text,
        raw: { private: 'synthetic-private', timestamp: row.created_at_ms },
        thinking: 'synthetic-hidden-reasoning',
      };
      if (Number.isSafeInteger(row.created_at_ms) && row.created_at_ms > 0) item.createdAtMs = row.created_at_ms;
      if (row.kind) item.kind = row.kind;
      return item;
    });
    const page = { messages, hasMore };
    if (hasMore) page.nextCursor = nextCursor;
    return page;
  }

  async function history(before) {
    metrics.server.sessionHistoryCalls++;
    const page = await storeSession.history({ limit: 30, before });
    const additions = steeringHistory(page.messages.filter(m => m.role === 'user').map(m => m.id));
    const messages = [];
    for (const row of page.messages) {
      metrics.server.hydrationRows++;
      const meta = readMeta(row.id);
      const value = Object.assign({}, row, meta);
      if (additions.has(row.id)) value.steering = additions.get(row.id);
      messages.push(value);
    }
    const out = { messages };
    if (page.nextCursor !== undefined) out.nextCursor = page.nextCursor;
    return out;
  }

  function active() {
    if (!self.running) return null;
    const value = {
      id: self.turnId,
      read: self.activeRead,
      activity: self.activity,
      widgetDraft: self.widgetDraft,
      progress: self.progressValue,
      projectCreated: Boolean(self.projectCreated),
    };
    if (self.canSteer && self.userId && !self.stopRequested) {
      value.sessionId = self.currentSession;
      value.canSteer = true;
    }
    return value;
  }

  function stateObject(historyValue) {
    const envelope = {
      preview: true,
      contextMetrics: { contextLimit: 200000, inputBudget: 180000, lastInputTokens: 1024 + historyValue.messages.length * 24, compacted: false },
      widgetsEnabled: false,
      models: MODELS,
      assistant: MODELS[0],
      task: MODELS[1],
      subagent: null,
      review: null,
      subagentUnavailable: true,
      reviewUnavailable: true,
      permission: 'default',
      tools: TOOL_CATALOG,
      messages: historyValue.messages,
      active: active(),
      terminal: self.terminal,
    };
    if (historyValue.nextCursor !== undefined) envelope.nextCursor = historyValue.nextCursor;
    return envelope;
  }

  async function state() {
    metrics.server.stateCalls++;
    self.stateBuiltCount++;
    const hist = await history(undefined);
    const value = stateObject(hist);
    // Record the fixed state envelope size (models/tools/permission/selection)
    // separately from message bytes, without affecting the response itself.
    self.lastStateEnvelope = {
      messages: hist.messages.length,
      nextCursor: hist.nextCursor,
      active: Boolean(active()),
    };
    const withoutMessages = Object.assign({}, value, { messages: [] });
    metrics.server.stateNonMessageBytesLast = Buffer.byteLength(JSON.stringify(withoutMessages), 'utf8');
    return value;
  }

  async function progress() {
    metrics.server.progressCalls++;
    const value = { active: active() };
    if (self.helpers && self.helpers.length) {
      value.helpers = self.helpers;
      value.sessionId = self.currentSession;
    }
    return value;
  }

  async function inbox() {
    metrics.server.inboxCalls++;
    return {
      mainSessionId: self.currentSession,
      active: Boolean(self.running) || Boolean(self.activeTasks),
      requests: [],
      reports: { total: self.reportTotal, latestAtMs: self.reportLatestAtMs, replies: 0 },
    };
  }

  async function send(body) {
    metrics.server.sendCalls++;
    if (self.failNextSend) {
      self.failNextSend = false;
      return { status: 409, value: { error: 'steering_changed' } };
    }
    if (body && body.steer) {
      const s = body.steer;
      if (s.sessionId !== self.currentSession || !self.running || s.id !== self.turnId) {
        return { status: 409, value: { error: 'steering_changed' } };
      }
      const key = s.sessionId + '|' + s.id + '|' + s.requestId;
      const prior = self.steeringRequests.get(key);
      const receipt = { id: s.id, sessionId: self.currentSession, requestId: s.requestId, accepted: true };
      if (prior && !s.withdraw) {
        return { status: 200, value: Object.assign({}, receipt, { status: prior.status, duplicate: true }) };
      }
      if (s.withdraw) {
        if (!prior || prior.status !== 'queued') return { status: 409, value: { error: 'steering_changed' } };
        prior.status = 'withdrawn';
        return { status: 200, value: Object.assign({}, receipt, { status: 'withdrawn' }) };
      }
      const status = self.steeringAcceptStatus || 'queued';
      self.steeringRequests.set(key, { status, text: body.text, id: s.id, requestId: s.requestId });
      return { status: 200, value: Object.assign({}, receipt, { status, preemptRequested: false }) };
    }
    return { status: 200, value: { ok: true } };
  }

  async function respond(action, body, options) {
    let status = 200;
    let value;
    if (action === 'state') {
      value = await state();
      let gate = null;
      if (self.gateNextState) {
        gate = self.gateNextState;
        self.gateNextState = null;
      }
      const text = JSON.stringify(value);
      if (gate) await gate.promise;
      return { status: 200, text, meta: { historyRows: value.messages.length } };
    }
    if (action === 'progress') value = await progress();
    else if (action === 'history') value = await history(body && body.before);
    else if (action === 'task/inbox') value = await inbox();
    else if (action === 'send') {
      const result = await send(body);
      status = result.status;
      value = result.value;
      const text = JSON.stringify(value);
      if (self.gateNextSend && status === 200) {
        const gate = self.gateNextSend;
        self.gateNextSend = null;
        await gate.promise;
      }
      return { status, text };
    } else throw new Error('unknown_action:' + action);
    return { status, text: JSON.stringify(value) };
  }

  function dbTotal(sessionId) {
    const row = stmtCount.get(sessionId || self.currentSession);
    return row ? Number(row.c) : 0;
  }

  function switchSession(sessionId) {
    self.currentSession = sessionId;
  }

  self.storeSession = storeSession;
  self.respond = respond;
  self.history = history;
  self.state = state;
  self.progress = progress;
  self.inbox = inbox;
  self.active = active;
  self.dbTotal = dbTotal;
  self.switchSession = switchSession;
  self.messageExists = (msgId, sessionId) => Boolean(self.db.prepare('SELECT 1 AS ok FROM messages WHERE session_id=? AND msg_id=?').get(sessionId || self.currentSession, msgId));
  return self;
}
