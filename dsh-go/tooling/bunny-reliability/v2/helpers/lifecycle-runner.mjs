// SPDX-License-Identifier: AGPL-3.0-only
// V2 lifecycle + concurrency driver on top of the real scheduler, real SQLite
// runtime, real permission store ports and the real loopback broker client.
// Only the provider transport and the official Assignment boundary are doubled.
import { openDatabase, createTaskWorld } from '../../helpers/task-world.mjs';
import { createFakeBroker } from '../../fixtures/fake-broker.mjs';
import { createModelBrokerClient } from '../../../../runtime/minimax-bot-host/model-broker.mjs';
import { makePermissionCard } from '../../helpers/permission-cards.mjs';
import { delay, percentile, roundNumber } from '../../helpers/common.mjs';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function kindForIndex(i) {
  const m = i % 20;
  if (m < 11) return 'complete';
  if (m < 14) return 'fail';
  if (m < 16) return 'cancel';
  if (m < 18) return 'append';
  if (m === 18) return 'approval';
  return 'rework';
}

const TERMINAL = new Set(['completed', 'failed', 'stopped', 'cancelled']);

export async function runLifecycleLimit({ limit, tasks, seed = 1, timeoutMs = 120000 }) {
  const rng = mulberry32(seed);
  const db = openDatabase();
  const world = createTaskWorld({ db, concurrency: () => limit });
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      await delay(3);
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'ok' });
      endSse();
    },
  });
  const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
  const ended = [];
  const sch = world.scheduler({ onTaskEnded: event => ended.push(event) });
  const kinds = new Map();
  const rounds = new Map();
  const reworked = new Set();
  const durations = [];
  const queueWaits = [];
  const errors = [];
  const startedAt = Date.now();
  let submitCalls = 0;
  let inflight = 0;
  let observedMaxInflight = 0;

  const enqueuedAt = new Map();
  const ids = [];
  for (let i = 0; i < tasks; i++) {
    const id = 'life-' + limit + '-' + i;
    ids.push(id);
    kinds.set(id, kindForIndex(i));
    enqueuedAt.set(id, Date.now());
    world.addTask(id, { content: '生命周期任务 ' + i, queuedAt: Date.now() });
  }

  world.setSubmitHandler(async ({ submission, sessionId }) => {
    submitCalls++;
    inflight++;
    observedMaxInflight = Math.max(observedMaxInflight, inflight);
    const round = (rounds.get(sessionId) ?? 0) + 1;
    rounds.set(sessionId, round);
    const kind = kinds.get(sessionId);
    const t0 = performance.now();
    queueWaits.push(Math.max(0, submission.startedAt - (enqueuedAt.get(sessionId) ?? submission.startedAt)));
    try {
      await client.stream({
        providerId: 'test-provider', modelId: 'test-model', messages: [{ role: 'user', content: '生命周期 ' + sessionId }],
      });
    } catch (error) {
      errors.push({ sessionId, round, stage: 'stream', message: String(error?.message ?? error) });
    }
    const finish = (status = 'completed', extra) => {
      durations.push(performance.now() - t0);
      inflight--;
      return world.finish(sch, submission, status, extra);
    };
    if (kind === 'fail') { finish('failed'); return; }
    if (kind === 'cancel') {
      inflight--;
      await sch.cancelTask(sessionId);
      return;
    }
    if (kind === 'append' && round === 1) {
      enqueuedAt.set(sessionId, Date.now());
      await sch.append({ sessionId, text: '追加要求 ' + sessionId });
      finish('completed');
      return;
    }
    if (kind === 'approval' && round === 1) {
      const requestId = 'perm_' + sessionId.replace(/[^a-z0-9]/g, '') + '_approval_0001';
      const card = makePermissionCard({
        requestId, action: 'browser', params: { action: 'open', url: 'https://example.invalid/' + sessionId },
        risk: 'high', source: { kind: 'task', sessionId }, createdAt: Date.now(),
      });
      finish('completed', { ask: card, replyIds: ['assistant-ask-' + sessionId] });
      const decision = rng() < 0.5 ? 'allow' : 'deny';
      (async () => {
        for (let i = 0; i < 5000; i++) {
          const state = (await sch.getTask(sessionId))?.state;
          if (state === 'waiting_approval') break;
          await delay(2);
        }
        await sch.resolvePermission({ requestId, decision });
      })().catch(error => errors.push({ sessionId, round, stage: 'approval', message: String(error?.message ?? error) }));
      return;
    }
    finish('completed');
  });

  await sch.kick();
  const deadline = Date.now() + timeoutMs;
  let allTerminal = false;
  let stuck = 0;
  while (Date.now() < deadline) {
    let terminal = 0;
    for (const id of ids) {
      const task = await sch.getTask(id);
      if (task && TERMINAL.has(task.state)) terminal++;
      if (task && task.state === 'completed' && kinds.get(id) === 'rework' &&
          rounds.get(id) === 1 && !reworked.has(id) && task.turnId) {
        reworked.add(id);
        enqueuedAt.set(id, Date.now());
        try {
          await sch.append({
            sessionId: id, text: '返工：请重新处理 ' + id,
            rework: { recovery: false, turnId: task.turnId, valid: () => true },
          });
        } catch (error) {
          errors.push({ sessionId: id, round: 1, stage: 'rework', message: String(error?.message ?? error) });
        }
      }
    }
    if (terminal === ids.length) { allTerminal = true; break; }
    await delay(3);
  }
  for (const id of ids) {
    const task = await sch.getTask(id);
    if (!task || !TERMINAL.has(task.state)) stuck++;
  }

  const states = {};
  const expectedRounds = { complete: 1, fail: 1, cancel: 1, append: 2, approval: 2, rework: 2 };
  const outcomesByKind = {};
  let duplicateTasks = 0;
  for (const id of ids) {
    const task = await sch.getTask(id);
    const state = task?.state ?? 'missing';
    states[state] = (states[state] ?? 0) + 1;
    const kind = kinds.get(id);
    outcomesByKind[kind] ??= {};
    outcomesByKind[kind][state] = (outcomesByKind[kind][state] ?? 0) + 1;
    if ((rounds.get(id) ?? 0) !== expectedRounds[kind]) duplicateTasks++;
  }
  const endedBySession = new Map();
  for (const event of ended) endedBySession.set(event.sessionId, (endedBySession.get(event.sessionId) ?? 0) + 1);
  let lostReports = 0;
  let duplicateEnded = 0;
  for (const id of ids) {
    const task = await sch.getTask(id);
    const count = endedBySession.get(id) ?? 0;
    if (task && TERMINAL.has(task.state) && count === 0) lostReports++;
    if (['complete', 'fail'].includes(kinds.get(id)) && count > 1) duplicateEnded++;
  }
  const wallMs = Date.now() - startedAt;
  const result = {
    limit, tasks, seed, wallMs,
    submitCalls,
    completed: states.completed ?? 0,
    failed: states.failed ?? 0,
    cancelled: (states.cancelled ?? 0) + (states.stopped ?? 0),
    states, outcomesByKind,
    duplicateTasks, lostReports, duplicateEnded, stuck, allTerminal,
    badRounds: Object.fromEntries([...rounds].filter(([id]) => (rounds.get(id) ?? 0) !== expectedRounds[kinds.get(id)]).map(([id, n]) => [id, n])),
    queueWaitMs: summarize(queueWaits),
    durationMs: summarize(durations),
    brokerRequests: broker.requests.length,
    brokerMaxActive: broker.maxActive,
    observedMaxInflight,
    endedTotal: ended.length,
    errors: errors.slice(0, 20),
    errorCount: errors.length,
  };
  await sch.close();
  await broker.close();
  db.close();
  return result;
}

export function summarize(values) {
  if (!values.length) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: values.length,
    p50Ms: roundNumber(percentile(sorted, 50), 2),
    p95Ms: roundNumber(percentile(sorted, 95), 2),
    p99Ms: roundNumber(percentile(sorted, 99), 2),
    maxMs: roundNumber(sorted.at(-1), 2),
    meanMs: roundNumber(values.reduce((a, b) => a + b, 0) / values.length, 2),
  };
}
