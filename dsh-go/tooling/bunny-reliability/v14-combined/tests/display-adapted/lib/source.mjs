import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SOURCE_FILES = [
  'dsh-go/app/lib/main.dart',
  'dsh-go/app/lib/app.dart',
  'dsh-go/app/lib/performance/refresh_rate.dart',
  'dsh-go/app/lib/performance/bunny_refresh.dart',
  'dsh-go/app/lib/performance/performance_policy.dart',
  'dsh-go/app/lib/bunny/bunny_motion.dart',
  'dsh-go/app/lib/bunny/bunny_motion_visibility.dart',
  'dsh-go/app/lib/bunny/bunny_home.dart',
  'dsh-go/app/lib/bunny/bunny_task_detail.dart',
  'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt',
  'dsh-go/app/test/performance/refresh_rate_test.dart',
  'dsh-go/app/test/bots/bunny_v14_refresh_test.dart',
];

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function repoRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.PRODUCT_ROOT) return path.resolve(process.env.PRODUCT_ROOT);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
}

function matchLines(text, re) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) out.push({ line: i + 1, text: lines[i].trim() });
  }
  return out;
}

function firstMatch(text, re) {
  const m = re.exec(text);
  if (!m) return null;
  const before = text.slice(0, m.index);
  const line = before.split('\n').length;
  return { line, text: m[0].trim(), groups: m.slice(1) };
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function block(text, startRe, endPredicate, maxLines = 120) {
  const m = startRe.exec(text);
  if (!m) return null;
  const startIdx = m.index;
  const startLine = lineOf(text, startIdx);
  const lines = text.slice(startIdx).split('\n').slice(0, maxLines);
  for (let i = 1; i < lines.length; i++) {
    if (endPredicate(lines[i])) {
      return { startLine, endLine: startLine + i, text: lines.slice(0, i + 1).join('\n') };
    }
  }
  return { startLine, endLine: null, text: lines.join('\n') };
}

export function loadSourceFacts(rootInput) {
  const root = repoRoot(rootInput);
  const files = {};
  for (const rel of SOURCE_FILES) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      files[rel] = { exists: false };
      continue;
    }
    const data = fs.readFileSync(abs);
    const text = data.toString('utf8');
    files[rel] = {
      exists: true,
      bytes: data.length,
      lines: text.split(/\r?\n/).length,
      sha256: sha256(data),
    };
  }

  const rr = files['dsh-go/app/lib/performance/refresh_rate.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/performance/refresh_rate.dart'), 'utf8')
    : '';
  const ma = files['dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt'), 'utf8')
    : '';
  const mo = files['dsh-go/app/lib/bunny/bunny_motion.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/bunny/bunny_motion.dart'), 'utf8')
    : '';
  const vis = files['dsh-go/app/lib/bunny/bunny_motion_visibility.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/bunny/bunny_motion_visibility.dart'), 'utf8')
    : '';
  const app = files['dsh-go/app/lib/app.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/app.dart'), 'utf8')
    : '';
  const main = files['dsh-go/app/lib/main.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/main.dart'), 'utf8')
    : '';
  const rt = files['dsh-go/app/test/performance/refresh_rate_test.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/test/performance/refresh_rate_test.dart'), 'utf8')
    : '';
  const bt = files['dsh-go/app/test/bots/bunny_v14_refresh_test.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/test/bots/bunny_v14_refresh_test.dart'), 'utf8')
    : '';
  const br = files['dsh-go/app/lib/performance/bunny_refresh.dart'].exists
    ? fs.readFileSync(path.join(root, 'dsh-go/app/lib/performance/bunny_refresh.dart'), 'utf8')
    : '';

  const idleAfter = firstMatch(rr, /static const idleAfter = Duration\(milliseconds:\s*(\d+)\)/);
  const motionDuration = firstMatch(mo, /AnimationController\(vsync:\s*this,\s*duration:\s*const Duration\(milliseconds:\s*(\d+)\)\)/);
  const motionCycle = firstMatch(mo, /Timer\.periodic\(const Duration\(milliseconds:\s*(\d+)\)/);

  const onResume = block(ma, /override fun onResume\(\)\s*\{/, (l) => /^    \}/.test(l));
  const onPause = block(ma, /override fun onPause\(\)\s*\{/, (l) => /^    \}/.test(l));
  const applyRefreshRate = block(ma, /private fun applyRefreshRate\(\)\s*\{/, (l) => /^    \}/.test(l));
  const setModeIdx = ma.indexOf('"setRefreshRateMode"');
  const setFrameIdx = ma.indexOf('"setFrameActive"', setModeIdx >= 0 ? setModeIdx : 0);
  const setModeBlock = setModeIdx >= 0
    ? {
        startLine: lineOf(ma, setModeIdx),
        endLine: setFrameIdx > setModeIdx ? lineOf(ma, setFrameIdx) : null,
        text: ma.slice(setModeIdx, setFrameIdx > setModeIdx ? setFrameIdx : setModeIdx + 600),
      }
    : null;
  const onResumeHasActiveTrue = onResume ? /framesActive\s*=\s*true/.test(onResume.text) : false;
  const onResumeHasActiveFalse = onResume ? (/framesActive\s*=\s*false/.test(onResume.text) ||
    /framesActive\s*=\s*!packageName\.endsWith\("\.bunny\.preview"\)/.test(onResume.text)) : false;
  const modeBlockResetsActive = setModeBlock ? /framesActive\s*=\s*false/.test(setModeBlock.text) : false;
  const defaultFramesActiveTrue = /private var framesActive = true/.test(ma);
  const defaultFramesActiveFalse = /private var framesActive = false/.test(ma);

  const idlePerFrame = /_idle\?\.cancel\(\);\s*\n\s*_idle = Timer\(idleAfter, _release\);/.test(rr);
  const persistentCallback = /addPersistentFrameCallback\(_onFrame\)/.test(rr);
  const conditionalPersistent = /if \(!_testing\) WidgetsBinding\.instance\.addPersistentFrameCallback\(_onFrame\)/.test(rr);
  const testingSkip = /static bool get _testing => Platform\.environment\.containsKey\('FLUTTER_TEST'\)/.test(rr);
  const setModeClearsActive = /if \(mode != RefreshRateMode\.auto\) _active = false;/.test(rr);
  const setModeCancelsIdle = /_idle\?\.cancel\(\);/.test(rr);
  const interactionOnlyStart = /void start\(\{bool interactionOnly = false\}\)/.test(rr) &&
    /RefreshRateService\.instance\.start\(interactionOnly:\s*bunny\)/.test(app);
  const setModeEndsInteraction = /Future<void> setMode\([\s\S]*?endInteraction\(\);/.test(rr) &&
    /void endInteraction\(\)\s*\{[\s\S]*?_idle\?\.cancel\(\);[\s\S]*?_release\(\);/.test(rr);
  const bunnyRefreshWidget = /class BunnyRefresh\b/.test(br) && /onPointer|onScroll|Listener\(|NotificationListener/.test(br);
  const noteActivity = /noteActivity|pulseActivity|noteFrame|interaction\(\)/.test(rr);
  const usesTimestamp = /_lastFrame|Stopwatch|DateTime\.now|elapsed/.test(rr);

  const motionCycleTimerLine = firstMatch(mo, /_cycle = Timer\.periodic\(const Duration\(milliseconds:\s*\d+\)/);
  const motionForwardLine = firstMatch(mo, /_motion\.forward\(from: 0\)/);
  const motionStopLine = firstMatch(mo, /_motion\.stop\(\)/);
  const visibilityPlayLine = firstMatch(vis, /final play = _active && _enabled && _inView && \(state == null \|\| state == AppLifecycleState\.resumed\)/);
  const visibilityDisabledLine = firstMatch(vis, /!MediaQuery\.disableAnimationsOf\(context\)/);
  const appStartLine = firstMatch(app, /RefreshRateService\.instance\.start\(([^)]*)\)/);
  const appModeLine = firstMatch(app, /RefreshRateService\.instance\.setMode\(ref\.watch\(performancePrefsProvider/);
  const mainPreviewLine = firstMatch(main, /bool\.fromEnvironment\('BUNNY_PREVIEW'\) \? BunnyHome\(\) : BotEntry\(\)/);

  const refs = [
    ...matchLines(rr, /class RefreshRateService|static const idleAfter|void start\(|addPersistentFrameCallback|static bool get _testing|Future<void> setMode|void endInteraction|void interaction\(|_idle = Timer|void _release|void _sendMode|void _sendActive/).map((x) => ({ file: 'dsh-go/app/lib/performance/refresh_rate.dart', ...x })),
    ...matchLines(ma, /override fun onResume|framesActive = true|private fun applyRefreshRate|val want = when|override fun onPause|\"setRefreshRateMode\"|\"setFrameActive\"|private var refreshMode|private var framesActive/).map((x) => ({ file: 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt', ...x })),
    ...matchLines(mo, /class BunnyThinkingDots|Duration\(milliseconds: 1200\)|void motionChanged|_motion\.forward\(from: 0\)|_cycle = Timer\.periodic|_motion\.stop\(\)/).map((x) => ({ file: 'dsh-go/app/lib/bunny/bunny_motion.dart', ...x })),
    ...matchLines(vis, /mixin BunnyMotionVisibility|final play = _active|didChangeAppLifecycleState|MatrixUtils\.transformRect|void deactivate|void dispose/).map((x) => ({ file: 'dsh-go/app/lib/bunny/bunny_motion_visibility.dart', ...x })),
    ...matchLines(app, /RefreshRateService\.instance\.start\(|RefreshRateService\.instance\.setMode/).map((x) => ({ file: 'dsh-go/app/lib/app.dart', ...x })),
    ...matchLines(main, /runWithFrameProbe|BUNNY_PREVIEW|runApp\(/).map((x) => ({ file: 'dsh-go/app/lib/main.dart', ...x })),
  ];

  return {
    root,
    scannedAt: new Date().toISOString(),
    files,
    sourceDigest: sha256(SOURCE_FILES.map((f) => (files[f].exists ? files[f].sha256 : 'missing')).join('\n')),
    constants: {
      idleAfterMs: idleAfter ? Number(idleAfter.groups[0]) : null,
      motionDurationMs: motionDuration ? Number(motionDuration.groups[0]) : null,
      motionCycleMs: motionCycle ? Number(motionCycle.groups[0]) : null,
    },
    flags: {
      resumeForcesFramesActive: onResumeHasActiveTrue,
      resumeClearsFramesActive: onResumeHasActiveFalse,
      modeSwitchResetsFramesActive: modeBlockResetsActive,
      defaultFramesActiveTrue,
      defaultFramesActiveFalse,
      perFrameIdleTimer: idlePerFrame,
      persistentFrameCallback: persistentCallback,
      testingSkipsPersistent: testingSkip,
      conditionalPersistent,
      setModeClearsActive,
      setModeCancelsIdle,
      setModeEndsInteraction,
      interactionOnlyStart,
      bunnyRefreshWidget,
      activityScopedHint: noteActivity,
      timestampTimerHint: usesTimestamp,
    },
    blocks: {
      onResume: onResume ? { startLine: onResume.startLine, endLine: onResume.endLine } : null,
      onPause: onPause ? { startLine: onPause.startLine, endLine: onPause.endLine } : null,
      applyRefreshRate: applyRefreshRate ? { startLine: applyRefreshRate.startLine, endLine: applyRefreshRate.endLine } : null,
      setRefreshRateMode: setModeBlock ? { startLine: setModeBlock.startLine, endLine: setModeBlock.endLine } : null,
    },
    flutterTest: {
      exists: files['dsh-go/app/test/performance/refresh_rate_test.dart'].exists,
      bunnyV14TestExists: files['dsh-go/app/test/bots/bunny_v14_refresh_test.dart'].exists,
      // Adapted: V14 covers the production auto path in bunny_v14_refresh_test.dart.
      assertsSetFrameActive: /setFrameActive/.test(rt) || /setFrameActive/.test(bt),
      assertsInteractionOnly: /start\(interactionOnly:\s*true\)/.test(bt),
      assertsPersistentCallback: /addPersistentFrameCallback|auto.*frame|frame.*auto/.test(rt + bt),
      testNames: [...(rt + '\n' + bt).matchAll(/test(?:Widgets)?\('([^']+)'/g)].map((m) => m[1]),
    },
    keyLines: {
      appStartLine: appStartLine?.line ?? null,
      appModeLine: appModeLine?.line ?? null,
      mainPreviewLine: mainPreviewLine?.line ?? null,
      motionCycleTimerLine: motionCycleTimerLine?.line ?? null,
      motionForwardLine: motionForwardLine?.line ?? null,
      motionStopLine: motionStopLine?.line ?? null,
      visibilityPlayLine: visibilityPlayLine?.line ?? null,
      visibilityDisabledLine: visibilityDisabledLine?.line ?? null,
    },
    refs,
  };
}
