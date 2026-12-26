// SPDX-License-Identifier: AGPL-3.0-only
// T15 压缩期间进程终止。
// 执行对象：移动端模块（真实产品函数 + 真实 SQLite 文件 + 真实子进程）。
// 替身：requestSummary 为本地模拟模型；estimateBudget 返回合成预算；临时目录 SQLite。
// 真实产品函数：createContextStore.commitCompaction/getSummary/recover/listNotes、
//   createContextCompactor.prepareTurn。
// 预期依据：官方 SQLite checkpoint 与进程崩溃恢复为 STATIC（docs 10 §X06）；移动端压缩提交使用单事务 CAS +
//   checkpoint 冗余副本：在飞崩溃不留下部分摘要，提交后立即退出可重启复用，派生投影损坏时从 checkpoint 修复。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：原生子进程在摘要请求在飞时被 SIGKILL 后数据库无部分摘要/笔记且 integrity_check ok；
//   重启进程可正常提交一次；提交后进程立即退出，重启直接复用已提交摘要与账本、不重复调用模型；
//   篡改派生摘要行后 getSummary 从 checkpoint 恢复摘要与账本且没有额外模型调用。
// 不能证明：官方 TypeScript checkpoint 协议/恢复实现；真实 Android 进程被系统杀死的全部路径；磁盘损坏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const STORE_URL = new URL('../../../../runtime/minimax-bot-host/bunny-context-store.mjs', import.meta.url).href;
const COMPACTION_URL = new URL('../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs', import.meta.url).href;

const childScript = `
import { DatabaseSync } from 'node:sqlite';
const { createContextStore } = await import(process.env.V3_STORE_URL);
const { createContextCompactor, SEGMENT_SUMMARY_HEADINGS } = await import(process.env.V3_COMPACTION_URL);
const db = new DatabaseSync(process.env.V3_DB);
const phase = process.env.V3_PHASE;
const model = { providerId: 'synthetic', modelId: 'synthetic-main', apiFormat: 'openai-completions', contextWindow: 100000, maxTokens: 1000, effort: 'none' };
const makeTurn = i => ({
  turnId: 't' + i, spaceId: null, userMsgId: 'u' + i, userContent: '合成问题'.repeat(6) + ' ' + i,
  assistantMsgIds: ['a' + i], assistantContent: '合成回答'.repeat(6) + ' ' + i, lastMsgId: 'a' + i,
  messages: [{ role: 'user', content: '合成问题'.repeat(6) + ' ' + i }, { role: 'assistant', content: '合成回答'.repeat(6) + ' ' + i }],
});
const makeTurns = (count, start = 0) => Array.from({ length: count }, (_, i) => makeTurn(start + i));
const h = SEGMENT_SUMMARY_HEADINGS;
const output = [
  '## ' + h[0], '和用户沟通用的语言：中文\\n目标：进程恢复测试\\n持久事实：额度为 500', '',
  '## ' + h[1], '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续。', '',
  '## ' + h[2], '已完成恢复测试。', '', '## ' + h[3], '（无）', '',
  '## ' + h[4], '主题：恢复 摘要 测试', '', '<ledger_delta>',
  JSON.stringify({ op: 'add', kind: 'constraint', text: '持久约束', source: 1 }),
  '</ledger_delta>',
].join('\\n');
const budget = { availableInputTokens: 20000, triggerTokens: 4500, retainedTargetTokens: 3500 };
const store = createContextStore({ db, now: () => 1000 });
if (phase === 'crash') {
  const compactor = createContextCompactor({
    store, now: () => 2000, estimateBudget: async () => budget,
    requestSummary: () => { process.stdout.write('REQUEST_STARTED\\n'); return new Promise(() => {}); },
  });
  await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: makeTurns(100), latestUser: '压缩', historyComplete: true });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
if (phase === 'commit') {
  let calls = 0;
  const compactor = createContextCompactor({
    store, now: () => 2000, estimateBudget: async () => budget,
    requestSummary: () => { calls += 1; return Promise.resolve(output); },
  });
  await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: makeTurns(100), latestUser: '压缩', historyComplete: true });
  const deadline = Date.now() + 5000;
  while ((store.getSummary('s1')?.version ?? 0) < 1) {
    if (Date.now() > deadline) throw Error('commit timeout');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const summary = store.getSummary('s1');
  const notes = store.listNotes('s1').map(n => n.text);
  process.stdout.write('COMMITTED\\n' + JSON.stringify({ calls, version: summary.version, cutoffTurnId: summary.cutoffTurnId, notes }) + '\\n');
  process.exit(0);
}
if (phase === 'restart') {
  let calls = 0;
  const compactor = createContextCompactor({
    store, now: () => 3000,
    estimateBudget: async () => ({ availableInputTokens: 100000, triggerTokens: 90000, retainedTargetTokens: 80000 }),
    requestSummary: () => { calls += 1; return Promise.resolve(output); },
  });
  const extendsTurns = [...makeTurns(100), ...makeTurns(2, 100)];
  const result = await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: extendsTurns, latestUser: '重启后', historyComplete: true });
  await compactor.close();
  const summary = store.getSummary('s1');
  process.stdout.write(JSON.stringify({
    calls, status: result.compaction.status, version: summary?.version, cutoffTurnId: summary?.cutoffTurnId,
    hasSummary: result.history[0]?.content?.includes('<bunny-context-summary>'),
    hasFact: result.history[0]?.content?.includes('持久事实：额度为 500'),
    hasNote: result.history[0]?.content?.includes('持久约束'),
    rawFirst: result.history.slice(1)[0]?.content,
    hasNew: result.history.some(m => m.content === '合成问题'.repeat(6) + ' 100') && result.history.some(m => m.content === '合成问题'.repeat(6) + ' 101'),
    hasOld: result.history.some(m => m.content === '合成问题'.repeat(6) + ' 0'),
  }) + '\\n');
  db.close();
  process.exit(0);
}
process.exit(3);
`;

const envFor = (phase, dbPath) => ({
  ...process.env, V3_STORE_URL: STORE_URL, V3_COMPACTION_URL: COMPACTION_URL, V3_DB: dbPath, V3_PHASE: phase,
});

test('T15 process kill during compaction leaves no partial state; restart reuses committed checkpoint', async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-v3-T15-'));
  const dbPath = join(dir, 'state.sqlite');
  const rawHash = () => {
    const db = new DatabaseSync(dbPath);
    try {
      const rows = db.prepare('SELECT session_id, msg_id, role, msg_content FROM local_runtime_message_rows ORDER BY msg_id').all();
      return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    } finally { db.close(); }
  };
  try {
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE local_runtime_message_rows (session_id TEXT, msg_id TEXT, role TEXT, msg_content TEXT, PRIMARY KEY(session_id, msg_id))');
    const insert = db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?)');
    for (let i = 0; i < 100; i++) {
      insert.run('s1', 'u' + i, 'user', '合成问题'.repeat(6) + ' ' + i);
      insert.run('s1', 'a' + i, 'assistant', '合成回答'.repeat(6) + ' ' + i);
    }
    db.close();
    const before = rawHash();

    const crash = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
      env: envFor('crash', dbPath), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    const started = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('crash child did not reach summary request: ' + out + err)), 8000);
      crash.stdout.on('data', chunk => {
        out += chunk.toString();
        if (out.includes('REQUEST_STARTED')) { clearTimeout(timer); resolve(); }
      });
      crash.stderr.on('data', chunk => { err += chunk.toString(); });
    });
    await started;
    crash.kill('SIGKILL');
    const exit = await new Promise(resolve => crash.once('exit', (code, signal) => resolve({ code, signal })));
    assert.ok(exit.signal === 'SIGKILL', 'child was killed mid-flight: ' + JSON.stringify(exit));
    const inspect = new DatabaseSync(dbPath);
    try {
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_summaries').get().n, 0);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_notes').get().n, 0);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_checkpoints').get().n, 0);
      assert.equal(inspect.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { inspect.close(); }
    assert.equal(rawHash(), before, 'crash did not touch raw rows');

    const commit = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: envFor('commit', dbPath), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(commit.status, 0, commit.stderr);
    assert.match(commit.stdout, /COMMITTED/);
    const committed = JSON.parse(commit.stdout.trim().split('\n').at(-1));
    assert.equal(committed.version, 1);
    assert.equal(committed.calls, 1);
    assert.deepEqual(committed.notes, ['持久约束']);
    assert.equal(rawHash(), before);

    // Corrupt only the derived summary projection; the redundant checkpoint
    // row must repair it on the next process without calling the model.
    const damaged = new DatabaseSync(dbPath);
    try {
      assert.equal(damaged.prepare('SELECT count(*) AS n FROM bunny_context_checkpoints').get().n, 1);
      damaged.exec("UPDATE bunny_context_summaries SET covered_turns_json='invalid'");
    } finally { damaged.close(); }

    const restart = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: envFor('restart', dbPath), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(restart.status, 0, restart.stderr);
    const restarted = JSON.parse(restart.stdout.trim().split('\n').at(-1));
    assert.equal(restarted.calls, 0, 'restart never resends a paid summary request');
    assert.equal(restarted.status, 'not_needed');
    assert.equal(restarted.version, 1);
    assert.equal(restarted.hasSummary, true);
    assert.equal(restarted.hasFact, true);
    assert.equal(restarted.hasNote, true);
    assert.equal(restarted.rawFirst, '合成问题'.repeat(6) + ' ' + (Number(committed.cutoffTurnId.slice(1)) + 1));
    assert.equal(restarted.hasNew, true);
    assert.equal(restarted.hasOld, false);
    assert.equal(rawHash(), before, 'restart leaves raw rows untouched');

    const finalDb = new DatabaseSync(dbPath);
    try {
      const notes = finalDb.prepare('SELECT text, status FROM bunny_context_notes WHERE session_id=?').all('s1');
      assert.deepEqual(notes.map(n => [n.text, n.status]), [['持久约束', 'active']]);
    } finally { finalDb.close(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
