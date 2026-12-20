// SPDX-License-Identifier: AGPL-3.0-only
// Shared reliability-test utilities. These helpers only build test worlds,
// clocks, temporary SQLite files and measurement helpers; product algorithms
// stay in the product modules imported by the scenarios.
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const REPO_ROOT = new URL('../../../../', import.meta.url).pathname;
export const HOST_ROOT = new URL('../../../runtime/minimax-bot-host/', import.meta.url).pathname;
export const PROBE_ROOT = new URL('../../android-node-probe/', import.meta.url).pathname;

export function attachTransactions(db) {
  let depth = 0;
  const run = (fn, immediate) => (...args) => {
    if (depth > 0) {
      const savepoint = 'reliability_sp_' + depth;
      db.exec('SAVEPOINT ' + savepoint);
      depth++;
      try {
        const value = fn(...args);
        db.exec('RELEASE ' + savepoint);
        return value;
      } catch (error) {
        try { db.exec('ROLLBACK TO ' + savepoint + '; RELEASE ' + savepoint); } catch {}
        throw error;
      } finally {
        depth--;
      }
    }
    db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
    depth++;
    try {
      const value = fn(...args);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    } finally {
      depth--;
    }
  };
  const transaction = fn => {
    const wrapped = (...args) => run(fn, false)(...args);
    wrapped.immediate = (...args) => run(fn, true)(...args);
    return wrapped;
  };
  db.transaction = transaction;
  return db;
}

export function makeTempDir(prefix = 'bunny-reliability-') {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  return {
    directory,
    path: name => join(directory, name),
    cleanup() {
      try { rmSync(directory, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    },
  };
}

export async function waitFor(check, { attempts = 500, message = 'condition' } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (await check()) return true;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw Error('timed out waiting for ' + message);
}

export function activeFdCount() {
  try { return readdirSync('/proc/self/fd').length; } catch { return null; }
}

export function memorySample() {
  const usage = process.memoryUsage();
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
    fdCount: activeFdCount(),
  };
}

export function roundNumber(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function percentile(samples, p) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
