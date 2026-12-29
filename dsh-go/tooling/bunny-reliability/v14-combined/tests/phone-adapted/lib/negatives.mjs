// SPDX-License-Identifier: AGPL-3.0-only
// C-group negative cases for the Phone Use idle-overhead fix.
// must-fix: expected to FAIL on the V13 baseline and to PASS after the C-group fix.
// guard:    expected to PASS on the V13 baseline and to keep PASSING after the fix (anti-masking).
import { SCENARIOS, simulateScenario } from './tick-model.mjs';
import { nowIso } from './source.mjs';

const EXPECTED_CONSTANTS = {
  tickMs: 2000, engineReadyMs: 5000, idleMs: 180000, stopHoldMs: 30000,
  promptDeadlineMs: 30000, promptTickMs: 250, theNotificationClampMinMs: 5000, theNotificationClampMaxMs: 120000,
  bunnyExpireMs: 60100, keeperRebindGapMs: 1000, keeperUnboundMs: 10000, keeperStableMs: 60000,
  keeperFirstWaitMs: 5000, keeperMaxWaitMs: 600000,
};

function sim(facts, id, horizonSec = 3600) {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) throw new Error('unknown scenario ' + id);
  return { scenario, c: simulateScenario(facts, scenario, horizonSec) };
}
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
const loc = (file, line) => (file ? file + ':' + (line ?? '?') : null);
const fileOf = (facts, key) => facts.meta.files[key]?.path;

const IDLE_KEYS = ['ticks', 'ticksWhileOff', 'ticksWhileOn', 'prefsReads', 'a11yChecks', 'statusComputes',
  'statusComputesWhileOff', 'statusEmits', 'settingsSecureReads', 'settingsGlobalReads', 'shizukuPingBinder',
  'installSourceInfoReads', 'applicationInfoReads', 'fileExistsCalls', 'a11ySettingsSecureReads', 'a11ySettingsWrites',
  'tickerThreadsCreated', 'tickerThreadsResidue', 'initKeepRuns'];

export function evaluateNegatives(facts) {
  const B = facts.behavior;
  const E = facts.entry;
  const S = B.statusCallsPerCompute;
  const pcFile = fileOf(facts, 'phoneControl');
  const pluginFile = fileOf(facts, 'phonePlugin');
  const mainActivity = fileOf(facts, 'mainActivity');
  const a11yKeeperFile = fileOf(facts, 'a11yKeeper');
  const bgFile = fileOf(facts, 'backgroundControl');
  const gateFile = fileOf(facts, 'notificationGate');
  const promptsFile = fileOf(facts, 'phonePrompts');
  const hostFile = fileOf(facts, 'bunnyPhoneHost');
  const tickerFile = E.phoneTickerFile || pcFile;
  const tickerScheduleLoc = E.phoneTickerScheduleLine ? loc(tickerFile, E.phoneTickerScheduleLine) : loc(pcFile, E.scheduleWithFixedDelayLine);
  const tickerTickLoc = E.phoneTickerTickLine ? loc(tickerFile, E.phoneTickerTickLine) : loc(pcFile, E.tickLine);
  const cases = [];
  const add = (c) => cases.push(c);

  const noOffActivity = (id, scenarioId, evidence) => {
    const r = sim(facts, scenarioId);
    const pass = r.c.ticks === 0 && r.c.tickerThreadsResidue === 0 && r.c.statusComputes === 0 && r.c.initKeepRuns === 0;
    add({
      id, kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: r.scenario.title,
      expectation: '关闭状态无监听：1 小时内 2 秒 tick = 0、ticker 线程残留 = 0、status() 计算 = 0、init 一次性 keep = 0',
      observed: pick(r.c, IDLE_KEYS), evidence,
    });
  };

  // ---- must-fix negative cases (expected RED on V13 baseline) ----
  noOffActivity('NEG-C01', 'preview_off_no_sink', [
    loc(mainActivity, E.phonePluginAddLine), loc(pluginFile, E.phoneControlGetLine),
    tickerScheduleLoc, tickerTickLoc, loc(pcFile, E.pushIfChangedLine),
  ]);
  noOffActivity('NEG-C02', 'old_off_no_sink', [
    loc(pluginFile, E.phoneControlGetLine), loc(pcFile, E.initLine), tickerScheduleLoc,
    tickerTickLoc,
  ]);

  {
    const r = sim(facts, 'preview_off_sink_sdk35');
    const pass = r.c.ticks === 0 && r.c.statusComputes === 0 && r.c.settingsSecureReads === 0 &&
      r.c.settingsGlobalReads === 0 && r.c.shizukuPingBinder === 0 && r.c.installSourceInfoReads === 0;
    add({
      id: 'NEG-C03', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: 'Preview 关闭 + 存在旧 dsh/phone 监听（sink=1）：不得每 2 秒重算 status() 或读系统设置/绑定服务',
      expectation: '1 小时内 status()=0，Settings.Secure=0，Settings.Global=0，Shizuku.pingBinder=0，InstallSourceInfo=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        tickerTickLoc, loc(pcFile, E.pushIfChangedLine), loc(pcFile, E.statusLine),
        loc(bgFile, 75), loc(gateFile, 39),
      ],
    });
  }
  {
    const r = sim(facts, 'old_off_sink');
    const pass = r.c.ticks === 0 && r.c.statusComputes === 0 && r.c.settingsSecureReads === 0 &&
      r.c.settingsGlobalReads === 0 && r.c.shizukuPingBinder === 0 && r.c.installSourceInfoReads === 0;
    add({
      id: 'NEG-C04', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: '旧 DSH 关闭 + 常驻监听（sink=1）：不得每 2 秒重算 status() 或读系统设置/绑定服务',
      expectation: '1 小时内 status()=0，Settings.Secure=0，Settings.Global=0，Shizuku.pingBinder=0，InstallSourceInfo=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        tickerTickLoc, loc(pcFile, E.pushIfChangedLine), loc(pcFile, E.statusLine),
        loc(bgFile, 75), loc(pcFile, 263),
      ],
    });
  }
  {
    const r = sim(facts, 'disable_then_enable');
    const pass = r.c.disableEvents === 1 && r.c.enableEvents === 1 && r.c.ticksWhileOff === 0;
    add({
      id: 'NEG-C05', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: '开启 → setEnabled(false) 300 s 窗口：tick 必须停止（不得继续 2 秒唤醒），再开启后恢复',
      expectation: '300–600 s 关闭窗口内 ticksWhileOff=0；ticker 在关闭时停用/挂起',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(pcFile, E.setEnabledLine), tickerScheduleLoc, tickerTickLoc,
      ],
    });
  }
  {
    const r = sim(facts, 'observer_add_remove_preview');
    const pass = r.c.statusComputes <= 1 && r.c.ticks === 0;
    add({
      id: 'NEG-C06', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: 'Preview 关闭：t=100s 加观察者、t=200s 移除，只允许一次初始推送，不得周期重算',
      expectation: '1 小时 status() ≤ 1（addSink 一次性 force 推送），ticks=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(pcFile, E.addSinkLine), loc(pcFile, E.removeSinkLine), tickerTickLoc,
      ],
    });
  }
  {
    const r = sim(facts, 'observer_add_remove_old');
    const pass = r.c.statusComputes <= 1 && r.c.ticks === 0;
    add({
      id: 'NEG-C07', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: '旧 DSH 关闭：t=100s 加观察者、t=200s 移除，只允许一次初始推送，不得周期重算',
      expectation: '1 小时 status() ≤ 1（addSink 一次性 force 推送），ticks=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(pcFile, E.addSinkLine), loc(pcFile, E.removeSinkLine), tickerTickLoc,
      ],
    });
  }
  {
    const r = sim(facts, 'restart_process');
    const pass = r.c.tickerThreadsCreated === 0 && r.c.ticks === 0 && r.c.tickerThreadsResidue === 0;
    add({
      id: 'NEG-C08', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: 'Preview 关闭：进程重启一次后仍不得创建 dsh-phone-status ticker 线程',
      expectation: 'tickerThreadsCreated=0，ticks=0，残留=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(mainActivity, E.phonePluginAddLine), loc(pcFile, 48), tickerScheduleLoc,
      ],
    });
  }
  {
    const r = sim(facts, 'engine_restart_off');
    const pass = r.c.ticks === 0 && r.c.tickerThreadsCreated === 0 && r.c.tickerThreadsResidue === 0;
    add({
      id: 'NEG-C09', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'PASS-FAIL',
      title: 'Preview 关闭：引擎 onEngineStopped/onEngineReady 后不得重新创建或唤醒 ticker',
      expectation: 'ticks=0，tickerThreadsCreated=0，残留=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(pcFile, E.onEngineStoppedLine), loc(pcFile, E.onEngineReadyLine), tickerScheduleLoc,
      ],
    });
  }
  {
    const r = sim(facts, 'preview_off_no_sink');
    const pass = r.c.initKeepRuns === 0 && r.c.statusComputes === 0 && r.c.prefsReads === 0 && r.c.a11yChecks === 0;
    add({
      id: 'NEG-C10', kind: 'must-fix', baselineExpected: 'FAIL', status: pass ? 'PASS' : 'FAIL',
      title: 'Preview 关闭：PhoneControl 构造时的一次性 ticker.execute(::keep) 也不得执行',
      expectation: 'initKeepRuns=0，prefsReads=0，a11yChecks=0，statusComputes=0',
      observed: pick(r.c, IDLE_KEYS), evidence: [
        loc(pcFile, E.initLine), loc(pcFile, E.initKeepLine), loc(a11yKeeperFile, 44),
      ],
    });
  }
  // fix the typo-independent status for C09
  for (const c of cases) if (c.status === 'PASS-FAIL') c.status = 'FAIL';

  // ---- guard cases (expected GREEN on baseline and after the fix) ----
  {
    const constantOk = Object.entries(EXPECTED_CONSTANTS).every(([k, v]) => B.constants[k] === v) &&
      Object.values(B.constantsMatched || {}).every(Boolean);
    add({
      id: 'NEG-G01', kind: 'guard', baselineExpected: 'PASS', status: constantOk ? 'PASS' : 'FAIL',
      title: '不得靠延长间隔掩盖：2 s tick、3 min 空闲、30 s 停止保持、30 s 通知确认、250 ms 提示轮询、60.1 s 到期、keeper 退避常数保持',
      expectation: '所有计时常量与基线一致且可从源码解析',
      observed: { constants: B.constants, matched: B.constantsMatched },
      evidence: [tickerScheduleLoc, loc(promptsFile, 45), loc(gateFile, 67), loc(hostFile, 82)],
    });
  }
  {
    const pass = (B.powerApiHits || []).length === 0 && B.bunnyHostHasPeriodicTimer === false;
    add({
      id: 'NEG-G02', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '不得新增电量档位/唤醒类 API 或 Bunny Host 周期定时器',
      expectation: 'phone/bot 文本中无 setExactAndAllowWhileIdle/isPowerSaveMode/JobScheduler/WorkManager/AlarmManager；Bunny Host 无周期定时器',
      observed: { powerApiHits: B.powerApiHits, bunnyHostHasPeriodicTimer: B.bunnyHostHasPeriodicTimer },
      evidence: [loc(hostFile, 81), loc(promptsFile, 111)],
    });
  }
  {
    const pass = B.keeperReadGuarded && B.keeperWriteOnlyGuarded;
    add({
      id: 'NEG-G03', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: 'A11yKeeper 仍只在 开关开 && 未连接 && 已授权 时读/写 Settings.Secure',
      expectation: 'keeperReadGuarded=true 且 write() 仅在分支内被调用',
      observed: { keeperReadGuarded: B.keeperReadGuarded, keeperWriteOnlyGuarded: B.keeperWriteOnlyGuarded },
      evidence: [loc(a11yKeeperFile, 45), loc(a11yKeeperFile, 50), loc(a11yKeeperFile, 68)],
    });
  }
  {
    const pass = B.promptDeadlineIntact && B.promptPollIntact && B.gateClampIntact;
    add({
      id: 'NEG-G04', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '通知确认与提示计时保持独立且有效（30 s 到期、250 ms 轮询、5–120 s 确认超时）',
      expectation: 'promptDeadlineIntact && promptPollIntact && gateClampIntact',
      observed: { promptDeadlineIntact: B.promptDeadlineIntact, promptPollIntact: B.promptPollIntact, gateClampIntact: B.gateClampIntact },
      evidence: [loc(promptsFile, 45), loc(promptsFile, 111), loc(gateFile, 67)],
    });
  }
  {
    const pass = B.pluginRegistersChannels && B.pluginAddsSinkOnListen && B.pluginRemovesSinkOnCancel && B.detachRemovesSink && B.setEnabledStopsTaskAndBridge;
    add({
      id: 'NEG-G05', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '旧 DSH 手机操控行为保留：dsh/phone 与 dsh/phone/events 注册、listen/cancel/detach 增删 sink、关闭时停任务和桥',
      expectation: '通道注册、sink 增删、setEnabled(false) 停任务/桥/emitStatus 均保持',
      observed: { channels: B.pluginRegistersChannels, listen: B.pluginAddsSinkOnListen, cancel: B.pluginRemovesSinkOnCancel, detach: B.detachRemovesSink, disable: B.setEnabledStopsTaskAndBridge },
      evidence: [loc(pluginFile, E.onListenLine), loc(pluginFile, E.onCancelLine), loc(pluginFile, E.onDetachedFromEngineLine), loc(pcFile, E.setEnabledLine)],
    });
  }
  {
    const pass = B.addSinkInitialPush === true;
    add({
      id: 'NEG-G06', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '观察者 addSink 仍收到一次当前状态快照（不能因挂起 ticker 而让旧 UI 无初始状态）',
      expectation: 'addSink 初始推送机制保留',
      observed: { addSinkInitialPush: B.addSinkInitialPush, addSinkForcePush: B.addSinkForcePush },
      evidence: [loc(pcFile, E.addSinkLine)],
    });
  }
  {
    const P = facts.plugin;
    const M = facts.manifests;
    const pass = P.versionMatches && P.installRequiresNoInstalled && P.enableRequiresInstalled && P.settingsRequirePreview &&
      P.validationRequiresFields && P.assetOnlyBunnyPath && M.bunnyPhoneServicePresent && M.bunnyPhoneServiceEnabledFalse && M.bunnyPhoneServicePermission;
    add({
      id: 'NEG-G07', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: 'Bunny Phone Use 插件完整性与权限边界：1.3.0 资源校验、仅在 PREVIEW 包可设置、无障碍服务默认 enabled=false',
      expectation: '插件资产/BUNDLED_VERSION/安装校验/预览包保护/manifest 默认禁用保持',
      observed: pick(P, ['versionMatches', 'installRequiresNoInstalled', 'enableRequiresInstalled', 'settingsRequirePreview', 'validationRequiresFields']),
      evidence: [loc(hostFile, 16), loc(hostFile, 107), loc(fileOf(facts, 'bunnyManifest'), M.bunnyPhoneServiceLine)],
    });
  }
  {
    const pass = B.buildWiring && B.mainEntryPreview && E.phonePluginAddLine != null;
    add({
      id: 'NEG-G08', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: 'ARM64 Preview 构建重写与入口：BUNNY_PREVIEW=true → BunnyHome、debug 源集覆盖 src/bunny/manifest/assets、PhonePlugin 仍存在',
      expectation: 'buildWiring && mainEntryPreview && PhonePlugin 注册行存在',
      observed: { buildWiring: B.buildWiring, mainEntryPreview: B.mainEntryPreview, phonePluginAddLine: E.phonePluginAddLine },
      evidence: [loc(fileOf(facts, 'buildGradle'), facts.build.debugAssetsLine), loc(fileOf(facts, 'mainDart'), E.mainDartEntryLine), loc(mainActivity, E.phonePluginAddLine)],
    });
  }
  {
    const M = facts.manifests;
    const pass = M.mainRemovesWriteSecureSettings && !M.mainPhoneA11yDeclared && facts.flags.oldServiceDeadPath && M.bunnyPhoneServiceEnabledFalse;
    add({
      id: 'NEG-G09', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '不得借修复恢复权限或无声明启用旧无障碍服务：WRITE_SECURE_SETTINGS 仍被 remove、PhoneA11yService 仍无 manifest 声明',
      expectation: '主清单 tools:node=remove 保留、旧 PhoneA11yService 未声明、BunnyPhoneService enabled=false',
      observed: { mainRemovesWriteSecureSettings: M.mainRemovesWriteSecureSettings, oldServiceDeadPath: facts.flags.oldServiceDeadPath, bunnyPhoneServiceEnabledFalse: M.bunnyPhoneServiceEnabledFalse },
      evidence: [loc(fileOf(facts, 'mainManifest'), 14), loc(a11yKeeperFile, 1)],
    });
  }
  {
    const r = sim(facts, 'disable_then_enable');
    const pass = r.c.ticksWhileOn >= 1650 && r.c.ticks >= 1650;
    add({
      id: 'NEG-G10', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '再开启后 tick 必须恢复（不能用“关闭后永不启动”掩盖）',
      expectation: 'disable→enable 场景 on 窗口 ticksWhileOn ≥ 1650（1 小时内）',
      observed: pick(r.c, ['ticks', 'ticksWhileOn', 'ticksWhileOff', 'tickerThreadsCreated']),
      evidence: [loc(pcFile, E.setEnabledLine), tickerScheduleLoc],
    });
  }
  {
    const r = sim(facts, 'task_end_stop');
    const pass = r.c.taskStartEvents === 1 && r.c.idleTaskExpires === 1 && r.c.taskStopEvents === 1 && r.c.ticks > 0;
    add({
      id: 'NEG-G11', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '开启时任务空闲到期/停止仍生效（3 min 空闲与停止保持）',
      expectation: 'task_end_stop: taskStart=1、idleTaskExpires=1、taskStop=1、ticks>0',
      observed: pick(r.c, ['ticks', 'taskStartEvents', 'idleTaskExpires', 'taskStopEvents', 'keepExecuted']),
      evidence: [tickerTickLoc, loc(fileOf(facts, 'phoneTasks'), 18), loc(fileOf(facts, 'phoneTasks'), 19)],
    });
  }
  {
    const r = sim(facts, 'old_on_sink_nogrant');
    const pass = r.c.ticks >= 1 && r.c.statusComputes >= 1 && r.c.addSinkEvents === 0;
    add({
      id: 'NEG-G12', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '旧 DSH 开启且有监听时仍会检查 tick 并计算状态（不能把开启路径也冻掉）',
      expectation: 'old_on_sink_nogrant: ticks ≥ 1 且 statusComputes ≥ 1',
      observed: pick(r.c, ['ticks', 'statusComputes', 'statusEmits', 'shizukuPingBinder']),
      evidence: [tickerTickLoc, loc(pcFile, E.pushIfChangedLine)],
    });
  }
  {
    const a = sim(facts, 'preview_off_sink_sdk35');
    const b = sim(facts, 'old_off_sink');
    const pass = a.c.a11ySettingsSecureReads === 0 && a.c.a11ySettingsWrites === 0 && b.c.a11ySettingsSecureReads === 0 && b.c.a11ySettingsWrites === 0 && b.c.a11yRebinds === 0;
    add({
      id: 'NEG-G13', kind: 'guard', baselineExpected: 'PASS', status: pass ? 'PASS' : 'FAIL',
      title: '关闭时 A11yKeeper 不读/写无障碍设置、不触发回绑（即使持有监听）',
      expectation: 'a11ySettingsSecureReads=0、a11ySettingsWrites=0、a11yRebinds=0',
      observed: { preview: pick(a.c, ['a11ySettingsSecureReads', 'a11ySettingsWrites', 'a11yGrantedChecks']), old: pick(b.c, ['a11ySettingsSecureReads', 'a11ySettingsWrites', 'a11yRebinds']) },
      evidence: [loc(a11yKeeperFile, 44), loc(a11yKeeperFile, 48), loc(a11yKeeperFile, 68)],
    });
  }

  const mustFix = cases.filter((c) => c.kind === 'must-fix');
  const guards = cases.filter((c) => c.kind === 'guard');
  return {
    generatedAt: nowIso(),
    summary: {
      total: cases.length,
      mustFix: { total: mustFix.length, passed: mustFix.filter((c) => c.status === 'PASS').length, failed: mustFix.filter((c) => c.status === 'FAIL').length },
      guards: { total: guards.length, passed: guards.filter((c) => c.status === 'PASS').length, failed: guards.filter((c) => c.status === 'FAIL').length },
      baselineSignature: mustFix.every((c) => c.status === 'FAIL') && guards.every((c) => c.status === 'PASS') ? 'EXPECTED_RED_GREEN' : 'UNEXPECTED',
      fixedSignature: mustFix.every((c) => c.status === 'PASS') && guards.every((c) => c.status === 'PASS') ? 'ALL_GREEN' : 'NOT_FIXED',
    },
    cases,
  };
}

export { EXPECTED_CONSTANTS };
