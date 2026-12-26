// SPDX-License-Identifier: AGPL-3.0-only
// V2.1 model fault matrix through the real action loop (coordinate), the real
// stream retry boundary (bunny-stream-v3.mjs) and the real broker client.
// Fake loopback provider only: no paid model, credential or Android claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeBroker, responsesFunctionCall, responsesTextEvents } from '../../fixtures/fake-broker.mjs';
import { createModelWorld } from '../helpers/model-world.mjs';
import { delay } from '../../helpers/common.mjs';
import { runNativeFdScenario } from '../../helpers/native-fd.mjs';

const CALL = (callId, name, args) => responsesFunctionCall({ callId, name, args });
const okText = (text = 'normal reply') => responsesTextEvents(text);

test('V2-01 baseline normal SSE text turn reaches the caller', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      for (const event of okText()) sendEvent(event);
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, ['normal reply']);
  assert.equal(broker.requests.length, 1);
});

test('V2-01 normal SSE tool call executes exactly once and returns the follow-up text', async t => {
  const broker = await createFakeBroker({
    handler: async ({ index, startSse, sendEvent, endSse }) => {
      startSse();
      if (index === 0) sendEvent(CALL('call_ok', 'deliver_file', { name: 'ok.md', content: 'v1' }));
      else sendEvent({ type: 'response.output_text.delta', delta: 'done' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, ['done']);
  assert.equal(w.files().length, 1);
  assert.equal(w.files()[0].name, 'ok.md');
  assert.equal(result.events.filter(e => e.phase === 'started' && e.name === 'deliver_file').length, 1);
  assert.equal(result.events.filter(e => e.phase === 'finished' && e.status === 'completed').length, 1);
  assert.equal(broker.requests.length, 2, 'one tool call plus one follow-up model request');
});

test('V2-01 duplicate complete function_call event never starts the tool twice', async t => {
  const broker = await createFakeBroker({
    handler: async ({ index, startSse, sendEvent, endSse }) => {
      startSse();
      if (index === 0) {
        const call = CALL('call_dup', 'deliver_file', { name: 'dup.md', content: 'once' });
        sendEvent(call);
        sendEvent(call);
      } else sendEvent({ type: 'response.output_text.delta', delta: 'done' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error, undefined);
  assert.equal(result.events.filter(e => e.phase === 'started').length, 1);
  assert.equal(w.files().length, 1);
  assert.equal(w.store.read(w.files()[0].id).text, 'once');
});

test('V2-01 conflicting duplicate function_call for the same call_id is rejected', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent(CALL('call_dup', 'deliver_file', { name: 'a.md', content: 'first' }));
      sendEvent(CALL('call_dup', 'deliver_file', { name: 'b.md', content: 'second' }));
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.value, undefined);
  assert.equal(result.error?.message, 'invalid_action');
  assert.equal(w.files().length, 0, 'no side effect from a conflicting replay');
  assert.equal(result.events.filter(e => e.phase === 'started').length, 0);
});

test('V2-01 duplicate transport sequence_number with identical payload is de-duplicated', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      const event = { type: 'response.output_text.delta', delta: 'hello', sequence_number: 7 };
      sendEvent(event);
      sendEvent(event);
      sendEvent({ type: 'response.output_text.delta', delta: ' world', sequence_number: 8 });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, ['hello world']);
  assert.equal(broker.requests.length, 1);
});

test('V2-01 duplicate SSE id field with identical payload is de-duplicated', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendRaw, endSse }) => {
      startSse();
      const frame = 'id: evt-1\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'idem' }) + '\n\n';
      sendRaw(frame);
      sendRaw(frame);
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, ['idem']);
});

test('V2-01 conflicting payload for the same sequence_number is rejected as stream conflict', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'hello', sequence_number: 1 });
      sendEvent({ type: 'response.output_text.delta', delta: 'DIFFERENT', sequence_number: 1 });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.value, undefined);
  assert.equal(result.error?.message, 'conflicting_stream_event');
  assert.equal(result.events.length, 0);
});

test('V2-01 tool arguments split across many deltas assemble into one executed call', async t => {
  const broker = await createFakeBroker({
    handler: async ({ index, startSse, sendEvent, endSse }) => {
      startSse();
      if (index === 0) {
        sendEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_split', function: { name: 'deliver_file', arguments: '{"name":"spl' } }] } }] });
        sendEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'it.md","con' } }] } }] });
        sendEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tent":"assembled"}' } }] } }] });
      } else sendEvent({ choices: [{ delta: { content: 'split done' } }] });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn({ model: { apiFormat: 'openai-completions' } });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, ['split done']);
  assert.equal(w.files().length, 1);
  assert.equal(w.files()[0].name, 'split.md');
  assert.equal(w.store.read(w.files()[0].id).text, 'assembled');
  assert.equal(result.events.filter(e => e.phase === 'started' && e.name === 'deliver_file').length, 1);
});

test('V2-01 a UTF-8 multibyte character split across TCP chunks is decoded intact', async t => {
  const text = '你好，世界！';
  const broker = await createFakeBroker({
    handler: async ({ res, startSse, endSse }) => {
      startSse();
      const frame = 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';
      const bytes = Buffer.from(frame, 'utf8');
      const boundary = bytes.findIndex(byte => byte >= 0x80) + 2; // inside the first 3-byte char
      res.write(bytes.subarray(0, boundary));
      await delay(15);
      res.write(bytes.subarray(boundary));
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn({ model: { apiFormat: 'openai-completions' } });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.value, [text]);
});

test('V2-01 half JSON tool arguments are rejected before any tool starts', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent(CALL('call_badjson', 'deliver_file', '{"name":"broken.md","content":"half'));
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'invalid_action');
  assert.equal(result.events.length, 0);
  assert.equal(w.files().length, 0);
  assert.equal(broker.requests.length, 1);
});

test('V2-01 empty model response is an explicit failure and has no side effect', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, endSse }) => { startSse(); endSse(); },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'bunny_empty_reply');
  assert.equal(result.value, undefined);
  assert.equal(w.files().length, 0);
  assert.equal(broker.requests.length, 1);
});

test('V2-01 disconnect after the first event is seen is not retried', async t => {
  const broker = await createFakeBroker({
    handler: async ({ res, startSse, sendEvent }) => {
      startSse();
      sendEvent(responsesTextEvents('partial')[0]);
      await delay(30); // let the frame reach the client before the cut
      res.destroy();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'broker_stream_failed');
  assert.equal(broker.requests.length, 1, 'a stream that already delivered an event is never replayed');
  assert.equal(w.files().length, 0);
});

test('V2-01 disconnect before any event is retried at most twice and reports failure', async t => {
  const broker = await createFakeBroker({
    handler: async ({ res, startSse }) => { startSse(); res.destroy(); },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'broker_stream_failed');
  assert.equal(broker.requests.length, 3, 'initial attempt plus two pre-event retries');
  assert.equal(w.files().length, 0);
});

test('V2-01 disconnect before tool arguments complete never executes the tool', async t => {
  const broker = await createFakeBroker({
    handler: async ({ res, startSse, sendEvent }) => {
      startSse();
      sendEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_cut', function: { name: 'deliver_file', arguments: '{"name":"cut.md","content":"not finished' } }] } }] });
      await delay(30);
      res.destroy();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn({ model: { apiFormat: 'openai-completions' } });
  assert.ok(result.error);
  assert.equal(result.events.filter(e => e.phase === 'started').length, 0);
  assert.equal(w.files().length, 0);
});

test('V2-01 disconnect after a completed tool call never executes the tool a second time', async t => {
  const broker = await createFakeBroker({
    handler: async ({ index, res, startSse, sendEvent, endSse }) => {
      startSse();
      if (index === 0) {
        sendEvent(CALL('call_deliver', 'deliver_file', { name: 'report.md', content: 'first-execution-only' }));
        endSse();
        return;
      }
      sendEvent({ type: 'response.output_text.delta', delta: 'follow-up partial' });
      await delay(30);
      res.destroy();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.ok(result.error);
  assert.equal(w.files().length, 1);
  assert.equal(w.store.read(w.files()[0].id).text, 'first-execution-only');
  assert.equal(result.events.filter(e => e.phase === 'finished' && e.name === 'deliver_file' && e.status === 'completed').length, 1);
  assert.equal(result.events.filter(e => e.phase === 'started' && e.name === 'deliver_file').length, 1);
});

test('V2-01 HTTP 429/500/502/503 fail without leaking provider bodies or retrying tool side effects', async t => {
  for (const status of [429, 500, 502, 503]) {
    const secret = 'provider-secret-body-' + status;
    const broker = await createFakeBroker({
      handler: async ({ res }) => {
        const body = JSON.stringify({ error: secret });
        res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
        res.end(body);
      },
    });
    const w = createModelWorld(broker);
    const result = await w.runTurn();
    assert.equal(result.error?.code, 'broker_rejected', 'status ' + status);
    assert.equal(JSON.stringify(result.error).includes(secret), false, 'status ' + status + ' must not leak the body');
    assert.equal(broker.requests.length, 1, 'status ' + status + ' is not retried automatically');
    assert.equal(w.files().length, 0);
    w.close();
    await broker.close();
  }
});

test('V2-01 model returning an unknown tool name is refused without side effects', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent(CALL('call_unknown', 'totally_unknown_tool', {}));
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'unexpected_action');
  assert.equal(result.events.length, 0);
  assert.equal(w.files().length, 0);
});

test('V2-01 model returning non-object tool arguments is invalid_action', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent(CALL('call_badargs', 'deliver_file', '[1,2,3]'));
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'invalid_action');
  assert.equal(result.events.length, 0);
  assert.equal(w.files().length, 0);
});

test('V2-01 context window too small fails before any provider request is sent', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'never' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn({ input: 'x'.repeat(6000), model: { contextWindow: 16, maxTokens: 8 } });
  assert.equal(result.error?.message, 'context_window_too_small');
  assert.equal(broker.requests.length, 0);
});

test('V2-01 provider context_length_exceeded error frame is reported and not retried', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent({ type: 'error', error: { code: 'context_length_exceeded', message: 'too many tokens' } });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const result = await w.runTurn();
  assert.equal(result.error?.message, 'bunny_model_failed');
  assert.equal(broker.requests.length, 1);
  assert.equal(w.files().length, 0);
});

test('V2-01 transient rate-limit error frames retry twice and then fail, later turns recover', async t => {
  let mode = 'ratelimit';
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      if (mode === 'ratelimit') sendEvent({ type: 'error', error: { code: 'rate_limit_exceeded', message: 'slow down' } });
      else sendEvent({ type: 'response.output_text.delta', delta: 'recovered' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const failed = await w.runTurn();
  assert.equal(failed.error?.message, 'bunny_model_failed');
  assert.equal(broker.requests.length, 3, 'two bounded retries after the first transient frame');
  mode = 'ok';
  const ok = await w.runTurn();
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.value, ['recovered']);
  assert.equal(broker.requests.length, 4);
});

test('V2-01 switching model between turns sends each model id and keeps the conversation usable', async t => {
  const broker = await createFakeBroker({
    handler: async ({ index, startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'answer-' + index });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const first = await w.runTurn({ model: { modelId: 'model-a' } });
  const second = await w.runTurn({ model: { modelId: 'model-b' }, input: 'second question' });
  assert.deepEqual(first.value, ['answer-0']);
  assert.deepEqual(second.value, ['answer-1']);
  assert.equal(broker.requests[0].body.modelId, 'model-a');
  assert.equal(broker.requests[1].body.modelId, 'model-b');
});

test('V2-01 reasoning effort switch reaches each request body', async t => {
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse }) => {
      startSse();
      sendEvent({ choices: [{ delta: { content: 'ok' } }] });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  for (const effort of ['high', 'low', 'none']) {
    const result = await w.runTurn({ model: { apiFormat: 'openai-completions', effort } });
    assert.equal(result.error, undefined);
  }
  assert.deepEqual(
    broker.requests.map(r => r.body.request.reasoning_effort),
    ['high', 'low', 'none'],
  );
});

test('V2-01 cancel before the provider answers resolves quickly and a later turn still works', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const broker = await createFakeBroker({
    handler: async ({ req, res, startSse, sendEvent, endSse }) => {
      await Promise.race([gate, new Promise(resolve => req.once('close', resolve))]);
      release();
      if (res.destroyed || res.writableEnded) return;
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'late' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const controller = new AbortController();
  const started = performance.now();
  const pending = w.runTurn({ signal: controller.signal });
  await broker.waitForRequests(1);
  controller.abort();
  const result = await pending;
  const elapsed = performance.now() - started;
  assert.ok(result.error, 'cancelled turn must not report success');
  assert.equal(result.error.code, 'broker_cancelled');
  assert.equal(result.value, undefined);
  assert.ok(elapsed < 750, 'cancel must not wait for the slow provider, took ' + elapsed.toFixed(0) + 'ms');
  const next = await w.runTurn();
  assert.equal(next.error, undefined);
  assert.deepEqual(next.value, ['late']);
});

test('V2-01 a late response after cancel cannot overwrite the next turn state', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let index = 0;
  const broker = await createFakeBroker({
    handler: async ({ startSse, sendEvent, endSse, res }) => {
      const my = index++;
      if (my === 0) {
        await gate;
        if (!res.destroyed && !res.writableEnded) {
          startSse();
          sendEvent({ type: 'response.output_text.delta', delta: 'stale-late-answer' });
          endSse();
        }
        return;
      }
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'fresh-answer' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const w = createModelWorld(broker);
  t.after(() => w.close());
  const controller = new AbortController();
  const first = w.runTurn({ signal: controller.signal });
  await broker.waitForRequests(1);
  controller.abort();
  await first;
  const second = await w.runTurn({ input: 'new question' });
  assert.equal(second.error, undefined);
  assert.deepEqual(second.value, ['fresh-answer']);
  release();
  await delay(30);
  assert.deepEqual(w.turns[0].value, undefined, 'cancelled turn stays without value');
  assert.deepEqual(w.turns[1].value, ['fresh-answer'], 'new turn keeps its own answer');
  assert.equal(w.files().length, 0);
});

test('V2-01 model timeout closes the real socket before a late frame', { timeout: 20000 }, async () => {
  const timedOut = await runNativeFdScenario('timeout');
  assert.equal(timedOut.code, 'broker_stream_failed');
  assert.equal(timedOut.authenticated, true);
  assert.equal(timedOut.serverClosed, true);
  assert.ok(timedOut.elapsedMs >= 100);
  const cancelled = await runNativeFdScenario('cancel-late');
  assert.equal(cancelled.code, 'broker_cancelled');
  assert.equal(cancelled.wroteLate, false);
  assert.equal(cancelled.serverClosed, true);
});
