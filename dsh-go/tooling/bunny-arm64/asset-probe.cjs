// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic JNI bridge in a disposable Linux Node process. Uses the real bootstrap.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const entry = process.argv[2] || path.resolve(__dirname, '../../runtime/native-node/bootstrap.cjs');
const lengths = [1966470, 468598];
const sources = {
  'runtime': 'export const startMobileBotRuntime = globalThis.mockRuntime;',
  'filesystem': 'export const installMobileFilesystem = globalThis.mockFilesystem;',
  'resources': '[]', 'sqlite-wrapper': 'module.exports = {};',
};
const views = new Map();
let loader;
const modules = require('node:module');
const original = modules.registerHooks;
modules.registerHooks = hooks => {
  loader = hooks;
  return original.call(modules, hooks);
};
const bridge = {
  waitForStop: () => new Promise(() => {}),
  progress() {}, failed() { process.exitCode = 1; },
  read(key) {
    assert(Object.hasOwn(sources, key));
    const length = key === 'runtime' ? lengths[0] : key === 'filesystem' ? lengths[1] : sources[key].length;
    const ByteArray = key === 'runtime' && !process.argv[2]
      ? require('node:vm').runInNewContext('Uint8Array') : Uint8Array;
    const bytes = new ByteArray(length + 2).fill(0x21).subarray(1, length+1);
    bytes.fill(32);
    bytes.set(Buffer.from(sources[key]));
    views.set(key, bytes);
    return bytes;
  },
};
globalThis.mockFilesystem = ({code,assets}) => {
  assert.deepEqual(assets, []);
  const bytes = views.get('runtime');
  assert.equal(code.length, bytes.length);
  assert.equal(code.compare(bytes), 0);
  if (!process.argv[2]) {
    assert.equal(code.buffer, bytes.buffer);
    assert.equal(code.byteOffset, 1);
  }
  return {close() {}};
};
globalThis.mockRuntime = async () => {
  assert.equal(views.size,4);
  views.clear();
  // Cached dynamic imports may bypass load. Call the captured hook directly.
  if (!process.argv[2]) {
    for (const key of ['runtime','filesystem']) {
      const loaded = loader.load('file:///mbot-code/'+key+'.mjs', {}, () => assert.fail());
      assert.equal(loaded.source.buffer, views.get(key).buffer);
      assert.equal(loaded.source.byteOffset, 1);
      assert.ok(loaded.source.toString().startsWith(sources[key]));
    }
    views.clear();
  }
  for (let i=0; i<4; i++) {
    await new Promise(setImmediate);
    global.gc();
  }
  console.log(JSON.stringify({kind:'host-mock', idleArrayBuffers:process.memoryUsage().arrayBuffers}));
  return {done:Promise.resolve(), close() {}};
};
process._linkedBinding = name => name === 'mbot_product_bridge' ? bridge : {};
process.dlopen = () => {};
require(entry);
