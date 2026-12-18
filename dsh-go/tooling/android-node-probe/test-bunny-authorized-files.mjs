// SPDX-License-Identifier: AGPL-3.0-only
// C1 authorized file tools: read by id across same-name folders, exact-text
// edits checked against version, permission gates and scoped search over this
// turn's attachments and the deliverables library only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate, permissionDigest, permissionRequired } from './bunny-actions.mjs';
import { createDeliverableStore } from './bunny-files.mjs';

function testDb() {
  const raw = new DatabaseSync(':memory:');
  return {
    exec: sql => raw.exec(sql),
    prepare(sql) {
      const stmt = raw.prepare(sql);
      return { run: (...a) => stmt.run(...a), get: (...a) => stmt.get(...a), all: (...a) => stmt.all(...a) };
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

function makeStore() {
  const store = createDeliverableStore({ db: testDb() });
  return store;
}

const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000, maxTokens: 1000 };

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

async function runCalls(calls, { files, permissionMode = 'bypassPermissions' } = {}) {
  const steps = [...calls.map((call, index) => toolEvents(call.name, call.args, call.id ?? ('c' + index))), textEvents('done')];
  const client = {
    requests: [],
    async stream({ request, onEvent }) {
      this.requests.push(request);
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
  const run = { id: 'r-tools', model, read: false, worker: null, permissionMode };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: '请处理文件' }], check() {}, files }, () => {});
  assert.deepEqual(segments, ['done']);
  const results = new Map();
  for (const message of client.requests.at(-1).messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type !== 'tool_result') continue;
      let parsed;
      try { parsed = JSON.parse(block.content); } catch { parsed = block.content; }
      results.set(block.tool_use_id, parsed);
    }
  }
  return { run, results, requests: client.requests };
}

// Same-name files in different folders keep distinct ids, folders and versions;
// read_deliverable pages by id and rejects invalid paging or unknown ids.
{
  const store = makeStore();
  const root = store.deliver({ name: 'report.md', folder: '', content: '# 根目录报告\nroot-marker alpha' });
  const sub = store.deliver({ name: 'report.md', folder: '/团队/周报', content: '# 团队周报\nsub-marker beta' });
  const listed = await runCalls([{ name: 'list_deliverables', args: { query: 'report' } }], { files: { store } });
  const list = listed.results.get('c0');
  assert.equal(list.ok, true);
  assert.equal(list.files.length, 2);
  const pairs = list.files.map(file => [file.id, file.folder]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(pairs, [[root.id, ''], [sub.id, '团队/周报']].sort((a, b) => a[0].localeCompare(b[0])));

  const first = await runCalls([{ name: 'read_deliverable', args: { id: root.id, offset: 0, limit: 4 } }], { files: { store } });
  const page1 = first.results.get('c0');
  assert.equal(page1.ok, true);
  assert.equal(page1.name, 'report.md');
  assert.equal(page1.folder, '');
  assert.equal(page1.path, 'report.md');
  assert.equal(page1.version, root.version);
  assert.equal(page1.text, '# 根目');
  assert.equal(page1.offset, 0);
  assert.equal(page1.nextOffset, 4);
  assert.equal(page1.truncated, true);

  const second = await runCalls([{ name: 'read_deliverable', args: { id: sub.id } }], { files: { store } });
  const whole = second.results.get('c0');
  assert.equal(whole.ok, true);
  assert.equal(whole.name, 'report.md');
  assert.equal(whole.folder, '团队/周报');
  assert.equal(whole.version, sub.version);
  assert.equal(whole.text, '# 团队周报\nsub-marker beta');
  assert.equal(whole.nextOffset, null);
  assert.equal(whole.truncated, false);

  const missing = await runCalls([{ name: 'read_deliverable', args: { id: 'file_absent' } }], { files: { store } });
  assert.deepEqual(missing.results.get('c0'), { ok: false, error: 'file_missing' });
  const invalid = await runCalls([{ name: 'read_deliverable', args: { id: root.id, limit: 32001 } }], { files: { store } });
  assert.deepEqual(invalid.results.get('c0'), { ok: false, error: 'invalid_request' });
  console.log('PASS: read_deliverable distinguishes same-name folders and pages by id');
}

// edit_deliverable requires both the current version and exactly one matching
// oldText; conflicts and mismatches never overwrite.
{
  const store = makeStore();
  const file = store.deliver({ name: 'notes.md', folder: '工作', content: 'alpha beta beta end' });
  const v1 = file.version;
  assert.throws(() => store.editFile({ id: file.id, oldText: 'beta', newText: 'x', version: v1 }), /text_not_unique/);
  assert.throws(() => store.editFile({ id: file.id, oldText: 'gamma', newText: 'x', version: v1 }), /text_not_found/);
  assert.throws(() => store.editFile({ id: file.id, oldText: 'alpha beta beta end', newText: '', version: v1 }), /invalid_content/);
  assert.equal(store.read(file.id).text, 'alpha beta beta end');

  const edited = await runCalls([{ name: 'edit_deliverable', args: {
    id: file.id, version: v1, oldText: 'alpha beta beta end', newText: 'alpha gamma end',
  } }], { files: { store } });
  const result = edited.results.get('c0');
  assert.equal(result.ok, true);
  assert.equal(result.id, file.id);
  assert.equal(result.name, 'notes.md');
  assert.equal(result.folder, '工作');
  assert.equal(result.size, Buffer.byteLength('alpha gamma end'));
  assert.notEqual(result.version, v1);
  const after = store.read(file.id);
  assert.equal(after.text, 'alpha gamma end');
  assert.equal(after.version, result.version);

  // Stale version is rejected even though oldText still occurs in the file.
  const stale = await runCalls([{ name: 'edit_deliverable', args: {
    id: file.id, version: v1, oldText: 'alpha', newText: 'omega',
  } }], { files: { store } });
  assert.equal(stale.results.get('c0').ok, false);
  assert.equal(stale.results.get('c0').error, 'version_conflict');
  assert.equal(store.read(file.id).text, 'alpha gamma end');

  const mismatch = await runCalls([{ name: 'edit_deliverable', args: {
    id: file.id, version: after.version, oldText: 'missing', newText: 'x',
  } }], { files: { store } });
  assert.equal(mismatch.results.get('c0').error, 'text_not_found');
  const duplicate = await runCalls([{ name: 'edit_deliverable', args: {
    id: file.id, version: after.version, oldText: 'a', newText: 'A',
  } }], { files: { store } });
  assert.equal(duplicate.results.get('c0').error, 'text_not_unique');
  const invalid = await runCalls([{ name: 'edit_deliverable', args: { id: file.id, oldText: 'a', newText: 'b' } }], { files: { store } });
  assert.equal(invalid.results.get('c0').error, 'invalid_request');
  const absent = await runCalls([{ name: 'edit_deliverable', args: {
    id: 'file_absent', version: v1, oldText: 'a', newText: 'b',
  } }], { files: { store } });
  assert.equal(absent.results.get('c0').error, 'file_missing');
  assert.equal(store.read(file.id).text, 'alpha gamma end');
  console.log('PASS: edit_deliverable enforces version and unique original text');
}

// Editing existing content is permission-gated under default/auto, never under
// bypass; a stale approval fails with version_conflict and changes nothing.
{
  const store = makeStore();
  const file = store.deliver({ name: 'todo.txt', folder: '计划', content: 'line one\nline two' });
  const params = { id: file.id, version: file.version, oldText: 'line two', newText: 'line three' };
  assert.deepEqual(permissionRequired('default', 'edit_deliverable', params), { highRisk: true });
  assert.deepEqual(permissionRequired('auto', 'edit_deliverable', params), { highRisk: true });
  assert.equal(permissionRequired('bypassPermissions', 'edit_deliverable', params), null);

  const askRun = { id: 'r-edit-ask', model, read: false, worker: null, permissionMode: 'default' };
  const askClient = { requests: [], async stream({ request, onEvent }) {
    this.requests.push(request);
    for (const event of toolEvents('edit_deliverable', params, 'e0')) onEvent(event);
  } };
  await coordinate(askRun, { client: askClient, input: [{ role: 'user', content: '修改文件' }], check() {}, files: { store } }, () => {});
  assert.equal(askClient.requests.length, 1, 'no follow-up model request before approval');
  assert.ok(askRun.ask);
  assert.equal(askRun.ask.permission.action, 'edit_deliverable');
  assert.equal(askRun.ask.permission.risk, 'high');
  assert.equal(askRun.ask.permission.targetVersion, file.version);
  assert.equal(askRun.ask.permission.digest, permissionDigest('edit_deliverable', params));
  assert.match(askRun.ask.steps[0].question, /todo\.txt/);
  assert.match(askRun.ask.steps[0].question, /计划/);
  assert.equal(store.read(file.id).text, 'line one\nline two');

  const card = askRun.ask;
  const approval = allow => ({ requestId: card.permission.requestId, action: card.permission.action,
    params: card.permission.params, targetVersion: card.permission.targetVersion, allow });
  const allowed = { ...askRun, id: 'r-edit-allow', permission: approval(true), permissionOutcome: undefined, fileIds: [] };
  const allowClient = { requests: [], async stream({ request, onEvent }) {
    this.requests.push(request); for (const event of textEvents('已修改')) onEvent(event);
  } };
  const segments = await coordinate(allowed, { client: allowClient, input: [{ role: 'user', content: '允许' }], check() {}, files: { store } }, () => {});
  assert.deepEqual(segments, ['已修改']);
  assert.equal(store.read(file.id).text, 'line one\nline three');
  assert.notEqual(store.read(file.id).version, file.version);
  assert.match(JSON.stringify(allowClient.requests[0].messages), /already executed/);
  assert.equal(JSON.parse(allowed.permissionOutcome.result).ok, true);
  assert.equal(JSON.parse(allowed.permissionOutcome.result).version, store.read(file.id).version);

  const stale = { ...askRun, id: 'r-edit-stale', permission: approval(true), permissionOutcome: undefined, fileIds: [] };
  const outcomes = [];
  const staleClient = { async stream({ onEvent }) { for (const event of textEvents('已核对')) onEvent(event); } };
  await coordinate(stale, { client: staleClient, input: [{ role: 'user', content: '允许旧卡' }], check() {},
    files: { store }, onPermissionOutcome: (requestId, outcome, result) => outcomes.push({ requestId, outcome, result }) }, () => {});
  assert.equal(store.read(file.id).text, 'line one\nline three');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, 'failed');
  assert.match(outcomes[0].result, /version_conflict/);
  assert.equal(stale.permissionOutcome, undefined);

  const denied = { ...askRun, id: 'r-edit-deny', permission: approval(false), permissionOutcome: undefined, fileIds: [] };
  const denyClient = { async stream({ onEvent }) { for (const event of textEvents('已取消')) onEvent(event); } };
  await coordinate(denied, { client: denyClient, input: [{ role: 'user', content: '拒绝' }], check() {}, files: { store } }, () => {});
  assert.equal(store.read(file.id).text, 'line one\nline three');
  console.log('PASS: edit_deliverable follows permissions and rejects stale approvals');
}

// search_files reads only this turn's attachments and the deliverables library;
// results carry bounded snippets, distinguish folders and never touch other files.
{
  const store = makeStore();
  const short = store.deliver({ name: 'report.md', folder: '团队', content: 'Quarterly report needle-alpha summary' });
  const other = store.deliver({ name: 'same.md', folder: 'A', content: 'nothing here' });
  const duplicate = store.deliver({ name: 'same.md', folder: 'B', content: 'needle-alpha in folder B' });
  const longContent = 'header '.repeat(30) + 'needle-alpha ' + 'tail '.repeat(30);
  const big = store.deliver({ name: 'big.txt', folder: '', content: longContent });
  const legacyText = Buffer.from('attachment needle-alpha body', 'utf8');
  const legacyBinary = Buffer.from([0, 1, 2, 3, 255, 254, 253]);
  const reads = [];
  const attachments = {
    items: [
      { id: 'att-text', name: 'att-notes.txt', mime: 'text/plain', size: legacyText.length, path: '/attachments/att-text/att-notes.txt' },
      { id: 'att-bin', name: 'needle-alpha.bin', mime: 'application/octet-stream', size: legacyBinary.length, path: '/attachments/att-bin/needle-alpha.bin' },
      { id: 'lf_ref00000001', name: 'local-ref.md', mime: 'text/markdown', size: 42, kind: 'reference' },
      { id: 'lf_ref00000002', name: 'vault-secret.txt', mime: 'text/plain', size: 20, kind: 'reference' },
    ],
    store: {
      read(id) {
        if (id === 'att-text') return { id, name: 'att-notes.txt', mime: 'text/plain', size: legacyText.length, path: '/attachments/att-text/att-notes.txt', data: legacyText };
        if (id === 'att-bin') return { id, name: 'needle-alpha.bin', mime: 'application/octet-stream', size: legacyBinary.length, path: '/attachments/att-bin/needle-alpha.bin', data: legacyBinary };
        throw Error('attachment_not_found');
      },
    },
    reader: {
      reads,
      async readText(id) {
        reads.push(id);
        if (id === 'lf_ref00000001') return { binary: false, text: 'reference needle-alpha content' };
        if (id === 'lf_ref00000002') throw Error('local_file_revoked');
        if (id === 'lf_unauthorized') return { binary: false, text: 'CREDENTIAL_SECRET_TOKEN' };
        throw Error('local_file_unavailable');
      },
      async listZip() { return { entries: [] }; },
    },
  };
  const files = { store, attachments };
  const searched = await runCalls([{ name: 'search_files', args: { query: 'needle-alpha', limit: 10 } }], { files });
  const result = searched.results.get('c0');
  assert.equal(result.ok, true);
  assert.equal(result.query, 'needle-alpha');
  assert.deepEqual(result.matches.slice(0, 3).map(m => m.source + ':' + m.id),
    ['attachment:att-text', 'attachment:att-bin', 'attachment:lf_ref00000001']);
  const legacyHit = result.matches.find(m => m.id === 'att-text');
  assert.match(legacyHit.snippet, /needle-alpha/);
  assert.ok(!('path' in legacyHit), 'search results do not expose host paths');
  const referenceHit = result.matches.find(m => m.id === 'lf_ref00000001');
  assert.equal(referenceHit.reference, true);
  assert.match(referenceHit.snippet, /reference needle-alpha/);
  const binaryHit = result.matches.find(m => m.id === 'att-bin');
  assert.ok(binaryHit, 'binary attachments still match by name');
  assert.equal(binaryHit.snippet, undefined, 'binary attachments match by name only');
  const deliverableMatches = result.matches.filter(m => m.source === 'deliverable');
  assert.deepEqual(new Set(deliverableMatches.map(m => m.id)), new Set([short.id, duplicate.id, big.id]));
  assert.ok(!deliverableMatches.some(m => m.id === other.id));
  const folderHit = deliverableMatches.find(m => m.id === duplicate.id);
  assert.equal(folderHit.folder, 'B');
  assert.equal(folderHit.path, 'B/same.md');
  assert.equal(folderHit.version, duplicate.version);
  const bigHit = deliverableMatches.find(m => m.id === big.id);
  assert.match(bigHit.snippet, /needle-alpha/);
  assert.ok(bigHit.snippet.length < longContent.length, 'snippets stay bounded');
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('CREDENTIAL_SECRET_TOKEN'));
  assert.ok(!reads.includes('lf_unauthorized'), 'unlisted local ids are never read');
  assert.ok(!serialized.includes(longContent), 'full deliverable content is not returned');

  const secret = await runCalls([{ name: 'search_files', args: { query: 'CREDENTIAL_SECRET_TOKEN' } }], { files });
  assert.deepEqual(secret.results.get('c0').matches, []);
  const revokedByName = await runCalls([{ name: 'search_files', args: { query: 'vault-secret' } }], { files });
  assert.deepEqual(revokedByName.results.get('c0').matches, [], 'revoked references drop out even when the name matches');
  const limited = await runCalls([{ name: 'search_files', args: { query: 'needle-alpha', limit: 1 } }], { files });
  assert.equal(limited.results.get('c0').matches.length, 1);
  const badQuery = await runCalls([{ name: 'search_files', args: { query: '   ' } }], { files });
  assert.deepEqual(badQuery.results.get('c0'), { ok: false, error: 'invalid_field' });
  const longQuery = await runCalls([{ name: 'search_files', args: { query: 'a'.repeat(201) } }], { files });
  assert.equal(longQuery.results.get('c0').error, 'invalid_field');
  const badLimit = await runCalls([{ name: 'search_files', args: { query: 'a', limit: 21 } }], { files });
  assert.equal(badLimit.results.get('c0').error, 'invalid_request');
  const unavailable = await runCalls([{ name: 'search_files', args: { query: 'a' } }], { files: {} });
  assert.equal(unavailable.results.get('c0').error, 'deliverables_unavailable');
  console.log('PASS: search_files stays inside attachments and deliverables with bounded snippets');
}

console.log('PASS: C1 authorized file read/edit/search tools');

// Official tool names use virtual paths, including from independent work sessions.
{
  const store = makeStore();
  const files = {store};
  const call = async (name,args) => (await runCalls([{name,args}],{files})).results.get('c0');
  const path = '/deliverables/src/实验.ts';
  const content = 'const test = 1;\r\nconst next = 2;\nTEST\n';
  const first = await call('write',{path,content});
  assert.equal(first.bytes_written,Buffer.byteLength(content));
  assert.equal(first.created,true);
  assert.equal(store.read(first.id).text,content);
  assert.equal((await call('write',{path:'src/实验.ts',content})).overwritten,true);
  const page = await call('read',{path,offset:2,limit:1});
  assert.equal(page.text,'const next = 2;');
  assert.equal(page.next_offset,3);
  assert.equal((await call('read',{path,offset:page.next_offset})).text,'TEST');
  assert.equal((await call('read',{path,offset:0})).ok,false);
  assert.deepEqual((await call('glob',{pattern:'**/*.ts'})).results,[path]);
  assert.deepEqual((await call('glob',{path:'src',pattern:'*.ts'})).results,[path]);
  const found = await call('grep',{pattern:'^const\\s+(test|other)',glob:'*.ts',output_mode:'content',context:1});
  assert.deepEqual(found.results,[{path,line:1,text:'const test = 1;',before:[],after:['const next = 2;']}]);
  assert.deepEqual((await call('grep',{pattern:'test',ignoreCase:true,output_mode:'count'})).results,[{path,count:2}]);
  assert.deepEqual((await call('grep',{pattern:'test|next',literal:true})).results,[]);
  assert.equal((await call('grep',{pattern:'('})).error,'invalid_pattern');
  const hit = await call('grep',{pattern:'const',limit:1,output_mode:'content'});
  assert.equal(hit.next_offset,1);
  assert.equal((await call('grep',{pattern:'const',offset:1,output_mode:'content'})).results[0].line,2);
  const edit = {file_path:path,old_string:'const',new_string:'$&'};
  assert.equal((await call('edit',edit)).error,'text_not_unique');
  assert.equal((await call('edit',{...edit,replace_all:true})).ok,true);
  assert.equal(store.read(first.id).text,content.split('const').join('$&'));
  assert.equal((await call('edit',{...edit,path})).ok,false);
  assert.equal((await call('write',{path:path+'/child',content})).error,'name_conflict');
  for (const invalid of ['/etc/hosts','/proc/self/fd/1','../other','a/../b','content://user/data',
    '/deliverables//escape','C:\\drive','a/.env','id_rsa','src/.git/config','secret.pem']) {
    for (const name of ['read','write']) assert.equal((await call(name,name==='read'?{path:invalid}:{path:invalid,content})).ok,false,invalid);
  }
  store.deliver({name:'.env',content:'sensitive'});
  assert.deepEqual((await call('grep',{pattern:'sensitive'})).results,[]);
  assert.equal((await call('glob',{pattern:'**/*',include_ignored:true})).error,'permission_denied');
  const many = Array.from({length:80},(_,i) => '行'+i+'中"'.repeat(250));
  store.deliver({name:'pages.txt',content:many.join('\n')});
  let offset = 1, pages = 0;
  const actual = [];
  do {
    const result = await call('read',{path:'pages.txt',offset});
    assert.equal(result.line_numbers[0],offset);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 24*1024);
    actual.push(...result.text.split('\n'));
    if (result.next_offset !== null) assert.equal(result.next_offset,offset+result.line_numbers.length);
    offset = result.next_offset;
    pages++;
  } while (offset !== null);
  assert.ok(pages > 1);
  assert.deepEqual(actual,many);
  const big = store.deliver({name:'big',content:'x'.repeat(200000)});
  assert.equal((await call('edit',{file_path:'big',old_string:'x',new_string:'y'.repeat(1000),replace_all:true})).error,'invalid_content');
  assert.equal(store.read(big.id).text.length,200000);
  assert.equal((await call('read',{path:'big'})).lines_clipped,true);
  const data = Buffer.from('first\nsecond');
  let reads = 0;
  files.attachments = {items:[{id:'att1',name:'in.txt',size:data.length}],store:{read(id){reads++; assert.equal(id,'att1'); return {data};}}};
  const file = '/attachments/att1/in.txt';
  assert.equal((await call('read',{path:'/attachments/another/in.txt'})).error,'file_missing');
  assert.equal((await call('write',{path:file,content})).error,'permission_denied');
  assert.equal(reads,0);
  assert.equal((await call('read',{path:file,offset:2})).text,'second');
  assert.deepEqual((await call('grep',{pattern:'first',path:'/attachments'})).results,[file]);
  const ref = files.attachments.items[0];
  ref.kind = 'reference';
  let calls = 0;
  files.attachments.reader = {async readText(id,{offset}) {
    assert.equal(id,ref.id);
    calls++;
    return {text:data.subarray(offset).toString(),nextOffset:data.length,truncated:false};
  }};
  assert.equal((await call('read',{path:file})).text,data.toString());
  ref.size = 5*1024**3;
  assert.equal((await call('read',{path:file})).error,'use_read_attachment');
  assert.equal(calls,1);
  files.attachments.items = [];
  assert.equal((await call('read',{path:file})).error,'file_missing');
  console.log('PASS: mobile path tools, literal edits, line paging, RE2, private names and grant scope');
}

for (const name of ['write','edit']) {
  const store = makeStore();
  const row = store.deliver({name:'task.md',content:'original'});
  const params = name === 'write' ? {path:row.name,content:'replacement'}
    : {file_path:row.name,old_string:'original',new_string:'changed'};
  const run = {id:'task',role:'task',model,permissionMode:'auto',source:{kind:'task',sessionId:'s'}};
  const options = events => ({input:[{role:'user',content:'Update file'}],files:{store},check(){},
    client:{async stream({onEvent}) { for (const event of events) onEvent(event); }}});
  await coordinate(run,options(toolEvents(name,params)),()=>{});
  assert.equal(run.ask.permission.targetVersion,row.version);
  assert.equal(run.ask.permission.risk,'high');
  assert.equal(store.read(row.id).text,'original');
  store.deliver({name:row.name,content:'another revision'});
  const outcomes = [];
  await coordinate({...run,permission:{...run.ask.permission,allow:true}},
    {...options(textEvents('conflict')),onPermissionOutcome:(_,status,result)=>outcomes.push([status,JSON.parse(result).error])},()=>{});
  assert.deepEqual(outcomes,[['failed','version_conflict']]);
  assert.equal(store.read(row.id).text,'another revision');
}
