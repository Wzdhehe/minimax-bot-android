// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: local ZIP and Git plugin lifecycle, rollback and faults.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import {
  pluginZip, localInstall, enablePlugin, enableSkill, fileRead,
  repositoryRequest, marketInstall,
} from './_helpers.mjs';

const ID = 'plugin:demo';
const SKILL_A = 'demo:review';
const SKILL_B = 'demo:notes';

async function localSetup(db, version = '1.0.0') {
  const m = await mobilePlugins(db);
  const bytes = pluginZip('demo', version, {
    review: { body: 'OLD-BODY', files: { 'references/help.md': 'OLD-REF', 'scripts/run.py': 'print("old")' } },
    notes: { body: 'NOTES-OLD' },
  });
  await m.request(localInstall(bytes));
  await m.request(enablePlugin('demo'));
  return m;
}

test('T01 local ZIP: default disabled, enable, receipt, upgrade confirm bindings, rollback consumes one backup, uninstall and restart', async () => {
  const db = new DatabaseSync(':memory:');
  let m = await mobilePlugins(db);
  const v1 = pluginZip('demo', '1.0.0', {
    review: { body: 'OLD-BODY', files: { 'references/help.md': 'OLD-REF', 'scripts/run.py': 'print("old")' } },
    notes: { body: 'NOTES-OLD' },
  });
  await m.request(localInstall(v1));
  let item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.enabled, false);
  assert.equal(item.source, 'local');
  assert.equal(item.version, '1.0.0');
  assert.equal(item.canRollback, undefined);
  assert.equal(m.turn('before-enable'), null, 'disabled plugin exposes no skills');

  await m.request(enablePlugin('demo'));
  const turnOld = m.turn('session-old');
  assert.match(turnOld.prompt, /demo:review/);
  assert.match(turnOld.prompt, /demo:notes/);
  const loadedOld = await enableSkill(turnOld, SKILL_A);
  assert.equal(loadedOld.ok, true);
  assert.equal(loadedOld.name, SKILL_A);
  assert.match(loadedOld.content, /OLD-BODY/);
  assert.equal(fileRead(turnOld, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'OLD-REF');
  assert.equal(turnOld.script(SKILL_A, 'run.py'), 'print("old")');
  const firstRevision = m.runtimeSnapshot()[0].revision;

  // Preview and confirmation bind the exact candidate bytes.
  const v2 = pluginZip('demo', '2.0.0', {
    review: { body: 'NEW-BODY', files: { 'references/help.md': 'NEW-REF', 'scripts/run.py': 'print("new")' } },
    notes: { body: 'NOTES-NEW' },
  });
  const update = localInstall(v2, { name: 'demo', previous: '1.0.0' });
  const plan = await m.request({ ...update, op: 'previewUpdate' });
  assert.equal(plan.previous, '1.0.0');
  assert.equal(plan.version, '2.0.0');
  assert.deepEqual(plan.added, []);
  assert.deepEqual(plan.removed, []);
  await assert.rejects(m.request({ ...update, expectedRevision: 'stale' }), /CONFLICT/);
  const otherV2 = pluginZip('demo', '2.0.0', { review: { body: 'OTHER-BODY' } });
  await assert.rejects(m.request({ ...localInstall(otherV2, { name: 'demo', previous: '1.0.0' }), op: 'install', expectedRevision: plan.revision }), /CONFLICT/);
  assert.equal(fileRead(turnOld, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'OLD-REF', 'live state intact after rejected confirm');

  await m.request({ ...update, expectedRevision: plan.revision });
  item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.version, '2.0.0');
  assert.equal(item.enabled, false, 'upgrade disables the plugin');
  assert.equal(item.canRollback, true);
  assert.notEqual(item.revision, firstRevision);
  assert.equal(fileRead(turnOld, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).error, 'SKILL_UNAVAILABLE');
  assert.doesNotMatch(turnOld.prompt, /demo:review/);

  // Receipts do not survive a process restart.
  m = await mobilePlugins(db);
  assert.equal((await m.request({ op: 'list' })).items[0].canRollback, true);
  assert.equal(m.turn('session-old'), null, 'upgraded plugin stays disabled across restart');
  await m.request(enablePlugin('demo'));
  assert.deepEqual(m.turn('session-old').loadedSkills(), [], 'skill receipts do not survive restart');
  const current = m.turn('session-new');
  const beforeLoad = fileRead(current, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' });
  assert.equal(beforeLoad.ok, false);
  assert.equal(beforeLoad.error, 'SKILL_REQUIRED');
  await enableSkill(current, SKILL_A);
  assert.equal(fileRead(current, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'NEW-REF');

  // Rollback preview is reviewed; a failed write keeps both live state and backup.
  const planRb = await m.request({ op: 'previewRollback', id: ID });
  assert.equal(planRb.previous, '2.0.0');
  assert.equal(planRb.version, '1.0.0');
  await assert.rejects(m.request({ op: 'rollback', id: ID, expectedRevision: 'wrong' }), /CONFLICT/);
  db.exec("CREATE TRIGGER fail_rollback BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'disk_full'); END");
  await assert.rejects(m.request({ op: 'rollback', id: ID, expectedRevision: planRb.revision }), /disk_full/);
  db.exec('DROP TRIGGER fail_rollback');
  assert.equal((await m.request({ op: 'list' })).items[0].version, '2.0.0');
  assert.equal((await m.request({ op: 'list' })).items[0].canRollback, true, 'failed rollback leaves the backup reusable');
  assert.equal(fileRead(current, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'NEW-REF');

  await m.request({ op: 'rollback', id: ID, expectedRevision: planRb.revision });
  item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.version, '1.0.0');
  assert.equal(item.enabled, false, 'rollback leaves plugin disabled');
  assert.equal(item.canRollback, undefined, 'backup consumed');
  assert.notEqual(item.revision, firstRevision, 'restored revision differs from original revision');
  assert.equal(fileRead(current, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).error, 'SKILL_UNAVAILABLE', 'old receipt cannot survive rollback');
  await assert.rejects(m.request({ op: 'previewRollback', id: ID }), /CONFLICT/);
  await assert.rejects(m.request({ op: 'rollback', id: ID, expectedRevision: planRb.revision }), /CONFLICT/);

  await m.request(enablePlugin('demo'));
  const restored = m.turn('session-old');
  await enableSkill(restored, SKILL_A);
  assert.equal(fileRead(restored, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'OLD-REF');

  // Uninstall removes plugin and backup, and stays gone after restart.
  await m.request({ op: 'delete', id: ID });
  assert.equal((await m.request({ op: 'list' })).items.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bunny_local_previous_v1').get().n, 0);
  assert.equal((await mobilePlugins(db)).turn('session-old'), null);
  db.close();
});

test('T01 local ZIP faults: failed upgrade triggers roll back backup insert; missing/corrupt backup blocks rollback; backup limit enforced', async () => {
  const db = new DatabaseSync(':memory:');
  const m = await localSetup(db);
  const v2 = pluginZip('demo', '2.0.0', { review: { body: 'NEW' } });
  const update = localInstall(v2, { name: 'demo', previous: '1.0.0' });
  const plan = await m.request({ ...update, op: 'previewUpdate' });
  db.exec("CREATE TRIGGER fail_upgrade BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'no_space'); END");
  await assert.rejects(m.request({ ...update, expectedRevision: plan.revision }), /no_space/);
  db.exec('DROP TRIGGER fail_upgrade');
  assert.equal((await m.request({ op: 'list' })).items[0].version, '1.0.0');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bunny_local_previous_v1').get().n, 0, 'backup insert rolled back with failed save');
  const plan2 = await m.request({ ...update, op: 'previewUpdate' });
  await m.request({ ...update, expectedRevision: plan2.revision });
  assert.equal((await m.request({ op: 'list' })).items[0].version, '2.0.0');

  // Corrupt backup checksum is refused without applying anything.
  db.prepare("UPDATE bunny_local_previous_v1 SET body='{}' WHERE id=?").run(ID);
  await assert.rejects(m.request({ op: 'previewRollback', id: ID }), /CONFLICT/);

  // Missing backup row refuses and hides rollback entry.
  db.prepare('DELETE FROM bunny_local_previous_v1 WHERE id=?').run(ID);
  await assert.rejects(m.request({ op: 'previewRollback', id: ID }), /CONFLICT/);
  assert.equal((await m.request({ op: 'list' })).items[0].canRollback, undefined);

  // Separate store: backup byte budget counts existing rows and rejects the next backup.
  const db2 = new DatabaseSync(':memory:');
  await localSetup(db2);
  db2.prepare('INSERT INTO bunny_local_previous_v1 VALUES(?,?,?,?,?)').run('plugin:other', 'x', '{}', 'x', 31_999_990);
  const m2 = await mobilePlugins(db2);
  const p = await m2.request({ ...localInstall(v2, { name: 'demo', previous: '1.0.0' }), op: 'previewUpdate' });
  await assert.rejects(m2.request({ ...localInstall(v2, { name: 'demo', previous: '1.0.0' }), expectedRevision: p.revision }), /LIMIT/);
  assert.equal((await m2.request({ op: 'list' })).items[0].version, '1.0.0', 'budget failure leaves live package intact');
  db2.close();
  db.close();
});

test('T01 only one backup per id is retained and rollback after second upgrade restores immediately previous version', async () => {
  const db = new DatabaseSync(':memory:');
  const m = await localSetup(db);
  const v2 = pluginZip('demo', '2.0.0', { review: { body: 'V2' } });
  await m.request({ ...localInstall(v2, { name: 'demo', previous: '1.0.0' }) });
  const v3 = pluginZip('demo', '3.0.0', { review: { body: 'V3' } });
  const p3 = await m.request({ ...localInstall(v3, { name: 'demo', previous: '2.0.0' }), op: 'previewUpdate' });
  await m.request({ ...localInstall(v3, { name: 'demo', previous: '2.0.0' }), expectedRevision: p3.revision });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bunny_local_previous_v1 WHERE id=?').get(ID).n, 1);
  const plan = await m.request({ op: 'previewRollback', id: ID });
  assert.equal(plan.previous, '3.0.0');
  assert.equal(plan.version, '2.0.0');
  db.close();
});

test('T01 Git repository: install/update bind origin, reject provenance overwrite, rollback keeps git source and private revision mismatch is observable', async () => {
  const db = new DatabaseSync(':memory:');
  const m = await mobilePlugins(db);
  const q1 = repositoryRequest('1.0.0', 'GIT-V1', 'a');
  const browse = await m.request(q1);
  assert.deepEqual(browse.items, ['plugins/demo']);
  const target = { ...q1, path: browse.items[0] };
  const plan1 = await m.request(target);
  assert.equal(plan1.version, '1.0.0');
  assert.equal(plan1.revision, undefined, 'initial install has no previous state review');
  await assert.rejects(m.request({ ...target, confirm: 'bad-digest' }), /CONFLICT/);
  await m.request({ ...target, confirm: plan1.digest });
  let item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.source, 'local');
  assert.equal(item.enabled, false);
  assert.equal(item.git.repo, 'owner/demo');
  assert.equal(item.git.commit, 'a'.repeat(40));
  assert.equal(item.git.path, 'plugins/demo');
  assert.equal(item.canRollback, undefined);
  await m.request(enablePlugin('demo'));

  // Manual ZIP cannot erase Git provenance.
  await assert.rejects(m.request(localInstall(pluginZip('demo', '2.0.0', { review: { body: 'x' } }), { name: 'demo', previous: '1.0.0' })), /CONFLICT/);

  // Preview update returns a review hash; this differs from list item revision.
  const q2 = repositoryRequest('2.0.0', 'GIT-V2', 'b', { path: 'plugins/demo' });
  const plan2 = await m.request(q2);
  assert.equal(plan2.name, 'demo');
  assert.equal(plan2.previous, '1.0.0');
  assert.equal(plan2.version, '2.0.0');
  assert.equal(plan2.revision === item.revision, false, 'review hash is distinct from package revision');
  const wrongBytes = repositoryRequest('2.0.0', 'GIT-V2-OTHER', 'b', { path: 'plugins/demo' });
  await assert.rejects(m.request({ ...wrongBytes, confirm: plan2.digest, expectedRevision: plan2.revision }), /CONFLICT/);
  await assert.rejects(m.request({ ...q2, repo: 'owner/other' }), /CONFLICT/);
  // Confirm exact reviewed bytes.
  await assert.rejects(m.request({ ...q2, confirm: plan2.digest, expectedRevision: 'stale' }), /CONFLICT/);
  await m.request({ ...q2, confirm: plan2.digest, expectedRevision: plan2.revision });
  item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.version, '2.0.0');
  assert.equal(item.enabled, false);
  assert.equal(item.git.commit, 'b'.repeat(40));
  assert.equal(item.canRollback, true);

  // Market download has no rollback entry, even after a local package was installed before.
  await m.request({ op: 'delete', id: ID });
  await m.request(marketInstall('1.0.0', 'MARKET-V1'));
  await m.request(enablePlugin('demo'));
  item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.source, 'market');
  assert.equal(item.canRollback, undefined);
  await assert.rejects(m.request({ op: 'previewRollback', id: ID }), /CONFLICT/);
  const m2 = marketInstall('2.0.0', 'MARKET-V2', { previous: '1.0.0' });
  await m.request(m2);
  item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.version, '2.0.0');
  assert.equal(item.canRollback, undefined, 'market download keeps no rollback snapshot');
  db.close();
});

test('T01 Git rollback preserves source, disables package and rotates revision consumed once', async () => {
  const db = new DatabaseSync(':memory:');
  let m = await mobilePlugins(db);
  const browse = await m.request(repositoryRequest('1.0.0', 'GIT-OLD', 'c'));
  const q1 = { ...repositoryRequest('1.0.0', 'GIT-OLD', 'c'), path: browse.items[0] };
  const p1 = await m.request(q1);
  await m.request({ ...q1, confirm: p1.digest });
  await m.request(enablePlugin('demo'));
  const oldRevision = (await m.request({ op: 'list' })).items[0].revision;
  const q2 = { ...repositoryRequest('2.0.0', 'GIT-NEW', 'd'), path: browse.items[0] };
  const p2 = await m.request(q2);
  await m.request({ ...q2, confirm: p2.digest, expectedRevision: p2.revision });
  await m.request(enablePlugin('demo'));
  const t = m.turn('git-session');
  await enableSkill(t, SKILL_A);
  assert.equal(fileRead(t, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).content, 'REF GIT-NEW');
  const rp = await m.request({ op: 'previewRollback', id: ID });
  assert.equal(rp.version, '1.0.0');
  await m.request({ op: 'rollback', id: ID, expectedRevision: rp.revision });
  const item = (await m.request({ op: 'list' })).items[0];
  assert.equal(item.version, '1.0.0');
  assert.equal(item.enabled, false);
  assert.equal(item.git.commit, 'c'.repeat(40));
  assert.equal(item.git.path, 'plugins/demo');
  assert.equal(item.canRollback, undefined);
  assert.notEqual(item.revision, oldRevision);
  assert.equal(fileRead(t, 'skill_read_file', { name: SKILL_A, path: 'references/help.md' }).error, 'SKILL_UNAVAILABLE');
  await assert.rejects(m.request({ op: 'rollback', id: ID, expectedRevision: rp.revision }), /CONFLICT/);

  // Restart keeps restored Git provenance; manual ZIP still cannot replace it.
  m = await mobilePlugins(db);
  assert.equal((await m.request({ op: 'list' })).items[0].git.commit, 'c'.repeat(40));
  await assert.rejects(m.request(localInstall(pluginZip('demo', '2.0.0', { review: { body: 'x' } }), { name: 'demo', previous: '1.0.0' })), /CONFLICT/);
  db.close();
});
