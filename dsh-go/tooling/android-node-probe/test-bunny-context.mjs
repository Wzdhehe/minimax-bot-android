// SPDX-License-Identifier: AGPL-3.0-only
// D3 SQLite integration: two real SQLite files (main message/context DB and
// the separate Bunny store DB) shared across fresh Node processes. Exercises
// compaction during new messages/model switch, cancellation without partial
// writes, stale-version conflicts, session deletion, and restart reuse while
// hashing official-shaped raw message rows before and after.
// Usage: node test-bunny-context.mjs --sqlite-only
// The Linux SQLite FD addon + official lazy-store mode is intentionally not
// accepted here yet; passing fixture arguments exits with a clear blocker so a
// host that lacks the Linux FD setup can never be reported as passing it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const storeHref = pathToFileURL(join(here, '../../runtime/minimax-bot-host/bunny-context-store.mjs')).href;
const compactionHref = pathToFileURL(join(here, '../../runtime/minimax-bot-host/bunny-context-compaction.mjs')).href;

const childScript = `
import { DatabaseSync } from 'node:sqlite';
import { createContextStore } from ${JSON.stringify(storeHref)};
import { createContextCompactor, SEGMENT_SUMMARY_HEADINGS } from ${JSON.stringify(compactionHref)};
const phase = process.env.BUNNY_CTX_PHASE;
const mainPath = process.env.BUNNY_CTX_MAIN;
const bunnyPath = process.env.BUNNY_CTX_BUNNY;
const db = new DatabaseSync(mainPath);
const bunny = new DatabaseSync(bunnyPath);
const marker = bunny.prepare("SELECT v FROM bunny_meta WHERE k='created'").get();
if (!marker || marker.v !== '1') throw Error('bunny_store_marker_missing');
bunny.close();
const model = { providerId: 'p', modelId: 'm-old', apiFormat: 'openai-completions', contextWindow: 100000, maxTokens: 1000, effort: 'none' };
const newModel = { ...model, modelId: 'm-new', contextWindow: 12000 };
const makeTurns = (count, start = 0) => Array.from({ length: count }, (_, i) => {
  const id = start + i;
  return { turnId: 't' + id, spaceId: null, userMsgId: 'u' + id, userContent: '问'.repeat(20) + ' ' + id,
    assistantMsgIds: ['a' + id], assistantContent: '答'.repeat(20) + ' ' + id, lastMsgId: 'a' + id,
    messages: [{ role: 'user', content: '问'.repeat(20) + ' ' + id }, { role: 'assistant', content: '答'.repeat(20) + ' ' + id }] };
});
const headings = SEGMENT_SUMMARY_HEADINGS;
const valid = (first, ledger = []) => [
  '## ' + headings[0], '和用户沟通用的语言：中文\\n' + first, '',
  '## ' + headings[1], '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续。', '',
  '## ' + headings[2], '已完成整理。', '', '## ' + headings[3], '（无）', '',
  '## ' + headings[4], '主题：摘要 恢复', '', '<ledger_delta>',
  ...ledger.map(item => JSON.stringify(item)),
  '</ledger_delta>',
].join('\\n');
function deferred() { let resolve; const promise = new Promise(res => { resolve = res; }); return { promise, resolve }; }

if (phase === 'run') {
  const store = createContextStore({ db, now: () => 1000 });
  const gate = deferred();
  const calls = [];
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      calls.push(input);
      if (calls.length === 1) return gate.promise;
      return new Promise(resolve => {
        input.signal.addEventListener('abort', () => resolve(valid('部分输出不应提交')), { once: true });
      });
    },
    estimateBudget: async ({ model: selected }) => selected.modelId === 'm-old'
      ? { availableInputTokens: 8000, triggerTokens: 4500, retainedTargetTokens: 3500 }
      : { availableInputTokens: 6000, triggerTokens: 4500, retainedTargetTokens: 3500 },
    now: () => 2000,
  });
  const initial = await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model,
    turns: makeTurns(100), latestUser: '后台压缩', historyComplete: true });
  if (initial.compaction.status !== 'scheduled') throw Error('expected scheduled');
  // Concurrent new messages arrive while compaction is in flight.
  const insert = db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)');
  for (const id of [100, 101]) {
    insert.run('s1', 'u' + id, 'user', '问'.repeat(20) + ' ' + id, 5000 + id * 2);
    insert.run('s1', 'a' + id, 'assistant', '答'.repeat(20) + ' ' + id, 5001 + id * 2);
  }
  const extended = makeTurns(102);
  const switched = compactor.prepareTurn({ sessionId: 's1', spaceId: null, model: newModel,
    turns: extended, latestUser: '切模型提问', historyComplete: true });
  await new Promise(resolve => setTimeout(resolve, 20));
  if (calls.length !== 1) throw Error('model switch must reuse in-flight summary');
  gate.resolve(valid('第一段摘要', [{ op: 'add', kind: 'constraint', text: '保留约束', source: 1 }]));
  const committed = await switched;
  if (committed.compaction.status !== 'committed') throw Error('expected committed');
  const historyText = committed.history.map(message => String(message.content)).join('\\n');
  if (!historyText.includes('<bunny-context-summary>')) throw Error('summary block missing');
  if (!historyText.includes('问'.repeat(20) + ' 100') || !historyText.includes('问'.repeat(20) + ' 101')) {
    throw Error('new messages missing from raw suffix');
  }
  const summaryAfterFirst = store.getSummary('s1');
  if (summaryAfterFirst.version !== 1) throw Error('unexpected version');
  // Stop while a second compaction stream is in flight: partial output must
  // never be committed and the old summary stays intact.
  const controller = new AbortController();
  const canceling = compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: makeTurns(180),
    latestUser: '取消', signal: controller.signal, historyComplete: true });
  for (let i = 0; i < 100 && calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  if (calls.length !== 2) throw Error('second compaction did not start');
  compactor.abort('s1');
  controller.abort();
  let cancelRejected = false;
  try { await canceling; } catch (error) { cancelRejected = error.message === 'bunny_turn_closed'; }
  if (!cancelRejected) throw Error('cancel did not reject');
  const afterCancel = store.getSummary('s1');
  if (afterCancel.version !== 1 || !afterCancel.summaryText.includes('第一段摘要')) throw Error('cancel changed summary');
  if (store.listNotes('s1', { includeClosed: true }).length !== 1) throw Error('cancel added notes');
  await compactor.close();
  db.close();
  process.stdout.write(JSON.stringify({ calls: calls.length, version: summaryAfterFirst.version, canceled: true }));
  process.exit(0);
}
if (phase === 'conflict') {
  const db2 = new DatabaseSync(mainPath);
  const store1 = createContextStore({ db, now: () => 1000,
    sessionExists: id => Boolean(db.prepare('SELECT 1 AS p FROM local_runtime_sessions WHERE session_id=?').get(id)) });
  const store2 = createContextStore({ db: db2, now: () => 1000,
    sessionExists: id => Boolean(db2.prepare('SELECT 1 AS p FROM local_runtime_sessions WHERE session_id=?').get(id)) });
  const base = store1.getSummary('s1');
  const request = (text) => ({
    sessionId: 's1', expectedVersion: base.version, expectedCutoffMsgId: base.cutoffMsgId,
    cutoffMsgId: 'a70', cutoffTurnId: 't70', coveredTurns: [...base.coveredTurns, 'u70'],
    summaryText: valid(text).split('<ledger_delta>')[0].trim(), sourceFingerprint: 'fp-' + text,
    summaryModel: 'p/m-new', summaryBudgetTokens: 720,
    notes: [{ op: 'update', id: store1.listNotes('s1')[0].id, text: text, sourceMsgIds: ['u70'] }],
    nowMs: 3000,
  });
  const first = store1.commitCompaction(request('冲突甲'));
  if (first.status !== 'committed' || first.summary.version !== base.version + 1) throw Error('first conflict commit failed');
  const stale = store2.commitCompaction(request('冲突乙'));
  if (stale.status !== 'conflict') throw Error('stale version was not rejected');
  if (!store1.getSummary('s1').summaryText.includes('冲突甲')) throw Error('stale commit overwrote summary');
  db.prepare("DELETE FROM local_runtime_sessions WHERE session_id='s1'").run();
  const deleted = store1.commitCompaction({
    ...request('删除后'), expectedVersion: store1.getSummary('s1').version,
    expectedCutoffMsgId: store1.getSummary('s1').cutoffMsgId,
    notes: [],
  });
  if (deleted.status !== 'conflict') throw Error('deleted session accepted summary');
  db.prepare("INSERT INTO local_runtime_sessions VALUES ('s1')").run();
  if (store1.getSummary('s1').version !== base.version + 1) throw Error('deleted session changed version');
  db2.close();
  db.close();
  process.stdout.write(JSON.stringify({ version: base.version + 1, staleRejected: true, deletedRejected: true }));
  process.exit(0);
}
if (phase === 'restart') {
  let calls = 0;
  const store = createContextStore({ db, now: () => 1000 });
  const stored = store.getSummary('s1');
  if (!stored || stored.version !== 2) throw Error('committed summary missing after restart');
  const compactor = createContextCompactor({
    store,
    requestSummary: () => { calls++; return Promise.resolve(valid('不应再次压缩')); },
    estimateBudget: async () => ({ availableInputTokens: 100000, triggerTokens: 90000, retainedTargetTokens: 80000 }),
    now: () => 4000,
  });
  const turns = makeTurns(100);
  const result = await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model: newModel,
    turns, latestUser: '重启继续', historyComplete: true });
  await compactor.close();
  if (calls !== 0 || result.compaction.status !== 'not_needed') throw Error('restart duplicated compaction');
  const summaryText = result.history[0]?.content ?? '';
  if (!summaryText.includes('<bunny-context-summary>') || !summaryText.includes('冲突甲')) {
    throw Error('restart did not reuse committed summary');
  }
  const rawText = result.history.slice(1).map(message => message.content).join('\\n');
  const cutoffId = stored.cutoffTurnId;
  const cutoffIndex = Number(cutoffId.slice(1));
  if (!rawText.includes('问'.repeat(20) + ' ' + (cutoffIndex + 1))) throw Error('raw suffix missing after restart');
  if (rawText.includes('问'.repeat(20) + ' 0')) throw Error('covered raw turn replayed after restart');
  if (store.listNotes('s1').length !== 1 || store.listNotes('s1')[0].text !== '冲突甲') throw Error('ledger mismatch');
  db.close();
  process.stdout.write(JSON.stringify({ calls, status: result.compaction.status, version: stored.version, cutoff: cutoffId }));
  process.exit(0);
}
process.exit(3);
`;

const args = process.argv.slice(2);
if (args.length && !(args.length === 1 && args[0] === '--sqlite-only')) {
  console.error('BLOCKED: Linux SQLite FD addon + official lazy-store context integration is not available on this host; ' +
    'run with --sqlite-only for the host-independent real SQLite dual-file multi-process check.');
  process.exit(2);
}

const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-ctx-int-'));
const mainPath = join(dir, 'main.sqlite');
const bunnyPath = join(dir, 'bunny.sqlite');
const rawRows = () => {
  const db = new DatabaseSync(mainPath);
  try {
    return db.prepare('SELECT session_id, msg_id, role, msg_content, created_at_ms FROM local_runtime_message_rows ORDER BY created_at_ms, msg_id').all();
  } finally { db.close(); }
};
const hashRows = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const bunnyHash = () => {
  const db = new DatabaseSync(bunnyPath);
  try { return createHash('sha256').update(JSON.stringify(db.prepare('SELECT k, v FROM bunny_meta ORDER BY k').all())).digest('hex'); }
  finally { db.close(); }
};
try {
  const main = new DatabaseSync(mainPath);
  main.exec('CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY)');
  main.exec("INSERT INTO local_runtime_sessions VALUES ('s1')");
  main.exec('CREATE TABLE local_runtime_message_rows (session_id TEXT, msg_id TEXT, role TEXT, msg_content TEXT, created_at_ms INTEGER, PRIMARY KEY(session_id, msg_id))');
  const insert = main.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)');
  for (let i = 0; i < 100; i++) {
    insert.run('s1', 'u' + i, 'user', '问'.repeat(20) + ' ' + i, 1000 + i * 2);
    insert.run('s1', 'a' + i, 'assistant', '答'.repeat(20) + ' ' + i, 1001 + i * 2);
  }
  main.close();
  const bunny = new DatabaseSync(bunnyPath);
  bunny.exec('CREATE TABLE bunny_meta (k TEXT PRIMARY KEY, v TEXT)');
  bunny.exec("INSERT INTO bunny_meta VALUES ('created', '1')");
  bunny.close();
  const rawBefore = rawRows();
  const bunnyBefore = bunnyHash();
  const env = phase => ({ ...process.env, BUNNY_CTX_PHASE: phase, BUNNY_CTX_MAIN: mainPath, BUNNY_CTX_BUNNY: bunnyPath });
  const runPhase = phase => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: env(phase), encoding: 'utf8', timeout: 20000,
    });
    assert.equal(result.status, 0, phase + ': ' + result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').at(-1));
  };
  const ran = runPhase('run');
  assert.deepEqual(ran, { calls: 2, version: 1, canceled: true });
  const rawAfterRun = rawRows();
  assert.equal(rawAfterRun.length, 204, 'two new raw turns were appended during compaction');
  assert.deepEqual(rawAfterRun.slice(0, 200), rawBefore, 'pre-existing raw rows were not rewritten');
  const rawRunHash = hashRows(rawAfterRun);
  const conflict = runPhase('conflict');
  assert.deepEqual(conflict, { version: 2, staleRejected: true, deletedRejected: true });
  const restart = runPhase('restart');
  assert.equal(restart.calls, 0);
  assert.equal(restart.status, 'not_needed');
  assert.equal(restart.version, 2);
  assert.match(restart.cutoff, /^t70$/);
  assert.equal(hashRows(rawRows()), rawRunHash, 'raw message rows unchanged across conflict and restart');
  assert.equal(bunnyHash(), bunnyBefore, 'separate bunny store untouched');
  const verify = new DatabaseSync(mainPath);
  try {
    assert.equal(verify.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(verify.prepare('SELECT count(*) AS n FROM local_runtime_message_rows').get().n, 204);
    assert.equal(verify.prepare('SELECT count(*) AS n FROM bunny_context_summaries').get().n, 1);
    assert.equal(verify.prepare('SELECT count(*) AS n FROM bunny_context_notes').get().n, 1);
  } finally { verify.close(); }
  const other = new DatabaseSync(bunnyPath);
  try {
    assert.equal(other.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'bunny_context%'").get().n, 0);
  } finally { other.close(); }
  console.log('PASS: Bunny context SQLite dual-file multi-process integration (new-message send during compaction, model switch, cancel without partial commit, version/session conflict, restart reuse, raw row hash unchanged)');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
