// SPDX-License-Identifier: AGPL-3.0-only
// Linux host only. Exercise the actual addon and loader across two fresh VMs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindRuntimeSqlite, createRuntimeSqliteRequire, runtimeSqliteFilesystem } from '../../runtime/minimax-bot-host/runtime-sqlite-binding.mjs';

const [, script, library, wrapper, dbSource, mode] = process.argv;

// Official MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2.
// Hash the same bytes that will execute. No local path imports or production pin changes.
async function reviewed(name, digest) {
  const bytes = fs.readFileSync(join(dbSource, name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, 'unreviewed Bunny migration input');
  const source = stripTypeScriptTypes(bytes.toString('utf8'));
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

async function verifyStore(main, bunny) {
  const { runMigrations } = await reviewed('migrate.ts', '71a8ba538e3a48070d5e3ffcb90e7bc5377c4703fd75cd62768cf487300cf15e');
  const { BUNNY_STORE_MIGRATIONS: steps, BUNNY_STORE_MIGRATION_HISTORY_TABLE: historyTable } =
    await reviewed('bunny-store-migrations.ts', '6b122eb0f1bee03ed1fecea5492bbf3cf3752bec96b819cc0b93b00fd0ccd5b1');
  assert.equal(historyTable, 'bunny_schema_migrations');
  assert.equal(steps.length, 20);
  bunny.pragma('foreign_keys=ON');
  if (mode === 'write') {
    runMigrations(bunny, steps.slice(0, 1), { historyTable });
    bunny.prepare('INSERT INTO local_runtime_task_spaces(id,name,color,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?)')
      .run('space-1', '移动项目', 'blue', 1, 1);
  }
  runMigrations(bunny, steps, { historyTable });
  assert.deepEqual(bunny.prepare('SELECT version FROM bunny_schema_migrations ORDER BY version').pluck().all(), steps.map(s => s.version));
  assert.deepEqual(bunny.prepare('SELECT name,status FROM local_runtime_task_spaces WHERE id=?').get('space-1'),
    { name: '移动项目', status: 'active' });
  assert.deepEqual(bunny.pragma('foreign_key_check'), []);
  assert.equal(bunny.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(main.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all(), ['ledger']);
}
if (!mode) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-store-'));
  const fds = [];
  try {
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(dir, String(i)), 'wx+', 0o600));
    for (const step of ['single', 'write', 'reopen']) {
      execFileSync(process.execPath, [script, library, wrapper, dbSource || '', step], {
        stdio: ['ignore', 'inherit', 'inherit', ...fds], timeout: 15000, env: {},
      });
    }
    if (dbSource) console.log('PASS: official Bunny migrations 1..20, Space upgrade, reopen, foreign keys and independent primary');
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
    if (dbSource) await verifyStore(first, second);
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
