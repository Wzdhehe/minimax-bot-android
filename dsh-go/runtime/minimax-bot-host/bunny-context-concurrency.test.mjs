// SPDX-License-Identifier: AGPL-3.0-only
// D3 checks: per-session serialization, session existence CAS, cancellation,
// timeout, model switching, hard-cap loops, concurrent messages, close cleanup
// and real SQLite cross-process crash/restart recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_HARD_CAP_COMPACTIONS, SEGMENT_SUMMARY_HEADINGS, SUMMARY_REQUEST_TIMEOUT_MS,
  createContextCompactor,
} from './bunny-context-compaction.mjs';
import { createContextStore } from './bunny-context-store.mjs';
import { createUsageAnchorStore, hashMessages } from './bunny-context-budget.mjs';

const model = {
  providerId: 'p', modelId: 'm-old', apiFormat: 'openai-completions',
  contextWindow: 100000, maxTokens: 1000, effort: 'none',
};
const newModel = { ...model, modelId: 'm-new', contextWindow: 12000 };
const budget = { availableInputTokens: 6000, triggerTokens: 4500, retainedTargetTokens: 3500 };

function validOutput({ first = '和用户沟通用的语言：中文\n目标：完成任务', ledger = [] } = {}) {
  const headings = SEGMENT_SUMMARY_HEADINGS;
  return [
    `## ${headings[0]}`, first, '',
    `## ${headings[1]}`, '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续下一步。', '',
    `## ${headings[2]}`, '已完成早期整理。', '',
    `## ${headings[3]}`, '（无）', '',
    `## ${headings[4]}`, '主题：上下文 恢复 测试', '',
    '<ledger_delta>',
    ...ledger.map(line => JSON.stringify(line)),
    '</ledger_delta>',
  ].join('\n');
}

function makeTurn(i, { userPrefix = '', user, assistant } = {}) {
  const userContent = user ?? (userPrefix + '问'.repeat(20) + ' ' + i);
  const assistantContent = assistant ?? ('答'.repeat(20) + ' ' + i);
  return {
    turnId: 't' + i, spaceId: null, userMsgId: 'u' + i, userContent,
    assistantMsgIds: ['a' + i], assistantContent, lastMsgId: 'a' + i,
    messages: [
      { role: 'user', content: userContent },
      { role: 'assistant', content: assistantContent },
    ],
  };
}

function makeTurns(count, start = 0) {
  return Array.from({ length: count }, (_, index) => makeTurn(start + index));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitUntil(predicate, { timeoutMs = 2000, stepMs = 5 } = {}) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw Error('wait_until_timeout');
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

test('store commit rejects updates when the session no longer exists', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY)');
  db.exec("INSERT INTO local_runtime_sessions VALUES ('s1')");
  const sessionExists = sessionId => Boolean(db.prepare('SELECT 1 AS present FROM local_runtime_sessions WHERE session_id=?').get(sessionId));
  let noteSeq = 0;
  const store = createContextStore({ db, now: () => 1000, createId: () => 'note_' + (++noteSeq), sessionExists });
  const input = {
    sessionId: 's1', expectedVersion: 0, expectedCutoffMsgId: null,
    cutoffMsgId: 'a1', cutoffTurnId: 't1', coveredTurns: ['u0'], summaryText: validOutput().split('<ledger_delta>')[0].trim(),
    sourceFingerprint: 'fp1', summaryModel: 'p/m', summaryBudgetTokens: 720,
    notes: [{ op: 'add', kind: 'constraint', text: '旧约束', sourceMsgIds: ['u0'] }], nowMs: 1000,
  };
  const first = store.commitCompaction(input);
  assert.equal(first.status, 'committed');
  assert.equal(first.summary.version, 1);
  db.exec("DELETE FROM local_runtime_sessions WHERE session_id='s1'");
  const deleted = store.commitCompaction({ ...input, expectedVersion: 1, expectedCutoffMsgId: 'a1', cutoffMsgId: 'a2' });
  assert.deepEqual(deleted, { status: 'conflict' });
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(store.listNotes('s1').length, 1);
  db.exec("INSERT INTO local_runtime_sessions VALUES ('s1')");
  const second = store.commitCompaction({
    ...input, expectedVersion: 1, expectedCutoffMsgId: 'a1', cutoffMsgId: 'a2',
    notes: [{ op: 'add', kind: 'decision', text: '新决定', sourceMsgIds: ['u1'] }],
  });
  assert.equal(second.status, 'committed');
  assert.equal(second.summary.version, 2);
  assert.equal(store.listNotes('s1').length, 2);
  assert.throws(() => createContextStore({ db, sessionExists: 'bad' }), /context_store_invalid/);
});

test('per-session lock serializes writers while other sessions proceed', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  const gate = deferred();
  const calls = { s1: 0, s1Started: deferred(), s2: 0, s2Done: false };
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      calls[input.sessionId]++;
      if (input.sessionId === 's2') { calls.s2Done = true; return Promise.resolve(validOutput()); }
      calls.s1Started.resolve(input);
      return gate.promise;
    },
    estimateBudget: async () => budget,
    now: () => 2000,
  });
  const first = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第一条', historyComplete: true,
  });
  await calls.s1Started.promise;
  // A second turn for the same session waits behind the active writer.
  let secondSettled = false;
  const second = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第二条', historyComplete: true,
  }).then(value => { secondSettled = true; return value; });
  const other = await compactor.prepareTurn({
    sessionId: 's2', spaceId: null, model, turns, latestUser: '另一会话', historyComplete: true,
  });
  assert.equal(calls.s2, 1);
  assert.equal(calls.s2Done, true);
  assert.equal(other.compaction.status, 'committed', 's2 has independent single-writer state');
  assert.equal(store.getSummary('s2').version, 1);
  assert.equal(calls.s1, 1);
  assert.equal(secondSettled, false, 'same-session prepareTurn is serialized behind the writer');
  gate.resolve(validOutput({
    ledger: [{ op: 'add', kind: 'constraint', text: '保留早期约束', source: 1 }],
  }));
  const firstResult = await first;
  const secondResult = await second;
  assert.equal(firstResult.compaction.status, 'committed');
  assert.ok(calls.s1 >= 1);
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(secondResult.compaction.status, 'not_needed');
  assert.equal(store.getSummary('s1').version, 1, 'second turn reuses the committed summary');
  await compactor.close();
});

test('background compaction does not block send, model switch reuses writer and anchors invalidate', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  const gate = deferred();
  const requests = [];
  const usage = createUsageAnchorStore();
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      requests.push(input);
      if (requests.length === 1) return gate.promise;
      return Promise.resolve(validOutput({ first: '和用户沟通用的语言：中文\n新模型下的摘要' }));
    },
    estimateBudget: async ({ model: selected }) => {
      if (selected.modelId === 'm-old') return { availableInputTokens: 8000, triggerTokens: 4500, retainedTargetTokens: 3500 };
      if (selected.modelId === 'm-new') return budget;
      return { availableInputTokens: 100000, triggerTokens: 90000, retainedTargetTokens: 80000 };
    },
    onCommitted: sessionId => usage.invalidate(sessionId),
    now: () => 2000,
  });
  usage.record({
    sessionId: 's1', model, effort: 'none', system: '', tools: [], contextLimit: model.contextWindow,
    inputTokens: 321, outputTokens: 12, messageCount: 0, messagesHash: hashMessages([]), fixedTokens: 0,
  });
  assert.equal(usage.size, 1);
  const scheduled = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '后台压缩', historyComplete: true,
  });
  assert.equal(scheduled.compaction.status, 'scheduled');
  assert.equal(compactor.hasInflight('s1'), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model.modelId, 'm-old');
  // Model switch during in-flight compaction: new budget is computed and the
  // same writer promise is awaited, never duplicated.
  const switched = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model: newModel, turns, latestUser: '新模型提问', historyComplete: true,
  });
  await waitUntil(() => requests.length === 1);
  assert.equal(requests.length, 1);
  gate.resolve(validOutput({ ledger: [{ op: 'add', kind: 'constraint', text: '旧约束', source: 1 }] }));
  const switchedResult = await switched;
  assert.equal(switchedResult.compaction.status, 'committed');
  assert.equal(requests.length, 1, 'model switch reuses the in-flight compaction request');
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(usage.size, 0, 'committed compaction invalidates usage anchors');
  // Next turn on the smaller window re-compacts with the new model.
  usage.record({
    sessionId: 's1', model: newModel, effort: 'none', system: '', tools: [], contextLimit: newModel.contextWindow,
    inputTokens: 200, outputTokens: 5, messageCount: 0, messagesHash: hashMessages([]), fixedTokens: 0,
  });
  const extended = [...turns, ...makeTurns(80, 100)];
  const smaller = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model: newModel, turns: extended, latestUser: '继续',
    historyComplete: true,
  });
  assert.equal(smaller.compaction.status, 'committed');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].model.modelId, 'm-new');
  assert.equal(store.getSummary('s1').version, 2);
  assert.equal(usage.size, 0);
  assert.equal(extended.length, 180);
  await compactor.close();
});

test('user stop aborts the session summary stream and never commits partial output', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  const seeded = store.commitCompaction({
    sessionId: 's1', expectedVersion: 0, expectedCutoffMsgId: null,
    cutoffMsgId: 'a48', cutoffTurnId: 't48',
    coveredTurns: Array.from({ length: 49 }, (_, i) => 'u' + i),
    summaryText: validOutput({ first: '和用户沟通用的语言：中文\n旧摘要不可丢' }).split('<ledger_delta>')[0].trim(),
    sourceFingerprint: 'fp1', summaryModel: 'p/m', summaryBudgetTokens: 720,
    notes: [{ op: 'add', kind: 'constraint', text: '旧约束', sourceMsgIds: ['u0'] }],
    nowMs: 1000,
  });
  assert.equal(seeded.status, 'committed');
  const extended = [...turns, ...makeTurns(80, 100)];
  let started = deferred();
  let summarySignal;
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      summarySignal = input.signal;
      started.resolve();
      return new Promise(resolve => {
        input.signal.addEventListener('abort', () => resolve(validOutput({
          first: '和用户沟通用的语言：中文\n部分输出', ledger: [{ op: 'add', kind: 'constraint', text: '不应提交', source: 1 }],
        })), { once: true });
      });
    },
    estimateBudget: async () => budget,
    now: () => 2000,
  });
  const controller = new AbortController();
  const pending = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns: extended, latestUser: '停止我',
    signal: controller.signal, historyComplete: true,
  });
  await started.promise;
  assert.ok(summarySignal);
  assert.equal(compactor.abort('s1'), true);
  controller.abort();
  await assert.rejects(pending, /bunny_turn_closed/);
  await waitUntil(() => !compactor.hasInflight('s1'));
  assert.equal(summarySignal.aborted, true);
  const summary = store.getSummary('s1');
  assert.equal(summary.version, 1);
  assert.equal(summary.cutoffMsgId, 'a48');
  assert.ok(summary.summaryText.includes('旧摘要不可丢'));
  const notes = store.listNotes('s1', { includeClosed: true });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, '旧约束');

  // Aborting the compaction without a turn signal leaves the old state and the
  // next explicit turn can compact normally (no automatic retry happened).
  started = deferred();
  summarySignal = undefined;
  let calls = 0;
  const compactor2 = createContextCompactor({
    store,
    requestSummary: input => {
      calls++;
      summarySignal = input.signal;
      started.resolve();
      return new Promise(resolve => {
        input.signal.addEventListener('abort', () => resolve(validOutput({ first: '和用户沟通用的语言：中文\n部分' })), { once: true });
      });
    },
    estimateBudget: async () => budget,
    now: () => 3000,
  });
  const waiting = compactor2.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns: extended, latestUser: '无信号中止', historyComplete: true,
  });
  await started.promise;
  assert.equal(compactor2.abort('s1'), true);
  const aborted = await waiting;
  assert.equal(aborted.compaction.status, 'failed');
  assert.equal(aborted.compaction.reason, 'aborted');
  assert.equal(calls, 1, 'failed summary is not retried automatically');
  assert.equal(summarySignal.aborted, true);
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(store.listNotes('s1').length, 1);
  await compactor.close();
  await compactor2.close();
});

test('summary timeout is enforced, ignores late partial output and preserves state', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  let calls = 0;
  let observedSignal;
  const compactor = createContextCompactor({
    store,
    summaryTimeoutMs: 30,
    requestSummary: input => {
      calls++;
      observedSignal = input.signal;
      return new Promise(() => {});
    },
    estimateBudget: async () => budget,
    now: () => 2000,
  });
  assert.equal(SUMMARY_REQUEST_TIMEOUT_MS, 120000);
  assert.equal(MAX_HARD_CAP_COMPACTIONS, 8);
  const start = Date.now();
  const result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '超时', historyComplete: true,
  });
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 20 && elapsed < 1000, 'timeout fires promptly, elapsed=' + elapsed);
  assert.equal(result.compaction.status, 'failed');
  assert.equal(result.compaction.reason, 'timeout');
  assert.equal(calls, 1);
  assert.equal(observedSignal.aborted, true);
  assert.equal(store.getSummary('s1'), null);
  assert.deepEqual(store.listNotes('s1', { includeClosed: true }), []);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(calls, 1, 'timeout must not schedule a hidden automatic retry');
  await compactor.close();
});

test('close aborts pending background compaction and rejects new work', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  let signal;
  const started = deferred();
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      signal = input.signal;
      started.resolve();
      return new Promise(() => {});
    },
    estimateBudget: async () => ({ availableInputTokens: 8000, triggerTokens: 4500, retainedTargetTokens: 3500 }),
    now: () => 2000,
  });
  const scheduled = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '关闭', historyComplete: true,
  });
  assert.equal(scheduled.compaction.status, 'scheduled');
  await started.promise;
  assert.equal(compactor.hasInflight('s1'), true);
  const start = Date.now();
  await compactor.close();
  assert.ok(Date.now() - start < 1000);
  assert.equal(signal.aborted, true);
  assert.equal(compactor.pendingCount(), 0);
  await assert.rejects(compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '关闭后', historyComplete: true,
  }), /context_closed/);
  await compactor.close();
});

test('hard-cap loop compacts repeatedly until the request fits without touching raw turns', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(180);
  const requests = [];
  const tightModel = { ...model, contextWindow: 6000 };
  const compactor = createContextCompactor({
    store,
    requestSummary: input => {
      requests.push(input);
      return Promise.resolve(validOutput({
        first: '和用户沟通用的语言：中文\n循环压缩摘要 ' + requests.length,
        ledger: requests.length === 1 ? [{ op: 'add', kind: 'constraint', text: '必须保留', source: 1 }] : [],
      }));
    },
    estimateBudget: async () => budget,
    now: () => 2000,
  });
  const result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model: tightModel, turns, latestUser: '超长历史', historyComplete: true,
  });
  assert.ok(requests.length >= 2, 'multiple compactions were needed, got ' + requests.length);
  assert.ok(requests.length <= MAX_HARD_CAP_COMPACTIONS);
  assert.equal(result.compaction.status, 'committed');
  assert.ok(result.estimatedTokens <= budget.availableInputTokens);
  const summary = store.getSummary('s1');
  assert.equal(summary.version, requests.length);
  assert.ok(summary.coveredTurns.length < 180);
  assert.equal(turns.length, 180);
  assert.equal(turns[0].messages[0].content, makeTurn(0).userContent);
  assert.ok(result.history[0].content.includes('循环压缩摘要'));
  const cutoffTurnIndex = turns.findIndex(turn => turn.turnId === summary.cutoffTurnId);
  assert.ok(cutoffTurnIndex >= 0);
  assert.equal(result.history.slice(1)[0].content, turns[cutoffTurnIndex + 1].messages[0].content);
  assert.equal(requests[1].messages.at(-1).content.includes('旧交接摘要'), true);
  await compactor.close();
});

test('concurrent new messages during compaction stay queued as raw suffix after cutoff', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  const extended = [...turns, makeTurn(100, { user: '压缩期间到达的新消息A' }), makeTurn(101, { user: '压缩期间到达的新消息B' })];
  const gate = deferred();
  const started = deferred();
  let requests = 0;
  const compactor = createContextCompactor({
    store,
    requestSummary: () => {
      requests++;
      if (requests === 1) { started.resolve(); return gate.promise; }
      return Promise.resolve(validOutput());
    },
    estimateBudget: async () => budget,
    now: () => 2000,
  });
  const first = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第一轮', historyComplete: true,
  });
  await started.promise;
  let secondSettled = false;
  const second = compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns: extended, latestUser: '第二轮', historyComplete: true,
  }).then(value => { secondSettled = true; return value; });
  assert.equal(secondSettled, false);
  gate.resolve(validOutput({
    first: '和用户沟通用的语言：中文\n压缩前旧消息',
    ledger: [{ op: 'add', kind: 'constraint', text: '早期约束', source: 1 }],
  }));
  const firstResult = await first;
  const secondResult = await second;
  assert.equal(firstResult.compaction.status, 'committed');
  assert.equal(secondResult.compaction.status, 'not_needed');
  assert.equal(requests, 1);
  const historyText = secondResult.history.map(message => String(message.content)).join('\n');
  assert.ok(historyText.includes('压缩前旧消息'));
  assert.ok(historyText.includes('早期约束'));
  assert.ok(historyText.includes('压缩期间到达的新消息A'));
  assert.ok(historyText.includes('压缩期间到达的新消息B'));
  assert.ok(!historyText.includes('问'.repeat(20) + ' 0'), 'covered old turns are not resent raw');
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(extended.length, 102);
  await compactor.close();
});

test('unexpected process exit leaves no partial summary and restart reuses committed state', async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-ctx-'));
  const dbPath = join(dir, 'main.sqlite');
  const storeHref = new URL('./bunny-context-store.mjs', import.meta.url).href;
  const compactionHref = new URL('./bunny-context-compaction.mjs', import.meta.url).href;
  const rawHash = () => {
    const db = new DatabaseSync(dbPath);
    try {
      const rows = db.prepare('SELECT session_id, msg_id, role, msg_content FROM local_runtime_message_rows ORDER BY msg_id').all();
      return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    } finally { db.close(); }
  };
  try {
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY)');
    db.exec("INSERT INTO local_runtime_sessions VALUES ('s1')");
    db.exec('CREATE TABLE local_runtime_message_rows (session_id TEXT, msg_id TEXT, role TEXT, msg_content TEXT, created_at_ms INTEGER, PRIMARY KEY(session_id, msg_id))');
    const insert = db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)');
    for (let i = 0; i < 100; i++) {
      insert.run('s1', 'u' + i, 'user', '问'.repeat(20) + ' ' + i, 1000 + i * 2);
      insert.run('s1', 'a' + i, 'assistant', '答'.repeat(20) + ' ' + i, 1001 + i * 2);
    }
    db.close();
    const beforeHash = rawHash();
    const childScript = `
      import { DatabaseSync } from 'node:sqlite';
      import { createContextStore } from ${JSON.stringify(storeHref)};
      import { createContextCompactor, SEGMENT_SUMMARY_HEADINGS } from ${JSON.stringify(compactionHref)};
      const phase = process.env.BUNNY_CTX_PHASE;
      const db = new DatabaseSync(process.env.BUNNY_CTX_DB);
      const model = { providerId: 'p', modelId: 'm-old', apiFormat: 'openai-completions', contextWindow: 100000, maxTokens: 1000, effort: 'none' };
      const makeTurns = (count, start = 0) => Array.from({ length: count }, (_, i) => {
        const id = start + i;
        return { turnId: 't' + id, spaceId: null, userMsgId: 'u' + id, userContent: '问'.repeat(20) + ' ' + id,
          assistantMsgIds: ['a' + id], assistantContent: '答'.repeat(20) + ' ' + id, lastMsgId: 'a' + id,
          messages: [{ role: 'user', content: '问'.repeat(20) + ' ' + id }, { role: 'assistant', content: '答'.repeat(20) + ' ' + id }] };
      });
      const headings = SEGMENT_SUMMARY_HEADINGS;
      const output = [
        '## ' + headings[0], '和用户沟通用的语言：中文\\n目标：恢复测试', '',
        '## ' + headings[1], '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续。', '',
        '## ' + headings[2], '已完成恢复。', '', '## ' + headings[3], '（无）', '',
        '## ' + headings[4], '主题：恢复 摘要', '', '<ledger_delta>', '</ledger_delta>',
      ].join('\\n');
      if (phase === 'crash') {
        const store = createContextStore({ db, now: () => 1000 });
        const compactor = createContextCompactor({
          store,
          requestSummary: () => {
            process.stdout.write('REQUEST_STARTED\\n');
            setInterval(() => {}, 1000);
            return new Promise(() => {});
          },
          estimateBudget: async () => ({ availableInputTokens: 6000, triggerTokens: 4500, retainedTargetTokens: 3500 }),
          now: () => 2000,
        });
        await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: makeTurns(100), latestUser: '崩溃', historyComplete: true });
        process.exit(2);
      }
      if (phase === 'recover') {
        let calls = 0;
        const store = createContextStore({ db, now: () => 1000 });
        const compactor = createContextCompactor({
          store,
          requestSummary: () => { calls++; return Promise.resolve(output); },
          estimateBudget: async () => ({ availableInputTokens: 6000, triggerTokens: 4500, retainedTargetTokens: 3500 }),
          now: () => 3000,
        });
        const result = await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: makeTurns(100), latestUser: '恢复', historyComplete: true });
        await compactor.close();
        const summary = store.getSummary('s1');
        process.stdout.write(JSON.stringify({ calls, status: result.compaction.status, version: summary?.version, cutoff: summary?.cutoffMsgId, cutoffTurnId: summary?.cutoffTurnId }));
        db.close();
        process.exit(0);
      }
      if (phase === 'restart-read') {
        let calls = 0;
        const store = createContextStore({ db, now: () => 1000 });
        const compactor = createContextCompactor({
          store,
          requestSummary: () => { calls++; return Promise.resolve(output); },
          estimateBudget: async () => ({ availableInputTokens: 100000, triggerTokens: 90000, retainedTargetTokens: 80000 }),
          now: () => 4000,
        });
        const extended = [...makeTurns(100), ...makeTurns(2, 100)];
        const result = await compactor.prepareTurn({ sessionId: 's1', spaceId: null, model, turns: extended, latestUser: '重启后', historyComplete: true });
        await compactor.close();
        process.stdout.write(JSON.stringify({
          calls, status: result.compaction.status, version: store.getSummary('s1')?.version,
          hasSummary: result.history[0]?.content?.includes('<bunny-context-summary>'),
          rawFirst: result.history.slice(1)[0]?.content,
          hasNew: result.history.some(m => m.content === '问'.repeat(20) + ' 100') &&
            result.history.some(m => m.content === '问'.repeat(20) + ' 101'),
        }));
        db.close();
        process.exit(0);
      }
      process.exit(3);
    `;
    const env = (phase) => ({ ...process.env, BUNNY_CTX_PHASE: phase, BUNNY_CTX_DB: dbPath });
    // Phase 1: kill the child while the summary request is in flight.
    const crash = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
      env: env('crash'), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let crashOut = '';
    let crashErr = '';
    const started = deferred();
    crash.stdout.on('data', chunk => {
      crashOut += chunk.toString();
      if (crashOut.includes('REQUEST_STARTED')) started.resolve();
    });
    crash.stderr.on('data', chunk => { crashErr += chunk.toString(); });
    let startupTimer;
    try {
      await Promise.race([
        started.promise,
        new Promise((_, reject) => {
          startupTimer = setTimeout(() =>
            reject(Error('crash child did not start summary: out=' + crashOut + ' err=' + crashErr)), 5000);
        }),
      ]);
    } finally {
      clearTimeout(startupTimer);
    }
    crash.kill('SIGKILL');
    const crashExit = await new Promise(resolve => crash.once('exit', (code, signal) => resolve({ code, signal })));
    assert.ok(crashExit.signal !== null || crashExit.code !== 0, 'crash child must be terminated mid-flight');
    const inspect = new DatabaseSync(dbPath);
    try {
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_checkpoints').get().n, 0);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_summaries').get().n, 0);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM bunny_context_notes').get().n, 0);
      assert.equal(inspect.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { inspect.close(); }
    assert.equal(rawHash(), beforeHash, 'crash left raw message rows untouched');

    // Phase 2: a fresh process recovers from raw history and commits once.
    const recover = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: env('recover'), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(recover.status, 0, recover.stderr);
    const recovered = JSON.parse(recover.stdout.trim().split('\n').at(-1));
    assert.equal(recovered.calls, 1);
    assert.equal(recovered.status, 'committed');
    assert.equal(recovered.version, 1);
    const cutoffIndex = Number(recovered.cutoffTurnId.slice(1));
    assert.ok(Number.isSafeInteger(cutoffIndex) && cutoffIndex > 0 && cutoffIndex < 99);
    assert.equal(recovered.cutoff, 'a' + cutoffIndex);
    assert.equal(rawHash(), beforeHash, 'summary commit never rewrites raw message rows');

    // Damage the derived projection only. A new process must restore both
    // the summary and ledger without a second model call.
    const damaged = new DatabaseSync(dbPath);
    try {
      assert.equal(damaged.prepare('SELECT count(*) AS n FROM bunny_context_checkpoints').get().n, 1);
      damaged.exec("UPDATE bunny_context_summaries SET covered_turns_json='invalid'");
    } finally { damaged.close(); }

    // Phase 3: another fresh process reuses the committed summary without a
    // duplicate summary request or replay of covered raw turns.
    const restart = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: env('restart-read'), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(restart.status, 0, restart.stderr);
    const restarted = JSON.parse(restart.stdout.trim().split('\n').at(-1));
    assert.equal(restarted.calls, 0, 'restart must not resend a summary request');
    assert.equal(restarted.status, 'not_needed');
    assert.equal(restarted.version, 1);
    assert.equal(restarted.hasSummary, true);
    assert.equal(restarted.rawFirst, '问'.repeat(20) + ' ' + (cutoffIndex + 1));
    assert.equal(restarted.hasNew, true);
    assert.equal(rawHash(), beforeHash, 'restart and reads leave raw message rows untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a delayed first summary cannot commit after deletion and the next turn rebuilds from survivors', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db });
  const started = deferred();
  const pending = deferred();
  let calls = 0;
  const turns = makeTurns(100);
  const compactor = createContextCompactor({
    store,
    requestSummary: async input => {
      if (++calls === 1) {
        started.resolve();
        return pending.promise;
      }
      assert.doesNotMatch(JSON.stringify(input.messages), /removed_marker/);
      return validOutput();
    },
    estimateBudget: async () => budget,
  });
  const args = { sessionId:'s1', model, turns, latestUser:'继续' };
  const before = structuredClone(turns);
  before[0].messages[0].content += 'removed_marker';
  const earlier = compactor.prepareTurn({...args,turns:before});
  await started.promise;
  store.invalidateHistory('s1',0,true);
  pending.resolve(validOutput({first:'removed_marker'}));
  assert.equal((await earlier).compaction.status,'conflict');
  assert.equal(store.getSummary('s1'),null);
  const rebuilt = await compactor.prepareTurn({...args,turns:turns.slice(1)});
  assert.equal(rebuilt.compaction.status,'committed');
  assert.doesNotMatch(JSON.stringify(store.getSummary('s1')), /removed_marker/);
  await compactor.close();
  db.close();
});
