import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';
import { executeScenario } from '../lib/scenarios.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);

test('REPRO-02: focused text-field cursor blink (500ms) must not hold auto high refresh past 700ms', () => {
  const r = executeScenario('cursor-focused-static', { facts, variant: 'source', jitterUs: 0 });
  const win = r.windows.afterTapSettle;
  assert.ok(
    win.highRefreshMs <= 50,
    `afterTapSettle high refresh ${win.highRefreshMs}ms > 50ms; frames=${win.frames} writes=${r.summary.native.modeAttributeWrites} (cursor blink every 500ms < 700ms idleAfter)`,
  );
});
