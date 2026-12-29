// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic-only fixtures. No real accounts, credentials, network or models.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const SYNTHETIC_SECRETS = Object.freeze({
  sk: 'sk-SYNTH-MCODE-SECRET-0123456789abcdef',
  bearer: 'Bearer SYNTH-BEARER-0123456789abcdef',
  password: 'password=SYNTH-PASSWORD-0123456789',
  apiKey: 'api_key=SYNTH-APIKEY-0123456789',
  privateKey: '-----BEGIN PRIVATE KEY-----\nSYNTHPRIVATEKEY0123456789abcdef\n-----END PRIVATE KEY-----',
  urlCreds: 'https://synth-user:SYNTH-URLPASS-0123456789@example.invalid/private',
  cookie: 'Cookie: session=SYNTH-COOKIE-0123456789',
  raw: 'token=SYNTH_RAW_SECRET_0123456789abcdef',
});

export const SECRET_NEEDLES = Object.freeze([
  'SYNTH-MCODE-SECRET-0123456789abcdef',
  'SYNTH-BEARER-0123456789abcdef',
  'SYNTH-PASSWORD-0123456789',
  'SYNTH-APIKEY-0123456789',
  'SYNTHPRIVATEKEY0123456789abcdef',
  'SYNTH-URLPASS-0123456789',
  'SYNTH-COOKIE-0123456789',
  'SYNTH_RAW_SECRET_0123456789abcdef',
]);

export function scanSecrets(text) {
  if (typeof text !== 'string') return [];
  return SECRET_NEEDLES.filter(needle => text.includes(needle));
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
  }
  return db;
}

export function memorySnapshot() {
  const m = process.memoryUsage();
  return { rss: m.rss, heapTotal: m.heapTotal, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers };
}

export function forceGc() {
  if (typeof global.gc !== 'function') return { available: false, ms: null };
  const t0 = performance.now();
  global.gc();
  global.gc();
  return { available: true, ms: +(performance.now() - t0).toFixed(3) };
}


export function makePermissionCard(actions, {
  requestId,
  createdAt,
  action = 'delete_deliverable',
  params = { id: 'file-1' },
  source = { kind: 'main', sessionId: 'test-main' },
  risk,
  targetVersion = null,
} = {}) {
  const expiresAt = createdAt + actions.PERMISSION_TTL_MS;
  return {
    schemaVersion: 1,
    requestId,
    action,
    params,
    risk: risk ?? (action.startsWith('delete_') ? 'high' : 'normal'),
    digest: actions.permissionDigest(action, params),
    targetVersion,
    createdAt,
    expiresAt,
    source,
  };
}

export function decisionFor(card, decision = 'allow') {
  return {
    schemaVersion: 1,
    requestId: card.requestId,
    decision,
    digest: card.digest,
    targetVersion: card.targetVersion,
  };
}

export function normalizeDeleted(result) {
  if (typeof result === 'number') return result;
  if (result && typeof result === 'object') {
    for (const key of ['deleted', 'removed', 'count', 'changes', 'pruned']) {
      if (Number.isFinite(Number(result[key]))) return Number(result[key]);
    }
  }
  return null;
}
