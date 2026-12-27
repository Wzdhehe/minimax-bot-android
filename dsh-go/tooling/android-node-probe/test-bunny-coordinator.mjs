// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createBriefs, headings } from '../../runtime/minimax-bot-host/bunny-briefs.mjs';
import { createMaintenance } from '../../runtime/minimax-bot-host/bunny-maintenance.mjs';
import { createBunnyNotes } from '../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createWorkbench } from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { coordinatorTools } from './bunny-coordinator.mjs';
import { createChief } from './bunny-chief.mjs';
import { newBudget } from './bunny-rounds.mjs';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,msg_id,session_id,role,data_json);CREATE TABLE preview_messages(id PRIMARY KEY,meta)',
  );
  t.after(() => db.close());
  const add = (id, text, meta = {}, role = 'user') => {
    db.prepare("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'root',?,?)").run(
      id,
      role,
      JSON.stringify({ bunnyTurn: id, msg_content: text }),
    );
    db.prepare('INSERT INTO preview_messages VALUES(?,?)').run(id, JSON.stringify(meta));
  };
  const briefs = createBriefs(db);
  const spaces = [{ id: 'alpha', name: 'Alpha' }];
  const board = createWorkbench({
    db,
    session: {
      listSpaces: async () => spaces,
      createSpace: async (values) => {
        const item = { id: 'beta', ...values };
        spaces.push(item);
        return item;
      },
      updateSpace: async (id, values) =>
        Object.assign(
          spaces.find((s) => s.id === id),
          values,
        ),
    },
    invalidate() {},
    kick() {},
  });
  let model = null;
  const check = () => {};
  const coordinator = coordinatorTools({
    board,
    check,
    briefs,
    models: [{ providerId: 'native', modelId: 'worker' }],
    selected: () => model,
    setModel: (value) => {
      model = value;
    },
  });
  const chief = createChief({ check, coordinator });
  const invoke = (suffix, args = {}, grant) => chief.invoke('bunny_task_' + suffix, args, grant);
  const accept = (suffix, { body }) =>
    invoke(suffix, body, { action: 'bunny_task_' + suffix, allow: true, targetVersion: body.version });
  return { db, briefs, add, invoke, accept };
}
test('seven sections, full/partial edits, stale writes and protected cleanup', (t) => {
  const { briefs, db } = setup(t);
  const sections = headings.map((heading) => ({ heading, content: '- note\n- note' }));
  const first = briefs.write('a', { revision: 0, sections });
  assert.throws(() => briefs.write('a', { revision: 0, sections }), /version_conflict/);
  assert.throws(() => briefs.write('a', { revision: 1, sections: [sections[0], sections[0]] }));
  assert.deepEqual(briefs.write('b', { revision: 0, summary: first.summary }).sections, first.sections);
  briefs.tidy();
  const saved = createBriefs(db).read('a');
  assert.equal(saved.revision, 2);
  assert.equal(saved.sections['进展'], '- note');
  assert.equal(saved.sections['约定'], '- note\n- note');
  assert.equal(saved.sections['最新进展'], '- note\n- note');
});
test('space tools maintain existing selection and reject stale approvals', async (t) => {
  const { invoke, accept } = setup(t);
  const proposal = await invoke('space_create', { name: 'Beta' });
  assert.equal((await invoke('space_list')).spaces.length, 1);
  assert.equal((await accept('space_create', proposal)).space.id, 'beta');
  assert.equal((await accept('space_create', proposal)).error, 'version_conflict');
  assert.equal((await invoke('space_list')).selected, null);
  const change = await invoke('space_update', { space_id: 'beta', goal: 'design' });
  assert.ok((await accept('space_update', change)).ok);
  assert.equal((await invoke('space_get', { space_id: 'beta' })).space.goal, 'design');
});
test('conflicting brief tool returns fresh content, not a second write', async (t) => {
  const { invoke, accept } = setup(t);
  const args = {
    space_id: 'alpha',
    revision: 0,
    sections: [{ heading: '## 进展', content: 'merged' }],
    end_turn: true,
  };
  const proposal = await invoke('space_context_write', args);
  assert.equal((await invoke('space_context_read', { space_id: 'alpha' })).revision, 0);
  assert.equal((await accept('space_context_write', proposal)).end_turn, true);
  const stale = await accept('space_context_write', proposal);
  assert.equal(stale.error, 'SPACE_CONTEXT_CONFLICT');
  assert.equal(stale.current.sections['进展'], 'merged');
});
test('model must exist and be confirmed before it becomes the default', async (t) => {
  const { invoke, accept } = setup(t);
  assert.equal((await invoke('model_set', { model: 'bogus' })).ok, false);
  const proposal = await invoke('model_set', { model: 'worker' });
  assert.equal((await invoke('model_list')).current, null);
  assert.ok((await accept('model_set', proposal)).ok);
  assert.equal((await invoke('model_list')).current.modelId, 'worker');
});
test('segment windows persist without deleting searchable messages or affecting another matter', (t) => {
  const { db, add, briefs } = setup(t);
  add('before', 'old');
  briefs.reset('root', 'a');
  add('after', 'new');
  const rows = [{ msg_id: 'before' }, { msg_id: 'after' }];
  assert.deepEqual(createBriefs(db).window('root', 'a')(rows), rows.slice(1));
  assert.deepEqual(briefs.window('root', 'b')(rows), rows);
  assert.equal(db.prepare('SELECT count(*) n FROM local_runtime_message_rows').get().n, 2);
});
test('memory capture needs opt-in, excludes old, quoted, sensitive and assistant text, binds source', async (t) => {
  const { db, add, briefs } = setup(t);
  const notes = createBunnyNotes({ db });
  const m = createMaintenance({ db, briefs, notes, session: 'root', busy: () => false,
    classify: async ({statements})=>JSON.stringify(statements.map((_,index)=>({index,replace:[]}))) });
  t.after(m.close);
  add('past', 'I prefer blue');
  m.handle({ op: 'toggle', version: 0, enabled: true });
  m.handle({op:'semantic',enabled:true,version:1});
  add('secret', '我喜欢用密码abc123');
  add('quote', '我偏好简单表达', { quote: 'old' });
  add('bot', 'I prefer tables', {}, 'assistant');
  add('ok', '我喜欢 Markdown');
  m.sweep();
  await m.review();
  const view = m.handle({ op: 'list' });
  assert.deepEqual(
    view.candidates.map((i) => i.id),
    ['ok'],
  );
  assert.equal(view.items.length, 0);
  assert.equal(m.handle({ op: 'adopt', id: 'ok', version: 2 }).items[0].sourceId, 'ok');
  assert.equal(m.handle({ op: 'list' }).candidates.length, 0);
  add('next', 'I prefer green');
  m.sweep();
  await m.review();
  m.handle({ op: 'toggle', version: 3, enabled: false });
  assert.throws(() => m.handle({ op: 'adopt', id: 'next', version: 4 }));
});
test('parallel calls count once, nested calls count sequentially, writes and delegation remain free', () => {
  const b = newBudget();
  const round = (...names) => b.start(names.map((name) => ({ name })));
  round('session_get', 'session_get');
  round('run_code');
  assert.ok(b.nested() && b.nested());
  assert.match(b.hint, /delegate/);
  round('session_list');
  assert.match(b.hint, /Review/);
  round('assignment_create', 'send_to_user', 'bunny_task_model_set');
  round('session_list');
  assert.equal(b.blocked, false);
  round('session_list');
  assert.equal(b.blocked, true);
  round('bunny_task_space_context_write');
  round('assignment_claim_verdict','assignment_summary','assignment_send','self_reminder');
  assert.throws(() => round('session_list'), /tool_loop_limit/);
});
