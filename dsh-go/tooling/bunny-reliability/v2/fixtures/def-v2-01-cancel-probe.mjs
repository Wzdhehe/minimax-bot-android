#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// DEF-V2-01 minimal reproduction (not part of the green V2 suite):
// caller cancellation through coordinate()/streamSafely must keep the stable
// broker_cancelled code that the broker client itself already produces.
import { createFakeBroker } from '../../fixtures/fake-broker.mjs';
import { createModelWorld } from '../helpers/model-world.mjs';
import { createModelBrokerClient } from '../../../../runtime/minimax-bot-host/model-broker.mjs';

function describe(error) {
  if (!error) return null;
  return {
    name: error.name, code: error.code, message: error.message,
    constructor: error.constructor?.name ?? null,
    isDOMException: typeof DOMException !== 'undefined' && error instanceof DOMException,
  };
}

async function gatedBroker() {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const broker = await createFakeBroker({
    handler: async ({ req, res, startSse, sendEvent, endSse, record }) => {
      await Promise.race([gate, new Promise(resolve => {
        req.once('close', resolve); res.once('close', resolve);
      })]);
      release();
      if (req.aborted || req.destroyed || res.destroyed || res.writableEnded) {
        record.lateSkipped = true;
        return;
      }
      startSse();
      sendEvent({ type: 'response.output_text.delta', delta: 'late' });
      endSse();
    },
  });
  return { broker, release: () => release() };
}

const report = { defect: 'DEF-V2-01', baseline: '7017a4b6ed7abbd4a568900c9792be33e70b8220', cases: {} };

// Case 1: through the product action loop (coordinate -> streamSafely).
{
  const { broker, release } = await gatedBroker();
  const world = createModelWorld(broker, { sessionId: 'def-v2-01' });
  const controller = new AbortController();
  const started = performance.now();
  const pending = world.runTurn({ signal: controller.signal });
  await broker.waitForRequests(1);
  controller.abort();
  const result = await pending;
  const elapsedMs = performance.now() - started;
  release();
  await new Promise(resolve => setTimeout(resolve, 40));
  report.cases.viaCoordinate = {
    error: describe(result.error), value: result.value ?? null,
    elapsedMs: Math.round(elapsedMs), requests: broker.requests.length,
    lateSkipped: broker.requests[0]?.lateSkipped === true,
    files: world.files().length, events: result.events.length,
  };
  world.close();
  await broker.close();
}

// Case 2: direct broker client control, same abort timing.
{
  const { broker, release } = await gatedBroker();
  const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
  const controller = new AbortController();
  const pending = client.stream({
    providerId: 'test-provider', modelId: 'test-model',
    messages: [{ role: 'user', content: 'x' }], signal: controller.signal, onEvent() {},
  }).catch(error => ({ error }));
  await broker.waitForRequests(1);
  controller.abort();
  const outcome = await pending;
  release();
  report.cases.directClient = {
    error: describe(outcome?.error), requests: broker.requests.length,
  };
  await broker.close();
}

report.expected = 'viaCoordinate.error.code === "broker_cancelled"';
report.observed = report.cases.viaCoordinate.error?.code ?? null;
report.reproduced = report.cases.viaCoordinate.error?.code !== 'broker_cancelled';
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
process.exitCode = report.reproduced ? 1 : 0;
