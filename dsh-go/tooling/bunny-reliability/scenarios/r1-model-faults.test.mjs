// SPDX-License-Identifier: AGPL-3.0-only
// R1: controlled local fake provider/broker faults through the real action loop
// and real model broker client. No paid model, real credential or Android claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate } from '../../android-node-probe/bunny-actions.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import { createFakeBroker, responsesFunctionCall, responsesTextEvents } from '../fixtures/fake-broker.mjs';
import { runNativeFdScenario } from '../helpers/native-fd.mjs';
import { attachTransactions, waitFor, delay } from '../helpers/common.mjs';

const model = {
  providerId: 'test-provider',
  modelId: 'test-model',
  apiFormat: 'openai-responses',
  contextWindow: 128000,
  maxTokens: 2048,
};

function makeHarness(broker, received) {
  const db = attachTransactions(new DatabaseSync(':memory:'));
  const store = createDeliverableStore({ db });
  const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
  const eventsLog = [];
  async function runTurn({ input = 'Do the work', signal, runOverrides = {} } = {}) {
    const controller = new AbortController();
    const activeSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const events = [];
    eventsLog.push(events);
    const run = {
      role: 'task', model, source: { kind: 'task', sessionId: 'A' },
      permissionMode: 'default', ...runOverrides,
    };
    const options = {
      client: received ? { stream(options) {
        return client.stream({ ...options, onEvent(event) {
          received(event);
          return options.onEvent(event);
        } });
      } } : client,
      input: [{ role: 'user', content: input }],
      files: { store, taskSource: 'task:A' },
      signal: activeSignal,
      check() { activeSignal.throwIfAborted(); },
      onToolCall: event => events.push(event),
    };
    const value = await coordinate(run, options, () => {});
    return { value, events, run };
  }
  async function assertNoResidualSockets() {
    await waitFor(() => broker.openSockets === 0, { attempts: 200, message: 'broker sockets to close' });
  }
  async function assertNoActiveRequests() {
    await waitFor(() => broker.active === 0, { attempts: 200, message: 'broker requests to finish' });
  }
  return { db, store, runTurn, assertNoResidualSockets, assertNoActiveRequests, eventsLog };
}

test('R1 HTTP 429/500/502/503 never retries automatically or leaks provider bodies', async t => {
  for (const status of [429, 500, 502, 503]) {
    const secret = 'sk-fake-secret-must-not-leak-' + status;
    const broker = await createFakeBroker({
      async handler({ res }) {
        const body = JSON.stringify({ error: secret });
        res.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          connection: 'close',
        });
        res.end(body);
      },
    });
    t.after(() => broker.close());
    const h = makeHarness(broker);
    await assert.rejects(h.runTurn(), error => {
      assert.equal(error.code, 'broker_rejected');
      assert.equal(String(error.message).includes(secret), false);
      assert.equal(JSON.stringify(error).includes(secret), false);
      return true;
    });
    assert.equal(broker.requests.length, 1, 'one submitted turn means exactly one provider request');
    assert.deepEqual(h.store.list({}).files, []);
    await h.assertNoResidualSockets();
    h.db.close();
  }
});

test('R1 SSE disconnect, malformed framing and empty replies fail without side effects', async t => {
  let observed = false;
  const cases = [
    {
      name: 'mid-stream disconnect',
      expect: 'broker_stream_failed',
      async handler({ res, startSse, sendEvent }) {
        startSse();
        sendEvent(responsesTextEvents('partial')[0]);
        await waitFor(() => observed, { message: 'client to receive first SSE event' });
        res.destroy();
      },
    },
    {
      name: 'invalid JSON frame',
      expect: 'broker_invalid_response',
      async handler({ res, startSse, sendRaw, endSse }) {
        startSse();
        sendRaw('data: {not-json}\n\n');
        endSse();
      },
    },
    {
      name: 'wrong content type',
      expect: 'broker_invalid_response',
      async handler({ res }) {
        const body = 'data: [DONE]\n\n';
        res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
        res.end(body);
      },
    },
    {
      name: 'missing DONE under framed protocol',
      expect: 'broker_stream_failed',
      async handler({ res, startSse, sendEvent }) {
        startSse();
        sendEvent(responsesTextEvents('partial')[0]);
        res.end();
      },
    },
    {
      name: 'empty reply',
      expect: 'bunny_empty_reply',
      async handler({ startSse, endSse }) {
        startSse();
        endSse();
      },
    },
  ];
  for (const item of cases) {
    const broker = await createFakeBroker({ handler: item.handler });
    t.after(() => broker.close());
    observed = false;
    const h = makeHarness(broker, () => { observed = true; });
    await assert.rejects(h.runTurn(), { message: item.expect }, item.name);
    assert.equal(broker.requests.length, 1, item.name + ': no automatic retry');
    assert.deepEqual(h.store.list({}).files, [], item.name + ': no tool side effect');
    await h.assertNoResidualSockets();
    h.db.close();
  }
});

test('R1 incomplete tool arguments JSON is rejected before any tool executes', async t => {
  const broker = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      startSse();
      sendEvent(responsesFunctionCall({ callId: 'call_bad', name: 'deliver_file', args: '{"name":"broken.md"' }));
      endSse();
    },
  });
  t.after(() => broker.close());
  const h = makeHarness(broker);
  await assert.rejects(h.runTurn(), { message: 'invalid_action' });
  assert.equal(broker.requests.length, 1);
  assert.deepEqual(h.store.list({}).files, []);
  assert.equal(h.eventsLog[0].length, 0);
  await h.assertNoResidualSockets();
  h.db.close();
});

test('R1 cancel wins over late provider response and releases the connection', async t => {
  let releaseHandler;
  const gate = new Promise(resolve => { releaseHandler = resolve; });
  const broker = await createFakeBroker({
    async handler({ req, res, startSse, sendEvent, endSse, record }) {
      await Promise.race([gate, new Promise(resolve => {
        req.once('aborted', resolve);
        req.once('close', resolve);
        res.once('close', resolve);
      })]);
      if (req.aborted || req.destroyed || res.destroyed || res.writableEnded) {
        record.lateSkipped = true;
        return;
      }
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'late' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const h = makeHarness(broker);
  const controller = new AbortController();
  const started = performance.now();
  const pending = h.runTurn({ signal: controller.signal });
  await broker.waitForRequests(1);
  controller.abort();
  await assert.rejects(pending, error => {
    assert.equal(error.code, 'broker_cancelled');
    return true;
  });
  const cancelledInMs = performance.now() - started;
  assert.ok(cancelledInMs < 750, 'cancel must not wait for a slow provider');
  releaseHandler();
  await delay(40);
  assert.equal(broker.requests.length, 1);
  assert.deepEqual(h.eventsLog[0], []);
  assert.deepEqual(h.store.list({}).files, []);
  assert.equal(broker.requests[0].lateSkipped, true, 'aborted request must be observed before any late write');
  // Node's built-in fetch keeps one bounded, reusable keep-alive connection in
  // its pool after an abort. Assert the request/response itself finished and
  // its connection closed; real socket closure under cancellation is proven
  // separately through the native FD transport case below.
  await h.assertNoActiveRequests();
  await waitFor(() => broker.closedSockets >= 1, { attempts: 200, message: 'aborted connection to close' });
  h.db.close();
});

test('R1 consecutive failures recover on a later explicit turn, never inside the failed turn', async t => {
  const broker = await createFakeBroker({
    async handler({ index, res, startSse, sendEvent, endSse }) {
      if (index === 0) {
        res.writeHead(500, { 'content-type': 'text/plain', connection: 'close' });
        res.end('temporary-1');
        return;
      }
      if (index === 1) {
        res.writeHead(503, { 'content-type': 'text/plain', connection: 'close' });
        res.end('temporary-2');
        return;
      }
      startSse();
      for (const event of responsesTextEvents('recovered after two failures', { chunks: 2 })) sendEvent(event);
      endSse();
    },
  });
  t.after(() => broker.close());
  const h = makeHarness(broker);
  await assert.rejects(h.runTurn({ input: 'turn 1' }), { code: 'broker_rejected' });
  await assert.rejects(h.runTurn({ input: 'turn 2' }), { code: 'broker_rejected' });
  assert.equal(broker.requests.length, 2, 'each failure is one explicit user turn, no hidden retry');
  const recovered = await h.runTurn({ input: 'turn 3' });
  assert.deepEqual(recovered.value, ['recovered after two failures']);
  assert.equal(broker.requests.length, 3);
  await h.assertNoResidualSockets();
  h.db.close();
});

test('R1 disconnect after tool execution does not execute the completed tool twice', async t => {
  let receivedPartial = false;
  const broker = await createFakeBroker({
    async handler({ index, res, startSse, sendEvent, endSse }) {
      if (index === 0) {
        startSse();
        sendEvent(responsesFunctionCall({
          callId: 'call_deliver', name: 'deliver_file',
          args: { name: 'report.md', content: 'first-execution-only' },
        }));
        endSse();
        return;
      }
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'second turn partial' });
      await waitFor(() => receivedPartial, { message: 'client to receive follow-up SSE event' });
      res.destroy();
    },
  });
  t.after(() => broker.close());
  const h = makeHarness(broker, event => {
    if (event.delta === 'second turn partial') receivedPartial = true;
  });
  await assert.rejects(h.runTurn(), { code: 'broker_stream_failed' });
  assert.equal(broker.requests.length, 2);
  const files = h.store.list({}).files;
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'report.md');
  assert.equal(h.store.read(files[0].id).text, 'first-execution-only');
  const finished = h.eventsLog[0].filter(event => event.phase === 'finished' && event.name === 'deliver_file');
  assert.equal(finished.length, 1);
  assert.equal(finished[0].status, 'completed');
  await h.assertNoResidualSockets();
  h.db.close();
});

test('R1 duplicate complete SSE tool event is de-duplicated before tool execution', async t => {
  const broker = await createFakeBroker({
    async handler({ index, startSse, sendEvent, endSse }) {
      if (index === 0) {
        startSse();
        const call = responsesFunctionCall({ callId: 'call_dup', name: 'list_deliverables', args: {} });
        sendEvent(call);
        sendEvent(call); // duplicate complete event for the same call ID
        endSse();
        return;
      }
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'done' });
      endSse();
    },
  });
  t.after(() => broker.close());
  const h = makeHarness(broker);
  const result = await h.runTurn();
  assert.deepEqual(result.value, ['done']);
  const started = result.events.filter(event => event.phase === 'started' && event.name === 'list_deliverables');
  assert.equal(started.length, 1, 'duplicate transport event must not start the same tool twice');
  h.db.close();
});

test('R1 native FD deadline and cancel close the real socket before a late frame', { timeout: 15000 }, async () => {
  const timedOut = await runNativeFdScenario('timeout');
  assert.equal(timedOut.code, 'broker_stream_failed');
  assert.equal(timedOut.authenticated, true);
  assert.equal(timedOut.serverClosed, true);
  assert.ok(timedOut.elapsedMs >= 100, 'deadline was actually applied');

  const cancelled = await runNativeFdScenario('cancel-late');
  assert.equal(cancelled.code, 'broker_cancelled');
  assert.deepEqual(cancelled.events, [{ delta: 'first' }]);
  assert.equal(cancelled.serverClosed, true);
  assert.equal(cancelled.wroteLate, false, 'socket was closed before the scheduled late frame');
});
