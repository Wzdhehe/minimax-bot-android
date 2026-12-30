// SPDX-License-Identifier: AGPL-3.0-only
// Phase 1 virtual-time wake/poll/notify scenarios. Real Node modules and
// counting SQLite from product-core.mjs; Kotlin loop/delivery mirrored in
// runtime-model.mjs with source line anchors recorded in REPORT.md.
import fs from 'node:fs';
import path from 'node:path';
import { createCore, FlutterInboxModel } from './product-core.mjs';
import { VirtualClock, PollLoop, NotificationDelivery } from './runtime-model.mjs';
import { elapsedMs, nowNs } from './stats.mjs';

export const WAKE_T0 = 1_800_000_000_000n;

export const WAKE_SCENARIOS = [
  {
    name: 'idle_empty', durationMs: 300_000,
    setup: () => {},
    check: (r) => [
      ['polls>0', r.polls > 0],
      ['idle-mirror-write-once', r.notification.mirrorWrites <= 1],
      ['no-notification-write', r.notification.notificationWrites === 0],
      ['no-active-wake', r.driver.maxActive === false],
      ['poll-rate<=30s', r.driver.maxPollGapMs != null && r.driver.maxPollGapMs <= 30_001],
    ],
  },
  {
    name: 'idle_tasks', durationMs: 300_000,
    setup: (core, t0) => {
      core.fixtureTask({ sessionId: 'task-idle-done', state: 'completed', createdAtMs: t0 - 60_000 });
    },
    check: (r) => [
      ['polls>0', r.polls > 0],
      ['hasWakeWork-called', r.counters.tasksHasWakeWork === r.polls],
      ['no-active-wake', r.driver.maxActive === false],
      ['no-notification-write', r.notification.notificationWrites === 0],
    ],
  },
  {
    name: 'failure_reconnect', durationMs: 300_000,
    httpFailAt: (elapsed) => elapsed >= 60_000 && elapsed < 120_000,
    check: (r) => [
      ['had-failed-reads', r.driver.failedReads > 0],
      ['failure-backoff-stays-5s', r.driver.failureGaps.length > 0 && r.driver.failureGaps.every((g) => g === 5000)],
      ['recovered-without-extra-clock', r.counters.wakesRequestClock === 0],
      ['notifications-still-scheduled', r.polls > 0],
    ],
  },
  {
    name: 'network_restore', durationMs: 300_000,
    onlineAt: (elapsed) => !(elapsed >= 60_000 && elapsed < 120_000),
    check: (r) => [
      ['requested-clock-on-restore', r.counters.wakesRequestClock >= 1],
      ['chiefWake-on-restore', r.counters.chiefWakeSchedule >= 1],
      ['notifyIdle-on-restore', r.counters.notifyIdle >= 1],
      ['offline-body-processed', r.counters.notificationsOffline > 0],
    ],
  },
  {
    name: 'schedule_approaching', durationMs: 300_000, clockWake: true,
    setup: (core, t0) => {
      const job = core.fixtureCreateReminder({ requestId: 'rem-approach', runAtMs: t0 + 90_000 });
      core._approachJobId = job.id;
    },
    check: (r) => [
      ['schedule-wake-due-at-90s', r.driver.observedPlanAts.includes(r.driver.t0 + 90_000)],
      ['clock-tick-reminder-notified', r.scheduleTicks >= 1 && r.counters.scheduleNotify >= 1 && r.notification.notificationWrites === 1],
      ['post-due-no-active', r.driver.maxActive === false],
      ['post-due-no-spin', r.driver.postDuePolls <= 3],
    ],
  },
  {
    name: 'schedule_task_due', durationMs: 180_000, clockWake: true,
    setup: (core, t0) => {
      core.fixtureCreateReminder({ requestId: 'task-due', kind: 'task', runAtMs: t0 + 60_000, prompt: 'synthetic scheduled task' });
    },
    check: (r) => [
      ['nearest-deadline-observed', r.driver.observedPlanAts.includes(r.driver.t0 + 60_000)],
      ['clock-tick-dispatched-once', r.scheduleTicks >= 1 && r.dispatchCalls === 1],
      ['post-due-inactive', r.driver.maxActive === false],
      ['post-due-no-spin', r.driver.postDuePolls <= 3],
    ],
  },
  {
    name: 'active_task', durationMs: 300_000,
    setup: (core, t0) => {
      core.fixtureTask({ sessionId: 'task-running', state: 'running', createdAtMs: t0 });
    },
    check: (r) => [
      ['wake-active-seen', r.driver.sawActive === true],
      ['hasWakeWork-called-each-poll', r.counters.tasksHasWakeWork === r.polls],
      ['active-checkpoint-work', r.notification.workLocal >= 1],
      ['no-growth-of-work-enqueues', r.notification.workEnqueues <= 4],
      ['cadence-5s-while-active', r.driver.activeGaps.every((g) => g === 5000)],
    ],
  },
  {
    name: 'approval_deadline', durationMs: 240_000,
    setup: (core, t0) => {
      core.fixtureWaitingTask({ sessionId: 'task-approval', requestId: 'req-approval', kind: 'permission', createdAtMs: t0, expiresAtMs: t0 + 60_000 });
      core.fixtureMainQuestion({ id: 'main-approval', kind: 'mainPermission', createdAt: t0, expiresAt: t0 + 120_000 });
    },
    check: (r) => [
      ['nearest-deadline-first', r.driver.observedPlanAts.includes(r.driver.t0 + 60_000) && r.driver.observedPlanAts.includes(r.driver.t0 + 120_000)],
      ['pending-at-start-2', r.driver.firstPendingCount === 2],
      ['pending-empty-after-expiry', r.driver.lastPendingCount === 0],
      ['mainQuestion-expired-meta-write', r.counters.mainQuestionMetaWrites === 1],
    ],
  },
  {
    name: 'deadline_order', durationMs: 180_000,
    setup: (core, t0) => {
      core.fixtureWaitingTask({ sessionId: 'task-late', requestId: 'req-late', createdAtMs: t0 - 2_000, expiresAtMs: t0 + 180_000 });
      core.fixtureWaitingTask({ sessionId: 'task-early', requestId: 'req-early', createdAtMs: t0 - 1_000, expiresAtMs: t0 + 60_000 });
    },
    check: (r) => [
      ['list-order-is-createdAt', JSON.stringify(r.driver.firstPendingOrder) === JSON.stringify(['req-late', 'req-early'])],
      ['plan-picks-earliest-expiry', r.driver.observedPlanAts.includes(r.driver.t0 + 60_000)],
    ],
  },
  {
    name: 'process_recovery', durationMs: 120_000, fileDb: true,
    setup: () => {},
    check: (r) => [
      ['main-question-rehydrated', r.recovery.mainQuestionsLoaded === 1],
      ['schedule-persisted', r.recovery.pendingAfterRestart === true],
      ['pending-ask-returned', r.recovery.pendingAskReturned === true],
      ['unknown-job-not-rescheduled', r.recovery.unknownNoticeEmitted === true && r.recovery.unknownNextAtMs === r.driver.t0 + 300_000],
    ],
  },
  {
    name: 'notification_event', durationMs: 180_000,
    setup: (core, t0, clock) => {
      core._eventClock = clock;
    },
    injectedNotice: true,
    check: (r) => [
      ['one-notification-write-per-event', r.notification.notificationWrites === 1],
      ['ledger-write-once', r.notification.ledgerWrites === 1],
      ['event-returned-after-injection', r.postInjectionPolls > 0 && r.counters.eventsReturned >= r.postInjectionPolls],
    ],
  },
];

function emptyDriver(t0) {
  return {
    t0, tickTimes: [], failedReads: 0, failureGaps: [], activeGaps: [],
    observedPlanAts: [], firstPendingOrder: null, firstPendingCount: null, lastPendingCount: null,
    maxActive: false, sawActive: false, sawWakeWork: false, postDuePolls: 0, maxPollGapMs: null, trace: [], postInjectionPolls: 0,
  };
}

async function runOne({ root, scenario, seed, tmpDir }) {
  const startedNs = nowNs();
  const clock = new VirtualClock(WAKE_T0);
  const t0 = Number(WAKE_T0);
  const dbPath = scenario.fileDb
    ? path.join(tmpDir, `wake-${scenario.name}-${seed}.sqlite`)
    : ':memory:';
  if (scenario.fileDb) { try { fs.rmSync(dbPath, { force: true }); } catch {} }

  let core = await createCore({ root, dbPath, now: () => Number(clock.now) });
  const driver = emptyDriver(t0);
  let recovery = {};
  let scheduleTicks = 0;
  let ready = null;
  let crash = null;

  if (scenario.fileDb) {
    ready = core.fixtureCreateReminder({ requestId: 'recover-ready', runAtMs: t0 + 300_000, prompt: 'recover ready' });
    crash = core.fixtureCreateReminder({ requestId: 'recover-crash', runAtMs: t0 + 10_000, prompt: 'recover crash' });
    core.fixtureMainQuestion({ id: 'recover-main', kind: 'mainPermission', createdAt: t0, expiresAt: t0 + 300_000 });
    const crashRow = core.schedules.handle({ op: 'list' }).items.find((j) => j.id === crash.id);
    core.raw.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=?')
      .run(JSON.stringify({ ...crashRow, status: 'dispatching' }), crash.id);
    core.close();
    core = await createCore({ root, dbPath, now: () => Number(clock.now) });
    recovery.mainQuestionsLoaded = core.counters.mainQuestionsLoaded;
    recovery.unknownNoticeEmitted = [...core.notices.values()].some((e) => e.kind === 'scheduleUnknown');
    recovery.unknownNextAtMs = core.schedules.wakeState().nextAtMs;
    const probe = await core.notifications({ online: true, wake: false });
    recovery.pendingAskReturned = probe.pending.some((p) => p.id === 'recover-main');
    recovery.unknownNextAtMs = core.schedules.wakeState().nextAtMs;
    core.resetCounters();
  } else if (scenario.setup) {
    await scenario.setup(core, t0, clock);
  }

  core.resetCounters();
  const dbBefore = core.snapshotDb();
  const delivery = new NotificationDelivery(clock, { foreground: () => false });

  function wireSchedules() {
    if (!scenario.clockWake) return;
    const wake = core.schedules.wakeState();
    if (wake.nextAtMs != null && wake.nextAtMs > Number(clock.now)) {
      clock.schedule(BigInt(wake.nextAtMs), async () => {
        core.counters.scheduleTickManual++;
        scheduleTicks++;
        try { await core.schedules.tick(); } catch {}
        wireSchedules();
      });
    }
  }
  wireSchedules();

  if (scenario.injectedNotice) {
    clock.schedule(WAKE_T0 + 60_000n, async () => {
      core.fixtureNotice({ sessionId: 'task-event', kind: 'completed', id: 'evt-1' });
      loop.signal(true);
    });
  }

  const read = async (wakeClock) => {
    const elapsed = Number(clock.now - WAKE_T0);
    driver.tickTimes.push(elapsed);
    if (scenario.injectedNotice && elapsed >= 60_000) driver.postInjectionPolls++;
    const online = scenario.onlineAt ? scenario.onlineAt(elapsed) : true;
    if (scenario.httpFailAt && scenario.httpFailAt(elapsed)) {
      driver.failedReads++;
      if (driver.trace.length < 80) driver.trace.push({ t: elapsed, failed: true, online });
      return null;
    }
    let response;
    try { response = await core.notifications({ online, wake: wakeClock }); }
    catch { response = null; }
    if (!response || typeof response.wake !== 'object') {
      driver.failedReads++;
      if (driver.trace.length < 80) driver.trace.push({ t: elapsed, failed: true, online });
      return null;
    }
    const snap = delivery.poll(response);
    const planAt = Number(snap.plan.at || 0);
    if (planAt > 0 && !driver.observedPlanAts.includes(planAt)) driver.observedPlanAts.push(planAt);
    const pendingCount = (response.pending || []).length;
    if (driver.firstPendingCount == null) driver.firstPendingCount = pendingCount;
    driver.lastPendingCount = pendingCount;
    if (driver.firstPendingOrder == null && response.pending?.length) {
      driver.firstPendingOrder = response.pending.map((p) => p.id);
    }
    if (response.wake?.active === true) { driver.sawActive = true; driver.maxActive = true; }
    if (driver.trace.length < 80) driver.trace.push({ t: elapsed, online, planAt: planAt - t0, planActive: Boolean(snap.plan.active), pending: pendingCount, pendingIds: (response.pending || []).map((p) => p.id), expiries: (response.pending || []).map((p) => p.expiresAtMs || 0), wake: response.wake });
    if (snap.blocked) { /* recorded in delivery */ }
    if (pendingCount > 0 && response.wake?.active) driver.sawWakeWork = true;
    return { plan: snap.plan, changed: snap.changed, pending: snap.pending };
  };

  const loop = new PollLoop({ read, clock });
  driver.sawWakeWork = false;
  loop.start();

  let inboxTimerSchedules = 0;
  const inboxModel = new FlutterInboxModel();
  const scheduleInbox = (atMs) => {
    inboxTimerSchedules++;
    clock.schedule(atMs, async () => {
      const status = await inboxModel.poll(() => core.taskInbox());
      const next = Number(clock.now) + (status.seconds || 4) * 1000;
      if (next <= t0 + scenario.durationMs) scheduleInbox(BigInt(next));
    });
  };
  scheduleInbox(WAKE_T0);

  await clock.runUntil(WAKE_T0 + BigInt(scenario.durationMs), 200_000);

  // Post-run gaps and recovery checks.
  for (let i = 1; i < driver.tickTimes.length; i++) {
    driver.maxPollGapMs = Math.max(driver.maxPollGapMs || 0, driver.tickTimes[i] - driver.tickTimes[i - 1]);
    const prev = driver.tickTimes[i - 1], cur = driver.tickTimes[i];
    const gap = cur - prev;
    if (prev >= 60_000 && cur < 120_000) driver.failureGaps.push(gap);
    if (scenario.name === 'active_task' && cur < scenario.durationMs - 1) driver.activeGaps.push(gap);
  }
  if (scenario.name === 'schedule_approaching') {
    driver.postDuePolls = driver.tickTimes.filter((ms) => ms >= 90_000 && ms < 100_000).length;
  }
  if (scenario.name === 'schedule_task_due') {
    driver.postDuePolls = driver.tickTimes.filter((ms) => ms >= 60_000 && ms < 70_000).length;
  }
  if (scenario.fileDb) {
    const resp = await core.notifications({ online: true, wake: false });
    recovery.pendingAfterRestart = resp.wake?.nextAtMs === t0 + 300_000;
    recovery.pendingAskReturned = resp.pending.some((p) => p.id === 'recover-main');
  }

  const elapsed = Number(clock.now - WAKE_T0);
  const minutes = elapsed / 60_000;
  const db = core.diffDb(dbBefore);
  const counters = { ...core.counters };
  const result = {
    name: scenario.name, mode: 'virtual', seed, durationMs: scenario.durationMs,
    polls: loop.polls, pollTimerSchedules: loop.timerSchedules, pollTimerCancels: loop.timerCancels,
    postInjectionPolls: driver.postInjectionPolls,
    urgentTicks: loop.urgentTicks, inboxPolls: inboxModel.polls, inboxTimerSchedules,
    inbox: { reloads: inboxModel.reloads, seconds: inboxModel.seconds, baseline: inboxModel.baseline },
    scheduleTicks, dispatchCalls: counters.dispatchCalls,
    notification: {
      notificationWrites: delivery.notificationWrites, cancels: delivery.cancels,
      retries: delivery.retries, ledgerWrites: delivery.ledgerWrites, mirrorWrites: delivery.mirrorWrites,
      workEnqueues: delivery.workEnqueues, workLocal: delivery.workLocal, workNetwork: delivery.workNetwork,
      alarmSets: delivery.alarmSets, alarmCancels: delivery.alarmCancels, syncCalls: delivery.syncCalls,
      preferencesWrites: delivery.preferencesWrites,
    },
    counters, sql: db, dbRows: core.dbRows(), driver,
    recovery,
    perMinute: {
      polls: round(loop.polls / minutes), pollTimerSchedules: round(loop.timerSchedules / minutes),
      inboxPolls: round(inboxModel.polls / minutes), inboxTimerSchedules: round(inboxTimerSchedules / minutes),
      notificationsHandler: round(counters.notificationsHandler / minutes),
      taskInboxHandler: round(counters.taskInboxHandler / minutes),
      taskQueryListPendingRequests: round(counters.taskQueryListPendingRequests / minutes),
      serviceWakeClockRequests: round(counters.wakesRequestClock / minutes),
      scheduleWakeState: round(counters.scheduleWakeState / minutes),
      sqlReads: round(db.read / minutes), sqlWrites: round(db.write / minutes),
      notificationWrites: round(delivery.notificationWrites / minutes),
      ledgerWrites: round(delivery.ledgerWrites / minutes),
    },
    hostElapsedMs: elapsedMs(startedNs),
  };
  result.checks = scenario.check(result).map(([name, ok]) => ({ name, ok: Boolean(ok) }));
  loop.close();
  if (scenario.name === 'process_recovery') {
    const asksQuery = core.raw.prepare("SELECT id FROM preview_messages WHERE json_extract(meta,'$.ask.status')='pending'").all();
    result.recovery.persistedPendingRows = asksQuery.length;
  }
  core.close();
  if (scenario.fileDb) { try { fs.rmSync(dbPath, { force: true }); } catch {} }
  return result;
}

function round(v) { return Math.round(v * 1000) / 1000; }

export async function runWakeScenario({ root, scenario, seed = 1, repeats = 5, warmup = 1, tmpDir }) {
  if (!tmpDir) throw Error('tmpDir_required');
  fs.mkdirSync(tmpDir, { recursive: true });
  let coldRun = null;
  if (warmup > 0) {
    coldRun = await runOne({ root, scenario, seed, tmpDir });
    for (let i = 1; i < warmup; i++) await runOne({ root, scenario, seed, tmpDir });
  }
  const runs = [];
  for (let i = 0; i < repeats; i++) runs.push(await runOne({ root, scenario, seed, tmpDir }));
  const strip = (r) => JSON.stringify({ ...r, hostElapsedMs: undefined, driver: { ...r.driver } });
  const deterministic = new Set(runs.map(strip)).size === 1;
  const coldStart = coldRun ? {
    hostElapsedMs: coldRun.hostElapsedMs, polls: coldRun.polls, inboxPolls: coldRun.inboxPolls,
    sqlReads: coldRun.sql.read, sqlWrites: coldRun.sql.write,
    notificationWrites: coldRun.notification.notificationWrites, checks: coldRun.checks,
  } : null;
  return { scenario: scenario.name, runs, deterministic, coldStart };
}

export async function runAllWakeScenarios({ root, seed = 1, repeats = 5, warmup = 1, tmpDir }) {
  const out = [];
  for (const scenario of WAKE_SCENARIOS) {
    out.push(await runWakeScenario({ root, scenario, seed, repeats, warmup, tmpDir }));
  }
  return out;
}

// Signature/backoff probe for bunny_home.dart:_refreshTaskInbox (lines 1673-1735).
export async function runSignatureProbe() {
  const model = new FlutterInboxModel();
  const checks = [];
  const base = { active: false, requests: [], reports: { total: 2, latestAtMs: 1000, replies: 1, pending: 0 } };
  let r = await model.poll(async () => base);
  checks.push(['first-response-baselines', r.changed === false && model.baseline === '2:1000:1']);
  checks.push(['first-idle-wait-4s', r.seconds === 4 && r.confirmedIdle === 0]);
  r = await model.poll(async () => ({ ...base, reports: { ...base.reports, pending: 3 } }));
  checks.push(['pending-only-no-reload-backoff-8s', r.changed === false && r.reload === false && r.confirmedIdle === 1 && r.seconds === 8]);
  const pendingParsed = model.parse({ ...base, reports: { ...base.reports, pending: 3 } });
  checks.push(['pending-not-in-parsed-projection', !Object.hasOwn(pendingParsed.reports, 'pending')]);
  r = await model.poll(async () => ({ ...base, reports: { ...base.reports, total: 3, latestAtMs: 2000 } }));
  checks.push(['delivered-total-latest-reloads', r.changed === true && r.reload === true && model.baseline === '3:2000:1']);
  r = await model.poll(async () => ({ ...base, reports: { ...base.reports, total: 3, latestAtMs: 2000, replies: 2 } }));
  checks.push(['replies-change-reloads', r.changed === true && r.reload === true && model.baseline === '3:2000:2']);
  r = await model.poll(async () => ({ ...base, reports: { ...base.reports, total: 3, latestAtMs: 3000, replies: 2 } }));
  checks.push(['latestAt-change-reloads', r.changed === true && r.reload === true]);
  r = await model.poll(async () => ({ active: true, requests: [{ task: { sessionId: 'task-q' }, request: { requestId: 'req-q' } }], reports: { total: 3, latestAtMs: 3000, replies: 2, pending: 0 } }));
  checks.push(['request-and-active-not-signature', r.changed === false && r.reload === false && model.lastRequests.length === 1]);
  model.resetOwner();
  r = await model.poll(async () => ({ ...base, reports: { total: 3, latestAtMs: 3000, replies: 2 } }));
  checks.push(['owner-change-resets-baseline', r.changed === false && model.baseline === '3:3000:2']);
  return { mode: 'virtual-model', checks: checks.map(([name, ok]) => ({ name, ok: Boolean(ok) })) };
}
