// SPDX-License-Identifier: AGPL-3.0-only
// Stage 5 V5/V6 regression on real product modules: extractive event digest,
// briefs validation/locking/excerpt, notes consent/merge/tombstones, idle
// maintenance (capture/sweep/review/adopt/dismiss), chief meter/policy and
// dispatch receipts. All data is synthetic; no network or real model calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { digestEvents } from '../../../../runtime/minimax-bot-host/bunny-event-digest.mjs';
import { headings, sectionsFor, tidySections, briefExcerpt, createBriefs } from '../../../../runtime/minimax-bot-host/bunny-briefs.mjs';
import { createBunnyNotes } from '../../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createMaintenance } from '../../../../runtime/minimax-bot-host/bunny-maintenance.mjs';
import { createChiefMeter, needsReview, reportFiles } from '../../../../tooling/android-node-probe/bunny-chief-policy.mjs';
import { dispatchReceipts, checkedWakeSummary } from '../../../../tooling/android-node-probe/bunny-dispatch-receipts.mjs';
import { createBunnyTaskEventStore } from '../../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { memoryStatement, sensitive } from '../../../../runtime/minimax-bot-host/bunny-preferences.mjs';

const BASE = 1_800_000_000_000;
const emptySections = () => Object.fromEntries(headings.map(h => [h, '']));
const sha = text => createHash('sha256').update(text).digest('hex');
const memDb = t => { const db = new DatabaseSync(':memory:'); t.after(() => { try { db.close(); } catch {} }); return db; };
const counter = () => { let n = BASE; return () => ++n; };

test('S5-01 event digest is extractive, bounded and never copies private text or secrets', t => {
  const db = memDb(t);
  const ev = createBunnyTaskEventStore({ rawDb: db, now: counter() });
  ev.append('s1', { type: 'task.created', payload: { title: '整理销售数据' } });
  ev.append('s1', { type: 'message.assistant', payload: { text: '已经完成汇总\n详情见附件' } });
  ev.append('s1', { type: 'message.user', payload: { text: '我的私密原文不要外泄' } });
  ev.append('s1', { type: 'request.created', payload: { requestId: 'req-1', kind: 'permission' } });
  ev.append('s1', { type: 'request.resolved', payload: { requestId: 'req-1' } });
  ev.append('s1', { type: 'task.ended', payload: { state: 'completed' } });
  const bins = digestEvents(db, 'space-a', id => id === 's1' ? 'space-a' : null);
  const text = JSON.stringify(bins);
  assert.doesNotMatch(text, /私密原文/);
  ev.append('s4', { type: 'task.created', payload: { title: '密钥任务' } });
  ev.append('s4', { type: 'message.assistant', payload: { text: 'api_key=sk-1234567890abcdef' } });
  const withSecret = JSON.stringify(digestEvents(db, 'space-a', id => (id === 's1' || id === 's4') ? 'space-a' : null));
  assert.doesNotMatch(withSecret, /sk-1234567890/);
  assert.doesNotMatch(withSecret, /api_key=/);
  assert.ok(bins['进展'].some(x => x.line.includes('用户补充（查看原消息）')));
  assert.ok(bins['进展'].some(x => x.line.includes('已完成')));
  assert.ok(bins['进展'].some(x => x.line.includes('回复摘录 · 已经完成汇总 详情见附件')));
  assert.ok(bins['进展'].some(x => x.line.includes('任务已创建')));
  assert.equal(bins['待定问题'].length, 0, 'resolved request is not an open question');

  // permission request without resolution stays an open question; long title truncated to 48
  const title = 'T'.repeat(80);
  ev.append('s2', { type: 'task.created', payload: { title } });
  ev.append('s2', { type: 'request.created', payload: { requestId: 'req-2', kind: 'permission' } });
  const bins2 = digestEvents(db, 'space-a', id => (id === 's1' || id === 's2') ? 'space-a' : null);
  assert.ok(bins2['待定问题'][0].line.includes('等待权限确认'));
  assert.ok(bins2['待定问题'][0].line.includes('T'.repeat(48)));
  assert.ok(!bins2['待定问题'][0].line.includes('T'.repeat(49)));
  // 145-char clamp and whitespace squash on short labels
  ev.append('s3', { type: 'task.created', payload: { title: 'W '.repeat(120) } });
  ev.append('s3', { type: 'message.assistant', payload: { text: '长'.repeat(300) } });
  const bins3 = digestEvents(db, 'space-c', id => id === 's3' ? 'space-c' : null);
  const line = bins3['进展'].find(x => x.line.startsWith('- ' + 'W '.repeat(120).slice(0, 48).replace(/\s+$/u, '')) || x.line.includes('回复摘录'));
  assert.ok(line);
  assert.ok(line.line.length <= 48 + 3 + 5 + 145, 'line is clamped to 145 content chars');

  // 20 bullets per heading cap across many sessions (same origin fixture)
  for (let i = 0; i < 26; i++) {
    ev.append('b' + i, { type: 'task.created', payload: { title: '任务' + i } });
    ev.append('b' + i, { type: 'round.started', payload: { state: 'running', roundId: 'r' + i } });
  }
  const capped = digestEvents(db, 'space-b', id => id.startsWith('b') ? 'space-b' : null);
  assert.equal(capped['进展'].length, 20, 'heading capped at 20 bullets');
  // sessions outside the requested space are not included
  const other = digestEvents(db, 'space-z', id => id === 'zzz' ? 'space-z' : null);
  assert.equal(other['进展'].length, 0);
});

test('S5-02 event digest report excerpt: dedupe key match, artifact name guard, 5 units cap', t => {
  const db = memDb(t);
  db.exec('CREATE TABLE bunny_task_reports(report_key TEXT, session_id TEXT, dedupe_key TEXT, state TEXT, meta_json TEXT)');
  const ev = createBunnyTaskEventStore({ rawDb: db, now: counter() });
  ev.append('sr', { type: 'task.created', payload: { title: '生成周报' } });
  const meta = { state: 'completed', finalReply: '第一句。第二句。第三句。第四句。第五句。第六句。',
    artifacts: [{ name: 'report.pdf' }, { name: '../etc/passwd' }, { name: 'summary.md' }] };
  db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?,?)')
    .run('rk-1', 'sr', 'task.ended:completed:round-1', 'completed', JSON.stringify(meta));
  ev.append('sr', { type: 'task.ended', payload: { state: 'completed' }, roundId: 'round-1' });
  const bins = digestEvents(db, 'space-r', id => id === 'sr' ? 'space-r' : null);
  const progress = bins['进展'].map(x => x.line).join('\n');
  assert.match(progress, /报告交付物 · report\.pdf/);
  assert.match(progress, /报告交付物 · summary\.md/);
  assert.doesNotMatch(progress, /passwd/);
  const latest = bins['最新进展'].map(x => x.line).join('\n');
  assert.match(latest, /报告摘录 · 第一句/);
  assert.doesNotMatch(latest, /第六句/);
  assert.ok(bins['最新进展'].length <= 5);
});

test('S5-03 briefs sectionsFor/tidySections/briefExcerpt validation and budget', () => {
  const empty = emptySections();
  const summary = headings.map(h => '## ' + h + '\n' + (h === '进展' ? '第一行' : '')).join('\n\n');
  const parsed = sectionsFor(empty, { summary });
  assert.equal(parsed['进展'], '第一行');
  assert.equal(sectionsFor(empty, { sections: [{ heading: '## 进展', content: 'x' }] })['进展'], 'x');
  assert.throws(() => sectionsFor(empty, { summary: '## 进展\nx' }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { summary, sections: [] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [{ heading: '未知', content: 'x' }] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [{ heading: '进展', content: 'x'.repeat(4001) }] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [{ heading: '进展', content: 'a\0b' }] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [{ heading: '进展', content: 'a\n## b' }] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: [{ heading: '进展', content: 'a' }, { heading: '进展', content: 'b' }] }), /bunny_space_invalid/);
  assert.throws(() => sectionsFor(empty, { sections: ['进展', '推进建议', '约定', '已定事项', '待定问题'].map(h => ({ heading: h, content: 'x'.repeat(3500) })) }), /bunny_space_invalid/);

  const tidy = tidySections({
    ...empty,
    '最新进展': '- a\n- a',
    '进展': '- a\n- b\n- a\n\n- a',
    '已定事项': '  - 缩进保留\n- a\n- a',
    '下一步': '1. 编号\n- a\n- a',
  });
  // tidy removes identical earlier duplicates and keeps the last occurrence
  assert.deepEqual(tidy, [{ heading: '进展', content: '- b\n\n- a' }]);

  const long = { ...empty, '最新进展': '短', '进展': 'x'.repeat(6000), '已定事项': '决定'.repeat(1500), '下一步': '下一步内容' };
  const block = briefExcerpt(long);
  assert.ok(block.includes('## 最新进展\n短'));
  assert.ok(block.includes('## 下一步\n下一步内容'));
  assert.ok(block.includes('## 已定事项\n决定'));
  assert.ok(block.length <= 3300, 'excerpt budget respected: ' + block.length);

  const sections = { ...empty, '进展': '手工前缀\n- 任务A · 任务已创建\n- 任务A · 已完成' };
  const tracking = { '进展': { suffix: '\n- 任务A · 任务已创建\n- 任务A · 已完成', sources: [] } };
  const ex = briefExcerpt(sections, tracking);
  assert.ok(ex.includes('任务A · 任务已创建'));
  assert.ok(ex.includes('任务A · 已完成'));
});

test('S5-04 briefs read/write: digest merge without duplication, user prefix keeps suffix, manual edit freezes heading', t => {
  const db = memDb(t);
  const ev = createBunnyTaskEventStore({ rawDb: db, now: counter() });
  const scope = id => id === 'sess-1' ? 'space-1' : (id === 'sess-2' ? 'space-2' : null);
  const briefs = createBriefs(db, () => BASE + 5000, scope);
  const initial = briefs.read('space-1');
  assert.equal(initial.revision, 0);
  assert.equal(initial.sections['进展'], '');
  const w1 = briefs.write('space-1', { revision: 0, sections: [{ heading: '进展', content: '手工进展' }] });
  assert.equal(w1.revision, 1);
  assert.equal(w1.sections['进展'], '手工进展');

  ev.append('sess-1', { type: 'task.created', payload: { title: '任务甲' } });
  ev.append('sess-1', { type: 'round.started', payload: { state: 'running', roundId: 'r1' } });
  const r2 = briefs.read('space-1');
  assert.equal(r2.revision, 2);
  assert.ok(r2.sections['进展'].startsWith('手工进展'));
  assert.ok(r2.sections['进展'].includes('- 任务甲 · 进行中'));
  assert.ok(r2.sections['进展'].includes('- 任务甲 · 任务已创建'));
  assert.ok(r2.summary.startsWith('## 最新进展'));
  assert.ok(r2.sources['进展'].length === 2);
  const again = briefs.read('space-1');
  assert.equal(again.revision, 2, 'refresh with unchanged digest does not bump revision');
  assert.equal(again.sections['进展'].split('- 任务甲 · 进行中').length - 1, 1, 'generated suffix not duplicated');

  // user prefix added above the generated suffix keeps generated ownership
  const prefixed = briefs.write('space-1', { revision: again.revision, sections: [{ heading: '进展', content: '新前缀\n' + again.sections['进展'] }] });
  assert.equal(prefixed.revision, 3);
  ev.append('sess-1', { type: 'message.user', payload: { text: '补充一条' } });
  const r4 = briefs.read('space-1');
  assert.ok(r4.sections['进展'].startsWith('新前缀\n'));
  assert.ok(r4.sections['进展'].includes('用户补充（查看原消息）'));
  assert.equal(r4.sections['进展'].split('- 任务甲 · 进行中').length - 1, 1);
  assert.ok(!r4.sections['进展'].includes('补充一条'), 'user text is never copied into brief');

  // manual rewrite freezes the heading: later events do not resurrect generated text
  const locked = briefs.write('space-1', { revision: r4.revision, sections: [{ heading: '进展', content: '我改写了进展' }] });
  assert.equal(locked.sections['进展'], '我改写了进展');
  ev.append('sess-1', { type: 'message.assistant', payload: { text: '新的回复' } });
  ev.append('sess-1', { type: 'task.ended', payload: { state: 'completed' } });
  const r6 = briefs.read('space-1');
  assert.equal(r6.sections['进展'], '我改写了进展');
  const stateAfter = db.prepare('SELECT data FROM bunny_brief_auto WHERE space=?').get('space-1');
  assert.equal(JSON.parse(stateAfter.data)['进展'].locked, true);
  assert.throws(() => briefs.write('space-1', { revision: r4.revision, sections: [{ heading: '进展', content: 'x' }] }), /version_conflict/);

  // unscoped briefs (no generated suffix tracking) still tidy exact duplicate bullets
  const db2 = memDb(t);
  const plain = createBriefs(db2, () => BASE);
  plain.write('sp', { revision: 0, sections: [{ heading: '进展', content: '- a\n- a\n- b' }] });
  plain.tidy();
  const tidyView = plain.read('sp', false);
  assert.equal(tidyView.sections['进展'], '- a\n- b');

  // excerpt with matching revision stays within budget
  const ex = plain.excerpt(tidyView.sections, 'sp', tidyView.revision);
  assert.ok(ex.length <= 3300);
  assert.ok(ex.includes('## 进展'));
});

test('S5-14 briefs revision side effects: stale writes and refreshes preserve sparse tracking and revision', t => {
  const db = memDb(t);
  db.exec('CREATE TABLE bunny_task_events(session_id, seq, type, payload_json, round_id, dedupe_key, truncated, created_at_ms)');
  const briefs = createBriefs(db, () => BASE, id => id === 's1' ? 'sp' : null);
  const w1 = briefs.write('sp', { revision: 0, sections: [{ heading: '进展', content: '手工进展' }] });
  assert.equal(w1.revision, 1);
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  assert.throws(() => briefs.write('sp', { revision: 0, sections: [{ heading: '进展', content: '过期写入' }] }), /version_conflict/);
  assert.equal(changes(), before);
  assert.deepEqual(briefs.read('sp'), w1);
  assert.deepEqual(briefs.read('sp'), w1);
  assert.equal(changes(), before);
  const w2 = briefs.write('sp', { revision: w1.revision, sections: [{ heading: '进展', content: '新进展' }] });
  assert.equal(w2.revision, 2);
  assert.deepEqual(briefs.read('sp'), w2);
});

test('S5-05 briefs reset/window/firstAfterReset segment history at message boundary', t => {
  const db = memDb(t);
  db.exec('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT)');
  const briefs = createBriefs(db, () => BASE);
  const ins = db.prepare('INSERT INTO local_runtime_message_rows VALUES(?,?,?,?,?)');
  ins.run(1, 'chat', 'm1', 'user', JSON.stringify({ text: 'old' }));
  ins.run(2, 'chat', 'm2', 'assistant', JSON.stringify({ text: 'old2' }));
  const reset = briefs.reset('chat', 'space-1');
  assert.equal(reset.boundary, 2);
  ins.run(3, 'chat', 'm3', 'user', JSON.stringify({ bunnySpace: 'space-1' }));
  ins.run(4, 'chat', 'm4', 'user', JSON.stringify({ bunnySpace: null }));
  ins.run(5, 'chat', 'm5', 'user', JSON.stringify({ bunnySpace: 'space-1' }));
  const filter = briefs.window('chat', 'space-1');
  const ids = filter([{ msg_id: 'm1' }, { msg_id: 'm2' }, { msg_id: 'm3' }, { msg_id: 'm4' }, { msg_id: 'm5' }]).map(r => r.msg_id);
  assert.deepEqual(ids, ['m3', 'm4', 'm5']);
  assert.equal(briefs.firstAfterReset('chat', 'space-1', 'm3'), true);
  assert.equal(briefs.firstAfterReset('chat', 'space-1', 'm5'), false);
  assert.equal(briefs.firstAfterReset('chat', 'space-1', 'm1'), false);
  assert.equal(briefs.firstAfterReset('chat', 'other', 'm3'), false);
  const noCutoff = briefs.window('chat', 'other');
  assert.deepEqual(noCutoff([{ msg_id: 'm1' }]).map(r => r.msg_id), ['m1']);
});

test('S5-06 notes consent/toggle state and V4 semantic capture migration', t => {
  const db = memDb(t);
  const notes = createBunnyNotes({ db, now: () => BASE });
  assert.equal(notes.context().enabled, false);
  const list = () => notes.handle({ op: 'list' });
  assert.throws(() => notes.handle({ op: 'save', kind: 'memory', key: 'format', text: 'Prefer HTML', version: list().version }), /invalid_note/);
  notes.handle({ op: 'save', kind: 'constraint', key: 'style', text: '先给结论', version: list().version });
  // semantic and rankBriefs opt-ins require notes to be enabled
  assert.throws(() => notes.handle({ op: 'semantic', enabled: true, version: list().version }), /invalid_note/);
  assert.throws(() => notes.handle({ op: 'rankBriefs', enabled: true, version: list().version }), /invalid_note/);
  const on = notes.handle({ op: 'toggle', enabled: true, version: list().version });
  assert.equal(on.enabled, true);
  notes.handle({ op: 'semantic', enabled: true, version: list().version });
  notes.handle({ op: 'rankBriefs', enabled: true, version: list().version });
  assert.equal(list().semantic, true);
  assert.equal(list().rankBriefs, true);
  const off = notes.handle({ op: 'toggle', enabled: false, version: list().version });
  assert.equal(off.enabled, false);
  assert.equal(list().semantic, undefined);
  assert.equal(list().rankBriefs, undefined);
  notes.handle({ op: 'toggle', enabled: true, version: list().version });
  assert.equal(list().semantic, undefined, 'a fresh toggle does not restore semantic consent');
  // legacy V4 row: semantic flag requires fresh captureVersion 5 consent
  const row = db.prepare('SELECT version,data FROM bunny_mobile_notes WHERE singleton=1').get();
  const data = JSON.parse(row.data); data.semantic = true; data.captureVersion = 4;
  db.prepare('UPDATE bunny_mobile_notes SET data=? WHERE singleton=1').run(JSON.stringify(data));
  assert.equal(list().semantic, undefined, 'V4 semantic consent is not carried over');
});

test('S5-07 notes validation, limits, propose/commit binding and merge sourceIds', t => {
  const db = memDb(t);
  const notes = createBunnyNotes({ db, now: () => BASE });
  const list = () => notes.handle({ op: 'list' });
  const write = body => notes.handle({ version: list().version, ...body });
  write({ op: 'toggle', enabled: true });
  for (const text of ['', 'a\nb', 'a\u202eb', 'x'.repeat(161), 'token=abcdef123', 'Bearer abcdefghij', '密码：123']) {
    assert.throws(() => write({ op: 'save', kind: 'constraint', key: 'bad', text }), /invalid_note/);
  }
  assert.throws(() => write({ op: 'save', kind: 'constraint', key: 'k'.repeat(33), text: 'x' }), /invalid_note/);
  for (let i = 0; i < 12; i++) write({ op: 'save', kind: 'question', key: 'q' + i, text: '问题' + i });
  assert.throws(() => write({ op: 'save', kind: 'constraint', key: 'over', text: 'x' }), /notes_full/);
  write({ op: 'save', kind: 'question', key: 'q0', text: '重复键' });
  assert.equal(list().items.length, 12, 'saving the same key replaces the existing ledger item');
  write({ op: 'save', kind: 'correction', key: 'q0', text: '覆盖后的内容' });
  assert.equal(list().items.length, 12);
  assert.equal(list().items.find(i => i.key === 'q0').text, '覆盖后的内容');
  write({ op: 'save', kind: 'memory', key: 'ok-memory', text: '单独记忆' });
  assert.equal(list().items.filter(i => i.kind === 'memory').length, 1, 'memory scope is separate from the ledger cap');
  // direct saves without a source skip the semantic sensitive check (host UI path only)
  write({ op: 'save', kind: 'memory', key: 'secretish', text: '我的 token 是 abc' });
  assert.equal(list().items.filter(i => i.kind === 'memory').length, 2);
  assert.ok(list().items.some(i => i.key === 'secretish'), 'direct save without a source skips the semantic sensitive check');
  const src1 = { kind: 'main', userMessageId: 'msg-1' };
  const src2 = { kind: 'main', userMessageId: 'msg-2' };
  const pref = { op: 'save', kind: 'memory', key: 'format', text: 'Prefer HTML' };
  assert.throws(() => notes.propose('remember', pref, { kind: 'task', userMessageId: 'msg-1' }, list().version), /invalid_note/);
  assert.throws(() => notes.propose('remember', pref, { kind: 'main', userMessageId: '' }, list().version), /invalid_note/);
  assert.throws(() => notes.propose('remember', { ...pref, extra: 1 }, src1, list().version), /invalid_note/);
  assert.throws(() => notes.propose('remember', { ...pref, kind: 'constraint' }, src1, list().version), /invalid_note/);
  assert.throws(() => notes.propose('work_ledger', { ...pref, kind: 'memory' }, src1, list().version), /invalid_note/);
  assert.throws(() => notes.propose('remember', { op: 'delete', key: 'format', text: 'x' }, src1, list().version), /invalid_note/);
  assert.throws(() => notes.propose('remember', { ...pref, text: '我的密码是 abc' }, src1, list().version), /invalid_note/);
  const d1 = notes.propose('remember', pref, src1, list().version);
  const approved = { action: 'remember', params: d1.body, targetVersion: String(list().version), allow: true };
  assert.throws(() => notes.commit({ ...approved, allow: false }), /invalid_note/);
  assert.throws(() => notes.commit({ ...approved, targetVersion: String(list().version + 7) }), /invalid_note/);
  assert.throws(() => notes.commit({ ...approved, action: 'work_ledger' }), /invalid_note/);
  assert.deepEqual(notes.commit(approved), { ok: true, op: 'save' });
  assert.throws(() => notes.commit(approved), /version_conflict/);
  let saved = list().items.find(i => i.kind === 'memory' && i.key === 'format');
  assert.equal(saved.sourceId, 'msg-1');
  // same normalized text under a new key proposes a merge into the existing key
  const d2 = notes.propose('remember', { op: 'save', kind: 'memory', key: 'format2', text: 'Prefer HTML' }, src2, list().version);
  assert.equal(d2.body.key, 'format');
  assert.deepEqual(d2.body.merge, ['format']);
  notes.commit({ action: 'remember', params: d2.body, targetVersion: String(list().version), allow: true });
  const memories = list().items.filter(i => i.kind === 'memory' && i.key === 'format');
  assert.equal(memories.length, 1);
  assert.deepEqual(memories[0].sourceIds, ['msg-2', 'msg-1']);
  // explicit multi-key merge via maintenance adopt
  const d3 = notes.propose('remember', { op: 'save', kind: 'memory', key: 'format', text: 'Prefer HTML' }, src2, list().version);
  notes.commit({ action: 'remember', params: d3.body, targetVersion: String(list().version), allow: true });
  // delete memory records a fingerprint tombstone and keeps tombstones out of context
  const before = list().version;
  const del = notes.propose('remember', { op: 'delete', kind: 'memory', key: 'format' }, src2, before);
  notes.commit({ action: 'remember', params: del.body, targetVersion: String(before), allow: true });
  assert.equal(notes.wasForgotten('Prefer HTML'), true);
  assert.equal(notes.wasForgotten('prefer html'), false, 'normalized tombstone only matches the exact normalized text');
  assert.doesNotMatch(notes.context().system, /forgotten|Prefer HTML/);
  assert.throws(() => write({ op: 'delete', kind: 'correction', key: 'missing' }), /invalid_note/);
});

test('S5-08 notes context injects ledger and trims memory block to 5000 bytes without deleting storage', async t => {
  const db = memDb(t);
  const notes = createBunnyNotes({ db, now: () => BASE });
  const list = () => notes.handle({ op: 'list' });
  const write = body => notes.handle({ version: list().version, ...body });
  write({ op: 'toggle', enabled: true });
  write({ op: 'save', kind: 'constraint', key: 'a<b', text: '保留 <tag> 字面量' });
  write({ op: 'save', kind: 'question', key: 'q', text: '何时交付' });
  for (let i = 0; i < 12; i++) write({ op: 'save', kind: 'memory', key: 'm' + i, text: '中'.repeat(145) });
  await notes.prepareMemory();
  let countTokens = null;
  try {
    ({ countTokens } = await import('../../../../tooling/mobile-runtime-bundle/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js'));
  } catch { /* tokenizer optional: the module falls back to a byte bound */ }
  const ctx = notes.context();
  assert.match(ctx.system, /User-approved reference data for main chat only/);
  assert.match(ctx.system, /保留 \\u003ctag> 字面量/, 'angle brackets are escaped in the JSON system block');
  assert.ok(!ctx.system.includes('<tag>'));
  const block = ctx.system.slice(ctx.system.indexOf('<bunny-memory>'));
  if (countTokens) {
    assert.ok(countTokens(block, { disallowedSpecial: new Set() }) <= 5000, 'memory block token bound');
  } else {
    assert.ok(Buffer.byteLength(block) <= 5000, 'memory block byte bound: ' + Buffer.byteLength(block));
    assert.doesNotMatch(ctx.system, /"m0"/, 'oldest memory entries are trimmed from injection only');
  }
  assert.match(ctx.system, /"m11"/, 'newest memory entries are present');
  assert.equal(list().items.filter(i => i.kind === 'memory').length, 12, 'storage is never trimmed');
  write({ op: 'toggle', enabled: false });
  assert.equal(notes.context().system.indexOf('<bunny-memory>'), -1, 'disabled notes inject no memory block');
});

test('S5-09 maintenance capture/sweep/review lists candidates, adopt writes memory, dismiss removes, toggle clears', async t => {
  const db = memDb(t);
  const notes = createBunnyNotes({ db, now: () => BASE });
  db.exec('CREATE TABLE bunny_task_inputs(input_id INTEGER PRIMARY KEY, session_id TEXT, content TEXT, kind TEXT, state TEXT)');
  db.exec('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT)');
  db.exec('CREATE TABLE preview_messages(id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  let classifyCalls = 0, failClassify = false;
  const classify = async ({ statements }) => {
    classifyCalls++;
    if (failClassify) return '[]';
    return JSON.stringify(statements.map((_, index) => ({ index, replace: [] })));
  };
  const briefs = createBriefs(db, () => BASE);
  const maint = createMaintenance({ db, session: 'main-session', notes, briefs, now: () => BASE, busy: () => false, classify });
  t.after(() => maint.close());
  const text1 = '以后汇报都先给结论再给细节';
  const text2 = '每周五下午整理一次工作进展';
  assert.equal(memoryStatement(text1), text1);
  assert.equal(memoryStatement(text1 + ' 123456'), undefined, 'six+ digit sequence is not a memory statement');
  assert.equal(sensitive('我的 token abc'), true);
  // capture is ignored while notes are disabled
  maint.capture({ inputId: 1, sessionId: 'main-session', content: text1, kind: 'append' });
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_user_followups').get().n, 0);
  notes.handle({ op: 'toggle', enabled: true, version: notes.handle({ op: 'list' }).version });
  const sem = maint.handle({ op: 'semantic', enabled: true, version: notes.handle({ op: 'list' }).version });
  assert.equal(sem.semantic, true);
  maint.capture({ inputId: 1, sessionId: 'main-session', content: text1, kind: 'append' });
  maint.capture({ inputId: 2, sessionId: 'main-session', content: text2, kind: 'append' });
  maint.capture({ inputId: 3, sessionId: 'main-session', content: text1, kind: 'append', extras: { quote: true } });
  maint.capture({ inputId: 4, sessionId: 'main-session', content: '我的密码是 abc123', kind: 'append' });
  const ins = db.prepare('INSERT INTO bunny_task_inputs VALUES(?,?,?,?,?)');
  ins.run(1, 'main-session', text1, 'append', 'done');
  ins.run(2, 'main-session', text2, 'append', 'done');
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_user_followups').get().n, 2);
  maint.sweep();
  const pending = db.prepare('SELECT count(*) n FROM bunny_memory_review WHERE merge_json IS NULL').get().n;
  assert.equal(pending, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_user_followups WHERE scanned=0').get().n, 0);
  assert.equal(maint.taskSource('task.user.1'), text1);
  assert.equal(maint.taskSource('task.user.99'), undefined);
  await maint.review();
  assert.equal(classifyCalls, 1);
  let view = maint.handle({ op: 'list' });
  assert.equal(view.candidates.length, 2);
  const cand = view.candidates.find(c => c.text === text1);
  assert.ok(cand && cand.id === 'task.user.1' && cand.key.startsWith('Memory-'));
  // stale version is rejected
  assert.throws(() => maint.handle({ op: 'adopt', id: cand.id, version: view.version + 5 }), /version_conflict/);
  assert.throws(() => maint.handle({ op: 'dismiss', id: 'missing', version: view.version }), /version_conflict/);
  maint.handle({ op: 'adopt', id: cand.id, version: view.version });
  let saved = notes.handle({ op: 'list' });
  const mem = saved.items.find(i => i.kind === 'memory');
  assert.ok(mem && mem.text === text1 && mem.sourceId === 'task.user.1');
  view = maint.handle({ op: 'list' });
  assert.equal(view.candidates.length, 1, 'adopted candidate is removed from the list');
  assert.equal(view.candidates[0].text, text2);
  // dismiss removes without writing notes
  maint.handle({ op: 'dismiss', id: view.candidates[0].id, version: view.version });
  view = maint.handle({ op: 'list' });
  assert.equal(view.candidates.length, 0);
  assert.equal(notes.handle({ op: 'list' }).items.filter(i => i.kind === 'memory').length, 1);
  // a classifier returning nothing leaves no candidates and no notes
  failClassify = true;
  maint.capture({ inputId: 5, sessionId: 'main-session', content: '我习惯用表格呈现数据', kind: 'append' });
  ins.run(5, 'main-session', '我习惯用表格呈现数据', 'append', 'done');
  maint.sweep();
  await maint.review();
  assert.equal(maint.handle({ op: 'list' }).candidates.length, 0);
  assert.equal(notes.handle({ op: 'list' }).items.filter(i => i.kind === 'memory').length, 1);
  // toggle off clears semantic, review rows and candidates
  saved = notes.handle({ op: 'list' });
  const toggled = maint.handle({ op: 'toggle', enabled: false, version: saved.version });
  assert.equal(toggled.enabled, false);
  assert.equal(toggled.semantic, undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_memory_review').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_candidates').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_user_followups WHERE scanned=0').get().n, 0);
  assert.equal(toggled.candidates.length, 0);
  // rankBriefs without a ranking hook is rejected; maintenance timers are unref'd
  assert.throws(() => maint.handle({ op: 'rankBriefs', enabled: true, version: notes.handle({ op: 'list' }).version }), /invalid_note/);
  maint.touch(600000);
  maint.close();
});

test('S5-10 chief meter: charge gates, rework excluded from total, helper usage, observe tally, compaction', t => {
  const db = memDb(t);
  const settings = { auto_wake: false, auto_review: true, auto_rework: false };
  const meter = createChiefMeter(db, () => settings, () => BASE);
  meter.charge('main');
  assert.equal(meter.allowed('wake'), false);
  assert.throws(() => meter.charge('wake'), /chief_automation_disabled/);
  settings.auto_wake = true;
  meter.charge('wake');
  assert.equal(meter.allowed('autoReview'), true);
  assert.equal(meter.allowed('rework'), false);
  assert.throws(() => meter.charge('rework'), /chief_automation_disabled/);
  settings.auto_rework = true;
  meter.charge('rework');
  meter.charge('autoReview');
  let stats = meter.stats();
  assert.equal(stats.main, 1);
  assert.equal(stats.wake, 1);
  assert.equal(stats.rework, 1);
  assert.equal(stats.autoReview, 1);
  assert.equal(stats.total, 3, 'rework is tracked separately and not added to total');
  assert.equal(meter.allowed('main'), true);
  meter.helperUsage('explore', { inputTokens: 100, outputTokens: 20 }, 40, 2);
  meter.helperUsage('explore', { inputTokens: -5, outputTokens: -1 }, 10, -2);
  meter.helperUsage('verifier', { inputTokens: 30, outputTokens: 5 }, 100, 1);
  meter.helperUsage('main', { inputTokens: 100 }, 0, 0);
  // observe: merged max usage across events, cached tokens clamped to input
  const seen = [];
  const request = { apiFormat: 'openai-completions', onEvent: e => seen.push(e) };
  const finish = meter.observe('main', request);
  request.onEvent({ usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 25 } } });
  request.onEvent({ usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 60 } } });
  finish();
  assert.equal(seen.length, 2);
  // the returned finish callback is single-shot by contract: callers invoke it once
  assert.equal(meter.observe('task', { apiFormat: 'openai-completions' }), undefined, 'missing onEvent is ignored');
  assert.equal(meter.observe('', request), undefined);
  meter.compacted({ turns: 2, transcript: 1000, summary: 200 });
  meter.compacted({ turns: 1, transcript: 500, summary: 100 });
  stats = meter.stats();
  assert.deepEqual({ ...stats.helpers.find(h => h.role === 'explore') }, { role: 'explore', calls: 2, input: 100, output: 20, cached: 40, retries: 2 });
  assert.deepEqual({ ...stats.helpers.find(h => h.role === 'verifier') }, { role: 'verifier', calls: 1, input: 30, output: 5, cached: 30, retries: 1 });
  assert.equal(stats.helpers.find(h => h.role === 'main'), undefined);
  assert.deepEqual({ ...stats.tokens.main }, { reported: 1, input: 120, output: 30, cached: 60 });
  assert.deepEqual({ ...stats.compaction }, { turns: 3, transcript: 1500, summary: 300 });
  // unknown kinds are not gated
  meter.charge('compact');
  assert.equal(meter.stats().compact, 1);
});

test('S5-11 needsReview structural triggers and model risk can only add review', () => {
  const plain = { reviewRisk: 'normal' };
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'read' } }], []), false);
  assert.equal(needsReview(null, [{ type: 'tool.started', payload: { name: 'read' } }], []), true);
  assert.equal(needsReview(plain, [], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'read' } }], ['file-1']), true);
  assert.equal(needsReview(plain, Array.from({ length: 100 }, () => ({ type: 'tool.started', payload: { name: 'read' } })), []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'grep' }, truncated: true }], []), true);
  assert.equal(needsReview(plain, [{ type: 'artifact.delivered', payload: { name: 'read' } }], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'read', permission: { allow: true } } }], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.finished', payload: { kind: 'permission', name: 'read' } }], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.finished', payload: { name: 'read', status: 'failed' } }], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'write' } }], []), true);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'list_deliverables' } }], []), false);
  assert.equal(needsReview(plain, [{ type: 'tool.started', payload: { name: 'read_attachment' } }], []), false);
  assert.equal(needsReview({ reviewRisk: 'consequential' }, [{ type: 'tool.started', payload: { name: 'read' } }], []), true);
  assert.equal(needsReview({ reviewRisk: 'normal' }, [{ type: 'tool.started', payload: { name: 'read' } }], []), false);
});

test('S5-12 reportFiles only resolves completed round-scoped delivered artifacts owned by the task (max 10)', t => {
  const db = memDb(t);
  db.exec(`CREATE TABLE bunny_task_reports(report_key TEXT, session_id TEXT, dedupe_key TEXT, state TEXT);
    CREATE TABLE bunny_task_events(session_id TEXT, seq INTEGER, type TEXT, payload_json TEXT, round_id TEXT);
    CREATE TABLE preview_files(id TEXT, source TEXT);`);
  db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?)').run('rk1', 'sess-t', 'task:ended:round:r1', 'completed');
  db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?)').run('rk2', 'sess-t', 'task:ended:round:r1', 'failed');
  const ev = db.prepare('INSERT INTO bunny_task_events VALUES(?,?,?,?,?)');
  const f = db.prepare('INSERT INTO preview_files VALUES(?,?)');
  for (let i = 1; i <= 12; i++) {
    f.run('f' + i, 'task:sess-t');
    ev.run('sess-t', i, 'artifact.delivered', JSON.stringify({ artifactId: 'f' + i }), 'r1');
  }
  f.run('bad-1', 'other-source');
  ev.run('sess-t', 13, 'artifact.delivered', JSON.stringify({ artifactId: 'bad-1' }), 'r1');
  ev.run('sess-t', 14, 'tool.finished', JSON.stringify({ artifactId: 'f1' }), 'r1');
  let captured = null;
  const files = { filesMeta: ids => { captured = ids; return ids; } };
  const fn = reportFiles(db, files);
  assert.deepEqual(fn('rk1', 'sess-t'), ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10']);
  assert.equal(captured.length, 10);
  assert.deepEqual(fn('rk2', 'sess-t'), [], 'non-completed reports resolve nothing');
  assert.deepEqual(fn('rk1', 'other-session'), []);
});

test('S5-13 dispatch receipts: claims vs explanations/negations, known task links, finish dedupe, wake summary', () => {
  const r = dispatchReceipts();
  for (const positive of ['已派发任务', '已经为你创建任务', '后台任务正在运行', '已交给后台处理', '任务已入队', '成功派发了一个调研任务']) {
    assert.equal(r.claims([positive]), true, 'positive: ' + positive);
  }
  for (const negative of ['未派发任务', '没有派发任务', '尚未创建任务', '请解释“已派发”是什么意思', '「已派发」指的是什么', 'not dispatched']) {
    assert.equal(r.claims([negative]), false, 'negative: ' + negative);
  }
  const empty = dispatchReceipts();
  const parts0 = ['正文'];
  empty.finish(parts0);
  assert.deepEqual(parts0, ['正文'], 'no receipt state means no change');

  const r2 = dispatchReceipts();
  assert.equal(r2.record({ status: 'accepted', sessionId: 'task-1' }), true);
  assert.equal(r2.record({ status: 'accepted', sessionId: 'task-2', reused: true }), true);
  assert.equal(r2.record({ status: 'accepted', sessionId: 'bad id!' }), false);
  assert.equal(r2.record({ status: 'waiting_for_dependencies' }), false);
  let summary = r2.summary();
  assert.match(summary, /后台任务已登记：\[查看任务\]\(#bunny\/task\/task-1\)/);
  assert.match(summary, /已复用现有任务：\[查看任务\]\(#bunny\/task\/task-2\)/);
  assert.match(summary, /后续任务正在等待依赖完成，尚未启动/);
  const parts = ['正文'];
  r2.finish(parts);
  assert.equal(parts.length, 2);
  assert.match(parts[1], /#bunny\/task\/task-1/);
  r2.finish(parts);
  assert.equal(parts.length, 2, 'receipt already present is not duplicated');
  // when the model output already links every task, no receipt is appended
  const r3 = dispatchReceipts();
  r3.record({ status: 'accepted', sessionId: 'task-3' });
  const linked = ['完成 (#bunny/task/task-3)'];
  r3.finish(linked);
  assert.deepEqual(linked, ['完成 (#bunny/task/task-3)']);
  // failed dispatch always adds a receipt
  const r4 = dispatchReceipts();
  r4.record({ status: 'failed' });
  const failed = [];
  r4.finish(failed);
  assert.match(failed[0], /有任务未取得派发回执/);
  // observed sessions are known and cannot be claimed as new dispatches by link
  const r5 = dispatchReceipts();
  r5.observed('session_list', { ok: true, items: [{ sessionId: 'known-1' }] });
  assert.equal(r5.claims(['请看 #bunny/task/known-1']), false);
  assert.equal(r5.claims(['任务 taskId: known-1 已完成']), false);
  assert.equal(r5.claims(['mvs_abc123 正在运行']), true);
  assert.equal(r5.claims(['new-link (#bunny/task/new-1)']), true);
  // checked wake summary rewrites unverified claims but keeps plain reports
  const rewritten = checkedWakeSummary('已为您派发任务，请稍等。', [{ id: 't1' }]);
  assert.equal(rewritten, '收到任务报告，后续操作未取得执行回执，请核对原任务。');
  assert.equal(checkedWakeSummary('已完成汇总，见附件。', [{ id: 't1' }]), '已完成汇总，见附件。');
  assert.equal(checkedWakeSummary(42, []), 42);
  assert.equal(checkedWakeSummary('已经重新派发任务', []), '收到任务报告，后续操作未取得执行回执，请核对原任务。');
});
