// SPDX-License-Identifier: AGPL-3.0-only
// V15 modes/matrix fixture. Loads product modules from --root; never mirrors
// product policy. Synthetic data only.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

export const MODEL = Object.freeze({
  providerId: 'p', modelId: 'm', apiFormat: 'openai-completions',
  efforts: [], contextWindow: 200000, maxTokens: 1000,
});

export function load(root, rel) {
  return import(pathToFileURL(join(root, rel)).href);
}

export function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

export function sha256File(root, rel) {
  try {
    return execFileSync('sha256sum', [join(root, rel)], { encoding: 'utf8' }).trim().split(/\s+/)[0];
  } catch { return null; }
}

export function testDb(DatabaseSync) {
  const raw = new DatabaseSync(':memory:');
  return {
    raw,
    exec: sql => raw.exec(sql),
    prepare(sql) {
      const stmt = raw.prepare(sql);
      return {
        run: (...args) => stmt.run(...args),
        get: (...args) => stmt.get(...args),
        all: (...args) => stmt.all(...args),
      };
    },
    transaction(fn) {
      return (...args) => {
        raw.exec('BEGIN');
        try { const result = fn(...args); raw.exec('COMMIT'); return result; }
        catch (error) { raw.exec('ROLLBACK'); throw error; }
      };
    },
  };
}

export function toolEvents(name, args, id = 'tool_1') {
  return [{ choices: [{ delta: { tool_calls: [{ id, index: 0, function: { name, arguments: JSON.stringify(args) } }] } }] }];
}

export function textEvents(text = 'done') {
  return [{ choices: [{ delta: { content: text } }] }];
}

export function scriptedClient(steps, hooks = {}) {
  const calls = { requests: [], web: [] };
  const client = {
    calls,
    async stream(args) {
      const { request, onEvent, web } = args;
      if (web !== undefined) {
        calls.web.push(web?.browser ? { browser: web.browser, session: web.session } : { keys: Object.keys(web || {}) });
        if (hooks.onWeb) {
          const custom = hooks.onWeb(web, args);
          if (custom !== undefined) { for (const event of custom) onEvent(event); return; }
        }
        if (web?.browser) {
          onEvent({ web: { browser: true, ok: true, ...(web.browser === 'inspect' ? { text: 'synthetic' } : {}) } });
          return;
        }
        if (typeof web?.url === 'string') {
          onEvent({ web: { untrusted: true, source: 'https://example.com/', content: 'synthetic page', contentType: 'text/plain', truncated: false } });
          return;
        }
        if (typeof web?.query === 'string') {
          onEvent({ web: { untrusted: true, source: 'https://example.com/', organic: [{ title: 'synthetic', url: 'https://example.com/', snippet: 'synthetic' }] } });
          return;
        }
        if (web?.searchStatus) {
          onEvent({ web: { untrusted: true, host: 'search.example.test', version: 'a'.repeat(64) } });
          return;
        }
        onEvent({ web: { ok: true } });
        return;
      }
      calls.requests.push({ tools: request?.tools?.map(t => t.name) ?? [] });
      const events = steps.shift();
      if (!events) throw Error('missing_scripted_response');
      for (const event of events) onEvent(event);
    },
  };
  return client;
}

export function freshStore(ctx) {
  const { createDeliverableStore, testDb } = ctx;
  const db = testDb();
  const store = createDeliverableStore({ db });
  const existing = store.deliver({ name: 'existing.txt', folder: '', content: 'old synthetic' });
  const other = store.deliver({ name: 'item.txt', folder: 'work', content: 'item synthetic' });
  return { db, store, existing, other };
}

// Real chiefLinks/createChief world for takes_over; other assignment mutations
// need only the real createChief validator with a task snapshot.
export async function chiefWorld(ctx, kind) {
  const { DatabaseSync, testDb, MODULES } = ctx;
  const { chiefLinks } = MODULES;
  const { createChief } = MODULES;
  const { autonomy } = MODULES;
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE bunny_chief_groups(owner,session,dispatch,project,PRIMARY KEY(owner,session)); INSERT INTO bunny_chief_groups VALUES('root','a','g','p'),('root','b','g','p'),('root','x','g','q'); CREATE TABLE bunny_assignment_creates(caller_session_id,request_id,session_id);");
  const tasks = {};
  for (const sessionId of ['a', 'b', 'x']) {
    tasks[sessionId] = {
      sessionId, title: sessionId, state: kind === 'takes_over' ? 'failed' : kind === 'review_of' ? 'completed' : 'running',
      turnId: 'turn-syn', updatedAtMs: 1, interruptVersion: 'running:turn-syn:1',
      assignment: { assignerSessionId: 'root', goal: 'synthetic goal', userWords: 'synthetic', doneWhen: ['synthetic check'] },
    };
  }
  const scope = id => ({ a: 'p', b: 'p', x: 'q', child: 'p' })[id];
  const calls = { admitted: [], steps: [] };
  const repo = {
    get: async id => tasks[id]?.assignment,
    close: async (id, c) => { tasks[id].assignment.completion = c; return tasks[id].assignment; },
  };
  const links = chiefLinks({
    db, main: 'root', scope, read: async id => tasks[id], repo,
    selected: async () => MODEL, kick() { calls.steps.push('kick'); },
    async admit(args) {
      calls.admitted.push(args);
      tasks.child = { assignment: { requestId: args.key, pendingStart: { content: args.goal }, assignerSessionId: 'root' } };
      return { status: 'accepted', sessionId: 'child' };
    },
    async finish(old, version, child, valid) {
      if (!valid() || tasks[old].state !== 'failed') throw Error('version_conflict');
      await repo.close(old, { state: 'taken_over', successorSessionId: child });
    },
  });
  const plans = autonomy({
    db, scope, main: 'root', settings: () => ({ auto_wake: true, auto_review: true }),
    events: { latestSeq: () => 1 },
  });
  const chief = createChief({
    tasks: { getTask: async id => tasks[id] },
    links, plans, check() {},
    inScope: id => scope(id) === 'p',
    async review(t, verification) {
      if (kind !== 'review_of') return null;
      if (t.state !== 'completed') return null;
      return {
        revision: 'rev-syn', requestReview: true, reportKey: 'report-syn', gate: 'pass',
        reviewer: ['p/m'], current: () => true,
      };
    },
  });
  return { chief, calls, tasks, links, plans };
}

export async function makeControllerHarness(ctx, options = {}) {
  const { DatabaseSync, MODULES } = ctx;
  const { createPermissionStore, createPreviewSendController, createPreviewAskStore, permissionDigest, PERMISSION_TTL_MS } = MODULES;
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  const read = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const write = db.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)');
  const time = { now: options.clock ?? 1_800_000_000_000 };
  const permissions = createPermissionStore({ db, now: () => time.now });
  const askStore = createPreviewAskStore({
    read: id => read.get(id)?.meta,
    write: (id, json) => write.run(id, json),
    now: () => time.now,
  });
  const state = { mode: options.mode ?? 'default', submissions: [], runs: [], sourceSession: options.sourceSession ?? 's1' };
  const controller = createPreviewSendController({
    now: () => time.now,
    meta: askStore.meta,
    patch: askStore.patch,
    selection: async () => MODEL,
    permissionMode: () => state.mode,
    attachments: { get: () => { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => ({ kind: 'main', sessionId: state.sourceSession }),
    submitText: async (text, id) => {
      state.submissions.push({ text, id });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart(run) { state.runs.push(run); },
    onFinish() {},
    createId: () => 'run-' + (state.runs.length + 1),
  });
  const permissionCardFor = ({ requestId = 'perm_' + '1'.repeat(8) + '-2222-3333-4444-555555555555', action = 'move_deliverable', params = { id: 'f1', folder: 'work' }, source = { kind: 'main', sessionId: 's1' }, risk = 'normal', targetVersion = null } = {}) => {
    const createdAt = time.now;
    const expiresAt = createdAt + PERMISSION_TTL_MS;
    return {
      schemaVersion: 1, requestId, action, params, risk,
      digest: permissionDigest(action, params), targetVersion, createdAt, expiresAt, source,
    };
  };
  const askFor = permission => ({
    steps: [{ question: '合成许可请求', multiple: false, options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }] }],
    createdAt: permission.createdAt, expiresAt: permission.expiresAt, status: 'pending', permission,
  });
  const seed = (id, permission, meta = {}) => {
    const ask = askFor(permission);
    permissions.create({ messageId: id, permission, nowMs: time.now });
    write.run(id, JSON.stringify({ ask: { ...ask, ...meta } }));
    return ask;
  };
  const decision = (permission, value = 'allow') => ({
    schemaVersion: 1, requestId: permission.requestId, decision: value,
    digest: permission.digest, targetVersion: permission.targetVersion,
  });
  const readAsk = id => JSON.parse(read.get(id)?.meta ?? '{}').ask;
  return { db, time, permissions, askStore, state, controller, permissionCardFor, seed, decision, readAsk };
}
