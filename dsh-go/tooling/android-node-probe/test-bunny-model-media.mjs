// SPDX-License-Identifier: AGPL-3.0-only
// P3c checks: large images cross the native bridge as bounded references and
// are materialized only inside Main. Covers media reference validation, the
// four protocol marker shapes, request-budget separation and preview send
// guards. Android materialization itself is not exercised here.
import assert from 'node:assert/strict';
import {
  MODEL_IMAGE_MAX_BYTES,
  MODEL_REQUEST_MAX_BYTES,
  requestByteLength,
  fitRequest,
  payload,
  fileOf,
  toolsForRequest,
  quoteOf,
} from './bunny-actions.mjs';
import { createPreviewSendController } from './bunny-preview.mjs';

const IMG = 'lf_mediaimage000001';
const OTHER = 'lf_othermedia00001';
const tools = toolsForRequest({ role: 'assistant' });

function modelFor(apiFormat, inputs = ['text', 'image']) {
  return {
    providerId: 'p', modelId: 'm', apiFormat, efforts: [],
    contextWindow: 100000, maxTokens: 1000, inputs,
  };
}

const rawImage = {
  name: 'photo.png', mime: 'image/png', local: true, fileId: IMG,
  media: 'image', size: 5 * 1024 * 1024,
};

assert.equal(MODEL_IMAGE_MAX_BYTES, 10 * 1024 * 1024);

// A local image reference is accepted only as an image whose extension, mime
// and active model capability all agree, and never with legacy path fields.
assert.deepEqual(fileOf(rawImage, modelFor('anthropic-messages')), {
  name: 'photo.png', local: true, mime: 'image/png', kind: 'reference',
  media: 'image', size: 5 * 1024 * 1024, localFileId: IMG,
});
assert.equal(fileOf({ ...rawImage, size: undefined }, modelFor('openai-completions')).size, undefined);
assert.throws(
  () => fileOf(rawImage, modelFor('anthropic-messages', ['text'])),
  /unsupported_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, media: 'video' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, name: 'notes.txt', mime: 'text/plain' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, mime: 'image/jpeg' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, path: '/storage/emulated/0/photo.png' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, assetId: 'att-legacy-0001' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
assert.throws(
  () => fileOf({ ...rawImage, fileId: 'photo' }, modelFor('anthropic-messages')),
  /invalid_file/,
);
// Non-media references keep their existing shape and do not need image input.
assert.deepEqual(
  fileOf({ name: 'report.pdf', mime: 'application/pdf', local: true, fileId: OTHER }, modelFor('anthropic-messages', ['text'])),
  { name: 'report.pdf', local: true, mime: 'application/pdf', kind: 'reference', localFileId: OTHER },
);

// Every protocol carries only the small opaque marker. No base64, data URL,
// raw path or demoted <attachment> text may be produced by the JS layer.
const EXPECTED_MARKER = { mbot_media_ref: { id: IMG, mime: 'image/png', name: 'photo.png' } };
for (const apiFormat of ['anthropic-messages', 'google-generative-ai', 'openai-responses', 'openai-completions']) {
  const model = modelFor(apiFormat);
  const file = fileOf(rawImage, model);
  const messages = [{ role: 'user', content: '看看这张图' }];
  const request = fitRequest(model, messages, tools, file, 'assistant');
  const serialized = JSON.stringify(request);
  assert.ok(serialized.includes(JSON.stringify(EXPECTED_MARKER)), apiFormat + ' marker');
  assert.ok(!serialized.includes('base64'), apiFormat + ' has no base64');
  assert.ok(!serialized.includes('data:'), apiFormat + ' has no data url');
  assert.ok(!serialized.includes('/storage/'), apiFormat + ' has no path');
  assert.ok(!serialized.includes('<attachment'), apiFormat + ' is not demoted to text');
  assert.ok(requestByteLength(model, request) < 16384, apiFormat + ' request stays small');
  if (apiFormat === 'anthropic-messages') {
    assert.deepEqual(request.messages[0].content, [{ type: 'text', text: '看看这张图' }, EXPECTED_MARKER]);
  } else if (apiFormat === 'google-generative-ai') {
    assert.deepEqual(request.contents[0].parts, [{ text: '看看这张图' }, EXPECTED_MARKER]);
  } else if (apiFormat === 'openai-responses') {
    assert.deepEqual(request.input[0].content, [{ type: 'input_text', text: '看看这张图' }, EXPECTED_MARKER]);
  } else {
    assert.deepEqual(request.messages[1].content, [{ type: 'text', text: '看看这张图' }, EXPECTED_MARKER]);
  }
}

// A reference survives exact 1 MiB budget math without carrying image bytes:
// image size never enters the serialized request.
{
  const model = modelFor('anthropic-messages');
  const file = fileOf({ ...rawImage, size: MODEL_IMAGE_MAX_BYTES }, model);
  const request = fitRequest(model, [{ role: 'user', content: '识别' }], tools, file, 'assistant');
  assert.ok(requestByteLength(model, request) <= MODEL_REQUEST_MAX_BYTES);
  const big = JSON.stringify(request) + 'x'.repeat(MODEL_REQUEST_MAX_BYTES);
  assert.ok(big.length > MODEL_REQUEST_MAX_BYTES);
}

// Preview send guards: a large image reference is accepted at the 10 MiB edge
// and rejected with stable codes when non-seekable, size unknown or too large.
function previewHarness(localProvider) {
  const submissions = [];
  const runs = [];
  const model = modelFor('anthropic-messages');
  const controller = createPreviewSendController({
    now: () => 1_800_000_000_000,
    timeoutMs: 60_000,
    meta: () => ({}),
    patch: () => {},
    selection: async role => (role === 'assistant' ? model : null),
    permissionMode: () => 'default',
    attachments: { get: () => undefined },
    localProvider,
    quoteOf,
    fileOf,
    permissions: undefined,
    source: () => ({ kind: 'main', sessionId: 's1' }),
    submitText: async (text, id) => {
      submissions.push({ text, id });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart: run => { runs.push(run); },
    onFinish: () => {},
    createId: () => 'run-media-' + (runs.length + 1),
  });
  return { controller, submissions, runs };
}

{
  const harness = previewHarness({
    async info(id) {
      assert.equal(id, IMG);
      return { size: MODEL_IMAGE_MAX_BYTES, seekable: true };
    },
    async read() { throw Error('unexpected_read'); },
  });
  const result = await harness.controller({
    text: '识别大图',
    file: { name: 'photo.png', mime: 'image/png', local: true, fileId: IMG, media: 'image' },
  });
  assert.deepEqual(result, { id: 'run-media-1' });
  assert.equal(harness.submissions.length, 1);
  const run = harness.runs[0];
  assert.equal(run.file.media, 'image');
  assert.equal(run.file.kind, 'reference');
  assert.equal(run.file.localFileId, IMG);
  assert.equal(run.file.size, MODEL_IMAGE_MAX_BYTES);
  assert.equal('base64' in run.file, false);
  assert.equal('path' in run.file, false);
  assert.equal(JSON.stringify(run.attachments).includes('/storage/'), false);
  assert.deepEqual(run.attachments, [{
    id: IMG, name: 'photo.png', mime: 'image/png', size: MODEL_IMAGE_MAX_BYTES,
    seekable: true, kind: 'reference',
  }]);
}

for (const [info, code] of [
  [{ size: MODEL_IMAGE_MAX_BYTES + 1, seekable: true }, 'file_too_large'],
  [{ size: 1024, seekable: false }, 'not_seekable'],
  [{ size: null, seekable: true }, 'size_unknown'],
  [{ size: 0, seekable: true }, 'size_unknown'],
]) {
  const harness = previewHarness({
    async info() { return info; },
    async read() { throw Error('unexpected_read'); },
  });
  const error = await harness.controller({
    text: '识别大图',
    file: { name: 'photo.png', mime: 'image/png', local: true, fileId: IMG, media: 'image' },
  }).then(() => null, value => value);
  assert.ok(error, code + ' must reject');
  assert.equal(error.message, code);
  assert.equal(harness.submissions.length, 0, code + ' must not submit');
  assert.equal(harness.runs.length, 0);
}

console.log('PASS: P3c media references, protocol markers, budget separation and preview guards');
