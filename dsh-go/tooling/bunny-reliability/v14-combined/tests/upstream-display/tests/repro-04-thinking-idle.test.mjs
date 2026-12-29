import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';
import { executeScenario } from '../lib/scenarios.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);

test('POLICY-01: static thinking dots alone must not hold auto high refresh after 700ms', () => {
  const r = executeScenario('static-thinking', { facts, variant: 'source', jitterUs: 0 });
  const win = r.windows.thinkingAfterSend;
  assert.ok(
    win.highRefreshMs <= 50,
    `thinkingAfterSend high refresh ${win.highRefreshMs}ms > 50ms; frames=${win.frames} motionFrames=${r.summary.motion.frames} timers=${r.summary.timers.appTimersCreated}`,
  );
});
