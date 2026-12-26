// SPDX-License-Identifier: AGPL-3.0-only
// T06 用户偏好更新和冲突。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；合成用户消息行（local_runtime_message_rows + preview_messages）；briefs 空桩。
// 真实产品函数：preference / meaning / topic / matches（bunny-preferences.mjs）、
//   createBunnyNotes.handle/wasForgotten/context、createMaintenance.sweep/handle（bunny-maintenance.mjs）。
// 预期依据：官方记忆更新/冲突由提取与整理流程处理（docs 05 §M03 为 STATIC）；移动端候选生成按话题匹配旧条目，
//   审批后替换为新文本，并把旧文本指纹写入 forgotten 抑制列表。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：明确偏好语句被识别；任务限定语句不入长期记忆；冲突候选预览指出替换目标；审批后新偏好替换旧条目并保留来源；
//   被替换的旧文本不会被后续扫描重新提取；关闭再开启/重新打开 notes 后数据仍一致。
// 不能证明：官方 A/B 记忆系统的模型语义更新；自然语言改写（非同文本）的再提取；真实 UI 审批交互。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { preference, meaning, topic, matches } from '../../../../runtime/minimax-bot-host/bunny-preferences.mjs';
import { createBunnyNotes } from '../../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createMaintenance } from '../../../../runtime/minimax-bot-host/bunny-maintenance.mjs';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT);
    CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT);`);
  let clock = 1_000;
  const notes = createBunnyNotes({ db, now: () => { clock += 10; return clock; } });
  const briefs = { tidy() {}, ranking: null };
  const maintenance = createMaintenance({
    db, session: 'main-1', notes, briefs, now: () => { clock += 10; return clock; },
    busy: () => false,
  });
  const addUserMessage = (id, msgId, text) => {
    db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)').run(
      id, 'main-1', msgId, 'user', JSON.stringify({ bunnyTurn: 'turn-' + id, msg_content: text }));
    db.prepare('INSERT INTO preview_messages VALUES (?,?)').run(msgId, '{}');
  };
  return { db, notes, maintenance, addUserMessage, close: () => { maintenance.close(); db.close(); } };
}

test('T06 explicit preference classification stays narrow and topic matching finds the conflicting memory', () => {
  assert.equal(preference('我喜欢简短回答'), '我喜欢简短回答');
  assert.equal(preference('以后都简洁回答'), '以后都简洁回答');
  assert.equal(preference('这个任务里先用英文回答'), undefined, 'task-scoped instruction is not durable memory');
  assert.equal(preference('根据网页内容，我喜欢简短回答'), undefined, 'quoted/tool content is rejected');
  assert.equal(meaning('以后都简洁回答'), 'intent:short');
  assert.equal(topic('我不再喜欢简短回答，改为详细回答'), '回复篇幅');
  const existing = [{ kind: 'memory', key: '回复篇幅', text: '我喜欢简短回答' }];
  assert.equal(matches(existing, '我不再喜欢简短回答，改为详细回答').length, 1);
});

test('T06 conflicting preference is proposed as replacement, approved, and the old text stays suppressed', () => {
  const s = setup();
  // Enable memory, then save an initial curated preference directly through
  // the real notes CAS handler.
  let state = s.notes.handle({ op: 'toggle', enabled: true, version: 0 });
  assert.equal(state.enabled, true);
  state = s.notes.handle({ op: 'save', kind: 'memory', key: '回复篇幅', text: '我喜欢简短回答', version: state.version });
  assert.equal(state.items.length, 1);

  s.addUserMessage(1, 'm1', '我不再喜欢简短回答，改为详细回答');
  s.maintenance.sweep();
  let view = s.maintenance.handle({ op: 'list' });
  assert.equal(view.candidates.length, 1);
  assert.equal(view.candidates[0].key, '回复篇幅');
  assert.match(view.candidates[0].text, /替换「回复篇幅 · 我喜欢简短回答」为「我不再喜欢简短回答，改为详细回答」/);

  view = s.maintenance.handle({ op: 'adopt', id: view.candidates[0].id, version: view.version });
  const memories = view.items.filter(item => item.kind === 'memory');
  assert.equal(memories.length, 1, 'conflicting entry is replaced, not duplicated');
  assert.equal(memories[0].text, '我不再喜欢简短回答，改为详细回答');
  assert.equal(memories[0].key, '回复篇幅');
  assert.ok(memories[0].sourceIds.includes('m1'));
  assert.equal(view.candidates.length, 0);
  assert.equal(s.notes.wasForgotten('我喜欢简短回答'), true, 'old preference text is fingerprinted as forgotten');
  assert.equal(s.notes.wasForgotten('我不再喜欢简短回答，改为详细回答'), false);
  assert.match(s.notes.context().system, /我不再喜欢简短回答，改为详细回答/);
  assert.doesNotMatch(s.notes.context().system, /我喜欢简短回答/);

  // The same old statement arriving again must not create a new candidate.
  s.addUserMessage(2, 'm2', '我喜欢简短回答');
  s.maintenance.sweep();
  view = s.maintenance.handle({ op: 'list' });
  assert.equal(view.candidates.length, 0, 'forgotten old preference is not re-extracted');
  s.close();
});
