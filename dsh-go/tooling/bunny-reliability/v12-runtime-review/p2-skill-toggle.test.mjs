// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance for P2: per-skill toggles must not revoke
// sibling skills in the same package, while whole-package invalidation still
// revokes every skill, pending read, receipt and selection.
// On Windows the product runtime targets POSIX paths; run this file with the
// test-only posix-path-shim as documented in the V12 runtime review report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, strToU8 } from '../../bunny-plugins/node_modules/fflate/esm/index.mjs';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';

const gate = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise(r => setImmediate(r));
const pick = ({ kind, id, revision, name }) => ({
  kind, id, revision, ...(kind === 'skill' ? { name } : {}),
});
const refsBySkill = rows => {
  const map = {};
  for (const row of rows) map[row.kind === 'skill' ? row.name : 'plugin'] = pick(row);
  return map;
};
const stateOf = (db, id = 'plugin:suite') =>
  JSON.parse(db.prepare('SELECT body FROM bunny_mobile_plugins_v1 WHERE id=?').get(id).body);
const loadJson = async (turn, name) =>
  JSON.parse(await turn.load({ name }, read => read({ name })));
const fileRead = (turn, action, params) => JSON.parse(turn.file(action, params));

function pluginZip(version = '1.0.0', suffix = 'V1', skills = ['alpha', 'beta', 'gamma']) {
  const files = {};
  const skillFiles = skills.map(name => 'skills/' + name + '/SKILL.md');
  files['.minimax-plugin/plugin.json'] = strToU8(JSON.stringify({
    schemaVersion: 1, name: 'suite', version,
    author: 'Synthetic', description: 'Synthetic P2 multi-skill package',
    icon: 'icon.png', category: 'Other', exampleQueries: [],
    apps: [], mcpServers: [], skills: skillFiles,
  }));
  files['icon.png'] = strToU8('icon');
  for (const name of skills) {
    const upper = name.toUpperCase();
    files['skills/' + name + '/SKILL.md'] = strToU8(
      '---\nname: ' + name + '\ndescription: ' + upper + ' ' + version + '\n---\n' + upper + '-BODY-' + suffix,
    );
    files['skills/' + name + '/references/ref.md'] = strToU8(upper + '-REF-' + suffix);
  }
  return Buffer.from(zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) })).toString('base64');
}

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const m = await mobilePlugins(db, true);
  const installed = await m.request({ op: 'install', kind: 'local', bytes: pluginZip() });
  assert.equal(installed.id, 'plugin:suite');
  await m.request({ op: 'enable', id: 'plugin:suite', enabled: true });
  return { db, m };
}

test('P2-1 toggling one skill revokes only that skill; sibling receipts, pending loads, files and selections stay valid', async t => {
  const { db, m } = await setup(t);
  const initial = refsBySkill(m.composerCatalog('assistant'));
  const alpha = initial['suite:alpha'];
  const beta = initial['suite:beta'];
  const gamma = initial['suite:gamma'];
  const plugin = initial.plugin;
  assert.ok(alpha && beta && gamma && plugin, 'catalog exposes all three skills and parent plugin');
  assert.equal(m.resolveSelections('assistant', [alpha, beta, gamma, plugin]).length, 4);

  const turn = m.turn('p2-one');
  for (const name of ['suite:alpha', 'suite:beta', 'suite:gamma']) {
    assert.equal((await loadJson(turn, name)).ok, true, name + ' loads');
  }
  assert.deepEqual(turn.loadedSkills().sort(), ['suite:alpha', 'suite:beta', 'suite:gamma']);
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:alpha', path: 'references/ref.md' }).content, 'ALPHA-REF-V1');
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:beta', path: 'references/ref.md' }).content, 'BETA-REF-V1');
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).content, 'GAMMA-REF-V1');

  // Pending read of toggled skill fails closed; sibling pending read still succeeds.
  const releaseAlpha = gate();
  const releaseBeta = gate();
  const pendingAlpha = turn.load({ name: 'suite:alpha' }, async read => {
    const result = read({ name: 'suite:alpha' });
    await releaseAlpha.promise;
    return result;
  });
  const pendingBeta = turn.load({ name: 'suite:beta' }, async read => {
    const result = read({ name: 'suite:beta' });
    await releaseBeta.promise;
    return result;
  });
  await tick();

  await m.request({ op: 'enable', id: 'plugin:suite', name: 'suite:alpha', enabled: false });
  releaseAlpha.resolve();
  releaseBeta.resolve();
  const lateAlpha = JSON.parse(await pendingAlpha);
  const lateBeta = JSON.parse(await pendingBeta);
  assert.equal(lateAlpha.ok, false);
  assert.equal(lateAlpha.error, 'SKILL_UNAVAILABLE');
  assert.equal(lateBeta.ok, true, 'sibling pending read must survive: ' + JSON.stringify(lateBeta));
  assert.match(lateBeta.content, /BETA-BODY-V1/);

  assert.deepEqual(turn.loadedSkills().sort(), ['suite:beta', 'suite:gamma']);
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:alpha', path: 'references/ref.md' }).error, 'SKILL_UNAVAILABLE');
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:beta', path: 'references/ref.md' }).content, 'BETA-REF-V1');
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).content, 'GAMMA-REF-V1');
  assert.equal((await loadJson(turn, 'suite:alpha')).error, 'SKILL_UNAVAILABLE');
  assert.doesNotMatch(turn.prompt, /suite:alpha/);
  assert.match(turn.prompt, /suite:beta/);
  assert.match(turn.prompt, /suite:gamma/);

  const catalogOff = m.composerCatalog('assistant');
  assert.equal(catalogOff.some(r => r.kind === 'skill' && r.name === 'suite:alpha'), false);
  const betaOff = catalogOff.find(r => r.kind === 'skill' && r.name === 'suite:beta');
  const gammaOff = catalogOff.find(r => r.kind === 'skill' && r.name === 'suite:gamma');
  const pluginOff = catalogOff.find(r => r.kind === 'plugin');
  assert.equal(betaOff.revision, beta.revision, 'beta revision unchanged by sibling toggle');
  assert.equal(gammaOff.revision, gamma.revision, 'gamma revision unchanged by sibling toggle');
  assert.notEqual(pluginOff.revision, plugin.revision, 'plugin row binds visible skills/state');
  assert.deepEqual(m.resolveSelections('assistant', [beta, gamma]), [betaOff, gammaOff]);
  assert.throws(() => m.resolveSelections('assistant', [alpha]), /SELECTION_STALE/);
  assert.throws(() => m.resolveSelections('assistant', [plugin]), /SELECTION_STALE/);

  assert.deepEqual(Object.keys(stateOf(db).skillEpoch ?? {}).sort(), ['suite:alpha', 'suite:beta', 'suite:gamma']);

  await m.request({ op: 'enable', id: 'plugin:suite', name: 'suite:alpha', enabled: true });
  const catalogOn = m.composerCatalog('assistant');
  const alphaOn = catalogOn.find(r => r.kind === 'skill' && r.name === 'suite:alpha');
  const betaOn = catalogOn.find(r => r.kind === 'skill' && r.name === 'suite:beta');
  const gammaOn = catalogOn.find(r => r.kind === 'skill' && r.name === 'suite:gamma');
  const pluginOn = catalogOn.find(r => r.kind === 'plugin');
  assert.notEqual(alphaOn.revision, alpha.revision);
  assert.equal(betaOn.revision, beta.revision);
  assert.equal(gammaOn.revision, gamma.revision);
  assert.notEqual(pluginOn.revision, pluginOff.revision);
  assert.equal(m.resolveSelections('assistant', [beta, gamma]).length, 2);
  assert.throws(() => m.resolveSelections('assistant', [alpha]), /SELECTION_STALE/);
  assert.deepEqual(turn.loadedSkills().sort(), ['suite:beta', 'suite:gamma']);
  assert.equal((await loadJson(turn, 'suite:alpha')).error, 'SKILL_UNAVAILABLE');
  const freshTurn = m.turn('p2-two');
  assert.match(freshTurn.prompt, /suite:alpha/);
  assert.equal((await loadJson(freshTurn, 'suite:alpha')).ok, true);
});

test('P2-2 whole-package disable still revokes every sibling skill, pending load, receipt, file and selection', async t => {
  const { db, m } = await setup(t);
  const before = refsBySkill(m.composerCatalog('assistant'));
  const turn = m.turn('p2-off');
  assert.equal((await loadJson(turn, 'suite:beta')).ok, true);
  assert.equal((await loadJson(turn, 'suite:gamma')).ok, true);
  assert.deepEqual(turn.loadedSkills().sort(), ['suite:beta', 'suite:gamma']);

  const release = gate();
  const pending = turn.load({ name: 'suite:gamma' }, async read => {
    const result = read({ name: 'suite:gamma' });
    await release.promise;
    return result;
  });
  await tick();
  await m.request({ op: 'enable', id: 'plugin:suite', enabled: false });
  release.resolve();
  assert.equal(JSON.parse(await pending).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(turn.loadedSkills(), []);
  for (const name of ['suite:alpha', 'suite:beta', 'suite:gamma']) {
    assert.equal(fileRead(turn, 'skill_read_file', { name, path: 'references/ref.md' }).error, 'SKILL_UNAVAILABLE');
  }
  assert.deepEqual(m.composerCatalog('assistant'), []);
  for (const ref of [before['suite:alpha'], before['suite:beta'], before['suite:gamma'], before.plugin]) {
    assert.throws(() => m.resolveSelections('assistant', [ref]), /SELECTION_STALE/);
  }
  assert.equal('skillEpoch' in stateOf(db), false, 'whole-package commit clears per-skill stamps');

  await m.request({ op: 'enable', id: 'plugin:suite', enabled: true });
  const fresh = refsBySkill(m.composerCatalog('assistant'));
  for (const key of ['suite:alpha', 'suite:beta', 'suite:gamma', 'plugin']) {
    assert.notEqual(fresh[key].revision, before[key].revision, key + ' token rotated on whole-package re-enable');
  }
  for (const ref of [before['suite:alpha'], before['suite:beta'], before['suite:gamma'], before.plugin]) {
    assert.throws(() => m.resolveSelections('assistant', [ref]), /SELECTION_STALE/);
  }
  assert.equal(m.resolveSelections('assistant', [fresh['suite:beta'], fresh['suite:gamma']]).length, 2);
  assert.deepEqual(turn.loadedSkills(), []);
  const next = m.turn('p2-off-new');
  assert.equal(fileRead(next, 'skill_read_file', { name: 'suite:beta', path: 'references/ref.md' }).error, 'SKILL_REQUIRED');
  assert.equal((await loadJson(next, 'suite:beta')).ok, true);
});

test('P2-3 update/rollback/uninstall after a single-skill toggle clear per-skill stamps and revoke all siblings', async t => {
  const { db, m } = await setup(t);
  await m.request({ op: 'enable', id: 'plugin:suite', name: 'suite:alpha', enabled: false });
  assert.deepEqual(Object.keys(stateOf(db).skillEpoch).sort(), ['suite:alpha', 'suite:beta', 'suite:gamma']);

  const turn = m.turn('p2-update');
  assert.equal((await loadJson(turn, 'suite:gamma')).ok, true);
  const beforeUpdate = refsBySkill(m.composerCatalog('assistant'));
  const update = { op: 'install', kind: 'local', bytes: pluginZip('2.0.0', 'V2'), name: 'suite', previous: '1.0.0' };
  const plan = await m.request({ ...update, op: 'previewUpdate' });
  assert.ok(plan.revision);
  assert.equal((await m.request({ op: 'list' })).items.find(x => x.name === 'suite').version, '1.0.0');
  await m.request({ ...update, expectedRevision: plan.revision });
  assert.deepEqual(turn.loadedSkills(), []);
  assert.equal(fileRead(turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [beforeUpdate['suite:gamma']]), /SELECTION_STALE/);
  assert.equal('skillEpoch' in stateOf(db), false, 'update clears carried per-skill stamps');

  const updated = (await m.request({ op: 'list' })).items.find(x => x.name === 'suite');
  assert.equal(updated.version, '2.0.0');
  assert.equal(updated.enabled, false);
  await m.request({ op: 'enable', id: 'plugin:suite', enabled: true });
  const v2Turn = m.turn('p2-v2');
  assert.equal((await loadJson(v2Turn, 'suite:gamma')).ok, true);
  assert.equal(fileRead(v2Turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).content, 'GAMMA-REF-V2');
  const beforeRollback = refsBySkill(m.composerCatalog('assistant'));
  const rb = await m.request({ op: 'previewRollback', id: 'plugin:suite' });
  assert.ok(rb.revision);
  await m.request({ op: 'rollback', id: 'plugin:suite', expectedRevision: rb.revision });
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_local_previous_v1').get().n, 0);
  assert.deepEqual(v2Turn.loadedSkills(), []);
  assert.equal(fileRead(v2Turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [beforeRollback['suite:gamma']]), /SELECTION_STALE/);

  await m.request({ op: 'enable', id: 'plugin:suite', enabled: true });
  const v1Turn = m.turn('p2-v1-again');
  assert.equal((await loadJson(v1Turn, 'suite:gamma')).ok, true);
  const beforeDelete = refsBySkill(m.composerCatalog('assistant'));
  await m.request({ op: 'delete', id: 'plugin:suite' });
  assert.deepEqual(v1Turn.loadedSkills(), []);
  assert.equal(fileRead(v1Turn, 'skill_read_file', { name: 'suite:gamma', path: 'references/ref.md' }).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(m.composerCatalog('assistant'), []);
  assert.throws(() => m.resolveSelections('assistant', [beforeDelete['suite:gamma']]), /SELECTION_STALE/);
});
