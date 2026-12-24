// SPDX-License-Identifier: AGPL-3.0-only
// D1 integration checks: provider usage extraction from real coordinate streams,
// conservative fallback on missing/malformed usage, per-session anchors and
// model-switch recalibration without cross-model reuse.
import assert from 'node:assert/strict';
import { coordinate, systemPromptFor, toolsForBudget } from './bunny-actions.mjs';
import { createUsageAnchorStore } from '../../runtime/minimax-bot-host/bunny-context-budget.mjs';

function clientFor(steps) {
  return {
    requests: [],
    async stream({ request, onEvent }) {
      this.requests.push(request);
      const step = steps.shift();
      assert.ok(step, 'missing scripted response');
      if (typeof step === 'function') return await step({ request, onEvent });
      for (const event of step) await onEvent(event);
    },
  };
}

const modelFor = (apiFormat, overrides = {}) => ({
  providerId: 'p', modelId: 'm', apiFormat, efforts: [],
  contextWindow: 200000, maxTokens: 1000, ...overrides,
});

const usageEvents = {
  'anthropic-messages': {
    input: { input_tokens: 120, cache_creation_input_tokens: 30, cache_read_input_tokens: 50 },
    events: [
      { type: 'message_start', message: { usage: { input_tokens: 120, cache_creation_input_tokens: 30, cache_read_input_tokens: 50, output_tokens: 2 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } },
      { type: 'message_delta', usage: { output_tokens: 20 } },
    ],
  },
  'openai-completions': {
    input: { prompt_tokens: 200 },
    events: [
      { choices: [{ delta: { content: 'ok' } }] },
      { choices: [], usage: { prompt_tokens: 200, completion_tokens: 20 } },
    ],
  },
  'openai-responses': {
    input: { input_tokens: 200 },
    events: [
      { type: 'response.output_text.delta', delta: 'ok' },
      { type: 'response.completed', response: { usage: { input_tokens: 200, output_tokens: 20 } } },
    ],
  },
  'google-generative-ai': {
    input: { promptTokenCount: 200 },
    events: [
      { candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20 } },
    ],
  },
};

for (const ptc of [true,false]) for (const [apiFormat, fixture] of Object.entries(usageEvents)) {
  const model = modelFor(apiFormat, { maxTokens: 4096 });
  const usage = createUsageAnchorStore();
  const client = clientFor([fixture.events]);
  const run = { id: 'r-' + apiFormat, ptc, model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: 'hello' }], check() {}, usage, sessionId: 'sess',
  }, () => {});
  assert.deepEqual(segments, ['ok'], apiFormat);
  assert.equal(usage.size, 1, apiFormat + ' records one anchor');
  // Tool-specific guidance is part of the exact system prompt on the wire.
  const request = client.requests[0];
  const system = request.system ?? request.instructions ??
    request.systemInstruction?.parts[0].text ?? request.messages[0].content;
  assert.ok(system.startsWith(systemPromptFor('assistant')));
  const anchor = usage.get({
    sessionId: 'sess', model, effort: model.effort, system,
    tools: toolsForBudget({ role: 'assistant' }, ptc), contextLimit: model.contextWindow,
  });
  assert.ok(anchor, apiFormat + ' anchor key matches');
  assert.equal(anchor.inputTokens, 200, apiFormat + ' input usage');
  assert.equal(anchor.outputTokens, 20, apiFormat + ' output usage');
  assert.equal(anchor.messageCount, 1);
  assert.equal(usage.get({
    sessionId: 'sess', model, effort: model.effort, system,
    tools: toolsForBudget({ role: 'assistant' }, !ptc), contextLimit: model.contextWindow,
  }), null, apiFormat + ' changing PTC invalidates the anchor');
  // Different session or model never reads this anchor.
  assert.equal(usage.get({
    sessionId: 'other', model, effort: model.effort, system,
    tools: toolsForBudget({ role: 'assistant' }, ptc), contextLimit: model.contextWindow,
  }), null);
}

// Missing or malformed usage must not fail the reply and must not create an anchor.
for (const events of [
  [{ choices: [{ delta: { content: 'ok' } }] }],
  [{ choices: [{ delta: { content: 'ok' } }], usage: { prompt_tokens: 'bad', completion_tokens: -1 } }],
  [{ choices: [{ delta: { content: 'ok' } }], usage: { prompt_tokens: 1.5 } }],
]) {
  const model = modelFor('openai-completions', { maxTokens: 4096 });
  const usage = createUsageAnchorStore();
  const client = clientFor([events]);
  const run = { id: 'r-bad-usage', model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: 'hello' }], check() {}, usage, sessionId: 'sess',
  }, () => {});
  assert.deepEqual(segments, ['ok']);
  assert.equal(usage.size, 0);
}

// A stream that fails after reporting usage must not anchor the unknown result.
{
  const model = modelFor('anthropic-messages', { maxTokens: 4096 });
  const usage = createUsageAnchorStore();
  const client = clientFor([async ({ onEvent }) => {
    await onEvent({ type: 'message_start', message: { usage: { input_tokens: 1000 } } });
    throw Error('stream_interrupted');
  }]);
  const run = { id: 'r-fail', model, read: false, worker: null };
  await assert.rejects(() => coordinate(run, {
    client, input: [{ role: 'user', content: 'hello' }], check() {}, usage, sessionId: 'sess',
  }, () => {}), /stream_interrupted/);
  assert.equal(usage.size, 0, 'unknown billed result is never recorded as an anchor');
}

// Provider-reported input above the estimate refuses the next call with an
// actionable error before sending, even when the local estimate would fit; it
// never silently drops the old turn. A different model ignores the anchor.
{
  const contextWindow = 12000;
  const maxTokens = 1000;
  const safety = Math.max(1024, Math.floor(contextWindow * 0.05));
  const capacity = contextWindow - maxTokens - safety;
  const model = modelFor('anthropic-messages', { contextWindow, maxTokens });
  const usage = createUsageAnchorStore();
  const input = [
    { role: 'system', content: 'space' },
    { role: 'user', content: 'old question' },
    { role: 'assistant', content: 'old answer' },
    { role: 'user', content: 'latest question' },
  ];
  const first = clientFor([[
    { type: 'message_start', message: { usage: { input_tokens: capacity - 6, output_tokens: 2 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } },
  ]]);
  const run = { id: 'r-anchor-1', model, read: false, worker: null };
  assert.deepEqual(await coordinate(run, {
    client: first, input, check() {}, usage, sessionId: 'sess',
  }, () => {}), ['ok']);
  assert.equal(usage.size, 1);
  assert.ok(JSON.stringify(first.requests[0]).includes('old question'));

  const nextInput = () => [...input, { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'again' }].map(message => ({ ...message }));
  const second = clientFor([[
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } },
  ]]);
  const run2 = { id: 'r-anchor-2', model, read: false, worker: null };
  await assert.rejects(() => coordinate(run2, {
    client: second, input: nextInput(), check() {}, usage, sessionId: 'sess',
  }, () => {}), /context_window_too_small/);
  assert.equal(second.requests.length, 0, 'anchor overflow never sends an over-budget request');
  assert.equal(usage.size, 1, 'failed pre-send check leaves the last known anchor intact');

  // Switching provider/model invalidates the anchor and restores local estimation.
  const otherModel = { ...model, providerId: 'p2' };
  const third = clientFor([[
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done2' } },
  ]]);
  const run3 = { id: 'r-anchor-3', model: otherModel, read: false, worker: null };
  assert.deepEqual(await coordinate(run3, {
    client: third, input: nextInput(), check() {}, usage, sessionId: 'sess',
  }, () => {}), ['done2']);
  assert.ok(JSON.stringify(third.requests[0]).includes('old question'),
    'another model does not inherit an anchor');
}

console.log('PASS: D1 usage extraction, conservative fallbacks, anchors and model-switch recalibration');
