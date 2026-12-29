import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';
import { executeScenario } from '../lib/scenarios.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);

test('REPRO-03: max -> auto with no following frame must not reuse stale native framesActive=true', () => {
  const r = executeScenario('mode-switch-max-auto-no-frame', { facts, variant: 'source', jitterUs: 0 });
  const win = r.windows.afterAuto;
  assert.ok(
    win.highRefreshMs <= 750,
    `afterAuto high refresh ${win.highRefreshMs}ms > 750ms; frames=${win.frames} writes=${r.summary.native.modeAttributeWrites} preferredMode=${r.summary.native.preferredDisplayModeId} nativeFramesActive=${r.summary.native.framesActive}`,
  );
});
