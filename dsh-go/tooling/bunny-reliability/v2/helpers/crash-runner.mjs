// SPDX-License-Identifier: AGPL-3.0-only
// Spawns the V2 crash child, waits for its durable marker, SIGKILLs it, then
// spawns a fresh recovery process on the same SQLite/state files and returns
// both what the product recovered and whether invariants held.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, delay } from '../../helpers/common.mjs';

const childScript = fileURLToPath(new URL('../fixtures/crash-v2-child.mjs', import.meta.url));

export const CRASH_STAGES = [
  'before_create', 'after_create', 'running', 'approval_waiting',
  'approval_resolved', 'approval_denied', 'completed', 'compaction_committed',
];

function spawnChild(mode, env) {
  const child = spawn(process.execPath, ['--max-old-space-size=1024', childScript], {
    env: { ...process.env, ...env, BUNNY_V2_MODE: mode },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let settled = false;
  const exited = new Promise(resolve => {
    child.once('error', error => { if (!settled) { settled = true; resolve({ code: null, signal: null, error: String(error.message) }); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; resolve({ code, signal }); } });
  });
  return { child, exited, getStdout: () => stdout, getStderr: () => stderr };
}

async function withTimeout(promise, ms, onTimeout) {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true, ...(onTimeout?.() ?? {}) }), ms); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}

export async function waitMarker(path, stage, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path)) {
      try {
        const value = JSON.parse(readFileSync(path, 'utf8'));
        if (value.phase === stage) return value;
      } catch { /* the child may still be writing the marker */ }
    }
    if (Date.now() > deadline) throw Error('timed out waiting for marker phase ' + stage);
    await delay(5);
  }
}

export async function crashInjection({ stage, iter = 0, jitterMs }) {
  const temp = makeTempDir('v2-crash-');
  const env = {
    BUNNY_V2_DB: join(temp.directory, 'bunny.sqlite'),
    BUNNY_V2_STATE: join(temp.directory, 'state.json'),
    BUNNY_V2_MARKER: join(temp.directory, 'marker.json'),
    BUNNY_V2_OUT: join(temp.directory, 'out.json'),
    BUNNY_V2_TASK: 'crash-task', BUNNY_V2_ITER: String(iter), BUNNY_V2_STAGE: stage,
  };
  let crash = null, recover = null;
  try {
    crash = spawnChild('crash', env);
    try {
      await waitMarker(env.BUNNY_V2_MARKER, stage, 15000);
    } catch (error) {
      crash.child.kill('SIGKILL');
      await crash.exited;
      throw Error(stage + ': crash child never reached the stage: ' + crash.getStderr().slice(0, 400));
    }
    const jitter = jitterMs ?? Math.floor(Math.random() * 12);
    if (jitter) await delay(jitter);
    crash.child.kill('SIGKILL');
    const crashExit = await withTimeout(crash.exited, 5000, () => {});
    if (crashExit.timedOut) { crash.child.kill('SIGKILL'); }
    const killed = crashExit.signal === 'SIGKILL' || (crashExit.code !== 0 && crashExit.code != null);

    recover = spawnChild('recover', env);
    const recoverExit = await withTimeout(recover.exited, 30000, () => { recover.child.kill('SIGKILL'); return {}; });
    if (recoverExit.timedOut) throw Error(stage + ': recovery process timed out');
    if (recoverExit.code !== 0) {
      throw Error(stage + ': recovery process exited ' + recoverExit.code + ': ' + recover.getStderr().slice(0, 600));
    }
    const out = JSON.parse(readFileSync(env.BUNNY_V2_OUT, 'utf8'));
    return { stage, iter, killed, out };
  } finally {
    try { crash?.child.kill('SIGKILL'); } catch {}
    try { recover?.child.kill('SIGKILL'); } catch {}
    temp.cleanup();
  }
}
