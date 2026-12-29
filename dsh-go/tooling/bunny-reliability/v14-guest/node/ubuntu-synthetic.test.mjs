// SPDX-License-Identifier: AGPL-3.0-only
// Independent V13 acceptance tests for Ubuntu Node runtime + inputs with synthetic clocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {admission, staging, upload, inputs} from '../../../android-node-probe/bunny-ubuntu-inputs.mjs';
import {createUbuntuSessions} from '../../../android-node-probe/bunny-ubuntu-runtime.mjs';
import {normalize, ubuntuTools} from '../../../../runtime/bunny-ubuntu/tools.mjs';
import {skillResources} from '../../../bunny-plugins/ubuntu-resources.mjs';

const realPerformance = globalThis.performance;
function withClock(start = 1_000_000) {
  let now = start;
  Object.defineProperty(globalThis, 'performance', {value: {now: () => now}, configurable: true, writable: true});
  return {
    now: () => now,
    advance: ms => { now += ms; },
    restore: () => Object.defineProperty(globalThis, 'performance', {value: realPerformance, configurable: true, writable: true}),
  };
}

test('synthetic 60s admission deadline: succeeds at 59999ms, rejects at 60000ms, preserves reason', async () => {
  const clock = withClock();
  try {
    let calls = 0;
    const ok = await admission({waitMs: 60000, pollMs: 0})(async () => {
      if (++calls === 1) { clock.advance(59999); throw Error('busy'); }
      return {lease: 'L'};
    }, []);
    assert.equal(ok.lease, 'L');
    let first = true;
    await assert.rejects(admission({waitMs: 60000, pollMs: 0})(async () => {
      if (first) { first = false; clock.advance(60000); throw Error('busy'); }
      return {lease: 'never'};
    }, []), /^Error: busy$/);
    let mfirst = true;
    await assert.rejects(admission({waitMs: 60000, pollMs: 0})(async () => {
      if (mfirst) { mfirst = false; clock.advance(60000); throw Error('memory_pressure'); }
      return {lease: 'never'};
    }, []), /^Error: memory_pressure$/);
  } finally { clock.restore(); }
});

test('picker staging expires after synthetic 600000ms', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const pool = staging();
  const {id} = pool.command('task-a', {action: 'start', size: 1, name: 'x.txt'});
  pool.command('task-a', {action: 'chunk', id, offset: 0, data: 'YQ=='});
  t.mock.timers.tick(599999);
  assert.equal(pool.item('task-a', id).name, 'x.txt');
  t.mock.timers.tick(2);
  assert.throws(() => pool.item('task-a', id));
});

function runtimeFixture(raw) {
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const sent = [];
  let lease = '';
  let takeCount = 0;
  const handlers = {advanceOnTake: null, onTake: null};
  const client = {
    async stream({web, onEvent}) {
      sent.push({op: web.ubuntu, offset: web.offset, lease: web.lease});
      if (web.ubuntu === 'status') return onEvent({web: {ok: true, ubuntu: true, available: true, lease}});
      if (web.ubuntu === 'open') { lease = 'lease-1'; return onEvent({web: {ok: true, ubuntu: true, available: true, lease}}); }
      if (web.ubuntu === 'release') { lease = ''; return onEvent({web: {ok: true, ubuntu: true, available: true, lease}}); }
      if (web.ubuntu === 'plan') return onEvent({web: {ok: true, ubuntu: true}});
      if (web.ubuntu === 'run') return onEvent({web: {ok: true, ubuntu: true, bytes: raw.length, sha256}});
      if (web.ubuntu === 'take') {
        takeCount++;
        if (handlers.onTake) handlers.onTake({web, takeCount});
        const part = raw.subarray(web.offset, Math.min(raw.length, web.offset + 49152));
        if (handlers.advanceOnTake) handlers.advanceOnTake({web, takeCount});
        return onEvent({web: {ok: true, ubuntu: true, data: part.toString('base64')}});
      }
      throw Error('unexpected ' + web.ubuntu);
    },
  };
  return {client, sent, handlers, getLease: () => lease, getTakeCount: () => takeCount};
}
const card = {requestId: 'perm_01234567', action: 'bash', params: {command: 'echo ok'}};

test('synthetic 120s receive transfer deadline: timeout at 120000ms, success at 119999ms', async () => {
  const raw = Buffer.from(JSON.stringify({ok: true, exit_code: 0, stdout: 'x'.repeat(60000), stderr: '', truncated: false}));
  const clock = withClock();
  try {
    const f1 = runtimeFixture(raw);
    f1.handlers.advanceOnTake = ({takeCount}) => { if (takeCount === 1) clock.advance(120000); };
    const s1 = createUbuntuSessions();
    const t1 = await s1.connect({client: f1.client, model: {providerId: 'p', modelId: 'm'}, session: 'timeout', attachments: {items: []}});
    const lease1 = await t1.plan(card);
    const r1 = JSON.parse(await t1.execute({...card, targetVersion: lease1, allow: true}));
    assert.equal(r1.ok, false);
    assert.equal(r1.error, 'transfer_timeout');
    assert.equal(f1.getTakeCount(), 1);
    assert(f1.sent.some(x => x.op === 'release'), 'workspace released after transfer_timeout');
    await s1.release('timeout');

    clock.advance(1); // distinct start window
    const f2 = runtimeFixture(raw);
    f2.handlers.advanceOnTake = ({takeCount}) => { if (takeCount === 1) clock.advance(119999); };
    const s2 = createUbuntuSessions();
    const t2 = await s2.connect({client: f2.client, model: {providerId: 'p', modelId: 'm'}, session: 'ok', attachments: {items: []}});
    const lease2 = await t2.plan(card);
    const r2 = JSON.parse(await t2.execute({...card, targetVersion: lease2, allow: true}));
    assert.equal(r2.ok, true);
    assert.equal(r2.exit_code, 0);
    assert.equal(f2.getTakeCount(), 2);
    await s2.release('ok');
  } finally { clock.restore(); }
});

test('lost take final frame is retried once and replay succeeds; double failure is not looped', async () => {
  const raw = Buffer.from(JSON.stringify({ok: true, exit_code: 0, stdout: 'retry', stderr: '', truncated: false}));
  const f = runtimeFixture(raw);
  let injected = 0;
  f.handlers.onTake = () => { if (injected++ === 0) throw Error('read_interrupted'); };
  const sessions = createUbuntuSessions();
  const task = await sessions.connect({client: f.client, model: {providerId: 'p', modelId: 'm'}, session: 'retry', attachments: {items: []}});
  const lease = await task.plan(card);
  const r = JSON.parse(await task.execute({...card, targetVersion: lease, allow: true}));
  assert.equal(r.ok, true);
  assert.equal(r.stdout, 'retry');
  assert.equal(f.getTakeCount(), 2);

  const f2 = runtimeFixture(raw);
  f2.handlers.onTake = () => { throw Error('read_interrupted'); };
  const s2 = createUbuntuSessions();
  const t2 = await s2.connect({client: f2.client, model: {providerId: 'p', modelId: 'm'}, session: 'retry2', attachments: {items: []}});
  const l2 = await t2.plan(card);
  const r2 = JSON.parse(await t2.execute({...card, targetVersion: l2, allow: true}));
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'read_interrupted');
  assert.equal(f2.getTakeCount(), 2); // original + one retry only
});

test('expired lease / late approval cannot execute on replacement task', async () => {
  const raw = Buffer.from(JSON.stringify({ok: true, exit_code: 0, stdout: 'ok', stderr: '', truncated: false}));
  let lease = '';
  let runs = 0, opens = 0;
  const client = {async stream({web, onEvent}) {
    if (web.ubuntu === 'status') return onEvent({web: {ok: true, ubuntu: true, available: true, lease}});
    if (web.ubuntu === 'open') { lease = 'L' + (++opens); return onEvent({web: {ok: true, ubuntu: true, available: true, lease}}); }
    if (web.ubuntu === 'plan') return onEvent({web: {ok: true, ubuntu: true}});
    if (web.ubuntu === 'release') { lease = ''; return onEvent({web: {ok: true, ubuntu: true, available: true, lease}}); }
    if (web.ubuntu === 'run') { runs++; return onEvent({web: {ok: true, ubuntu: true, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex')}}); }
    if (web.ubuntu === 'take') return onEvent({web: {ok: true, ubuntu: true, data: raw.toString('base64')}});
    throw Error('unexpected');
  }};
  const sessions = createUbuntuSessions();
  const first = await sessions.connect({client, model: {providerId: 'p', modelId: 'm'}, session: 's', attachments: {items: []}});
  const oldLease = await first.plan(card);
  lease = ''; // native expires while task is paused
  const next = await sessions.connect({client, model: {providerId: 'p', modelId: 'm'}, session: 's', attachments: {items: []}});
  assert.match(next.prompt, /expired/i);
  const oldResult = JSON.parse(await next.execute({...card, targetVersion: oldLease, allow: true}));
  assert.equal(oldResult.error, 'workspace_lost');
  assert.equal(runs, 0);
  const newCard = {...card, requestId: 'perm_07654321'};
  const newLease = await next.plan(newCard);
  assert.notEqual(newLease, oldLease);
  const lateOld = JSON.parse(await next.execute({...card, targetVersion: oldLease, allow: true}));
  assert.equal(lateOld.error, 'workspace_lost');
  const mismatchedApproval = JSON.parse(await next.execute({...card, targetVersion: newLease, allow: true}));
  assert.equal(mismatchedApproval.error, 'denied');
  assert.equal(runs, 0);
  await sessions.release('s');
});

test('upload preserves exact bytes and 49152 chunk boundaries for >1MiB synthetic file', async () => {
  const size = 1024 * 1024 + 17;
  const raw = Buffer.alloc(size);
  for (let i = 0; i < size; i++) raw[i] = (i * 31 + 7) & 255;
  const entry = {name: 'big.bin', id: 'big', size, kind: 'reference'};
  const entries = inputs([entry]);
  const chunks = [];
  let sent = 0;
  const send = async (op, {offset, data}) => {
    assert.equal(op, 'append');
    assert.equal(offset, sent);
    const chunk = Buffer.from(data, 'base64');
    assert(chunk.length > 0 && chunk.length <= 49152);
    chunks.push(chunk);
    sent += chunk.length;
    return {offset: sent};
  };
  const attachments = {provider: {async read(id, pos, n) { return raw.subarray(pos, pos + n); }}};
  const hash = createHash('sha256');
  const digest = await upload(send, 'lease', entries, attachments, null, null, hash);
  assert.equal(sent, size);
  assert.equal(Buffer.concat(chunks).compare(raw), 0);
  assert.equal(digest, createHash('sha256').update(raw).digest('hex'));
  assert.equal(chunks.length, Math.ceil(size / 49152));
  assert.equal(chunks.at(-1).length, size % 49152);
});

test('admission queue caps at 8 simultaneous waiters and drains FIFO', async () => {
  const enter = admission({waitMs: 5000, pollMs: 1});
  let busy = true;
  const order = [];
  const sendFor = name => async () => {
    if (busy) throw Error('busy');
    order.push(name);
    return name;
  };
  const waiters = [];
  for (let i = 0; i < 8; i++) waiters.push(enter(sendFor(String(i)), []));
  await new Promise(r => setTimeout(r, 20));
  await assert.rejects(enter(sendFor('9'), []), /^Error: busy$/);
  busy = false;
  const names = await Promise.all(waiters);
  assert.deepEqual(names, ['0', '1', '2', '3', '4', '5', '6', '7']);
  assert.deepEqual(order, ['0', '1', '2', '3', '4', '5', '6', '7']);
});

test('skill bundle normalization binds source, companions, digests and limits', () => {
  const params = {skill: 'demo:report', script: 'main.py', arguments: ['arg1', 'arg 2']};
  const f1 = {path: 'assets/a.txt', base64: Buffer.from('42').toString('base64'), sha256: createHash('sha256').update('42').digest('hex')};
  const req = {path: 'requirements.txt', base64: Buffer.from('sqlite3').toString('base64'), sha256: createHash('sha256').update('sqlite3').digest('hex')};
  const run = normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [f1, req]}));
  assert.equal(run.args.engine, 'python');
  assert.equal(run.args.script, 'main.py');
  assert.equal(run.args.sha256, createHash('sha256').update('print(1)').digest('hex'));
  assert.equal(run.args.files.length, 2);
  assert.equal(run.ms, 120000);
  assert.equal(JSON.parse(run.text).name, 'skill');
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [{...f1, sha256: 'bad'}]})));
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [f1, f1]})));
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [{...f1, path: 'scripts/main.py'}]})));
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [{...f1, path: '../x.txt'}]})));
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [{...f1, base64: 'NDM='}]})));
  const big = Buffer.alloc(122881, 1);
  const bigFile = {path: 'assets/big.bin', base64: big.toString('base64'), sha256: createHash('sha256').update(big).digest('hex')};
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'print(1)', files: [bigFile]})));
  assert.throws(() => normalize('ubuntu_skill', params, () => ({source: 'x'.repeat(65537)})));
  assert.throws(() => normalize('ubuntu_skill', {...params, arguments: new Array(33).fill('x')}, () => 'pass'));
  assert.throws(() => normalize('ubuntu_skill', {...params, arguments: ['x'.repeat(2049)]}, () => 'pass'));
  assert.throws(() => normalize('ubuntu_skill', {...params, source: 'inline'}, () => 'pass'));
  assert.equal(new Set(ubuntuTools.map(t => t.name)).size, ubuntuTools.length);
});

test('plugin skill resource walker enforces path, file-count and byte limits', async () => {
  const tree = new Map([
    ['scripts/main.py', Buffer.from('print(1)')],
    ['assets/a.txt', Buffer.from('42')],
    ['requirements.txt', Buffer.from('sqlite3')],
    ['assets/ignore.bin', Buffer.alloc(0)],
    ['other/skip.txt', Buffer.from('skip')],
    ['scripts/blob.bin', Buffer.from('binary')],
  ]);
  const fakeFs = (root, tree) => ({
    readdir: async (dir, opts) => {
      const rel = dir === root ? '' : dir.slice(root.length + 1);
      const names = new Map();
      for (const key of tree.keys()) {
        if (rel === '') {
          if (!key.includes('/')) names.set(key, {name: key, isFile: () => true, isDirectory: () => false});
          else {
            const first = key.split('/')[0];
            names.set(first, {name: first, isFile: () => false, isDirectory: () => true});
          }
        } else if (key.startsWith(rel + '/') && !key.slice(rel.length + 1).includes('/')) {
          const n = key.slice(rel.length + 1);
          names.set(n, {name: n, isFile: () => true, isDirectory: () => false});
        } else if (key.startsWith(rel + '/')) {
          const rest = key.slice(rel.length + 1);
          if (rest.includes('/')) {
            const d = rest.split('/')[0];
            names.set(d, {name: d, isFile: () => false, isDirectory: () => true});
          }
        }
      }
      if (rel === 'assets') names.set('ignore.bin', {name: 'ignore.bin', isFile: () => true, isDirectory: () => false});
      return [...names.values()];
    },
    readFile: async p => {
      const rel = p.slice(root.length + 1);
      return tree.get(rel) ?? Buffer.alloc(0);
    },
  });
  const files = await skillResources('/root', fakeFs('/root', tree));
  assert(files && files.some(f => f.path === 'scripts/main.py'));
  assert(files.some(f => f.path === 'assets/a.txt'));
  assert(files.some(f => f.path === 'requirements.txt'));
  assert(!files.some(f => f.path === 'other/skip.txt'));
  assert(!files.some(f => f.path === 'scripts/blob.bin'), 'disallowed script extension skipped');
  // file-count limit: 50th file rejects the whole bundle
  const many = new Map();
  for (let i = 0; i < 50; i++) many.set('assets/f' + i + '.txt', Buffer.from('x'));
  assert.equal(await skillResources('/root', fakeFs('/root', many)), null);
  // byte limit > 122880 rejects
  assert.equal(await skillResources('/root', fakeFs('/root', new Map([['assets/big.txt', Buffer.alloc(122881, 1)]]))), null);
  // script size limit: .py over 65536 is skipped, not fatal
  const bigScript = await skillResources('/root', fakeFs('/root', new Map([['scripts/main.py', Buffer.from('print(1)')], ['scripts/big.py', Buffer.alloc(65537, 1)]])));
  assert(bigScript && bigScript.some(f => f.path === 'scripts/main.py'));
  assert(!bigScript.some(f => f.path === 'scripts/big.py'));
  // invalid file name and excessive depth reject
  assert.equal(await skillResources('/root', fakeFs('/root', new Map([['assets/' + 'a'.repeat(97) + '.txt', Buffer.from('x')]]))), null);
  assert.equal(await skillResources('/root', fakeFs('/root', new Map([['scripts/a/b/c/d/e/f/g/h.txt', Buffer.from('x')]]))), null);
});
