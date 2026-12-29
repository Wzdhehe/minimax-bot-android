import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';
import { executeScenario } from '../lib/scenarios.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);

test('REPRO-01: auto must not stay pinned after inactive-only resume with no new frame', () => {
  const r = executeScenario('resume-inactive-static', { facts, variant: 'source', jitterUs: 0 });
  const win = r.windows.afterResume;
  assert.ok(
    win.highRefreshMs <= 750,
    `afterResume high refresh ${win.highRefreshMs}ms > 750ms; frames=${win.frames} writes=${r.summary.native.modeAttributeWrites} preferredMode=${r.summary.native.preferredDisplayModeId} nativeFramesActive=${r.summary.native.framesActive}`,
  );
});
