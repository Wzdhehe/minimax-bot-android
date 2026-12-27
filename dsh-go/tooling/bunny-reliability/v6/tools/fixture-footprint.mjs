// SPDX-License-Identifier: AGPL-3.0-only
// Measures the per-entry V8 heap cost of the synthetic ask-string map used by
// the Stage 3 lifecycle fixture (the only fixture structure that grows with
// rounds in track A). This quantifies how much of observed heap growth is
// harness memory, not product memory. Run with --expose-gc.
// Usage: node --expose-gc tools/fixture-footprint.mjs [--entries=20000] [--payload=fixture|uuid] [--name=result.json]
import { makePermissionAsk } from '../helpers/world.mjs';
import { memorySnapshot, gcIfAvailable, writeResult, parseArgs } from '../helpers/env.mjs';

const args = parseArgs();
const N = Number(args.entries ?? 20000);
const payload = args.payload === 'uuid' ? 'uuid' : 'fixture';
const outName = args.name ?? 'fixture-footprint.json';
// Track A uses requestId = 'perm_' + randomUUID() (41 chars, payload 586 chars);
// the original measurement used the shorter 'perm_fixture-i' (559 chars).
const uuidId = 'perm_' + '00000000-0000-4000-8000-000000000000';
for (let i = 0; i < 3; i++) { if (gcIfAvailable()) gcIfAvailable(); }
const before = memorySnapshot();
const map = new Map();
const sample = [];
for (let i = 0; i < N; i++) {
  const ask = makePermissionAsk(1_800_000_000_000, { requestId: payload === 'uuid' ? uuidId : 'perm_fixture-' + i });
  const text = JSON.stringify({ ask });
  map.set('m-ask-' + i, text);
  if (i === 0) sample.push(text.length);
}
const filled = memorySnapshot();
for (let i = 0; i < 3; i++) { if (gcIfAvailable()) gcIfAvailable(); }
const after = memorySnapshot();
// Keep the map provably live across the GC by reading it after measurement.
const liveProbe = map.size + ':' + (map.get('m-ask-' + (N - 1)) ?? '').length;
const result = {
  liveProbe,
  generatedAt: new Date().toISOString(), node: process.version, entries: N, payload,
  sampleJsonChars: sample[0],
  heapUsedBefore: before.heapUsed, heapUsedFilled: filled.heapUsed, heapUsedAfterGc: after.heapUsed,
  rssBefore: before.rss, rssAfterGc: after.rss,
  retainedHeapBytes: after.heapUsed - before.heapUsed,
  retainedHeapBytesPerEntry: +((after.heapUsed - before.heapUsed) / N).toFixed(1),
  rssDeltaBytes: after.rss - before.rss,
  note: 'Map<string,string> with the exact JSON.stringify({ask}) payload produced by makePermissionAsk; product code has no equivalent unbounded map.'
    + (payload === 'uuid' ? ' payload=uuid uses the 41-char perm_<uuid> requestId shape used by track A (586-char JSON).' : ''),
};
writeResult(outName, result);
console.log(JSON.stringify(result, null, 2));
