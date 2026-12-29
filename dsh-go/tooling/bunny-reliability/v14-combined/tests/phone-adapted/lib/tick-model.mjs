// SPDX-License-Identifier: AGPL-3.0-only
// Source-derived virtual-clock model of PhoneControl's 2 s tick and the Bunny Phone Use path.
// IMPORTANT: this is a host-side model derived from static source facts, NOT an Android runtime
// measurement. It never touches a device, settings provider, accessibility service or account.

export const MODEL_VERSION = 'v14-phone-tick-model/2+demand-adapt/1';

function emptyCounters() {
  return {
    ticks: 0, ticksWhileOn: 0, ticksWhileOff: 0, tickThreadWakes: 0, prefsReads: 0, isConnectedReads: 0, a11yChecks: 0,
    a11yGrantedChecks: 0, a11ySettingsSecureReads: 0, a11ySettingsWrites: 0, a11yRebinds: 0,
    expireIdleChecks: 0, idleTaskExpires: 0, keepExecuted: 0, initKeepRuns: 0,
    statusComputes: 0, statusComputesWhileOff: 0, statusEmits: 0, statusChangedEvents: 0,
    settingsSecureReads: 0, settingsGlobalReads: 0, appOpsReads: 0, installSourceInfoReads: 0,
    applicationInfoReads: 0, notificationsEnabledChecks: 0, createNotificationChannel: 0,
    getNotificationChannel: 0, shizukuPingBinder: 0, checkSelfPermissionCalls: 0,
    fileExistsCalls: 0, rootStatusCalls: 0, rootExternalCalls: 0, tasksSnapshot: 0,
    addSinkEvents: 0, removeSinkEvents: 0, addSinkForcedPushes: 0,
    taskStartEvents: 0, taskEndEvents: 0, taskStopEvents: 0, disableEvents: 0, enableEvents: 0,
    engineStopEvents: 0, engineReadyChecks: 0, oneShotEngineReadySchedules: 0,
    processRestarts: 0, tickerThreadsCreated: 0, tickerThreadsResidue: 0,
    promptPolls: 0, promptDeadlineEvents: 0, bunnyExpireTimers: 0,
  };
}

function add(c, key, n = 1) {
  if (!(key in c)) throw new Error('unknown counter ' + key);
  c[key] += n;
}

/** Cost of one PhoneControl.status() compute (see static-scan statusCallsPerCompute). */
function computeStatusCost(c, S, sdk) {
  add(c, 'statusComputes');
  add(c, 'prefsReads', S.sharedPrefs || 0);
  add(c, 'settingsSecureReads', S.settingsSecure || 0);
  if (sdk < 36) add(c, 'settingsGlobalReads', S.settingsGlobalSdkLt36 || 0);
  add(c, 'shizukuPingBinder', S.pingBinder || 0);
  add(c, 'checkSelfPermissionCalls', S.checkSelfPermission || 0);
  add(c, 'applicationInfoReads', S.getApplicationInfo || 0);
  add(c, 'fileExistsCalls', S.fileExists || 0);
  if (sdk >= 33) add(c, 'appOpsReads', S.appOpsSdk33 || 0);
  if (sdk >= 33) add(c, 'installSourceInfoReads', S.installSourceSdk33 || 0);
  else if (sdk >= 30) add(c, 'installSourceInfoReads', S.installSourceSdk30to32 || 0);
  add(c, 'notificationsEnabledChecks', S.areNotificationsEnabled || 0);
  if (sdk >= 26) {
    add(c, 'createNotificationChannel', S.createNotificationChannelSdk26 || 0);
    add(c, 'getNotificationChannel', S.getNotificationChannelSdk26 || 0);
  }
  add(c, 'rootStatusCalls', S.rootStatusRead || 0);
  add(c, 'rootExternalCalls', S.rootExternalCalls || 0);
  add(c, 'tasksSnapshot', S.tasksSnapshot || 0);
}

function offTickActive(facts, path) {
  const B = facts.behavior;
  return path === 'preview' ? !!B.previewDefaultOffTickActive : !!B.oldSwitchOffTickActive;
}

/**
 * @param facts result of scanProduct()
 * @param scenario see SCENARIOS
 * @param horizonSec virtual horizon in seconds (ticks are every 2 s)
 */
export function simulateScenario(facts, scenario, horizonSec = 3600) {
  const B = facts.behavior;
  if (B.phoneTickerForm === 'demand') return simulateDemandScenario(facts, scenario, horizonSec);
  const C = B.constants;
  const S = B.statusCallsPerCompute;
  const c = emptyCounters();
  const sdk = scenario.sdk ?? 35;
  const path = scenario.path || 'preview';
  const tickMs = C.tickMs;
  const horizonMs = horizonSec * 1000;
  let currentOn = !!scenario.on;
  let sinkCount = scenario.sinks ?? 0;
  let activeTask = false;
  let lastCallAt = 0;
  let statusChanged = false;

  // When ON, a scheduled tick is assumed when scheduleWithFixedDelay still exists and the path constructs PhoneControl.
  const constructOn = path === 'old' ? B.oldConstructOn !== false : B.previewConstructOn !== false;
  const tickWhenOnNow = () => (B.tickRunsWhenOn !== false) && constructOn;
  const initialTick = currentOn ? tickWhenOnNow() : offTickActive(facts, path);
  let tickActive = initialTick;
  let constructed = (B.phonePluginAddUnconditional && B.phoneControlGetUnconditional) || currentOn;
  if (initialTick) {
    add(c, 'tickerThreadsCreated', 1);
  }
  if (constructed && B.tickerExecuteKeepInInit && B.previewDefaultOffTickActive) {
    // init { ticker.execute(::keep) } one-shot at process start (not counted as a 2 s tick).
    add(c, 'initKeepRuns', 1);
  }

  // KeeperPlan state (only used when on, granted, not connected).
  const NEVER = -1e15;
  let unboundSince = NEVER, writes = 0, nextAt = 0, listed = false;

  const events = [];
  if (scenario.sinkAddAtSec != null) events.push({ t: scenario.sinkAddAtSec * 1000, kind: 'sinkAdd' });
  if (scenario.sinkRemoveAtSec != null) events.push({ t: scenario.sinkRemoveAtSec * 1000, kind: 'sinkRemove' });
  if (scenario.taskStartSec != null) events.push({ t: scenario.taskStartSec * 1000, kind: 'taskStart' });
  if (scenario.taskEndSec != null) events.push({ t: scenario.taskEndSec * 1000, kind: 'taskEnd' });
  if (scenario.taskStopSec != null) events.push({ t: scenario.taskStopSec * 1000, kind: 'taskStop' });
  if (scenario.disableAtSec != null) events.push({ t: scenario.disableAtSec * 1000, kind: 'disable' });
  if (scenario.enableAtSec != null) events.push({ t: scenario.enableAtSec * 1000, kind: 'enable' });
  if (scenario.engineStopSec != null) events.push({ t: scenario.engineStopSec * 1000, kind: 'engineStop' });
  if (scenario.engineReadySec != null) events.push({ t: scenario.engineReadySec * 1000, kind: 'engineReady' });
  if (scenario.processRestartSec != null) events.push({ t: scenario.processRestartSec * 1000, kind: 'processRestart' });
  if (scenario.statusChangedAtSec != null) events.push({ t: scenario.statusChangedAtSec * 1000, kind: 'statusChanged' });
  events.sort((a, b) => a.t - b.t);

  const emitNow = () => { if (sinkCount > 0) { computeStatusCost(c, S, sdk); add(c, 'statusEmits'); } };
  const handleEvent = (e) => {
    switch (e.kind) {
      case 'sinkAdd':
        sinkCount++;
        add(c, 'addSinkEvents');
        if (B.addSinkForcePush) { computeStatusCost(c, S, sdk); add(c, 'addSinkForcedPushes'); add(c, 'statusEmits'); }
        break;
      case 'sinkRemove':
        if (sinkCount > 0) sinkCount--;
        add(c, 'removeSinkEvents');
        break;
      case 'taskStart':
        activeTask = true; lastCallAt = e.t; add(c, 'taskStartEvents');
        add(c, 'keepExecuted'); // ticker.execute(::keep) in onTask
        emitNow();
        break;
      case 'taskEnd': activeTask = false; add(c, 'taskEndEvents'); emitNow(); break;
      case 'taskStop': activeTask = false; add(c, 'taskStopEvents'); emitNow(); break;
      case 'disable':
        add(c, 'disableEvents');
        currentOn = false;
        if (activeTask) { activeTask = false; add(c, 'taskStopEvents'); }
        if (B.tickerStoppedOnDisable || !offTickActive(facts, path)) tickActive = false;
        emitNow();
        break;
      case 'enable': {
        add(c, 'enableEvents');
        currentOn = true;
        if (!tickActive) {
          if (B.enableRestartsTicker) { tickActive = true; add(c, 'tickerThreadsCreated'); }
          else if (!B.tickerStoppedOnDisable && offTickActive(facts, path)) tickActive = true;
        }
        emitNow();
        break;
      }
      case 'engineStop':
        add(c, 'engineStopEvents');
        emitNow();
        if (B.tickerStoppedOnEngineStop) tickActive = false;
        break;
      case 'engineReady':
        add(c, 'engineReadyChecks');
        if (currentOn && !tickActive && (B.tickRunsWhenOn !== false)) {
          tickActive = true; add(c, 'tickerThreadsCreated');
        }
        break;
      case 'processRestart': {
        add(c, 'processRestarts');
        currentOn = !!scenario.on;
        sinkCount = scenario.sinks ?? 0;
        activeTask = false;
        tickActive = currentOn ? tickWhenOnNow() : offTickActive(facts, path);
        if (tickActive) add(c, 'tickerThreadsCreated');
        break;
      }
      case 'statusChanged': statusChanged = true; add(c, 'statusChangedEvents'); break;
      default: break;
    }
  };

  const keeperStep = (now) => {
    if (!currentOn) { unboundSince = NEVER; writes = 0; nextAt = 0; return; }
    if (scenario.connected) return;
    if (!scenario.granted) return;
    add(c, 'a11ySettingsSecureReads'); // read(app) inside check() when granted
    let step = null;
    if (!listed) step = 'ADD';
    else {
      if (unboundSince === NEVER) unboundSince = now;
      if (now - unboundSince < C.keeperUnboundMs) return;
      step = 'REBIND';
    }
    if (now < nextAt) return;
    writes = Math.min(writes + 1, 8);
    const backoff = Math.min(C.keeperFirstWaitMs * (2 ** Math.min(writes - 1, 7)), C.keeperMaxWaitMs);
    nextAt = now + backoff;
    unboundSince = NEVER;
    add(c, 'a11ySettingsWrites', step === 'ADD' ? 1 : 2);
    if (step === 'REBIND') add(c, 'a11yRebinds');
    listed = true;
  };

  let eventIdx = 0;
  for (let t = tickMs; t <= horizonMs; t += tickMs) {
    while (eventIdx < events.length && events[eventIdx].t <= t) { handleEvent(events[eventIdx]); eventIdx++; }
    if (!tickActive) continue;
    add(c, 'ticks'); add(c, currentOn ? 'ticksWhileOn' : 'ticksWhileOff'); add(c, 'tickThreadWakes');
    add(c, 'prefsReads'); // PhoneControl.switchedOn(app) inside A11yKeeper.check
    add(c, 'isConnectedReads');
    add(c, 'a11yChecks');
    add(c, 'expireIdleChecks');
    if (currentOn) {
      add(c, 'a11yGrantedChecks');
      if (!scenario.connected && scenario.granted) keeperStep(t);
    }
    if (activeTask && (t - lastCallAt) > C.idleMs) {
      activeTask = false;
      add(c, 'idleTaskExpires');
      add(c, 'taskEndEvents');
      emitNow();
    }
    if (sinkCount > 0) {
      const compute = currentOn || B.tickStatusWhenSinkUnconditional;
      if (compute) {
        if (!currentOn) add(c, 'statusComputesWhileOff');
        computeStatusCost(c, S, sdk);
        if (statusChanged) { statusChanged = false; add(c, 'statusEmits'); }
      }
    }
  }
  while (eventIdx < events.length) { handleEvent(events[eventIdx]); eventIdx++; }

  if (scenario.promptStartSec != null && scenario.promptDurationSec) {
    add(c, 'promptPolls', Math.ceil((scenario.promptDurationSec * 1000) / C.promptTickMs));
    add(c, 'promptDeadlineEvents', 1);
  }
  if (scenario.bunnyStartSec != null) add(c, 'bunnyExpireTimers', 1);
  c.tickerThreadsResidue = tickActive ? 1 : 0;
  return c;
}

/**
 * Adapted model for V14 PhoneTicker (demand-scoped 2 s ticker).
 * Tick is scheduled only when demand.needed = task || (enabled && visible && observed) || (enabled && recovering).
 * The fixture keeps the same scenarios; initial sinks represent a listener installed at startup.
 * Source-derived virtual clock only — not an Android runtime measurement.
 */
function simulateDemandScenario(facts, scenario, horizonSec = 3600) {
  const B = facts.behavior;
  const C = B.constants;
  const S = B.statusCallsPerCompute;
  const c = emptyCounters();
  const sdk = scenario.sdk ?? 35;
  const path = scenario.path || 'preview';
  const tickMs = C.tickMs;
  const horizonMs = horizonSec * 1000;
  let currentOn = !!scenario.on;
  const visible = !scenario.background;
  let sinkCount = scenario.sinks ?? 0;
  let activeTask = false;
  let lastCallAt = 0;
  let statusChanged = false;
  let recovering = false;
  const granted = !!scenario.granted;
  const connected = !!scenario.connected;
  let tickScheduled = false;

  const needed = () => activeTask || (currentOn && visible && sinkCount > 0) || (currentOn && recovering);
  const schedule = () => { if (!tickScheduled && needed()) { tickScheduled = true; add(c, 'tickerThreadsCreated'); } };
  const unschedule = () => { if (tickScheduled && !needed()) tickScheduled = false; };
  const refresh = () => { if (needed()) schedule(); else unschedule(); };
  const emitNow = () => { if (sinkCount > 0) { computeStatusCost(c, S, sdk); add(c, 'statusEmits'); } };

  const NEVER = -1e15;
  let unboundSince = NEVER, writes = 0, nextAt = 0, listed = false;
  const keeperStep = (now) => {
    if (!currentOn || connected || !granted) return false;
    add(c, 'a11ySettingsSecureReads');
    let step = null;
    if (!listed) step = 'ADD';
    else {
      if (unboundSince === NEVER) unboundSince = now;
      if (now - unboundSince < C.keeperUnboundMs) return true;
      step = 'REBIND';
    }
    if (now < nextAt) return true;
    writes = Math.min(writes + 1, 8);
    const backoff = Math.min(C.keeperFirstWaitMs * (2 ** Math.min(writes - 1, 7)), C.keeperMaxWaitMs);
    nextAt = now + backoff;
    unboundSince = NEVER;
    add(c, 'a11ySettingsWrites', step === 'ADD' ? 1 : 2);
    if (step === 'REBIND') add(c, 'a11yRebinds');
    listed = true;
    return true;
  };
  const runKeep = (now) => {
    add(c, 'keepExecuted');
    if (currentOn) add(c, 'a11yChecks');
    recovering = keeperStep(now);
    refresh();
  };

  // init { if (isEnabled()) ticker.execute(::keep) } — guarded in V14.
  if (currentOn) {
    add(c, 'initKeepRuns');
    runKeep(0);
  }
  refresh();

  let eventIdx = 0;
  const events = [];
  if (scenario.sinkAddAtSec != null) events.push({ t: scenario.sinkAddAtSec * 1000, kind: 'sinkAdd' });
  if (scenario.sinkRemoveAtSec != null) events.push({ t: scenario.sinkRemoveAtSec * 1000, kind: 'sinkRemove' });
  if (scenario.taskStartSec != null) events.push({ t: scenario.taskStartSec * 1000, kind: 'taskStart' });
  if (scenario.taskEndSec != null) events.push({ t: scenario.taskEndSec * 1000, kind: 'taskEnd' });
  if (scenario.taskStopSec != null) events.push({ t: scenario.taskStopSec * 1000, kind: 'taskStop' });
  if (scenario.disableAtSec != null) events.push({ t: scenario.disableAtSec * 1000, kind: 'disable' });
  if (scenario.enableAtSec != null) events.push({ t: scenario.enableAtSec * 1000, kind: 'enable' });
  if (scenario.engineStopSec != null) events.push({ t: scenario.engineStopSec * 1000, kind: 'engineStop' });
  if (scenario.engineReadySec != null) events.push({ t: scenario.engineReadySec * 1000, kind: 'engineReady' });
  if (scenario.processRestartSec != null) events.push({ t: scenario.processRestartSec * 1000, kind: 'processRestart' });
  if (scenario.statusChangedAtSec != null) events.push({ t: scenario.statusChangedAtSec * 1000, kind: 'statusChanged' });
  events.sort((a, b) => a.t - b.t);

  const handleEvent = (e) => {
    switch (e.kind) {
      case 'sinkAdd':
        sinkCount++;
        add(c, 'addSinkEvents');
        if (B.addSinkForcePush) { computeStatusCost(c, S, sdk); add(c, 'addSinkForcedPushes'); add(c, 'statusEmits'); }
        refresh();
        break;
      case 'sinkRemove':
        if (sinkCount > 0) sinkCount--;
        add(c, 'removeSinkEvents');
        refresh();
        break;
      case 'taskStart':
        activeTask = true; lastCallAt = e.t; add(c, 'taskStartEvents');
        add(c, 'keepExecuted'); // onTask one-shot keep for a new task
        emitNow();
        refresh();
        break;
      case 'taskEnd': activeTask = false; add(c, 'taskEndEvents'); emitNow(); refresh(); break;
      case 'taskStop': activeTask = false; add(c, 'taskStopEvents'); emitNow(); refresh(); break;
      case 'disable':
        add(c, 'disableEvents');
        currentOn = false;
        recovering = false;
        if (activeTask) { activeTask = false; add(c, 'taskStopEvents'); }
        refresh();
        emitNow();
        break;
      case 'enable':
        add(c, 'enableEvents');
        currentOn = true;
        add(c, 'keepExecuted');
        recovering = currentOn && granted && !connected;
        refresh();
        emitNow();
        break;
      case 'engineStop':
        add(c, 'engineStopEvents');
        activeTask = false;
        emitNow();
        refresh();
        break;
      case 'engineReady':
        add(c, 'engineReadyChecks');
        // V14 keeps the pre-existing one-shot 5 s checkReached() on this executor; it is not a periodic tick.
        add(c, 'oneShotEngineReadySchedules');
        break;
      case 'processRestart':
        add(c, 'processRestarts');
        currentOn = !!scenario.on;
        sinkCount = scenario.sinks ?? 0;
        activeTask = false;
        recovering = false;
        tickScheduled = false;
        unboundSince = NEVER; writes = 0; nextAt = 0; listed = false;
        if (currentOn) { add(c, 'initKeepRuns'); runKeep(0); }
        refresh();
        break;
      case 'statusChanged': statusChanged = true; add(c, 'statusChangedEvents'); break;
      default: break;
    }
  };

  for (let t = tickMs; t <= horizonMs; t += tickMs) {
    while (eventIdx < events.length && events[eventIdx].t <= t) { handleEvent(events[eventIdx]); eventIdx++; }
    if (!tickScheduled) continue;
    add(c, 'ticks'); add(c, currentOn ? 'ticksWhileOn' : 'ticksWhileOff'); add(c, 'tickThreadWakes');
    add(c, 'prefsReads'); // demand() consults isEnabled()/switchedOn
    const taskNow = activeTask;
    const repairNow = currentOn && recovering;
    const watchNow = currentOn && visible && sinkCount > 0;
    if (taskNow) {
      add(c, 'expireIdleChecks');
      if (activeTask && (t - lastCallAt) > C.idleMs) {
        activeTask = false;
        add(c, 'idleTaskExpires');
        add(c, 'taskEndEvents');
        emitNow();
      }
    }
    if (repairNow) {
      add(c, 'a11yGrantedChecks');
      runKeep(t);
    }
    if (watchNow) {
      if (sinkCount > 0) {
        computeStatusCost(c, S, sdk);
        if (statusChanged) { statusChanged = false; add(c, 'statusEmits'); }
      }
    }
    refresh();
  }

  if (scenario.promptStartSec != null && scenario.promptDurationSec) {
    add(c, 'promptPolls', Math.ceil((scenario.promptDurationSec * 1000) / C.promptTickMs));
    add(c, 'promptDeadlineEvents', 1);
  }
  if (scenario.bunnyStartSec != null) add(c, 'bunnyExpireTimers', 1);
  c.tickerThreadsResidue = tickScheduled ? 1 : 0;
  return c;
}

export const SCENARIOS = [
  { id: 'preview_off_no_sink', path: 'preview', title: 'Preview 默认：Bunny Phone Use 未安装/关闭，无旧 dsh/phone 监听', on: false, sdk: 35 },
  { id: 'preview_off_sink_sdk35', path: 'preview', title: 'Preview 关闭 + 旧状态监听存在（sink=1），SDK<36', on: false, sdk: 35, sinks: 1 },
  { id: 'preview_off_sink_sdk36', path: 'preview', title: 'Preview 关闭 + sink=1，SDK 36（adb_wifi_enabled 被平台隐藏）', on: false, sdk: 36, sinks: 1 },
  { id: 'old_off_no_sink', path: 'old', title: '旧 DSH 关闭（dsh_phone.enabled=false），无监听', on: false, sdk: 35 },
  { id: 'old_off_sink', path: 'old', title: '旧 DSH 关闭 + 常驻 PhoneStopWatcher/PhoneTurnEnd 监听（sink=1）', on: false, sdk: 35, sinks: 1 },
  { id: 'old_on_no_sink', path: 'old', title: '旧 DSH 开启，无监听，未连接无障碍，未授予 WRITE_SECURE_SETTINGS', on: true, granted: false, connected: false, sdk: 35 },
  { id: 'old_on_sink_nogrant', path: 'old', title: '旧 DSH 开启 + sink=1，未授予 WRITE_SECURE_SETTINGS', on: true, granted: false, sdk: 35, sinks: 1 },
  { id: 'old_on_granted_sink', path: 'old', title: '假设旧 DSH 开启且持有 WRITE_SECURE_SETTINGS（清单 tools:node=remove 下不可达）+ sink=1', on: true, granted: true, connected: false, sdk: 35, sinks: 1 },
  { id: 'old_on_granted_hypothetical', path: 'old', title: '假设旧 DSH 开启且持有 WRITE_SECURE_SETTINGS（无监听）', on: true, granted: true, connected: false, sdk: 35 },
  { id: 'observer_add_remove_preview', path: 'preview', title: 'Preview 关闭：t=100s 加观察者、t=200s 移除', on: false, sdk: 35, sinkAddAtSec: 100, sinkRemoveAtSec: 200 },
  { id: 'observer_add_remove_old', path: 'old', title: '旧 DSH 关闭：t=100s 加观察者、t=200s 移除', on: false, sdk: 35, sinkAddAtSec: 100, sinkRemoveAtSec: 200 },
  { id: 'disable_then_enable', path: 'old', title: '旧 DSH 开启 + sink=1：t=300s 关闭开关、t=600s 再开启', on: true, granted: false, sdk: 35, sinks: 1, disableAtSec: 300, enableAtSec: 600 },
  { id: 'app_background_off', path: 'preview', title: 'Preview 关闭无监听，App 退后台（进程存活期间同一 tick 线程）', on: false, sdk: 35, background: true },
  { id: 'task_end_stop', path: 'old', title: '旧 DSH 开启 + sink=1：任务 300s 开始、482s 空闲到期、600s 停止', on: true, granted: false, sdk: 35, sinks: 1, taskStartSec: 300, taskStopSec: 600 },
  { id: 'restart_process', path: 'preview', title: 'Preview 默认，t=1800s 进程重启一次（同一场景重新开始）', on: false, sdk: 35, processRestartSec: 1800 },
  { id: 'engine_restart', path: 'old', title: '旧 DSH 开启 + sink=1，t=1200s 引擎停止/就绪', on: true, granted: false, sdk: 35, sinks: 1, engineStopSec: 1200, engineReadySec: 1205 },
  { id: 'engine_restart_off', path: 'preview', title: 'Preview 关闭无监听，t=1200s 引擎停止/就绪（不应重新创建 ticker）', on: false, sdk: 35, engineStopSec: 1200, engineReadySec: 1205 },
  { id: 'notify_confirm_pending', path: 'preview', title: 'Preview 关闭无监听：与 2s tick 无关的通知确认 30s 计时', on: false, sdk: 35, promptStartSec: 10, promptDurationSec: 30 },
  { id: 'bunny_phone_start_expire', path: 'preview', title: 'Bunny Phone Use：一次 start 后的 60.1s 一次性到期计时', on: false, sdk: 35, bunnyStartSec: 10 },
  { id: 'sink_with_status_change', path: 'preview', title: 'Preview 关闭 + sink=1，t=600s 系统状态变化一次', on: false, sdk: 35, sinks: 1, statusChangedAtSec: 600 },
];

export function modelReport(facts, horizonsSec = [60, 3600]) {
  const scenarios = {};
  for (const s of SCENARIOS) {
    const horizons = {};
    for (const h of horizonsSec) horizons[h + 's'] = simulateScenario(facts, s, h);
    scenarios[s.id] = {
      title: s.title,
      params: {
        path: s.path, on: !!s.on, granted: !!s.granted, connected: !!s.connected, sdk: s.sdk ?? 35,
        background: !!s.background, sinks: s.sinks ?? 0,
      },
      horizons,
    };
  }
  return {
    meta: {
      version: MODEL_VERSION,
      note: 'Source-derived virtual-clock model (host only). Counts are operations implied by static facts; they are not Android runtime measurements, battery use, wakeups or FPS.',
      horizonSeconds: horizonsSec,
      behavior: facts.behavior,
    },
    scenarios,
  };
}
