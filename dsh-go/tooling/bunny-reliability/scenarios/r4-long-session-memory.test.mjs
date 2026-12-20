// SPDX-License-Identifier: AGPL-3.0-only
// R4: long sessions and memory pressure. Synthetic 1k/10k/50k message
// histories, tool records, attachments, multiple context compactions,
// selective history deletion, curated memory and work-ledger recovery.
// Host-only tests on Linux; not an Android device term.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { attachTransactions, makeTempDir } from '../helpers/common.mjs';
import {
  createHistoryTables, seedMainHistory, seedTaskHistory, createHistoryWorld,
} from '../helpers/synthetic-history.mjs';
import { createContextStore } from '../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import {
  SEGMENT_SUMMARY_HEADINGS, createContextCompactor, summaryBudgetTokensFor,
} from '../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { createBunnyNotes } from '../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createMaintenance } from '../../../runtime/minimax-bot-host/bunny-maintenance.mjs';

function openDb() {
  const db = new DatabaseSync(':memory:');
  attachTransactions(db);
  return db;
}

test('R4 1k, 10k and 50k message histories page, search and stay free of tool bytes', async () => {
  const sizes = [1000, 10000, 50000];
  const measurements = [];
  for (const messageCount of sizes) {
    const db = openDb();
    try {
      createHistoryTables(db);
      const task = seedTaskHistory(db, { turns: 40 });
      const seeded = seedMainHistory(db, { turns: messageCount / 2 });
      const contextStore = createContextStore({ db, now: () => 1000 });
      const world = createHistoryWorld({
        db, contextStore,
        tasks: [{ sessionId: task.sessionId, title: 'Atlas 分析', state: 'completed' }],
      });

      const firstStart = performance.now();
      const first = await world.list();
      const firstMs = performance.now() - firstStart;
      assert.equal(first.items.length, 30);
      assert.ok(first.next_cursor, 'large history paginates');
      const expectedBytes = db.prepare(
        'SELECT sum(length(cast(data_json AS blob))) AS n FROM local_runtime_message_rows').get().n;
      assert.equal(first.stats.messages, expectedBytes, 'stats report stored message bytes');
      assert.ok(first.stats.messages > messageCount, 'seeded history is present');
      assert.equal(first.stats.attachments, 128);
      assert.ok(first.tasks.some(item => item.id === task.sessionId));

      const recentStart = performance.now();
      const recent = await world.list({ query: seeded.recentMarker });
      const recentMs = performance.now() - recentStart;
      assert.equal(recent.items.length, 1, 'recent marker found on first page');
      const recentItem = recent.items[0];
      assert.equal(recentItem.role, 'user');
      assert.match(recentItem.snippet, /Atlas 近期交付 编号 9527/);
      assert.ok(recentItem.offset >= 0);
      assert.equal(recentItem.session, 'chat');

      const oldStart = performance.now();
      const oldest = await world.searchAll({ query: seeded.earlyMarker }, 80);
      const oldestMs = performance.now() - oldStart;
      assert.equal(oldest.items.length, 1, 'oldest marker found after paging');
      assert.match(oldest.items[0].snippet, /Atlas 早期合同 编号 7319/);
      const readBack = await world.api.handle({
        op: 'read', message_id: oldest.items[0].message_id, around: 1,
      });
      assert.match(readBack.item.text, /Atlas 早期合同 编号 7319/);
      assert.equal(readBack.item.message_id, oldest.items[0].message_id);
      assert.ok(Array.isArray(readBack.before) && Array.isArray(readBack.after));
      assert.ok(readBack.after.some(item => item.role === 'assistant'));

      const attachment = await world.searchAll({ query: seeded.attachmentName, file: true }, 80);
      assert.equal(attachment.items.length, 1);
      assert.match(attachment.items[0].file, /季度报表.csv/);
      assert.match(attachment.items[0].file, /季度销售数据表/);
      const guest = await world.searchAll({ query: seeded.guestAttachmentName, file: true }, 80);
      assert.equal(guest.items.length, 1);
      assert.match(guest.items[0].file, /会议记录.txt/);

      const taskMatch = await world.searchAll({ query: '任务第 37 步处理完成' });
      assert.equal(taskMatch.items.length, 1);
      assert.equal(taskMatch.items[0].task, task.sessionId);
      assert.equal(taskMatch.items[0].role, 'assistant');
      const taskRead = await world.read(taskMatch.items[0].message_id);
      assert.match(taskRead.item.text, /任务第 37 步处理完成/);

      for (const secret of ['TOOL_ARGS_SECRET_XYZ', 'TOOL_RESULT_SECRET_XYZ', 'PRIVATE_THOUGHT_XYZ']) {
        const leaked = await world.list({ query: secret });
        assert.equal(leaked.items.length, 0, secret + ' must never be searchable');
        const toolLeak = await world.api.invoke('conversation_search', { query: secret });
        assert.equal(toolLeak.items.length, 0, secret + ' must never leak to model tools');
      }
      const taskJson = JSON.stringify(taskMatch);
      assert.doesNotMatch(taskJson, /TOOL_ARGS_SECRET_XYZ|TOOL_RESULT_SECRET_XYZ|PRIVATE_THOUGHT_XYZ/);
      const readJson = JSON.stringify(taskRead);
      assert.doesNotMatch(readJson, /TOOL_ARGS_SECRET_XYZ|TOOL_RESULT_SECRET_XYZ|PRIVATE_THOUGHT_XYZ/);

      measurements.push({
        messages: messageCount, firstListMs: +firstMs.toFixed(2),
        recentSearchMs: +recentMs.toFixed(2), oldestSearchMs: +oldestMs.toFixed(2),
        oldestSearchPages: oldest.pages,
      });
    } finally {
      db.close();
    }
  }
  // Guard against accidental quadratic behavior across the three scales.
  assert.equal(measurements.length, 3);
  assert.ok(measurements[2].oldestSearchPages > measurements[0].oldestSearchPages,
    '50k search requires more cursor pages than 1k');
  console.log('R4 scale measurements', JSON.stringify(measurements));
});


function makeTurn(index) {
  const userContent = '用户第 ' + index + ' 条：请继续整理季度报表并核对第 ' + index + ' 项数据。';
  const assistantContent = '助手第 ' + index + ' 条：已记录并继续处理。';
  const messages = [
    { role: 'user', content: userContent },
    { role: 'assistant', content: assistantContent },
  ];
  return {
    turnId: 't' + index, spaceId: null,
    userMsgId: 'u' + index, userContent,
    assistantMsgIds: ['a' + index], assistantContent,
    lastMsgId: 'a' + index, messages,
  };
}

function validCompactionOutput({ marker, first, ledger = [] }) {
  const headings = SEGMENT_SUMMARY_HEADINGS;
  return [
    '## ' + headings[0], '和用户沟通用的语言：中文\n目标：整理季度报表\n' + first, '',
    '## ' + headings[1], '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续核对数据。', '',
    '## ' + headings[2], '已完成上一阶段的整理。', '',
    '## ' + headings[3], '（无）', '',
    '## ' + headings[4], '主题：季度报表 中文 表格 ' + marker, '',
    '<ledger_delta>',
    ...ledger.map(line => JSON.stringify(line)),
    '</ledger_delta>',
  ].join('\n');
}

test('R4 multiple context compactions preserve pending ledger items, fail safely and survive restart', async () => {
  const temp = makeTempDir('bunny-r4-compact-');
  let db = new DatabaseSync(temp.path('context.db'));
  attachTransactions(db);
  try {
    let idSeq = 0;
    const now = () => 2000 + idSeq;
    const store = createContextStore({ db, now, createId: () => 'note_' + (++idSeq) });
    const model = {
      providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-completions',
      contextWindow: 100000, maxTokens: 1000, effort: 'none',
    };
    const budget = { availableInputTokens: 16000, triggerTokens: 12000, retainedTargetTokens: 6000 };
    assert.equal(summaryBudgetTokensFor(budget.availableInputTokens, model.maxTokens), 1000);
    const replies = [
      validCompactionOutput({
        marker: 'ALPHA-001',
        first: '摘要标记 ALPHA-001',
        ledger: [
          { op: 'add', kind: 'constraint', text: '最终报告必须使用中文', source: 1 },
          { op: 'add', kind: 'open_question', text: '待办：确认 4 月发票是否已寄出', source: 2 },
        ],
      }),
      validCompactionOutput({
        marker: 'BETA-002',
        first: '摘要标记 BETA-002 已进入第二阶段',
        ledger: [
          { op: 'update', id: 'note_1', text: '最终报告必须使用中文，并优先用表格', source: 1 },
          { op: 'add', kind: 'artifact_ref', text: '季度报表.csv 已生成', source: 2 },
        ],
      }),
      '坏输出：没有五段标题',
      validCompactionOutput({
        marker: 'GAMMA-003',
        first: '摘要标记 GAMMA-003 最终阶段',
        ledger: [
          { op: 'update', id: 'note_1', text: '最终报告必须使用中文、优先表格并标注来源', source: 1 },
          { op: 'close', id: 'note_3', reason: 'done', note: '已交付', source: 2 },
          { op: 'add', kind: 'decision', text: '使用季度报表.csv 作为最终数据源', source: 2 },
        ],
      }),
    ];
    const requests = [];
    const compactor = createContextCompactor({
      store,
      now: () => 5000 + requests.length,
      requestSummary: async input => {
        requests.push(input);
        const reply = replies[requests.length - 1];
        if (reply === undefined) throw Error('unexpected_reply_' + requests.length);
        return reply;
      },
      estimateBudget: async () => budget,
    });

    const turns = Array.from({ length: 500 }, (_, i) => makeTurn(i));
    const first = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model, turns, latestUser: '请继续', historyComplete: true,
    });
    assert.equal(first.compaction.status, 'committed');
    assert.equal(first.compaction.summary.version, 2);
    assert.equal(requests.length, 2, '500 turns required two incremental compactions');
    assert.equal(store.getSummary('chat').version, 2);
    assert.match(store.getSummary('chat').summaryText, /BETA-002/);
    assert.equal(store.listNotes('chat').length, 3);
    assert.ok(store.listNotes('chat').some(note => note.text === '待办：确认 4 月发票是否已寄出'));
    const secondRequest = requests[1].messages.at(-1).content;
    assert.match(secondRequest, /ALPHA-001/, 'second compaction receives the previous summary');
    assert.match(secondRequest, /待办：确认 4 月发票是否已寄出/, 'second compaction receives active ledger items');
    assert.ok(requests[0].requestId.startsWith('summary_chat_'));
    assert.ok(requests[0].system.includes('## ' + SEGMENT_SUMMARY_HEADINGS[0]));

    // Within budget: no new summary request, and no duplicated injected history.
    const second = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model, turns, latestUser: '继续', historyComplete: true,
    });
    assert.equal(second.compaction.status, 'not_needed');
    assert.equal(requests.length, 2);
    assert.equal(second.usableSummary.version, 2);
    const contextOnce = second.history[0].content;
    assert.equal(contextOnce.split('摘要标记 BETA-002').length - 1, 1, 'summary injected once');
    assert.equal(contextOnce.split('待办：确认 4 月发票是否已寄出').length - 1, 1, 'pending item injected once');
    assert.ok(!second.history.slice(1).some(message => message.content.includes('BETA-002')),
      'summary block is not duplicated into raw turns');
    assert.ok(!second.history.some(message => message.content.includes('用户第 0 条')),
      'compacted oldest turns are not re-injected as raw history');
    assert.equal(second.rawTurns.length, 100, 'recent complete turns stay raw');

    // Extend by 300 turns: first compaction attempt returns malformed output and must fail safely.
    const extended = [...turns, ...Array.from({ length: 300 }, (_, i) => makeTurn(i + 500))];
    const failed = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model, turns: extended, latestUser: '继续整理', historyComplete: true,
    });
    assert.equal(failed.compaction.status, 'failed');
    assert.equal(failed.compaction.reason, 'invalid_format');
    assert.equal(store.getSummary('chat').version, 2, 'failed compaction keeps the old summary');
    assert.equal(store.listNotes('chat').length, 3, 'failed compaction keeps ledger items');
    assert.match(failed.history[0].content, /BETA-002/);
    assert.ok(failed.history[0].content.includes('待办：确认 4 月发票是否已寄出'));
    assert.equal(failed.rawTurns.length, 400, 'raw history remains available after failure');

    const recovered = await compactor.prepareTurn({
      sessionId: 'chat', spaceId: null, model, turns: extended, latestUser: '继续整理', historyComplete: true,
    });
    assert.equal(recovered.compaction.status, 'committed');
    assert.equal(recovered.compaction.summary.version, 3);
    assert.equal(requests.length, 4);
    const recoveredRequest = requests[3].messages.at(-1).content;
    assert.match(recoveredRequest, /BETA-002/, 'recovery builds on the preserved summary');
    assert.match(recoveredRequest, /优先用表格/, 'recovery receives updated active constraints');
    assert.match(recoveredRequest, /待办：确认 4 月发票是否已寄出/);
    const finalSummary = store.getSummary('chat');
    assert.equal(finalSummary.version, 3);
    assert.match(finalSummary.summaryText, /GAMMA-003/);
    assert.ok(finalSummary.coveredTurns.length > 500, 'three compactions cover more turns');
    const active = store.listNotes('chat');
    assert.equal(active.length, 3);
    assert.deepEqual(active.map(note => note.kind).sort(), ['constraint', 'decision', 'open_question']);
    assert.ok(active.some(note => note.text === '最终报告必须使用中文、优先表格并标注来源'));
    assert.ok(active.some(note => note.text === '待办：确认 4 月发票是否已寄出'));
    assert.ok(active.some(note => note.text === '使用季度报表.csv 作为最终数据源'));
    const all = store.listNotes('chat', { includeClosed: true });
    const closed = all.find(note => note.status === 'closed');
    assert.ok(closed);
    assert.equal(closed.text, '季度报表.csv 已生成');
    assert.equal(closed.closeReason, 'done');
    const finalContext = recovered.history[0].content;
    assert.equal(finalContext.split('摘要标记 GAMMA-003').length - 1, 1, 'final summary injected once');
    assert.ok(finalContext.includes('待办：确认 4 月发票是否已寄出'), 'pending todo survives all compactions');
    assert.ok(!finalContext.includes('季度报表.csv 已生成'), 'closed ledger item is not injected');
    assert.ok(!recovered.history.some(message => message.content.includes('用户第 0 条')));
    assert.ok(recovered.history.some(message => message.content.includes('用户第 650 条')),
      'recent raw turns stay available');
    const positions = recovered.history.map(message => message.content).join('\n');
    assert.equal(positions.split('摘要标记 GAMMA-003').length - 1, 1);

    await compactor.close();
    db.close();
    db = new DatabaseSync(temp.path('context.db'));
    attachTransactions(db);
    const reopened = createContextStore({ db, now: () => 9000 });
    assert.equal(reopened.getSummary('chat').version, 3);
    assert.match(reopened.getSummary('chat').summaryText, /GAMMA-003/);
    assert.equal(reopened.listNotes('chat').length, 3);
    assert.equal(reopened.listNotes('chat', { includeClosed: true }).length, 4);
    assert.equal(reopened.listNotes('chat').find(note => note.kind === 'open_question').text,
      '待办：确认 4 月发票是否已寄出');
  } finally {
    try { db.close(); } catch {}
    temp.cleanup();
  }
});

test('R4 selective deletion resets only derived context memory while curated memory stays intact', async () => {
  const db = openDb();
  try {
    createHistoryTables(db);
    seedMainHistory(db, { turns: 500 });
    let tick = 1000;
    const now = () => ++tick;
    let idSeq = 0;
    const store = createContextStore({ db, now, createId: () => 'note_' + (++idSeq) });
    const covered = Array.from({ length: 10 }, (_, i) => 'u-' + i);
    const headings = SEGMENT_SUMMARY_HEADINGS;
    const committed = store.commitCompaction({
      sessionId: 'chat', expectedVersion: 0, expectedCutoffMsgId: null,
      cutoffMsgId: 'a-9', cutoffTurnId: 'turn-9', coveredTurns: covered,
      summaryText: '## ' + headings[0] + '\n目标整理\n## ' + headings[1] + '\n继续整理\n## ' +
        headings[2] + '\n已处理前 10 条\n## ' + headings[3] + '\n（无）\n## ' + headings[4] + '\n早期合同',
      sourceFingerprint: 'fp-initial', summaryModel: 'test-provider/test-model',
      summaryBudgetTokens: 512, nowMs: now(),
      notes: [
        { op: 'add', kind: 'constraint', text: '最终报告使用中文', sourceMsgIds: ['u-0'] },
        { op: 'add', kind: 'open_question', text: '待办：确认 4 月发票是否已寄出', sourceMsgIds: ['u-5'] },
      ],
    });
    assert.equal(committed.status, 'committed');
    assert.equal(store.getSummary('chat').version, 1);
    assert.equal(store.listNotes('chat').length, 2);
    const notes = createBunnyNotes({ db, now });
    const list0 = notes.handle({ op: 'list' });
    notes.handle({ op: 'toggle', enabled: true, version: list0.version });
    const v1 = notes.context().version;
    const draft = notes.propose('remember', { op: 'save', key: '输出格式', text: '以后请用表格回复' },
      { kind: 'main', userMessageId: 'user-curated' }, v1);
    assert.deepEqual(notes.commit({
      action: 'remember', params: draft.body, targetVersion: String(v1), allow: true,
    }), { ok: true, op: 'save' });
    assert.equal(notes.handle({ op: 'list' }).items.length, 1);

    const world = createHistoryWorld({ db, contextStore: store, budget: () => 1_000_000 });
    const foundSummary = await world.searchAll({ query: '请处理第 0 项任务，参考合同 C-0' });
    assert.equal(foundSummary.items.length, 1);
    const summaryItem = foundSummary.items[0];
    assert.equal(summaryItem.state, 'summary');
    assert.equal(summaryItem.lock, null);
    const card = (await world.list({ query: '请处理第 250 项任务' })).items[0];
    assert.equal(card.lock, 'card');
    await assert.rejects(() => world.preview([card.message_id]), /version_conflict/);

    const preview = await world.preview([summaryItem.message_id]);
    assert.equal(preview.messages, 1);
    assert.equal(preview.summaries, 1);
    assert.equal(preview.derivedNotes, 2);
    const staleToken = await world.preview([summaryItem.message_id]);
    db.prepare(
      'INSERT INTO local_runtime_message_rows (session_id, msg_id, role, created_at_ms, data_json) VALUES (?,?,?,?,?)',
    ).run('chat', 'u-new-after-preview', 'user', 1_710_000_000_000,
      JSON.stringify({ msg_id: 'u-new-after-preview', role: 'user', msg_content: '新消息',
        bunnyTurn: 'turn-new', bunnySpace: null }));
    await assert.rejects(() => world.remove(staleToken.token), /version_conflict/);
    db.prepare('DELETE FROM local_runtime_message_rows WHERE msg_id=?').run('u-new-after-preview');

    const fresh = await world.preview([summaryItem.message_id]);
    const deleted = await world.remove(fresh.token);
    assert.equal(deleted.deleted, 1);
    assert.equal(store.getSummary('chat'), null, 'deleting a summary-covered message resets the summary');
    assert.deepEqual(store.listNotes('chat'), [], 'derived context notes are removed with the summary');
    assert.equal(store.generation('chat'), 1);
    assert.equal(notes.handle({ op: 'list' }).items.length, 1, 'curated memory survives history deletion');
    assert.equal(notes.handle({ op: 'list' }).items[0].text, '以后请用表格回复');
    assert.equal(db.prepare('SELECT count(*) c FROM local_runtime_message_rows WHERE session_id=?').get('chat').c, 999);
    const gone = await world.searchAll({ query: '请处理第 0 项任务，参考合同 C-0' });
    assert.equal(gone.items.length, 0, 'deleted message no longer searchable');

    const rawItem = (await world.list({ query: '请处理第 400 项任务' })).items[0];
    assert.equal(rawItem.state, 'raw');
    const rawPreview = await world.preview([rawItem.message_id]);
    const rawDeleted = await world.remove(rawPreview.token);
    assert.equal(rawDeleted.deleted, 1);
    assert.equal(store.generation('chat'), 2, 'every history delete bumps the context generation');
    assert.equal(notes.handle({ op: 'list' }).items.length, 1);
    assert.equal(db.prepare('SELECT count(*) c FROM local_runtime_message_rows WHERE session_id=?').get('chat').c, 998);

    const clearPreview = await world.api.handle({ op: 'clearPreview', scope: 'main' });
    assert.equal(clearPreview.messages, 998);
    assert.equal(clearPreview.events, 0);
    const cleared = await world.api.handle({ op: 'clearHistory', scope: 'main', token: clearPreview.token });
    assert.equal(cleared.messages, 998);
    assert.equal(db.prepare('SELECT count(*) c FROM local_runtime_message_rows WHERE session_id=?').get('chat').c, 0);
    assert.equal(store.generation('chat'), 3);
    assert.equal(notes.handle({ op: 'list' }).items.length, 1, 'clear history never touches curated memory');
  } finally {
    db.close();
  }
});

test('R4 >10,000 message main history loses summary state and selective deletion fails closed', async () => {
  const db = openDb();
  try {
    createHistoryTables(db);
    seedMainHistory(db, { turns: 5001 });
    const store = createContextStore({ db, now: () => 1000 });
    const world = createHistoryWorld({ db, contextStore: store, budget: () => 1_000_000 });
    const recent = (await world.list({ query: 'Atlas 近期交付 9527' })).items[0];
    assert.equal(recent.state, 'unknown');
    assert.equal(recent.lock, 'unknown');
    await assert.rejects(() => world.preview([recent.message_id]), /version_conflict/);
    const clearPreview = await world.api.handle({ op: 'clearPreview', scope: 'main' });
    assert.equal(clearPreview.messages, 10002);
    const cleared = await world.api.handle({ op: 'clearHistory', scope: 'main', token: clearPreview.token });
    assert.equal(cleared.messages, 10002);
    assert.equal(db.prepare('SELECT count(*) c FROM local_runtime_message_rows').get().c, 0);
  } finally {
    db.close();
  }
});

test('R4 DEF-R4-01 recent raw message in an 10,002-message chat should remain selectively deletable',
  { todo: 'DEF-R4-01: bunny-history marks every entry unknown when a main session exceeds 10,000 messages' },
  async () => {
    const db = openDb();
    try {
      createHistoryTables(db);
      seedMainHistory(db, { turns: 5001 });
      const store = createContextStore({ db, now: () => 1000 });
      const world = createHistoryWorld({ db, contextStore: store, budget: () => 1_000_000 });
      const recent = (await world.list({ query: 'Atlas 近期交付 9527' })).items[0];
      const preview = await world.preview([recent.message_id]);
      assert.equal(preview.messages, 1);
      assert.equal(preview.raw, 1);
      const removed = await world.remove(preview.token);
      assert.equal(removed.deleted, 1);
    } finally {
      db.close();
    }
  });

test('R4 maintenance never resurrects a deleted memory and the work ledger survives restart', async () => {
  const temp = makeTempDir('bunny-r4-memory-');
  let db = new DatabaseSync(temp.path('memory.db'));
  attachTransactions(db);
  let clock = 10_000;
  const now = () => ++clock;
  let maintenance;
  try {
    createHistoryTables(db);
    const insertMessage = db.prepare(
      'INSERT INTO local_runtime_message_rows (session_id, msg_id, role, created_at_ms, data_json) VALUES (?,?,?,?,?)');
    const insertMeta = db.prepare('INSERT OR REPLACE INTO preview_messages (id, meta) VALUES (?,?)');
    const addUser = (msgId, text, meta = {}) => {
      insertMessage.run('chat', msgId, 'user', clock,
        JSON.stringify({ msg_id: msgId, role: 'user', msg_content: text,
          bunnyTurn: msgId, bunnySpace: null }));
      insertMeta.run(msgId, JSON.stringify(meta));
    };
    addUser('m1', '以后请用表格回复');
    addUser('m2', '请记住我的职业是数据分析师');
    addUser('m3', '请处理第 3 项任务');
    addUser('m1-dup', '以后请用表格回复');
    const notes = createBunnyNotes({ db, now });
    const initial = notes.handle({ op: 'list' });
    notes.handle({ op: 'toggle', enabled: true, version: initial.version });
    maintenance = createMaintenance({
      db, session: 'chat', notes, briefs: { tidy() {} }, now, busy: () => false,
    });
    maintenance.sweep();
    let view = maintenance.handle({ op: 'list' });
    assert.equal(view.candidates.length, 2, 'duplicate old preferences collapse to one candidate');
    const format = view.candidates.find(candidate => candidate.key === '输出格式');
    const profession = view.candidates.find(candidate => candidate.key === '职业');
    assert.ok(format && profession);
    assert.equal(format.text, '以后请用表格回复');
    const adopted = maintenance.handle({ op: 'adopt', id: format.id, version: view.version });
    assert.ok(adopted.items.some(item => item.kind === 'memory' && item.key === '输出格式' &&
      item.text === '以后请用表格回复'));
    assert.equal(adopted.candidates.length, 1);
    assert.deepEqual(adopted.duplicates, []);

    view = maintenance.handle({ op: 'list' });
    const edit = notes.propose('remember',
      { op: 'save', key: '输出格式', text: '以后请用纯文本回复' },
      { kind: 'main', userMessageId: 'user-edit' }, view.version);
    notes.commit({ action: 'remember', params: edit.body, targetVersion: String(view.version), allow: true });
    view = maintenance.handle({ op: 'list' });
    const formatItem = view.items.find(item => item.kind === 'memory' && item.key === '输出格式');
    assert.equal(formatItem.text, '以后请用纯文本回复', 'same-key memory is replaced, not duplicated');
    const adoptedProfession = maintenance.handle({
      op: 'adopt', id: view.candidates.find(candidate => candidate.key === '职业').id, version: view.version,
    });
    assert.equal(adoptedProfession.items.filter(item => item.kind === 'memory').length, 2);
    assert.deepEqual(adoptedProfession.duplicates, []);

    view = maintenance.handle({ op: 'list' });
    const remove = notes.propose('remember', { op: 'delete', key: '输出格式' },
      { kind: 'main', userMessageId: 'user-delete' }, view.version);
    notes.commit({ action: 'remember', params: remove.body, targetVersion: String(view.version), allow: true });
    view = maintenance.handle({ op: 'list' });
    assert.equal(view.items.filter(item => item.kind === 'memory').length, 1);
    assert.equal(view.items.some(item => item.key === '输出格式'), false);

    // New sweep after deletion must not re-propose the deleted old preference.
    addUser('m4', '看看这个报告');
    maintenance.sweep();
    view = maintenance.handle({ op: 'list' });
    assert.equal(view.candidates.length, 0, 'old messages are not re-evaluated after the upkeep cursor');
    assert.equal(view.items.some(item => item.key === '输出格式'), false, 'deleted memory is never resurrected');
    assert.ok(db.prepare('SELECT cursor FROM bunny_upkeep').get().cursor > 0);

    const ledger = notes.propose('work_ledger',
      { op: 'save', kind: 'constraint', key: '报告格式', text: '报告使用中文表格' },
      { kind: 'main', userMessageId: 'user-ledger' }, view.version);
    notes.commit({ action: 'work_ledger', params: ledger.body, targetVersion: String(view.version), allow: true });
    const beforeRestart = notes.handle({ op: 'list' });
    assert.equal(beforeRestart.items.length, 2);
    maintenance.close();
    maintenance = null;
    db.close();

    db = new DatabaseSync(temp.path('memory.db'));
    attachTransactions(db);
    const restored = createBunnyNotes({ db, now });
    const afterRestart = restored.handle({ op: 'list' });
    assert.equal(afterRestart.version, beforeRestart.version);
    assert.equal(afterRestart.enabled, true);
    assert.equal(afterRestart.items.length, 2);
    assert.ok(afterRestart.items.some(item => item.kind === 'memory' && item.text.includes('数据分析师')));
    assert.ok(afterRestart.items.some(item => item.kind === 'constraint' && item.text === '报告使用中文表格'));
    const context = restored.context('帮我整理报告');
    assert.ok(context.system.includes('数据分析师'));
    assert.ok(context.system.includes('报告使用中文表格'));
    maintenance = createMaintenance({
      db, session: 'chat', notes: restored, briefs: { tidy() {} }, now, busy: () => false,
    });
    maintenance.sweep();
    const restarted = maintenance.handle({ op: 'list' });
    assert.equal(restarted.candidates.length, 0, 'restart neither replays nor resurrects old messages');
    assert.equal(restarted.items.length, 2);
  } finally {
    maintenance?.close();
    try { db.close(); } catch {}
    temp.cleanup();
  }
});
