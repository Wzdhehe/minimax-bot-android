// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBunnyModel, createBunnyPolicyGate } from './bunny-access.mjs';

const provider = { providerId: 'native', name: 'Local', enabled: true,
  models: ['off', 'on'], modelSettings: [{ modelId: 'off', enabled: false }], apiFormat: 'anthropic-messages' };
function descriptor(rows = [provider], model = 'on') {
  return { entryPath: '/runtime/main.mjs', port: 8888, pinCommit: '0'.repeat(40), token: '1'.repeat(64),
    catalog: { providers: rows, defaultProviderId: 'native', defaultModelId: model } };
}

test('Bunny uses the descriptor default or an admitted explicit pair and no other fields', () => {
  const model = resolveBunnyModel(descriptor());
  assert.deepEqual(model, { providerId: 'native', modelId: 'on', apiFormat: 'anthropic-messages' });
  assert.ok(Object.isFrozen(model));
  assert.deepEqual(resolveBunnyModel(descriptor([provider], null), {
    providerId: 'native', modelId: 'on', apiFormat: 'openai-completions', endpoint: 'ignored',
  }), model);
});

test('no implicit alternative for disabled, missing or ambiguous model permissions', () => {
  for (const input of [descriptor([], 'on'), descriptor([provider], null), descriptor([provider], 'off'),
    descriptor([provider, provider]), descriptor([{ ...provider, enabled: false }]),
    descriptor([{ ...provider, apiFormat: 'unknown' }])]) {
    assert.throws(() => resolveBunnyModel(input), /bunny_model_unavailable/);
  }
  assert.throws(() => resolveBunnyModel(descriptor(), { providerId: 'native', modelId: 'off' }), /bunny_model_unavailable/);
  assert.throws(() => resolveBunnyModel(descriptor([{ ...provider, baseUrl: 'forbidden' }])), /forbidden_field/);
  assert.throws(() => resolveBunnyModel(descriptor([{ ...provider, apiKey: 'forbidden' }])), /contains_credential/);
});

test('changing the authority generation permanently retires queued work even for the same account', () => {
  const snapshot = { generation: 1, userId: 'account', remote: { force_disabled: false }, explicit: true };
  const gate = createBunnyPolicyGate({
    getBunnyMissingPolicy: () => ({ forceDisabled: true }),
    parseBunnyRemotePolicy: () => ({ forceDisabled: false }),
    withEffectiveBunny: (_, policy) => !policy.forceDisabled,
    isBunnyEnabledInConfig: value => value,
  }, () => snapshot);
  assert.equal(gate(), true);
  snapshot.generation++;
  assert.equal(gate(), false);
  snapshot.generation--;
  assert.equal(gate(), false);
});
