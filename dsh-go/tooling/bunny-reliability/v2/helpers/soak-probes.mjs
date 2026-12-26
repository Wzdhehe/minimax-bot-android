// SPDX-License-Identifier: AGPL-3.0-only
// V2.4 soak workload: a deterministic iteration mix exercising the real
// lifecycle scheduler, real stream retry boundary, real schedule table and
// real permission store. Provider transport is the loopback fake broker only.
import { DatabaseSync } from 'node:sqlite';
import { createFakeBroker, responsesTextEvents, responsesFunctionCall } from '../../fixtures/fake-broker.mjs';
import { delay, attachTransactions } from '../../helpers/common.mjs';
import { openDatabase, createTaskWorld } from '../../helpers/task-world.mjs';
import { createPermissionStore } from '../../../android-node-probe/bunny-permissions.mjs';
import {
  PERMISSION_TTL_MS, permissionDigest, toolsForRequest,
} from '../../../android-node-probe/bunny-actions.mjs';
import { configurePtc } from '../../../android-node-probe/bunny-ptc.mjs';
import { createSchedules } from '../../../../runtime/minimax-bot-host/bunny-schedules.mjs';
import { runLifecycleLimit } from './lifecycle-runner.mjs';
import { createModelWorld } from './model-world.mjs';

export const SLOT_PLAN = Object.freeze([
  'lifecycle', 'lifecycle', 'lifecycle', 'fault', 'fault', 'schedule', 'permission', 'catalog',
]);
const FAULT_KINDS = ['normal', 'http503', 'preEventDisconnect', 'postEventDisconnect', 'conflictingSequence', 'duplicateTool'];
const CALL = (callId, name, args) => responsesFunctionCall({ callId, name, args });

export function iterationSeed(baseSeed, iteration) {
  return ((baseSeed >>> 0) ^ Math.imul(iteration + 1, 0x9e3779b1)) >>> 0;
}

function check(condition, message) {
  if (!condition) throw Error(message);
}

async function lifecycleProbe(iteration, seed) {
  const limit = [1, 2, 4][(iteration >> 3) % 3];
  const result = await runLifecycleLimit({ limit, tasks: 8, seed: iterationSeed(seed, iteration), timeoutMs: 30000 });
  check(result.stuck === 0, 'lifecycle stuck=' + result.stuck);
  check(result.lostReports === 0, 'lifecycle lostReports=' + result.lostReports);
  check(result.duplicateEnded === 0, 'lifecycle duplicateEnded=' + result.duplicateEnded);
  check(result.duplicateTasks === 0, 'lifecycle duplicateTasks=' + result.duplicateTasks);
  check(result.errorCount === 0, 'lifecycle errors=' + JSON.stringify(result.errors.slice(0, 2)));
  check(result.brokerMaxActive <= limit, 'lifecycle brokerMaxActive=' + result.brokerMaxActive + ' limit=' + limit);
  check(result.observedMaxInflight <= limit, 'lifecycle observedMaxInflight=' + result.observedMaxInflight);
  return {
    checks: 7,
    metrics: {
      limit, tasks: result.tasks, wallMs: result.wallMs, completed: result.completed,
      failed: result.failed, cancelled: result.cancelled, brokerRequests: result.brokerRequests,
      durationMs: result.durationMs,
    },
  };
}

async function faultProbe(kind, iteration) {
  let broker = null;
  let world = null;
  try {
    if (kind === 'normal') {
      broker = await createFakeBroker({
        handler: async ({ startSse, sendEvent, endSse }) => {
          startSse();
          for (const event of responsesTextEvents('soak-ok')) sendEvent(event);
          endSse();
        },
      });
      world = createModelWorld(broker, { sessionId: 'soak-normal-' + iteration });
      const result = await world.runTurn();
      check(!result.error, 'normal error ' + (result.error && result.error.message));
      check(JSON.stringify(result.value) === JSON.stringify(['soak-ok']), 'normal value ' + JSON.stringify(result.value));
      check(broker.requests.length === 1, 'normal requests ' + broker.requests.length);
      return { checks: 3, metrics: { kind, requests: broker.requests.length } };
    }
    if (kind === 'http503') {
      const secret = 'soak-secret-body-' + iteration;
      broker = await createFakeBroker({
        handler: async ({ res }) => {
          const body = JSON.stringify({ error: secret });
          res.writeHead(503, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
          res.end(body);
        },
      });
      world = createModelWorld(broker, { sessionId: 'soak-503-' + iteration });
      const result = await world.runTurn();
      check(result.error?.code === 'broker_rejected', 'http503 code ' + (result.error && result.error.code));
      check(!JSON.stringify(result.error).includes(secret), 'http503 leaked body');
      check(broker.requests.length === 1, 'http503 requests ' + broker.requests.length);
      check(world.files().length === 0, 'http503 side effect');
      return { checks: 4, metrics: { kind, requests: broker.requests.length } };
    }
    if (kind === 'preEventDisconnect') {
      broker = await createFakeBroker({
        handler: async ({ res, startSse }) => { startSse(); res.destroy(); },
      });
      world = createModelWorld(broker, { sessionId: 'soak-pre-' + iteration });
      const result = await world.runTurn();
      check(result.error?.message === 'broker_stream_failed', 'preEvent error ' + (result.error && result.error.message));
      check(broker.requests.length === 3, 'preEvent requests ' + broker.requests.length);
      check(world.files().length === 0, 'preEvent side effect');
      return { checks: 3, metrics: { kind, requests: broker.requests.length } };
    }
    if (kind === 'postEventDisconnect') {
      broker = await createFakeBroker({
        handler: async ({ res, startSse, sendEvent }) => {
          startSse();
          sendEvent({ type: 'response.output_text.delta', delta: 'partial' });
          await delay(25);
          res.destroy();
        },
      });
      world = createModelWorld(broker, { sessionId: 'soak-post-' + iteration });
      const result = await world.runTurn();
      check(result.error?.message === 'broker_stream_failed', 'postEvent error ' + (result.error && result.error.message));
      check(broker.requests.length === 1, 'postEvent requests ' + broker.requests.length);
      check(world.files().length === 0, 'postEvent side effect');
      return { checks: 3, metrics: { kind, requests: broker.requests.length } };
    }
    if (kind === 'conflictingSequence') {
      broker = await createFakeBroker({
        handler: async ({ startSse, sendEvent, endSse }) => {
          startSse();
          sendEvent({ type: 'response.output_text.delta', delta: 'hello', sequence_number: 1 });
          sendEvent({ type: 'response.output_text.delta', delta: 'DIFFERENT', sequence_number: 1 });
          endSse();
        },
      });
      world = createModelWorld(broker, { sessionId: 'soak-conflict-' + iteration });
      const result = await world.runTurn();
      check(result.error?.message === 'conflicting_stream_event', 'conflict error ' + (result.error && result.error.message));
      check(result.events.length === 0, 'conflict events ' + result.events.length);
      check(broker.requests.length === 1, 'conflict requests ' + broker.requests.length);
      return { checks: 3, metrics: { kind, requests: broker.requests.length } };
    }
    if (kind === 'duplicateTool') {
      broker = await createFakeBroker({
        handler: async ({ index, startSse, sendEvent, endSse }) => {
          startSse();
          if (index === 0) {
            const call = CALL('call_soak_dup', 'deliver_file', { name: 'soak.md', content: 'once' });
            sendEvent(call);
            sendEvent(call);
          } else sendEvent({ type: 'response.output_text.delta', delta: 'done' });
          endSse();
        },
      });
      world = createModelWorld(broker, { sessionId: 'soak-dup-' + iteration });
      const result = await world.runTurn();
      check(!result.error, 'duplicateTool error ' + (result.error && result.error.message));
      check(JSON.stringify(result.value) === JSON.stringify(['done']), 'duplicateTool value ' + JSON.stringify(result.value));
      check(world.files().length === 1, 'duplicateTool files ' + world.files().length);
      check(result.events.filter(event => event.phase === 'started').length === 1, 'duplicateTool started');
      check(broker.requests.length === 2, 'duplicateTool requests ' + broker.requests.length);
      return { checks: 5, metrics: { kind, requests: broker.requests.length } };
    }
    throw Error('unknown fault kind ' + kind);
  } finally {
    if (world) world.close();
    if (broker) await broker.close();
  }
}

async function scheduleProbe(iteration) {
  const clock = { now: 1_800_000_000_000 + (iteration % 1000) * 86_400_000, online: true };
  const db = openDatabase();
  let world = null;
  let sch = null;
  let schedules = null;
  try {
    world = createTaskWorld({ db, concurrency: () => 1, now: () => clock.now });
    sch = world.scheduler();
    const dispatched = [];
    const notices = [];
    let seq = 0;
    world.setSubmitHandler(({ submission }) => { world.finish(sch, submission, 'completed'); });
    schedules = createSchedules({
      db, now: () => clock.now,
      dispatch: async (prompt, source) => {
        const id = 'soak-sched-' + iteration + '-' + (seq++);
        world.addTask(id, { content: prompt, queuedAt: clock.now, view: { scheduleSource: source } });
        await sch.kick();
        dispatched.push({ id, prompt, source });
        return { sessionId: id };
      },
      notify: notice => notices.push(notice),
      online: () => clock.online,
    });
    const job = schedules.handle({
      op: 'create', requestId: 'req-soak-sched-' + iteration, kind: 'task', timezone: 'UTC',
      scheduleType: 'once', runAtMs: clock.now + 60000, prompt: 'soak 定时任务 ' + iteration,
    });
    check(Boolean(job.id), 'schedule create');
    await schedules.tick();
    check(dispatched.length === 0, 'schedule dispatched before due');
    clock.now += 60000;
    await Promise.all([schedules.tick(), schedules.tick()]);
    check(dispatched.length === 1, 'schedule duplicate dispatch ' + dispatched.length);
    await schedules.tick();
    check(dispatched.length === 1, 'schedule late duplicate dispatch ' + dispatched.length);
    const item = schedules.handle({ op: 'list' }).items[0];
    check(item.status === 'submitted', 'schedule status ' + item.status);
    check(item.sessionId === dispatched[0].id, 'schedule session binding');
    const taskId = dispatched[0].id;
    let completed = false;
    for (let i = 0; i < 1000; i++) {
      const state = (await sch.getTask(taskId))?.state;
      if (state === 'completed') { completed = true; break; }
      await delay(2);
    }
    check(completed, 'schedule task did not complete');
    return { checks: 7, metrics: { dispatched: dispatched.length, jobId: job.id } };
  } finally {
    try { schedules?.close?.(); } catch {}
    try { await sch?.close(); } catch {}
    try { db.close(); } catch {}
  }
}

async function permissionProbe(iteration) {
  const nowMs = 2_000_000 + iteration * 1000;
  const db = new DatabaseSync(':memory:');
  attachTransactions(db);
  try {
    let clock = nowMs;
    const store = createPermissionStore({ db, now: () => clock });
    const params = { action: 'open', url: 'https://example.invalid/soak/' + iteration };
    const digest = permissionDigest('browser', params);
    const make = (requestId, created, expires) => ({
      schemaVersion: 1, requestId, action: 'browser', params,
      digest, targetVersion: null, risk: 'high',
      createdAt: created, expiresAt: expires,
      source: { kind: 'task', sessionId: 'soak-task-' + iteration },
    });
    const firstId = 'perm_soak-' + String(iteration).padStart(8, '0') + '-0001';
    const first = make(firstId, clock, clock + PERMISSION_TTL_MS);
    store.create({ messageId: 'msg-soak-' + iteration + '-a', permission: first, nowMs: clock });
    let mismatch = null;
    try {
      store.claim({
        requestId: firstId, messageId: 'msg-soak-' + iteration + '-a', schemaVersion: 1,
        decision: 'allow', digest: '0'.repeat(64), targetVersion: null, source: first.source, nowMs: clock,
      });
    } catch (error) { mismatch = String(error?.message ?? error); }
    check(mismatch === 'permission_digest_mismatch', 'permission digest mismatch ' + mismatch);
    const claimed = store.claim({
      requestId: firstId, messageId: 'msg-soak-' + iteration + '-a', schemaVersion: 1,
      decision: 'allow', digest, targetVersion: null, source: first.source, nowMs: clock,
    });
    check(claimed.status === 'claimed' && claimed.decision === 'allow', 'permission claim ' + JSON.stringify(claimed));
    let replay = null;
    try {
      store.claim({
        requestId: firstId, messageId: 'msg-soak-' + iteration + '-a', schemaVersion: 1,
        decision: 'allow', digest, targetVersion: null, source: first.source, nowMs: clock,
      });
    } catch (error) { replay = String(error?.message ?? error); }
    check(replay === 'permission_closed', 'permission replay ' + replay);
    const secondId = 'perm_soak-' + String(iteration).padStart(8, '0') + '-0002';
    const second = make(secondId, clock, clock + PERMISSION_TTL_MS);
    store.create({ messageId: 'msg-soak-' + iteration + '-b', permission: second, nowMs: clock });
    clock += PERMISSION_TTL_MS + 1;
    let expired = null;
    try {
      store.claim({
        requestId: secondId, messageId: 'msg-soak-' + iteration + '-b', schemaVersion: 1,
        decision: 'allow', digest, targetVersion: null, source: second.source, nowMs: clock,
      });
    } catch (error) { expired = String(error?.message ?? error); }
    check(expired === 'permission_expired', 'permission expiry ' + expired);
    const expiredRow = store.get(secondId);
    check(expiredRow.status === 'completed' && expiredRow.outcome === 'expired', 'permission expired row ' + JSON.stringify(expiredRow));
    return { checks: 5, metrics: { claims: 3 } };
  } finally {
    db.close();
  }
}

function catalogProbe(iteration) {
  const options = { notes: { enabled: true }, recall: true, hasWorker: true, hasAttachments: true };
  const assistant = toolsForRequest({ ...options, role: 'assistant' });
  const names = new Set();
  for (const tool of assistant) {
    check(typeof tool.name === 'string' && tool.name.length > 0, 'catalog empty tool name');
    check(!names.has(tool.name), 'catalog duplicate tool ' + tool.name);
    names.add(tool.name);
  }
  const taskTools = toolsForRequest({ ...options, role: 'task', chief: true });
  check(!taskTools.some(tool => tool.name === 'assignment_create'), 'task inherited assignment_create');
  const childTools = toolsForRequest({ ...options, role: 'child' });
  check(childTools.length === 0, 'child received tools ' + childTools.length);
  const digestA = permissionDigest('browser', { action: 'open', url: 'https://example.invalid/a' });
  const digestB = permissionDigest('browser', { action: 'open', url: 'https://example.invalid/a' });
  check(digestA === digestB && digestA.length === 64, 'digest stability');
  const digestC = permissionDigest('browser', { action: 'open', url: 'https://example.invalid/b' });
  check(digestA !== digestC, 'digest must bind params');
  const ptcTools = toolsForRequest({ ...options, role: 'assistant' });
  configurePtc(ptcTools, 'assistant', true);
  const runCode = ptcTools.find(tool => tool.name === 'run_code');
  check(Boolean(runCode?.parameters?.properties?.code), 'PTC schema missing code');
  check(JSON.stringify(runCode.parameters.required) === JSON.stringify(['code']), 'PTC required changed');
  return { checks: 7, metrics: { assistantTools: assistant.length, iteration: iteration % 4 } };
}

export async function runSoakIteration({ iteration, seed }) {
  const slot = SLOT_PLAN[iteration % SLOT_PLAN.length];
  if (slot === 'lifecycle') return { type: 'lifecycle', ...(await lifecycleProbe(iteration, seed)) };
  if (slot === 'fault') {
    const kind = FAULT_KINDS[(iteration >> 3) % FAULT_KINDS.length];
    return { type: 'fault', ...(await faultProbe(kind, iteration)) };
  }
  if (slot === 'schedule') return { type: 'schedule', ...(await scheduleProbe(iteration)) };
  if (slot === 'permission') return { type: 'permission', ...(await permissionProbe(iteration)) };
  return { type: 'catalog', ...catalogProbe(iteration) };
}
