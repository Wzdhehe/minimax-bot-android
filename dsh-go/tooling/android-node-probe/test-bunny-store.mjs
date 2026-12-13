// SPDX-License-Identifier: AGPL-3.0-only
// Linux integration only. Inputs are official 787f87af8420e55fb7f3c51e254db696e6eb3ab2
// files, independent of the Android product pin. No account, network or real profiles.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createBunnyStoreSession } from '../../runtime/minimax-bot-host/bunny-store-session.mjs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [, script, library, wrapper, source, mode] = process.argv;
const here = fileURLToPath(new URL('.', import.meta.url));
const host = resolve(here, '../../runtime/minimax-bot-host');
const inputs = {
  'bunny-store-open.ts': '9efd3f545268b2a94b74a0e8a217ad2d7f4eb2994d72eedbe329f4aa7bac2df3',
  'client.ts': 'afce25e8e2dfa70bbdb60b43c0f6409d43d9380bf9ea42d7040884e3aeaccabf',
  'bunny-store.ts': '1a2699f337446927a07286fd97c7d08353171607e60171905c3d7a62e311c5a3',
  'schema/bunny-store.ts': '6a9abde51092e09fa53ab54236c3d156f96ef6c73ff16963ed4a4e742e6a895a',
  'migrate.ts': '71a8ba538e3a48070d5e3ffcb90e7bc5377c4703fd75cd62768cf487300cf15e',
  'bunny-store-migrations.ts': '6b122eb0f1bee03ed1fecea5492bbf3cf3752bec96b819cc0b93b00fd0ccd5b1',
  'workline.service.ts': 'd44e7ae83e4323d5fdefe7a9af71b968d1da99fdacf3de2049b1374111c7221c',
  'bunny-config.ts': '2fd8a002ede0a28719abc19b5524e48ca2dd27b585324b522fd4d6b058fe5095',
};

async function build(dir) {
  const esbuild = await import('../model-sdk-probe/node_modules/esbuild/lib/main.js');
  assert.equal(esbuild.version, '0.28.2');
  const deps = resolve(here, '../mobile-runtime-bundle/node_modules');
  assert.equal(JSON.parse(fs.readFileSync(join(deps, 'drizzle-orm/package.json'))).version, '0.45.2');
  // Only verified files enter the scratch source tree. Stub unrelated app
  // logging and metrics; policy must receive an explicit resolution context.
  for (const [name, sha] of Object.entries(inputs)) {
    const base = join(source, 'packages/local-runtime-v2/src');
    const input = name === 'bunny-config.ts' ? join(source, 'packages/config/src', name)
      : name === 'workline.service.ts' ? join(base, 'service/bunny/orchestration', name)
      : join(base, 'infra/db', name);
    const bytes = fs.readFileSync(input);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'unreviewed input: ' + name);
    fs.writeFileSync(join(dir, name), bytes, { flag: 'wx' });
  }
  const settings = { bundle: true, platform: 'node', format: 'esm', target: 'node24', nodePaths: [deps],
    banner: { js: "import {createRequire as originalRequire} from 'node:module';const require=originalRequire(import.meta.url);" } };
  await esbuild.build({ ...settings, entryPoints: [join(host, 'mobile-filesystem.mjs')], outfile: join(dir, 'fs.mjs') });
  const refused = "()=>{throw Error('unexpected_default')}";
  const fixtures = new Map([
    ['@mavis/shared/local-runtime-paths', "export const BUNNY_DATABASE_RELATIVE_PATH='bunny/data/bunny.sqlite'"],
    ['../logging/logger.js', 'export const logger={error(){},warn(){}}'],
    ['../logging/metrics.js', 'export function incrementMetric(){}'],
    ['./config.js', 'export const currentBetaResolutionContext=' + refused + ', getRuntimeBuildEnv=' + refused],
    ['@mavis/shared/rollout-bucket', 'export const getBucketDigit=' + refused],
    ['better-sqlite3', "export default class {constructor(){throw Error('ungranted_sqlite')}}"],
  ]);
  await esbuild.build({ ...settings, outfile: join(dir, 'store.mjs'),
    stdin: { resolveDir: dir, contents: [
      'export * from "./bunny-store-open.ts"', 'export * from "./bunny-store.ts"',
      'export {readBunnyWorklines} from "./workline.service.ts"',
      'export * from "./bunny-config.ts"', 'export {bunnySpaces} from "./schema/bunny-store.ts"',
      'export {bindRuntimeSqlite} from ' + JSON.stringify(join(host, 'runtime-sqlite-binding.mjs')),
    ].join(';') },
    plugins: [{ name: 'reviewed-store', setup(b) {
      b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        if (path === '../../../infra/db/schema/bunny-store.js' && importer === join(dir, 'workline.service.ts')) {
          return { path: join(dir, 'schema/bunny-store.ts') };
        }
        if (fixtures.has(path)) return { path, namespace: 'fixture' };
        if (path === 'node:module' && importer === join(dir, 'client.ts')) {
          return { path: join(host, 'runtime-sqlite-module.mjs') };
        }
      });
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: fixtures.get(path) }));
    } }],
  });
}

async function execute(dir) {
  const api = await import(pathToFileURL(join(dir, 'store.mjs')));
  const { installMobileFilesystem } = await import(pathToFileURL(join(dir, 'fs.mjs')));
  const context = { buildEnv: 'prod', internalBuild: false, insideBuild: false };
  const enabled = (explicit, remote) => api.isBunnyEnabledInConfig(
    api.withEffectiveBunny({ bunny: { enabled: explicit } }, remote, context));
  assert.equal(enabled(true, api.getBunnyMissingPolicy(context)), false);
  assert.equal(enabled(undefined, { defaultEnabled: true }), false);
  assert.equal(enabled(true, {}), true);
  assert.equal(enabled(false, { defaultEnabled: true }), false);
  assert.equal(enabled(true, { forceDisabled: true }), false);
  const module = { exports: {} }, addon = { exports: {} };
  process.dlopen(addon, library);
  new Function('require', 'module', 'exports', fs.readFileSync(wrapper, 'utf8'))(createRequire(import.meta.url), module, module.exports);
  const binding = addon.exports;
  binding.setFdVfs(3,4,5,6,7,8,9,10);
  for (let fd = 3; fd <= 10; fd++) fs.closeSync(fd);
  const metadata = binding.fdVfsMetadata, bunnyMetadata = binding.bunnyFdVfsMetadata;
  const filesystem = installMobileFilesystem({ files: { readSync() {}, replaceSync() { throw Error('unexpected_manifest'); } },
    metadata, bunnyMetadata });
  const dataDir = filesystem.runtimeRoot;
  const open = (name) => (options) => new module.exports(name, { ...options, nativeBinding: binding });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata,
    bunny: { open: open('bunny.db'), metadata: bunnyMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: () => mode === 'first' ? 100 : 200 });
  let policy = api.getBunnyMissingPolicy(context);
  const session = createBunnyStoreSession({ store, enabled: () => enabled(true, policy), readWorklines: api.readBunnyWorklines });
  try {
    let calls = 0;
    store.whenOpened(() => calls++);
    await assert.rejects(session.listSpaces(), { code: 'bunny_disabled' });
    policy = {};
    assert.equal(store.hasData(), mode !== 'first');
    assert.equal(calls, 0);
    if (mode === 'corrupt') {
      await assert.rejects(session.listSpaces(), { code: 'bunny_store_unavailable' });
      await assert.rejects(session.listSpaces(), { code: 'bunny_store_unavailable' });
      assert.equal(calls, 0);
      return;
    }
    const expected = [{ id: 'mobile', name: '移动工作区', goal: '开发', projects: [], context: [], createdAt: 1, updatedAt: 1 }];
    assert.deepEqual(await session.listSpaces(), mode === 'first' ? [] : expected);
    assert.equal(calls, 1);
    assert.equal(store.unavailable, undefined);
    assert.equal(store.rebuiltFrom, undefined);
    assert.equal(api.readBunnyInitializedAt(store.db), 100);
    assert.equal(api.readBunnyStoreCreatedAt(store.db), 100);
    if (mode === 'first') {
      store.db.insert(api.bunnySpaces).values({ id: 'mobile', name: '移动工作区', color: 'blue', objective: '开发', createdAtMs: 1, updatedAtMs: 1 }).run();
      api.markBunnyFirstUse(store.db, 'space', 123);
    }
    assert.deepEqual(api.readPendingBunnyFirstUses(store.db), ['dispatch', 'report']);
    assert.deepEqual(await session.listSpaces(), expected);
    policy = { forceDisabled: true };
    await assert.rejects(session.listSpaces(), { code: 'bunny_disabled' });
    await assert.rejects(store.backup('/tmp/denied.sqlite'), { code: 'runtime_sqlite_backup_unavailable' });
  } finally {
    session.close();
    assert.throws(() => store.open(), /closed/);
    lease.finish(true);
    filesystem.close();
  }
}

if (mode) {
  await execute(source);
} else {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-open-'));
  const fds = [];
  try {
    fs.mkdirSync(join(dir, 'schema'));
    await build(dir);
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(dir, String(i)), 'wx+', 0o600));
    for (const step of ['first', 'reopen', 'corrupt']) {
      const bad = Buffer.from('not a database');
      if (step === 'corrupt') {
        fs.ftruncateSync(fds[4], 0);
        fs.writeSync(fds[4], bad, 0, bad.length, 0);
      }
      execFileSync(process.execPath, [script, library, wrapper, dir, step], {
        stdio: ['ignore', 'inherit', 'inherit', ...fds], timeout: 15000, env: {},
      });
      assert.equal(fs.fstatSync(fds[0]).size, 0);
      if (step === 'corrupt') assert.deepEqual(fs.readFileSync(join(dir, '4')), bad);
    }
    console.log('PASS: official Bunny store lazy open, policy fixtures, Drizzle Space, restart, corruption refusal; Linux host only');
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
