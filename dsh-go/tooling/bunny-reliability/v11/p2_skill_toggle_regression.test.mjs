// SPDX-License-Identifier: AGPL-3.0-only
// Independent V11 regression: precise per-skill invalidation without weakening
// whole-package, rollback, uninstall, session or account guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import { pluginZip, localInstall, enablePlugin, fileRead } from '../v10/_helpers.mjs';

const gate = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise((r) => setImmediate(r));
const pick = ({ kind, id, revision, name }) => ({
  kind,
  id,
  revision,
  ...(kind === 'skill' ? { name } : {}),
});
const stateOf = (db, id = 'plugin:multi') =>
  JSON.parse(db.prepare('SELECT body FROM bunny_mobile_plugins_v1 WHERE id=?').get(id).body);
const loadJson = async (turn, name) =>
  JSON.parse(await turn.load({ name }, (read) => read({ name })));

function multiZip(version = '1.0.0', bodySuffix = 'V1') {
  return pluginZip('multi', version, {
    alpha: {
      description: 'ALPHA ' + version,
      body: 'ALPHA-' + bodySuffix,
      files: { 'references/ref.md': 'ALPHA-REF-' + bodySuffix },
    },
    beta: {
      description: 'BETA ' + version,
      body: 'BETA-' + bodySuffix,
      files: { 'references/ref.md': 'BETA-REF-' + bodySuffix },
    },
  });
}

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const m = await mobilePlugins(db, true);
  await m.request(localInstall(multiZip()));
  await m.request(enablePlugin('multi'));
  return { db, m };
}

function refsOf(rows) {
  const byName = {};
  for (const row of rows) byName[row.kind === 'skill' ? row.name : 'plugin'] = pick(row);
  return byName;
}

test('P2 single-skill toggle revokes only the toggled skill; sibling receipts, pending loads and selections stay valid', async (t) => {
  const { db, m } = await setup(t);
  const initial = refsOf(m.composerCatalog('assistant'));
  const alpha = initial['multi:alpha'];
  const beta = initial['multi:beta'];
  const plugin = initial.plugin;
  assert.ok(alpha && beta && plugin, 'catalog exposes both skills and the parent plugin');
  assert.equal(m.resolveSelections('assistant', [beta, alpha, plugin]).length, 3);

  const turn = m.turn('one');
  assert.equal((await loadJson(turn, 'multi:alpha')).ok, true);
  assert.equal((await loadJson(turn, 'multi:beta')).ok, true);
  assert.deepEqual(turn.loadedSkills().sort(), ['multi:alpha', 'multi:beta']);
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'multi:alpha', path: 'references/ref.md' }).content, 'ALPHA-REF-V1');
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).content, 'BETA-REF-V1');

  // Two pending reads: the toggled skill must fail closed, the sibling must finish.
  const releaseAlpha = gate();
  const releaseBeta = gate();
  const pendingAlpha = turn.load({ name: 'multi:alpha' }, async (read) => {
    const result = read({ name: 'multi:alpha' });
    await releaseAlpha.promise;
    return result;
  });
  const pendingBeta = turn.load({ name: 'multi:beta' }, async (read) => {
    const result = read({ name: 'multi:beta' });
    await releaseBeta.promise;
    return result;
  });
  await tick();

  await m.request({ op: 'enable', id: 'plugin:multi', name: 'multi:alpha', enabled: false });
  releaseAlpha.resolve();
  releaseBeta.resolve();
  const lateAlpha = JSON.parse(await pendingAlpha);
  const lateBeta = JSON.parse(await pendingBeta);
  assert.equal(lateAlpha.ok, false);
  assert.equal(lateAlpha.error, 'SKILL_UNAVAILABLE');
  assert.equal(lateBeta.ok, true, 'sibling toggle revoked pending beta read: ' + JSON.stringify(lateBeta));
  assert.match(lateBeta.content, /BETA-BODY|BETA-V1/);

  // The disabled skill is immediately unusable; the sibling receipt/files remain.
  assert.deepEqual(turn.loadedSkills(), ['multi:beta']);
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:alpha', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).content,
    'BETA-REF-V1',
  );
  assert.equal((await loadJson(turn, 'multi:alpha')).error, 'SKILL_UNAVAILABLE');
  assert.doesNotMatch(turn.prompt, /multi:alpha/);
  assert.match(turn.prompt, /multi:beta/);
  const oldTurnSnapshot = m.turn('two');
  assert.doesNotMatch(oldTurnSnapshot.prompt, /multi:alpha/);
  assert.match(oldTurnSnapshot.prompt, /multi:beta/);

  // V11 composerCatalog/selections: beta's token is unchanged; alpha/plugin tokens rotate.
  const afterOff = m.composerCatalog('assistant');
  assert.equal(afterOff.find((r) => r.kind === 'skill' && r.name === 'multi:alpha'), undefined);
  const betaOff = afterOff.find((r) => r.kind === 'skill' && r.name === 'multi:beta');
  const pluginOff = afterOff.find((r) => r.kind === 'plugin');
  assert.equal(betaOff.revision, beta.revision);
  assert.notEqual(pluginOff.revision, plugin.revision, 'plugin row binds visible skills/state');
  assert.deepEqual(m.resolveSelections('assistant', [beta]), [betaOff]);
  assert.throws(() => m.resolveSelections('assistant', [alpha]), /SELECTION_STALE/);
  assert.throws(() => m.resolveSelections('assistant', [plugin]), /SELECTION_STALE/);

  // Persisted state carries per-skill stamps after the precise toggle.
  assert.deepEqual(Object.keys(stateOf(db).skillEpoch ?? {}).sort(), ['multi:alpha', 'multi:beta']);

  // Re-enabling yields a fresh token for alpha; old alpha selections stay dead,
  // beta stays stable, and the old turn never adopts the re-enabled skill.
  await m.request({ op: 'enable', id: 'plugin:multi', name: 'multi:alpha', enabled: true });
  const afterOn = m.composerCatalog('assistant');
  const alphaOn = afterOn.find((r) => r.kind === 'skill' && r.name === 'multi:alpha');
  const betaOn = afterOn.find((r) => r.kind === 'skill' && r.name === 'multi:beta');
  const pluginOn = afterOn.find((r) => r.kind === 'plugin');
  assert.ok(alphaOn);
  assert.notEqual(alphaOn.revision, alpha.revision);
  assert.equal(betaOn.revision, beta.revision);
  assert.notEqual(pluginOn.revision, pluginOff.revision);
  assert.deepEqual(m.resolveSelections('assistant', [beta]), [betaOn]);
  assert.equal(m.resolveSelections('assistant', [pick(alphaOn)]).length, 1);
  assert.throws(() => m.resolveSelections('assistant', [alpha]), /SELECTION_STALE/);
  assert.throws(() => m.resolveSelections('assistant', [plugin]), /SELECTION_STALE/);
  assert.deepEqual(turn.loadedSkills(), ['multi:beta']);
  assert.doesNotMatch(turn.prompt, /multi:alpha/);
  assert.equal((await loadJson(turn, 'multi:alpha')).error, 'SKILL_UNAVAILABLE');
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).content,
    'BETA-REF-V1',
  );
  const newest = m.turn('three');
  assert.match(newest.prompt, /multi:alpha/);
  assert.match(newest.prompt, /multi:beta/);
  assert.equal((await loadJson(newest, 'multi:alpha')).ok, true);
  assert.equal((await loadJson(newest, 'multi:beta')).ok, true);
  assert.deepEqual(newest.loadedSkills().sort(), ['multi:alpha', 'multi:beta']);
});

test('P2 whole-package disable re-enable invalidates every skill token, receipt and selection', async (t) => {
  const { db, m } = await setup(t);
  const before = refsOf(m.composerCatalog('assistant'));
  const turn = m.turn('off');
  assert.equal((await loadJson(turn, 'multi:beta')).ok, true);
  assert.deepEqual(turn.loadedSkills(), ['multi:beta']);

  await m.request(enablePlugin('multi', false));
  assert.deepEqual(turn.loadedSkills(), []);
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.deepEqual(m.composerCatalog('assistant'), []);
  for (const ref of [before['multi:alpha'], before['multi:beta'], before.plugin]) {
    assert.throws(() => m.resolveSelections('assistant', [ref]), /SELECTION_STALE/);
  }
  assert.equal('skillEpoch' in stateOf(db), false, 'whole-package commit clears per-skill stamps');

  await m.request(enablePlugin('multi', true));
  const fresh = refsOf(m.composerCatalog('assistant'));
  assert.notEqual(fresh['multi:alpha'].revision, before['multi:alpha'].revision);
  assert.notEqual(fresh['multi:beta'].revision, before['multi:beta'].revision);
  assert.notEqual(fresh.plugin.revision, before.plugin.revision);
  for (const ref of [before['multi:alpha'], before['multi:beta'], before.plugin]) {
    assert.throws(() => m.resolveSelections('assistant', [ref]), /SELECTION_STALE/);
  }
  assert.equal(m.resolveSelections('assistant', [fresh['multi:alpha'], fresh['multi:beta']]).length, 2);
  assert.deepEqual(turn.loadedSkills(), []);
  const next = m.turn('off');
  assert.deepEqual(next.loadedSkills(), []);
  assert.equal(
    fileRead(next, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_REQUIRED',
  );
});

test('P2 update, rollback and uninstall clear all receipts and selections even after a single-skill toggle created stamps', async (t) => {
  const { db, m } = await setup(t);
  // Create a skillEpoch map first so rollback/update would carry it if cleanup were missing.
  await m.request({ op: 'enable', id: 'plugin:multi', name: 'multi:alpha', enabled: false });
  assert.ok(stateOf(db).skillEpoch, 'single-skill toggle stores per-skill stamps');
  assert.deepEqual(Object.keys(stateOf(db).skillEpoch).sort(), ['multi:alpha', 'multi:beta']);

  const turn = m.turn('upd');
  assert.equal((await loadJson(turn, 'multi:beta')).ok, true);
  const beforeUpdate = refsOf(m.composerCatalog('assistant'));
  assert.ok(beforeUpdate['multi:beta']);

  const update = localInstall(multiZip('2.0.0', 'V2'), { name: 'multi', previous: '1.0.0' });
  const plan = await m.request({ ...update, op: 'previewUpdate' });
  assert.ok(plan.revision);
  assert.equal((await m.request({ op: 'list' })).items[0].version, '1.0.0', 'preview does not write');
  const release = gate();
  const pendingBeta = turn.load({ name: 'multi:beta' }, async (read) => {
    const result = read({ name: 'multi:beta' });
    await release.promise;
    return result;
  });
  await tick();
  await m.request({ ...update, expectedRevision: plan.revision });
  release.resolve();
  assert.equal(JSON.parse(await pendingBeta).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(turn.loadedSkills(), []);
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [beforeUpdate['multi:beta']]), /SELECTION_STALE/);
  assert.equal('skillEpoch' in stateOf(db), false, 'update commit clears per-skill stamps');

  const updated = (await m.request({ op: 'list' })).items[0];
  assert.equal(updated.version, '2.0.0');
  assert.equal(updated.enabled, false);
  await m.request(enablePlugin('multi'));
  const v2Turn = m.turn('v2');
  assert.equal((await loadJson(v2Turn, 'multi:beta')).ok, true);
  assert.match(fileRead(v2Turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).content, /BETA-REF-V2/);
  const beforeRollback = refsOf(m.composerCatalog('assistant'));

  // Rollback preview is read-only; rollback consumes the backup and invalidates all skills.
  const rb = await m.request({ op: 'previewRollback', id: 'plugin:multi' });
  assert.ok(rb.revision);
  assert.equal((await m.request({ op: 'list' })).items[0].version, '2.0.0');
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_local_previous_v1').get().n, 1);
  await m.request({ op: 'rollback', id: 'plugin:multi', expectedRevision: rb.revision });
  const rolled = (await m.request({ op: 'list' })).items[0];
  assert.equal(rolled.version, '1.0.0');
  assert.equal(rolled.enabled, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_local_previous_v1').get().n, 0);
  assert.equal('skillEpoch' in stateOf(db), false, 'rollback commit clears carried per-skill stamps');
  assert.deepEqual(v2Turn.loadedSkills(), []);
  assert.equal(
    fileRead(v2Turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(
    () => m.resolveSelections('assistant', [beforeRollback['multi:beta']]),
    /SELECTION_STALE/,
  );
  await assert.rejects(
    m.request({ op: 'rollback', id: 'plugin:multi', expectedRevision: rb.revision }),
    /CONFLICT/,
  );

  // Uninstall clears receipts/selections; identical reinstall gets a new generation.
  await m.request(enablePlugin('multi'));
  const v1Turn = m.turn('v1-again');
  assert.equal((await loadJson(v1Turn, 'multi:beta')).ok, true);
  const beforeDelete = refsOf(m.composerCatalog('assistant'));
  await m.request({ op: 'delete', id: 'plugin:multi' });
  assert.deepEqual(v1Turn.loadedSkills(), []);
  assert.equal(
    fileRead(v1Turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [beforeDelete['multi:beta']]), /SELECTION_STALE/);
  await m.request(localInstall(multiZip()));
  await m.request(enablePlugin('multi'));
  const reinstalled = refsOf(m.composerCatalog('assistant'));
  assert.notEqual(reinstalled['multi:beta'].revision, beforeDelete['multi:beta'].revision);
  assert.throws(() => m.resolveSelections('assistant', [beforeDelete['multi:beta']]), /SELECTION_STALE/);
  assert.equal(m.resolveSelections('assistant', [reinstalled['multi:beta']]).length, 1);
});

test('P2 account guard, session reset and quarantine still fail closed for every skill', async (t) => {
  const { m } = await setup(t);
  const refs = refsOf(m.composerCatalog('assistant'));
  const turn = m.turn('acct');
  assert.equal((await loadJson(turn, 'multi:beta')).ok, true);
  const rev = (await m.request({ op: 'list' })).items[0].revision;
  let account = 'a';
  const guard = { isCurrent: () => account === 'a' };

  account = 'b';
  await assert.rejects(m.request(enablePlugin('multi', false), guard), /ACCOUNT_CHANGED/);
  await assert.rejects(m.request({ op: 'delete', id: 'plugin:multi' }, guard), /ACCOUNT_CHANGED/);
  await assert.rejects(
    m.request({ op: 'install', kind: 'local', bytes: multiZip('2.0.0', 'V2'), name: 'multi', previous: '1.0.0' }, guard),
    /ACCOUNT_CHANGED/,
  );
  assert.equal((await m.request({ op: 'list' })).items[0].revision, rev);
  assert.equal((await m.request({ op: 'list' })).items[0].enabled, true);
  assert.equal(m.resolveSelections('assistant', [refs['multi:beta']]).length, 1);

  // Host-side account switch/session reset drops the in-memory receipts, and
  // the V11 binding keeps selections owner-specific.
  m.clearSession('acct');
  assert.deepEqual(turn.loadedSkills(), []);
  assert.equal(
    fileRead(turn, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_REQUIRED',
  );
  const signed = m.composerCatalog('assistant', 'profile-a').map(pick);
  assert.throws(() => m.resolveSelections('assistant', signed, 'profile-b'), /SELECTION_STALE/);

  // A quarantined store exposes no catalog, selections or skill access.
  await m.request({ op: 'enable', id: 'plugin:multi', name: 'multi:alpha', enabled: false });
  const turn2 = m.turn('q');
  assert.equal((await loadJson(turn2, 'multi:beta')).ok, true);
  m.quarantine();
  assert.equal(m.available(), false);
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [refs['multi:beta']]), /SELECTION_STALE/);
  assert.equal(
    fileRead(turn2, 'skill_read_file', { name: 'multi:beta', path: 'references/ref.md' }).error,
    'SKILL_UNAVAILABLE',
  );
  assert.equal((await loadJson(turn2, 'multi:beta')).error, 'SKILL_UNAVAILABLE');
});
