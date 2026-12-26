// SPDX-License-Identifier: AGPL-3.0-only
// Reusable provider-transport fault scripts for V2. Each helper only writes
// loopback SSE frames; the product parsing, retry and tool loop stay real.
import { responsesFunctionCall, responsesTextEvents } from '../../fixtures/fake-broker.mjs';

export const textEvents = (text, opts) => responsesTextEvents(text, opts);
export const toolCall = (callId, name, args) => responsesFunctionCall({ callId, name, args });

export function sseText(text) {
  return { startSse: true, events: responsesTextEvents(text) };
}

// write a raw SSE frame built from arbitrary bytes, optionally split inside a
// multi-byte UTF-8 sequence to prove the byte stream is not decoded per chunk.
export async function writeSplitUtf8(res, frame, splitOffset) {
  const bytes = Buffer.from(frame, 'utf8');
  const first = splitOffset ?? Math.max(1, bytes.findIndex(byte => byte >= 0x80) + 2);
  res.write(bytes.subarray(0, first));
  await new Promise(resolve => setTimeout(resolve, 15));
  res.write(bytes.subarray(first));
}

export function completionsChunk(delta) {
  return { choices: [{ delta }] };
}
