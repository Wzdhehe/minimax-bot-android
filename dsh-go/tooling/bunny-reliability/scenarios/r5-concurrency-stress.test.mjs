// SPDX-License-Identifier: AGPL-3.0-only
// R5: multi-task concurrency stress and Linux host performance measurements.
// Real scheduler, permission ports, deliverable store, model broker client and
// schedule dispatcher; fake loopback broker only. Host numbers are not Android
// device performance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, createTaskWorld } from '../helpers/task-world.mjs';
import { delay, percentile, roundNumber } from '../helpers/common.mjs';
import { runConcurrencyBenchmark } from '../helpers/r5-harness.mjs';
import { createFakeBroker, responsesTextEvents } from '../fixtures/fake-broker.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import { createSchedules } from '../../../runtime/minimax-bot-host/bunny-schedules.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createPermissionStore } from '../../android-node-probe/bunny-permissions.mjs';
import { coordinate } from '../../android-node-probe/bunny-actions.mjs';
import { makePermissionCard } from '../helpers/permission-cards.mjs';

const model = {
  providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-responses',
  contextWindow: 128000, maxTokens: 2048,
};

async function poll(check, { timeoutMs = 6000, intervalMs = 5, message = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) throw Error('timed out waiting for ' + message);
    await delay(intervalMs);
  }
}

test('R5 concurrency 1, 2 and 4 overlaps real model streams without exceeding capacity', async () => {
  const measured = [];
  for (const limit of [1, 2, 4]) {
    const taskCount = 6;
    const db = openDatabase();
    const world = createTaskWorld({ db, concurrency: () => limit });
    for (let i = 0; i < taskCount; i++) {
      world.addTask('task-' + i, { content: '并发任务 ' + i, queuedAt: 100 + i });
    }
    const sch = world.scheduler();
    let released = false;
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    const broker = await createFakeBroker({
      async handler({ startSse, sendEvent, endSse }) {
        if (!released) {
          if (broker.active >= limit) released = true;
          else {
            const timeout = delay(1500).then(() => { released = true; });
            await Promise.race([gate, timeout]);
            released = true;
          }
          if (released) releaseGate();
        }
        startSse();
        for (const event of responsesTextEvents('并发回复', { chunks: 2 })) sendEvent(event);
        endSse();
      },
    });
    const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
    const durations = [];
    const failures = [];
    world.setSubmitHandler(async ({ submission, sessionId }) => {
      const started = performance.now();
      try {
        await client.stream({
          providerId: 'test-provider', modelId: 'test-model',
          messages: [{ role: 'user', content: '并发任务 ' + sessionId }],
        });
        durations.push(performance.now() - started);
        world.finish(sch, submission, 'completed');
      } catch (error) {
        failures.push(String(error?.message ?? error));
        world.finish(sch, submission, 'failed');
      }
    });
    try {
      await sch.kick();
      await poll(async () => {
        for (let i = 0; i < taskCount; i++) {
          const task = await sch.getTask('task-' + i);
          if (task?.state !== 'completed') return false;
        }
        return true;
      }, { message: 'concurrency tasks for limit ' + limit });
      assert.equal(world.submissions.length, taskCount);
      assert.equal(broker.requests.length, taskCount);
      assert.equal(failures.length, 0);
      assert.equal(broker.maxActive, limit, 'exactly limit model requests overlapped');
      assert.equal(durations.length, taskCount);
      measured.push({
        limit, tasks: taskCount, maxActive: broker.maxActive,
        p50Ms: roundNumber(percentile(durations, 50), 3),
        p95Ms: roundNumber(percentile(durations, 95), 3),
      });
      await poll(() => broker.active === 0, { message: 'broker idle ' + limit });
    } finally {
      await sch.close();
      await broker.close();
      db.close();
    }
  }
  assert.deepEqual(measured.map(item => item.maxActive), [1, 2, 4]);
  console.log('R5 concurrency matrix', JSON.stringify(measured));
});

test('R5 simultaneous approvals and one failure never block other tasks', async () => {
  const db = openDatabase();
  const world = createTaskWorld({ db, concurrency: () => 4 });
  for (const id of ['task-a', 'task-b', 'task-c', 'task-d']) {
    world.addTask(id, { content: '审批并发 ' + id, queuedAt: 100 });
  }
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  const createdAt = Date.now();
  const cards = {
    'task-a': makePermissionCard({
      requestId: 'perm_aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1', action: 'browser',
      params: { action: 'open', url: 'https://a.example' }, risk: 'high',
      source: { kind: 'task', sessionId: 'task-a' }, createdAt,
    }),
    'task-b': makePermissionCard({
      requestId: 'perm_bbbbbbb2-bbbb-4bbb-8bbb-bbbbbbbbbbb2', action: 'browser',
      params: { action: 'open', url: 'https://b.example' }, risk: 'high',
      source: { kind: 'task', sessionId: 'task-b' }, createdAt,
    }),
  };
  const rounds = new Map();
  const permissionsSeen = [];
  world.setSubmitHandler(({ submission, sessionId }) => {
    const round = (rounds.get(sessionId) ?? 0) + 1;
    rounds.set(sessionId, round);
    setTimeout(() => {
      if (sessionId === 'task-c' && round === 1) {
        world.finish(sch, submission, 'failed');
        return;
      }
      if ((sessionId === 'task-a' || sessionId === 'task-b') && round === 1) {
        world.finish(sch, submission, 'completed', {
          ask: cards[sessionId], replyIds: ['assistant-ask-' + sessionId],
        });
        return;
      }
      const permission = sch.roundFor(sessionId).permission;
      if (permission) permissionsSeen.push({ sessionId, allow: permission.allow, action: permission.action });
      world.finish(sch, submission, 'completed');
    }, 5);
  });
  try {
    await sch.kick();
    await poll(async () => {
      const a = await sch.getTask('task-a');
      const b = await sch.getTask('task-b');
      const c = await sch.getTask('task-c');
      const d = await sch.getTask('task-d');
      return a?.state === 'waiting_approval' && b?.state === 'waiting_approval' &&
        c?.state === 'failed' && d?.state === 'completed';
    }, { message: 'simultaneous approvals state' });
    assert.equal(world.submissions.length, 4);
    assert.equal(world.calls.permissionCreates.length, 2);
    assert.notEqual(world.calls.permissionCreates[0].permission.requestId,
      world.calls.permissionCreates[1].permission.requestId);
    assert.equal(sch.listRequests('task-a')[0].status, 'pending');
    assert.equal(sch.listRequests('task-b')[0].status, 'pending');
    assert.equal(ended.some(event => event.sessionId === 'task-c' && event.state === 'failed'), true);
    assert.equal(ended.some(event => event.sessionId === 'task-d' && event.state === 'completed'), true);

    const [resolvedA, resolvedB] = await Promise.all([
      sch.resolvePermission({ requestId: cards['task-a'].permission.requestId, decision: 'allow' }),
      sch.resolvePermission({ requestId: cards['task-b'].permission.requestId, decision: 'deny' }),
    ]);
    assert.equal(resolvedA.decision, 'allow');
    assert.equal(resolvedB.decision, 'deny');
    await poll(async () => {
      const a = await sch.getTask('task-a');
      const b = await sch.getTask('task-b');
      return a?.state === 'completed' && b?.state === 'completed';
    }, { message: 'approved tasks resume after simultaneous decisions' });
    assert.equal(world.submissions.length, 6, 'A and B each ran exactly one follow-up round');
    assert.deepEqual(permissionsSeen.sort((x, y) => x.sessionId.localeCompare(y.sessionId)), [
      { sessionId: 'task-a', allow: true, action: 'browser' },
      { sessionId: 'task-b', allow: false, action: 'browser' },
    ]);
    assert.equal(ended.length, 4);
    assert.equal(ended.find(event => event.sessionId === 'task-a').state, 'completed');
    assert.equal(ended.find(event => event.sessionId === 'task-b').state, 'completed');
    assert.equal(ended.find(event => event.sessionId === 'task-c').state, 'failed');
    assert.equal(ended.find(event => event.sessionId === 'task-d').state, 'completed');
    assert.equal(sch.listRequests('task-a')[0].outcome, 'executed');
    assert.equal(sch.listRequests('task-b')[0].outcome, 'denied');
  } finally {
    await sch.close();
    db.close();
  }
});

test('R5 concurrent same-deliverable writes conflict safely and main chat overlaps background tasks', async () => {
  const dbA = openDatabase();
  const files = createDeliverableStore({ db: dbA });
  assert.equal(files.deliver({ name: 'shared.md', content: 'base version' }).created, true);
  const permissions = createPermissionStore({ db: dbA, now: () => 1000 });
  const brokerA = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      startSse();
      for (const event of responsesTextEvents('已处理', { chunks: 2 })) sendEvent(event);
      endSse();
    },
  });
  try {
    const clientA = createModelBrokerClient({ baseUrl: brokerA.baseUrl, token: brokerA.token });
    const execute = async card => {
      const events = [];
      const outcomes = [];
      const result = await coordinate({
        role: 'task', model, source: { kind: 'task', sessionId: 'task-race' },
        permissionMode: 'default',
        permission: {
          requestId: card.permission.requestId, action: card.permission.action,
          params: card.permission.params, digest: card.permission.digest,
          targetVersion: card.permission.targetVersion, allow: true,
        },
      }, {
        client: clientA,
        input: [{ role: 'user', content: '继续' }],
        files: { store: files, taskSource: 'task:task-race' },
        signal: new AbortController().signal,
        check() {},
        onToolCall: event => events.push(event),
        onPermissionOutcome: (requestId, outcome, text) => outcomes.push({ requestId, outcome, text }),
      }, () => {});
      return { result, events, outcomes };
    };
    const cardFor = (suffix, content) => makePermissionCard({
      requestId: 'perm_ccccccc' + suffix + '-cccc-4ccc-8ccc-ccccccccccc' + suffix,
      action: 'deliver_file', params: { name: 'shared.md', content },
      risk: 'high', source: { kind: 'task', sessionId: 'task-race' }, createdAt: 1000, files,
    });
    const cardA = cardFor('1', 'writer A');
    const cardB = cardFor('2', 'writer B');
    for (const card of [cardA, cardB]) {
      permissions.create({ messageId: 'assistant-' + card.permission.requestId, permission: card.permission, nowMs: 1000 });
      permissions.claim({
        requestId: card.permission.requestId, messageId: 'assistant-' + card.permission.requestId,
        schemaVersion: 1, decision: 'allow', digest: card.permission.digest,
        targetVersion: card.permission.targetVersion, source: card.permission.source, nowMs: 1000,
      });
    }
    const [resultA, resultB] = await Promise.all([execute(cardA), execute(cardB)]);
    const finished = [resultA, resultB]
      .map(result => result.events.find(event => event.phase === 'finished' && event.name === 'deliver_file'));
    const winners = finished.filter(event => event.status === 'completed');
    const losers = finished.filter(event => event.status === 'failed');
    assert.equal(winners.length, 1, 'exactly one concurrent write wins');
    assert.equal(losers.length, 1, 'the stale version writer fails safely');
    assert.equal(JSON.parse(losers[0].result).error, 'version_conflict');
    const rows = files.list({}).files;
    assert.equal(rows.length, 1);
    const text = files.read(rows[0].id).text;
    assert.ok(text === 'writer A' || text === 'writer B', 'stored content is one complete write');
    const outcomes = [resultA.outcomes[0], resultB.outcomes[0]];
    assert.equal(outcomes.filter(item => item.outcome === 'executed').length, 1);
    assert.equal(outcomes.filter(item => item.outcome === 'failed').length, 1);
    assert.deepEqual(resultA.result, ['已处理']);
    assert.deepEqual(resultB.result, ['已处理']);
    await brokerA.close();
    dbA.close();
  } catch (error) {
    await brokerA.close();
    dbA.close();
    throw error;
  }

  // Main chat runs in parallel with two background task model streams.
  const dbB = openDatabase();
  const world = createTaskWorld({ db: dbB, concurrency: () => 2 });
  world.addTask('bg-1', { content: '后台任务一', queuedAt: 100 });
  world.addTask('bg-2', { content: '后台任务二', queuedAt: 101 });
  const sch = world.scheduler();
  const completion = new Map();
  let backgroundActive = 0;
  let releaseBackground;
  const backgroundGate = new Promise(resolve => { releaseBackground = resolve; });
  const brokerB = await createFakeBroker({
    async handler({ body, startSse, sendEvent, endSse }) {
      const background = JSON.stringify(body ?? '').includes('后台任务');
      if (background) {
        backgroundActive++;
        if (backgroundActive === 2) releaseBackground();
        await Promise.race([backgroundGate, delay(2000)]);
        await delay(60);
      } else {
        await delay(10);
      }
      startSse();
      for (const event of responsesTextEvents(background ? '后台完成' : '主聊完成', { chunks: 2 })) sendEvent(event);
      endSse();
    },
  });
  const clientB = createModelBrokerClient({ baseUrl: brokerB.baseUrl, token: brokerB.token });
  world.setSubmitHandler(async ({ submission, sessionId }) => {
    try {
      await clientB.stream({
        providerId: 'test-provider', modelId: 'test-model',
        messages: [{ role: 'user', content: '后台任务 ' + sessionId }],
      });
      completion.set(sessionId, performance.now());
      world.finish(sch, submission, 'completed');
    } catch {
      world.finish(sch, submission, 'failed');
    }
  });
  try {
    await sch.kick();
    await poll(() => backgroundActive >= 2, { message: 'background model streams started' });
    const mainStart = performance.now();
    const mainResult = await coordinate({
      role: 'assistant', model, source: { kind: 'main', sessionId: 'root' },
      permissionMode: 'bypassPermissions',
    }, {
      client: clientB,
      input: [{ role: 'user', content: '主聊现在回复' }],
      files: { store: null },
      signal: new AbortController().signal,
      check() {},
    }, () => {});
    const mainFinished = performance.now();
    assert.deepEqual(mainResult, ['主聊完成']);
    assert.equal(completion.size, 0, 'background tasks were still running when main chat finished');
    assert.ok(mainFinished - mainStart < 1500, 'main chat was not blocked by background tasks');
    await poll(() => completion.size === 2, { message: 'background tasks finished' });
    assert.ok(completion.get('bg-1') > mainFinished);
    assert.ok(completion.get('bg-2') > mainFinished);
    assert.ok(brokerB.maxActive >= 3, 'main chat overlapped two background model streams');
    assert.equal(brokerB.requests.length, 3);
    await poll(() => brokerB.active === 0, { message: 'parallel broker idle' });
  } finally {
    await sch.close();
    await brokerB.close();
    dbB.close();
  }
});

test('R5 scheduled task and normal task dispatch together without duplicate runs', async () => {
  const db = openDatabase();
  const world = createTaskWorld({ db, concurrency: () => 2 });
  let clock = Date.UTC(2026, 0, 1, 0, 0, 0);
  world.addTask('task-normal', { content: '普通任务', queuedAt: clock });
  const sch = world.scheduler();
  let running = 0;
  let maxRunning = 0;
  let releaseBoth;
  const bothGate = new Promise(resolve => { releaseBoth = resolve; });
  world.setSubmitHandler(({ submission }) => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    if (running === 2) releaseBoth();
    Promise.race([bothGate, delay(1500)]).then(() => {
      running--;
      world.finish(sch, submission, 'completed');
    });
  });
  const schedules = createSchedules({
    db, now: () => clock,
    dispatch: async (prompt, source) => {
      const id = 'task-scheduled-1';
      world.addTask(id, { content: prompt, queuedAt: clock, view: { scheduleSource: source } });
      await sch.kick();
      return { sessionId: id };
    },
  });
  try {
    const job = schedules.handle({
      op: 'create', requestId: 'req-schedule-1', kind: 'task', timezone: 'UTC',
      scheduleType: 'once', runAtMs: clock + 60000, prompt: '定时报表任务',
    });
    assert.ok(job.id);
    clock += 60000;
    await schedules.tick();
    await poll(async () => {
      const normal = await sch.getTask('task-normal');
      const scheduled = await sch.getTask('task-scheduled-1');
      return normal?.state === 'completed' && scheduled?.state === 'completed';
    }, { message: 'scheduled and normal tasks completed' });
    assert.equal(maxRunning, 2, 'scheduled and normal model rounds overlapped');
    assert.equal(world.submissions.length, 2);
    assert.deepEqual(new Set(world.submissions.map(item => item.sessionId)),
      new Set(['task-normal', 'task-scheduled-1']));
    const items = schedules.handle({ op: 'list' }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'submitted');
    assert.equal(items[0].sessionId, 'task-scheduled-1');
    await schedules.tick();
    assert.equal(world.submissions.length, 2, 'second tick never duplicates the run');
  } finally {
    schedules.close?.();
    await sch.close();
    db.close();
  }
});

test('R5 long concurrency loop recycles resources and records Linux host metrics', async () => {
  const result = await runConcurrencyBenchmark({ limit: 4, rounds: 10, tasksPerRound: 4, delayMs: 3 });
  assert.equal(result.taskCount, 40);
  assert.equal(result.completed, 40);
  assert.equal(result.failed, 0);
  assert.equal(result.failureRate, 0);
  assert.equal(result.broker.requests, 41, '40 measured tasks plus one warmup request');
  assert.ok(result.broker.maxActive <= 4, 'never exceeds configured capacity');
  assert.ok(result.fdCount.final <= result.fdCount.baseline + 2, 'file descriptors are recycled');
  assert.ok(result.memoryBytes.final - result.memoryBytes.baseline < 96 * 1024 * 1024,
    'RSS growth remains bounded across the loop');
  assert.ok(result.memoryBytes.heapFinal - result.memoryBytes.heapBaseline < 64 * 1024 * 1024,
    'heap growth remains bounded across the loop');
  assert.ok(Number.isFinite(result.latency.p50Ms) && result.latency.p50Ms > 0);
  assert.ok(Number.isFinite(result.latency.p95Ms) && result.latency.p95Ms >= result.latency.p50Ms);
  assert.ok(result.throughputPerSec > 0);
  assert.ok(result.cpu && Number.isFinite(result.cpu.cpuPercent));
  assert.ok(result.eventLoopDelayMs && Number.isFinite(result.eventLoopDelayMs.meanMs));
  assert.equal(result.growth.length, 10);
  assert.ok(result.memoryBytes.growth && Number.isFinite(result.memoryBytes.growth.last));
  console.log('R5 host benchmark', JSON.stringify(result));
});
