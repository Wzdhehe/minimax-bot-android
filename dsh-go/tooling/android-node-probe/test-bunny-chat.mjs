// SPDX-License-Identifier: AGPL-3.0-only
// Two fresh Linux Node processes sharing only the granted SQLite files.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const [, script, library, wrapper, bundle, phase] = process.argv;
if (phase) {
  const require = createRequire(import.meta.url);
  const probe = require(bundle);
  const module = { exports: {} }, addon = { exports: {} };
  process.dlopen(addon, library);
  new Function('require', 'module', 'exports', fs.readFileSync(wrapper, 'utf8'))(require, module, module.exports);
  addon.exports.setFdVfs(3,4,5,6,7,8,9,10);
  for (let fd = 3; fd <= 10; fd++) fs.closeSync(fd);
  const calls = [], cancelled = [];
  const report = await probe.run({ Database: module.exports, nativeBinding: addon.exports,
    first: phase === 'first', providerId: 'fixture', binding: {
      open(id, body) { calls.push({ id, ...JSON.parse(body) }); return 10 + calls.length; },
      cancel(id) { cancelled.push(id); },
    } });
  if (phase === 'first') {
    assert.equal(calls.length, 3);
    assert.deepEqual(cancelled, [calls[1].id]);
    assert.deepEqual(calls[2].messages.map(m => m.content).slice(1), ['BUNNY FIRST','hello world','BUNNY NEXT']);
    assert.equal(calls[2].messages[0].role, 'system');
  } else assert.equal(calls.length, 0);
  process.stdout.write(report.sessionId);
} else {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-model-'));
  const fds = [];
  try {
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(dir, String(i)), 'wx+', 0o600));
    let root;
    for (const step of ['first', 'reopen']) {
      const child = spawn(process.execPath, [script, library, wrapper, bundle, step], {
        env: {}, timeout: 15000, stdio: ['ignore','pipe','inherit', ...fds, 'pipe','pipe','pipe'],
      });
      const frame = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n';
      let output = '';
      child.stdout.on('data', bytes => { output += bytes; });
      for (let fd = 11; fd <= 13; fd++) {
        const socket = child.stdio[fd];
        socket.on('error', error => { if (error.code !== 'ECONNRESET') throw error; });
        if (step === 'reopen') { socket.end(); continue; }
        socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\n' + frame('hello'));
        if (fd !== 12) socket.end(frame(' world') + 'data: [DONE]\n\n');
      }
      assert.equal((await once(child, 'close'))[0], 0);
      assert.ok(output);
      if (root) assert.equal(output, root);
      root = output;
    }
    console.log('PASS: Bunny Space, granted model sockets, SSE, exact abort, next turn context, fresh process history');
  } finally {
    fds.forEach(fd => fs.closeSync(fd));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
