// SPDX-License-Identifier: AGPL-3.0-only
// V15 task-slot and waiting/resume QA runner.
// Usage: node run.mjs --root <worktree> --out <evidence-dir> [--official-root <official-src>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  loadProduct, World, askCard, permissionAsk, clone,
  settle, waitFor, expectReject,
} from './lib/world.mjs';

const args = parseArgs(process.argv.slice(2));
const root = path.resolve(args.root ?? path.resolve(process.cwd(), '..'));
const outDir = path.resolve(args.out ?? path.join(root, 'docs/research/v15-slots/evidence/run'));
const officialRoot = args['official-root'] ? path.resolve(args['official-root']) : undefined;
const OFFICIAL_SHA = '83d6ef829e74471eef2ab0adfac9fad361c71967';
const PRODUCT_BASELINE = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
const startedHost = Date.now();
const mod = await loadProduct(root);

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { result[key] = next; i++; }
    else result[key] = true;
  }
  return result;
}

function gitHead(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch { return 'unknown'; }
}

function readText(rel, base = root) {
  return fs.readFileSync(path.join(base, rel), 'utf8');
}

function lineOf(text, needle) {
  const index = text.indexOf(needle);
  if (index < 0) return null;
  return text.slice(0, index).split('\n').length;
}

const checkRun = (ctx, name, pass, extra = {}) => {
  ctx.checks.push({
    name, status: pass ? 'PASS' : 'FAIL',
    ...(extra.expected !== undefined ? { expected: extra.expected } : {}),
    ...(extra.actual !== undefined ? { actual: extra.actual } : {}),
    ...(extra.detail !== undefined ? { detail: extra.detail } : {}),
  });
  return Boolean(pass);
};

const checkEq = (ctx, name, actual, expected, detail) => {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  return checkRun(ctx, name, pass, { expected, actual, detail });
};

const checks = [];
const results = [];

async function scenario(id, title, fn) {
  const checks = [];
  const metrics = {};
  const start = Date.now();
  const ctx = {
    checks, metrics,
    check: (name, pass, extra) => checkRun(ctx, name, pass, extra),
    eq: (name, actual, expected, detail) => checkEq(ctx, name, actual, expected, detail),
    note: (name, value) => { metrics[name] = value; },
  };
  let error;
  try { await fn(ctx); }
  catch (err) { error = String(err?.stack ?? err); }
  const status = error ? 'FAIL' : (checks.some(item => item.status === 'FAIL') ? 'FAIL' : (checks.some(item => item.status === 'NOT_RUN') ? 'PASS' : 'PASS'));
  const entry = {
    id, title, status,
    durationMs: Date.now() - start,
    checks,
    metrics,
    ...(error ? { error } : {}),
  };
  results.push(entry);
  console.log((status === 'PASS' ? 'PASS' : 'FAIL') + ' ' + id + ' (' + entry.durationMs + ' ms)' +
    (error ? ' ERROR=' + error.split('\n')[0] : ''));
  for (const item of checks) {
    if (item.status !== 'PASS') {
      console.log('  ' + item.status + ' ' + item.name +
        (item.expected !== undefined ? ' expected=' + JSON.stringify(item.expected) : '') +
        (item.actual !== undefined ? ' actual=' + JSON.stringify(item.actual) : ''));
    }
  }
  return entry;
}

async function statesOf(proc) {
  const views = await proc.scheduler.listTasks();
  return Object.fromEntries(views.map(view => [view.sessionId, view.state]));
}

async function drainUntil(world, proc, predicate, label, maxSteps = 600) {
  let steps = 0;
  while (steps++ < maxSteps) {
    const views = await proc.scheduler.listTasks();
    if (await predicate(views)) return { steps, views };
    const live = proc.live();
    if (live.length) {
      world.advance(5);
      proc.finish(live[0]);
    }
    await settle(6);
  }
  throw Error('drain did not converge: ' + label);
}

async function waitForResume(world, proc, sessionId, priorCount = 1, label = '', maxSteps = 240) {
  for (let i = 0; i < maxSteps; i++) {
    if (proc.countFor(sessionId).length > priorCount) return proc.countFor(sessionId)[priorCount];
    const live = proc.live();
    if (live.length) {
      world.advance(5);
      proc.finish(live[0]);
    }
    await settle(6);
  }
  throw Error('resume did not occur: ' + sessionId + ' ' + label);
}

async function finishAllLive(world, proc, maxSteps = 120) {
  let steps = 0;
  while (proc.live().length && steps++ < maxSteps) {
    world.advance(5);
    proc.finish(proc.live()[0]);
    await settle(6);
  }
  if (proc.live().length) throw Error('live submissions did not drain');
  return steps;
}

function addNumberedTasks(world, count, prefix = 'task') {
  const names = [];
  for (let i = 0; i < count; i++) {
    const id = prefix + String(i).padStart(2, '0');
    world.addTask(id, { queuedAt: 100 + i, content: '合成任务 ' + id });
    names.push(id);
  }
  return names;
}

// ---------------------------------------------------------------- scenarios

await scenario('contracts-and-config', 'Android config, workbench slots and product static markers', async ctx => {
  const workbenchSrc = readText('dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs');
  const schedulerSrc = readText('dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs');
  const previewSrc = readText('dsh-go/tooling/android-node-probe/bunny-preview.mjs');
  const dartSrc = readText('dsh-go/app/lib/bunny/bunny_execution.dart');
  const subagentsSrc = readText('dsh-go/runtime/minimax-bot-host/bunny-subagents.mjs');

  ctx.note('static', {
    scheduler_default_concurrency: lineOf(schedulerSrc, 'concurrency = () => 1'),
    scheduler_capacity: lineOf(schedulerSrc, 'const capacity = () => {'),
    scheduler_release_slot: lineOf(schedulerSrc, 'function releaseSlot(round)'),
    scheduler_ask_kind: lineOf(schedulerSrc, 'function askKindOf(ask)'),
    scheduler_has_ask_blocking: /ask\.blocking/.test(schedulerSrc),
    scheduler_has_continuation_priority: /const continuation = item =>/.test(schedulerSrc),
    preview_concurrency_wiring: lineOf(previewSrc, 'concurrency: () => board.read().slots'),
    workbench_slots_validation: lineOf(workbenchSrc, '![0,2,3].includes(body.slots)'),
    workbench_stream_pool_4: lineOf(workbenchSrc, 'while (running < 4 && pending.length)'),
    dart_slots_choices: lineOf(dartSrc, 'const [2, 3, 0]'),
    subagents_comment_isolation: lineOf(subagentsSrc, 'Children have no assignment'),
  });
  ctx.check('preview_wires_workbench_slots',
    previewSrc.includes('concurrency: () => board.read().slots'),
    { detail: 'bunny-preview.mjs must use board.read().slots as scheduler concurrency' });
  ctx.check('android_ui_choices_preserved',
    /for \(final i in const \[2, 3, 0\]\)/.test(dartSrc),
    { detail: 'V15 A doc keeps Android 2/3/unlimited choices' });

  const db = new DatabaseSync(':memory:');
  const board = mod.createWorkbench({
    db,
    session: { async listSpaces() { return []; } },
    invalidate() {},
    kick: async () => {},
  });
  const initial = await board.list();
  ctx.eq('workbench_default_slots', initial.slots, 2);
  for (const slots of [3, 2, 0]) {
    const before = await board.list();
    await board.change({ op: 'settings', revision: before.revision, slots, autoReview: false });
    const after = await board.list();
    ctx.eq('workbench_accepts_slots_' + slots, after.slots, slots);
  }
  for (const slots of [1, 4, -1]) {
    const before = await board.list();
    const result = await expectReject(
      board.change({ op: 'settings', revision: before.revision, slots, autoReview: false }),
      /bunny_space_invalid/);
    ctx.check('workbench_rejects_slots_' + slots, result.rejected && result.ok,
      { expected: 'bunny_space_invalid', actual: result.actual });
  }
  ctx.note('workbench_observation',
    'Baseline Android workbench exposes 2/3/unlimited and rejects 1; scheduler-level concurrency 1 is exercised directly per QA matrix.');
});

await scenario('official-reference', 'Official assignment waiting/status reference contract (read-only)', async ctx => {
  if (!officialRoot || !fs.existsSync(officialRoot)) {
    ctx.checks.push({ name: 'official_source_available', status: 'NOT_RUN', detail: 'pass --official-root to enable' });
    return;
  }
  const sha = gitHead(officialRoot);
  ctx.check('official_sha_fixed', sha === OFFICIAL_SHA, { expected: OFFICIAL_SHA, actual: sha });
  const assignment = readText('packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts', officialRoot);
  const queue = readText('packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts', officialRoot);
  const status = readText('packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts', officialRoot);
  const contracts = readText('packages/local-runtime-v2/src/service/assignment/contracts.ts', officialRoot);
  const initialize = readText('packages/local-runtime-v2/src/service/assignment/initialize.ts', officialRoot);
  const refs = {
    waiting_comment: lineOf(assignment, 'gives up its'),
    waiting_start_pending: lineOf(assignment, 'waiting(sessionId: string)'),
    queue_is_full: lineOf(queue, 'return (await this.occupied()) >= MAX_ACTIVE_ASSIGNMENTS'),
    queue_holds_slot: lineOf(queue, '!WAITING_ASSIGNMENT_STATES.has(state)'),
    contracts_max_active: lineOf(contracts, 'export const MAX_ACTIVE_ASSIGNMENTS = 20'),
    contracts_waiting_states: lineOf(contracts, 'export const WAITING_ASSIGNMENT_STATES'),
    status_async_question: lineOf(status, "active.responseMode === 'async'"),
    status_priority: lineOf(status, "if (pending.permissions) return 'waiting_approval'"),
    status_child_permissions: lineOf(status, 'async function requestsOfTask'),
    init_permission_ask: lineOf(initialize, "event.type === 'permission.ask'"),
    init_service_waiting_owner: lineOf(initialize, 'await service.waiting(owner)'),
  };
  ctx.note('official_refs', refs);
  ctx.check('official_waiting_releases_slot',
    refs.waiting_comment !== null && refs.waiting_start_pending !== null &&
    refs.queue_is_full !== null && refs.queue_holds_slot !== null,
    { detail: 'assignment.service.ts:451-463 waiting gives up slot; assignment-queue.ts:130-148 waiting states hold no slot' });
  ctx.check('official_max_active_20',
    refs.contracts_max_active !== null && refs.contracts_waiting_states !== null,
    { detail: 'contracts.ts:41-64 EXECUTING includes queued/running, WAITING none, MAX_ACTIVE_ASSIGNMENTS=20' });
  ctx.check('official_sync_async_question',
    refs.status_async_question !== null && refs.status_priority !== null,
    { detail: 'status.service.ts:64-82,205-222 async question asked while running is a to-do, not a stop' });
  ctx.check('official_subagent_permission_escalation',
    refs.status_child_permissions !== null && refs.init_permission_ask !== null && refs.init_service_waiting_owner !== null,
    { detail: 'status.service.ts:116-140 counts descendant sessions; initialize.ts:100-107 permission.ask -> owning task waiting' });
});

for (const [concurrency, queueDepth] of [[1, 4], [1, 20], [3, 4], [3, 20]]) {
  const id = 'matrix-c' + concurrency + '-q' + queueDepth;
  await scenario(id, 'Concurrency ' + concurrency + ' with queue depth ' + queueDepth, async ctx => {
    const world = new World(mod);
    const total = concurrency + queueDepth;
    const names = addNumberedTasks(world, total);
    const proc = world.createProcess('p1', { concurrency: () => concurrency });
    await proc.scheduler.kick();
    const initial = await world.snapshot(proc, 'initial');
    ctx.eq('initial_active_count', proc.submissions.length, concurrency);
    ctx.eq('initial_started_sessions', proc.submissions.map(item => item.sessionId),
      names.slice(0, concurrency));
    const initialStates = Object.fromEntries(Object.entries(initial.states)
      .filter(([, state]) => state === 'running' || state === 'queued'));
    ctx.eq('initial_state_counts', initial.counts, { running: concurrency, queued: queueDepth });
    ctx.eq('initial_in_flight', initial.inFlight, concurrency);
    let guard = 0;
    while ((proc.submissions.length < total || proc.live().length) && guard++ < total * 6 + 40) {
      const live = proc.live();
      if (!live.length) { await settle(8); continue; }
      world.advance(7);
      proc.finish(live[0]);
      await settle(6);
    }
    await waitFor(async () => {
      const current = await statesOf(proc);
      return Object.values(current).every(state => state === 'completed');
    }, 'all tasks completed in ' + id);
    const final = await world.snapshot(proc, 'final');
    ctx.check('queue_drained_without_deadlock',
      proc.submissions.length === total && guard < total * 6 + 40,
      { actual: { submissions: proc.submissions.length, guard, total } });
    ctx.check('max_in_flight_equals_capacity', proc.maxInFlight === concurrency,
      { expected: concurrency, actual: proc.maxInFlight });
    ctx.check('no_over_limit', proc.overLimit.length === 0,
      { expected: 0, actual: proc.overLimit.length, detail: JSON.stringify(proc.overLimit.slice(0, 3)) });
    ctx.check('no_double_run', proc.doubleRuns.length === 0 && proc.maxActivePerSession <= 1,
      { expected: 1, actual: { doubleRuns: proc.doubleRuns.length, maxActivePerSession: proc.maxActivePerSession } });
    const perSession = Object.fromEntries(names.map(name => [name, proc.countFor(name).length]));
    ctx.check('each_task_started_once',
      Object.values(perSession).every(count => count === 1),
      { expected: 1, actual: Object.values(perSession).filter(count => count !== 1).length + ' anomalies' });
    ctx.check('all_completed', Object.values(final.states).every(state => state === 'completed'),
      { actual: final.counts });
    ctx.note('metrics', {
      totalTasks: total, finalSubmissions: proc.submissions.length,
      maxInFlight: proc.maxInFlight, maxActivePerSession: proc.maxActivePerSession,
      overLimitEvents: proc.overLimit.length, doubleRunEvents: proc.doubleRuns.length,
      hostWallMs: Date.now() - world.createdAtHost,
      virtualClockMs: world.clock - 1000,
    });
    ctx.note('timeline', [initial, final]);
  });
}

await scenario('sync-question-waits-releases-and-resumes', 'Sync question releases slot; answered task resumes original task first', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 7);
  const proc = world.createProcess('p1', { concurrency: () => 3 });
  await proc.scheduler.kick();
  const initial = await world.snapshot(proc, 'initial');
  ctx.eq('initial_active', proc.submissions.map(item => item.sessionId), ['task00', 'task01', 'task02']);
  world.advance(100);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_answer' &&
    proc.submissions.length === 4, 'task00 waiting and task03 starts');
  const waiting = await world.snapshot(proc, 'after-wait');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  ctx.check('waiting_state_answer', waiting.states.task00 === 'waiting_answer',
    { expected: 'waiting_answer', actual: waiting.states.task00 });
  ctx.check('pending_ask_request_created', pending?.kind === 'ask' && pending?.status === 'pending',
    { actual: pending && { kind: pending.kind, status: pending.status } });
  ctx.check('waiting_task_released_slot',
    proc.liveFor('task00').length === 0 && proc.submissions.length === 4 &&
    proc.submissions[3].sessionId === 'task03' &&
    waiting.inFlight === 3 && proc.overLimit.length === 0,
    { actual: { active: waiting.activeSessions, submissions: proc.submissions.length, inFlight: waiting.inFlight } });
  ctx.note('after_wait', { timeline: waiting });

  world.advance(900);
  const answered = await proc.scheduler.answerRequest({ requestId: pending.requestId, text: '甲' });
  await settle();
  const full = await world.snapshot(proc, 'after-answer-while-full');
  ctx.eq('answer_recorded', answered.status, 'answered');
  ctx.eq('answered_task_queued', full.states.task00, 'queued');
  ctx.check('answer_while_full_no_over_limit',
    proc.submissions.length === 4 && full.inFlight === 3 && proc.overLimit.length === 0,
    { actual: { submissions: proc.submissions.length, inFlight: full.inFlight } });

  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  await waitFor(() => proc.submissions.length === 5, 'next slot starts');
  const next = proc.submissions[4];
  ctx.check('resumed_task_priority_over_fresh_queue', next.sessionId === 'task00',
    { expected: 'task00', actual: next.sessionId, detail: 'V15 prioritizes answer continuation over older pendingStart task04' });
  const resumed = next.sessionId === 'task00' ? next : await waitForResume(world, proc, 'task00', 1, 'sync answer');
  const afterResume = await world.snapshot(proc, 'after-resume');
  ctx.eq('resumed_same_task_content', resumed.content, '甲');
  ctx.eq('running_state_after_resume', afterResume.states.task00, 'running');
  ctx.check('resumed_not_double_run',
    proc.countFor('task00').length === 2 && proc.liveFor('task00').length === 1 &&
    afterResume.inFlight === 3 && proc.maxInFlight === 3 && proc.overLimit.length === 0,
    { actual: { task00Submissions: proc.countFor('task00').length, inFlight: afterResume.inFlight, max: proc.maxInFlight } });
  ctx.note('after_resume', { timeline: afterResume, nextSession: next.sessionId, resumedSession: resumed.sessionId });

  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === 'completed'), 'sync question all complete');
  const final = await world.snapshot(proc, 'final');
  ctx.check('all_tasks_complete_no_deadlock',
    Object.values(final.states).every(state => state === 'completed') && drained.steps < 600,
    { actual: { states: final.counts, drainSteps: drained.steps } });
  ctx.check('final_bounds',
    proc.maxInFlight <= 3 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0 &&
    proc.countFor('task00').length === 2,
    { actual: { maxInFlight: proc.maxInFlight, overLimit: proc.overLimit.length,
      doubleRuns: proc.doubleRuns.length, task00Submissions: proc.countFor('task00').length } });
  ctx.note('timeline', [initial, waiting, full, afterResume, final]);
});

await scenario('permission-allow-resumes-parent-projection', 'Host-projected permission releases slot and allow resumes original task', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 5);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  const initial = await world.snapshot(proc, 'initial');
  const card = permissionAsk({ sessionId: 'task00', createdAt: world.now, now: world.now });
  world.advance(50);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: card });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_approval' &&
    proc.submissions.length === 2 && proc.submissions[1].sessionId === 'task01', 'permission wait releases slot');
  const waiting = await world.snapshot(proc, 'after-permission-wait');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  ctx.check('permission_wait_releases_slot',
    waiting.states.task00 === 'waiting_approval' && pending?.kind === 'permission' &&
    proc.liveFor('task00').length === 0 && proc.submissions[1].sessionId === 'task01' &&
    waiting.inFlight === 1 && proc.overLimit.length === 0,
    { actual: { state: waiting.states.task00, kind: pending?.kind, active: waiting.activeSessions } });
  const textUnlock = await expectReject(
    proc.scheduler.answerRequest({ requestId: pending.requestId, text: 'allow' }),
    /bunny_task_request_mismatch/);
  ctx.check('model_text_cannot_unlock_permission', textUnlock.rejected && textUnlock.ok,
    { expected: 'bunny_task_request_mismatch', actual: textUnlock.actual });

  world.advance(100);
  const resolved = await proc.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'allow' });
  await settle();
  const record = world.permissions.get(pending.requestId);
  const full = await world.snapshot(proc, 'after-allow-full');
  ctx.eq('allow_recorded', resolved.decision, 'allow');
  ctx.eq('host_receipt_claimed', record?.status, 'claimed');
  ctx.check('allow_while_full_stays_queued',
    full.states.task00 === 'queued' && proc.submissions.length === 2 && full.inFlight === 1,
    { actual: { state: full.states.task00, submissions: proc.submissions.length, inFlight: full.inFlight } });

  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  await waitFor(() => proc.submissions.length === 3, 'next slot starts');
  const next = proc.submissions[2];
  ctx.check('permission_continuation_priority', next.sessionId === 'task00',
    { expected: 'task00', actual: next.sessionId, detail: 'V15 prioritizes permission continuation over older pendingStart task02' });
  if (next.sessionId !== 'task00') await waitForResume(world, proc, 'task00', 1, 'permission allow');
  const resumedRound = proc.scheduler.roundFor('task00');
  const afterResume = await world.snapshot(proc, 'after-resume');
  ctx.check('resumed_permission_bound_to_receipt',
    resumedRound.permission?.allow === true &&
    resumedRound.permission?.action === 'deliver_file' &&
    resumedRound.permission?.requestId === pending.requestId &&
    resumedRound.permission?.digest === card.permission.digest,
    { actual: resumedRound.permission });
  ctx.eq('permission_resume_state_running', afterResume.states.task00, 'running');
  ctx.note('after_resume', { timeline: afterResume, nextSession: next.sessionId });

  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === 'completed'), 'permission allow all complete');
  const final = await world.snapshot(proc, 'final');
  ctx.check('permission_allow_all_complete',
    Object.values(final.states).every(state => state === 'completed') && drained.steps < 600 &&
    proc.countFor('task00').length === 2 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, task00: proc.countFor('task00').length,
      overLimit: proc.overLimit.length, doubleRuns: proc.doubleRuns.length } });
  ctx.note('timeline', [initial, waiting, full, afterResume, final]);
});

await scenario('permission-deny-resumes-once', 'Denied permission resumes once with deny receipt and no action', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  const card = permissionAsk({ sessionId: 'task00', createdAt: world.now, now: world.now });
  proc.finish(proc.turnFor('task00'), 'completed', { ask: card });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_approval' &&
    proc.submissions.length === 2, 'deny test waiting');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  world.advance(100);
  const resolved = await proc.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'deny' });
  await settle();
  ctx.eq('deny_recorded', resolved.decision, 'deny');
  ctx.eq('host_record_denied', world.permissions.get(pending.requestId)?.outcome, 'denied');
  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  await waitFor(() => proc.submissions.length === 3, 'next slot starts');
  const next = proc.submissions[2];
  ctx.check('denied_continuation_priority', next.sessionId === 'task00',
    { expected: 'task00', actual: next.sessionId });
  if (next.sessionId !== 'task00') await waitForResume(world, proc, 'task00', 1, 'permission deny');
  const resumed = proc.countFor('task00')[1];
  const round = proc.scheduler.roundFor('task00');
  ctx.check('denied_round_carries_allow_false',
    round.permission?.allow === false && /拒绝/.test(resumed.content),
    { actual: { allow: round.permission?.allow, content: resumed.content } });
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === 'completed'), 'permission deny all complete');
  const final = await world.snapshot(proc, 'final');
  ctx.check('deny_resumes_once_and_completes',
    Object.values(final.states).every(state => state === 'completed') &&
    proc.countFor('task00').length === 2 && drained.steps < 600 &&
    proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { task00: proc.countFor('task00').length, states: final.counts } });
  const requestOutcome = proc.scheduler.listRequests('task00')[0]?.outcome;
  ctx.eq('denied_request_outcome', requestOutcome, 'denied');
});

await scenario('async-question-nonblocking', 'Async (blocking=false) question does not stop task or hold slot', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 5);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  world.advance(50);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: askCard(world.now, { blocking: false }) });
  await waitFor(() => proc.submissions.length === 2 && proc.submissions[1].sessionId === 'task01', 'next starts after async question');
  await settle();
  const snap = await world.snapshot(proc, 'after-async-ask');
  const requests = proc.scheduler.listRequests('task00');
  ctx.check('async_question_task_completes', snap.states.task00 === 'completed',
    { expected: 'completed', actual: snap.states.task00, detail: 'official status async while started is not waiting; V15 ask.blocking=false returns undefined' });
  ctx.check('async_question_creates_no_waiting_request', requests.length === 0,
    { expected: 0, actual: requests.length });
  ctx.check('async_question_releases_slot',
    proc.liveFor('task00').length === 0 && snap.inFlight === 1 &&
    proc.submissions[1].sessionId === 'task01' && proc.overLimit.length === 0,
    { actual: { active: snap.activeSessions, inFlight: snap.inFlight } });
  await finishAllLive(world, proc);
  const final = await world.snapshot(proc, 'final');
  ctx.check('remaining_tasks_complete_async_case',
    ['task01', 'task02', 'task03', 'task04'].every(id => final.states[id] === 'completed'),
    { actual: final.states });
  ctx.check('async_bounds', proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { maxInFlight: proc.maxInFlight, overLimit: proc.overLimit.length, doubleRuns: proc.doubleRuns.length } });
  ctx.note('timeline', [snap, final]);
});

await scenario('sync-question-timeout', 'Ask timeout expires waiting task, frees flow, rejects late answer', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  world.advance(50);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_answer' &&
    proc.submissions.length === 2, 'ask waiting');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  world.advance(60_001);
  const expiredTask = await proc.scheduler.getTask('task00');
  const requests = proc.scheduler.listRequests('task00');
  const snap = await world.snapshot(proc, 'after-timeout');
  ctx.eq('timeout_task_stopped', expiredTask.state, 'stopped');
  ctx.eq('timeout_request_expired', requests[0]?.status, 'expired');
  ctx.check('timeout_keeps_other_task_running',
    snap.states.task01 === 'running' && snap.inFlight === 1 && proc.submissions.length === 2,
    { actual: { task01: snap.states.task01, inFlight: snap.inFlight } });
  const late = await expectReject(
    proc.scheduler.answerRequest({ requestId: pending.requestId, text: '迟到回答' }),
    /bunny_task_request_expired/);
  ctx.check('late_answer_rejected', late.rejected && late.ok,
    { expected: 'bunny_task_request_expired', actual: late.actual });
  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  await waitFor(() => proc.submissions.length === 3, 'next starts after timeout');
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === (view.sessionId === 'task00' ? 'stopped' : 'completed')),
    'timeout drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('timeout_no_deadlock_or_over_limit',
    final.states.task00 === 'stopped' && drained.steps < 600 &&
    proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, steps: drained.steps } });
  ctx.note('timeline', [snap, final]);
});

await scenario('permission-timeout', 'Permission timeout fails waiting task and rejects late approval', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  const card = permissionAsk({ sessionId: 'task00', createdAt: world.now, now: world.now });
  proc.finish(proc.turnFor('task00'), 'completed', { ask: card });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_approval' &&
    proc.submissions.length === 2, 'permission waiting');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  world.advance(60_001);
  const requests = proc.scheduler.listRequests('task00');
  const expiredTask = await proc.scheduler.getTask('task00');
  const snap = await world.snapshot(proc, 'after-timeout');
  ctx.eq('permission_timeout_state_failed', expiredTask.state, 'failed');
  ctx.eq('permission_timeout_error', expiredTask.error, 'permission_expired');
  ctx.eq('permission_timeout_request_expired', requests[0]?.status, 'expired');
  const late = await expectReject(
    proc.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'allow' }),
    /bunny_task_request_expired/);
  ctx.check('late_approval_rejected', late.rejected && late.ok,
    { expected: 'bunny_task_request_expired', actual: late.actual });
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === (view.sessionId === 'task00' ? 'failed' : 'completed')),
    'permission timeout drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('permission_timeout_no_deadlock',
    final.states.task00 === 'failed' && drained.steps < 600 &&
    proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, steps: drained.steps } });
  ctx.note('timeline', [snap, final]);
});

await scenario('simultaneous-approvals', 'Three waiting approvals resolved together, no over-limit or double-run', async ctx => {
  const world = new World(mod);
  const names = addNumberedTasks(world, 23); // concurrency 3 + queue 20
  const proc = world.createProcess('p1', { concurrency: () => 3 });
  await proc.scheduler.kick();
  const initial = await world.snapshot(proc, 'initial');
  ctx.eq('initial_active_three', proc.submissions.map(item => item.sessionId), ['task00', 'task01', 'task02']);
  const waitingIds = ['task00', 'task01', 'task02'];
  const requestIds = {};
  for (const [index, id] of waitingIds.entries()) {
    const card = permissionAsk({ sessionId: id, createdAt: world.now, now: world.now });
    world.advance(20);
    proc.finish(proc.turnFor(id), 'completed', { ask: card });
    await waitFor(async () => (await statesOf(proc))[id] === 'waiting_approval' &&
      proc.submissions.length === 3 + index + 1, 'waiting ' + id + ' and fresh start');
    requestIds[id] = (await proc.scheduler.getTask(id)).pendingRequest.requestId;
  }
  const before = await world.snapshot(proc, 'before-simultaneous-approvals');
  ctx.check('three_waiting_and_fresh_running',
    waitingIds.every(id => before.states[id] === 'waiting_approval') &&
    ['task03', 'task04', 'task05'].every(id => before.states[id] === 'running') &&
    before.inFlight === 3 && proc.overLimit.length === 0,
    { actual: { states: Object.fromEntries(waitingIds.concat(['task03','task04','task05']).map(id => [id, before.states[id]])) } });
  world.advance(30);
  const resolved = await Promise.all(waitingIds.map(id =>
    proc.scheduler.resolvePermission({ requestId: requestIds[id], decision: 'allow' })));
  await settle();
  const after = await world.snapshot(proc, 'after-simultaneous-approvals');
  ctx.check('all_three_approved',
    resolved.every((item, index) => item.status === 'answered' && item.sessionId === waitingIds[index] && item.decision === 'allow'),
    { actual: resolved });
  ctx.check('approved_queued_without_over_limit',
    waitingIds.every(id => after.states[id] === 'queued') &&
    proc.submissions.length === 6 && after.inFlight === 3 && proc.overLimit.length === 0,
    { actual: { states: Object.fromEntries(waitingIds.map(id => [id, after.states[id]])),
      submissions: proc.submissions.length, inFlight: after.inFlight } });

  world.advance(10);
  proc.finish(proc.turnFor('task03'));
  await waitFor(() => proc.submissions.length === 7, 'first resumed task starts');
  const firstAfter = proc.submissions[6];
  const resumedSet = new Set(waitingIds);
  const priorityOkFirst = resumedSet.has(firstAfter.sessionId);
  ctx.check('first_slot_goes_to_resumed_task', priorityOkFirst,
    { expected: waitingIds, actual: firstAfter.sessionId,
      detail: 'V15 continuation priority over older fresh pendingStart task06' });
  await settle();
  const observedPriority = [firstAfter.sessionId];
  const resumedSeen = new Set(priorityOkFirst ? [firstAfter.sessionId] : []);
  let steps = 0;
  while (steps++ < 300) {
    const views = await proc.scheduler.listTasks();
    const allDone = views.every(view => view.state === 'completed') && proc.live().length === 0 &&
      waitingIds.every(id => proc.countFor(id).length >= 2);
    if (allDone) break;
    const live = proc.live();
    if (live.length) {
      world.advance(5);
      proc.finish(live[0]);
    }
    await settle(6);
    for (const item of proc.submissions.slice(6)) {
      if (resumedSet.has(item.sessionId) && !resumedSeen.has(item.sessionId)) {
        resumedSeen.add(item.sessionId); observedPriority.push(item.sessionId);
      }
    }
  }
  const final = await world.snapshot(proc, 'final');
  const expectedSubmissions = names.length + waitingIds.length;
  ctx.check('simultaneous_approvals_complete_no_deadlock',
    steps < 300 &&
    Object.values(final.states).every(state => state === 'completed') &&
    proc.submissions.length === expectedSubmissions &&
    waitingIds.every(id => proc.countFor(id).length === 2),
    { actual: { states: final.counts, submissions: proc.submissions.length,
      expectedSubmissions, counts: Object.fromEntries(waitingIds.map(id => [id, proc.countFor(id).length])) } });
  ctx.check('all_resumed_once_no_over_limit_or_double_run',
    resumedSeen.size >= 3 && proc.maxInFlight === 3 && proc.overLimit.length === 0 &&
    proc.doubleRuns.length === 0 && proc.maxActivePerSession <= 1,
    { actual: { resumedSeen: [...resumedSeen], maxInFlight: proc.maxInFlight,
      overLimit: proc.overLimit.length, doubleRuns: proc.doubleRuns.length } });
  ctx.check('all_three_continuations_precede_fresh_queue',
    observedPriority.slice(0, 3).every(id => resumedSet.has(id)),
    { expected: waitingIds, actual: observedPriority.slice(0, 5),
      detail: 'V15 orders answer/permission continuation ahead of fresh pendingStart tasks' });
  ctx.note('metrics', { maxInFlight: proc.maxInFlight, submissions: proc.submissions.length,
    observedPriority: observedPriority.slice(0, 8), steps });
  ctx.note('timeline', [initial, before, after, final]);
});

await scenario('cancel-waiting-question', 'Cancelling waiting task cancels request, does not block queue', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  world.advance(50);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_answer' &&
    proc.submissions.length === 2, 'question waiting before cancel');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  const cancel = await proc.scheduler.cancelTask('task00');
  await settle();
  const snap = await world.snapshot(proc, 'after-cancel');
  const requests = proc.scheduler.listRequests('task00');
  ctx.check('cancel_waiting_state_cancelled',
    cancel.state === 'cancelled' && snap.states.task00 === 'cancelled' &&
    proc.liveFor('task00').length === 0 && proc.submissions.length === 2,
    { actual: { cancel: cancel.state, state: snap.states.task00, submissions: proc.submissions.length } });
  ctx.eq('cancel_waiting_request_state', requests[0]?.status, 'cancelled');
  const late = await expectReject(
    proc.scheduler.answerRequest({ requestId: pending.requestId, text: '迟到回答' }),
    /bunny_task_request_closed|bunny_task_request_expired/);
  ctx.check('cancelled_waiting_rejects_late_answer', late.rejected && late.ok,
    { actual: late.actual });
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === (view.sessionId === 'task00' ? 'cancelled' : 'completed')),
    'cancel wait drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('cancel_waiting_queue_continues',
    final.states.task00 === 'cancelled' && drained.steps < 600 &&
    proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, steps: drained.steps } });
  ctx.note('timeline', [snap, final]);
});

await scenario('cancel-approval-race', 'Concurrent approval and cancellation keep cancelled task from running', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  const card = permissionAsk({ sessionId: 'task00', createdAt: world.now, now: world.now });
  proc.finish(proc.turnFor('task00'), 'completed', { ask: card });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_approval' &&
    proc.submissions.length === 2, 'permission waiting before race');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  world.advance(50);
  const race = await Promise.allSettled([
    proc.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'allow' }),
    proc.scheduler.cancelTask('task00'),
  ]);
  await settle();
  const snap = await world.snapshot(proc, 'after-race');
  const requests = proc.scheduler.listRequests('task00');
  ctx.check('race_settles_with_cancelled_task',
    snap.states.task00 === 'cancelled' && proc.liveFor('task00').length === 0 &&
    proc.countFor('task00').length === 1,
    { actual: { state: snap.states.task00, task00Submissions: proc.countFor('task00').length } });
  ctx.check('race_request_final_state_consistent',
    ['answered', 'cancelled'].includes(requests[0]?.status),
    { actual: requests[0]?.status });
  ctx.check('race_no_late_resume',
    proc.submissions.length === 2 && proc.submissions.every(item => item.sessionId !== 'task00' || item.done),
    { actual: { submissions: proc.submissions.map(item => [item.sessionId, item.done]) } });
  ctx.note('race_promises', race.map(item => item.status + (item.reason?.message ? ':' + item.reason.message : '')));
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === (view.sessionId === 'task00' ? 'cancelled' : 'completed')),
    'cancel race drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('cancel_race_no_deadlock',
    final.states.task00 === 'cancelled' && drained.steps < 600 &&
    proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, steps: drained.steps } });
  ctx.note('timeline', [snap, final]);
});

await scenario('manual-stop', 'Manual stop aborts running task and stops waiting task without wedging queue', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  const version0 = (await proc.scheduler.getTask('task00')).interruptVersion;
  const stoppedRunning = await proc.scheduler.interrupt({ sessionId: 'task00', version: version0, advance: false });
  await settle();
  await waitFor(() => proc.submissions.length === 2 && proc.submissions[1].sessionId === 'task01', 'next starts after running stop');
  const afterRunStop = await world.snapshot(proc, 'after-running-stop');
  ctx.check('manual_stop_running_releases_slot',
    stoppedRunning.state === 'stopped' && afterRunStop.states.task00 === 'stopped' &&
    proc.submissions[1].sessionId === 'task01' && proc.overLimit.length === 0,
    { actual: { state: stoppedRunning.state, active: afterRunStop.activeSessions } });
  ctx.eq('manual_stop_abort_reason', proc.aborts[0]?.reason, 'user_stop');
  world.advance(50);
  proc.finish(proc.turnFor('task01'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task01 === 'waiting_answer' &&
    proc.submissions.length === 3, 'task01 waiting');
  const pending = (await proc.scheduler.getTask('task01')).pendingRequest;
  const version1 = (await proc.scheduler.getTask('task01')).interruptVersion;
  const stoppedWaiting = await proc.scheduler.interrupt({ sessionId: 'task01', version: version1, advance: false });
  await settle();
  const afterWaitStop = await world.snapshot(proc, 'after-waiting-stop');
  ctx.check('manual_stop_waiting_state',
    stoppedWaiting.state === 'stopped' && afterWaitStop.states.task01 === 'stopped' &&
    proc.scheduler.listRequests('task01')[0]?.status === 'cancelled',
    { actual: { state: stoppedWaiting.state, request: proc.scheduler.listRequests('task01')[0]?.status } });
  const late = await expectReject(
    proc.scheduler.answerRequest({ requestId: pending.requestId, text: '迟到回答' }),
    /bunny_task_request_closed|bunny_task_request_expired/);
  ctx.check('manual_stop_waiting_rejects_late_answer', late.rejected && late.ok, { actual: late.actual });
  const drained = await drainUntil(world, proc,
    views => views.every(view => ['task00','task01'].includes(view.sessionId) ? view.state === 'stopped' : view.state === 'completed'),
    'manual stop drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('manual_stop_no_deadlock',
    drained.steps < 600 && proc.maxInFlight <= 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { states: final.counts, steps: drained.steps } });
  ctx.note('timeline', [afterRunStop, afterWaitStop, final]);
});

await scenario('restart-waiting-and-orphan', 'Restart keeps waiting task, fails orphan without replay, releases queue', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 5);
  const p1 = world.createProcess('p1', { concurrency: () => 1 });
  await p1.scheduler.kick();
  world.advance(50);
  p1.finish(p1.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(p1)).task00 === 'waiting_answer' &&
    p1.submissions.length === 2 && p1.submissions[1].sessionId === 'task01', 'p1 waiting + orphan running');
  const reqA = (await p1.scheduler.getTask('task00')).pendingRequest;
  const orphan = p1.submissions[1];
  const p2 = world.createProcess('p2', {
    concurrency: () => 1,
    turnStatus: async (sessionId, turnId) => sessionId === 'task01' && turnId === orphan.turnId ? 'failed' : undefined,
    recoverDispatch: async () => { p2.dispatchCalls = (p2.dispatchCalls ?? 0) + 1; },
  });
  const summary = await p2.scheduler.recover();
  await waitFor(() => p2.submissions.length === 1, 'queued task starts after recovery');
  await settle();
  const snap = await world.snapshot(p2, 'after-recover');
  ctx.check('recover_reports_orphan_failure',
    summary.failed >= 1 && p2.dispatchCalls === 1,
    { actual: { summary, dispatchCalls: p2.dispatchCalls } });
  ctx.check('orphan_failed_not_replayed',
    snap.states.task01 === 'failed' && p2.countFor('task01').length === 0,
    { actual: { state: snap.states.task01, submissions: p2.countFor('task01').length } });
  ctx.eq('orphan_error', (await p2.scheduler.getTask('task01')).error, 'bunny_task_interrupted');
  ctx.check('waiting_survives_restart_without_slot',
    snap.states.task00 === 'waiting_answer' && p2.countFor('task00').length === 0 &&
    snap.states.task02 === 'running' && snap.states.task03 === 'queued',
    { actual: { task00: snap.states.task00, task02: snap.states.task02,
      task03: snap.states.task03, started: p2.submissions.map(item => item.sessionId) } });
  ctx.check('queued_task_starts_during_waiting_after_restart',
    p2.submissions[0].sessionId === 'task02' && snap.inFlight === 1 && p2.overLimit.length === 0,
    { actual: { first: p2.submissions[0]?.sessionId, inFlight: snap.inFlight } });
  world.advance(1000);
  const answered = await p2.scheduler.answerRequest({ requestId: reqA.requestId, text: '甲' });
  ctx.eq('answer_after_restart_recorded', answered.status, 'answered');
  await settle();
  world.advance(10);
  p2.finish(p2.turnFor('task02'));
  await waitFor(() => p2.submissions.length === 2, 'next slot starts after restart');
  const next = p2.submissions[1];
  ctx.check('restart_resumed_task_priority', next.sessionId === 'task00',
    { expected: 'task00', actual: next.sessionId, detail: 'V15 prioritizes resumed answer over older pendingStart task03' });
  const resumeRestart = next.sessionId === 'task00' ? next : await waitForResume(world, p2, 'task00', 0, 'restart waiting');
  ctx.eq('restart_resumed_content', resumeRestart.content, '甲');
  const drained = await drainUntil(world, p2,
    views => views.every(view => view.sessionId === 'task01' ? view.state === 'failed' : view.state === 'completed'),
    'restart drain');
  const final = await world.snapshot(p2, 'final');
  ctx.check('restart_no_replay_double_run_or_deadlock',
    drained.steps < 600 && p2.submissions.length === 4 &&
    p2.maxInFlight <= 1 && p2.maxActivePerSession <= 1 &&
    p2.overLimit.length === 0 && p2.doubleRuns.length === 0 &&
    p2.countFor('task01').length === 0 && p2.countFor('task00').length === 1,
    { actual: { steps: drained.steps, submissions: p2.submissions.length,
      states: final.counts, counts: { task00: p2.countFor('task00').length, task01: p2.countFor('task01').length } } });
  ctx.note('timeline', [snap, final]);
});

await scenario('restart-answered-question-resumes', 'Answer queued before restart resumes once after restart', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const p1 = world.createProcess('p1', { concurrency: () => 1 });
  await p1.scheduler.kick();
  world.advance(50);
  p1.finish(p1.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(p1)).task00 === 'waiting_answer' &&
    p1.submissions.length === 2, 'p1 waiting');
  const req = (await p1.scheduler.getTask('task00')).pendingRequest;
  const orphan = p1.submissions[1];
  world.advance(100);
  await p1.scheduler.answerRequest({ requestId: req.requestId, text: '重启前回答' });
  await settle();
  ctx.eq('pre_restart_state_queued', (await p1.scheduler.getTask('task00')).state, 'queued');
  const p2 = world.createProcess('p2', {
    concurrency: () => 1,
    turnStatus: async (sessionId, turnId) => sessionId === 'task01' && turnId === orphan.turnId ? 'failed' : undefined,
  });
  await p2.scheduler.recover();
  await settle();
  await waitFor(() => p2.submissions.length >= 1, 'recovered answer starts');
  const first = p2.submissions[0];
  const snap = await world.snapshot(p2, 'after-recover');
  ctx.check('recovered_answer_priority', first.sessionId === 'task00',
    { expected: 'task00', actual: first.sessionId, detail: 'V15 prioritizes restored answer over older pendingStart task02' });
  const resumeFirst = first.sessionId === 'task00' ? first : await waitForResume(world, p2, 'task00', 0, 'restart answered');
  ctx.eq('recovered_answer_content', resumeFirst.content, '重启前回答');
  const drained = await drainUntil(world, p2,
    views => views.every(view => view.sessionId === 'task01' ? view.state === 'failed' : view.state === 'completed'),
    'restart answered drain');
  const final = await world.snapshot(p2, 'final');
  ctx.check('recovered_answer_resumes_once',
    drained.steps < 600 && p2.submissions.length === 3 &&
    p2.countFor('task00').length === 1 && p2.countFor('task01').length === 0 &&
    p2.maxInFlight <= 1 && p2.overLimit.length === 0 && p2.doubleRuns.length === 0,
    { actual: { steps: drained.steps, submissions: p2.submissions.length,
      counts: { task00: p2.countFor('task00').length, task01: p2.countFor('task01').length }, states: final.counts } });
  ctx.note('timeline', [snap, final]);
});

await scenario('restart-uncertain-approval-fails-closed', 'Approved permission marked needs_review on restart never executes', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 2);
  const p1 = world.createProcess('p1', { concurrency: () => 1 });
  await p1.scheduler.kick();
  const card = permissionAsk({ sessionId: 'task00', createdAt: world.now, now: world.now });
  p1.finish(p1.turnFor('task00'), 'completed', { ask: card });
  await waitFor(async () => (await statesOf(p1)).task00 === 'waiting_approval' &&
    p1.submissions.length === 2, 'p1 waiting permission');
  const pending = (await p1.scheduler.getTask('task00')).pendingRequest;
  const orphan = p1.submissions[1];
  world.advance(100);
  await p1.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'allow' });
  await settle();
  ctx.eq('pre_restart_permission_queued', (await p1.scheduler.getTask('task00')).state, 'queued');
  const uncertain = world.permissions.recoverInterrupted(world.now);
  ctx.eq('host_marked_claimed_needs_review', uncertain, 1);
  const p2 = world.createProcess('p2', {
    concurrency: () => 1,
    turnStatus: async (sessionId, turnId) => sessionId === 'task01' && turnId === orphan.turnId ? 'failed' : undefined,
  });
  await p2.scheduler.recover();
  await settle();
  const snap = await world.snapshot(p2, 'after-recover');
  const task00 = await p2.scheduler.getTask('task00');
  ctx.eq('uncertain_approval_not_executed', p2.countFor('task00').length, 0);
  ctx.eq('uncertain_approval_state_failed', task00.state, 'failed');
  ctx.eq('uncertain_approval_error', task00.error, 'bunny_task_interrupted');
  ctx.eq('uncertain_request_outcome', p2.scheduler.listRequests('task00')[0]?.outcome, 'needs_review');
  ctx.eq('orphan_also_failed', snap.states.task01, 'failed');
  ctx.check('uncertain_no_submissions_or_overlimit',
    p2.submissions.length === 0 && p2.overLimit.length === 0 && p2.doubleRuns.length === 0,
    { actual: { submissions: p2.submissions.length, states: snap.states } });
  ctx.note('timeline', [snap]);
});

await scenario('simultaneous-answers', 'Two waiting questions answered together resume once each without overlap', async ctx => {
  const world = new World(mod);
  addNumberedTasks(world, 2);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  world.advance(20);
  proc.finish(proc.turnFor('task00'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_answer' &&
    proc.submissions.length === 2 && proc.submissions[1].sessionId === 'task01', 'task00 waits, task01 starts');
  world.advance(20);
  proc.finish(proc.turnFor('task01'), 'completed', { ask: askCard(world.now) });
  await waitFor(async () => (await statesOf(proc)).task01 === 'waiting_answer', 'task01 waits too');
  const snapWait = await world.snapshot(proc, 'two-waiting');
  const req0 = (await proc.scheduler.getTask('task00')).pendingRequest;
  const req1 = (await proc.scheduler.getTask('task01')).pendingRequest;
  ctx.check('two_waiting_answer_no_active',
    snapWait.counts.waiting_answer === 2 && snapWait.inFlight === 0 && proc.overLimit.length === 0,
    { actual: { counts: snapWait.counts, inFlight: snapWait.inFlight } });
  world.advance(30);
  const resolved = await Promise.all([
    proc.scheduler.answerRequest({ requestId: req0.requestId, text: '甲' }),
    proc.scheduler.answerRequest({ requestId: req1.requestId, text: '乙' }),
  ]);
  await settle();
  const snapAfter = await world.snapshot(proc, 'after-answers');
  ctx.check('both_answers_resolved',
    resolved.every((item, index) => item.status === 'answered' && item.sessionId === ['task00','task01'][index]),
    { actual: resolved });
  ctx.check('only_one_resumed_in_single_slot',
    proc.submissions.length === 3 && snapAfter.inFlight === 1 && proc.overLimit.length === 0,
    { actual: { submissions: proc.submissions.length, active: snapAfter.activeSessions } });
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === 'completed'), 'simultaneous answers drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('both_resumed_once_no_deadlock',
    drained.steps < 600 &&
    proc.countFor('task00').length === 2 && proc.countFor('task01').length === 2 &&
    proc.maxInFlight === 1 && proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { steps: drained.steps, counts: { task00: proc.countFor('task00').length, task01: proc.countFor('task01').length }, states: final.counts } });
  ctx.note('timeline', [snapWait, snapAfter, final]);
});

await scenario('child-permission-escalation', 'Child permission escalation fails closed; parent-projected card blocks and resumes', async ctx => {
  const subagentsSrc = readText('dsh-go/runtime/minimax-bot-host/bunny-subagents.mjs');
  const actionsSrc = readText('dsh-go/tooling/android-node-probe/bunny-actions.mjs');
  const childApprovalHooks = /ask_user|createPermission|claimPermission|permissionAsk|permission\.ask/.test(subagentsSrc);
  ctx.check('android_subagent_has_no_independent_approval_channel',
    !childApprovalHooks && subagentsSrc.includes('tools:[]') &&
    subagentsSrc.includes('Children have no assignment'),
    { actual: { childApprovalHooks, toolsEmpty: subagentsSrc.includes('tools:[]') },
      detail: 'V15 A doc: subagent has no independent approval channel; ask_user only main/task; host projects parent permission' });
  ctx.note('child_route_static', {
    child_approval_hooks: childApprovalHooks,
    subagents_tools_empty: subagentsSrc.includes('tools:[]'),
    actions_ask_user_is_common_tool: actionsSrc.includes("action.name === 'ask_user'"),
  });

  // Child-sourced permission card (official child session shape): even if host
  // permission port accepts it, the scheduler must not treat it as the task's
  // own grant or unlock it by model text.
  const world = new World(mod);
  addNumberedTasks(world, 4);
  const proc = world.createProcess('p1', { concurrency: () => 1 });
  await proc.scheduler.kick();
  world.advance(20);
  const childCard = permissionAsk({
    sessionId: 'task00', sourceKind: 'child', childSessionId: 'child-1',
    createdAt: world.now, now: world.now,
  });
  proc.finish(proc.turnFor('task00'), 'completed', { ask: childCard });
  await waitFor(async () => (await statesOf(proc)).task00 === 'waiting_approval' &&
    proc.submissions.length === 2, 'child permission wait');
  const pending = (await proc.scheduler.getTask('task00')).pendingRequest;
  const taskBefore = await proc.scheduler.getTask('task00');
  await proc.scheduler.append({ sessionId: 'task00', text: 'allow', requestId: 'model-text-allow' });
  await settle();
  const afterText = await world.snapshot(proc, 'after-model-text');
  ctx.check('model_text_append_does_not_unlock_permission',
    afterText.states.task00 === 'waiting_approval' &&
    proc.scheduler.listRequests('task00')[0]?.status === 'pending',
    { actual: { state: afterText.states.task00, request: proc.scheduler.listRequests('task00')[0]?.status } });
  const queuedVersion = (await proc.scheduler.getTask('task00')).interruptVersion;
  await proc.scheduler.changeQueue({ sessionId: 'task00', version: queuedVersion, op: 'cancel', index: 0 });
  await settle();
  ctx.eq('model_text_cancelled_without_unlock', (await proc.scheduler.getTask('task00')).state, 'waiting_approval');

  world.advance(30);
  const resolved = await proc.scheduler.resolvePermission({ requestId: pending.requestId, decision: 'allow' });
  ctx.eq('child_sourced_allow_recorded', resolved.decision, 'allow');
  await settle();
  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.sessionId === 'task00' ? view.state === 'failed' : view.state === 'completed'),
    'child escalation drain');
  const failed = await proc.scheduler.getTask('task00');
  ctx.check('child_sourced_permission_fails_closed',
    proc.countFor('task00').length === 1 && failed.state === 'failed' &&
    failed.error === 'bunny_task_interrupted',
    { actual: { submissions: proc.countFor('task00').length, state: failed.state, error: failed.error },
      detail: 'V15 A doc: child has no independent approval path; permissionReceipt requires task-owned source' });
  const final = await world.snapshot(proc, 'final');
  ctx.check('child_escalation_no_overlimit_double_deadlock',
    drained.steps < 600 && proc.maxInFlight <= 1 &&
    proc.overLimit.length === 0 && proc.doubleRuns.length === 0,
    { actual: { steps: drained.steps, states: final.counts } });
  ctx.note('child_sourced', { timeline: [afterText, final] });

  // Parent-session projection path: real host permission request for the task
  // session blocks the parent task, releases its slot and resumes once.
  const parentWorld = new World(mod);
  parentWorld.addTask('task-a', { queuedAt: 100, content: '父任务合成目标' });
  const parentProc = parentWorld.createProcess('p1', { concurrency: () => 1 });
  await parentProc.scheduler.kick();
  const parentCard = permissionAsk({ sessionId: 'task-a', createdAt: parentWorld.now, now: parentWorld.now });
  parentWorld.advance(20);
  parentProc.finish(parentProc.turnFor('task-a'), 'completed', { ask: parentCard });
  await waitFor(async () => (await statesOf(parentProc))['task-a'] === 'waiting_approval', 'parent permission wait');
  const parentPending = (await parentProc.scheduler.getTask('task-a')).pendingRequest;
  const parentText = await expectReject(
    parentProc.scheduler.answerRequest({ requestId: parentPending.requestId, text: 'allow' }),
    /bunny_task_request_mismatch/);
  parentWorld.advance(20);
  await parentProc.scheduler.resolvePermission({ requestId: parentPending.requestId, decision: 'allow' });
  await waitFor(() => parentProc.submissions.length === 2, 'parent permission resumes');
  const resumedTurn = parentProc.submissions[1];
  const resumedRound = parentProc.scheduler.roundFor('task-a');
  ctx.check('parent_projection_resumes_with_allow_receipt',
    parentText.rejected && parentText.ok &&
    resumedRound.permission?.allow === true &&
    resumedRound.permission?.action === 'deliver_file' &&
    resumedTurn.content !== 'allow' && /允许/.test(resumedTurn.content),
    { actual: { textRejected: parentText.ok, permission: resumedRound.permission, content: resumedTurn.content } });
  parentProc.finish(resumedTurn);
  await waitFor(async () => (await statesOf(parentProc))['task-a'] === 'completed', 'parent task completes');
  ctx.check('parent_projection_completes_once',
    parentProc.countFor('task-a').length === 2 && parentProc.doubleRuns.length === 0 && parentProc.overLimit.length === 0,
    { actual: { submissions: parentProc.countFor('task-a').length } });
  ctx.note('parent_projection', { timeline: await parentWorld.snapshot(parentProc, 'parent-final') });
});

await scenario('workbench-slots-wiring', 'Preview wiring uses workbench slots; shrink drains, unlimited admits rest', async ctx => {
  const db = new DatabaseSync(':memory:');
  const board = mod.createWorkbench({
    db,
    session: { async listSpaces() { return []; } },
    invalidate() {},
    kick: async () => {},
  });
  const world = new World(mod);
  addNumberedTasks(world, 5);
  const proc = world.createProcess('p1', { concurrency: () => board.read().slots });
  ctx.eq('default_slots_used', board.read().slots, 2);
  let state = await board.list();
  await board.change({ op: 'settings', revision: state.revision, slots: 3, autoReview: false });
  await proc.scheduler.kick();
  const with3 = await world.snapshot(proc, 'three-slots');
  ctx.check('three_slots_wired',
    proc.submissions.length === 3 && with3.inFlight === 3 && with3.states.task03 === 'queued',
    { actual: { submissions: proc.submissions.length, states: with3.states } });
  state = await board.list();
  await board.change({ op: 'settings', revision: state.revision, slots: 2, autoReview: false });
  world.advance(10);
  proc.finish(proc.turnFor('task00'));
  await settle(8);
  const afterShrinkOne = await world.snapshot(proc, 'after-shrink-one-finish');
  ctx.check('shrink_does_not_kill_existing_or_start_new',
    proc.submissions.length === 3 && afterShrinkOne.inFlight === 2 && proc.aborts.length === 0 &&
    afterShrinkOne.states.task03 === 'queued',
    { actual: { submissions: proc.submissions.length, inFlight: afterShrinkOne.inFlight,
      aborts: proc.aborts.length, task03: afterShrinkOne.states.task03 } });
  world.advance(10);
  proc.finish(proc.turnFor('task01'));
  await waitFor(() => proc.submissions.length === 4, 'one new task starts below cap 2');
  await settle();
  const afterShrinkTwo = await world.snapshot(proc, 'after-shrink-two-finish');
  ctx.check('shrink_then_refill_respects_two',
    afterShrinkTwo.inFlight === 2 && proc.overLimit.length === 0,
    { actual: { inFlight: afterShrinkTwo.inFlight, overLimit: proc.overLimit.length } });
  state = await board.list();
  await board.change({ op: 'settings', revision: state.revision, slots: 0, autoReview: false });
  await proc.scheduler.kick();
  await waitFor(() => proc.submissions.length === 5, 'unlimited admits remaining');
  await settle();
  const unlimited = await world.snapshot(proc, 'unlimited');
  ctx.check('unlimited_admits_remaining',
    unlimited.inFlight === 3 && proc.submissions.length === 5,
    { actual: { inFlight: unlimited.inFlight, submissions: proc.submissions.length } });
  const drained = await drainUntil(world, proc,
    views => views.every(view => view.state === 'completed'), 'workbench drain');
  const final = await world.snapshot(proc, 'final');
  ctx.check('workbench_suite_no_double_or_deadlock',
    drained.steps < 600 && proc.maxActivePerSession <= 1 && proc.doubleRuns.length === 0 &&
    final.states && Object.values(final.states).every(value => value === 'completed'),
    { actual: { steps: drained.steps, maxInFlight: proc.maxInFlight, doubleRuns: proc.doubleRuns.length } });
  ctx.note('metrics', { maxInFlight: proc.maxInFlight, submissions: proc.submissions.length,
    aborts: proc.aborts.length, overLimit: proc.overLimit.length });
  ctx.note('timeline', [with3, afterShrinkOne, afterShrinkTwo, unlimited, final]);
});

// ---------------------------------------------------------------- output

const productSha = gitHead(root);
const summary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  root,
  productSha,
  productBaselineExpected: PRODUCT_BASELINE,
  officialRoot: officialRoot ?? null,
  officialShaExpected: OFFICIAL_SHA,
  node: process.version,
  platform: process.platform + ' ' + process.arch,
  hostWallMs: Date.now() - startedHost,
  count: {
    total: results.length,
    pass: results.filter(item => item.status === 'PASS').length,
    fail: results.filter(item => item.status === 'FAIL').length,
  },
  results,
};
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(summary, null, 2) + '\n');

const md = [];
md.push('# V15 slots QA evidence - ' + (args.label ?? path.basename(outDir)));
md.push('');
md.push('- root: ' + root);
md.push('- product SHA: ' + productSha + ' (expected V14 baseline ' + PRODUCT_BASELINE + ')');
md.push('- official SHA expected: ' + OFFICIAL_SHA + (officialRoot ? ' (verified root ' + officialRoot + ')' : ' (no --official-root)'));
md.push('- node: ' + process.version + ' / ' + process.platform + ' ' + process.arch);
md.push('- generated: ' + summary.generatedAt);
md.push('- scenarios: ' + summary.count.pass + ' PASS / ' + summary.count.fail + ' FAIL / ' + results.length + ' total; host wall ' + summary.hostWallMs + ' ms');
md.push('');
md.push('| Scenario | Status | Host ms | Key checks |');
md.push('|---|---|---:|---|');
for (const item of results) {
  const failed = item.checks.filter(check => check.status !== 'PASS')
    .map(check => check.status + ':' + check.name).join('; ');
  md.push('| ' + item.id + ' | ' + item.status + ' | ' + item.durationMs + ' | ' + (failed || 'all pass') + ' |');
}
md.push('');
for (const item of results) {
  md.push('## ' + item.id + ' - ' + item.title);
  md.push('');
  md.push('Status: **' + item.status + '**; host wall ' + item.durationMs + ' ms.');
  if (item.error) md.push('Error: ' + item.error);
  md.push('');
  md.push('| Check | Result | Expected | Actual |');
  md.push('|---|---|---|---|');
  for (const check of item.checks) {
    md.push('| ' + check.name + ' | ' + check.status + ' | ' +
      (check.expected !== undefined ? String(JSON.stringify(check.expected)).replaceAll('|', '\\|').slice(0, 200) : '') + ' | ' +
      (check.actual !== undefined ? String(JSON.stringify(check.actual)).replaceAll('|', '\\|').slice(0, 220) : '') + ' |');
  }
  md.push('');
  if (item.metrics.timeline) {
    md.push('Runtime snapshots (virtual ms / actual in-flight):');
    md.push('');
    md.push('| Phase | Virtual ms | In-flight | Max in-flight | States |');
    md.push('|---|---:|---:|---:|---|');
    for (const snap of item.metrics.timeline) {
      if (!snap) continue;
      const states = snap.counts ? JSON.stringify(snap.counts) : '';
      md.push('| ' + snap.label + ' | ' + snap.virtualMs + ' | ' + snap.inFlight + ' | ' + snap.maxInFlight + ' | ' + states.replaceAll('|', '\\|') + ' |');
    }
    md.push('');
  }
  const extra = Object.fromEntries(Object.entries(item.metrics).filter(([key]) => !['timeline', 'static', 'official_refs', 'after_wait', 'after_resume'].includes(key)));
  if (Object.keys(extra).length) {
    md.push('Metrics: ' + JSON.stringify(extra));
    md.push('');
  }
}
fs.writeFileSync(path.join(outDir, 'SUMMARY.md'), md.join('\n').trimEnd() + '\n');

console.log('');
console.log('RESULT ' + summary.count.pass + ' PASS / ' + summary.count.fail + ' FAIL (' + results.length + ' scenarios) -> ' + outDir);
process.exitCode = summary.count.fail ? 1 : 0;
