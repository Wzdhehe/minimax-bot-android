import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSourceFacts } from '../lib/source.mjs';

const facts = loadSourceFacts(process.env.PRODUCT_ROOT);

test('AUDIT-01: production auto path is covered by Flutter tests instead of being skipped under FLUTTER_TEST', () => {
  const skip = facts.flags.testingSkipsPersistent;
  const covered = facts.flutterTest.assertsSetFrameActive;
  assert.ok(
    !skip || covered,
    `FLUTTER_TEST skips addPersistentFrameCallback=${skip}; refresh_rate_test asserts setFrameActive=${covered}; test names=${JSON.stringify(facts.flutterTest.testNames)}`,
  );
});
