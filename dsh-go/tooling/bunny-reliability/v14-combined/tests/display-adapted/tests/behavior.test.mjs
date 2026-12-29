import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';
import { executeScenario } from '../lib/scenarios.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);
const run = (id) => executeScenario(id, { facts, variant: 'source', jitterUs: 0 });
const between = (a, b) => assert.ok(a >= b, `${a} < ${b}`);

test('scroll fling keeps high refresh for the whole scroll and releases 700ms after last frame', () => {
  const r = run('scroll-fling');
  between(r.windows.scroll.highRefreshMs, 1950);
  assert.ok(r.windows.afterScrollRelease.highRefreshMs <= 50, `release tail ${r.windows.afterScrollRelease.highRefreshMs}`);
  // Adapted: V14 Bunny starts interactionOnly, so startup frames do not pulse refresh.
  assert.equal(r.summary.channelCounts.setFrameActiveTrue, facts.flags.interactionOnlyStart ? 1 : 2);
  assert.equal(r.summary.channelCounts.setFrameActiveFalse, facts.flags.interactionOnlyStart ? 1 : 2);
  assert.equal(r.summary.native.modeAttributeWrites, facts.flags.interactionOnlyStart ? 2 : 4);
});

test('fast gestures merge within 700ms but separate after a >700ms gap without flapping', () => {
  const r = run('fast-gestures');
  between(r.windows.merged.highRefreshMs, 2450);
  assert.ok(r.windows.gap.highRefreshMs <= 50, `gap ${r.windows.gap.highRefreshMs}`);
  between(r.windows.separate.highRefreshMs, 1150);
  assert.ok(r.windows.after.highRefreshMs <= 50, `after ${r.windows.after.highRefreshMs}`);
  // Adapted: without the startup pulse the two bursts produce two active cycles.
  assert.equal(r.summary.channelCounts.setFrameActiveTrue, facts.flags.interactionOnlyStart ? 2 : 3);
  assert.equal(r.summary.channelCounts.setFrameActiveFalse, facts.flags.interactionOnlyStart ? 2 : 3);
});

test('static reading after startup settles requests no high refresh and leaves no timers', () => {
  const r = run('static-reading');
  assert.ok(r.windows.idle.highRefreshMs <= 50, `idle ${r.windows.idle.highRefreshMs}`);
  assert.equal(r.windows.idle.frames, 0);
  assert.equal(r.summary.native.preferredDisplayModeId, 0);
  assert.equal(r.summary.timers.activeAtEnd, 0);
});

test('thinking scrolled out of a cached viewport stops ticker frames and restarts on return', () => {
  const r = run('thinking-out-of-view');
  assert.equal(r.windows.outOfView.frames, 0);
  assert.equal(r.windows.outOfView.highRefreshMs <= 50, true);
  assert.ok(r.windows.visible1.frames > 100);
  assert.ok(r.windows.visible2.frames > 100);
  assert.ok(r.windows.after.highRefreshMs <= 50, `after ${r.windows.after.highRefreshMs}`);
  assert.equal(r.summary.motion.stops, 2);
});

test('animations disabled prevents thinking ticker frames entirely', () => {
  const r = run('animations-off');
  assert.equal(r.summary.motion.frames, 0);
  assert.equal(r.windows.quiet.frames, 0);
  assert.equal(r.summary.timers.byOwner.thinkingCycle?.created ?? 0, 0);
  assert.ok(r.summary.frames <= 10);
});

test('turning animations off mid-thinking stops ticker frames in the same frame', () => {
  const r = run('animations-off-mid-thinking');
  assert.ok(r.summary.motion.frames > 100);
  assert.equal(r.windows.afterOffQuiet.frames, 0);
  assert.ok(r.windows.afterOffQuiet.highRefreshMs <= 50, `afterOffQuiet ${r.windows.afterOffQuiet.highRefreshMs}`);
});

test('full background resume schedules one frame and releases within 700ms (baseline bounded path)', () => {
  const r = run('resume-background-full');
  assert.ok(r.windows.afterResume.frames >= 1);
  assert.ok(r.windows.afterResume.highRefreshMs <= 850, `afterResume ${r.windows.afterResume.highRefreshMs}`);
  assert.ok(r.windows.afterRelease.highRefreshMs <= 50);
});

test('inactive-only resume followed by one frame releases within 700ms', () => {
  const r = run('resume-inactive-with-frame');
  assert.ok(r.windows.afterRelease.highRefreshMs <= 50, `afterRelease ${r.windows.afterRelease.highRefreshMs}`);
});

test('mode switch with a following frame releases within 700ms; same mode does not duplicate calls', () => {
  const r = run('mode-switch-with-frame');
  assert.ok(r.windows.afterRelease.highRefreshMs <= 50, `afterRelease ${r.windows.afterRelease.highRefreshMs}`);
  const s = run('mode-same-no-dup');
  assert.equal(s.summary.channelCounts.setRefreshRateMode, 1);
  // Adapted: V14 default framesActive=false and no interaction means no mode attribute write.
  assert.equal(s.summary.native.modeAttributeWrites, facts.flags.interactionOnlyStart ? 0 : 2);
});

test('max pins the fastest mode; system never declares a preference', () => {
  const max = run('max-mode');
  assert.equal(max.windows.foregroundMax.highRefreshMs >= 2950, true);
  assert.equal(max.summary.native.preferredDisplayModeId, 3);
  const sys = run('system-mode');
  assert.ok(sys.windows.afterSystem.highRefreshMs <= 50, `system ${sys.windows.afterSystem.highRefreshMs}`);
  assert.equal(sys.summary.native.preferredDisplayModeId, 0);
  assert.ok(sys.summary.frames > 100);
});

test('streaming frames keep auto active; stream ending with animations off releases after 700ms', () => {
  const r = run('streaming-thinking-anim-off');
  if (facts.flags.interactionOnlyStart) {
    // Adapted: V14 Bunny auto high refresh is renewed only by touch/scroll, not passive streaming frames.
    assert.equal(r.windows.stream.highRefreshMs <= 50, true, `V14 passive stream high refresh ${r.windows.stream.highRefreshMs}ms`);
  } else {
    assert.equal(r.windows.stream.highRefreshMs >= 17500, true);
  }
  assert.ok(r.windows.afterStreamWhileThinking.highRefreshMs <= 50, `after stream ${r.windows.afterStreamWhileThinking.highRefreshMs}`);
});

test('scrolling while thinking animates preserves scroll high refresh', () => {
  const r = run('scroll-while-thinking');
  assert.equal(r.windows.scroll.highRefreshMs >= 950, true);
  assert.ok(r.windows.scroll.frames > 100);
});
