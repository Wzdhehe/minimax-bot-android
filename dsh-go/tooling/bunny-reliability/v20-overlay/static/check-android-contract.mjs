#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Static contract audit for V20 overlay interactions. Reads product sources only.
// This is NOT runtime proof: runtime checks are in ../node, ../flutter, ../kotlin.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../../../..');
const APP = 'dsh-go/app';
const KOT = APP + '/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot';
const FLUTTER = APP + '/lib/bunny';
const NODE_DIR = 'dsh-go/tooling/android-node-probe';
const files = {
  phone: FLUTTER + '/bunny_phone.dart',
  duplexUi: FLUTTER + '/bunny_duplex.dart',
  skydive: FLUTTER + '/bunny_skydive.dart',
  bridge: KOT + '/SkydiveBridge.kt',
  window: KOT + '/SkyWindow.kt',
  state: KOT + '/SkyState.kt',
  presentation: KOT + '/SkyPresentation.kt',
  host: KOT + '/BunnyPhoneHost.kt',
  service: KOT + '/BunnyPhoneService.kt',
  safety: KOT + '/PhoneSafety.kt',
  protected: APP + '/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/a11y/ProtectedPages.kt',
  panel: KOT + '/DuplexPanel.kt',
  duplexState: KOT + '/DuplexState.kt',
  duplexLink: KOT + '/DuplexLink.kt',
  duplexService: KOT + '/duplex/engine/DuplexService.kt',
  nativeMedia: KOT + '/duplex/engine/NativeMedia.kt',
  plugin: KOT + '/DuplexPlugin.kt',
  nodeSky: NODE_DIR + '/bunny-skydive.mjs',
  manifest: APP + '/android/app/src/main/AndroidManifest.xml',
  bunnyManifest: APP + '/android/app/src/bunny/AndroidManifest.xml',
  gradle: APP + '/android/app/build.gradle.kts',
};
const text = Object.fromEntries(Object.entries(files).map(([k, p]) => {
  const full = resolve(REPO, p);
  if (!existsSync(full)) throw new Error('missing source ' + p);
  return [k, readFileSync(full, 'utf8')];
}));
const lines = Object.fromEntries(Object.entries(text).map(([k, v]) => [k, v.split(/\r?\n/)]));
function lineOf(key, re) {
  const i = lines[key].findIndex((line) => re.test(line));
  return i < 0 ? null : i + 1;
}
function at(key, re) {
  const n = lineOf(key, re);
  return n ? files[key] + ':' + n : files[key] + ':missing(' + re + ')';
}
const checks = [];
function check(name, condition, evidence, detail = '') {
  checks.push({name, status: condition ? 'pass' : 'fail', evidence, ...(detail ? {detail} : {})});
}

// 1. Open overlay without selecting a target.
check(
  'open_without_target',
  /final ready = enabled && connected/.test(text.phone) &&
    /ready \? widget\.open/.test(text.phone) &&
    !/state\?\[['"]app['"]\]/.test(text.phone.split('class BunnySkyLaunch')[1] ?? '') &&
    /fun openWindow\(sid: String\?, profile: DuplexProfile\?\)/.test(text.bridge) &&
    !/openWindow[\s\S]{0,1200}permitted/.test(text.bridge) &&
    /fun skydive\(app: String, blocked: Set<String>, supported: Boolean\) =\s*\n\s*supported && app\.isNotBlank\(\) && app !in blocked/.test(text.host),
  [at('phone', /final ready = enabled && connected/), at('bridge', /fun openWindow\(/), at('host', /fun skydive\(/)],
);
check(
  'launch_copy_no_selection_promise',
  text.phone.includes('开窗不会开启麦克风。禁止使用的应用和系统保护页面不可操作。') &&
    text.phone.includes('Opening keeps the microphone off. Blocked apps and protected screens are off limits.') &&
    !/Choose one app|Allowed app/.test(text.phone),
  [at('phone', /开窗不会开启麦克风/)],
);

// 2. Blocked app search/toggles + system protection groups.
check(
  'blocked_list_search_and_toggle',
  text.phone.includes("Key('phone.block.search')") &&
    text.phone.includes('query = s.trim().toLowerCase()') &&
    text.phone.includes(".toLowerCase().contains(query)") &&
    text.phone.includes("'phoneRestrictions'") &&
    text.phone.includes("'phoneBlock'") &&
    text.phone.includes("Key('phone.locked.$pkg')") &&
    text.phone.includes("Key('phone.block.$pkg')") &&
    /if \(app\['locked'\] == true\) \{[\s\S]{0,900}return ListTile/.test(text.phone),
  [at('phone', /phone\.block\.search/), at('phone', /phone\.locked\.\$pkg/), at('host', /"phoneBlock" ->/)],
);
check(
  'blocked_host_enforcement',
  /fun skyEligible\(c: Context, app: String\) =\s*\n\s*canOpen\(c\) && PhoneScope\.skydive\(app, blocked\(c\), supported\(c, app\)\)/.test(text.host) &&
    /require\(if \(deny\) supported\(c,pkg\) else pkg in current\)/.test(text.host) &&
    /val locked = app in launchers && \(!supported\(c,app\) \|\| !PhoneSafety\.allowed\(app,label,label\)\)/.test(text.host),
  [at('host', /fun skyEligible/), at('host', /require\(if \(deny\) supported/), at('host', /val locked = app in launchers/)],
);
check(
  'system_protection_and_copy',
  text.phone.includes('系统保护 · 不可关闭') &&
    text.phone.includes('Always blocked') &&
    text.phone.includes('系统保护不可关闭') &&
    text.protected.includes('com.miui.securitycenter') &&
    text.protected.includes('val settingsPackages') &&
    text.safety.includes('private val restrictedIds') &&
    text.presentation.includes('PROTECTED("系统保护")') &&
    /pkg in BunnyPhoneHost\.blocked\(service\) -> SkyAccess\.BLOCKED[\s\S]{0,120}else -> SkyAccess\.PROTECTED/.test(text.bridge),
  [at('phone', /系统保护 · 不可关闭/), at('safety', /private val restrictedIds/), at('protected', /val settingsPackages/), at('bridge', /SkyAccess\.PROTECTED/)],
);

// 3. General vs duplex switching and copy.
check(
  'mode_switch_host',
  /if \(profile\.view\.enabled\)\s*\n\s*SkydiveBridge\.openWindow\(null, profile\)/.test(text.plugin) &&
    /if \(writing && SkydiveBridge\.opened && !audioOnly\)/.test(text.plugin) &&
    /"general",\s*\n\s*"enable" -> require\(before\.hasKey\)/.test(text.duplexState) &&
    /next\.put\("enabled", op != "general"\)/.test(text.duplexState),
  [at('plugin', /if \(profile\.view\.enabled\)/), at('plugin', /if \(writing && SkydiveBridge\.opened/), at('duplexState', /"general",/)],
);
check(
  'mode_switch_ui_copy',
  text.duplexUi.includes("option(false, '通用模式', '文字输入、按住说话')") &&
    text.duplexUi.includes("option(true, '全双工模式', 'MiniCPM-o 5.5 · Omni 音视频')") &&
    text.duplexUi.includes('请先结束悬浮窗会话或检查配置，点按重试') &&
    text.duplexUi.includes('if (!enabled) widget.general') &&
    !/赠送|签到/.test(text.duplexUi) &&
    !/赠送|签到/.test(text.phone),
  [at('duplexUi', /option\(false/), at('duplexUi', /请先结束悬浮窗会话/), at('duplexUi', /if \(!enabled\) widget\.general/)],
);

// 4. Keyboard / landscape safety.
check(
  'keyboard_landscape_layout',
  /softInputMode = Params\.SOFT_INPUT_ADJUST_NOTHING/.test(text.window) &&
    /WindowInsets\.Type\.ime\(\)/.test(text.window) &&
    /WindowInsets\.Type\.displayCutout\(\)/.test(text.window) &&
    /if \(b\.bottom - b\.top < root\.height && editing\) \{\s*\n\s*focus\(false\)/.test(text.window) &&
    /onConfigurationChanged[\s\S]{0,180}SkydiveBridge\.reconfigure\(\)/.test(text.service) &&
    /fun reconfigure\(\)/.test(text.window),
  [at('window', /WindowInsets\.Type\.ime/), at('window', /b\.bottom - b\.top < root\.height/), at('service', /SkydiveBridge\.reconfigure/)],
);

// 5. Swipe-up cancel.
check(
  'swipe_up_cancel',
  /private val distance get\(\) = dp\(64\)/.test(text.window.replace(/\s+/g, ' ')) &&
    /private val margin get\(\) = dp\(16\)/.test(text.window.replace(/\s+/g, ' ')) &&
    /outside = slide\.move\(id, e\.rawY\) \?: true/.test(text.window) &&
    /input\?\.up\(outside \|\| expired \|\| !authorized\(\) \|\| owner\.dead\)/.test(text.window) &&
    text.window.includes('松开发送，上滑取消') &&
    text.window.includes('松手取消') &&
    /if \(cancel \|\| !recording\) \{\s*\n\s*abort\(\)/.test(text.state) &&
    /fun abort\(\) \{[\s\S]{0,260}voice\.cancel\(id\.press\)[\s\S]{0,120}emit\("voiceCancelled"/.test(text.state),
  [at('window', /outside = slide\.move/), at('window', /input\?\.up\(outside/), at('state', /if \(cancel \|\| !recording\)/)],
);

// 6. Subtitles.
check(
  'subtitle_native_contract',
  /private val caption =[\s\S]{0,600}setTextColor\(Color\.WHITE\)[\s\S]{0,400}maxLines = 2[\s\S]{0,300}setColor\(Color\.BLACK\)/.test(text.window) &&
    /if \(passive\) Params\.FLAG_NOT_TOUCHABLE else Params\.FLAG_WATCH_OUTSIDE_TOUCH/.test(text.window) &&
    /class SkyCaptions/.test(text.state) &&
    /class DuplexCaption/.test(text.duplexState) &&
    /fun retire\(through: Long/.test(text.duplexState) &&
    /captions\.retire\(turn\)/.test(text.panel),
  [at('window', /private val caption =/), at('window', /if \(passive\)/), at('duplexState', /class DuplexCaption/)],
);

// 7. Mute and emergency stop.
check(
  'mute_uploads_silence_and_controls',
  /button\("麦克风"\) \{[\s\S]{0,120}controls\?\.microphone\(\)/.test(text.panel) &&
    /fun microphone\(\) \{\s*\n\s*if \(invoke \{ it\.microphone\(!mic\) \} && running\) mic = !mic/.test(text.duplexState) &&
    /if \(!on\) runCatching \{ mic\?\.stop\(\) \}/.test(text.nativeMedia) &&
    /data\.fill\(0\)/.test(text.nativeMedia) &&
    /if \(!closed\) unit\(data\)/.test(text.nativeMedia) &&
    text.panel.includes('麦克风已静音，连接仍可能计费。') &&
    text.panel.includes('仅关闭本机播放。'),
  [at('panel', /button\("麦克风"\)/), at('duplexState', /fun microphone\(\) \{/), at('nativeMedia', /data\.fill\(0\)/)],
);
check(
  'emergency_stop_contract',
  /private val end = label\("结束", if \(duplex\) "断开会话并关闭悬浮窗" else "结束任务并关闭悬浮窗"\) \{ SkydiveBridge\.shutdown\(\) \}/.test(text.window) &&
    /fun shutdown\(\) \{[\s\S]{0,600}DuplexLink\.disarm\(s\.id\)/.test(text.bridge) &&
    /args\["method"\] in listOf\("skyCapabilities","skySwitch"\)/.test(text.duplexLink) &&
    /if \(method == "emergencyStop"\) \{ r\.success\(emptyMap<String,Any>\(\)\); fail\(\); return \}/.test(text.duplexLink) &&
    /fun disarm\(id: String\) \{[\s\S]{0,200}active\?\.close\(\)[\s\S]{0,120}lease\?\.cancel\(\)/.test(text.duplexLink) &&
    text.duplexService.includes('取消') === false &&
    text.duplexService.includes('"结束"') &&
    text.duplexService.includes('ticket.cancel()'),
  [at('window', /private val end = label/), at('bridge', /DuplexLink\.disarm/), at('duplexLink', /emergencyStop/), at('duplexService', /fun userStart/)],
);

// 8. Android manifest wiring.
check(
  'manifest_wiring',
  text.manifest.includes('FOREGROUND_SERVICE_MICROPHONE') &&
    text.manifest.includes('RECORD_AUDIO') &&
    /DuplicateService/.test(text.manifest) === false &&
    /DuplexService[\s\S]{0,160}foregroundServiceType="microphone"/.test(text.manifest) &&
    /SkydiveMicService[\s\S]{0,120}foregroundServiceType="microphone"/.test(text.manifest) &&
    text.bunnyManifest.includes('BIND_ACCESSIBILITY_SERVICE') &&
    text.bunnyManifest.includes('android.accessibilityservice.AccessibilityService') &&
    text.bunnyManifest.includes('@xml/bunny_phone') &&
    /android\.intent\.action\.MAIN[\s\S]{0,120}android\.intent\.category\.LAUNCHER/.test(text.bunnyManifest) &&
    /if \(bunnyPreview\) getByName\("debug"\)\.apply \{/.test(text.gradle) &&
    /manifest\.srcFile\("src\/bunny\/AndroidManifest\.xml"\)/.test(text.gradle),
  [at('manifest', /DuplexService/), at('bunnyManifest', /BunnyPhoneService/), at('gradle', /manifest\.srcFile/)],
);

// 9. Known static mismatch: API 34 requirement vs copy.
const sdkGate = lineOf('duplexService', /check\(Build\.VERSION\.SDK_INT >= 34/);
const failureCopy = lineOf('phone', /请授权麦克风后重新准备/);
const optionLine = lineOf('duplexUi', /option\(true, '全双工模式'/);
const minSdkLine = lineOf('gradle', /minSdk = 26/);
const apiMismatch = sdkGate != null && failureCopy != null && optionLine != null;
const findings = [];
if (apiMismatch) {
  findings.push({
    id: 'STATIC-V20-API34',
    severity: 'P2',
    title: 'Full-duplex requires Android 14 (API 34) but UI offers it on minSdk 26 and failure copy only blames microphone permission',
    evidence: [
      files.duplexService + ':' + sdkGate,
      files.phone + ':' + failureCopy,
      files.duplexUi + ':' + optionLine,
      files.gradle + ':' + minSdkLine,
    ],
    note: 'Static only; no Android <14 device available.',
  });
}
// Localization observation: Duplex settings/panel strings are Chinese-only.
if (!/Localizations\.localeOf/.test(text.duplexUi) && /通用模式/.test(text.duplexUi)) {
  findings.push({
    id: 'STATIC-V20-L10N',
    severity: 'P3',
    title: 'Duplex mode/editor UI is hard-coded Chinese (no locale branch/ARB)',
    evidence: [at('duplexUi', /交互模式/), at('panel', /开始全双工会话/)],
    note: 'Observation only; product may intentionally be Chinese-first.',
  });
}

const result = {
  environment: {
    platform: process.platform,
    node: process.version,
    baseline: '4b134ef767213cacb4653da50a7cc73b0f93538f',
  },
  scope: 'Static source/contract audit only; not runtime/Android/device proof.',
  summary: {
    checks: checks.length,
    passed: checks.filter((c) => c.status === 'pass').length,
    failed: checks.filter((c) => c.status === 'fail').length,
    findings: findings.length,
  },
  checks,
  findings,
};
const arg = process.argv.find((a) => a.startsWith('--json-out='));
if (arg) {
  const out = resolve(REPO, arg.slice('--json-out='.length));
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log('wrote ' + out);
}
for (const c of checks) {
  console.log((c.status === 'pass' ? 'PASS ' : 'FAIL ') + c.name + ' [' + c.evidence.join('; ') + ']');
}
for (const f of findings) console.log('FINDING ' + f.id + ' (' + f.severity + ') ' + f.title + ' [' + f.evidence.join('; ') + ']');
console.log('summary: ' + result.summary.passed + '/' + result.summary.checks + ' static checks passed, ' + result.summary.findings + ' findings');
process.exit(result.summary.failed === 0 ? 0 : 1);
