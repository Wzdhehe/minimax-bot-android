// SPDX-License-Identifier: AGPL-3.0-only
// Host-side regression checks for deliverable permissions and deletion.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate, permissionRequired } from './bunny-actions.mjs';
import { createDeliverableStore } from './bunny-files.mjs';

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

function fakeStore(seed) {
  const rows = new Map(Object.entries(seed));
  const calls = [];
  return {
    calls,
    get(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    list() {
      return { folders: [], files: [...rows.values()].map(row => ({ ...row })) };
    },
    deliver() {
      throw Error('unexpected_deliver');
    },
    moveFile({ id, folder }) {
      calls.push(['moveFile', { id, folder }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      row.folder = folder ?? '';
      return { ...row };
    },
    renameFile({ id, name }) {
      calls.push(['renameFile', { id, name }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      row.name = name;
      return { ...row };
    },
    deleteFile({ id }) {
      calls.push(['deleteFile', { id }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      rows.delete(id);
      return { ...row };
    },
    deleteFolder({ path }) {
      calls.push(['deleteFolder', { path }]);
      return { path };
    },
    renameFolder({ path }) {
      return { path };
    },
    moveFolder({ path }) {
      return { path };
    },
    mkdir() {
      throw Error('unexpected_mkdir');
    },
    read() {
      throw Error('unexpected_read');
    },
  };
}

// Batch removal is all-or-nothing. Retention never touches live files.
{
  const db = testDb();
  const store = createDeliverableStore({db});
  const a = store.deliver({name:'a.txt',content:'one'});
  const b = store.deliver({name:'b.txt',content:'two'});
  const keep = store.deliver({name:'c.txt',content:'keep'});
  assert.throws(()=>store.handle({op:'trashFiles',items:[a,{...b,version:'old'}]}), /version_conflict/);
  assert.equal(store.read(a.id).text,'one');
  assert.equal(store.handle({op:'trashFiles',items:[a,b]}).moved,2);
  assert.throws(()=>store.handle({op:'setRetention',days:-1}), /invalid_request/);
  db.exec("UPDATE preview_trash SET deleted_at=1 WHERE path='a.txt'");
  assert.equal(store.handle({op:'listTrash'}).items.length,2);
  assert.equal(store.handle({op:'setRetention',days:7}).purged,1);
  db.exec('UPDATE preview_trash SET deleted_at=1');
  const reopened=createDeliverableStore({db});
  assert.equal(reopened.handle({op:'listTrash'}).items.length,0);
  assert.equal(reopened.read(keep.id).text,'keep');
}

// Real SQLite-backed store delete operations.
{
  const db = testDb();
  const store = createDeliverableStore({ db });
  const file = store.deliver({ name: 'joke.txt', content: '冷笑话', folder: '工作' });
  const nested = store.deliver({ name: 'note.md', content: 'note', folder: '工作/子' });
  const keep = store.deliver({ name: 'keep.txt', content: 'keep', folder: '其它' });
  const fileVersion = store.get(file.id).version;
  assert.ok(typeof fileVersion === 'string' && fileVersion.length === 64);
  assert.equal(store.handle({ op: 'deleteFile', id: file.id, version: fileVersion }).file.id, file.id);
  assert.equal(store.get(file.id), null);
  assert.throws(() => store.handle({ op: 'deleteFile', id: file.id, version: fileVersion }), /file_missing/);
  const workVersion = store.list().folders.find(folder => folder.path === '工作').version;
  store.handle({ op: 'deleteFolder', path: '工作', version: workVersion });
  assert.equal(store.get(nested.id), null);
  const listed = store.list();
  assert.ok(!listed.folders.some(folder => folder.path === '工作' || folder.path.startsWith('工作/')));
  assert.ok(listed.files.some(row => row.id === keep.id));
  assert.throws(() => store.handle({ op: 'deleteFolder', path: '工作', version: workVersion }), /folder_missing/);
  assert.throws(() => store.handle({ op: 'deleteFolder', path: '', version: workVersion }), /invalid_folder/);
}

// Permission mode classification and answer parsing.
// No trash content can enter the model's normal file or path APIs. Restoring
// the original IDs reconnects old cards, but old approvals no longer apply.
{
  const db = testDb();
  const store = createDeliverableStore({ db });
  const root = store.deliver({ name: 'story.txt', content: 'old story' });
  const nested = store.deliver({ name: 'nested.txt', folder: '工作/深层', content: 'never export' });
  store.mkdir({ parent: '工作', name: '空' });
  store.handle({op: 'trashFile', ...root});
  const folder = store.list().folders.find(f => f.path === '工作');
  store.handle({op: 'trashFolder', ...folder});
  const reopened = createDeliverableStore({ db });
  const op = (name, item) => reopened.handle({ op: name, id: item?.id, version: item?.version });
  const snapshot = op('listTrash');
  assert.equal(snapshot.items.length, 2);
  assert.doesNotMatch(JSON.stringify(snapshot), /never export|old story/);
  assert.deepEqual(reopened.exportAll(), { folders: [], files: [] });
  assert.equal(reopened.scanPaths('').length, 0);
  assert.throws(() => reopened.read(nested.id));
  const entry = snapshot.items.find(row => row.kind === 'file');
  const tree = snapshot.items.find(row => row.kind === 'folder');
  assert.equal(tree.files, 1);
  assert.throws(() => op('purgeTrash', { ...entry, version: 'stale' }), /version_conflict/);
  const current = reopened.deliver({ name: 'story.txt', content: 'new story' });
  reopened.mkdir({ name: '工作' });
  assert.equal(op('restoreTrash', entry).path, 'story (2).txt');
  assert.equal(reopened.read(root.id).text, 'old story');
  assert.equal(reopened.read(current.id).text, 'new story');
  assert.throws(() => op('restoreTrash', entry), /version_conflict/);
  assert.throws(() => op('emptyTrash', snapshot), /version_conflict/);
  db.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON preview_files BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.throws(() => op('restoreTrash', tree), /test/);
  assert.equal(op('listTrash').items.length, 1);
  assert.deepEqual(reopened.exportAll().folders, ['工作']);
  db.exec('DROP TRIGGER fail_restore');
  assert.equal(op('restoreTrash', tree).path, '工作 (2)');
  assert.ok(reopened.exportAll().folders.includes('工作 (2)/空'));
  assert.equal(reopened.read(nested.id).folder, '工作 (2)/深层');
  reopened.deleteFile(reopened.get(nested.id));
  op('purgeTrash', op('listTrash').items[0]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM preview_trash_files').get().n, 0);
  reopened.deleteFile(current);
  op('restoreTrash', op('listTrash').items[0]);
  assert.throws(() => reopened.deleteFile(current), /version_conflict/);
  reopened.deleteFile(reopened.get(current.id));
  const old = op('listTrash');
  reopened.deleteFile(reopened.get(root.id));
  assert.throws(() => op('emptyTrash', old), /version_conflict/);
  assert.equal(op('emptyTrash', op('listTrash')).purged, 2);
  assert.equal(op('listTrash').items.length, 0);
}

assert.equal(permissionRequired('default', 'deliver_file', {}), null);
assert.equal(permissionRequired('bypassPermissions', 'delete_deliverable', {}), null);
assert.ok(permissionRequired('default', 'move_deliverable', { id: 'f1', folder: '归档' }));
assert.equal(permissionRequired('auto', 'move_deliverable', { id: 'f1', folder: '归档' }), null);
assert.ok(permissionRequired('auto', 'move_deliverable', { id: 'f1', folder: 'Trash' }));
assert.ok(permissionRequired('auto', 'move_deliverable', { id: 'f1', folder: '回收站/旧' }));
assert.ok(permissionRequired('auto', 'move_folder', { folder: 'a', parent: 'Trash' }));
assert.ok(permissionRequired('default', 'delete_deliverable', { id: 'f1' }));
assert.ok(permissionRequired('auto', 'delete_deliverable', { id: 'f1' }));
assert.ok(permissionRequired('auto', 'delete_folder', { folder: 'a' }));
assert.equal(permissionRequired('auto', 'rename_deliverable', { id: 'f1', newName: 'b.txt' }), null);
assert.ok(permissionRequired('default', 'rename_deliverable', { id: 'f1', newName: 'b.txt' }));
// Free text is never a permission decision, even with an allow-looking prefix.
for (const content of ['允许','Allow','yes','拒绝','不允许','deny','允许这个词是什么意思？','“yes”']) {
  const store=fakeStore({f1:{id:'f1',name:'joke.txt',folder:'',mime:'text/plain',size:3,type:'doc'}});
  const client=scriptedClient([toolEvents('move_deliverable',{id:'f1',folder:'Trash'})]);
  const run={id:'p',model,read:false,worker:null,permissionMode:'default'};
  await coordinate(run,{client,input:[{role:'user',content}],check(){},files:{store}},()=>{});
  assert.equal(store.calls.length,0);
  assert.equal(run.ask.status,'pending');
}

// Default mode intercepts a Trash move into a pending permission ask.
{
  const store = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const client = scriptedClient([toolEvents('move_deliverable', { id: 'f1', folder: 'Trash' })]);
  const run = { id: 'r1', model, read: false, worker: null, permissionMode: 'default' };
  const input = [{ role: 'user', content: '删除 joke.txt' }];
  const segments = await coordinate(run, { client, input, check() {}, files: { store } }, () => {});
  assert.equal(store.calls.length, 0);
  assert.equal(run.ask.status, 'pending');
  assert.equal(run.ask.permission.action, 'move_deliverable');
  assert.deepEqual(run.ask.permission.params, { id: 'f1', folder: 'Trash' });
  assert.deepEqual(run.ask.steps[0].options.map(o => o.label), ['allow', 'deny']);
  assert.match(run.ask.steps[0].question, /joke\.txt/);
  assert.match(run.ask.steps[0].question, /Trash/);
  assert.equal(segments.at(-1), run.ask.steps[0].question);
}

// Granted permission executes once before the model continues.
{
  const store = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const client = scriptedClient([textEvents('已移到回收站')]);
  const run = {
    id: 'r2', model, read: false, worker: null, permissionMode: 'default',
    permission: { action: 'move_deliverable', params: { id: 'f1', folder: 'Trash' }, allow: true },
  };
  const input = [{ role: 'user', content: '允许' }];
  const segments = await coordinate(run, { client, input, check() {}, files: { store } }, () => {});
  assert.deepEqual(store.calls, [['moveFile', { id: 'f1', folder: 'Trash' }]]);
  assert.match(input[0].content, /granted permission/i);
  assert.match(JSON.stringify(client.requests[0].messages.at(-1)), /already executed/i);
  assert.deepEqual(segments, ['已移到回收站']);
  assert.equal(run.ask, undefined);
}

// Denied permission tells the model not to retry and keeps the file.
{
  const store = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const client = scriptedClient([
    toolEvents('move_deliverable', { id: 'f1', folder: 'Trash' }),
    textEvents('已取消删除'),
  ]);
  const run = {
    id: 'r3', model, read: false, worker: null, permissionMode: 'default',
    permission: { action: 'move_deliverable', params: { id: 'f1', folder: 'Trash' }, allow: false },
  };
  const input = [{ role: 'user', content: '拒绝' }];
  const segments = await coordinate(run, { client, input, check() {}, files: { store } }, () => {});
  assert.equal(store.calls.length, 0);
  assert.match(JSON.stringify(client.requests[1].messages), /permission_denied/);
  assert.deepEqual(segments, ['已取消删除']);
}

// Auto mode skips prompts for ordinary moves but still asks for delete tools.
{
  const store = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const client = scriptedClient([
    toolEvents('move_deliverable', { id: 'f1', folder: '归档' }),
    textEvents('已整理'),
  ]);
  const run = { id: 'r4', model, read: false, worker: null, permissionMode: 'auto' };
  await coordinate(run, { client, input: [{ role: 'user', content: '整理' }], check() {}, files: { store } }, () => {});
  assert.deepEqual(store.calls, [['moveFile', { id: 'f1', folder: '归档' }]]);
  assert.equal(run.ask, undefined);

  const deleteStore = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const deleteClient = scriptedClient([toolEvents('delete_deliverable', { id: 'f1' })]);
  const deleteRun = { id: 'r5', model, read: false, worker: null, permissionMode: 'auto' };
  await coordinate(deleteRun, { client: deleteClient, input: [{ role: 'user', content: '删除' }], check() {}, files: { store: deleteStore } }, () => {});
  assert.equal(deleteStore.calls.length, 0);
  assert.equal(deleteRun.ask.permission.action, 'delete_deliverable');
  assert.match(deleteRun.ask.steps[0].question, /移到回收站，可还原/);
}

// Bypass mode executes destructive tools directly.
{
  const store = fakeStore({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 3, type: 'doc' } });
  const client = scriptedClient([
    toolEvents('delete_deliverable', { id: 'f1' }),
    textEvents('已删除'),
  ]);
  const run = { id: 'r6', model, read: false, worker: null, permissionMode: 'bypassPermissions' };
  await coordinate(run, { client, input: [{ role: 'user', content: '删除' }], check() {}, files: { store } }, () => {});
  assert.deepEqual(store.calls, [['deleteFile', { id: 'f1' }]]);
  assert.equal(run.ask, undefined);
}

console.log('PASS: deliverable delete store, permission modes, ask card metadata, allow/deny execution');

// Direct calls must respect a downgrade just like nested PTC calls. An
// upgrade cannot silently widen an already-running restricted turn.
for (const [initial,live] of [['bypassPermissions','auto'],['default','bypassPermissions']]) {
  const store=fakeStore({f1:{id:'f1',name:'test.txt',folder:'',mime:'text/plain',size:3,type:'doc'}});
  const client=scriptedClient([toolEvents('delete_deliverable',{id:'f1'}),textEvents('done')]);
  const run={id:'switch',model,read:false,worker:null,permissionMode:initial,currentPermission:()=>live};
  await coordinate(run,{client,input:[{role:'user',content:'test'}],check(){},files:{store}},()=>{});
  assert.deepEqual(store.calls,[]);
  assert.equal(run.ask.permission.action,'delete_deliverable');
}

// This is the Node gate, not the UI decision. Automatic native operations
// must still create an exact, expiring approval in full access.
for (const mode of ['default','auto','bypassPermissions']) {
  const high={highRisk:true};
  for(const name of ['mmx','phone_flow','bash','ubuntu_read','mcp_invoke','mcp_resources_read',
      'android_clock_read','android_location_get','remember','work_ledger','self_reminder']) {
    assert.deepEqual(permissionRequired(mode,name,{}),high,mode+' '+name);
  }
  assert.deepEqual(permissionRequired(mode,'browser',{action:'navigate',input:{url:'https://example.com/'}}),high);
  assert.equal(permissionRequired(mode,'browser',{action:'inspect',input:{}}),null);
  assert.deepEqual(permissionRequired(mode,'web_search',{provider:'crossref'}),high);
  for(const name of ['web_fetch','web_search']) {
    assert.deepEqual(permissionRequired(mode,name,{}),mode==='bypassPermissions'?null:high,mode+' '+name);
  }
}
