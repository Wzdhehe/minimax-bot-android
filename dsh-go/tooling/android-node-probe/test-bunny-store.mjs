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
import { dirname, join, resolve } from 'node:path';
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

const libraryInputs = {
  'service/bunny/contracts.ts': '2e9c78686e8f8ce79f8fb18a0e3590f96d65fac46a975b8af39ebe15d61982a9',
  'service/bunny/orchestration/bunny.service.ts': 'e978f83a199e6775d5656b720ef71d7175e3e0b0af769feb53a18b48c9eada43',
  'service/bunny/memory/disk-layout.ts': '7111c56758b99ac2e7c64747f4438ed98a4d5a6b630d755a7dfb8cf430aaa098',
  'service/bunny/initialize.ts': 'bad1f326f2421911d79d13d6b328cc3200184d5c8440e9b1718daa84f472b299',
  'infra/db/schema/messages.ts': '286e52acd03b44f1e789b58b4b365985f21b4538472e8ee5a38fbbf615cd6eb5',
  'infra/db/schema/sessions.ts': '158780a5a08a7b745097129b4f7166ea4417848c53a2307a4582267d4105dcf1',
  'infra/file/jsonl.ts': 'b306ee98d7f2a8a698eeb5bea1ac3831d8136b9012222e0594d853177c258c99',
  'infra/util/keyed-operation-queue.ts': '9696101a78a9e6e21196648610b0e89bafa4782a3591408fe8ef8ffdacf9b164',
  'service/session-system/assignment-tasks/repo/assigned-by-bunny.ts': 'b04b132856de659465f8a2b7ca4d2f241126f0d9f42947ffb99b2d766b1654f2',
  'service/session-system/files/index-policy.ts': 'cbb42dda94537a813e5ebbf2d65cb83b1549e11b024b28e1e7c944ce3d58e417',
  'service/session-system/files/library/errors.ts': '856431aa6a5680918675ec713927cd7bacdfd2c96e308aeab12cfbd6b79cbc05',
  'service/session-system/files/library/imports.ts': '63701eba6fe6cc0d7aeec86a7c32dde2798a6a53116a7996ff1cbf5e8804bfa0',
  'service/session-system/files/library/paths.ts': 'ee519c61aebdf3b20d7c0c3649b941d3a6ebe61f751266a475998965c161a355',
  'service/session-system/files/library/service.ts': '74c761865d8e9f5c86d989699de3d8561398085bd73f20bc00b7965b6b41cede',
  'service/session-system/files/library/space-context.ts': 'fdf87efc82c939bef4705fdd0baeef149b6ebf5d9c46498967c6a589ba2d90a9',
  'service/session-system/files/library/space-directory.ts': '5cb599b602d0bf9bfdd4fd9c0e1b111c2ada0b8d4cab035725728d9a6c590048',
  'service/session-system/files/library/space-meta.ts': '7f6bba4cb3ec0e8d2b14ad565cc2de8b04b4d34f8a5da6943ffdb66990f15f27',
  'service/session-system/files/library/validation.ts': 'cf07c313be4008b1c1991594ca63298f1de6ab9d213fcc937fedd7f802356d24',
  'service/session-system/files/repo/artifact-catalog.ts': '2560117714e8a763a21ebff16341416b1f101228e7b1382e300eba556873d7da',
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
  for (const [name, sha] of Object.entries(libraryInputs)) {
    const bytes = fs.readFileSync(join(source, 'packages/local-runtime-v2/src', name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'unreviewed input: ' + name);
    fs.mkdirSync(dirname(join(dir, name)), { recursive: true });
    fs.writeFileSync(join(dir, name), bytes, { flag: 'wx' });
  }
  const settings = { bundle: true, platform: 'node', format: 'esm', target: 'node24', nodePaths: [deps],
    banner: { js: "import {createRequire as originalRequire} from 'node:module';const require=originalRequire(import.meta.url);" } };
  await esbuild.build({ ...settings, entryPoints: [join(host, 'mobile-filesystem.mjs')], outfile: join(dir, 'fs.mjs') });
  const refused = "()=>{throw Error('unexpected_default')}";
  const fixtures = new Map([
    ['@mavis/shared/local-runtime-paths', "export const BUNNY_DATABASE_RELATIVE_PATH='bunny/data/bunny.sqlite';export const resolveBunnyHomeDir=root=>root+'/bunny'"],
    ['../logging/logger.js', 'export const logger={error(){},warn(){}}'],
    ['../logging/metrics.js', 'export function incrementMetric(){}'],
    ['./config.js', 'export const currentBetaResolutionContext=' + refused + ', getRuntimeBuildEnv=' + refused],
    ['@mavis/shared/rollout-bucket', 'export const getBucketDigit=' + refused],
    ['@mavis/shared/agent-avatar', "export const BUNNY_AGENT_NAME='bunny'"],
    ['@mavis/shared/asset-markup', 'export const isHttpUrl=' + refused],
    ['@mavis/shared/hard-link-support', 'export class HardLinkUnsupportedError extends Error {}'],
    ['../../../../infra/logging/logger.js', 'export const logger={warn(){},error(){},info(){}}'],
    ['../../../write-review/index.js', 'export class WriteReviewBlockedError extends Error {}'],
    ['../../sessions/lifecycle/orphan-sweep.js', 'export const createMainSessionIndex=' + refused + ',sweepSessionOrphans=' + refused],
    ['../../../coordinator-text/index.js', "export const SPACE_CONTEXT_SUMMARY_TAG='invalid'," +
      ['spaceContextConflict','spaceContextLockedSectionChanged','spaceContextRevisionEcho','spaceContextTidyDidNotShrink','spaceContextTooLong']
        .map(name => name + '=' + refused).join(',')],
    ['../reset/bunny-backups.js', "export const BUNNY_DATABASE_BACKUP_NAME='unused',BUNNY_HOME_BACKUP_NAME='unused'," +
      ['createBackupDir','listBackups','readBackup','writeBackupFiles'].map(name => name + '=' + refused).join(',')],
    ['better-sqlite3', "export default class {constructor(){throw Error('ungranted_sqlite')}}"],
  ]);
  await esbuild.build({ ...settings, outfile: join(dir, 'store.mjs'),
    stdin: { resolveDir: dir, contents: [
      'export * from "./bunny-store-open.ts"', 'export * from "./bunny-store.ts"',
      'export {ArtifactLibraryService} from "./service/session-system/files/library/service.ts"',
      'export {initializeBunny} from "./service/bunny/initialize.ts"',
      'export {DatabaseClient} from "./client.ts"',
      'export {sessions,sessionSideChats} from "./infra/db/schema/sessions.ts"',
      'export {messageRows,sessionAssets,sessionAssetIndexState} from "./infra/db/schema/messages.ts"',
      'export {getTableConfig} from "drizzle-orm/sqlite-core"',
      'export {BunnyWorklineService,readBunnyWorklines} from "./workline.service.ts"',
      'export * from "./bunny-config.ts"', 'export {bunnySpaces} from "./schema/bunny-store.ts"',
      'export {bindRuntimeSqlite} from ' + JSON.stringify(join(host, 'runtime-sqlite-binding.mjs')),
    ].join(';') },
    plugins: [{ name: 'reviewed-store', setup(b) {
      b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        if (path === '../../../infra/db/schema/bunny-store.js' && importer === join(dir, 'workline.service.ts')) {
          return { path: join(dir, 'schema/bunny-store.ts') };
        }
        if (path.endsWith('/infra/db/bunny-store.js')) return { path: join(dir, 'bunny-store.ts') };
        if (path.endsWith('/infra/db/schema/bunny-store.js')) return { path: join(dir, 'schema/bunny-store.ts') };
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
  const read = fs.readFileSync.bind(fs), write = fs.writeFileSync.bind(fs);
  const filesystem = installMobileFilesystem({ files: {
    readSync(name) {
      try { return read(join(dir, name)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    replaceSync(name, bytes) { write(join(dir, name), bytes); return 'published'; },
  }, metadata, bunnyMetadata });
  const dataDir = filesystem.runtimeRoot;
  const open = (name) => (options) => new module.exports(name, { ...options, nativeBinding: binding });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata,
    bunny: { open: open('bunny.db'), metadata: bunnyMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: () => mode === 'first' ? 100 : 200 });
  let policy = api.getBunnyMissingPolicy(context);
  // Synthetic primary sessions, using the reviewed Drizzle column names.
  // No main migrations, model call, HTTP service or real account here.
  const main = new api.DatabaseClient({ dataDir });
  if (mode === 'first') {
    for (const table of [api.sessions, api.sessionSideChats, api.messageRows, api.sessionAssets, api.sessionAssetIndexState]) {
      const { name, columns } = api.getTableConfig(table);
      main.rawDb.exec('CREATE TABLE "' + name + '" (' + columns.map(c => '"' + c.name + '" ' + c.getSQLType()).join(',') + ')');
    }
    for (const visibility of ['visible', 'hidden']) {
      main.db.insert(api.sessions).values({ sessionId: visibility, recordJson: '{}', updatedAtMs: 42,
        columnarVersion: 3, sessionKind: 'conversation', visibility, sessionType: 'root', agentName: 'fixture' }).run();
    }
  }
  const reviews = [], events = [];
  const review = { async assertWritable(text) { reviews.push(text); if (text === 'denied') throw Error('private'); } };
  const catalog = new api.ArtifactLibraryService(main.db, store.db, dataDir,
    { rootAgents: ['bunny'], itemReview: { name: review, goal: review } });
  const worklines = new api.BunnyWorklineService(catalog, row => events.push(row));
  // The builtin registry and root owner are fixtures. Bunny's ensure,
  // preferences, serialization and transient view state are upstream code.
  const coordinator = api.initializeBunny({ dataDir, bunnyDb: store.db,
    agents: { async requireBuiltin(name) { assert.equal(name, 'bunny'); } },
    roots: { async hasRoot() { return true; },
      async getRootSessionByAgent(name) { assert.equal(name, 'bunny'); return { sessionId: 'root-fixture' }; } },
  });
  const sent = [];
  const ingress = { async submit(input) {
    sent.push({ input, view: coordinator.viewState() });
    return { mode: 'started', turnId: 'fixture', completion: Promise.resolve({ turnId: 'fixture', status: 'completed', messages: [] }) };
  } };
  const session = createBunnyStoreSession({ store, worklines, coordinator, ingress, enabled: () => enabled(true, policy), readWorklines: api.readBunnyWorklines });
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
    assert.deepEqual(await session.enterMain(), { sessionId: 'root-fixture', spaceId: null });
    assert.equal(await coordinator.initializedAtMs(), 100);
    assert.ok(fs.statSync(join(dataDir, 'bunny/memory')).isDirectory());
    const initial = await session.listSpaces();
    assert.equal(initial.length, mode === 'first' ? 0 : 1);
    assert.equal(calls, 1);
    assert.equal(store.unavailable, undefined);
    assert.equal(store.rebuiltFrom, undefined);
    assert.equal(api.readBunnyInitializedAt(store.db), 100);
    assert.equal(api.readBunnyStoreCreatedAt(store.db), 100);
    if (mode === 'first') {
      const row = await session.createSpace({ name: '移动工作区', goal: '开发' });
      const directory = worklines.directory(row.id);
      assert.equal(row.name, '移动工作区');
      assert.equal(row.goal, '开发');
      await assert.rejects(session.createSpace({ name: row.name }), { code: 'bunny_space_conflict' });
      await assert.rejects(session.updateSpace(row.id, { name: 'denied' }), { code: 'bunny_space_outcome_unknown' });
      assert.equal((await session.listSpaces())[0].name, row.name);
      const updated = await session.updateSpace(row.id, { name: '移动端', goal: '发布测试' });
      assert.equal(updated.id, row.id);
      assert.equal(worklines.directory(row.id), directory);
      assert.deepEqual(reviews, ['移动工作区', '开发', 'denied', '移动端', '发布测试']);
      assert.deepEqual(events, [row, updated]);
      await session.linkSession(row.id, 'visible');
      for (const id of ['hidden', 'missing']) {
        await assert.rejects(session.linkSession(row.id, id), { code: 'bunny_space_outcome_unknown' });
      }
    }
    const rows = await session.listSpaces();
    assert.equal(rows.length, 1);
    const [space] = rows;
    assert.equal(space.name, '移动端');
    assert.equal(space.goal, '发布测试');
    assert.deepEqual(await session.enterMain(space.id), { sessionId: 'root-fixture', spaceId: space.id });
    assert.equal(coordinator.viewState().spaceId, space.id);
    await assert.rejects(session.enterMain('unknown'), { code: 'bunny_space_missing' });
    assert.equal(coordinator.viewState().spaceId, space.id);
    const receipt = await session.submitText(space.id, '测试', 'fixture-request');
    assert.deepEqual(await receipt.completion, { status: 'completed', turnId: 'fixture' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].view.spaceId, space.id);
    assert.deepEqual(sent[0].input, { source: 'api', sessionId: 'root-fixture', message: { content: '测试' },
      allowQueue: true, clientRequestId: 'fixture-request' });
    await session.enterMain(null);
    assert.equal(coordinator.viewState().spaceId, undefined);
    assert.equal(session.sessionSpace('root-fixture'), undefined);
    assert.equal(session.sessionSpace('visible'), space.id);
    assert.equal(session.sessionSpace('hidden'), undefined);
    assert.equal(session.sessionSpace('missing'), undefined);
    const directory = worklines.directory(space.id);
    const meta = JSON.parse(fs.readFileSync(join(directory, 'meta.json'), 'utf8'));
    assert.equal(meta.space_id, space.id);
    assert.equal(meta.space_name, space.name);
    assert.equal(meta.goal, space.goal);
    assert.ok(fs.readFileSync(join(directory, 'context.md'), 'utf8').includes(space.goal));
    assert.deepEqual(api.readPendingBunnyFirstUses(store.db), ['dispatch', 'report']);
    assert.equal(main.rawDb.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='local_runtime_task_spaces'").get().n, 0);
    policy = { forceDisabled: true };
    await assert.rejects(session.listSpaces(), { code: 'bunny_disabled' });
    await assert.rejects(store.backup('/tmp/denied.sqlite'), { code: 'runtime_sqlite_backup_unavailable' });
  } finally {
    session.close();
    assert.throws(() => store.open(), /closed/);
    main.close();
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
      const before = step === 'corrupt' && fs.readFileSync(join(dir, '0'));
      if (step === 'corrupt') {
        fs.ftruncateSync(fds[4], 0);
        fs.writeSync(fds[4], bad, 0, bad.length, 0);
      }
      execFileSync(process.execPath, [script, library, wrapper, dir, step], {
        stdio: ['ignore', 'inherit', 'inherit', ...fds], timeout: 15000, env: {},
      });
      assert.ok(fs.fstatSync(fds[0]).size > 0);
      if (step === 'corrupt') {
        assert.deepEqual(fs.readFileSync(join(dir, '4')), bad);
        assert.deepEqual(fs.readFileSync(join(dir, '0')), before);
      }
    }
    console.log('PASS: official Bunny store lazy open, policy fixtures, Space create/update/link, durable mirrors, restart, corruption refusal; Linux host only');
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
