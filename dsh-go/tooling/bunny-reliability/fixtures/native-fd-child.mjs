// SPDX-License-Identifier: AGPL-3.0-only
// Test child for the real native FD reader. FD 3 is supplied through spawn's
// descriptor table; it never opens a path, endpoint or credential.
import { streamNativeModelFd } from '../../../runtime/minimax-bot-host/model-fd-client.mjs';

const mode = process.argv[2] || 'normal';
const controller = new AbortController();
const events = [];
let code = 'done';
let timer;
try {
  process.send?.("ready");
  process.disconnect?.();
  await streamNativeModelFd({
    fd: 3,
    signal: controller.signal,
    timeoutMs: mode === 'timeout' ? 120 : 3000,
    async onEvent(event) {
      events.push(event);
      if (mode === 'cancel-late') controller.abort();
    },
  });
} catch (error) {
  code = error?.code ?? 'unexpected_failure';
} finally {
  if (timer) clearTimeout(timer);
}
process.stdout.write(JSON.stringify({ code, events }) + '\n');
