// SPDX-License-Identifier: AGPL-3.0-only
// V14 combined refresh probe. Source-faithful timing model of refresh_rate.dart,
// bunny_refresh.dart and MainActivity.kt. NOT a Flutter runtime or device FPS measurement.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const outFile = args.out ? path.resolve(String(args.out)) : null;
const read = rel => { const p = path.join(root, rel); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rr = read('dsh-go/app/lib/performance/refresh_rate.dart');
const br = read('dsh-go/app/lib/performance/bunny_refresh.dart');
const app = read('dsh-go/app/lib/app.dart');
const ma = read('dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt');
const testFile = read('dsh-go/app/test/bots/bunny_v14_refresh_test.dart');
const idleMatch = /static const idleAfter = Duration\(milliseconds:\s*(\d+)\)/.exec(rr);
const idleAfter = idleMatch ? Number(idleMatch[1]) : 700;
const facts = {
  root, node: process.version, at: new Date().toISOString(),
  files: {
    'refresh_rate.dart': { sha256: sha(rr), lines: rr.split('\n').length },
    'bunny_refresh.dart': { exists: Boolean(br), sha256: sha(br), lines: br.split('\n').length },
    'app.dart': { sha256: sha(app), lines: app.split('\n').length },
    'MainActivity.kt': { sha256: sha(ma), lines: ma.split('\n').length },
    'bunny_v14_refresh_test.dart': { exists: Boolean(testFile), sha256: sha(testFile), lines: testFile.split('\n').length },
  },
  idleAfterMs: idleAfter,
  hasInteractionOnlyParam: /void start\(\{bool interactionOnly = false\}\)/.test(rr),
  appStartsInteractionOnly: /start\(interactionOnly: bunny\)/.test(app),
  hasBunnyRefreshWidget: /class BunnyRefresh extends StatefulWidget/.test(br),
  bunnyRefreshPointerHandlers: ['onPointerDown', 'onPointerMove', 'onPointerSignal', 'onPointerUp'].every(h => new RegExp(h + ': _touch').test(br)),
  bunnyRefreshScrollUpdate: /NotificationListener<ScrollUpdateNotification>/.test(br) && /onNotification:\s*\(event\)\s*\{[^}]*_touch\(event\)/s.test(br),
  bunnyRefreshResumeDoesNotTouch: /didChangeAppLifecycleState[\s\S]*?_foreground = state == AppLifecycleState\.resumed;[\s\S]*?if \(!_foreground\) _service\.endInteraction\(\);/.test(br) && !/resumed[\s\S]{0,80}_touch/.test(br),
  appWrapsBunnyRefresh: /BunnyRefresh\(child: child!\)/.test(app),
  servicePersistentExcludedForInteractionOnly: /if \(!interactionOnly && !_testing\) WidgetsBinding\.instance\.addPersistentFrameCallback\(\(_\) => interaction\(\)\);/.test(rr),
  serviceInteractionAutoOnly: /void interaction\(\) \{\s*if \(_mode != RefreshRateMode\.auto\) return;/.test(rr),
  setModeEndsInteraction: /Future<void> setMode[\s\S]*?endInteraction\(\);[\s\S]*?_mode = mode;/.test(rr),
  mainDefaultFramesActiveFalse: /private var framesActive = false/.test(ma),
  mainOnResumeBunnyOnly: /framesActive = !packageName\.endsWith\("\.bunny\.preview"\)/.test(ma),
  mainOnResumeForcesTrue: /onResume\(\)[\s\S]{0,400}?framesActive = true/.test(ma),
  testExists: Boolean(testFile),
  testCoversTouchFlingResumeMode: ['tap(', 'fling(', 'inactive', 'resumed', 'setMode(RefreshRateMode.max)', 'setMode(RefreshRateMode.auto)'].every(s => testFile.includes(s)),
};
const v14 = facts.hasInteractionOnlyParam && facts.hasBunnyRefreshWidget && facts.mainDefaultFramesActiveFalse;
const variant = v14 ? 'v14-interaction-only' : 'v13-persistent-frames';

class Sim {
  constructor() {
    this.now = 0; this.q = []; this.seq = 0;
    this.mode = 'auto'; this.activityMode = 'auto'; this.framesActive = false; this.preferred = 0;
    this.serviceActive = false; this.started = false; this.idleTimer = null;
    this.channel = []; this.transitions = []; this.frames = 0; this.frameTimes = [];
    this.registeredPersistent = false;
  }
  push(t, fn) { const item = { t, seq: this.seq++, fn }; const a = this.q; let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < item.t || (a[m].t === item.t && a[m].seq < item.seq)) lo = m + 1; else hi = m; } a.splice(lo, 0, item); }
  runUntil(end) { while (this.q.length && this.q[0].t <= end) { const e = this.q.shift(); this.now = e.t; e.fn(); } this.now = end; }
  setPreferred(reason) {
    let want;
    if (this.activityMode === 'max') want = 3;
    else if (this.activityMode === 'system') want = 0;
    else want = this.framesActive ? 3 : 0;
    if (want !== this.preferred) { this.transitions.push({ atMs: this.now, from: this.preferred, to: want, reason, activityMode: this.activityMode, framesActive: this.framesActive }); this.preferred = want; }
  }
  send(method, arg) {
    this.channel.push({ atMs: this.now, method, arg });
    if (method === 'setRefreshRateMode') { this.activityMode = arg.mode; this.setPreferred('channel:setRefreshRateMode'); }
    else if (method === 'setFrameActive') { this.framesActive = arg.active; this.setPreferred('channel:setFrameActive'); }
  }
  startService(interactionOnly) {
    if (this.started) return; this.started = true;
    if (!interactionOnly && !process.env.FLUTTER_TEST) this.registeredPersistent = true;
    this.send('setRefreshRateMode', { mode: this.mode });
  }
  cancelIdle() { if (this.idleTimer) { this.idleTimer.cancelled = true; this.idleTimer = null; } }
  release() { if (!this.serviceActive) return; this.serviceActive = false; this.send('setFrameActive', { active: false }); }
  endInteraction() { this.cancelIdle(); this.release(); }
  interaction() {
    if (this.mode !== 'auto') return;
    this.cancelIdle();
    const timer = { cancelled: false }; this.idleTimer = timer;
    this.push(this.now + idleAfter, () => { if (!timer.cancelled && this.idleTimer === timer) { this.idleTimer = null; this.release(); } });
    if (this.serviceActive) return;
    this.serviceActive = true; this.send('setFrameActive', { active: true });
  }
  onFrame() {
    this.frames++; this.frameTimes.push(this.now);
    if (this.registeredPersistent) this.interaction(); // baseline persistent callback behaves like interaction (idle timer per frame)
  }
  setMode(mode) {
    if (this.mode === mode) return;
    if (v14) { this.endInteraction(); this.mode = mode; this.send('setRefreshRateMode', { mode }); }
    else { this.mode = mode; this.cancelIdle(); if (mode !== 'auto') this.serviceActive = false; this.send('setRefreshRateMode', { mode }); }
  }
  onResume() { this.framesActive = v14 ? false : true; this.setPreferred('onResume'); }
  onPause() { this.framesActive = false; this.setPreferred('onPause'); if (v14) this.endInteraction(); }
  touch(atMs) { this.push(atMs, () => { if (v14) this.interaction(); }); }
  scrollFling(fromMs, toMs, stepMs = 1000 / 120) {
    this.push(fromMs, () => { if (v14) this.interaction(); });
    for (let t = fromMs; t <= toMs; t += stepMs) {
      const at = Math.round(t * 1000) / 1000;
      this.push(at, () => { this.onFrame(); if (v14) this.interaction(); });
    }
  }
  cursorBlink(fromMs, toMs, period = 500) {
    for (let t = fromMs; t <= toMs; t += period) {
      const at = Math.round(t * 1000) / 1000;
      this.push(at, () => { this.onFrame(); });
    }
  }
  thinking(fromMs, toMs, stepMs = 1000 / 120) {
    for (let t = fromMs; t <= toMs; t += stepMs) {
      const at = Math.round(t * 1000) / 1000;
      this.push(at, () => { this.onFrame(); });
    }
  }
  passiveFrames(fromMs, toMs, stepMs = 100) {
    for (let t = fromMs; t <= toMs; t += stepMs) {
      const at = Math.round(t * 1000) / 1000;
      this.push(at, () => { this.onFrame(); });
    }
  }
  lifecycle(atMs, fn) { this.push(atMs, fn); }
  highMs(endMs) {
    let total = 0, start = 0, current = 0;
    for (const tr of this.transitions) { if (tr.atMs > endMs) break; if (current === 3) total += tr.atMs - start; current = tr.to; if (current === 3) start = tr.atMs; }
    if (current === 3) total += endMs - start;
    return total;
  }
  windows(endMs) {
    const out = []; let current = 0, start = 0;
    for (const tr of [...this.transitions, { atMs: endMs, to: 0, synthetic: true }]) {
      if (tr.atMs > endMs) break;
      if (tr.to !== current) { if (current === 3) out.push([start, tr.atMs]); current = tr.to; start = tr.atMs; }
    }
    return out;
  }
}

function scenario(name, durationMs, setup) {
  const sim = new Sim();
  sim.onResume(); // cold start: app starts while activity onResume applies defaults before Flutter start
  sim.startService(v14 && facts.appStartsInteractionOnly ? true : false);
  setup(sim);
  sim.runUntil(durationMs);
  return { name, durationMs, variant, highHzMs: sim.highMs(durationMs), highHzWindows: sim.windows(durationMs),
    frames: sim.frames, transitions: sim.transitions,
    final: { mode: sim.mode, activityMode: sim.activityMode, framesActive: sim.framesActive, preferred: sim.preferred, serviceActive: sim.serviceActive, registeredPersistent: sim.registeredPersistent } };
}

const scenarios = [];
// 1. Static startup, zero interaction/frames.
scenarios.push(scenario('static-startup-no-touch', 5000, () => {}));
// 2. Inertial long fling 1s-5s (120Hz scroll updates), then idle.
scenarios.push(scenario('inertial-long-fling', 10000, sim => { sim.touch(1000); sim.scrollFling(1000, 5000); }));
// 3. Focused cursor blinking every 500ms with no touch (repro 02).
scenarios.push(scenario('cursor-focused-static', 15000, sim => { sim.touch(500); sim.cursorBlink(500, 12500); }));
// 4. Thinking animation frames 2s-42s (repro 04).
scenarios.push(scenario('thinking-animation-static', 60000, sim => { sim.thinking(2000, 42000); }));
// 5. Background then resume with NO new frame and no touch (repro 01).
scenarios.push(scenario('resume-inactive-no-frame', 15000, sim => {
  sim.lifecycle(2000, () => sim.onPause()); sim.lifecycle(5000, () => sim.onResume());
}));
// 6. Background resume (one resume frame) then touch at 7s.
scenarios.push(scenario('resume-then-touch', 12000, sim => {
  sim.lifecycle(2000, () => sim.onPause()); sim.lifecycle(5000, () => { sim.onResume(); sim.onFrame(); });
  sim.touch(7000);
}));
// 7. max -> auto without a new frame (repro 03): touch at 2s, max 2.5s, auto 5s, touch 8s.
scenarios.push(scenario('max-to-auto-no-frame', 12000, sim => {
  sim.touch(2000); sim.lifecycle(2500, () => sim.setMode('max')); sim.lifecycle(5000, () => sim.setMode('auto'));
  sim.touch(8000);
}));
// 8. Passive streaming frames 2s-10s, no interaction.
scenarios.push(scenario('passive-streaming-frames', 15000, sim => { sim.passiveFrames(2000, 10000, 100); }));
// 9. Scroll 1s-3s then cursor blink to 12s: scroll must keep high Hz, cursor must not renew after release.
scenarios.push(scenario('fling-then-cursor', 15000, sim => { sim.touch(1000); sim.scrollFling(1000, 3000); sim.cursorBlink(3000, 12000); }));
// 10. max mode pins fastest with no interaction, system mode never declares.
scenarios.push(scenario('max-and-system-modes', 8000, sim => {
  sim.lifecycle(1000, () => sim.setMode('max')); sim.lifecycle(4000, () => sim.setMode('system')); sim.lifecycle(6000, () => sim.setMode('auto'));
}));

const checks = [];
const expect = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
const byName = Object.fromEntries(scenarios.map(s => [s.name, s]));
if (v14) {
  const srcOk = facts.appStartsInteractionOnly && facts.bunnyRefreshPointerHandlers && facts.bunnyRefreshScrollUpdate && facts.bunnyRefreshResumeDoesNotTouch && facts.appWrapsBunnyRefresh && facts.servicePersistentExcludedForInteractionOnly && facts.serviceInteractionAutoOnly && facts.setModeEndsInteraction && facts.mainOnResumeBunnyOnly && facts.mainDefaultFramesActiveFalse && facts.testCoversTouchFlingResumeMode;
  expect('R0 V14 source facts complete', srcOk, facts);
  expect('R1 static startup does not pin high Hz', byName['static-startup-no-touch'].highHzMs === 0);
  const fling = byName['inertial-long-fling'];
  expect('R2 inertial fling keeps high Hz and releases ~700ms after last update', fling.highHzMs >= 4500 && fling.highHzMs <= 5000, { highHzMs: fling.highHzMs, windows: fling.highHzWindows });
  expect('R3 cursor blink does not renew high Hz (only the initial tap window)', byName['cursor-focused-static'].highHzMs <= 700 && byName['cursor-focused-static'].highHzWindows.every(w => w[1] <= 1200), { frames: byName['cursor-focused-static'].frames, highHzMs: byName['cursor-focused-static'].highHzMs, windows: byName['cursor-focused-static'].highHzWindows });
  expect('R4 thinking animation does not renew high Hz', byName['thinking-animation-static'].highHzMs === 0, { frames: byName['thinking-animation-static'].frames });
  expect('R5 resume with no new frame does not renew', byName['resume-inactive-no-frame'].highHzMs === 0, byName['resume-inactive-no-frame'].transitions);
  const rt = byName['resume-then-touch'];
  expect('R6 resume then touch activates only on touch and releases', rt.highHzMs >= 600 && rt.highHzMs <= 800 && rt.highHzWindows.every(w => w[0] >= 7000), { highHzMs: rt.highHzMs, windows: rt.highHzWindows });
  const ma = byName['max-to-auto-no-frame'];
  expect('R7 max pins, auto endInteraction releases without new frame, later touch re-activates', ma.highHzMs >= 2500 + 700 && ma.highHzMs <= 3300 + 700 && ma.transitions.some(t => t.reason === 'channel:setRefreshRateMode' && t.activityMode === 'auto' && t.to === 0), { highHzMs: ma.highHzMs, windows: ma.highHzWindows, transitions: ma.transitions });
  expect('R8 passive streaming frames do not renew', byName['passive-streaming-frames'].highHzMs === 0);
  const fc = byName['fling-then-cursor'];
  expect('R9 fling active window ends before cursor-only period', fc.highHzMs >= 2500 && fc.highHzMs <= 3200 && fc.highHzWindows.every(w => w[1] <= 4000), { highHzMs: fc.highHzMs, windows: fc.highHzWindows });
  const modes = byName['max-and-system-modes'];
  expect('R10 max pins, system declares none', modes.transitions.some(t => t.reason === 'channel:setRefreshRateMode' && t.activityMode === 'max' && t.to === 3) && modes.final.preferred === 0, { windows: modes.highHzWindows, transitions: modes.transitions });
} else {
  expect('R0 baseline source facts extracted (V13)', facts.mainOnResumeForcesTrue === true && !facts.hasInteractionOnlyParam, facts);
  expect('R1 baseline cold start pins high Hz without frames', byName['static-startup-no-touch'].highHzMs > 4000, { highHzMs: byName['static-startup-no-touch'].highHzMs });
  expect('R3 baseline cursor blink sustains high Hz (known V13 defect)', byName['cursor-focused-static'].highHzMs > 12000, { highHzMs: byName['cursor-focused-static'].highHzMs });
  expect('R4 baseline thinking sustains high Hz (known V13 defect)', byName['thinking-animation-static'].highHzMs > 40000, { highHzMs: byName['thinking-animation-static'].highHzMs });
  expect('R5 baseline resume with no new frame pins high Hz (known V13 defect)', byName['resume-inactive-no-frame'].highHzMs > 9000, { highHzMs: byName['resume-inactive-no-frame'].highHzMs });
  expect('R7 baseline max->auto stays pinned (known V13 defect)', byName['max-to-auto-no-frame'].highHzMs > 11000, { highHzMs: byName['max-to-auto-no-frame'].highHzMs });
}

const results = {
  root, node: process.version, at: new Date().toISOString(), variant, facts,
  boundary: 'Source-faithful virtual-clock model derived from product source; NOT a Flutter/Dart test run and NOT real device refresh rate, battery or FPS.',
  scenarios: Object.fromEntries(scenarios.map(s => [s.name, s])),
  checks, summary: { checks: checks.length, passed: checks.filter(c => c.ok).length, failed: checks.filter(c => !c.ok).length },
};
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n'); }
console.log(JSON.stringify(results, null, 2));
process.exitCode = results.summary.failed ? 1 : 0;
