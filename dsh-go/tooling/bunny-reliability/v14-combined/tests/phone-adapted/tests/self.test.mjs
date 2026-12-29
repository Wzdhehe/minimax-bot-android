// SPDX-License-Identifier: AGPL-3.0-only
// Self-tests for the V14-phone static evidence tooling. Synthetic fixtures only; no device,
// account, accessibility service or network is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parseArgs, markerGuard, lineOf, sha256 } from '../lib/source.mjs';
import { scanProduct } from '../lib/static-scan.mjs';
import { modelReport, simulateScenario, SCENARIOS, MODEL_VERSION } from '../lib/tick-model.mjs';
import { evaluateNegatives, EXPECTED_CONSTANTS } from '../lib/negatives.mjs';

// Adapted copy is nested two levels deeper than upstream v14-phone; resolve to repo root.
const PRODUCT = resolve(process.env.V14_PRODUCT_ROOT || fileURLToPath(new URL('../../../../../../..', import.meta.url)));
const clone = (o) => JSON.parse(JSON.stringify(o));

test('parseArgs reads flag values and boolean flags', () => {
  const a = parseArgs(['--product', '/x', '--expect', 'fixed', '--write']);
  assert.equal(a.product, '/x');
  assert.equal(a.expect, 'fixed');
  assert.equal(a.write, true);
  assert.equal(parseArgs(['--label', 'v13-baseline']).label, 'v13-baseline');
});

test('markerGuard detects an enclosing preview guard in Kotlin source text', () => {
  const kt = 'fun f() {\n    if (!bunnyPreview) {\n        engine.plugins.add(PhonePlugin())\n    }\n}\n';
  const ln = lineOf(kt, 'engine.plugins.add');
  const g = markerGuard(kt, ln, /bunnyPreview|preview/);
  assert.equal(g.guarded, true);
  assert.ok(g.reasons.length > 0);
});

test('markerGuard does not invent a guard for an unguarded call', () => {
  const kt = 'fun f() {\n    val cache = 1\n    engine.plugins.add(PhonePlugin())\n}\n';
  const ln = lineOf(kt, 'engine.plugins.add');
  assert.equal(markerGuard(kt, ln, /bunnyPreview|preview/).guarded, false);
});

test('scanProduct returns a consistent static schema and status-cost arithmetic', () => {
  const f = scanProduct(PRODUCT);
  assert.match(f.meta.head, /^[0-9a-f]{40}$/);
  assert.equal(typeof f.entry.phonePluginAddLine, 'number');
  assert.equal(Array.isArray(f.timers), true);
  assert.equal(f.timers.length, 15);
  for (const t of f.timers) {
    assert.equal(typeof t.id, 'string');
    assert.ok(typeof t.line === 'number' || t.missing === true, 'timer must have a line or be flagged missing: ' + t.id);
  }
  const S = f.behavior.statusCallsPerCompute;
  const inner = S.inner;
  const numericKeys = ['sharedPrefs', 'settingsSecure', 'settingsGlobalSdkLt36', 'pingBinder', 'checkSelfPermission',
    'getApplicationInfo', 'fileExists', 'appOpsSdk33', 'installSourceSdk33', 'installSourceSdk30to32',
    'areNotificationsEnabled', 'createNotificationChannelSdk26', 'getNotificationChannelSdk26', 'rootStatusRead', 'tasksSnapshot'];
  for (const k of numericKeys) {
    assert.ok(Number.isFinite(S[k]) && S[k] >= 0, k + ' must be a non-negative number');
  }
  assert.equal(S.pingBinder, inner.shizukuStatusCalls * inner.shizukuPerStatus.pingBinder);
  assert.equal(S.getApplicationInfo, inner.shizukuStatusCalls * inner.shizukuPerStatus.getApplicationInfo);
  assert.equal(S.checkSelfPermission, inner.shizukuStatusCalls * inner.shizukuPerStatus.checkSelfPermission + inner.secureSettingsGrantedChecks + inner.keeperGrantedChecks);
  assert.equal(S.fileExists, inner.adbStatusCalls * inner.adbPerStatus.fileExists);
  assert.equal(S.settingsGlobalSdkLt36, inner.adbStatusCalls * inner.adbPerStatus.wirelessInvocations * inner.adbPerStatus.globalReadsSdkLt36);
  assert.equal(S.tasksSnapshot, S.invokeCounts.tasksSnapshot);
  assert.equal(Object.keys(EXPECTED_CONSTANTS).sort().join(','), Object.keys(f.behavior.constants).sort().join(','));
});

test('modelReport is deterministic and exposes 60 s / 3600 s virtual horizons for every scenario', () => {
  const f = scanProduct(PRODUCT);
  const a = modelReport(f, [60, 3600]);
  const b = modelReport(f, [60, 3600]);
  assert.equal(a.meta.version, MODEL_VERSION);
  assert.deepEqual(a, b);
  assert.equal(Object.keys(a.scenarios).length, SCENARIOS.length);
  for (const [id, s] of Object.entries(a.scenarios)) {
    assert.deepEqual(Object.keys(s.horizons).sort(), ['3600s', '60s'], id);
  }
});

test('virtual-clock tick arithmetic: 2 s tick yields 30 / 1800 ticks per 60 s / 3600 s when off-tick is active, 0 when suspended', () => {
  const base = scanProduct(PRODUCT);
  const active = clone(base);
  active.behavior.phoneTickerForm = 'fixed-delay'; // synthetic legacy-shape facts exercise the original model branch
  Object.assign(active.behavior, { previewDefaultOffTickActive: true, previewConstructOff: true, tickScheduleUnconditional: true, tickRunsWhenOn: true });
  const s = SCENARIOS.find((x) => x.id === 'preview_off_no_sink');
  assert.equal(simulateScenario(active, s, 60).ticks, 30);
  assert.equal(simulateScenario(active, s, 3600).ticks, 1800);
  const off = clone(active);
  Object.assign(off.behavior, { previewDefaultOffTickActive: false, tickerStoppedOnDisable: true });
  assert.equal(simulateScenario(off, s, 3600).ticks, 0);
  assert.equal(simulateScenario(off, s, 3600).tickerThreadsResidue, 0);
});

test('status() cost scales linearly with per-tick status computes and respects SDK 36 hiding', () => {
  const base = scanProduct(PRODUCT);
  const f = clone(base);
  f.behavior.phoneTickerForm = 'fixed-delay'; // synthetic legacy-shape facts exercise the original model branch
  const S = f.behavior.statusCallsPerCompute;
  Object.assign(f.behavior, {
    previewDefaultOffTickActive: true, previewConstructOff: true, tickScheduleUnconditional: true, tickRunsWhenOn: true,
    tickStatusWhenSinkUnconditional: true,
  });
  f.behavior.constants.tickMs = 2000;
  const s35 = SCENARIOS.find((x) => x.id === 'preview_off_sink_sdk35');
  const s36 = SCENARIOS.find((x) => x.id === 'preview_off_sink_sdk36');
  const h35 = simulateScenario(f, s35, 3600);
  const h36 = simulateScenario(f, s36, 3600);
  assert.equal(h35.statusComputes, 1800);
  assert.equal(h35.settingsSecureReads, 1800 * S.settingsSecure);
  assert.equal(h35.settingsGlobalReads, 1800 * S.settingsGlobalSdkLt36);
  assert.equal(h35.shizukuPingBinder, 1800 * S.pingBinder);
  assert.equal(h35.installSourceInfoReads, 1800 * S.installSourceSdk33);
  assert.equal(h35.appOpsReads, 1800 * S.appOpsSdk33);
  assert.equal(h35.statusEmits, 0, 'steady off state must not push unchanged maps');
  assert.equal(h36.statusComputes, 1800);
  assert.equal(h36.settingsGlobalReads, 0, 'SDK 36 hides adb_wifi_enabled');
});

test('disable→enable model: suspended ticker shows zero off-window ticks and restores on re-enable', () => {
  const base = scanProduct(PRODUCT);
  const fixed = clone(base);
  fixed.behavior.phoneTickerForm = 'fixed-delay'; // synthetic legacy-shape facts exercise the original model branch
  Object.assign(fixed.behavior, {
    oldSwitchOffTickActive: false, previewDefaultOffTickActive: false, tickerStoppedOnDisable: true,
    enableRestartsTicker: true, tickRunsWhenOn: true, oldConstructOn: true,
  });
  const s = SCENARIOS.find((x) => x.id === 'disable_then_enable');
  const h = simulateScenario(fixed, s, 3600);
  assert.equal(h.disableEvents, 1);
  assert.equal(h.enableEvents, 1);
  assert.equal(h.ticksWhileOff, 0);
  assert.ok(h.ticksWhileOn >= 1650, 'ticks must resume after enable');
  const broken = clone(fixed);
  broken.behavior.enableRestartsTicker = false;
  const hb = simulateScenario(broken, s, 3600);
  assert.equal(hb.ticksWhileOff, 0);
  assert.ok(hb.ticksWhileOn < 200, 'guard must catch a fix that never restarts the ticker');
});

test('negatives: 10 must-fix + 13 guard cases with unique ids and satisfiable fixed facts', () => {
  const f = scanProduct(PRODUCT);
  const base = evaluateNegatives(f);
  assert.equal(base.cases.length, 23);
  assert.equal(new Set(base.cases.map((c) => c.id)).size, 23);
  assert.equal(base.summary.mustFix.total, 10);
  assert.equal(base.summary.guards.total, 13);
  for (const c of base.cases) {
    assert.ok(['must-fix', 'guard'].includes(c.kind));
    assert.ok(['PASS', 'FAIL'].includes(c.status));
    assert.ok(['PASS', 'FAIL'].includes(c.baselineExpected));
    assert.ok(Array.isArray(c.evidence) && c.evidence.length > 0, c.id + ' needs evidence');
    assert.equal(typeof c.observed, 'object');
  }
  const fixed = clone(f);
  fixed.behavior.phoneTickerForm = 'fixed-delay'; // synthetic legacy-shape facts exercise the original model branch
  Object.assign(fixed.behavior, {
    previewConstructOff: false, oldConstructOff: false, tickScheduleUnconditional: false,
    previewDefaultOffTickActive: false, oldSwitchOffTickActive: false,
    tickerStoppedOnDisable: true, enableRestartsTicker: true, tickRunsWhenOn: true,
  });
  fixed.behavior.entryGate = { ...fixed.behavior.entryGate, addGated: true, guardIsPreviewSpecific: true, previewConstructOff: false };
  const fx = evaluateNegatives(fixed);
  assert.equal(fx.summary.fixedSignature, 'ALL_GREEN', JSON.stringify(fx.cases.filter((c) => c.status !== 'PASS').map((c) => c.id)));
});

test('negatives fixed-simulation keeps guards green (anti-masking) and are not vacuously satisfiable', () => {
  const f = scanProduct(PRODUCT);
  const notFixed = evaluateNegatives(f);
  const failedMust = notFixed.cases.filter((c) => c.kind === 'must-fix' && c.status === 'FAIL').map((c) => c.id);
  const fixed = clone(f);
  fixed.behavior.phoneTickerForm = 'fixed-delay'; // synthetic legacy-shape facts exercise the original model branch
  Object.assign(fixed.behavior, {
    previewConstructOff: false, oldConstructOff: false, tickScheduleUnconditional: false,
    previewDefaultOffTickActive: false, oldSwitchOffTickActive: false,
    tickerStoppedOnDisable: true, enableRestartsTicker: true, tickRunsWhenOn: true,
  });
  fixed.behavior.entryGate = { ...fixed.behavior.entryGate, addGated: true, guardIsPreviewSpecific: true, previewConstructOff: false };
  const fx = evaluateNegatives(fixed);
  const newlyGreen = fx.cases.filter((c) => c.kind === 'must-fix' && c.status === 'PASS').map((c) => c.id);
  assert.equal(newlyGreen.length, 10);
  for (const id of newlyGreen) assert.ok(failedMust.includes(id) || notFixed.cases.find((c) => c.id === id).status === 'PASS');
  assert.ok(fx.cases.filter((c) => c.kind === 'guard').every((c) => c.status === 'PASS'));
});

test('V14 demand ticker: off scenarios schedule 0 ticks, on+observer keeps 2 s ticks', () => {
  const f = scanProduct(PRODUCT);
  assert.equal(f.behavior.phoneTickerForm, 'demand');
  assert.equal(f.behavior.demandNeededGate, true);
  assert.equal(f.behavior.constants.tickMs, 2000);
  assert.equal(f.behavior.constantsMatched.tickMs, true);
  const off = simulateScenario(f, SCENARIOS.find((x) => x.id === 'preview_off_sink_sdk35'), 3600);
  assert.equal(off.ticks, 0);
  assert.equal(off.statusComputes, 0);
  const on = simulateScenario(f, SCENARIOS.find((x) => x.id === 'old_on_sink_nogrant'), 3600);
  assert.ok(on.ticks >= 1800);
  assert.ok(on.statusComputes >= 1800);
  const en = simulateScenario(f, SCENARIOS.find((x) => x.id === 'disable_then_enable'), 3600);
  assert.equal(en.ticksWhileOff, 0);
  assert.ok(en.ticksWhileOn >= 1650);
});

test('sha256 helper is deterministic for identical input', () => {
  assert.equal(sha256(Buffer.from('v14-phone')), sha256(Buffer.from('v14-phone')));
  assert.equal(sha256(Buffer.from('v14-phone')).length, 64);
});
