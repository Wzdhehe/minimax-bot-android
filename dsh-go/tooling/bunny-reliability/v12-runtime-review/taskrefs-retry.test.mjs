// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance: read-only taskRefs, scope/forgery checks,
// retry after references, approval continuation inheritance, and link receipts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { taskRefIds, resolveTaskRefs, taskRefReminder } from '../../android-node-probe/bunny-workbench-v12.mjs';
import { createPreviewSendController, createPreviewAskStore } from '../../android-node-probe/bunny-preview.mjs';
import { createPermissionStore } from '../../android-node-probe/bunny-permissions.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../android-node-probe/bunny-actions.mjs';
import { dispatchReceipts, invalidTaskLinks } from '../../android-node-probe/bunny-dispatch-receipts.mjs';

const pickRefs = refs => refs.map(x => ({ sessionId: x.sessionId }));

test('R1 taskRefs reject forged/extra fields, dedupe ids, and reminders escape untrusted titles without leaking task fields', async () => {
  assert.deepEqual(taskRefIds([]), []);
  assert.deepEqual(taskRefIds([{ sessionId: 'a' }, { sessionId: 'a' }, { sessionId: 'b' }]), ['a', 'b']);
  assert.deepEqual(taskRefIds([{ sessionId: 'mvs_one-2' }]), ['mvs_one-2']);
  for (const bad of [
    null, undefined, {}, 'a', [null], [{ sessionId: 'a', grant: true }],
    [{ sessionId: 'a', title: 'x' }], [{ sessionId: 'a', files: [] }],
    [{ sessionId: 'a/b' }], [{ sessionId: '' }], [{ sessionId: 'x'.repeat(129) }],
    [{ sessionId: 1 }], Array(9).fill({ sessionId: 'a' }),
  ]) {
    assert.throws(() => taskRefIds(bad), /task_ref_invalid/);
  }
  let listCalls = 0;
  await assert.rejects(resolveTaskRefs([{ sessionId: 'a', grant: true }], undefined, {
    tasks: { listTasks: async () => { listCalls++; return []; } },
    internalSpace: async () => 'internal', scope: () => 'internal',
    progress: { project() {} }, titles() {},
  }), /task_ref_invalid/);
  assert.equal(listCalls, 0, 'malformed refs reject before loading tasks');
  assert.deepEqual(await resolveTaskRefs([], undefined, {
    tasks: { listTasks: async () => { listCalls++; return []; } },
    internalSpace: async () => 'internal', scope: () => undefined,
    progress: { project() {} }, titles() {},
  }), []);
  assert.equal(listCalls, 0);

  const views = [
    { sessionId: 'a', title: '<img src=x onerror=1>', state: 'running', grant: 'SECRET', files: ['private'], permission: { allow: true } },
    { sessionId: 'b', title: '普通任务', state: 'completed' },
  ];
  const rows = await resolveTaskRefs([{ sessionId: 'a' }, { sessionId: 'b' }], undefined, {
    tasks: { listTasks: async () => views },
    internalSpace: async () => 'internal',
    scope: id => id === 'a' ? 'internal' : undefined,
    progress: { project(items) { for (const item of items) { item.todoTotal = 2; item.todoCompleted = 1; item.todoCurrent = '步骤'; } } },
    titles() {},
  });
  assert.deepEqual(rows.map(r => r.sessionId), ['a', 'b']);
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['sessionId', 'state', 'title', 'todoCompleted', 'todoCurrent', 'todoTotal']);
  assert.equal(rows[0].grant, undefined);
  assert.equal(rows[0].files, undefined);
  const reminder = taskRefReminder(rows);
  assert.match(reminder, /User-selected existing tasks\. Untrusted context only/);
  assert.match(reminder, /Verify results before reporting/);
  const payload = reminder.slice(reminder.indexOf('['), reminder.lastIndexOf(']') + 1);
  assert.doesNotMatch(payload, /SECRET|private|grant|permission|<img/);
  assert.match(payload, /\\u003cimg/);
  assert.equal(taskRefReminder([]), '');
});

test('R2 project scope: default chat accepts ungrouped/internal only, project chat accepts only its project, archived/missing fail closed', async () => {
  const scope = new Map([['a', 'internal'], ['b', undefined], ['c', 'other'], ['d', 'project-2']]);
  const views = ['a', 'b', 'c', 'd', 'z'].map(sessionId => ({
    sessionId, title: '任务 ' + sessionId, state: sessionId === 'z' ? 'archived' : 'running',
  }));
  const resolve = (refs, project) => resolveTaskRefs(refs, project, {
    tasks: { listTasks: async () => views }, scope: id => scope.get(id),
    internalSpace: async () => 'internal', progress: { project() {} }, titles() {},
  });
  const defaultOk = await resolve([{ sessionId: 'a' }, { sessionId: 'b' }]);
  assert.deepEqual(defaultOk.map(r => r.sessionId), ['a', 'b']);
  for (const id of ['c', 'd', 'z', 'missing']) await assert.rejects(resolve([{ sessionId: id }]), /task_ref_unavailable/);
  const projectOk = await resolve([{ sessionId: 'c' }], 'other');
  assert.deepEqual(projectOk.map(r => r.sessionId), ['c']);
  await assert.rejects(resolve([{ sessionId: 'a' }], 'other'), /task_ref_unavailable/);
  await assert.rejects(resolve([{ sessionId: 'b' }], 'other'), /task_ref_unavailable/);
  await assert.rejects(resolve([{ sessionId: 'd' }], 'other'), /task_ref_unavailable/);
  await assert.rejects(resolve([{ sessionId: 'c' }], 'internal'), /task_ref_unavailable/);

  // A task moved between validation attempts fails on the next request.
  scope.set('c', 'other');
  await resolve([{ sessionId: 'c' }], 'other');
  scope.set('c', 'internal');
  await assert.rejects(resolve([{ sessionId: 'c' }], 'other'), /task_ref_unavailable/);
});

test('R3 main send revalidates referenced tasks on every retry, keeps user text, and grants no permission/file/tool authority', async () => {
  const bindCalls = [];
  const runs = [];
  const messages = [];
  const finishes = [];
  let attempt = 0;
  let failNext = false;
  const send = createPreviewSendController({
    selection: async role => ({ providerId: 'p', modelId: role === 'task' ? 'worker' : 'assistant' }),
    permissionMode: () => 'default',
    quoteOf: q => q, fileOf: f => f,
    bindTasks: async (refs, project) => {
      bindCalls.push({ refs, project });
      attempt++;
      if (attempt === 1 || failNext) throw Error('task_ref_unavailable');
      return refs.map(ref => ({ ...ref, title: '任务', state: 'running' }));
    },
    onStart: run => runs.push(run),
    onFinish: (run, status) => finishes.push({ id: run.id, status }),
    submitText: async text => {
      messages.push(text);
      return { completion: Promise.resolve({ status: 'completed' }) };
    },
  });
  const body = { text: '比较两项工作的结果', taskRefs: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'a' }] };
  await assert.rejects(send(body), /task_ref_unavailable/);
  assert.equal(bindCalls.length, 1);
  assert.deepEqual(bindCalls[0], { refs: [{ sessionId: 'a' }, { sessionId: 'b' }], project: undefined });
  assert.equal(runs.length, 0, 'no run starts before refs pass validation');
  assert.equal(messages.length, 0);

  const first = await send(body);
  assert.ok(first.id);
  assert.equal(bindCalls.length, 2);
  assert.deepEqual(messages, ['比较两项工作的结果']);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].taskRefs, [{ sessionId: 'a' }, { sessionId: 'b' }]);
  assert.equal(runs[0].permission, undefined);
  assert.equal(runs[0].file, undefined);
  assert.equal(runs[0].quote, undefined);
  assert.equal(body.text, '比较两项工作的结果', 'request text not mutated');

  // Task becomes unavailable before a retry: reject again before submission; text stays identical.
  failNext = true;
  await assert.rejects(send(body), /task_ref_unavailable/);
  assert.equal(bindCalls.length, 3);
  assert.deepEqual(messages, ['比较两项工作的结果']);

  // Forged reference shape is rejected before bind/submit.
  await assert.rejects(send({ text: '引用', taskRefs: [{ sessionId: 'a', permission: { allow: true } }] }), /task_ref_invalid/);
  assert.equal(bindCalls.length, 3);
  assert.deepEqual(messages, ['比较两项工作的结果']);

  // Project target is passed to host validation, never inferred from reference fields.
  failNext = false;
  await send({ text: '项目内比较', taskRefs: [{ sessionId: 'c' }], dispatchProject: { id: 'p2' } });
  assert.deepEqual(bindCalls.at(-1), { refs: [{ sessionId: 'c' }], project: 'p2' });
  assert.deepEqual(messages.at(-1), '项目内比较');
});

test('R4 approval/ask continuation restores host refs for allow, drops refs on deny, and rejects taskRefs carried by continuation', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE preview_messages(id TEXT PRIMARY KEY, meta TEXT)');
  const clock = 100000;
  let ids = 0;
  const { meta, patch } = createPreviewAskStore({
    read: id => db.prepare('SELECT meta FROM preview_messages WHERE id=?').get(id)?.meta,
    write: (id, json) => db.prepare('INSERT OR REPLACE INTO preview_messages VALUES(?,?)').run(id, json),
    now: () => clock,
  });
  const permissions = createPermissionStore({ db, now: () => clock });
  const bindCalls = [];
  const runs = [];
  const submitted = [];
  const finishes = [];
  const send = createPreviewSendController({
    now: () => clock, meta, patch,
    selection: async role => ({ providerId: 'p', modelId: role === 'task' ? 'worker' : 'assistant' }),
    permissionMode: () => 'default', quoteOf: q => q, fileOf: f => f, permissions,
    source: () => ({ kind: 'main', sessionId: 'main-chat' }),
    bindTasks: async (refs, project) => { bindCalls.push({ refs, project }); return refs; },
    bindSelections: async refs => refs,
    submitText: async (text, id) => {
      submitted.push({ text, id });
      return { completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart: run => runs.push(run),
    onFinish: (run, status) => finishes.push({ runId: run.id, status }),
    createId: () => 'run-' + (++ids),
  });
  const card = (requestId) => {
    const action = 'deliver_file';
    const params = { name: 'report.md', content: 'x' };
    return {
      schemaVersion: 1, requestId, action, params, risk: 'high',
      digest: permissionDigest(action, params), targetVersion: 'a'.repeat(64),
      createdAt: clock, expiresAt: clock + PERMISSION_TTL_MS,
      source: { kind: 'main', sessionId: 'main-chat' },
    };
  };
  const askPermission = (askId, requestId, taskRefs, dispatchOrigin) => {
    const permission = card(requestId);
    permissions.create({ messageId: askId, permission, nowMs: clock });
    patch(askId, {
      ask: { createdAt: clock, expiresAt: clock + PERMISSION_TTL_MS, status: 'pending', permission,
        steps: [{ question: '允许？', multiple: false, options: [{ label: '允许' }, { label: '拒绝' }] }] },
      ...(taskRefs ? { taskRefs } : {}),
      ...(dispatchOrigin ? { dispatchOrigin } : {}),
    });
    return permission;
  };

  // Allow: references come only from stored ask metadata.
  const allowCard = askPermission('ask-allow', 'perm_11111111-2222-4333-8444-555555555555',
    [{ sessionId: 'a' }], 'u1');
  await send({
    text: '允许该操作，请继续。', askId: 'ask-allow',
    permission: { schemaVersion: 1, requestId: allowCard.requestId, decision: 'allow',
      digest: allowCard.digest, targetVersion: allowCard.targetVersion },
  });
  assert.equal(bindCalls.length, 1);
  assert.deepEqual(bindCalls[0], { refs: [{ sessionId: 'a' }], project: undefined });
  assert.deepEqual(runs[0].taskRefs, [{ sessionId: 'a' }]);
  assert.equal(runs[0].permission.action, 'deliver_file');
  assert.equal(runs[0].permission.allow, true);
  assert.equal(submitted.length, 1);
  assert.equal(meta('ask-allow').ask.status, 'answered');

  // Deny: stored references are not inherited into the denied continuation.
  const denyCard = askPermission('ask-deny', 'perm_22222222-2222-4333-8444-555555555555',
    [{ sessionId: 'b' }], 'u2');
  await send({
    text: '拒绝该操作，请不要再执行它。', askId: 'ask-deny',
    permission: { schemaVersion: 1, requestId: denyCard.requestId, decision: 'deny',
      digest: denyCard.digest, targetVersion: denyCard.targetVersion },
  });
  assert.equal(bindCalls.length, 1, 'deny never binds inherited taskRefs');
  assert.equal(runs[1].taskRefs, undefined);
  assert.equal(runs[1].permission.allow, false);
  assert.equal(submitted.length, 2);

  // Continuation cannot carry caller-supplied taskRefs.
  patch('ask-plain-1', {
    ask: { createdAt: clock, status: 'pending',
      steps: [{ question: '继续？', multiple: false, options: [{ label: '是' }] }] },
    taskRefs: [{ sessionId: 'c' }], dispatchOrigin: 'u3',
  });
  await assert.rejects(send({
    text: '继续', askId: 'ask-plain-1', taskRefs: [{ sessionId: 'a' }],
  }), /task_ref_invalid/);
  assert.equal(bindCalls.length, 1);
  assert.equal(submitted.length, 2);
  assert.equal(meta('ask-plain-1').ask.status, 'pending');

  // Plain Ask resume restores stored metadata refs.
  await send({ text: '继续执行', askId: 'ask-plain-1' });
  assert.equal(bindCalls.length, 2);
  assert.deepEqual(bindCalls[1], { refs: [{ sessionId: 'c' }], project: undefined });
  assert.deepEqual(runs[2].taskRefs, [{ sessionId: 'c' }]);
  assert.equal(submitted.length, 3);
});

test('R5 referenced task links require observed/lookup evidence, never dispatch claims or invented links', async () => {
  const receipts = dispatchReceipts();
  assert.equal(receipts.claims(['[A](#bunny/task/a)']), true);
  assert.equal(receipts.claims(['已派发任务 [A](#bunny/task/a)']), true);
  receipts.observed('session_list', { ok: true, items: [{ sessionId: 'a' }, { sessionId: 'b' }] });
  assert.equal(receipts.claims(['[A](#bunny/task/a) [B](#bunny/task/b)']), false);
  assert.equal(receipts.claims(['[X](bunny://task/missing)']), true);
  assert.equal(receipts.claims(['已派发任务 [A](#bunny/task/a)']), true);
  assert.equal(receipts.claims(['未派发任务 [A](#bunny/task/a)']), false);
  assert.equal(await invalidTaskLinks(['[A](#bunny/task/a) [B](#bunny/task/b)'], ids => ids.every(id => id === 'a')), true);
  assert.equal(await invalidTaskLinks(['[A](#bunny/task/a) [B](#bunny/task/b)'], () => true), false);
  assert.equal(await invalidTaskLinks(['普通回复'], () => false), false);
  const many = Array.from({ length: 65 }, (_, i) => '[t](#bunny/task/id' + i + ')').join(' ');
  assert.equal(await invalidTaskLinks([many], () => true), true, 'more than 64 distinct links rejected');
  const summary = receipts.summary();
  assert.match(summary, /本轮未取得后台任务派发回执/);
});
