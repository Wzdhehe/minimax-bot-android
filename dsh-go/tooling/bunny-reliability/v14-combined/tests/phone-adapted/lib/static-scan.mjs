// SPDX-License-Identifier: AGPL-3.0-only
// Static, source-derived scan of the phone idle path. It never edits the product tree.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  APP_PKG, DEFAULT_BASELINE, braceBlockAt, countMatches, existsFile, findLines, functionBlockAt,
  gitHead, lineOf, markerGuard, nowIso, readText,
} from './source.mjs';

export const FILES = {
  mainDart: 'dsh-go/app/lib/main.dart',
  appDart: 'dsh-go/app/lib/app.dart',
  mainActivity: APP_PKG + '/MainActivity.kt',
  phonePlugin: APP_PKG + '/phone/PhonePlugin.kt',
  phoneControl: APP_PKG + '/phone/PhoneControl.kt',
  phoneTicker: APP_PKG + '/phone/PhoneTicker.kt',
  phoneTasks: APP_PKG + '/phone/PhoneTasks.kt',
  phonePrompts: APP_PKG + '/phone/PhonePrompts.kt',
  phoneBridge: APP_PKG + '/phone/PhoneBridge.kt',
  phoneCore: APP_PKG + '/phone/PhoneCore.kt',
  serialWorker: APP_PKG + '/phone/SerialWorker.kt',
  notificationGate: APP_PKG + '/phone/NotificationGate.kt',
  restrictedSettings: APP_PKG + '/phone/RestrictedSettings.kt',
  a11yKeeper: APP_PKG + '/phone/a11y/A11yKeeper.kt',
  phoneA11yService: APP_PKG + '/phone/a11y/PhoneA11yService.kt',
  phoneContracts: APP_PKG + '/phone/PhoneContracts.kt',
  backgroundControl: APP_PKG + '/phone/background/BackgroundControl.kt',
  adbStarter: APP_PKG + '/phone/background/AdbStarter.kt',
  shizukuStarter: APP_PKG + '/phone/background/ShizukuStarter.kt',
  rootStarter: APP_PKG + '/phone/background/RootStarter.kt',
  secureGrant: APP_PKG + '/phone/background/SecureSettingsGrant.kt',
  phoneFlow: APP_PKG + '/bot/PhoneFlow.kt',
  bunnyPhoneHost: APP_PKG + '/bot/BunnyPhoneHost.kt',
  bunnyPhoneService: APP_PKG + '/bot/BunnyPhoneService.kt',
  botSettingsPlugin: APP_PKG + '/bot/BotSettingsPlugin.kt',
  bunnyHome: 'dsh-go/app/lib/bunny/bunny_home.dart',
  bunnyPhoneDart: 'dsh-go/app/lib/bunny/bunny_phone.dart',
  homeShell: 'dsh-go/app/lib/ui/shell/home_shell.dart',
  phoneStopWatcherDart: 'dsh-go/app/lib/ui/phone/phone_stop_watcher.dart',
  phoneStateDart: 'dsh-go/app/lib/state/phone_state.dart',
  phoneChannelDart: 'dsh-go/app/lib/phone/phone_channel.dart',
  plusPanelDart: 'dsh-go/app/lib/ui/chat/widgets/plus_panel.dart',
  mainManifest: 'dsh-go/app/android/app/src/main/AndroidManifest.xml',
  bunnyManifest: 'dsh-go/app/android/app/src/bunny/AndroidManifest.xml',
  debugManifest: 'dsh-go/app/android/app/src/debug/AndroidManifest.xml',
  buildGradle: 'dsh-go/app/android/app/build.gradle.kts',
  phoneUseJson: 'dsh-go/app/android/app/src/bunny/assets/bunny-plugins/phone-use.json',
  releasePy: 'dsh-go/tooling/bunny-arm64/release.py',
};

const TOKENS = {
  preview: /bunnyPreview|BUNNY_PREVIEW|bunny\.preview|isPreview|preview\b/,
  gate: /bunnyPreview|BUNNY_PREVIEW|isPreview|preview\b|switchedOn|isEnabled|enabled|installed|phoneUse|phone-use/,
  phoneUse: /BunnyPhoneHost|phoneUse|phone-use|installed|switchedOn|isEnabled|enabled\(\)|enabled\b/,
  off: /switchedOn|isEnabled|enabled|sinks|isEmpty|listener|active\b/,
  sink: /sinks\.isEmpty|sinks/,
};

function readAll(root) {
  const texts = {};
  for (const [k, rel] of Object.entries(FILES)) {
    try {
      texts[k] = readText(root, rel);
    } catch {
      texts[k] = '';
    }
  }
  return texts;
}

function componentNames(xml, tag) {
  const re = new RegExp('<' + tag + '\\b[^>]*?android:name="([^"]+)"', 'g');
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

function componentTag(xml, tag, suffix) {
  const re = new RegExp('<' + tag + '\\b[\\s\\S]*?android:name="[^"]*' + suffix.replace(/\./g, '\\.') + '"[\\s\\S]*?>', 'g');
  const m = re.exec(xml);
  return m ? m[0] : null;
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function scanProduct(root, opts = {}) {
  const t = readAll(root);
  const head = gitHead(root);
  const baseline = opts.baseline || DEFAULT_BASELINE;

  // ---- entry: MainActivity -> PhonePlugin -> PhoneControl ----
  const addLine = lineOf(t.mainActivity, 'engine.plugins.add(PhonePlugin())');
  const addBlock = addLine ? braceBlockAt(t.mainActivity, addLine) : null;
  const addGuard = addLine ? markerGuard(t.mainActivity, addLine, TOKENS.preview) : null;
  const addFnGuard = addLine ? (functionBlockAt(t.mainActivity, addLine)?.header || '') : '';
  const engineFnHasPreviewToken = /bunnyPreview|BUNNY_PREVIEW|bunny\.preview|preview\b/.test(
    t.mainActivity.split(/\r?\n/).slice((functionBlockAt(t.mainActivity, addLine || 1)?.start || 1) - 1,
      (functionBlockAt(t.mainActivity, addLine || 1)?.end || 1)).join('\n'),
  );
  const onAttachedLine = lineOf(t.phonePlugin, 'override fun onAttachedToEngine');
  const getLine = lineOf(t.phonePlugin, 'control = PhoneControl.get(appContext)');
  const getGuard = getLine ? markerGuard(t.phonePlugin, getLine, TOKENS.preview) : null;
  const onDetachedLine = lineOf(t.phonePlugin, 'override fun onDetachedFromEngine');
  const detachEnd = onDetachedLine ? (braceBlockAt(t.phonePlugin, onDetachedLine + 8)?.end || onDetachedLine + 12) : null;
  const pluginOnListenLine = lineOf(t.phonePlugin, 'override fun onListen');
  const pluginOnCancelLine = lineOf(t.phonePlugin, 'override fun onCancel');
  const tickerFieldLine = lineOf(t.phoneControl, 'dsh-phone-status');
  const scheduleLine = lineOf(t.phoneControl, 'scheduleWithFixedDelay({ tick() }, 2, 2, TimeUnit.SECONDS)');
  const initLine = lineOf(t.phoneControl, 'init {');
  const initBlock = initLine ? braceBlockAt(t.phoneControl, initLine) : null;
  const initText = initBlock ? t.phoneControl.split(/\r?\n/).slice(initBlock.start - 1, initBlock.end).join('\n') : '';
  const scheduleGuard = scheduleLine ? markerGuard(t.phoneControl, scheduleLine, TOKENS.gate) : null;
  const keepLine = lineOf(t.phoneControl, 'ticker.execute(::keep)');
  const keepGuard = keepLine ? markerGuard(t.phoneControl, keepLine, TOKENS.gate) : null;
  // V14 demand-scoped ticker (PhoneTicker.kt): only parsed when the new form exists.
  const phoneTickerForm = /class PhoneTicker\b/.test(t.phoneTicker) && /fun refresh\(\)/.test(t.phoneTicker) ? 'demand' : 'fixed-delay';
  const phoneTickerScheduleLine = lineOf(t.phoneTicker, 'schedule(2000L)');
  const phoneTickerTickLine = lineOf(t.phoneTicker, 'private fun tick(ticket: Long)');
  const phoneTickerScheduleMs = (() => {
    const m = /schedule\((\d+)L\)\s*\{\s*tick\(ticket\)/.exec(t.phoneTicker);
    return m ? Number(m[1]) : null;
  })();
  const demandNeededGate = /val watch = enabled && visible && observed/.test(t.phoneTicker) &&
    /val repair = enabled && recovering/.test(t.phoneTicker) &&
    /val needed = task \|\| watch \|\| repair/.test(t.phoneTicker);
  const scheduleCancelPolicy = /removeOnCancelPolicy = true/.test(t.phoneControl);
  const keepInInitGuarded = /if \(isEnabled\(\)\) ticker\.execute\(::keep\)/.test(initText);
  const tickLine = lineOf(t.phoneControl, 'private fun tick()');
  const tickBlock = tickLine ? braceBlockAt(t.phoneControl, tickLine) : null;
  const tickText = tickBlock ? t.phoneControl.split(/\r?\n/).slice(tickBlock.start - 1, tickBlock.end).join('\n') : '';
  const pushLine = lineOf(t.phoneControl, 'private fun pushIfChanged(force: Boolean)');
  const pushBlock = pushLine ? braceBlockAt(t.phoneControl, pushLine) : null;
  const pushText = pushBlock ? t.phoneControl.split(/\r?\n/).slice(pushBlock.start - 1, pushBlock.end).join('\n') : '';
  const linesOf = (text) => (text || '').split(/\r?\n/);
  const sliceText = (text, start, end) => linesOf(text).slice(start - 1, end).join('\n');
  const untilRe = (text, startLine, stopRe, maxLines = 24) => {
    if (!startLine) return '';
    const ls = linesOf(text);
    let end = startLine;
    for (let i = startLine; i < Math.min(ls.length, startLine - 1 + maxLines); i++) {
      if (i + 1 > startLine && stopRe.test(ls[i])) break;
      end = i + 1;
    }
    return ls.slice(startLine - 1, end).join('\n');
  };
  const blockAtLine = (text, line) => {
    const b = line ? braceBlockAt(text, line) : null;
    return b ? sliceText(text, b.start, b.end) : '';
  };
  const exprAtLine = (text, line) => (line ? (linesOf(text)[line - 1] || '') : '');
  const cnt = (text, re) => countMatches(text, re);
  const statusLine = lineOf(t.phoneControl, 'fun status(): Map<String, Any?> = linkedMapOf(');
  let statusText = '';
  if (statusLine) {
    const ls = linesOf(t.phoneControl);
    let end = statusLine;
    for (let i = statusLine; i < Math.min(ls.length, statusLine + 40); i++) {
      if (/^\s*private fun backgroundStatus\b/.test(ls[i]) || /^\s*\/\/ ──/.test(ls[i])) break;
      end = i + 1;
    }
    statusText = sliceText(t.phoneControl, statusLine, end);
  }
  const addSinkLine = lineOf(t.phoneControl, 'fun addSink(');
  const removeSinkLine = lineOf(t.phoneControl, 'fun removeSink(');
  const emitStatusLine = lineOf(t.phoneControl, 'fun emitStatus()');
  const setEnabledLine = lineOf(t.phoneControl, 'fun setEnabled(enabled: Boolean)');
  const onEngineStoppedLine = lineOf(t.phoneControl, 'fun onEngineStopped()');
  const onEngineReadyLine = lineOf(t.phoneControl, 'fun onEngineReady()');

  // ---- A11yKeeper ----
  const keeperCheckLine = lineOf(t.a11yKeeper, 'fun check(context: Context)');
  const keeperCheckBlock = keeperCheckLine ? braceBlockAt(t.a11yKeeper, keeperCheckLine) : null;
  const keeperCheckText = keeperCheckBlock ? t.a11yKeeper.split(/\r?\n/).slice(keeperCheckBlock.start - 1, keeperCheckBlock.end).join('\n') : '';
  const keeperReadLine = lineOf(t.a11yKeeper, 'private fun read(app: Context)');
  const keeperWriteLine = lineOf(t.a11yKeeper, 'private fun write(app: Context, list: String, enable: Boolean)');
  const keeperGrantedLine = lineOf(t.a11yKeeper, 'fun granted(context: Context)');

  // ---- threads / executors ----
  const executors = [];
  for (const key of ['phonePlugin', 'phoneControl', 'backgroundControl', 'phoneBridge', 'serialWorker', 'phoneCore', 'bunnyPhoneService', 'notificationGate', 'phonePrompts']) {
    const lines = t[key] ? t[key].split(/\r?\n/) : [];
    lines.forEach((l, i) => {
      if (/Executors\.new|newSingleThread|newFixedThreadPool|newCachedThreadPool|Thread\(/.test(l)) {
        const nameMatch = l.match(/Thread\(r,\s*"([^"]+)"/) || l.match(/Thread\(([^)]*)\)/);
        const names = [...l.matchAll(/"([a-z0-9$\-]*(?:phone|privileged|adb|a11y|keep)[a-z0-9$\-]*)"/gi)].map((m) => m[1]);
        executors.push({
          file: FILES[key], line: i + 1, threadNames: names,
          text: l.trim().slice(0, 200),
          executor: /Executors\.new/.test(l),
          lazy: /Executors\.newSingleThreadExecutor|Executors\.newCachedThreadPool|Executors\.newSingleThreadScheduledExecutor/.test(l),
        });
      }
    });
  }
  const shutdownLines = {
    phoneControlTicker: findLines(t.phoneControl, /ticker\.(shutdown|shutdownNow|cancel)/),
    phonePluginExecutors: findLines(t.phonePlugin, /(io|controlIo)\.(shutdown|shutdownNow)/),
    bunnyServiceMonitor: findLines(t.bunnyPhoneService, /monitor\.shutdownNow/),
  };

  // ---- timers & numeric constants ----
  const timer = (id, file, text, re, note) => {
    const m = re.exec(text);
    return m ? { id, file, line: lineOf(text, m[0]), literal: m[0].trim().slice(0, 180), note } : { id, file, missing: true, note };
  };
  const timers = [
    timer('tick2s', FILES.phoneControl, t.phoneControl, /scheduleWithFixedDelay\(\{ tick\(\) \}, 2, 2, TimeUnit\.SECONDS\)/, 'periodic 2 s; starts in init when PhoneControl is constructed'),
    timer('engineReady5s', FILES.phoneControl, t.phoneControl, /ticker\.schedule\(\{ checkReached\(\) \}, 5, TimeUnit\.SECONDS\)/, 'one-shot 5 s after engine ready'),
    timer('promptDeadline30s', FILES.phonePrompts, t.phonePrompts, /PromptContent\(request\.kind, request\.text, sessionId = request\.sessionId, host = request\.host\), 30_000,/, 'engine prompt deadline 30 000 ms'),
    timer('promptTick250ms', FILES.phonePrompts, t.phonePrompts, /main\.postDelayed\(this, minOf\(250, ticket\.remainingMs\)\.coerceAtLeast\(1\)\)/, 'UI poll every <=250 ms only while a prompt ticket is live'),
    timer('promptWait100ms', FILES.phonePrompts, t.phonePrompts, /main\.postDelayed\(wait, 100\)/, 'app prompt wait loop 100 ms while launching/presenting'),
    timer('gateAskTimeout', FILES.notificationGate, t.notificationGate, /latch\.await\(timeoutMs, TimeUnit\.MILLISECONDS\)/, 'blocking confirmation wait; timeoutMs clamped 5 000..120 000 by confirm()'),
    timer('gateTimeoutClamp', FILES.notificationGate, t.notificationGate, /timeoutMs = request\.timeoutMs\.coerceIn\(5_000, 120_000\)/, 'notification confirmation clamp'),
    timer('tasksIdle3m', FILES.phoneTasks, t.phoneTasks, /idleMs: Long = 3 \* 60_000L/, 'idle task expiry 180 000 ms, evaluated on the 2 s tick'),
    timer('tasksStopHold30s', FILES.phoneTasks, t.phoneTasks, /stopHoldMs: Long = 30_000L/, 'stop hold 30 000 ms'),
    timer('keeperUnbound10s', FILES.a11yKeeper, t.a11yKeeper, /const val UNBOUND_MS = 10_000L/, 'listed-but-unbound wait before REBIND'),
    timer('keeperStable60s', FILES.a11yKeeper, t.a11yKeeper, /const val STABLE_MS = 60_000L/, 'stable window resets backoff'),
    timer('keeperRebindGap1s', FILES.a11yKeeper, t.a11yKeeper, /const val REBIND_GAP_MS = 1_000L/, 'sleep between remove and re-add during REBIND'),
    timer('keeperFirstWait5s', FILES.a11yKeeper, t.a11yKeeper, /const val FIRST_WAIT_MS = 5_000L/, 'write backoff base 5 s -> 10 s -> ... max 10 min'),
    timer('keeperMaxWait10m', FILES.a11yKeeper, t.a11yKeeper, /const val MAX_WAIT_MS = 10 \* 60_000L/, 'write backoff cap'),
    timer('bunnyExpire60s', FILES.bunnyPhoneHost, t.bunnyPhoneHost, /main\.postDelayed\(\{ gate\.expire\(\) \},60_100\)/, 'one-shot 60 100 ms after an accepted phone=start command'),
  ];

  // ---- build / manifest ----
  const mainXml = t.mainManifest;
  const bunnyXml = t.bunnyManifest;
  const mainComponents = {
    activities: componentNames(mainXml, 'activity'),
    aliases: componentNames(mainXml, 'activity-alias'),
    services: componentNames(mainXml, 'service'),
    receivers: componentNames(mainXml, 'receiver'),
    providers: componentNames(mainXml, 'provider'),
  };
  const bunnyComponents = {
    activities: componentNames(bunnyXml, 'activity'),
    services: componentNames(bunnyXml, 'service'),
    receivers: componentNames(bunnyXml, 'receiver'),
  };
  const allBunnyNames = [...bunnyComponents.activities, ...bunnyComponents.services, ...bunnyComponents.receivers];
  const flatMainNames = [...mainComponents.activities, ...mainComponents.aliases, ...mainComponents.services, ...mainComponents.receivers, ...mainComponents.providers];
  const duplicatesWithMain = allBunnyNames.filter((n) => flatMainNames.includes(n));
  const phoneA11yDecls = [];
  for (const key of ['mainManifest', 'bunnyManifest', 'debugManifest']) {
    if (t[key] && /PhoneA11yService|phone\.a11y\.PhoneA11yService/.test(t[key])) phoneA11yDecls.push(FILES[key]);
  }
  const bunnyPhoneTag = componentTag(bunnyXml, 'service', '.bot.BunnyPhoneService');

  // ---- plugin cache / asset ----
  const phoneUse = parseJson(t.phoneUseJson);
  const bundledLine = lineOf(t.bunnyPhoneHost, 'private const val BUNDLED_VERSION =');
  const bundledMatch = t.bunnyPhoneHost.match(/BUNDLED_VERSION = "([^"]+)"/);
  const previewConstMatch = t.bunnyPhoneHost.match(/private const val PREVIEW = "([^"]+)"/);
  const phoneInstallLine = lineOf(t.bunnyPhoneHost, '"phoneInstall" ->');
  const phoneEnableLine = lineOf(t.bunnyPhoneHost, '"phoneEnable" ->');

  // ---- phone status / per-status() cost (source-derived arithmetic over extracted bodies) ----
  const statusInvoke = {
    isEnabled: cnt(statusText, /\bisEnabled\(\)/g),
    a11yEnabled: cnt(statusText, /a11yEnabledInSettings\(\)/g),
    notificationsDirect: cnt(statusText, /nm\.areNotificationsEnabled\(\)/g),
    confirmAvailable: cnt(statusText, /notificationGate\.available\(\)/g),
    backgroundStatus: cnt(statusText, /backgroundStatus\(\)/g),
    keeperStatus: cnt(statusText, /keeperStatus\(\)/g),
    tasksSnapshot: cnt(statusText, /tasks\.snapshot\(\)/g),
    sideloaded: cnt(statusText, /sideloaded\(\)/g),
    restricted: cnt(statusText, /RestrictedSettings\.read\(/g),
  };
  const isEnabledFn = untilRe(t.phoneControl, lineOf(t.phoneControl, 'fun isEnabled(): Boolean = switchedOn(app)'), /^\s*$/, 3);
  const keeperStatusText = blockAtLine(t.phoneControl, lineOf(t.phoneControl, 'private fun keeperStatus()'));
  const backgroundStatusText = untilRe(t.phoneControl, lineOf(t.phoneControl, 'private fun backgroundStatus()'), /^\s*\/\*\*/, 8);
  const sideloadedText = blockAtLine(t.phoneControl, lineOf(t.phoneControl, 'private fun sideloaded()'));
  const a11yIsEnabledText = blockAtLine(t.phoneA11yService, lineOf(t.phoneA11yService, 'fun isEnabled(context: Context): Boolean {'));
  const keeperGrantedText = untilRe(t.a11yKeeper, keeperGrantedLine, /^\s*$/, 3);
  // BackgroundControl.status() and grantPath()
  const bgStatusText = blockAtLine(t.backgroundControl, lineOf(t.backgroundControl, 'fun status(): Map<String, Any?> {'));
  const readinessText = blockAtLine(t.backgroundControl, lineOf(t.backgroundControl, 'private fun readiness(): String? = when {'));
  const grantPathText = untilRe(t.backgroundControl, lineOf(t.backgroundControl, 'fun grantPath(granted: Boolean): String ='), /^\s*fun |^\s*\/\*\*/, 4);
  const secGrantText = untilRe(t.backgroundControl, lineOf(t.backgroundControl, 'private fun secureSettingsGranted(): Boolean ='), /^\s*$/, 3);
  const bgStatusCall = {
    shizukuStatus: cnt(bgStatusText, /shizuku\.status\(\)/g),
    adbStatus: cnt(bgStatusText, /adb\.status\(\)/g),
    rootStatus: cnt(bgStatusText, /root\.status\(\)/g),
    secureSettingsGranted: cnt(bgStatusText, /secureSettingsGranted\(\)/g),
    readiness: cnt(bgStatusText, /readiness\(\)/g),
  };
  const grantPathCall = {
    shizukuStatus: cnt(grantPathText, /shizuku\.status\(\)/g),
    adbStatus: cnt(grantPathText, /adb\.status\(\)/g),
    earlyReturnWhenGranted: /if \(granted\) SecureSettingsGrant\.GRANTED else/.test(grantPathText),
  };
  const keeperCall = {
    granted: cnt(keeperStatusText, /A11yKeeper\.granted\(/g),
    grantPath: cnt(keeperStatusText, /background\.grantPath\(/g),
  };
  // ShizukuStarter.status() = fromFacts(appInstalled(), Sui.isSui(), running(), granted())
  const shizukuStatusText = exprAtLine(t.shizukuStarter, lineOf(t.shizukuStarter, 'fun status(): ShizukuStatus'));
  const shizukuGrantedText = blockAtLine(t.shizukuStarter, lineOf(t.shizukuStarter, 'fun granted(): Boolean = runCatching {'));
  const shizukuInstalledText = untilRe(t.shizukuStarter, lineOf(t.shizukuStarter, 'private fun appInstalled(): Boolean ='), /^\s*$/, 3);
  const shizukuGrantInvocations = cnt(shizukuStatusText, /granted\(\)/g);
  const shizukuPerStatus = {
    getApplicationInfo: /getApplicationInfo\(/.test(shizukuInstalledText) ? cnt(shizukuStatusText, /appInstalled\(\)/g) : 0,
    pingBinder: cnt(shizukuStatusText, /running\(\)/g) + cnt(shizukuGrantedText, /running\(\)/g) * shizukuGrantInvocations,
    checkSelfPermission: cnt(shizukuGrantedText, /checkSelfPermission\(/g) * shizukuGrantInvocations,
    suiStaticReads: cnt(shizukuStatusText, /Sui\.isSui\(\)/g),
  };
  // AdbStarter.status() = AdbStatus(wirelessDebugging(), pairedFlag.exists(), channel?.alive())
  const adbStatusText = exprAtLine(t.adbStarter, lineOf(t.adbStarter, 'fun status(): AdbStatus'));
  const adbWirelessText = blockAtLine(t.adbStarter, lineOf(t.adbStarter, 'private fun wirelessDebugging(): Boolean? = runCatching {'));
  const adbPerStatus = {
    wirelessInvocations: cnt(adbStatusText, /wirelessDebugging\(\)/g),
    globalReadsSdkLt36: /Settings\.Global\.getInt\([^)]*"adb_wifi_enabled"/.test(adbWirelessText) ? 1 : 0,
    hiddenFromSdk36: /Build\.VERSION\.SDK_INT >= 36/.test(adbWirelessText),
    fileExists: cnt(adbStatusText, /pairedFlag\.exists\(\)/g),
  };
  // RootStarter.status() is synchronized in-memory (state.status()).
  const rootStatusText = blockAtLine(t.rootStarter, lineOf(t.rootStarter, 'fun status(): RootStatus = synchronized(guard) {'));
  const rootPerStatus = {
    externalCalls: cnt(rootStatusText, /ProcessBuilder|Runtime\.getRuntime|\.exec\(|RootProcess\.launch|\bsu\b/g),
    inMemoryReads: /state\.status\(\)/.test(rootStatusText) ? 1 : 0,
  };
  // NotificationGate.available()
  const gateAvailableText = blockAtLine(t.notificationGate, lineOf(t.notificationGate, 'fun available(): Boolean = runCatching {'));
  const gateChannelText = blockAtLine(t.notificationGate, lineOf(t.notificationGate, 'private fun channelAvailable(channel: String, minimum: Int): Boolean {'));
  const gateEnsureText = blockAtLine(t.notificationGate, lineOf(t.notificationGate, 'private fun ensureChannel() {'));
  const gatePerStatus = {
    ensureChannelCalls: cnt(gateAvailableText, /ensureChannel\(\)/g),
    channelAvailableCalls: cnt(gateAvailableText, /channelAvailable\(/g),
    notificationsInChannelAvailable: cnt(gateChannelText, /nm\.areNotificationsEnabled\(\)/g),
    getNotificationChannel: cnt(gateChannelText, /nm\.getNotificationChannel\(/g),
    getChannelGroupConditional: cnt(gateChannelText, /nm\.getNotificationChannelGroup\(/g),
    createNotificationChannelInEnsure: cnt(gateEnsureText, /nm\.createNotificationChannel\(/g),
  };
  const restrictedText = blockAtLine(t.restrictedSettings, lineOf(t.restrictedSettings, 'fun read(context: Context): String? {'));
  const restrictedPerStatus = {
    sdk33Gate: /Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.TIRAMISU\) return CLEAR/.test(restrictedText),
    appOps: cnt(restrictedText, /unsafeCheckOpRawNoThrow\(/g),
    installSource: cnt(restrictedText, /getInstallSourceInfo\(/g),
  };
  const sideloadedPerStatus = {
    sdk30Gate: /Build\.VERSION\.SDK_INT >= 30/.test(sideloadedText),
    installSource: cnt(sideloadedText, /getInstallSourceInfo\(/g),
    installerPackage: cnt(sideloadedText, /getInstallerPackageName\(/g),
  };
  const shizukuStatusCalls = bgStatusCall.shizukuStatus + (keeperCall.grantPath ? grantPathCall.shizukuStatus : 0);
  const adbStatusCalls = bgStatusCall.adbStatus + (keeperCall.grantPath ? grantPathCall.adbStatus : 0);
  // Note: when WRITE_SECURE_SETTINGS is granted, keeperStatus.grantPath returns early (no second shizuku/adb status).
  const statusCallsPerCompute = {
    sharedPrefs: statusInvoke.isEnabled * (/switchedOn\(app\)/.test(isEnabledFn) ? 1 : 0),
    settingsSecure: statusInvoke.a11yEnabled * cnt(a11yIsEnabledText, /Settings\.Secure\.getString\(/g),
    settingsGlobalSdkLt36: adbStatusCalls * adbPerStatus.wirelessInvocations * adbPerStatus.globalReadsSdkLt36,
    pingBinder: shizukuStatusCalls * shizukuPerStatus.pingBinder,
    checkSelfPermission: bgStatusCall.secureSettingsGranted * cnt(secGrantText, /checkSelfPermission\(/g) +
      shizukuStatusCalls * shizukuPerStatus.checkSelfPermission +
      keeperCall.granted * cnt(keeperGrantedText, /checkSelfPermission\(/g),
    getApplicationInfo: shizukuStatusCalls * shizukuPerStatus.getApplicationInfo,
    fileExists: adbStatusCalls * adbPerStatus.fileExists,
    appOpsSdk33: statusInvoke.restricted * restrictedPerStatus.appOps,
    installSourceSdk33: statusInvoke.sideloaded * sideloadedPerStatus.installSource + statusInvoke.restricted * restrictedPerStatus.installSource,
    installSourceSdk30to32: statusInvoke.sideloaded * sideloadedPerStatus.installSource,
    areNotificationsEnabled: statusInvoke.notificationsDirect + statusInvoke.confirmAvailable * gatePerStatus.channelAvailableCalls * gatePerStatus.notificationsInChannelAvailable,
    createNotificationChannelSdk26: statusInvoke.confirmAvailable * gatePerStatus.ensureChannelCalls * gatePerStatus.createNotificationChannelInEnsure,
    getNotificationChannelSdk26: statusInvoke.confirmAvailable * gatePerStatus.channelAvailableCalls * gatePerStatus.getNotificationChannel,
    rootStatusRead: bgStatusCall.rootStatus * rootPerStatus.inMemoryReads,
    rootExternalCalls: bgStatusCall.rootStatus * rootPerStatus.externalCalls,
    tasksSnapshot: statusInvoke.tasksSnapshot,
    channelGroupReadsConditional: statusInvoke.confirmAvailable * gatePerStatus.channelAvailableCalls * gatePerStatus.getChannelGroupConditional,
    readinessConditional: {
      configuredModeBranches: readinessText.length > 0,
      shizukuReason: /shizuku\.reason\(\)/.test(readinessText),
      adbReason: /adb\.reason\(\)/.test(readinessText),
      rootReason: /rootReason\(\)/.test(readinessText),
      note: 'Default saved background mode is off (early return). A saved shizuku/sui/root/adb mode adds readiness probes inside background.status().',
    },
    invokeCounts: statusInvoke,
    inner: {
      bgStatusCall, grantPathCall, keeperCall, shizukuPerStatus, adbPerStatus, rootPerStatus,
      gatePerStatus, restrictedPerStatus, sideloadedPerStatus, adbStatusCalls, shizukuStatusCalls,
      secureSettingsGrantedChecks: bgStatusCall.secureSettingsGranted * cnt(secGrantText, /checkSelfPermission\(/g),
      keeperGrantedChecks: keeperCall.granted * cnt(keeperGrantedText, /checkSelfPermission\(/g),
    },
    assumptions: 'One PhoneControl.status() compute, SDK 35, saved background mode off, WRITE_SECURE_SETTINGS not granted, notification permission granted, confirmation channel created without a group. Source-derived call-site counts only; not an Android runtime measurement.',
  };
  const cost = {
    statusFnFound: !!statusLine,
    rawFileOccurrences: {
      a11yEnabledInSettings: countMatches(t.phoneControl, /a11yEnabledInSettings\(\)/g),
      nmAreNotificationsEnabled: countMatches(t.phoneControl, /nm\.areNotificationsEnabled\(\)/g),
      notificationGateAvailable: countMatches(t.phoneControl, /notificationGate\.available\(\)/g),
      restrictedRead: countMatches(t.phoneControl, /RestrictedSettings\.read\(/g),
      sideloaded: countMatches(t.phoneControl, /sideloaded\(\)/g),
      backgroundStatus: countMatches(t.phoneControl, /background\.status\(\)/g),
      grantPath: countMatches(t.phoneControl, /background\.grantPath\(/g),
    },
    note: 'rawFileOccurrences counts text hits in the whole file (not per status() compute); use statusCallsPerCompute for per-compute arithmetic.',
  };

  // ---- Flutter wiring ----
  const bunnyUsesLegacyPhoneProvider = /phoneProvider|PhoneControlScreen|PhoneStopWatcher|phone_stop_watcher/.test(t.bunnyHome);
  const bunnyHomeImportsLegacy = /phone_state\.dart|phone_provider|plus_panel|chat_screen\.dart/.test(t.bunnyHome);
  const homeShellHasWatcher = /PhoneStopWatcher\(/.test(t.homeShell);
  const bunnyHomeUsesBunnyPhone = /bunny_phone\.dart/.test(t.bunnyHome) && /class BunnyPhone\b|BunnyPhone\./.test(t.bunnyPhoneDart);

  // ---- derived behavior (consumed by the tick model) ----
  const tickScheduleUnconditional = !!scheduleLine && !(scheduleGuard?.guarded);
  const tickerExecuteKeepInInit = !!keepLine && initText.includes('ticker.execute(::keep)') && !(keepGuard?.guarded);
  const phoneControlGetUnconditional = !!getLine && !(getGuard?.guarded);
  const phonePluginAddUnconditional = !!addLine && !(addGuard?.guarded) && !engineFnHasPreviewToken;
  const tickStatusWhenSinkUnconditional = !!tickLine && /pushIfChanged\(force = false\)/.test(tickText) &&
    /sinks\.isEmpty\(\)\) return/.test(pushText) && /status\(\)/.test(pushText) &&
    !/isEnabled\(\)|switchedOn|enabled\(\)|preview/.test(tickText + pushText);
  const keeperReadGuarded = /val list = if \(granted\) read\(app\) else null/.test(keeperCheckText) &&
    /granted = on && !connected && granted\(app\)/.test(keeperCheckText);
  const tickerStoppedOnDisable = /ticker\.(shutdown|shutdownNow)/.test(t.phoneControl) || /fun setEnabled[\s\S]*?ticker\.(shutdown|shutdownNow)/.test(t.phoneControl);
  const tickerStoppedOnDetach = /ticker\.(shutdown|shutdownNow)/.test(t.phonePlugin) || /override fun onDetachedFromEngine[\s\S]*?PhoneControl[\.\w]*\.(stop|shutdown|cancel)/.test(t.phonePlugin);
  const tickerStoppedOnEngineStop = /fun onEngineStopped\(\)[\s\S]*?ticker\.(shutdown|shutdownNow)/.test(t.phoneControl);
  const addSinkForcePush = /fun addSink[\s\S]*?ticker\.execute \{ pushIfChanged\(force = true\) \}/.test(t.phoneControl);
  const removeSinkNoPush = /fun removeSink\([^)]*\)\s*\{\s*sinks -= sink\s*\}/.test(t.phoneControl);
  const setEnabledText = blockAtLine(t.phoneControl, setEnabledLine);
  const enableRestartsTicker = /scheduleWithFixedDelay|scheduleAtFixedRate|restartTicker|startTicker|resumeTicker|ticker\.schedule\(/.test(setEnabledText);
  const addSinkText = blockAtLine(t.phoneControl, addSinkLine);
  const addSinkInitialPush = /pushIfChanged|emitStatus/.test(addSinkText);
  const setEnabledStopsTaskAndBridge = /tasks\.stop\(/.test(setEnabledText) && /stopBridge\(\)/.test(setEnabledText) && /emitStatus\(\)/.test(setEnabledText);
  const pluginOnListenText = blockAtLine(t.phonePlugin, pluginOnListenLine);
  const pluginAddsSinkOnListen = /addSink\(/.test(pluginOnListenText);
  const pluginOnCancelText = blockAtLine(t.phonePlugin, pluginOnCancelLine);
  const pluginRemovesSinkOnCancel = /removeSink\(/.test(pluginOnCancelText);
  const pluginRegistersChannels = /"dsh\/phone"/.test(t.phonePlugin) && /"dsh\/phone\/events"/.test(t.phonePlugin);
  const phonePluginDetachText = blockAtLine(t.phonePlugin, onDetachedLine);
  const detachRemovesSink = /removeSink\(/.test(phonePluginDetachText);
  const keeperCheckText2 = keeperCheckText;
  const keeperWriteOnlyGuarded = keeperReadGuarded && /fun write\(app: Context, list: String, enable: Boolean\)/.test(t.a11yKeeper) && keeperWriteLine != null;
  const promptDeadlineIntact = /PromptContent\(request\.kind, request\.text, sessionId = request\.sessionId, host = request\.host\), 30_000,/.test(t.phonePrompts);
  const promptPollIntact = /main\.postDelayed\(this, minOf\(250, ticket\.remainingMs\)\.coerceAtLeast\(1\)\)/.test(t.phonePrompts);
  const gateClampIntact = /timeoutMs = request\.timeoutMs\.coerceIn\(5_000, 120_000\)/.test(t.notificationGate);
  const powerApiNames = ['setExactAndAllowWhileIdle', 'isPowerSaveMode', 'ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'JobScheduler', 'JobService', 'WorkManager', 'AlarmManager'];
  const powerApiScan = [];
  for (const key of ['phoneControl', 'phonePlugin', 'phoneTasks', 'phonePrompts', 'phoneBridge', 'a11yKeeper', 'backgroundControl', 'adbStarter', 'shizukuStarter', 'rootStarter', 'bunnyPhoneHost', 'phoneFlow', 'bunnyPhoneService']) {
    const hit = powerApiNames.filter((n) => (t[key] || '').includes(n));
    if (hit.length) powerApiScan.push({ file: FILES[key], hits: hit });
  }
  const bunnyHostHasPeriodic = /scheduleAtFixedRate|scheduleWithFixedDelay|postDelayed\([^,]+, *2[,_]?0*0\b/.test(t.bunnyPhoneHost + t.phoneFlow + t.bunnyPhoneService);
  const buildWiring = /assets\.srcDir\("src\/bunny\/assets"\)/.test(t.buildGradle) && /manifest\.srcFile\("src\/bunny\/AndroidManifest\.xml"\)/.test(t.buildGradle) &&
    /applicationId = if \(bunnyPreview\) "io\.github\.ccch1mneyyy\.dsh_app\.bunny\.preview"/.test(t.buildGradle);
  const mainEntryPreview = /bool\.fromEnvironment\('BUNNY_PREVIEW'\) \? BunnyHome\(\) : BotEntry\(\)/.test(t.mainDart);
  const gh = {};
  void gh;

  const constRules = {
    tickMs: [/scheduleWithFixedDelay\([^;]*?(\d+),\s*(\d+),\s*TimeUnit\.SECONDS\)/, t.phoneControl, (m) => Number(m[2]) * 1000, 2000],
    engineReadyMs: [/ticker\.schedule\(\{ checkReached\(\) \}, (\d+), TimeUnit\.SECONDS\)/, t.phoneControl, (m) => Number(m[1]) * 1000, 5000],
    idleMs: [/idleMs: Long = (\d+) \* 60_000L/, t.phoneTasks, (m) => Number(m[1]) * 60000, 180000],
    stopHoldMs: [/stopHoldMs: Long = (\d+)_000L/, t.phoneTasks, (m) => Number(m[1]) * 1000, 30000],
    promptDeadlineMs: [/sessionId = request\.sessionId, host = request\.host\), (\d+)_000,/, t.phonePrompts, (m) => Number(m[1]) * 1000, 30000],
    promptTickMs: [/main\.postDelayed\(this, minOf\((\d+), ticket\.remainingMs\)/, t.phonePrompts, (m) => Number(m[1]), 250],
    theNotificationClampMinMs: [/coerceIn\((\d+)_000, (\d+)_000\)/, t.notificationGate, (m) => Number(m[1]) * 1000, 5000],
    theNotificationClampMaxMs: [/coerceIn\((\d+)_000, (\d+)_000\)/, t.notificationGate, (m) => Number(m[2]) * 1000, 120000],
    bunnyExpireMs: [/gate\.expire\(\) \},(\d+_\d+)\)/, t.bunnyPhoneHost, (m) => Number(String(m[1]).replace(/_/g, '')), 60100],
    keeperRebindGapMs: [/const val REBIND_GAP_MS = (\d+_\d+)L/, t.a11yKeeper, (m) => Number(String(m[1]).replace(/_/g, '')), 1000],
    keeperUnboundMs: [/const val UNBOUND_MS = (\d+_\d+)L/, t.a11yKeeper, (m) => Number(String(m[1]).replace(/_/g, '')), 10000],
    keeperStableMs: [/const val STABLE_MS = (\d+_\d+)L/, t.a11yKeeper, (m) => Number(String(m[1]).replace(/_/g, '')), 60000],
    keeperFirstWaitMs: [/const val FIRST_WAIT_MS = (\d+_\d+)L/, t.a11yKeeper, (m) => Number(String(m[1]).replace(/_/g, '')), 5000],
    keeperMaxWaitMs: [/const val MAX_WAIT_MS = (\d+) \* 60_000L/, t.a11yKeeper, (m) => Number(m[1]) * 60000, 600000],
  };
  const constantsParsed = {};
  const constantsMatched = {};
  for (const [k, [re, text, conv, fallback]] of Object.entries(constRules)) {
    // Adapted for V14: PhoneTicker.schedule(2000L) carries the 2 s cadence.
    if (k === 'tickMs' && phoneTickerForm === 'demand') {
      constantsParsed[k] = phoneTickerScheduleMs ?? fallback;
      constantsMatched[k] = phoneTickerScheduleMs !== null;
      continue;
    }
    const m = re.exec(text || '');
    constantsParsed[k] = m ? conv(m) : fallback;
    constantsMatched[k] = !!m;
  }

  const addGated = !!addLine && (!!addGuard?.guarded || engineFnHasPreviewToken);
  const getGated = !!getLine && !!getGuard?.guarded;
  const guardText = [addGuard?.reasons?.join(' ') || '', engineFnHasPreviewToken ? 'function-preview-token' : '', getGuard?.reasons?.join(' ') || ''].join(' ');
  const guardIsPreviewSpecific = /bunnyPreview|BUNNY_PREVIEW|isPreview|bunny\.preview|preview/i.test(guardText);
  const guardIsSwitchSpecific = /switchedOn|installed|enabled|phoneUse/i.test(guardText);
  let previewConstructOff = true, oldConstructOff = true, previewConstructOn = true, oldConstructOn = true;
  if (addGated || getGated) {
    if (guardIsPreviewSpecific) {
      previewConstructOff = false; oldConstructOff = true;
    } else {
      previewConstructOff = false; oldConstructOff = false;
    }
    previewConstructOn = true; oldConstructOn = true;
  }
  const tickRunsWhenOn = !!scheduleLine && (tickScheduleUnconditional || !!scheduleGuard?.guarded || enableRestartsTicker || previewConstructOn || oldConstructOn);

  const behavior = {
    phoneTickerForm,
    phoneTickerScheduleMs,
    demandNeededGate,
    scheduleCancelPolicy,
    keepInInitGuarded,
    tickScheduleUnconditional,
    tickerExecuteKeepInInit,
    phoneControlGetUnconditional,
    phonePluginAddUnconditional,
    phonePluginGatedForPreview: !phonePluginAddUnconditional,
    tickStatusWhenSinkUnconditional,
    keeperReadGuarded,
    threadCreatedAtInitWhenOff: tickScheduleUnconditional && tickerExecuteKeepInInit,
    tickerStoppedOnDisable,
    tickerStoppedOnDetach,
    tickerStoppedOnEngineStop,
    addSinkForcePush,
    removeSinkGuardsStatus: removeSinkNoPush,
    enableRestartsTicker,
    addSinkInitialPush,
    setEnabledStopsTaskAndBridge,
    pluginAddsSinkOnListen,
    pluginRemovesSinkOnCancel,
    pluginRegistersChannels,
    detachRemovesSink,
    keeperWriteOnlyGuarded,
    promptDeadlineIntact,
    promptPollIntact,
    gateClampIntact,
    powerApiHits: powerApiScan,
    bunnyHostHasPeriodicTimer: bunnyHostHasPeriodic,
    buildWiring,
    mainEntryPreview,
    tickRunsWhenOn,
    statusCallsPerCompute,
    entryGate: {
      addGated, getGated, guardIsPreviewSpecific, guardIsSwitchSpecific, guardText,
      previewConstructOff, oldConstructOff, previewConstructOn, oldConstructOn,
    },
    previewConstructOff, oldConstructOff, previewConstructOn, oldConstructOn,
    previewDefaultOffTickActive: previewConstructOff && tickScheduleUnconditional,
    oldSwitchOffTickActive: oldConstructOff && tickScheduleUnconditional,
    constants: constantsParsed,
    constantsMatched: constantsMatched,
  };

  return {
    meta: {
      tool: 'v14-phone static-scan', generatedAt: nowIso(), productRoot: root, head,
      baseline, baselineMatches: head === baseline,
      files: Object.fromEntries(Object.entries(FILES).map(([k, v]) => [k, { path: v, present: existsFile(root, v) }])),
    },
    entry: {
      mainDartBunnyPreviewLine: lineOf(t.mainDart, "bool.fromEnvironment('BUNNY_PREVIEW')"),
      mainDartEntryLine: lineOf(t.mainDart, 'BunnyHome() : BotEntry()'),
      appDartBunnyFlagLine: lineOf(t.appDart, "static const bunny = bool.fromEnvironment('BUNNY_PREVIEW')"),
      mainActivityFile: FILES.mainActivity,
      provideFlutterEngineLine: lineOf(t.mainActivity, 'override fun provideFlutterEngine'),
      phonePluginAddLine: addLine,
      phonePluginAddBlockStart: addBlock?.start ?? null,
      phonePluginAddGuard: addGuard,
      provideFlutterEngineHasPreviewToken: engineFnHasPreviewToken,
      phonePluginFile: FILES.phonePlugin,
      onAttachedToEngineLine: onAttachedLine,
      phoneControlGetLine: getLine,
      phoneControlGetGuard: getGuard,
      onDetachedFromEngineLine: onDetachedLine,
      onDetachedFromEngineEnd: detachEnd,
      onListenLine: pluginOnListenLine,
      onCancelLine: pluginOnCancelLine,
      tickerFieldLine,
      phoneTickerFile: FILES.phoneTicker,
      phoneTickerScheduleLine,
      phoneTickerTickLine,
      scheduleWithFixedDelayLine: scheduleLine,
      scheduleGuard,
      initLine,
      initKeepLine: keepLine,
      tickerExecuteKeepGuard: keepGuard,
      tickLine,
      pushIfChangedLine: pushLine,
      statusLine,
      addSinkLine,
      removeSinkLine,
      emitStatusLine,
      setEnabledLine,
      onEngineStoppedLine,
      onEngineReadyLine,
      gating: {
        addGuardTokens: addGuard?.reasons || [],
        getGuardTokens: getGuard?.reasons || [],
        scheduleGuardTokens: scheduleGuard?.reasons || [],
        keepGuardTokens: keepGuard?.reasons || [],
      },
    },
    tick: {
      tickBody: tickText.trim(),
      pushIfChangedBodyStart: pushLine,
      pushBody: pushText.trim(),
      sinkGuardInPush: /if \(sinks\.isEmpty\(\)\) return/.test(pushText),
      sinkGuardInEmit: /fun emitStatus\(\) \{\s*if \(sinks\.isEmpty\(\)\) return/.test(t.phoneControl),
      tickCalls: {
        expireIdle: /tasks\.expireIdle\(\)/.test(tickText),
        a11yKeeperCheck: /A11yKeeper\.check\(app\)/.test(tickText),
        pushIfChanged: /pushIfChanged\(force = false\)/.test(tickText),
      },
      statusText: statusText.trim(),
      cost,
      statusCallsPerCompute,
      adbReadsSettingsGlobal: adbStatusCalls > 0 && adbPerStatus.globalReadsSdkLt36 > 0,
      shizukuPings: shizukuStatusCalls * shizukuPerStatus.pingBinder,
      ensureChannelCreates: gatePerStatus.createNotificationChannelInEnsure > 0,
    },
    a11y: {
      keeperFile: FILES.a11yKeeper,
      checkLine: keeperCheckLine,
      grantedLine: keeperGrantedLine,
      readLine: keeperReadLine,
      writeLine: keeperWriteLine,
      keeperCheckBody: keeperCheckText.trim().slice(0, 2000),
      readGuardedByGranted: keeperReadGuarded,
      phoneA11yServiceDecls: phoneA11yDecls,
      oldServiceDeclared: phoneA11yDecls.length > 0,
    },
    timers,
    threads: { executors, shutdownLines },
    build: {
      gradleFile: FILES.buildGradle,
      bunnyPreviewLine: lineOf(t.buildGradle, 'val bunnyPreview = bunnyDefines'),
      applicationIdLine: lineOf(t.buildGradle, 'applicationId = if (bunnyPreview)'),
      debugManifestOverrideLine: lineOf(t.buildGradle, 'manifest.srcFile("src/bunny/AndroidManifest.xml")'),
      debugResLine: lineOf(t.buildGradle, 'res.srcDir("src/bunny/res")'),
      debugAssetsLine: lineOf(t.buildGradle, 'assets.srcDir("src/bunny/assets")'),
      arm64AssetsLine: lineOf(t.buildGradle, 'assets.srcDir(File(mobileProducts, "arm64-v8a/assets"))'),
      singleArm64Line: lineOf(t.buildGradle, 'bunnySingleArm64'),
      releasePyFile: FILES.releasePy,
      releasePhoneGate: findLines(t.releasePy, /BunnyPhoneService|phone_not_opt_in/).map((x) => ({ line: x.line, text: x.text })),
      releaseForbiddenPermissions: findLines(t.releasePy, /forbidden/).map((x) => ({ line: x.line, text: x.text })),
    },
    manifests: {
      mainFile: FILES.mainManifest,
      bunnyFile: FILES.bunnyManifest,
      debugFile: FILES.debugManifest,
      mainComponents,
      bunnyComponents,
      bunnyOverlapsWithMain: duplicatesWithMain,
      bunnyHasInternet: /android\.permission\.INTERNET/.test(bunnyXml),
      mainRemovesWriteSecureSettings: /WRITE_SECURE_SETTINGS"\s+tools:node="remove"/.test(mainXml),
      bunnyPhoneServicePresent: !!bunnyPhoneTag,
      bunnyPhoneServiceEnabledFalse: /android:enabled="false"/.test(bunnyPhoneTag || ''),
      bunnyPhoneServicePermission: /BIND_ACCESSIBILITY_SERVICE/.test(bunnyPhoneTag || ''),
      bunnyPhoneServiceLine: lineOf(bunnyXml, '.bot.BunnyPhoneService'),
      mainPhoneA11yDeclared: mainComponents.services.concat(mainComponents.activities).some((n) => /PhoneA11yService/.test(n)),
    },
    plugin: {
      file: FILES.phoneUseJson,
      asset: phoneUse,
      bundledVersionLine: bundledLine,
      bundledVersion: bundledMatch ? bundledMatch[1] : null,
      previewPackage: previewConstMatch ? previewConstMatch[1] : null,
      versionMatches: !!phoneUse && phoneUse.version === (bundledMatch ? bundledMatch[1] : null),
      installLine: phoneInstallLine,
      enableLine: phoneEnableLine,
      installRequiresNoInstalled: /require\(!storage\.contains\("installed"\)\)/.test(t.bunnyPhoneHost),
      enableRequiresInstalled: /"phoneEnable" -> \{ require\(storage\.contains\("installed"\)\); switch\(args\["on"\] as Boolean\) \}/.test(t.bunnyPhoneHost),
      enabledRequiresPreviewInstalledEnabled: /c\.packageName == PREVIEW && prefs\(c\)\.getBoolean\("enabled",false\) &&\s*prefs\(c\)\.contains\("installed"\)/.test(t.bunnyPhoneHost),
      settingsRequirePreview: /require\(c\.packageName == PREVIEW\)/.test(t.bunnyPhoneHost),
      validationRequiresFields: /manifest\.getString\("version"\) == BUNDLED_VERSION/.test(t.bunnyPhoneHost) && /phone-use/.test(t.bunnyPhoneHost),
      assetOnlyBunnyPath: existsFile(root, FILES.phoneUseJson),
    },
    flutter: {
      mainEntryBunnyPreview: lineOf(t.mainDart, "bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry()"),
      homeShellHasStopWatcher: homeShellHasWatcher,
      homeShellStopWatcherLine: lineOf(t.homeShell, 'PhoneStopWatcher('),
      stopWatcherLine: lineOf(t.phoneStopWatcherDart, 'class PhoneStopWatcher'),
      stopWatcherWatches: {
        phoneStopWatcherProvider: lineOf(t.phoneStopWatcherDart, 'ref.watch(phoneStopWatcherProvider)'),
        phoneTurnEndProvider: lineOf(t.phoneStopWatcherDart, 'ref.watch(phoneTurnEndProvider)'),
        phoneConfirmPendingProvider: lineOf(t.phoneStopWatcherDart, 'ref.watch(phoneConfirmPendingProvider)'),
      },
      phoneControllerBuildRefreshLine: lineOf(t.phoneStateDart, 'unawaited(refresh());'),
      phoneStatusListenLine: lineOf(t.phoneStateDart, '_sub ??= _channel.statusChanges.listen(_apply'),
      phoneProviderLine: lineOf(t.phoneStateDart, 'final phoneProvider = NotifierProvider'),
      bunnyHomeUsesLegacyPhoneProvider: bunnyUsesLegacyPhoneProvider,
      bunnyHomeImportsLegacy: bunnyHomeImportsLegacy,
      bunnyHomeUsesBunnyPhone,
      plusPanelPhoneProviderLine: lineOf(t.plusPanelDart, 'phoneProvider.select((s) => s.status.enabled)'),
    },
    bunny: {
      phoneHostFile: FILES.bunnyPhoneHost,
      phoneServiceFile: FILES.bunnyPhoneService,
      phoneFlowFile: FILES.phoneFlow,
      expireTimerLine: lineOf(t.bunnyPhoneHost, 'main.postDelayed({ gate.expire() },60_100)'),
      settingsPreviewGuardLine: lineOf(t.bunnyPhoneHost, 'require(c.packageName == PREVIEW)'),
      bunnyServiceMonitorLine: lineOf(t.bunnyPhoneService, 'private val monitor = Executors.newSingleThreadExecutor()'),
      bunnyServiceShutdownLine: lineOf(t.bunnyPhoneService, 'monitor.shutdownNow()'),
      botSettingsRoutingLine: lineOf(t.botSettingsPlugin, 'if (call.method.startsWith("phone"))'),
      botSettingsPhoneMethods: ['phoneInstall', 'phoneUninstall', 'phoneEnable', 'phoneApps', 'phoneRestrictions', 'phoneBlock', 'phoneSelect', 'phoneAccess', 'phoneApprove', 'phoneRevoke', 'phoneStop', 'phoneState'].filter((m) => t.bunnyPhoneHost.includes('"' + m + '"')),
      gateDeadlineBased: /active\?\.deadline <= now\(\)/.test(t.phoneFlow) || /deadline/.test(t.phoneFlow),
      hasOtherPeriodicTimer: /scheduleAtFixedRate|scheduleWithFixedDelay/.test(t.bunnyPhoneHost + t.bunnyPhoneService + t.phoneFlow),
    },
    behavior,
    flags: {
      oldServiceDeadPath: phoneA11yDecls.length === 0,
      writeSecureSettingsRemovedInMainManifest: /WRITE_SECURE_SETTINGS"\s+tools:node="remove"/.test(mainXml),
      sinkDefaultZeroInBunnyPreview: !bunnyUsesLegacyPhoneProvider,
    },
  };
}
