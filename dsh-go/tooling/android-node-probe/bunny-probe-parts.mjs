// SPDX-License-Identifier: AGPL-3.0-only
// Probe only. Synthetic main schema and Agent pointer, no user profiles.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createBunnyRootAccess } from '../../runtime/minimax-bot-host/bunny-store-session.mjs';

export function probeSchema(api, main) {
  for (const table of [api.sessionLocks, api.turnIngress, api.turnIngressSequences, api.turnIngressClientRequests,
    api.queueItems, api.queuePauses, api.queueRowMigrations, api.projects, api.sessions, api.sessionAgentState, api.sessionFtsKeys, api.sessionSideChats, api.legacyMessages, api.messageRowMigrations, api.messageRows, api.sessionAssets, api.sessionAssetIndexState, api.tokenUsage]) {
    const { name, columns } = api.getTableConfig(table);
    main.rawDb.exec('CREATE TABLE "' + name + '" (' + columns.map(c => '"' + c.name + '" ' + c.getSQLType() + (c.primary ? ' PRIMARY KEY' : '')).join(',') + ')');
  }
  main.rawDb.exec(`
    CREATE UNIQUE INDEX message_identity ON local_runtime_message_rows(session_id,msg_id);
    CREATE UNIQUE INDEX ingress_clients ON local_runtime_turn_ingress_client_requests(session_id, client_request_id);
    CREATE UNIQUE INDEX ingress_claim ON local_runtime_turn_ingress(claim_id) WHERE claim_id IS NOT NULL;
    CREATE UNIQUE INDEX ingress_request ON local_runtime_turn_ingress(session_id, client_request_id) WHERE client_request_id IS NOT NULL;
    CREATE UNIQUE INDEX ingress_seq ON local_runtime_turn_ingress(accepted_sequence) WHERE accepted_sequence IS NOT NULL;
    CREATE UNIQUE INDEX seq_turn ON local_runtime_turn_ingress_sequences(turn_id);
    CREATE UNIQUE INDEX local_runtime_queue_items_session_item
    ON local_runtime_queue_items(session_id, item_id)`);
  main.rawDb.exec(`CREATE VIRTUAL TABLE local_runtime_sessions_fts USING fts5(
    session_id UNINDEXED, session_id_terms, agent_name_terms, title_terms, workspace_dir_terms,
    purpose_terms, status_terms, session_type_terms)`);
}

export function probeRoot(api, main, dataDir, store, sessions, created, pointer) {
  const agents = {
    async getDefaults(name) { assert.equal(name, 'bunny'); return {}; },
    async get(name) { return { agentName: name, rootSessionId: pointer.id }; },
    async setRootSession(name, id) { assert.equal(name, 'bunny'); pointer.id = id; return true; },
    async requireBuiltin(name) { assert.equal(name, 'bunny'); },
  };
  const creation = new api.SessionRecordService({
    agents, sessions, sessionDefaultWorkspaceDir: id => join(dataDir, 'workspace', id),
    resolveRequestedModel: model => model,
    metadata: { create: input => sessions.create({ ...input, runtime: 'pi-agent' }) },
    agentSurfaces: { hidesRootSessions: () => true },
    facts: { handle: fact => created.push(fact) },
  });
  const invariant = new api.RootSessionInvariantService({ agents, sessions, creation });
  const application = new api.SessionRootApplication({ invariant });
  const roots = createBunnyRootAccess({ sessions, application });
  const coordinator = api.initializeBunny({ dataDir, bunnyDb: store.db, agents, roots });
  const messages = api.createMessageRepository({ db: main.db, sourceProjectionEnabled: false });
  return { roots, coordinator, messages, creation, created };
}

export function probeQueue(api, main, sessions) {
  const db = main.db;
  const completions = api.createQueuedTurnCompletionRegistry();
  const facts = { handle: events => completions.handleFacts(events) };
  const repository = api.createQueueRepository({ db });
  const queue = new api.CommittedQueueService({
    queue: new api.QueueService({ sessions, store: repository }), facts,
  });
  const acceptance = api.createTurnRepository({
    db, priorityFence: api.createQueueTurnAdmissionPriorityFence({ facts }),
    // No competing process owns these eight private probe descriptors.
    isLeaseOwnerAlive: () => false,
    sessionAdmission: { rejectionInTransaction(tx, { sessionId }) {
      const row = tx.select().from(api.sessions).all().find(s => s.sessionId === sessionId);
      if (row?.agentName !== 'bunny' || row.sessionKind !== 'conversation') return 'invalid-session';
      if (row.sessionType === 'root') return;
      if (row.sessionType === 'branch' && row.visibility === 'hidden' && api.parseBunnyAssignmentPurpose(row.purpose)) return;
      return 'invalid-session';
    } },
  });
  const capability = api.createQueueDispatchCapability({ repository, acceptance, facts });
  return { completions, queue, acceptance, capability };
}

/** Attaches the persisted row column `created_at_ms` to compatibility history
 * messages without narrowing the official message query contract. */
export function attachMessageTimes(rawDb, sessionId, page) {
  if (!rawDb || typeof rawDb.prepare !== 'function' || !page || !Array.isArray(page.messages) ||
      typeof sessionId !== 'string' || !sessionId) return page;
  const ids = [];
  for (const message of page.messages) {
    const id = message?.msgId;
    if (typeof id === 'string' && id && id.length <= 256 && !ids.includes(id)) ids.push(id);
  }
  if (!ids.length || ids.length > 200) return page;
  const times = new Map();
  try {
    const statement = rawDb.prepare('SELECT msg_id, created_at_ms FROM local_runtime_message_rows ' +
      'WHERE session_id = ? AND msg_id IN (' + ids.map(() => '?').join(',') + ')');
    const rows = statement.all ? statement.all(sessionId, ...ids) : statement(sessionId, ...ids);
    for (const row of rows ?? []) {
      const id = row?.msg_id, time = row?.created_at_ms;
      if (typeof id === 'string' && Number.isSafeInteger(time) && time > 0 && time <= 8640000000000000) {
        times.set(id, time);
      }
    }
  } catch {
    return page;
  }
  if (!times.size) return page;
  return { ...page, messages: page.messages.map(message => {
    const time = typeof message?.msgId === 'string' ? times.get(message.msgId) : undefined;
    return time === undefined ? message : { ...message, createdAtMs: time };
  }) };
}

export function probeIngress(api, sessions, messages, dispatch, rawDb = null) {
  const { turns, queue } = dispatch;
  const submission = api.createV1CompatibleTurnSubmission({
    turns, attachmentMaterializer: { async materialize({ message }) {
      assert.deepEqual(Object.keys(message), ['content']);
      return { message, async discardCreated() {} };
    } },
  });
  const { ingress, query } = new api.V1ConversationCompatibilityService({
    submission, turns: { abort: dispatch.abort }, sessions: { repository: sessions, queue,
      messages: { repository: messages, query: { list: ({ sessionId, ...options }) => messages.list(sessionId, options) } } },
  });
  if (!rawDb) return { ingress, query };
  const listMessages = query.listMessages;
  return { ingress, query: { ...query,
    listMessages: async (sessionId, options) => attachMessageTimes(rawDb, sessionId, await listMessages(sessionId, options)) } };
}
