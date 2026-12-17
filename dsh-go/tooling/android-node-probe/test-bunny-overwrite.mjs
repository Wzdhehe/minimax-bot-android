// SPDX-License-Identifier: AGPL-3.0-only
// P2c overwrite and version-conflict checks on the real SQLite deliverable
// store: deliver_file distinguishes create from overwrite, overwrites follow
// the three permission modes, stale approvals never clobber newer content,
// and direct library operations require the current version.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  coordinate,
  permissionRequired,
  permissionTargetVersion,
  permissionSignature,
} from './bunny-actions.mjs';
import { createDeliverableStore } from './bunny-files.mjs';
import { createPermissionStore } from './bunny-permissions.mjs';
import { createPreviewSendController } from './bunny-preview.mjs';

function testDb() {
  const raw = new DatabaseSync(':memory:');
  return {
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
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
      };
    },
  };
}

const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000 };

function textEvents(value) {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

function toolEvents(name, args, id = 'tool_1') {
  return [
    { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop' },
  ];
}

function scriptedClient(steps) {
  const client = {
    requests: [],
    async stream({ request, onEvent }) {
      client.requests.push(request);
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
  return client;
}

function makeStore() {
  const db = testDb();
  const store = createDeliverableStore({ db });
  return { db, store };
}

function target(store, name, folder = '') {
  return store.targetState({ name, folder });
}

function askFor(store, params, source = { kind: 'main', sessionId: 's1' }) {
  const state = target(store, params.name, params.folder ?? '');
  const run = {
    id: 'r-ask', model, read: false, worker: null,
    permissionMode: 'default', source,
  };
  const client = scriptedClient([toolEvents('deliver_file', params)]);
  return coordinate(run, { client, input: [{ role: 'user', content: '请保存文件' }], check() {}, files: { store } }, () => {})
    .then(() => ({ run, state }));
}

function approval(card, allow) {
  return {
    requestId: card.permission.requestId,
    action: card.permission.action,
    params: card.permission.params,
    targetVersion: card.permission.targetVersion,
    allow,
  };
}

// Mode rules: creating a new file never asks; overwriting is high-risk under
// default and auto; bypass never asks.
{
  const params = { name: 'note.txt', folder: '' };
  assert.equal(permissionRequired('default', 'deliver_file', params), null);
  assert.equal(permissionRequired('auto', 'deliver_file', params), null);
  assert.deepEqual(permissionRequired('default', 'deliver_file', params, { overwrite: true }), { highRisk: true });
  assert.deepEqual(permissionRequired('auto', 'deliver_file', params, { overwrite: true }), { highRisk: true });
  assert.equal(permissionRequired('bypassPermissions', 'deliver_file', params, { overwrite: true }), null);
}

// Creating a new file runs directly in default mode and records created=true.
{
  const { store } = makeStore();
  const client = scriptedClient([
    toolEvents('deliver_file', { name: 'new.txt', content: 'first content', folder: '/工作' }),
    textEvents('已保存'),
  ]);
  const run = { id: 'r-new', model, read: false, worker: null, permissionMode: 'default' };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: '保存文件' }], check() {}, files: { store } }, () => {});
  assert.deepEqual(segments, ['已保存']);
  assert.equal(run.ask, undefined);
  assert.equal(run.fileIds.length, 1);
  const saved = store.read(run.fileIds[0]);
  assert.equal(saved.name, 'new.txt');
  assert.equal(saved.folder, '工作');
  assert.equal(saved.text, 'first content');
  assert.match(client.requests[1].messages.at(-1).content[0].content, /"created":true/);
  assert.equal(target(store, 'new.txt', '工作').exists, true);
  assert.equal(target(store, 'new.txt', '工作').version, saved.version);
}

// Overwrite asks with the actual normalized target and overwrite warning;
// allowing once replaces the content and returns created=false.
{
  const { store } = makeStore();
  const original = store.deliver({ name: 'note.txt', content: 'old content', folder: '工作' });
  const params = { name: ' note.txt ', content: 'new content', folder: '/工作' };
  const { run, state } = await askFor(store, params);
  assert.ok(run.ask);
  assert.equal(run.ask.status, 'pending');
  assert.equal(run.ask.permission.action, 'deliver_file');
  assert.equal(run.ask.permission.risk, 'high');
  assert.equal(run.ask.permission.targetVersion, original.version);
  assert.equal(run.ask.permission.targetVersion, state.version);
  assert.match(run.ask.steps[0].question, /覆盖同名文件「note\.txt」/);
  assert.match(run.ask.steps[0].question, /「工作」/);
  assert.match(run.ask.steps[0].question, /原有内容将被替换/);
  assert.equal(store.read(original.id).text, 'old content');
  assert.equal(run.fileIds.length, 0);

  const approved = { ...run, id: 'r-allow', permission: approval(run.ask, true), permissionOutcome: undefined, fileIds: [] };
  const client = scriptedClient([textEvents('已覆盖')]);
  const segments = await coordinate(approved, {
    client,
    input: [{ role: 'user', content: '允许' }],
    check() {},
    files: { store },
  }, () => {});
  assert.deepEqual(segments, ['已覆盖']);
  const after = store.read(original.id);
  assert.equal(after.text, 'new content');
  assert.notEqual(after.version, original.version);
  assert.equal(approved.fileIds.length, 1);
  assert.equal(approved.fileIds[0], original.id);
  assert.ok(client.requests[0].messages.some(message => message.content?.includes('already executed')));
  const listed = store.list({ folder: '工作' });
  assert.equal(listed.files.length, 1);
  assert.equal(listed.files[0].name, 'note.txt');
}

// Auto mode asks for overwrite, bypass mode does not; different directories
// with the same file name are never treated as overwrite.
{
  const { store } = makeStore();
  const root = store.deliver({ name: 'same.txt', content: 'root', folder: '' });
  const subParams = { name: 'same.txt', content: 'sub', folder: '子目录' };
  const subRun = { id: 'r-sub', model, read: false, worker: null, permissionMode: 'default' };
  const subClient = scriptedClient([toolEvents('deliver_file', subParams), textEvents('已保存')]);
  await coordinate(subRun, { client: subClient, input: [{ role: 'user', content: '保存' }], check() {}, files: { store } }, () => {});
  assert.equal(subRun.ask, undefined);
  assert.equal(store.get(root.id).folder, '');
  const listedRoot = store.list({ folder: '' }).files;
  const listedSub = store.list({ folder: '子目录' }).files;
  assert.equal(listedRoot.length, 1);
  assert.equal(listedSub.length, 1);
  assert.equal(listedRoot[0].id, root.id);
  assert.equal(listedSub[0].text, undefined);
  assert.equal(store.read(listedSub[0].id).text, 'sub');

  const overwriteParams = { name: 'same.txt', content: 'root again', folder: '' };
  const autoClient = scriptedClient([toolEvents('deliver_file', overwriteParams)]);
  const auto = { id: 'r-auto', model, read: false, worker: null, permissionMode: 'auto' };
  await coordinate(auto, { client: autoClient, input: [{ role: 'user', content: '保存' }], check() {}, files: { store } }, () => {});
  assert.ok(auto.ask);
  assert.equal(auto.ask.permission.action, 'deliver_file');
  assert.equal(auto.ask.permission.risk, 'high');
  assert.equal(store.read(root.id).text, 'root');

  const bypassClient = scriptedClient([
    toolEvents('deliver_file', overwriteParams),
    textEvents('已覆盖'),
  ]);
  const bypass = { id: 'r-bypass', model, read: false, worker: null, permissionMode: 'bypassPermissions' };
  await coordinate(bypass, { client: bypassClient, input: [{ role: 'user', content: '保存' }], check() {}, files: { store } }, () => {});
  assert.equal(bypass.ask, undefined);
  assert.equal(store.read(root.id).text, 'root again');

  // Re-normalized targets still match the same file.
  assert.equal(target(store, 'same.txt', '/').exists, true);
  assert.equal(target(store, 'same.txt', '子目录').exists, true);
  assert.equal(store.deliver({ name: ' sub2.txt ', folder: '/子目录', content: 'x' }).folder, '子目录');
}

// A denied overwrite keeps both the name and the original content.
{
  const { store } = makeStore();
  const original = store.deliver({ name: 'keep.txt', content: 'precious', folder: '' });
  const { run } = await askFor(store, { name: 'keep.txt', content: 'destroy', folder: '' });
  assert.ok(run.ask);
  const denied = { ...run, id: 'r-deny', permission: approval(run.ask, false), permissionOutcome: undefined, fileIds: [] };
  const client = scriptedClient([textEvents('已取消')]);
  const segments = await coordinate(denied, { client, input: [{ role: 'user', content: '拒绝' }], check() {}, files: { store } }, () => {});
  assert.deepEqual(segments, ['已取消']);
  assert.equal(store.read(original.id).text, 'precious');
  assert.equal(store.read(original.id).version, original.version);
  assert.equal(denied.fileIds.length, 0);
  assert.match(JSON.stringify(denied.permissionOutcome), /permission_denied/);
}

// The target is renamed during the approval window: the stale approval fails
// with version_conflict, keeps the renamed content, and does not recreate the
// old path.
{
  const { store } = makeStore();
  const original = store.deliver({ name: 'draft.txt', content: 'v1', folder: '工作' });
  const params = { name: 'draft.txt', content: 'v2', folder: '工作' };
  const { run } = await askFor(store, params);
  assert.ok(run.ask);
  const renamed = store.handle({
    op: 'renameFile', id: original.id, name: 'final.txt', version: original.version,
  }).file;
  assert.equal(renamed.name, 'final.txt');
  assert.equal(renamed.folder, '工作');

  const approved = { ...run, id: 'r-stale', permission: approval(run.ask, true), permissionOutcome: undefined, fileIds: [] };
  const client = scriptedClient([textEvents('目标已变化')]);
  let recordedOutcome;
  let recordedResult;
  const segments = await coordinate(approved, {
    client,
    input: [{ role: 'user', content: '允许' }],
    check() {},
    files: { store },
    onPermissionOutcome(requestId, outcome, result) { recordedOutcome = outcome; recordedResult = result; },
  }, () => {});
  assert.deepEqual(segments, ['目标已变化']);
  assert.equal(approved.fileIds.length, 0);
  assert.equal(recordedOutcome, 'failed');
  assert.match(recordedResult, /version_conflict/);
  assert.equal(approved.permissionOutcome, undefined);
  assert.equal(target(store, 'draft.txt', '工作').exists, false);
  assert.equal(store.read(original.id).text, 'v1');
  assert.equal(store.read(original.id).name, 'final.txt');
  const finalList = store.list({ folder: '工作' }).files;
  assert.equal(finalList.length, 1);
  assert.equal(finalList[0].name, 'final.txt');
  assert.equal(store.read(finalList[0].id).text, 'v1');
}

// The file content changes during approval: stale approval fails, newer
// content is preserved, and the model's retry asks for confirmation again.
{
  const { store } = makeStore();
  const original = store.deliver({ name: 'log.txt', content: 'v1', folder: '' });
  const params = { name: 'log.txt', content: 'approved-write', folder: '' };
  const { run } = await askFor(store, params);
  // Another surface writes newer content via the real store.
  const updated = store.deliver({ name: 'log.txt', folder: '', content: 'newer-content', baseVersion: original.version });
  assert.equal(updated.created, false);
  assert.equal(store.read(original.id).text, 'newer-content');

  const approved = { ...run, id: 'r-stale-content', permission: approval(run.ask, true), permissionOutcome: undefined, fileIds: [] };
  const client = scriptedClient([toolEvents('deliver_file', params)]);
  let recordedOutcome;
  let recordedResult;
  await coordinate(approved, {
    client,
    input: [{ role: 'user', content: '允许' }],
    check() {},
    files: { store },
    onPermissionOutcome(requestId, outcome, result) { recordedOutcome = outcome; recordedResult = result; },
  }, () => {});
  assert.equal(recordedOutcome, 'failed');
  assert.match(recordedResult, /version_conflict/);
  assert.equal(approved.permissionOutcome, undefined);
  assert.equal(store.read(original.id).text, 'newer-content');
  assert.equal(store.list({ folder: '' }).files.length, 1);
  // Retry gets a new permission card bound to the current normalized target.
  assert.ok(approved.ask);
  assert.equal(approved.ask.permission.action, 'deliver_file');
  assert.equal(approved.ask.permission.risk, 'high');
  assert.match(approved.ask.steps[0].question, /覆盖同名文件/);
  assert.equal(approved.ask.permission.targetVersion, target(store, 'log.txt', '').version);

  // Allowing the fresh request now updates to the model's content.
  const fresh = { ...approved, id: 'r-fresh', permission: approval(approved.ask, true), permissionOutcome: undefined, fileIds: [] };
  await coordinate(fresh, {
    client: scriptedClient([textEvents('已覆盖')]),
    input: [{ role: 'user', content: '允许' }],
    check() {},
    files: { store },
  }, () => {});
  assert.equal(store.read(original.id).text, 'approved-write');
}

// A path that was absent when the request was built but was created meanwhile
// is not silently overwritten; a repeated stale approval also cannot reapply.
{
  const { store } = makeStore();
  assert.equal(target(store, 'race.txt', '').version, 'absent');
  const other = store.deliver({ name: 'race.txt', folder: '', content: 'created elsewhere', baseVersion: 'absent' });
  assert.throws(() => store.deliver({
    name: 'race.txt', folder: '', content: 'stale', baseVersion: 'absent',
  }), /version_conflict/);
  assert.equal(store.read(other.id).text, 'created elsewhere');
  assert.equal(store.deliver({
    name: 'race.txt', folder: '', content: 'approved overwrite', baseVersion: other.version,
  }).created, false);
  assert.throws(() => store.deliver({
    name: 'race.txt', folder: '', content: 'replayed stale write', baseVersion: other.version,
  }), /version_conflict/);
  assert.equal(store.read(other.id).text, 'approved overwrite');
  assert.equal(permissionTargetVersion('deliver_file', { name: 'race.txt', folder: '' }, { store }),
    target(store, 'race.txt', '').version);
}

// Direct library operations require the current file version inside the
// transaction; failed stale operations never mutate the stored file.
{
  const { store } = makeStore();
  const file = store.deliver({ name: 'direct.txt', content: 'direct', folder: '' });
  const version = store.get(file.id).version;
  assert.throws(() => store.handle({ op: 'renameFile', id: file.id, name: 'stale.txt' }), /version_conflict/);
  assert.throws(() => store.handle({ op: 'renameFile', id: file.id, name: 'stale.txt', version: 'wrong' }), /version_conflict/);
  assert.equal(store.get(file.id).name, 'direct.txt');
  const renamed = store.handle({ op: 'renameFile', id: file.id, name: 'renamed.txt', version }).file;
  assert.equal(renamed.name, 'renamed.txt');
  assert.notEqual(renamed.version, version);
  assert.throws(() => store.handle({
    op: 'moveFile', id: file.id, folder: '归档', version,
  }), /version_conflict/);
  assert.equal(store.get(file.id).folder, '');
  const moved = store.handle({ op: 'moveFile', id: file.id, folder: '归档', version: renamed.version }).file;
  assert.equal(moved.folder, '归档');
  const updated = store.deliver({ name: 'renamed.txt', folder: '归档', content: 'newer sibling' });
  assert.equal(updated.id, file.id);
  assert.equal(updated.created, false);
  assert.throws(() => store.handle({
    op: 'deleteFile', id: file.id, version: moved.version,
  }), /version_conflict/);
  assert.throws(() => store.handle({
    op: 'deleteFile', id: file.id, version: 'stale',
  }), /version_conflict/);
  assert.equal(store.read(file.id).text, 'newer sibling');
  const deleted = store.handle({ op: 'deleteFile', id: file.id, version: updated.version });
  assert.equal(deleted.file.id, file.id);
  assert.equal(store.get(file.id), null);
  assert.equal(store.list({ folder: '归档' }).files.length, 0);
}

// Folder mutations check the folder subtree version; changes inside the
// folder invalidate an earlier version, and stale writes keep the newer state.
{
  const { store } = makeStore();
  store.deliver({ name: 'a.txt', content: 'a', folder: '项目' });
  const file = store.deliver({ name: 'b.txt', content: 'b', folder: '项目/子' });
  const projectVersion = store.list().folders.find(folder => folder.path === '项目').version;
  assert.ok(typeof projectVersion === 'string' && projectVersion.length === 64);

  // An inner file change invalidates the folder version captured earlier.
  const changed = store.deliver({ name: 'b.txt', content: 'b2', folder: '项目/子', baseVersion: file.version });
  assert.equal(changed.created, false);
  assert.throws(() => store.handle({
    op: 'renameFolder', path: '项目', name: '旧项目', version: projectVersion,
  }), /version_conflict/);
  assert.ok(store.list().folders.some(folder => folder.path === '项目'));
  assert.equal(store.read(changed.id).text, 'b2');

  const freshProject = store.list().folders.find(folder => folder.path === '项目').version;
  const renamedFolder = store.handle({
    op: 'renameFolder', path: '项目', name: '新项目', version: freshProject,
  }).folder;
  assert.equal(renamedFolder.path, '新项目');
  assert.ok(store.list().folders.some(folder => folder.path === '新项目/子'));
  assert.equal(store.get(changed.id).folder, '新项目/子');

  assert.throws(() => store.handle({
    op: 'moveFolder', path: '新项目', parent: '归档', version: freshProject,
  }), /version_conflict/);
  store.handle({ op: 'mkdir', parent: '', name: '归档' });
  const moveVersion = store.list().folders.find(folder => folder.path === '新项目').version;
  const movedFolder = store.handle({
    op: 'moveFolder', path: '新项目', parent: '归档', version: moveVersion,
  }).folder;
  assert.equal(movedFolder.path, '归档/新项目');
  assert.equal(store.get(changed.id).folder, '归档/新项目/子');
  assert.ok(store.list().folders.some(folder => folder.path === '归档/新项目'));

  const deleteVersion = store.list().folders.find(folder => folder.path === '归档/新项目').version;
  assert.throws(() => store.handle({
    op: 'deleteFolder', path: '归档/新项目', version: moveVersion,
  }), /version_conflict/);
  assert.ok(store.get(changed.id));
  store.handle({ op: 'deleteFolder', path: '归档/新项目', version: deleteVersion });
  assert.equal(store.get(changed.id), null);
  assert.ok(!store.list().folders.some(folder => folder.path === '归档/新项目' || folder.path.startsWith('归档/新项目/')));
}

// A deliver_file overwrite card also records the exact normalized target and
// the same digest/target-version permission signature used for other actions.
{
  const { store } = makeStore();
  const file = store.deliver({ name: 'sig.txt', content: 'one', folder: '' });
  const params = { name: 'sig.txt', content: 'two', folder: '' };
  const { run } = await askFor(store, params);
  assert.ok(run.ask);
  assert.equal(run.ask.permission.params.name, params.name);
  assert.equal(run.ask.permission.targetVersion, file.version);
  assert.equal(run.ask.permission.digest.length, 64);
  assert.equal(permissionSignature('deliver_file', params), permissionSignature('deliver_file', { ...params }));
  assert.notEqual(run.ask.permission.digest, permissionSignature('move_deliverable', params));
}

// The real preview path persists the overwrite card it is shown and a
// structured decision consumed once may execute that exact target version.
function overwriteSendHarness(db, permission, ask) {
  const permissions = createPermissionStore({ db });
  permissions.create({ messageId: 'ask-overwrite', permission });
  const asks = new Map([['ask-overwrite', { ask }]]);
  const submissions = [], runs = [];
  const controller = createPreviewSendController({
    meta: id => asks.get(id),
    patch: (id, fields) => {
      const value = { ...(asks.get(id) ?? {}) };
      for (const [key, item] of Object.entries(fields)) {
        if (item === undefined) delete value[key]; else value[key] = item;
      }
      asks.set(id, value);
      return value;
    },
    selection: async role => role === 'assistant' ? model : null,
    permissionMode: () => 'default',
    attachments: { get() { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => ({ kind: 'main', sessionId: 's1' }),
    submitText: async (text, runId) => {
      submissions.push({ text, runId });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart(run) { runs.push(run); },
    onFinish() {},
    createId: () => 'run-overwrite-' + (runs.length + 1),
  });
  return { controller, permissions, submissions, runs };
}
function decisionBody(permission, decision = 'allow') {
  return {
    text: decision === 'allow' ? '允许' : '拒绝',
    askId: 'ask-overwrite',
    permission: {
      schemaVersion: 1, requestId: permission.requestId, decision,
      digest: permission.digest, targetVersion: permission.targetVersion,
    },
  };
}

{
  const { db, store } = makeStore();
  const original = store.deliver({ name: 'note.txt', content: 'old content', folder: '工作' });
  const params = { name: 'note.txt', content: 'approved content', folder: '工作' };
  const { run } = await askFor(store, params);
  assert.ok(run.ask);
  const h = overwriteSendHarness(db, run.ask.permission, run.ask);
  const approval = await h.controller(decisionBody(run.ask.permission));
  assert.ok(approval.id);
  assert.equal(h.submissions.length, 1);
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].permission.allow, true);
  assert.equal(h.runs[0].permission.targetVersion, original.version);
  assert.equal(h.permissions.get(run.ask.permission.requestId).status, 'claimed');
  await assert.rejects(() => h.controller(decisionBody(run.ask.permission)), /permission_closed/);
  assert.equal(h.submissions.length, 1);
  const client = scriptedClient([textEvents('已覆盖')]);
  const segments = await coordinate(h.runs[0], {
    client, input: [{ role: 'user', content: '允许' }], check() {}, files: { store },
  }, () => {});
  assert.deepEqual(segments, ['已覆盖']);
  const after = store.read(original.id);
  assert.equal(after.text, 'approved content');
  assert.notEqual(after.version, original.version);
}

{
  const { db, store } = makeStore();
  const original = store.deliver({ name: 'deny.txt', content: 'keep content', folder: '' });
  const { run } = await askFor(store, { name: 'deny.txt', content: 'rejected content', folder: '' });
  const h = overwriteSendHarness(db, run.ask.permission, run.ask);
  await h.controller(decisionBody(run.ask.permission, 'deny'));
  assert.equal(h.runs[0].permission.allow, false);
  const client = scriptedClient([textEvents('已取消')]);
  const segments = await coordinate(h.runs[0], {
    client, input: [{ role: 'user', content: '拒绝' }], check() {}, files: { store },
  }, () => {});
  assert.deepEqual(segments, ['已取消']);
  assert.equal(store.read(original.id).text, 'keep content');
}

{
  const { db, store } = makeStore();
  const original = store.deliver({ name: 'race.txt', content: 'before', folder: '工作' });
  const { run } = await askFor(store, { name: 'race.txt', content: 'approved stale', folder: '工作' });
  const h = overwriteSendHarness(db, run.ask.permission, run.ask);
  await h.controller(decisionBody(run.ask.permission));
  store.deliver({ name: 'race.txt', content: 'changed meanwhile', folder: '工作' });
  const outcomes = [];
  const client = scriptedClient([textEvents('已报告冲突')]);
  const segments = await coordinate(h.runs[0], {
    client, input: [{ role: 'user', content: '允许' }], check() {}, files: { store },
    onPermissionOutcome: (requestId, outcome, result) => outcomes.push({ requestId, outcome, result }),
  }, () => {});
  assert.deepEqual(segments, ['已报告冲突']);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, 'failed');
  assert.equal(JSON.parse(outcomes[0].result).error, 'version_conflict');
  assert.equal(store.read(original.id).text, 'changed meanwhile');
  assert.equal(h.runs[0].permissionOutcome, undefined);
}

console.log('PASS: P2c deliver_file create/overwrite modes, target versions, conflicts, retry confirmation and direct library version checks');
