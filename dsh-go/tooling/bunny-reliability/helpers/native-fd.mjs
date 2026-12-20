// SPDX-License-Identifier: AGPL-3.0-only
// Runs the product model-fd-client in a child with a preconnected TCP socket
// passed as FD 3. Models the native model boundary without Android/JNI proof.
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const helper = fileURLToPath(new URL('../fixtures/native-fd-child.mjs', import.meta.url));
const SSE_HEADERS = 'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\nConnection: close\r\n\r\n';

export async function runNativeFdScenario(mode, { timeoutMs = 5000 } = {}) {
  const state = { authenticated: false, closed: false, wroteLate: false };
  let upstream;
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const server = createServer(socket => {
    upstream = socket;
    socket.on('error', () => {});
    socket.once('close', () => { state.closed = true; resolveClosed(); });
    let request = '';
    socket.on('data', bytes => {
      request += bytes.toString('utf8');
      if (!request.endsWith('\r\n\r\n')) return;
      state.authenticated = request.includes('Authorization: Bearer reliability-native-token\r\n');
      if (mode === 'timeout') return; // Never send headers: exercise the first-packet deadline.
      if (mode === 'cancel-late') {
        socket.write(SSE_HEADERS + 'data: {"delta":"first"}\n\n');
        const timer = setTimeout(() => {
          if (socket.destroyed) return;
          state.wroteLate = true;
          try { socket.write('data: {"delta":"late"}\n\ndata: [DONE]\n\n'); } catch {}
        }, 200);
        timer.unref?.();
        return;
      }
      socket.end(SSE_HEADERS + 'data: {"delta":"first"}\n\n' +
        'data: {"delta":"second"}\n\ndata: [DONE]\n\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const owner = connect(server.address().port, '127.0.0.1');
  owner.on('error', () => {});
  await once(owner, 'connect');
  owner.pause();
  const child = spawn(process.execPath, [helper, mode], {
    stdio: ['ignore', 'pipe', 'pipe', owner, 'ipc'],
  });
  const ready = once(child, 'message');
  const childDone = once(child, 'exit');
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const startedAt = performance.now();
  const watchdog = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
  watchdog.unref?.();
  let result;
  try {
    // Start late-event timing after module loading, even on a busy host.
    await Promise.race([ready, childDone.then(() => { throw Error('FD child exited before ready'); })]);
    owner.write('POST /v1/model/stream HTTP/1.1\r\nAuthorization: Bearer reliability-native-token\r\n\r\n', () => owner.destroy());
    const [exitCode] = await childDone;
    const elapsedMs = performance.now() - startedAt;
    if (exitCode !== 0) throw Error('native fd child failed: ' + stderr);
    const closedWait = new Promise(resolve => {
      const timer = setTimeout(resolve, 1000);
      timer.unref?.();
      closed.then(() => { clearTimeout(timer); resolve(); });
    });
    await closedWait;
    result = {
      ...JSON.parse(stdout.trim() || '{}'),
      elapsedMs,
      serverClosed: state.closed,
      authenticated: state.authenticated,
      wroteLate: state.wroteLate,
      stderr,
    };
  } finally {
    clearTimeout(watchdog);
    try { child.kill('SIGKILL'); } catch {}
    owner.destroy();
    upstream?.destroy();
    await new Promise(resolve => server.close(resolve));
  }
  return result;
}
