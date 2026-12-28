// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic probe: V11 plugin storage/backup account scope and account-guard wiring.
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadMobile, buildPackage, withTempDir } from './probe-lib.mjs';

const { mobilePlugins } = await loadMobile();

function makePlugin(version, body, tools = ['echo'], name = 'v11-demo') {
  const mcp = JSON.stringify({
    schemaVersion: 1,
    mcpServers: {
      api: {
        type: 'streamable-http',
        url: 'https://example.org/mcp',
        tools: tools.map((tool) => ({ name: tool, inputSchema: { type: 'object' } })),
      },
    },
  });
  return buildPackage({
    name,
    version,
    description: 'Synthetic account scope probe',
    skills: [{ name: 'outline', description: 'Synthetic outline skill', body }],
    fields: { mcpServers: ['demo.mcp.json'] },
    extra: { 'demo.mcp.json': mcp },
    level: 0,
  });
}
const installOf = (pkg, extra = {}) => ({ op: 'install', kind: 'local', bytes: pkg.zip.toString('base64'), ...extra });
const selectItem = ({ kind, id, revision, name }) => ({ kind, id, revision, ...(kind === 'skill' ? { name } : {}) });
const loadSkill = async (store, skill, session) => store.turn(session, 'assistant').load({ name: skill }, (read) => read({ name: skill }));

const out = { probe: 'account-scope', platform: process.platform, node: process.version, checks: [] };
const check = (name, detail) => { out.checks.push({ name, detail }); console.log('ok - ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); };
const open = (file) => { const db = new DatabaseSync(file); return { db, storePromise: mobilePlugins(db, true) }; };

// 1) Schema: plugin tables carry no owner/profile column.
{
  const db = new DatabaseSync(':memory:');
  try {
    await mobilePlugins(db, true);
    const cols = (table) => db.prepare('PRAGMA table_info(' + table + ')').all().map((r) => r.name);
    const pluginCols = cols('bunny_mobile_plugins_v1');
    const backupCols = cols('bunny_local_previous_v1');
    assert.deepEqual(pluginCols, ['id', 'body', 'checksum']);
    assert.deepEqual(backupCols, ['id', 'target', 'body', 'checksum', 'size']);
    check('schema-has-no-owner-or-profile', { pluginCols, backupCols });
  } finally { db.close(); }
}

// 2) Two synthetic accounts interact through the same DB: install, switch/restart, disable, rollback, uninstall.
const v1 = makePlugin('1.0.0', 'V1_PRIVATE_BODY');
const v2 = makePlugin('2.0.0', 'V2_PRIVATE_BODY', ['echo', 'write']);
await withTempDir('v11r-account-', async (dir) => {
  const file = path.join(dir, 'bunny.db');
  const id = 'plugin:v11-demo', skill = 'v11-demo:outline';
  let rev1;
  // Account A: install v1, enable, upgrade to v2 (saves backup), enable v2, restart.
  {
    const { db, storePromise } = open(file);
    try {
      const storeA = await storePromise;
      await storeA.request(installOf(v1));
      await storeA.request({ op: 'enable', id, enabled: true });
      rev1 = storeA.runtimeSnapshot()[0].revision;
      assert.match(await loadSkill(storeA, skill, 'acct-a-1'), /V1_PRIVATE_BODY/);
      await storeA.request(installOf(v2, { name: 'v11-demo', previous: '1.0.0' }));
      const rev2 = storeA.runtimeSnapshot()[0].revision;
      assert.notEqual(rev2, rev1);
      await storeA.request({ op: 'enable', id, enabled: true });
      const backup = db.prepare('SELECT id,target,size FROM bunny_local_previous_v1').all();
      assert.equal(backup.length, 1);
      assert.equal(backup[0].target, rev2); // V11 keys backup by the newly installed revision that owns it
      check('account-a-install-upgrade-backup-restart', { rev1, rev2, backupRows: backup });
    } finally { db.close(); }
  }
  // Account B (restart, same DB): sees A's enabled v2 and reads its body; can disable/re-enable.
  {
    const { db, storePromise } = open(file);
    try {
      const storeB = await storePromise;
      const listed = (await storeB.request({ op: 'list' })).items;
      assert.equal(listed.length, 1);
      assert.equal(listed[0].version, '2.0.0');
      assert.equal(listed[0].enabled, true);
      assert.equal(listed[0].canRollback, true);
      assert.match(await loadSkill(storeB, skill, 'acct-b-1'), /V2_PRIVATE_BODY/);
      await storeB.request({ op: 'enable', id, enabled: false });
      assert.equal((await storeB.request({ op: 'list' })).items[0].enabled, false);
      await storeB.request({ op: 'enable', id, enabled: true });
      assert.equal((await storeB.request({ op: 'list' })).items[0].enabled, true);
      // Store-level binding capability is real only when the host supplies a binding.
      const picksA = storeB.composerCatalog('assistant', 'profile-A').map(selectItem);
      assert.equal(storeB.resolveSelections('assistant', picksA, 'profile-A').length, 2);
      assert.throws(() => storeB.resolveSelections('assistant', picksA, 'profile-B'), /SELECTION_STALE/);
      check('account-b-sees-reads-disables-reenables-a-plugin', {
        version: listed[0].version, enabled: true, bodyMarker: 'V2_PRIVATE_BODY', canDisable: true, canReenable: true,
      });
      check('store-composer-binding-works-only-when-host-supplies-it', { bindingA: 'profile-A', bindingB: 'profile-B' });
      // B consumes A's rollback backup and reads restored v1.
      const plan = await storeB.request({ op: 'previewRollback', id });
      await storeB.request({ op: 'rollback', id, expectedRevision: plan.revision });
      const afterRollback = (await storeB.request({ op: 'list' })).items[0];
      assert.equal(afterRollback.version, '1.0.0');
      assert.equal(afterRollback.enabled, false);
      assert.ok(!afterRollback.canRollback);
      await storeB.request({ op: 'enable', id, enabled: true });
      assert.match(await loadSkill(storeB, skill, 'acct-b-2'), /V1_PRIVATE_BODY/);
      check('account-b-consumes-a-backup-and-reads-restored-body', {
        version: afterRollback.version, enabledAfterRollback: afterRollback.enabled, bodyMarker: 'V1_PRIVATE_BODY',
      });
      // B uninstalls A's plugin completely (including backup).
      await storeB.request({ op: 'delete', id });
      assert.deepEqual((await storeB.request({ op: 'list' })).items, []);
      assert.equal(storeB.runtimeSnapshot().length, 0);
      assert.equal(db.prepare('SELECT count(*) n FROM bunny_mobile_plugins_v1').get().n, 0);
      assert.equal(db.prepare('SELECT count(*) n FROM bunny_local_previous_v1').get().n, 0);
      check('account-b-uninstalls-a-plugin-and-backup', { pluginRows: 0, backupRows: 0 });
    } finally { db.close(); }
  }
  // Account A restart after B uninstalled: A no longer sees its own plugin or backup.
  {
    const { db, storePromise } = open(file);
    try {
      const storeA = await storePromise;
      assert.deepEqual((await storeA.request({ op: 'list' })).items, []);
      assert.equal(storeA.runtimeSnapshot().length, 0);
      assert.deepEqual(storeA.composerCatalog('assistant'), []);
      check('account-a-restart-after-b-uninstall-sees-nothing', { pluginRows: 0, composerItems: 0 });
    } finally { db.close(); }
  }
  // Account B installs its own plugin; A restart sees it and can read/uninstall it.
  {
    const { db, storePromise } = open(file);
    try {
      const storeB = await storePromise;
      const bPkg = makePlugin('1.0.0', 'B_ACCOUNT_BODY', ['echo'], 'b-only');
      await storeB.request(installOf(bPkg));
      await storeB.request({ op: 'enable', id: 'plugin:b-only', enabled: true });
      assert.match(await loadSkill(storeB, 'b-only:outline', 'acct-b-3'), /B_ACCOUNT_BODY/);
      check('account-b-installs-own-plugin', { id: 'plugin:b-only', marker: 'B_ACCOUNT_BODY' });
    } finally { db.close(); }
  }
  {
    const { db, storePromise } = open(file);
    try {
      const storeA = await storePromise;
      const listed = (await storeA.request({ op: 'list' })).items;
      assert.equal(listed.length, 1);
      assert.equal(listed[0].name, 'b-only');
      assert.equal(listed[0].enabled, true);
      assert.match(await loadSkill(storeA, 'b-only:outline', 'acct-a-2'), /B_ACCOUNT_BODY/);
      await storeA.request({ op: 'enable', id: 'plugin:b-only', enabled: false });
      assert.equal((await storeA.request({ op: 'list' })).items[0].enabled, false);
      await storeA.request({ op: 'delete', id: 'plugin:b-only' });
      assert.deepEqual((await storeA.request({ op: 'list' })).items, []);
      check('account-a-sees-reads-disables-uninstalls-b-plugin', { name: listed[0].name, marker: 'B_ACCOUNT_BODY', uninstalled: true });
    } finally { db.close(); }
  }
  {
    const { db, storePromise } = open(file);
    try {
      const storeB = await storePromise;
      assert.deepEqual((await storeB.request({ op: 'list' })).items, []);
      check('account-b-restart-after-a-uninstall-sees-nothing', { pluginRows: 0 });
    } finally { db.close(); }
  }
});

// 3) Guard option works only when host passes it; Preview route omits the options object.
async function enableAcrossAccountSwitch(withGuard) {
  return withTempDir('v11r-guard-', async (dir) => {
    const db = new DatabaseSync(path.join(dir, 'guard.db'));
    let block = null, entered = null;
    try {
      const store = await mobilePlugins(db, true, async () => {
        if (block) { entered?.resolve(); await block.promise; }
      });
      await store.request(installOf(v1));
      block = Promise.withResolvers();
      entered = Promise.withResolvers();
      let account = 'A';
      const options = withGuard ? { isCurrent: () => account === 'A' } : undefined;
      const pending = store.request({ op: 'enable', id: 'plugin:v11-demo', enabled: true }, options);
      await entered.promise;
      account = 'B';
      block.resolve();
      let error = null;
      try { await pending; } catch (e) { error = String(e.message); }
      const row = (await store.request({ op: 'list' })).items[0];
      return { error, enabled: row.enabled, accountAtCommit: account };
    } finally { db.close(); }
  });
}
const withoutGuard = await enableAcrossAccountSwitch(false);
assert.equal(withoutGuard.error, null);
assert.equal(withoutGuard.enabled, true);
check('unguarded-preview-call-shape-commits-after-account-switch', withoutGuard);

const withGuard = await enableAcrossAccountSwitch(true);
assert.equal(withGuard.error, 'ACCOUNT_CHANGED');
assert.equal(withGuard.enabled, false);
check('store-guard-rejects-switch-when-host-passes-isCurrent', withGuard);

out.storageResult = {
  summary: 'Both synthetic accounts can see, read, disable, enable, rollback, and uninstall each other\'s plugins and backups. mobilePlugins(db, remote, publish) has no owner/profile parameter; rows persist across account switches and process restarts.',
  credentialsNotDynamicallyTested: 'Native MCP/Vault code was not compiled or executed (no kotlinc/JVM deps); credential isolation is reported statically only.',
};
out.staticReferences = {
  previewPluginRoute: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs:1880 calls plugins.request(body) with no {signal,isCurrent}; catch whitelist :1883-1886 lacks CANCELLED/ACCOUNT_CHANGED',
  bridge: 'dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:22-26,84-96 sends only JSON body; no host cancel/account option',
  storeGuard: 'dsh-go/tooling/bunny-plugins/mobile.mjs:735-744 only applies signal/isCurrent when supplied',
  kotlinCredentialIsolation: 'McpRegistry.kt:30-49 keys rows by owner==profile(); AccountBroker.kt:103 returns profile-<active> or local; BunnyMcp.kt:23 uses separate Vault bunny.mcp.v1. Credentials are per-profile in native Vault, while plugin package/enabled/disabled/backup rows above are shared.',
};
console.log(JSON.stringify(out, null, 2));
