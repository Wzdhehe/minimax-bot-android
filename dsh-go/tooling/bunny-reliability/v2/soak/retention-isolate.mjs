#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V2.4 retention isolation. Compares loopback requests to a fresh ephemeral
// origin (new fake broker port every iteration) against a single reused origin.
// Run with: node --expose-gc retention-isolate.mjs
import { createFakeBroker, responsesTextEvents } from '../../fixtures/fake-broker.mjs';
import { createModelBrokerClient } from '../../../../runtime/minimax-bot-host/model-broker.mjs';

function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}
if (typeof global.gc !== 'function') { console.error('requires --expose-gc'); process.exit(2); }
const iterations = Number(option('iterations', '120'));
const sampleEvery = Number(option('sample', '30'));
const textHandler = async ({ startSse, sendEvent, endSse }) => {
  startSse();
  for (const event of responsesTextEvents('ok')) sendEvent(event);
  endSse();
};
async function turn(baseUrl) {
  const client = createModelBrokerClient({ baseUrl, token: 'reliability-test-token' });
  await client.stream({ providerId: 'test-provider', modelId: 'test-model', messages: [{ role: 'user', content: 'hi' }] });
}
function snapshot() {
  global.gc(); global.gc();
  const memory = process.memoryUsage();
  return { heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, rssBytes: memory.rss };
}
async function sample(name, run) {
  for (let i = 0; i < 8; i++) await run();
  const base = snapshot();
  const samples = [{ iteration: 0, ...base }];
  for (let i = 8; i < iterations; i++) {
    await run();
    const done = i + 1 - 8;
    if (done % sampleEvery === 0 || i + 1 === iterations) samples.push({ iteration: done, ...snapshot() });
  }
  const last = samples.at(-1);
  return {
    name, iterations, baseline: base, afterGc: last,
    heapGrowthBytesAfterGc: last.heapUsedBytes - base.heapUsedBytes,
    retainedBytesPerIteration: Math.round((last.heapUsedBytes - base.heapUsedBytes) / Math.max(1, iterations - 8)),
    samples,
  };
}
const results = [];
results.push(await sample('broker-only', async () => {
  const broker = await createFakeBroker({ handler: textHandler });
  await broker.close();
}));
results.push(await sample('fresh-origin-fetch', async () => {
  const broker = await createFakeBroker({ handler: textHandler });
  try { await turn(broker.baseUrl); } finally { await broker.close(); }
}));
const shared = await createFakeBroker({ handler: textHandler });
try {
  results.push(await sample('reused-origin-fetch', async () => {
    await turn(shared.baseUrl);
  }));
} finally { await shared.close(); }
console.log(JSON.stringify({
  schemaVersion: 1, suite: 'v2-soak-retention-isolate', generatedAt: new Date().toISOString(),
  node: process.version, iterations, sampleEvery, forcedGc: true, results,
}, null, 2));
