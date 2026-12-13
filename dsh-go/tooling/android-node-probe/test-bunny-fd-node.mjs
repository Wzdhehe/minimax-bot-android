// SPDX-License-Identifier: AGPL-3.0-only
// Linux host only. Exercise the actual addon and loader across two fresh VMs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindRuntimeSqlite, createRuntimeSqliteRequire, runtimeSqliteFilesystem } from '../../runtime/minimax-bot-host/runtime-sqlite-binding.mjs';

const [, script, library, wrapper, mode] = process.argv;
if (!mode) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-store-'));
  const fds = [];
  try {
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(dir, String(i)), 'wx+', 0o600));
    for (const step of ['single', 'write', 'reopen']) {
      execFileSync(process.execPath, [script, library, wrapper, step], {
        stdio: ['ignore', 'inherit', 'inherit', ...fds], timeout: 15000, env: {},
      });
    }
    console.log('PASS: independent runtime and Bunny WALs, FD metadata and cross-process reopen; host only');
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else {
  const module = { exports: {} }, addon = { exports: {} };
  process.dlopen(addon, library);
  new Function('require', 'module', 'exports', fs.readFileSync(wrapper, 'utf8'))(createRequire(import.meta.url), module, module.exports);
  const binding = addon.exports;
  const fds = [3,4,5,6,7,8,9,10];
  const open = (name) => (options) => new module.exports(name, { ...options, nativeBinding: binding });
  if (mode === 'single') {
    binding.setFdVfs(3,4,5,6);
    assert.throws(() => binding.bunnyFdVfsMetadata(4), { code: 'fd_vfs_metadata_unavailable' });
    assert.throws(() => open('bunny.db')({}), { code: 'SQLITE_CANTOPEN' });
  } else {
    for (const count of [5,6,7,9]) assert.throws(() => binding.setFdVfs(...[...fds,11].slice(0,count)));
    assert.throws(() => binding.setFdVfs(3,4,5,6,7,8,9,3), { code: 'SQLITE_MISUSE' });
    binding.setFdVfs(...fds);
    fds.forEach((fd) => fs.closeSync(fd));
    const dataDir = '/mbot-data/runtime';
    const lease = bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata: binding.fdVfsMetadata,
      bunny: { open: open('bunny.db'), metadata: binding.bunnyFdVfsMetadata } });
    const Database = createRuntimeSqliteRequire(import.meta.url)('better-sqlite3');
    const main = join(dataDir, 'v2/sqlite/runtime-state.sqlite');
    const bunny = join(dataDir, 'bunny/data/bunny.sqlite');
    const wal = (path) => runtimeSqliteFilesystem('existsSync', path + '-wal');
    function check(path, label) {
      const db = new Database(path);
      assert.equal(db.pragma('journal_mode=WAL', { simple: true }), 'wal');
      if (mode === 'write') {
        db.exec('CREATE TABLE ledger(value TEXT)');
        db.prepare('INSERT INTO ledger VALUES (?)').run(label);
      }
      assert.deepEqual(db.prepare('SELECT * FROM ledger').all(), [{ value: label }]);
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      return db;
    }
    const first = check(main, 'runtime');
    if (mode === 'write') assert.deepEqual([wal(main), wal(bunny)], [true, false]);
    const second = check(bunny, 'bunny');
    if (mode === 'write') {
      assert.deepEqual([wal(main), wal(bunny)], [true, true]);
      second.close();
      assert.deepEqual([wal(main), wal(bunny)], [true, false]);
    }
    lease.finish(true);
    assert.equal(first.open || second.open, false);
    assert.throws(() => new Database(bunny), { code: 'runtime_sqlite_closed' });
  }
}
