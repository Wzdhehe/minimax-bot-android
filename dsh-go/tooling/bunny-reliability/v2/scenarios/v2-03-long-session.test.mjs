// SPDX-License-Identifier: AGPL-3.0-only
// V2.2 long sessions: 100 / 1,000 / 10,000 / 50,000 / 100,000 messages on the
// real history APIs (list/search/read/preview) with unique Atlas markers.
// Host-only Linux execution; in-memory synthetic rows, not real user data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { attachTransactions } from '../../helpers/common.mjs';
import {
  createHistoryTables, seedMainHistory, createHistoryWorld,
} from '../../helpers/synthetic-history.mjs';
import { seedSmallHistory } from '../helpers/scale-history.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import {
  SEGMENT_SUMMARY_HEADINGS, createContextCompactor, summaryBudgetTokensFor,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { makeTempDir } from '../../helpers/common.mjs';

function openDb() {
  const db = new DatabaseSync(':memory:');
  attachTransactions(db);
  return db;
}

function saveBench(name, payload) {
  const dir = process.env.V2_RESULT_DIR;
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name + '.json'), JSON.stringify(payload, null, 2) + '\n');
  } catch {}
}

test('V2-03 history scales 100/1k/10k/50k/100k: paginate, search, read, delete recent', { timeout: 280000 }, async () => {
  const sizes = [100, 1000, 10000, 50000, 100000];
  const measurements = [];
  for (const size of sizes) {
    const db = openDb();
    try {
      createHistoryTables(db);
      const seeded = size < 1000
        ? seedSmallHistory(db, { turns: size / 2 })
        : seedMainHistory(db, { turns: size / 2 });
      const rows = db.prepare('SELECT count(*) c, sum(length(cast(data_json AS blob))) bytes FROM local_runtime_message_rows').get();
      assert.equal(rows.c, size, size + ' message rows seeded');
      const store = createContextStore({ db, now: () => 1000 });
      const world = createHistoryWorld({ db, contextStore: store, budget: () => 1_000_000 });

      let t0 = performance.now();
      const first = await world.list();
      const firstListMs = performance.now() - t0;
      assert.equal(first.items.length, 30, size + ': first page has 30 items');
      assert.ok(first.next_cursor, size + ': history paginates');
      assert.equal(first.stats.messages, rows.bytes, size + ': stats.messages reports stored byte sum');

      t0 = performance.now();
      const recent = await world.list({ query: seeded.recentMarker });
      const recentMs = performance.now() - t0;
      assert.equal(recent.items.length, 1, size + ': recent marker found on first page');
      assert.equal(recent.items[0].state, 'raw', size + ': recent marker is raw, not unknown');
      assert.equal(recent.items[0].lock, null, size + ': recent marker is not locked');

      t0 = performance.now();
      const oldest = await world.searchAll({ query: seeded.earlyMarker }, 80);
      const oldestMs = performance.now() - t0;
      assert.equal(oldest.items.length, 1, size + ': early marker found by full search');
      assert.ok(oldest.items[0].message_id, size + ': early search returns a stable message id');
      assert.ok(oldest.pages <= 80, size + ': early search stays within the page budget');

      const readBack = await world.api.handle({ op: 'read', message_id: oldest.items[0].message_id, around: 1 });
      assert.match(readBack.item.text, /Atlas 早期合同 编号 7319/, size + ': read back the early message by id');
      assert.ok(Array.isArray(readBack.before) && Array.isArray(readBack.after));

      const rawRows = db.prepare(
        "SELECT count(*) c FROM local_runtime_message_rows WHERE instr(CAST(data_json AS TEXT), ?) > 0").get(seeded.earlyMarker).c;
      assert.equal(rawRows, 1, size + ': original raw marker row is intact after search');

      const preview = await world.preview([recent.items[0].message_id]);
      assert.equal(preview.messages, 1, size + ': recent raw message can be previewed for deletion');
      const removed = await world.remove(preview.token);
      assert.equal(removed.deleted, 1, size + ': recent raw message can be selectively deleted');
      const after = db.prepare('SELECT count(*) c FROM local_runtime_message_rows WHERE msg_id = ?').get(seeded.recentMessageId).c;
      assert.equal(after, 0, size + ': deleted row is gone from the raw table');

      measurements.push({
        messages: size, firstListMs: +firstListMs.toFixed(1), recentSearchMs: +recentMs.toFixed(1),
        oldestSearchMs: +oldestMs.toFixed(1), oldestSearchPages: oldest.pages,
        bytes: rows.bytes, rssMb: Math.round(process.memoryUsage().rss / 1048576),
      });
    } finally {
      db.close();
    }
  }
  assert.equal(measurements.length, sizes.length);
  assert.ok(measurements.at(-1).oldestSearchPages > measurements[0].oldestSearchPages,
    '100k search requires more cursor pages than 100');
  console.log('V2BENCH ' + JSON.stringify({ kind: 'long-session-scale', measurements }));
  saveBench('long-session-scale', { kind: 'long-session-scale', measurements });
});

function markerTurn(index, earlyTurn, recentTurn, earlyMarker, recentMarker) {
  const userContent = index === earlyTurn ? earlyMarker + ' 请归档。'
    : index === recentTurn ? recentMarker + ' 请核对。'
      : '请处理第 ' + index + ' 项任务，参考合同 C-' + index + ' 并继续整理。';
  const assistantContent = '已完成第 ' + index + ' 项，记录编号 R-' + index + '。';
  return {
    turnId: 't' + index, spaceId: null,
    userMsgId: 'u' + index, userContent,
    assistantMsgIds: ['a' + index], assistantContent, lastMsgId: 'a' + index,
    messages: [{ role: 'user', content: userContent }, { role: 'assistant', content: assistantContent }],
  };
}

function summaryReply(marker, first, ledger = []) {
  const headings = SEGMENT_SUMMARY_HEADINGS;
  return [
    '## ' + headings[0], '和用户沟通用的语言：中文\n目标：整理季度报表\n' + first, '',
    '## ' + headings[1], '任务照常进行，不要从头开始。继续核对数据。', '',
    '## ' + headings[2], '已完成上一阶段的整理。', '',
    '## ' + headings[3], '（无）', '',
    '## ' + headings[4], '主题：季度报表 中文 表格 ' + marker, '',
    '<ledger_delta>', ...ledger.map(line => JSON.stringify(line)), '</ledger_delta>',
  ].join('\n');
}

const COMPACT_MODEL = {
  providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-completions',
  contextWindow: 100000, maxTokens: 1000, effort: 'none',
};
const COMPACT_BUDGET = { availableInputTokens: 16000, triggerTokens: 12000, retainedTargetTokens: 6000 };

test('V2-03 four layers stay distinct: raw row, history search, model context, summary and ledger', async () => {
  const db = openDb();
  try {
    createHistoryTables(db);
    const seeded = seedMainHistory(db, { turns: 500 });
    const store = createContextStore({ db, now: () => 1000 });
    const world = createHistoryWorld({ db, contextStore: store, budget: () => 1_000_000 });

    // Layer 1: original raw database record.
    const rawCount = () => db.prepare(
      "SELECT count(*) c FROM local_runtime_message_rows WHERE instr(CAST(data_json AS TEXT), ?) > 0").get(seeded.earlyMarker).c;
    assert.equal(rawCount(), 1, 'layer 1: raw row exists before compaction');

    // Layer 2: reachable through history search.
    const found = await world.searchAll({ query: seeded.earlyMarker }, 80);
    assert.equal(found.items.length, 1, 'layer 2: early marker reachable by history search');
    assert.match(found.items[0].snippet, /Atlas 早期合同 编号 7319/);

    // Layer 3: whether it is in the current model context.
    const requests = [];
    const compactor = createContextCompactor({
      store, now: () => 5000 + requests.length,
      requestSummary: async input => {
        requests.push(input);
        return requests.length === 1
          ? summaryReply('ALPHA-001', '摘要标记 ALPHA-001', [
            { op: 'add', kind: 'constraint', text: '最终报告必须使用中文', source: 1 },
            { op: 'add', kind: 'open_question', text: '待办：确认 4 月发票是否已寄出', source: 2 },
          ])
          : summaryReply('BETA-002', '摘要标记 BETA-002 第二阶段', [
            { op: 'add', kind: 'decision', text: '使用季度报表.csv 作为最终数据源', source: 2 },
          ]);
      },
      estimateBudget: async () => COMPACT_BUDGET,
    });
    const turns = Array.from({ length: 500 }, (_, i) => markerTurn(i, 7, 496, seeded.earlyMarker, seeded.recentMarker));
    const prepared = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model: COMPACT_MODEL, turns, latestUser: '请继续', historyComplete: true,
    });
    assert.equal(prepared.compaction.status, 'committed');
    assert.ok(requests.length >= 1, 'compaction requested a summary');
    const contextText = prepared.history.map(m => m.content).join('\n');
    assert.match(contextText, /摘要标记 ALPHA-001|摘要标记 BETA-002/, 'layer 3: summary block is injected into model context');
    assert.equal(contextText.split('摘要标记 ALPHA-001').length - 1 <= 1, true, 'summary block injected at most once');
    assert.ok(prepared.history.some(m => m.content.includes(seeded.recentMarker)),
      'layer 3: recent raw turn remains in current model context');
    assert.ok(!prepared.history.some(m => m.content.includes('请处理第 0 项任务')),
      'layer 3: compacted oldest turns are no longer raw context');

    // Layer 4: recoverable from summary and ledger.
    assert.match(store.getSummary('chat').summaryText, /ALPHA-001|BETA-002/);
    const notes = store.listNotes('chat');
    assert.ok(notes.some(note => note.text === '最终报告必须使用中文'), 'layer 4: constraint ledger item recovered');
    assert.ok(notes.some(note => note.text === '待办：确认 4 月发票是否已寄出'), 'layer 4: open question recovered');
    assert.ok(notes.some(note => note.text === '使用季度报表.csv 作为最终数据源'), 'layer 4: decision recovered');
    assert.match(contextText, /待办：确认 4 月发票是否已寄出/, 'layer 4: ledger item injected into context');

    // Layer 1 remains true after compaction: the raw row was never deleted.
    assert.equal(rawCount(), 1, 'layer 1: raw row still exists after compaction');
    const stillFound = await world.searchAll({ query: seeded.earlyMarker }, 80);
    assert.equal(stillFound.items.length, 1, 'layer 2: history search still finds the raw row after compaction');
    await compactor.close();
  } finally {
    db.close();
  }
});

test('V2-03 compaction cancelled mid-request leaves summary and ledger untouched and recovers', async () => {
  const temp = makeTempDir('bunny-v2-compact-cancel-');
  let db = new DatabaseSync(temp.path('context.db'));
  attachTransactions(db);
  try {
    let seq = 0;
    const store = createContextStore({ db, now: () => 2000 + (++seq), createId: () => 'note_' + (++seq) });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let started;
    const startedPromise = new Promise(resolve => { started = resolve; });
    const requests = [];
    const compactor = createContextCompactor({
      store, now: () => 5000 + requests.length,
      requestSummary: async input => {
        requests.push(input);
        if (requests.length === 1) {
          started();
          await gate;
        }
        return summaryReply(requests.length === 1 ? 'ALPHA-CANCEL' : 'ALPHA-RECOVER', '摘要 ' + requests.length, [
          { op: 'add', kind: 'constraint', text: '约束 ' + requests.length, source: 1 },
        ]);
      },
      estimateBudget: async () => COMPACT_BUDGET,
    });
    const turns = Array.from({ length: 500 }, (_, i) => markerTurn(i, 7, 496, 'EARLY-MARK', 'RECENT-MARK'));
    const controller = new AbortController();
    const pending = compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model: COMPACT_MODEL, turns, latestUser: '请继续',
      historyComplete: true, signal: controller.signal,
    });
    await startedPromise;
    controller.abort();
    let outcome, error;
    try { outcome = await pending; } catch (caught) { error = caught; }
    release();
    const cancelled = Boolean(error) || outcome?.compaction?.status === 'failed';
    assert.equal(cancelled, true, 'cancelled compaction must not report committed');
    if (outcome?.compaction) assert.notEqual(outcome.compaction.status, 'committed');
    assert.equal(store.getSummary('chat') ?? null, null, 'no summary was committed by the cancelled compaction');
    assert.equal(store.listNotes('chat').length, 0, 'no ledger item leaked from the cancelled compaction');
    // Retry after cancellation must recover and commit a summary.
    const recovered = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model: COMPACT_MODEL, turns, latestUser: '请继续', historyComplete: true,
    });
    assert.equal(recovered.compaction.status, 'committed', 'a later attempt recovers after cancellation');
    assert.match(store.getSummary('chat').summaryText, /ALPHA-RECOVER/);
    await compactor.close();
  } finally {
    try { db.close(); } catch {}
    temp.cleanup();
  }
});

test('V2-03 shrinking the model context window forces a smaller injected context, never a silent overflow', async () => {
  const db = openDb();
  try {
    createHistoryTables(db);
    let seq = 0;
    const store = createContextStore({ db, now: () => 2000 + (++seq), createId: () => 'note_' + (++seq) });
    const requests = [];
    const compactor = createContextCompactor({
      store, now: () => 5000 + requests.length,
      requestSummary: async () => {
        requests.push(1);
        return summaryReply('SHRINK-' + requests.length, '摘要 ' + requests.length, []);
      },
      estimateBudget: async () => COMPACT_BUDGET,
    });
    const turns = Array.from({ length: 500 }, (_, i) => markerTurn(i, 7, 496, 'EARLY-MARK', 'RECENT-MARK'));
    const big = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model: COMPACT_MODEL, turns, latestUser: '继续', historyComplete: true,
    });
    assert.equal(big.compaction.status, 'committed');
    const bigRaw = big.rawTurns.length;
    const smallModel = { ...COMPACT_MODEL, contextWindow: 4096 };
    let small, smallError;
    try {
      small = await compactor.prepareTurn({
        sessionId: 'chat', spaceId: null, model: smallModel, turns, latestUser: '继续', historyComplete: true,
      });
    } catch (caught) { smallError = caught; }
    if (smallError) {
      assert.match(String(smallError.message), /context_window_too_small|request_too_large|compact/);
    } else if (small.compaction.status === 'failed') {
      assert.ok(['invalid_format', 'timeout', 'aborted', 'summary_request_failed', 'no_progress', 'budget_too_small'].includes(small.compaction.reason), 'explicit failure reason: ' + small.compaction.reason);
    } else {
      assert.ok(small.rawTurns.length <= bigRaw, 'smaller window never keeps more raw turns than the larger window');
      assert.ok(small.history[0].content.includes('SHRINK-'), 'summary block survives the smaller window');
    }
    await compactor.close();
  } finally {
    db.close();
  }
});
