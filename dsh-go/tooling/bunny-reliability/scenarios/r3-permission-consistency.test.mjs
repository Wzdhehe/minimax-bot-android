// SPDX-License-Identifier: AGPL-3.0-only
// R3: permission consistency across real permission store, task scheduler,
// deliverable store, action loop, notes and subagent isolation. Host tests
// only; no Flutter or Android device claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openDatabase, createTaskWorld } from '../helpers/task-world.mjs';
import { makePermissionCard } from '../helpers/permission-cards.mjs';
import { delay, waitFor } from '../helpers/common.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createPermissionStore } from '../../android-node-probe/bunny-permissions.mjs';
import {
  APPROVAL_ACTIONS, PERMISSION_TTL_MS, coordinate, permissionDigest, permissionRequired,
  toolsForRequest,
} from '../../android-node-probe/bunny-actions.mjs';
import { createBunnyNotes } from '../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createSubagents } from '../../../runtime/minimax-bot-host/bunny-subagents.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import { createFakeBroker, responsesFunctionCall, responsesTextEvents } from '../fixtures/fake-broker.mjs';

const model = {
  providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-responses',
  contextWindow: 128000, maxTokens: 2048,
};

async function waitState(sch, sessionId, expected, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = await sch.getTask(sessionId);
    if (typeof expected === 'function' ? expected(task) : task?.state === expected) return task;
    if (Date.now() > deadline) throw Error('state timeout ' + sessionId + ':' + task?.state);
    await delay(5);
  }
}

async function startWaitingPermissionWorld({
  db, permissionStore, filesStore, taskId, card, clock = Date.now, concurrency,
}) {
  const world = createTaskWorld({ db, now: clock, permissionStore, concurrency });
  world.addTask(taskId, { content: '任务 ' + taskId, queuedAt: 100 });
  const ended = [];
  const permissionRounds = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    const index = world.submissions.indexOf(submission);
    setTimeout(() => {
      if (index === 0) {
        world.finish(sch, submission, 'completed', { ask: card, replyIds: ['assistant-ask-' + sessionId] });
        return;
      }
      let round;
      try { round = sch.roundFor(sessionId); } catch (error) { round = { error: error?.message }; }
      permissionRounds.push({ sessionId, kind: round.kind, permission: round.permission });
      if (round.permission?.requestId) {
        try {
          permissionStore.finish(round.permission.requestId, 'executed', '{"ok":true}', clock());
        } catch { /* outcome finish is asserted by callers where relevant */ }
      }
      sch.noteReply(sessionId, turnId, ['assistant-' + turnId + '-0']);
      world.finish(sch, submission, 'completed', {
        permissionOutcome: round.permission ? {
          requestId: round.permission.requestId, outcome: 'executed', result: '{"ok":true}',
        } : undefined,
        permissionResultOutcome: round.permission ? 'executed' : undefined,
      });
    }, 5);
  });
  await sch.kick();
  if (card) await waitState(sch, taskId, 'waiting_approval');
  return { world, sch, ended, permissionRounds };
}

test('R3 duplicate approval submission consumes a permission exactly once across scheduler races', async () => {
  const db = openDatabase();
  const clock = { value: 1000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  const existing = files.deliver({ name: 'report.md', content: 'version-1' });
  assert.equal(existing.created, true);
  const permissions = createPermissionStore({ db, now });
  const requestId = 'perm_33333333-3333-4333-8333-333333333333';
  const card = makePermissionCard({
    requestId, action: 'deliver_file',
    params: { name: 'report.md', content: 'approved replacement' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-perm' },
    createdAt: now(), files,
  });
  assert.equal(card.permission.targetVersion, files.targetState({ name: 'report.md' }).version);
  const { sch, world, permissionRounds } = await startWaitingPermissionWorld({
    db, permissionStore: permissions, filesStore: files, taskId: 'task-perm', card, clock: now,
  });
  const [first, second] = await Promise.allSettled([
    sch.resolvePermission({ requestId, decision: 'allow' }),
    sch.resolvePermission({ requestId, decision: 'allow' }),
  ]);
  const fulfilled = [first, second].filter(result => result.status === 'fulfilled');
  const rejected = [first, second].filter(result => result.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one approval wins');
  assert.equal(rejected.length, 1);
  assert.match(String(rejected[0].reason?.message), /bunny_task_request_closed/);
  await waitState(sch, 'task-perm', 'completed');
  assert.equal(world.calls.permissionClaims.length, 1, 'permission store claim ran once');
  assert.equal(permissionRounds.length, 1, 'one follow-up permission round');
  assert.equal(permissionRounds[0].permission.allow, true);
  assert.equal(permissionRounds[0].permission.action, 'deliver_file');
  assert.deepEqual(permissionRounds[0].permission.params, { name: 'report.md', content: 'approved replacement' });
  const record = permissions.get(requestId);
  assert.equal(record.decision, 'allow');
  assert.equal(record.outcome, 'executed');
  // Direct second claim also fails closed.
  assert.throws(() => permissions.claim({
    requestId, messageId: 'assistant-ask-task-perm', schemaVersion: 1, decision: 'allow',
    digest: card.permission.digest, targetVersion: card.permission.targetVersion,
    source: card.permission.source, nowMs: now(),
  }), /permission_closed/);
  db.close();
});

test('R3 main-chat and task-detail cannot cross-claim the same decision; source isolation is enforced', async () => {
  const db = openDatabase();
  const clock = { value: 2000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  files.deliver({ name: 'shared.md', content: 'v1' });
  const permissions = createPermissionStore({ db, now });
  const requestId = 'perm_44444444-4444-4444-8444-444444444444';
  const card = makePermissionCard({
    requestId, action: 'deliver_file', params: { name: 'shared.md', content: 'v2' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-own' },
    createdAt: now(), files,
  });
  const { sch, permissionRounds } = await startWaitingPermissionWorld({
    db, permissionStore: permissions, filesStore: files, taskId: 'task-own', card, clock: now,
  });
  const claimBase = {
    requestId, messageId: 'assistant-ask-task-own', schemaVersion: 1, decision: 'allow',
    digest: card.permission.digest, targetVersion: card.permission.targetVersion, nowMs: now(),
  };
  assert.throws(() => permissions.claim({ ...claimBase, source: { kind: 'main', sessionId: 'root' } }),
    /permission_source_mismatch/, 'main chat cannot consume a task-sourced approval');
  assert.throws(() => permissions.claim({ ...claimBase, source: { kind: 'task', sessionId: 'task-other' } }),
    /permission_source_mismatch/, 'another task cannot consume the approval');
  const resolved = await sch.resolvePermission({ requestId, decision: 'allow' });
  assert.equal(resolved.decision, 'allow');
  await waitState(sch, 'task-own', 'completed');
  assert.equal(permissionRounds.length, 1);
  assert.equal(permissionRounds[0].permission.requestId, requestId);
  assert.throws(() => permissions.claim({ ...claimBase, source: { kind: 'main', sessionId: 'root' } }),
    /permission_source_mismatch/);
  assert.equal(permissions.get(requestId).outcome, 'executed');
  db.close();
});

test('R3 expired approval fails closed, records expiry and never starts a follow-up round', async () => {
  const db = openDatabase();
  const clock = { value: 3000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  files.deliver({ name: 'expire.md', content: 'v1' });
  const permissions = createPermissionStore({ db, now });
  const requestId = 'perm_55555555-5555-4555-8555-555555555555';
  const card = makePermissionCard({
    requestId, action: 'deliver_file', params: { name: 'expire.md', content: 'v2' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-exp' }, createdAt: now(), files,
  });
  const { sch, world, ended } = await startWaitingPermissionWorld({
    db, permissionStore: permissions, filesStore: files, taskId: 'task-exp', card, clock: now,
  });
  clock.value = card.expiresAt;
  await assert.rejects(() => sch.resolvePermission({ requestId, decision: 'allow' }),
    /bunny_task_request_expired|bunny_task_request_closed/);
  const task = await sch.getTask('task-exp');
  assert.equal(task.state, 'failed');
  assert.equal(task.error, 'permission_expired');
  assert.equal(world.calls.submitsLog.length, 1, 'no permission follow-up round');
  assert.ok(ended.some(event => event.state === 'failed' && event.error === 'permission_expired'));
  assert.equal(permissions.get(requestId).status, 'pending', 'scheduler expiry only closes its request row');
  assert.throws(() => permissions.claim({
    requestId, messageId: 'assistant-ask-task-exp', schemaVersion: 1, decision: 'allow',
    digest: card.permission.digest, targetVersion: card.permission.targetVersion,
    source: card.permission.source, nowMs: now(),
  }), /permission_expired/);
  const expired = permissions.get(requestId);
  assert.equal(expired.status, 'completed');
  assert.equal(expired.outcome, 'expired');
  db.close();
});

test('R3 stale approval after task stop cannot resume or execute', async () => {
  const db = openDatabase();
  const clock = { value: 4000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  files.deliver({ name: 'stopped.md', content: 'v1' });
  const permissions = createPermissionStore({ db, now });
  const requestId = 'perm_66666666-6666-4666-8666-666666666666';
  const card = makePermissionCard({
    requestId, action: 'deliver_file', params: { name: 'stopped.md', content: 'v2' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-stop' }, createdAt: now(), files,
  });
  const { sch, world, permissionRounds } = await startWaitingPermissionWorld({
    db, permissionStore: permissions, filesStore: files, taskId: 'task-stop', card, clock: now,
  });
  const cancelled = await sch.cancelTask('task-stop');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(sch.listRequests('task-stop').find(item => item.requestId === requestId).status, 'cancelled');
  await assert.rejects(() => sch.resolvePermission({ requestId, decision: 'allow' }),
    /bunny_task_request_closed/);
  await delay(20);
  assert.equal((await sch.getTask('task-stop')).state, 'cancelled');
  assert.equal(permissionRounds.length, 0);
  assert.equal(world.calls.submitsLog.length, 1);
  assert.equal(files.read(files.list({}).files[0].id).text, 'v1');
  db.close();
});

test('R3 changed target file and changed parameters are rejected; unchanged approval executes once', async () => {
  const db = openDatabase();
  const clock = { value: 5000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  const permissions = createPermissionStore({ db, now });
  const broker = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      startSse();
      for (const event of responsesTextEvents('已完成后续回复', { chunks: 2 })) sendEvent(event);
      endSse();
    },
  });
  try {
    const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
    const makeRun = card => ({
      role: 'task', model, source: { kind: 'task', sessionId: 'task-x' }, permissionMode: 'default',
      permission: {
        requestId: card.permission.requestId, action: card.permission.action,
        params: card.permission.params, digest: card.permission.digest,
        targetVersion: card.permission.targetVersion, allow: true,
      },
    });
    const executeApproved = async card => {
      const events = [];
      const outcomes = [];
      const result = await coordinate(makeRun(card), {
        client,
        input: [{ role: 'user', content: '继续' }],
        files: { store: files, taskSource: 'task:task-x' },
        signal: new AbortController().signal,
        check() {},
        onToolCall: event => events.push(event),
        onPermissionOutcome: (requestId, outcome, text) => outcomes.push({ requestId, outcome, text }),
      }, () => {});
      return { result, events, outcomes };
    };

    // Target changes after approval: executeDeliverable compares baseVersion with targetVersion.
    files.deliver({ name: 'changed.md', content: 'v1' });
    const changedId = 'perm_77777777-7777-4777-8777-777777777777';
    const changedCard = makePermissionCard({
      requestId: changedId, action: 'deliver_file', params: { name: 'changed.md', content: 'approved v2' },
      risk: 'high', source: { kind: 'task', sessionId: 'task-x' }, createdAt: now(), files,
    });
    const changedMessageId = 'assistant-changed';
    permissions.create({ messageId: changedMessageId, permission: changedCard.permission, nowMs: now() });
    permissions.claim({
      requestId: changedId, messageId: changedMessageId, schemaVersion: 1, decision: 'allow',
      digest: changedCard.permission.digest, targetVersion: changedCard.permission.targetVersion,
      source: changedCard.permission.source, nowMs: now(),
    });
    files.deliver({ name: 'changed.md', content: 'concurrent writer v2' });
    const changedOutcome = await executeApproved(changedCard);
    const changedEvent = changedOutcome.events.find(event => event.phase === 'finished' && event.name === 'deliver_file');
    assert.equal(changedEvent.status, 'failed');
    assert.equal(JSON.parse(changedEvent.result).error, 'version_conflict');
    assert.equal(files.read(files.list({}).files.find(file => file.name === 'changed.md').id).text, 'concurrent writer v2');
    assert.equal(changedOutcome.outcomes.length, 1);
    assert.equal(changedOutcome.outcomes[0].outcome, 'failed');
    assert.equal(permissions.finish(changedId, 'failed', changedEvent.result, now()), true);
    assert.equal(permissions.get(changedId).outcome, 'failed');
    assert.deepEqual(changedOutcome.result, ['已完成后续回复']);

    // Parameter change: digest mismatch is rejected and does not consume the pending request.
    files.deliver({ name: 'params.md', content: 'v1' });
    const paramsId = 'perm_88888888-8888-4888-8888-888888888888';
    const paramsCard = makePermissionCard({
      requestId: paramsId, action: 'deliver_file', params: { name: 'params.md', content: 'approved' },
      risk: 'high', source: { kind: 'task', sessionId: 'task-x' }, createdAt: now(), files,
    });
    permissions.create({ messageId: 'assistant-params', permission: paramsCard.permission, nowMs: now() });
    const changedParams = { name: 'params.md', content: 'attacker changed content' };
    assert.throws(() => permissions.claim({
      requestId: paramsId, messageId: 'assistant-params', schemaVersion: 1, decision: 'allow',
      digest: permissionDigest('deliver_file', changedParams),
      targetVersion: paramsCard.permission.targetVersion, source: paramsCard.permission.source, nowMs: now(),
    }), /permission_digest_mismatch/);
    assert.throws(() => permissions.claim({
      requestId: paramsId, messageId: 'assistant-params', schemaVersion: 1, decision: 'allow',
      digest: paramsCard.permission.digest, targetVersion: '0'.repeat(64),
      source: paramsCard.permission.source, nowMs: now(),
    }), /permission_version_mismatch/);
    assert.equal(permissions.get(paramsId).status, 'pending');
    const badCard = { ...paramsCard.permission, digest: '0'.repeat(64) };
    assert.throws(() => permissions.create({ messageId: 'bad-card', permission: badCard, nowMs: now() }),
      /permission_card_invalid/);
    const paramsClaim = permissions.claim({
      requestId: paramsId, messageId: 'assistant-params', schemaVersion: 1, decision: 'allow',
      digest: paramsCard.permission.digest, targetVersion: paramsCard.permission.targetVersion,
      source: paramsCard.permission.source, nowMs: now(),
    });
    assert.deepEqual(paramsClaim.params, { name: 'params.md', content: 'approved' },
      'store returns the originally approved parameters, never mutation input');
    const paramsOutcome = await executeApproved(paramsCard);
    assert.equal(files.read(files.list({}).files.find(file => file.name === 'params.md').id).text, 'approved');
    const paramsFinished = paramsOutcome.events.find(event => event.phase === 'finished' && event.name === 'deliver_file');
    assert.equal(paramsFinished.status, 'completed');
    assert.equal(paramsOutcome.outcomes[0].outcome, 'executed');
    assert.equal(permissions.finish(paramsId, 'executed', paramsFinished.result, now()), true);
    assert.equal(permissions.get(paramsId).outcome, 'executed');
    assert.equal(permissions.finish(paramsId, 'executed', paramsFinished.result, now()), false,
      'a completed permission cannot be finished twice');
    assert.equal(broker.requests.length, 2);
  } finally {
    await broker.close();
    db.close();
  }
});

test('R3 two tasks keep their approvals isolated and resume independently', async () => {
  const db = openDatabase();
  const clock = { value: 6000 };
  const now = () => clock.value;
  const files = createDeliverableStore({ db });
  const permissions = createPermissionStore({ db, now });
  const world = createTaskWorld({ db, now, permissionStore: permissions, concurrency: () => 2 });
  world.addTask('task-one', { content: '任务一', queuedAt: 100 });
  world.addTask('task-two', { content: '任务二', queuedAt: 101 });
  const requestOne = 'perm_99999999-9999-4999-8999-999999999991';
  const requestTwo = 'perm_99999999-9999-4999-8999-999999999992';
  const cardOne = makePermissionCard({
    requestId: requestOne, action: 'browser', params: { action: 'open', url: 'https://one.example' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-one' }, createdAt: now(),
  });
  const cardTwo = makePermissionCard({
    requestId: requestTwo, action: 'browser', params: { action: 'open', url: 'https://two.example' },
    risk: 'high', source: { kind: 'task', sessionId: 'task-two' }, createdAt: now(),
  });
  const rounds = [];
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  world.setSubmitHandler(({ submission, sessionId, turnId }) => {
    const index = world.submissions.findIndex(item => item.turnId === turnId);
    setTimeout(() => {
      if (index < 2) {
        world.finish(sch, submission, 'completed', {
          ask: sessionId === 'task-one' ? cardOne : cardTwo,
          replyIds: ['assistant-ask-' + sessionId],
        });
        return;
      }
      const round = sch.roundFor(sessionId);
      rounds.push({ sessionId, permission: round.permission });
      if (round.permission?.requestId) {
        try { permissions.finish(round.permission.requestId, 'executed', '{"ok":true}', now()); } catch {}
      }
      world.finish(sch, submission, 'completed', {
        permissionOutcome: { requestId: round.permission?.requestId, outcome: 'executed', result: '{"ok":true}' },
        permissionResultOutcome: 'executed',
      });
    }, 5);
  });
  await sch.kick();
  await waitState(sch, 'task-one', 'waiting_approval');
  await waitState(sch, 'task-two', 'waiting_approval');
  assert.equal(world.calls.submitsLog.length, 2);
  assert.deepEqual(sch.listRequests('task-one').map(item => item.requestId), [requestOne]);
  assert.deepEqual(sch.listRequests('task-two').map(item => item.requestId), [requestTwo]);

  const claimBase = (card, sessionId) => ({
    requestId: card.permission.requestId, messageId: 'assistant-ask-' + sessionId, schemaVersion: 1,
    decision: 'allow', digest: card.permission.digest, targetVersion: card.permission.targetVersion, nowMs: now(),
  });
  assert.throws(() => permissions.claim({ ...claimBase(cardOne, 'task-one'), source: { kind: 'task', sessionId: 'task-two' } }),
    /permission_source_mismatch/);

  const resolvedOne = await sch.resolvePermission({ requestId: requestOne, decision: 'allow' });
  assert.equal(resolvedOne.sessionId, 'task-one');
  const doneOne = await waitState(sch, 'task-one', 'completed');
  assert.equal(doneOne.state, 'completed');
  const stillTwo = await sch.getTask('task-two');
  assert.equal(stillTwo.state, 'waiting_approval');
  assert.equal(stillTwo.pendingRequest.requestId, requestTwo);
  assert.equal(permissions.get(requestTwo).status, 'pending');
  assert.equal(permissions.get(requestOne).outcome, 'executed');
  assert.equal(rounds.filter(round => round.sessionId === 'task-one').length, 1);
  assert.equal(rounds.filter(round => round.sessionId === 'task-two').length, 0);

  const resolvedTwo = await sch.resolvePermission({ requestId: requestTwo, decision: 'deny' });
  assert.equal(resolvedTwo.decision, 'deny');
  const doneTwo = await waitState(sch, 'task-two', 'completed');
  assert.equal(doneTwo.state, 'completed');
  assert.equal(rounds.filter(round => round.sessionId === 'task-two').length, 1);
  assert.equal(rounds.find(round => round.sessionId === 'task-two').permission.allow, false);
  assert.equal(permissions.get(requestTwo).decision, 'deny');
  assert.equal(permissions.get(requestTwo).outcome, 'denied');
  assert.equal(permissions.get(requestOne).outcome, 'executed');
  db.close();
});

test('R3 subagents never inherit parent permissions, file grants or tools and mark interrupted children on restart', async () => {
  const db = openDatabase();
  const calls = [];
  const controller = new AbortController();
  let startedResolve;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const sub1 = createSubagents({
    db,
    execute: async input => {
      calls.push({ model: input.model, prompt: input.prompt, grant: input.grant, hasClient: Boolean(input.client) });
      startedResolve();
      return new Promise((resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(Error('bunny_turn_closed')), { once: true });
      });
    },
  });
  const ctx = {
    sessionId: 'task-parent', turnId: 'turn-parent',
    signal: controller.signal,
    check() {},
    client: { stream() { throw Error('child must not use parent stream directly'); } },
  };
  const childModel = { providerId: 'p', modelId: 'm', apiFormat: 'openai-responses', effort: 'low', contextWindow: 1000 };
  const delegation = sub1.forTurn(ctx, 3, childModel);
  const batchPromise = delegation.delegate(['只做独立分析'], undefined);
  await started;
  await delay(10);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].grant, undefined, 'no implicit parent grant is passed');
  assert.deepEqual(calls[0].prompt, '只做独立分析');
  const listed = sub1.list('task-parent');
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].tools, []);
  assert.equal(listed[0].role, 'worker');

  // A fresh process marks queued/running children interrupted and never replays them.
  const sub2 = createSubagents({ db, execute: async () => 'unused' });
  assert.equal(sub2.list('task-parent')[0].status, 'interrupted');
  controller.abort();
  const batch = await batchPromise;
  assert.equal(batch.ok, false);
  assert.equal(sub2.list('task-parent')[0].status, 'stopped');
  db.close();

  // Real child-role action loop rejects a parent-only tool call before execution.
  const db2 = openDatabase();
  const store = createDeliverableStore({ db: db2 });
  const broker = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      startSse();
      sendEvent(responsesFunctionCall({
        callId: 'call_child_escape', name: 'deliver_file',
        args: { name: 'escaped.md', content: 'should not exist' },
      }));
      endSse();
    },
  });
  try {
    const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
    await assert.rejects(() => coordinate({
      role: 'child', model, source: { kind: 'task', sessionId: 'task-parent' }, permissionMode: 'bypassPermissions',
    }, {
      client,
      input: [{ role: 'user', content: '尝试越权' }],
      files: { store, taskSource: 'task:task-parent' },
      signal: new AbortController().signal,
      check() {},
    }, () => {}), /unexpected_action/);
    assert.deepEqual(store.list({}).files, [], 'child call never writes deliverables');
    assert.equal(broker.requests.length, 1);
  } finally {
    await broker.close();
    db2.close();
  }
});

test('R3 revoked tools and stale note approvals reject old calls without writing', async () => {
  const db = openDatabase();
  let clock = 7000;
  const notes = createBunnyNotes({ db, now: () => clock });
  const context = notes.context();
  notes.handle({ op: 'toggle', enabled: true, version: context.version });
  const current = notes.context();
  const proposal = notes.propose('remember', { op: 'save', key: 'format', text: '以后请用表格' },
    { kind: 'main', userMessageId: 'user-msg-1' }, current.version);
  const staleApproval = {
    action: 'remember', params: proposal.body, targetVersion: String(current.version), allow: true,
  };
  assert.equal(notes.handle({ op: 'list' }).items.length, 0);
  // User revokes/re-enables the note feature, changing its version.
  notes.handle({ op: 'toggle', enabled: false, version: notes.context().version });
  notes.handle({ op: 'toggle', enabled: true, version: notes.context().version });
  assert.throws(() => notes.commit(staleApproval), /version_conflict/);
  assert.equal(notes.handle({ op: 'list' }).items.length, 0, 'stale note approval never writes after revocation');

  // With notes disabled the tool is absent from the advertised request tools.
  notes.handle({ op: 'toggle', enabled: false, version: notes.context().version });
  const disabledTools = toolsForRequest({
    role: 'assistant', chief: null, notes: notes.context(), recall: null, hasWorker: false,
  }).map(tool => tool.name);
  assert.equal(disabledTools.includes('remember'), false, 'memory tool hidden while disabled');
  // The work ledger is independent of the long-term memory switch.
  assert.equal(disabledTools.includes('work_ledger'), true);

  const broker = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      startSse();
      sendEvent(responsesFunctionCall({
        callId: 'call_revoked_note', name: 'remember',
        args: { op: 'save', key: 'format', text: '以后请用表格' },
      }));
      endSse();
    },
  });
  try {
    const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
    await assert.rejects(() => coordinate({
      role: 'assistant', model, source: { kind: 'main', sessionId: 'root' },
      permissionMode: 'bypassPermissions',
    }, {
      client,
      input: [{ role: 'user', content: '记住我的格式偏好' }],
      files: { store: null },
      notes,
      signal: new AbortController().signal,
      check() {},
    }, () => {}), /unexpected_action/);
    assert.equal(notes.handle({ op: 'list' }).items.length, 0);
    assert.equal(notes.context().enabled, false);
    // Permission requirements remain independent of UI text; risky actions still gate.
    assert.ok(permissionRequired('default', 'deliver_file', { name: 'x' }, { overwrite: true }));
    assert.ok(APPROVAL_ACTIONS.has('remember'));
  } finally {
    await broker.close();
    db.close();
  }
});
