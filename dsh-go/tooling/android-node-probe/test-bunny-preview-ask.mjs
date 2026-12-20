// SPDX-License-Identifier: AGPL-3.0-only
// P2a/P2b server-side regression checks: expired, skipped or unstructured
// permission cards cannot start a run or change deliverables; normal Ask can
// still be answered late and permission cards require an exact structured
// decision bound to the persisted request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  ASK_TIMEOUT_MS,
  createPreviewAskStore,
  createPreviewSendController,
  skipPreviewAsk,
} from './bunny-preview.mjs';
import { coordinate, permissionDigest, PERMISSION_TTL_MS } from './bunny-actions.mjs';
import { createPermissionStore } from './bunny-permissions.mjs';

const base = 1_800_000_000_000;
const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000 };

function textEvents(value) {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

function scriptedClient(steps) {
  const client = {
    async stream({ onEvent }) {
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
  return client;
}

function targetStore(initial) {
  const rows = new Map(Object.entries(initial).map(([id, row]) => [id, { ...row }]));
  const calls = [];
  return {
    rows,
    calls,
    get(id) { const row = rows.get(id); return row ? { ...row } : null; },
    list() { return { folders: [], files: [...rows.values()].map(row => ({ ...row })) }; },
    moveFile({ id, folder }) {
      calls.push(['moveFile', { id, folder }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      row.folder = folder ?? '';
      row.version += 1;
      return { ...row };
    },
    renameFile({ id, name }) {
      calls.push(['renameFile', { id, name }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      row.name = name;
      row.version += 1;
      return { ...row };
    },
    deleteFile({ id }) {
      calls.push(['deleteFile', { id }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      rows.delete(id);
      row.version += 1;
      return { ...row };
    },
    read() { throw Error('unexpected_read'); },
    deliver() { throw Error('unexpected_deliver'); },
    renameFolder() { throw Error('unexpected_rename_folder'); },
    moveFolder() { throw Error('unexpected_move_folder'); },
    deleteFolder() { throw Error('unexpected_delete_folder'); },
  };
}

function permissionAsk(createdAt, { requestId = 'perm_' + randomUUID(), action = 'move_deliverable', params = { id: 'f1', folder: 'Trash' }, source = { kind: 'main', sessionId: 's1' } } = {}) {
  const expiresAt = createdAt + PERMISSION_TTL_MS;
  return {
    steps: [{
      question: 'Bunny 请求将文件「joke.txt」移动到「Trash」。是否允许？',
      multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt,
    expiresAt,
    status: 'pending',
    permission: {
      schemaVersion: 1,
      requestId,
      action,
      params,
      risk: 'high',
      digest: permissionDigest(action, params),
      targetVersion: null,
      createdAt,
      expiresAt,
      source,
    },
  };
}

function decisionBody(askId, ask, decision = 'allow', text) {
  const permission = ask.permission;
  return {
    text: text ?? (decision === 'allow' ? '允许' : '拒绝'),
    askId,
    permission: {
      schemaVersion: 1,
      requestId: permission.requestId,
      decision,
      digest: permission.digest,
      targetVersion: permission.targetVersion,
    },
  };
}

function normalAsk(createdAt, status = 'pending') {
  return {
    steps: [{
      question: 'Which?',
      multiple: false,
      options: [{ label: 'One', description: '' }],
    }],
    createdAt,
    status,
  };
}

function makeHarness({ clock = base, selection, sourceSession = 's1' } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  const read = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const write = db.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)');
  const time = { now: clock };
  const permissions = createPermissionStore({ db, now: () => time.now });
  const askStore = createPreviewAskStore({
    read: id => read.get(id)?.meta,
    write: (id, json) => write.run(id, json),
    now: () => time.now,
  });
  const seed = (id, ask, { register = true } = {}) => {
    if (register && ask?.permission?.requestId) {
      permissions.create({ messageId: id, permission: ask.permission, nowMs: time.now });
    }
    write.run(id, JSON.stringify({ ask: { ...ask } }));
  };
  const readAsk = id => JSON.parse(read.get(id)?.meta ?? '{}').ask;
  const submissions = [];
  const runs = [];
  const controller = createPreviewSendController({
    now: () => time.now,
    meta: askStore.meta,
    patch: askStore.patch,
    selection: selection ?? (async () => model),
    permissionMode: () => 'default',
    attachments: { get: () => { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => sourceSession ? { kind: 'main', sessionId: sourceSession } : null,
    submitText: async (text, id) => {
      submissions.push({ text, id });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart(run) { runs.push(run); },
    onFinish() {},
    createId: () => 'run-' + (runs.length + 1),
  });
  return { db, time, askStore, permissions, seed, readAsk, submissions, runs, controller };
}

function initialTarget() {
  return { f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 4, type: 'doc', version: 1, content: 'old' } };
}

{
  const h = makeHarness();
  const store = targetStore(initialTarget());
  const ask = permissionAsk(base);
  h.seed('m1', ask);
  h.time.now = base + ASK_TIMEOUT_MS - 1;
  const result = await h.controller(decisionBody('m1', ask));
  assert.equal(result.id, 'run-1');
  assert.equal(h.submissions.length, 1);
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].permission.allow, true);
  assert.deepEqual(h.runs[0].permission.params, { id: 'f1', folder: 'Trash' });
  const record = h.permissions.get(ask.permission.requestId);
  assert.equal(record.status, 'claimed');
  assert.equal(record.decision, 'allow');
  const answered = h.readAsk('m1');
  assert.equal(answered.status, 'answered');
  assert.equal(answered.answer, '允许');
  assert.ok(Number.isFinite(answered.answeredAt));
  const input = [{ role: 'user', content: '允许' }];
  const segments = await coordinate(h.runs[0], { client: scriptedClient([textEvents('已移动')]), input, check() {}, files: { store } }, () => {});
  assert.deepEqual(segments, ['已移动']);
  assert.equal(store.calls.length, 1);
  assert.equal(store.rows.get('f1').folder, 'Trash');
  assert.equal(store.rows.get('f1').version, 2);
}

{
  const h = makeHarness();
  const store = targetStore(initialTarget());
  const ask = permissionAsk(base);
  h.seed('m2', ask);
  h.time.now = base + 1000;
  await h.controller(decisionBody('m2', ask, 'deny'));
  assert.equal(h.submissions.length, 1);
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].permission.allow, false);
  const record = h.permissions.get(ask.permission.requestId);
  assert.equal(record.status, 'completed');
  assert.equal(record.outcome, 'denied');
  const input = [{ role: 'user', content: '拒绝' }];
  const segments = await coordinate(h.runs[0], { client: scriptedClient([textEvents('已取消')]), input, check() {}, files: { store } }, () => {});
  assert.deepEqual(segments, ['已取消']);
  assert.equal(store.calls.length, 0);
  assert.equal(store.rows.get('f1').version, 1);
  assert.equal(store.rows.get('f1').folder, '');
  assert.match(JSON.stringify(h.runs[0].permissionOutcome), /permission_denied/);
  assert.equal(h.readAsk('m2').status, 'answered');
  assert.equal(h.readAsk('m2').answer, '拒绝');
}

{
  const h = makeHarness();
  const store = targetStore(initialTarget());
  const ask = permissionAsk(base);
  h.seed('m3', ask);
  h.time.now = base + 5000;
  assert.deepEqual(skipPreviewAsk({
    askId: 'm3', meta: h.askStore.meta, patch: h.askStore.patch,
    now: () => h.time.now, timeoutMs: ASK_TIMEOUT_MS,
  }), {});
  assert.equal(h.readAsk('m3').status, 'skipped');
  assert.equal(h.readAsk('m3').skippedAt, base + 5000);
  await assert.rejects(() => h.controller(decisionBody('m3', ask)), /permission_closed/);
  assert.equal(h.submissions.length, 0);
  assert.equal(h.runs.length, 0);
  assert.equal(store.calls.length, 0);
  assert.equal(store.rows.get('f1').version, 1);
  assert.equal(h.readAsk('m3').status, 'skipped');
  assert.equal(h.permissions.get(ask.permission.requestId).status, 'pending');
}

for (const offset of [ASK_TIMEOUT_MS, ASK_TIMEOUT_MS + 1]) {
  const h = makeHarness();
  const store = targetStore(initialTarget());
  const ask = permissionAsk(base);
  h.seed('m4', ask);
  h.time.now = base + offset;
  await assert.rejects(() => h.controller(decisionBody('m4', ask)), /permission_expired/);
  assert.equal(h.submissions.length, 0);
  assert.equal(h.runs.length, 0);
  assert.equal(store.calls.length, 0);
  const stored = h.readAsk('m4');
  assert.equal(stored.status, 'skipped');
  assert.equal(stored.skippedAt, base + ASK_TIMEOUT_MS);
  assert.equal(stored.answer, undefined);
}

{
  const rejected = [
    ['answered', { ...permissionAsk(base), status: 'answered', answer: '允许', answeredAt: base + 1 }],
    ['invalid-time', { ...permissionAsk(base), createdAt: 'not-a-number', permission: { ...permissionAsk(base).permission, createdAt: 'not-a-number', expiresAt: 'not-a-number' } }],
    ['negative-time', { ...permissionAsk(-1) }],
    ['unknown-status', { ...permissionAsk(base), status: 'waiting' }],
    ['malformed-permission', { ...permissionAsk(base), permission: {} }],
    ['array-params', { ...permissionAsk(base), permission: { ...permissionAsk(base).permission, params: [] } }],
  ];
  for (const [name, ask] of rejected) {
    const h = makeHarness();
    h.seed(name, ask, { register: false });
    const body = ask.permission?.requestId ? decisionBody(name, ask) : { text: '允许', askId: name };
    await assert.rejects(() => h.controller(body), Error, name);
    assert.equal(h.submissions.length, 0, name);
    assert.equal(h.runs.length, 0, name);
  }
  const h = makeHarness();
  await assert.rejects(() => h.controller({ text: '允许', askId: 'missing' }));
  assert.equal(h.submissions.length, 0);
}

{
  const h = makeHarness();
  const store = targetStore(initialTarget());
  const ask = permissionAsk(base);
  h.seed('m5', ask);
  h.time.now = base + 1000;
  const body = decisionBody('m5', ask);
  const results = await Promise.allSettled([
    h.controller(body),
    h.controller(body),
    h.controller(body),
  ]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.filter(row => row.status === 'rejected').length, 2);
  assert.equal(h.submissions.length, 1);
  assert.equal(h.runs.length, 1);
  await coordinate(h.runs[0], { client: scriptedClient([textEvents('完成')]), input: [{ role: 'user', content: '允许' }], check() {}, files: { store } }, () => {});
  assert.equal(store.calls.length, 1);
  assert.equal(store.rows.get('f1').version, 2);
  await assert.rejects(() => h.controller(body), /permission_closed/);
  assert.equal(h.submissions.length, 1);
  assert.equal(h.readAsk('m5').status, 'answered');
}

{
  const h = makeHarness();
  const store = targetStore(initialTarget());
  h.seed('n1', normalAsk(base));
  h.time.now = base + ASK_TIMEOUT_MS;
  await h.controller({ text: 'One', askId: 'n1' });
  assert.equal(h.submissions.length, 1);
  assert.equal(h.submissions[0].text, 'One');
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].permission, undefined);
  const ask = h.readAsk('n1');
  assert.equal(ask.status, 'answered');
  assert.equal(ask.answer, 'One');
  assert.equal(ask.skippedAt, base + ASK_TIMEOUT_MS);
  assert.ok(Number.isFinite(ask.answeredAt));
  await coordinate(h.runs[0], { client: scriptedClient([textEvents('answered')]), input: [{ role: 'user', content: 'One' }], check() {}, files: { store } }, () => {});
  assert.equal(store.calls.length, 0);

  const skipHarness = makeHarness();
  skipHarness.seed('n2', normalAsk(base));
  skipHarness.time.now = base + 5000;
  skipPreviewAsk({
    askId: 'n2', meta: skipHarness.askStore.meta, patch: skipHarness.askStore.patch,
    now: () => skipHarness.time.now, timeoutMs: ASK_TIMEOUT_MS,
  });
  assert.equal(skipHarness.readAsk('n2').status, 'skipped');
  skipHarness.time.now = base + 60000;
  await skipHarness.controller({ text: 'One', askId: 'n2' });
  assert.equal(skipHarness.submissions.length, 1);
  assert.equal(skipHarness.runs[0].permission, undefined);
  assert.equal(skipHarness.readAsk('n2').status, 'answered');
}

{
  const h = makeHarness();
  h.seed('n4', normalAsk(base));
  h.time.now = base + 1000;
  const body = { text: 'One', askId: 'n4' };
  const results = await Promise.allSettled([
    h.controller(body),
    h.controller(body),
    h.controller(body),
  ]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.filter(row => row.status === 'rejected').length, 2);
  for (const row of results.filter(row => row.status === 'rejected')) {
    assert.match(String(row.reason?.message ?? row.reason), /ask_busy/);
  }
  assert.equal(h.submissions.length, 1);
  assert.equal(h.submissions[0].text, 'One');
  assert.equal(h.runs.length, 1);
  assert.equal(h.readAsk('n4').status, 'answered');
  assert.equal(h.readAsk('n4').answer, 'One');
}

console.log('PASS: P2a/P2b expired/skipped permission rejected server-side; structured decision required; normal Ask late answer accepted');

for (const restricted of [true,false,undefined]) {
  for (const permission of [true,false]) {
    const h=makeHarness();
    const ask=permission ? permissionAsk(base) : normalAsk(base);
    h.seed('route',ask);
    if (restricted !== undefined) h.askStore.patch('route',{directOnly:restricted});
    await h.controller(permission ? decisionBody('route',ask) : {text:'One',askId:'route'});
    assert.equal(h.runs[0].directOnly,restricted !== false);
  }
}
