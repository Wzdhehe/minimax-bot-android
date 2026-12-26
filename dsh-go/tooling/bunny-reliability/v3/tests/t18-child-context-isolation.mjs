// SPDX-License-Identifier: AGPL-3.0-only
// T18 子任务与主聊天上下文隔离。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；execute 为本地模拟子模型；generation 回调模拟历史删除后的 epoch。
// 真实产品函数：createChildSessions（record/output/append/query/fork/journal）、
//   childJournal 恢复、createSubagents.forTurn/delegate/run/list。
// 预期依据：官方子任务上下文隔离为 STATIC（docs 01/03/05）；移动端子上下文以 (owner, project, epoch) 作用域
//   存于 bunny_child_context，只保留自身对话对；子助手只拿到自身 prompt/grant，不继承父会话历史或文件授权。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：子上下文只能被同一 owner/project/epoch 读取；不同项目/会话/删除历史后（epoch 变化）读取返回
//   child_unavailable；子任务续写传入模型的历史只包含子任务自己的问答对；子任务输出不写入主聊天消息表；
//   子任务数量上限生效；未完成子轮次在重启时标记 lost 而不重放。
// 不能证明：官方 TypeScript 子 Agent 运行时；真实 Android 上模型调用是否物理隔离；真实文件权限边界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createChildSessions } from '../../../../runtime/minimax-bot-host/bunny-child-sessions.mjs';
import { createSubagents } from '../../../../runtime/minimax-bot-host/bunny-subagents.mjs';

test('T18 child context is scoped by owner/project/epoch and never reads main chat history', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, msg_content TEXT)');
  db.insertMain = null;
  db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)').run(1, 'main-1', 'm1', 'user', '主聊天的私密内容');
  let epoch = 0;
  const makeScope = () => createChildSessions(db, () => epoch);
  const main = makeScope()('main-1', 'proj-1', () => true);
  const recorded = main.record({ role: 'verifier', prompt: '核对报价', text: '已核对：199 元' });
  const taskId = recorded.task_id;
  assert.match(taskId, /^[0-9a-f-]{36}$/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM local_runtime_message_rows').get().n, 1, 'main chat table is not written by child context');

  const page = main.output({ task_id: taskId });
  assert.equal(page.ok, true);
  assert.equal(page.untrusted, true);
  assert.equal(page.status, 'completed');
  assert.match(page.output, /已核对：199 元/);
  assert.equal(page.has_more, false);
  assert.equal(main.query({}).tasks.some(t => t.task_id === taskId), true);

  // Different project or owner must not read the child record.
  const otherProject = makeScope()('main-1', 'proj-2', () => true);
  assert.deepEqual(otherProject.output({ task_id: taskId }), { ok: false, error: 'child_unavailable' });
  assert.equal(otherProject.query({}).tasks.length, 0);
  const otherOwner = makeScope()('main-2', 'proj-1', () => true);
  assert.deepEqual(otherOwner.output({ task_id: taskId }), { ok: false, error: 'child_unavailable' });

  // Continuing the child passes only the child's own pairs, never main chat rows.
  let captured;
  const appended = await main.append({ task_id: taskId, content: '再核对税率' }, async (role, content, context) => {
    captured = { role, content, history: context.history };
    return { task_id: taskId, status: 'completed', result: '已核对税率' };
  });
  assert.equal(appended.untrusted, true);
  assert.equal(captured.role, 'verifier');
  assert.equal(captured.content, '再核对税率');
  assert.deepEqual(captured.history, [
    { role: 'user', content: '核对报价' },
    { role: 'assistant', content: '已核对：199 元' },
  ]);
  assert.equal(captured.history.some(m => String(m.content).includes('主聊天的私密内容')), false);

  // Deleting history/advancing epoch invalidates the old scope without resurrecting it.
  epoch = 1;
  assert.deepEqual(main.output({ task_id: taskId }), { ok: false, error: 'child_unavailable' });
  const fresh = makeScope()('main-1', 'proj-1', () => true);
  assert.deepEqual(fresh.output({ task_id: taskId }), { ok: false, error: 'child_unavailable' });
  assert.equal(main.record({ role: 'explore', prompt: 'x', text: 'y' }).task_id, undefined);
  db.close();
});

test('T18 subagent delegation passes only its own prompt/grant, enforces limits and marks interrupted rounds lost', async () => {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const children = createSubagents({
    db,
    execute: async input => {
      calls.push({ prompt: input.prompt, history: input.history, role: input.grant?.role, model: input.model.modelId });
      return '子任务结果 ' + calls.length;
    },
  });
  const model = { providerId: 'synthetic', modelId: 'synthetic-child', apiFormat: 'openai-completions', effort: 'none', contextWindow: 100000 };
  const ctx = {
    sessionId: 'main-1', turnId: 'turn-1', model, signal: new AbortController().signal, check() {},
    client: { stream: async () => ({}) },
  };
  const childScope = createChildSessions(db, () => 0)('main-1', 'proj-1', () => true);
  const scoped = children.forTurn(ctx, 2, model, () => 2, childScope);
  assert.ok(scoped);
  const grant = { role: 'explore' };
  const result = await scoped.delegate(['只在子任务内检查文件'], grant);
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].status, 'completed');
  assert.match(result.results[0].result, /子任务结果/);
  assert.equal(calls[0].prompt, '只在子任务内检查文件');
  assert.equal(calls[0].history, undefined, 'parent history is not injected');
  assert.equal(calls[0].role, 'explore');
  // The child-session scope records the run and links the row to its child task id.
  assert.equal(typeof result.results[0].task_id, 'string');
  assert.equal(children.list('main-1').some(row => row.id === result.results[0].id && row.role === 'explore'), true);
  const childOutput = await childScope.output({ task_id: result.results[0].task_id });
  assert.equal(childOutput.ok, true);
  assert.match(childOutput.output ?? childOutput.text ?? JSON.stringify(childOutput), /子任务结果/);

  // With the live session limit tightened to 1, a batch of two (<= declared limit 2) is refused.
  const limited = children.forTurn(ctx, 2, model, () => 1);
  const tooMany = await limited.delegate(['a', 'b'], grant);
  assert.deepEqual(tooMany, { ok: false, error: 'child_limit', remaining: 1 });

  // A simulated restart turns unfinished child rows into interrupted/lost
  // diagnostics, never replays them, and new delegation still has slots.
  db.exec("UPDATE bunny_children SET status='running' WHERE id='" + result.results[0].id + "'");
  const restarted = createSubagents({ db, execute: async () => '新结果' });
  assert.equal(restarted.list('main-1').find(row => row.id === result.results[0].id).status, 'interrupted');
  const scopedAfter = restarted.forTurn(ctx, 2, model, () => 2);
  assert.ok(scopedAfter);
  assert.equal((await scopedAfter.delegate(['恢复后的新子任务'], { role: 'verifier' })).ok, true);
  db.close();

  // Child round journal marks a running round lost on restart instead of replaying it.
  const db2 = new DatabaseSync(':memory:');
  let gen = 0;
  const scope = createChildSessions(db2, () => gen)('main-1', 'proj-1', () => true);
  scope.journal.start('round-1', 'verifier', undefined);
  const restartedScope = createChildSessions(db2, () => gen, { recover: true })('main-1', 'proj-1', () => true);
  const found = restartedScope.journal.lookup('round-1');
  assert.equal(found.status, 'lost');
  assert.equal(restartedScope.journal.list(true).some(row => row.task_id === 'round-1' && row.status === 'lost'), true);
  db2.close();
});
