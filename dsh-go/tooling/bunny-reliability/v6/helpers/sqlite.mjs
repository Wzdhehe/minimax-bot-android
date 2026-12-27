// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export { DatabaseSync };

// Product databases run in WAL with normal durability on device. The sandbox
// workspace is a network mount where every autocommit costs ~50 ms (measured),
// so bulk loaders wrap inserts in an explicit transaction and record that
// choice. Nothing here changes product semantics.
export function openDb(file, { pragmas = [] } = {}) {
  const db = new DatabaseSync(file);
  for (const p of pragmas) db.exec(p);
  return db;
}
export function walPragmas({ mode = 'WAL', sync = 'NORMAL' } = {}) {
  return ['PRAGMA journal_mode=' + mode, 'PRAGMA synchronous=' + sync, 'PRAGMA foreign_keys=ON'];
}
export function dbBytes(db) {
  try {
    const page = db.prepare('PRAGMA page_count').get()?.page_count ?? 0;
    const size = db.prepare('PRAGMA page_size').get()?.page_size ?? 0;
    return Number(page) * Number(size);
  } catch { return null; }
}
export function sidecarBytes(file) {
  const size = f => { try { return fs.statSync(f).size; } catch { return 0; } };
  return { main: size(file), wal: size(file + '-wal'), shm: size(file + '-shm'), total: size(file) + size(file + '-wal') + size(file + '-shm') };
}
export const countRows = (db, table) => { try { return Number(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n); } catch { return null; } };
export function timed(fn) {
  const t0 = performance.now();
  const value = fn();
  return { value, ms: performance.now() - t0 };
}
export async function timedAsync(fn) {
  const t0 = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t0 };
}
export function checkpoint(db, mode = 'PASSIVE') { try { db.exec('PRAGMA wal_checkpoint(' + mode + ')'); } catch {} }
export function setBusyTimeout(db, ms) { try { db.exec('PRAGMA busy_timeout=' + ms); } catch {} }
