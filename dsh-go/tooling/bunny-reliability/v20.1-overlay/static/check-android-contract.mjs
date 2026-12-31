#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V20.1 static contract audit. Reads product sources only; it is NOT runtime
// proof. Runtime evidence lives in ../node, ../kotlin and ../flutter.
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
  duplexAgent: FLUTTER + '/bunny_duplex_agent.dart',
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
const text = Object.fromEntries(
  Object.entries(files).map(([k, p]) => {
    const full = resolve(REPO, p);
    if (!existsSync(full)) throw new Error('missing source ' + p);
    return [k, readFileSync(full, 'utf8')];
  }),
);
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
    /fun skyEligible\(c: Context, app: String\) =\s*\n\s*classification\.eligible\(app, canOpen\(c\), blocked\(c\)\) \{ supported\(c,it\) \}/.test(text.host) &&
    /fun skydive\(app: String, blocked: Set<String>, supported: Boolean\) =\s*\n\s*supported && app\.isNotBlank\(\) && app !in blocked/.test(text.host),
  [at('phone', /final ready = enabled && connected/), at('bridge', /fun openWindow\(/), at('host', /fun skyEligible/), at('host', /fun skydive\(/)],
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
    text.phone.includes('.toLowerCase().contains(query)') &&
    text.phone.includes("'phoneRestrictions'") &&
    text.phone.includes("'phoneBlock'") &&
    text.phone.includes("Key('phone.locked.$pkg')") &&
    text.phone.includes("Key('phone.block.$pkg')") &&
    /if \(app\['locked'\] == true\) \{[\s\S]{0,900}return ListTile/.test(text.phone) &&
    text.phone.includes("t('已禁止', 'Blocked by you')") &&
    text.phone.includes("t('系统保护 · 不可关闭', 'Always blocked')") &&
    text.phone.includes("t('普通应用', 'Other apps')"),
  [at('phone', /phone\.block\.search/), at('phone', /phone\.locked\.\$pkg/), at('host', /"phoneBlock" ->/)],
);
check(
  'blocked_host_enforcement',
  /fun skyEligible\(c: Context, app: String\) =\s*\n\s*classification\.eligible\(app, canOpen\(c\), blocked\(c\)\) \{ supported\(c,it\) \}/.test(text.host) &&
    /require\(if \(deny\) supported\(c,pkg\) else pkg in current\)/.test(text.host) &&
    /val locked = app in launchers && \(!supported\(c,app\) \|\| !PhoneSafety\.allowed\(app,label,label\)\)/.test(text.host) &&
    /if \(deny && standalone\.app == pkg\) \{[\s\S]{0,200}haltBatch\(\)/.test(text.host),
  [at('host', /fun skyEligible/), at('host', /require\(if \(deny\) supported/), at('host', /val locked = app in launchers/)],
);
check(
  'system_protection_and_copy',
  text.phone.includes('系统保护 · 不可关闭') &&
    text.phone.includes('Always blocked') &&
    text.phone.includes('系统保护不可关闭') &&
    text.phone.includes('System protections cannot be disabled') &&
    text.protected.includes('com.miui.securitycenter') &&
    text.protected.includes('val settingsPackages') &&
    text.safety.includes('private val restrictedIds') &&
    text.presentation.includes('PROTECTED("系统保护")') &&
    /pkg in BunnyPhoneHost\.blocked\(service\) -> SkyAccess\.BLOCKED[\s\S]{0,240}else -> SkyAccess\.PROTECTED/.test(text.bridge),
  [at('phone', /系统保护 · 不可关闭/), at('safety', /private val restrictedIds/), at('protected', /val settingsPackages/), at('bridge', /SkyAccess\.PROTECTED/)],
);

// 3. General vs duplex switching, API 34 gate, supportsOmni and localized copy.
check(
  'mode_switch_host_gate',
  /val supported = android\.os\.Build\.VERSION\.SDK_INT >= 34/.test(text.plugin) &&
    /if \(!supported && op in setOf\("enable", "save"\)\)/.test(text.plugin) &&
    text.plugin.includes('"android_14_required"') &&
    /if \(writing && SkydiveBridge\.opened && !audioOnly\)/.test(text.plugin) &&
    /result\.success\(profile\.view\.map\(\) \+ \("supportsOmni" to supported\)\)/.test(text.plugin) &&
    text.plugin.includes('全双工需要 Android 14 及以上') &&
    text.plugin.includes('Duplex requires Android 14 or later') &&
    /if \(android\.os\.Build\.VERSION\.SDK_INT < 34\) return notice\(t\("需要 Android 14 及以上","Requires Android 14\+"\)\)/.test(text.panel) &&
    /"general",\s*\n\s*"enable" -> require\(before\.hasKey\)/.test(text.duplexState) &&
    /next\.put\("enabled", op != "general"\)/.test(text.duplexState),
  [at('plugin', /val supported = android\.os\.Build\.VERSION/), at('plugin', /"general",/), at('panel', /VERSION\.SDK_INT < 34/)],
);
check(
  'mode_switch_ui_copy_localized',
  text.duplexUi.includes("_t(context, '交互模式', 'Interaction mode')") &&
    text.duplexUi.includes("_t(context, '通用模式', 'General')") &&
    text.duplexUi.includes("_t(context, '全双工模式', 'Full duplex')") &&
    text.duplexUi.includes("'需 Android 14 及以上、无障碍安全窗口截图能力和麦克风权限。'") &&
    text.duplexUi.includes("'Requires Android 14+, accessibility with secure window capture, and microphone access.'") &&
    text.duplexUi.includes("'请先结束悬浮窗会话或检查配置，点按重试'") &&
    text.duplexUi.includes("'Close the overlay or check settings, then retry'") &&
    text.duplexUi.includes('Key(\'duplex.requirement\')') &&
    /state\['supportsOmni'\] == false/.test(text.duplexUi) &&
    /onPressed: busy \|\| widget\.initial\['supportsOmni'\] == false \? null/.test(text.duplexUi) &&
    /if \(!enabled\) widget\.general/.test(text.duplexUi) &&
    !/赠送|签到/.test(text.duplexUi) &&
    !/赠送|签到/.test(text.phone),
  [at('duplexUi', /Interaction mode/), at('duplexUi', /Retry|重试|retry/), at('duplexUi', /duplex\.save/), at('duplexUi', /supportsOmni/)],
);

// 4. Keyboard / landscape safety.
check(
  'keyboard_landscape_layout',
  /softInputMode = Params\.SOFT_INPUT_ADJUST_NOTHING/.test(text.window) &&
    /WindowInsets\.Type\.ime\(\)/.test(text.window) &&
    /WindowInsets\.Type\.displayCutout\(\)/.test(text.window) &&
    /if \(b\.bottom - b\.top < root\.height && editing\) \{\s*\n\s*focus\(false\)/.test(text.window) &&
    /onConfigurationChanged[\s\S]{0,220}SkydiveBridge\.reconfigure\(\)/.test(text.service) &&
    /fun reconfigure\(\)/.test(text.window) &&
    /panel\?\.maximumHeight = b\.bottom - b\.top - header\.height/.test(text.window),
  [at('window', /WindowInsets\.Type\.ime/), at('window', /b\.bottom - b\.top < root\.height/), at('service', /SkydiveBridge\.reconfigure/), at('window', /maximumHeight = b\.bottom/)],
);

// 5. Swipe-up cancel.
const windowSquash = text.window.replace(/\s+/g, ' ');
check(
  'swipe_up_cancel',
  /private val distance get\(\) = dp\(64\)/.test(windowSquash) &&
    /private val margin get\(\) = dp\(16\)/.test(windowSquash) &&
    /outside = slide\.move\(id, e\.rawY\) \?: true/.test(text.window) &&
    /input\?\.up\(outside \|\| expired \|\| !authorized\(\) \|\| owner\.dead\)/.test(text.window) &&
    text.window.includes('松开发送，上滑取消') &&
    text.window.includes('松手取消') &&
    /if \(cancel \|\| !recording\) \{\s*\n\s*abort\(\)/.test(text.state) &&
    /fun abort\(\) \{[\s\S]{0,300}voice\.cancel\(id\.press\)[\s\S]{0,160}emit\("voiceCancelled"/.test(text.state),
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
    /captions\.retire\(turn\)/.test(text.panel) &&
    /captions\.push\(type, turn, index, text\)\?\.let \{ subtitle\(it, type == "turn_eos"\) \}/.test(text.panel),
  [at('window', /private val caption =/), at('window', /if \(passive\)/), at('duplexState', /class DuplexCaption/), at('panel', /captions\.push/)],
);

// 7. Mute and emergency stop.
check(
  'mute_uploads_silence_and_controls',
  /button\(t\("麦克风", "Microphone"\)\) \{[\s\S]{0,120}controls\?\.microphone\(\)/.test(text.panel) &&
    /fun microphone\(\) \{\s*\n\s*if \(invoke \{ it\.microphone\(!mic\) \} && running\) mic = !mic/.test(text.duplexState) &&
    /if \(!on\) runCatching \{ mic\?\.stop\(\) \}/.test(text.nativeMedia) &&
    /data\.fill\(0\)/.test(text.nativeMedia) &&
    /if \(!closed\) unit\(data\)/.test(text.nativeMedia) &&
    text.panel.includes('麦克风已静音，连接仍可能计费。') &&
    text.panel.includes('Mic muted. Charges may still apply.') &&
    text.panel.includes('仅关闭本机播放。') &&
    text.panel.includes('Local playback off.'),
  [at('panel', /麦克风", "Microphone"/), at('duplexState', /fun microphone\(\) \{/), at('nativeMedia', /data\.fill\(0\)/)],
);
check(
  'emergency_stop_and_resume_contract',
  /private val end = label\("结束", if \(duplex\) "断开会话并关闭悬浮窗" else "结束任务并关闭悬浮窗"\) \{ SkydiveBridge\.shutdown\(\) \}/.test(text.window) &&
    /fun shutdown\(\) \{[\s\S]{0,700}DuplexLink\.disarm\(s\.id\)/.test(text.bridge) &&
    /args\["method"\] in listOf\("skyCapabilities","skySwitch"\)/.test(text.duplexLink) &&
    /if \(method == "emergencyStop"\) \{ r\.success\(emptyMap<String,Any>\(\)\); fail\(\); return \}/.test(text.duplexLink) &&
    /fun disarm\(id: String\) \{[\s\S]{0,200}active\?\.close\(\)[\s\S]{0,120}lease\?\.cancel\(\)/.test(text.duplexLink) &&
    /pause\.isEnabled = !retired && !presentation\.unknown && \(!owner\.paused \|\| presentation\.canResume\)/.test(text.window) &&
    /presentation\.unknown -> "核对"/.test(text.window) &&
    /owner\.paused -> "继续"/.test(text.window) &&
    /if \(\s*!paused \|\| !active \|\| !valid\(\) \|\| !service\.safeForResume\(target\) \|\| !fence\.resume\(\)\s*\) \{[\s\S]{0,160}请先返回可操作的应用/.test(text.bridge) &&
    /Future<void> stop\(\) => _end\(revoked: false\)/.test(text.duplexAgent) &&
    /native\('emergencyStop', \{\}\)/.test(text.duplexAgent),
  [at('window', /private val end = label/), at('bridge', /DuplexLink\.disarm/), at('duplexLink', /emergencyStop/), at('window', /pause\.isEnabled/)],
);

// 8. Protocol 2, native receipts, draft retention and completed-task no-revive.
check(
  'protocol2_and_draft_receipts',
  /Future<SkyData> _request\(String op, \[SkyData\? data\]\) => call\('skydive', \{'protocol': 2, 'op': op, \.\.\._scope, \.\.\.\?data\}\)/.test(text.skydive) &&
    /snapshot = \{'invalidateOnly': true, 'navigation': true, 'app': '', 'pageId': '', 'targetId': e\['targetId'\]\}/.test(text.skydive) &&
    /await _request\('foreground', \{\.\.\.target, 'beforeInput': true\}\)/.test(text.skydive) &&
    /if \(const \{'expired', 'target_required', 'target_changed', 'stale', 'phone_busy', 'invalid_action',/.test(text.skydive) &&
    /if \(e\['type'\] == 'submit'\).*return \{'commandId': e\['commandId'\], 'accepted': accepted\}/s.test(text.skydive) &&
    /if \(type == "pressStarted" \|\| type == "submit"\) data\["targetId"\] = targetId/.test(text.bridge) &&
    /if \(type == "submit"\) data\["commandId"\] = window\.pendingSubmitId \?: return/.test(text.bridge) &&
    /window\.submissionResult\(id, matches\(data\) && ack\?\.get\("commandId"\) == id &&\s*\n\s*ack\["accepted"\] == true\)/.test(text.bridge) &&
    !/owner\.emit\("submit"[\s\S]{0,120}draft\.text\.clear\(\)/.test(text.window) &&
    /private fun submit\(\) \{[\s\S]{0,900}val id = submissions\.begin\(\) \?: return[\s\S]{0,120}owner\.emit\("submit", value = text\)/.test(text.window) &&
    /fun submissionResult\(id: String, accepted: Boolean\) \{[\s\S]{0,500}SkyDraft\.Result\.CLEAR -> draft\.text\.clear\(\)/.test(text.window) &&
    /notice\("发送未确认，文字已保留，请核对当前页面"\)/.test(text.window),
  [at('skydive', /'protocol': 2/), at('skydive', /beforeInput/), at('skydive', /'invalidateOnly': true/), at('bridge', /submissionResult/), at('window', /SkyDraft\.Result\.CLEAR/)],
);
check(
  'node_state_v201',
  /function complete\(w\)\{[\s\S]{0,180}w\.goal=null;w\.finished=true/.test(text.nodeSky) &&
    /function taskState\(w\)\{[\s\S]{0,320}/.test(text.nodeSky) &&
    /if\(w\.finished\)return w\.phase==='ready'\?'idle':'completed'/.test(text.nodeSky) &&
    /if\(b\.invalidateOnly===true\)\{/.test(text.nodeSky) &&
    /if\(valid\(w\)&&!b\.beforeInput&&!w\.finished&&!w\.paused&&!w\.blocked/.test(text.nodeSky) &&
    /if\(w\.targetId&&\(b\.targetId!==w\.targetId\|\|b\.app!==w\.app\)\)\{\s*\n\s*if\(b\.protocol!==2\)close\(\);\s*\n\s*fail\('target_required'\);/.test(text.nodeSky) &&
    /if\(resume&&!w\.goal\)\{[\s\S]{0,220}w\.paused=false;w\.phase='ready';w\.order=b\.order;wake\(w\);\s*\n\s*return \{\.\.\.snap\(w\),accepted:true,order:b\.order\};/.test(text.nodeSky) &&
    /if\(resume&&\(w\.phase!=='paused'\|\|w\.blocked\|\|w\.receipt\.attempted\)\)fail\('expired'\)/.test(text.nodeSky) &&
    /if\(b\.protocol!==2\|\|!\['expired','target_required','phone_busy','invalid_action','stale','model_changed'\]\.includes\(e\.message\)\)throw e/.test(text.nodeSky) &&
    /return \{\.\.\.snap\(s\),accepted:false,rejection:s\.uncertain\?'phone_outcome_unknown':e\.message\}/.test(text.nodeSky),
  [at('nodeSky', /function complete/), at('nodeSky', /if\(b\.invalidateOnly/), at('nodeSky', /resume&&!w\.goal/), at('nodeSky', /rejection:/)],
);

// Findings: residual items are reported separately and never inflate the pass count.
const findings = [];

const skyWindowZh = lines.window
  .map((line, i) => ({line: i + 1, text: line}))
  .filter(({text}) => /[\u4e00-\u9fff]/.test(text));
const skyWindowLocaleFree =
  !/locales|language|Locale/.test(text.window) && !/locales|language|Locale/.test(text.presentation);
if (skyWindowZh.length > 0 && skyWindowLocaleFree) {
  findings.push({
    id: 'V201-OBS-1',
    severity: 'P3',
    status: 'open',
    title: 'D5 residual: native SkyWindow/SkyPresentation copy remains Chinese-only',
    evidence: files.window + ':' + skyWindowZh.slice(0, 6).map((x) => x.line).join(',') + ' (' + skyWindowZh.length + ' Chinese lines)',
    detail:
      'DuplexPanel and DuplexPlugin were localized in V20.1, but SkyWindow (input hint, hold/send/pause/continue/end labels, status/issue/notice text) and SkyPresentation titles/reasons have no locale branch. English locale users still see Chinese in the shared overlay header/status.',
    lines: skyWindowZh.slice(0, 40).map((x) => ({line: x.line, text: x.text.trim()})),
  });
}

const prepareBool =
  /"prepareVoice" -> \{[\s\S]{0,360}result\.success\(it && s === current\)/.test(text.bridge) &&
  text.bridge.includes('prepareVoice');
const micOnlyCopy =
  text.phone.includes('请授权麦克风后重新准备') &&
  text.phone.includes('Grant microphone access and prepare again.') &&
  text.phone.includes('请检查麦克风授权后重试，或使用文字') &&
  text.phone.includes('Check microphone access and retry, or type instead.');
if (prepareBool && micOnlyCopy) {
  findings.push({
    id: 'V201-OBS-2',
    severity: 'P3',
    status: 'partial',
    title: 'D4 residual: prepareVoice returns only boolean; failure copy still attributes all failures to microphone permission',
    evidence: files.bridge + ':' + lineOf('bridge', /"prepareVoice" ->/) + ', ' + files.phone + ':' + lineOf('phone', /请授权麦克风后重新准备/),
    detail:
      'V20.1 discloses Android 14+ in settings/requirement text, disables Omni when supportsOmni=false, and gates DuplexPlugin/DuplexPanel with SDK_INT >= 34. However SkydiveBridge.prepareVoice still returns a bare Boolean covering missing window focus, dead/mismatched session, DuplexLink active/busy state and prepare timeout; bunny_phone.dart then shows microphone-permission-only guidance.',
  });
}

const result = {
  baseline: 'f41959fea4b49da24f984f4b218720ab4ebe4d05',
  branch: 'qa/v20.1-overlay',
  note: 'Static source audit only. Not Android runtime proof.',
  checks,
  findings,
  counts: {
    pass: checks.filter((c) => c.status === 'pass').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    findings: findings.length,
  },
};
const arg = (name) => {
  const p = '--' + name + '=';
  const hit = process.argv.find((a) => a.startsWith(p));
  return hit ? hit.slice(p.length) : null;
};
const out = arg('json-out');
if (out) {
  mkdirSync(resolve(out, '..'), {recursive: true});
  writeFileSync(resolve(out), JSON.stringify(result, null, 2) + '\n');
}
for (const c of checks) console.log((c.status === 'pass' ? 'OK   ' : 'FAIL ') + c.name + (c.status === 'pass' ? '' : ' :: ' + c.evidence.join(' ')));
for (const f of findings) console.log('FIND ' + f.id + ' [' + f.severity + '] ' + f.title);
console.log('static: pass=' + result.counts.pass + ' fail=' + result.counts.fail + ' findings=' + result.counts.findings);
process.exitCode = result.counts.fail === 0 ? 0 : 1;
