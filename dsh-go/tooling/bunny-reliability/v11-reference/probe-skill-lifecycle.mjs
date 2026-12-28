// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic probe: Android mobilePlugins skill catalog, load receipts, scoped skills, update and rollback.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadOfficial, loadMobile, buildPackage, installRequest, skillMd, sha256 } from './probe-lib.mjs';

const official = await loadOfficial();
const { mobilePlugins } = await loadMobile();
const steps = [];
const ok = (name, detail = {}) => {
  steps.push({ name, ...detail });
  console.log('ok - ' + name + (Object.keys(detail).length ? ' ' + JSON.stringify(detail) : ''));
};
const rejectsWith = async (promise, code) => {
  await assert.rejects(promise, (error) => {
    assert.equal(String(error.code ?? error.message), code);
    return true;
  });
};
const json = (text) => JSON.parse(text);

const v1 = buildPackage({
  skills: [
    { name: 'review', description: 'Inspect synthetic data', body: 'Unique review body V1.', extra: { 'references/guide.md': 'Guide line 1\nGuide line 2\nGuide line 3\n' } },
    { name: 'second', description: 'Second synthetic skill', body: 'Second skill body V1.' },
  ],
});
const v2 = buildPackage({
  version: '1.1.0',
  skills: [
    { name: 'review', description: 'Inspect synthetic data', body: 'Unique review body V2.', extra: { 'references/guide.md': 'Guide V2 line 1\nGuide V2 line 2\n' } },
    { name: 'second', description: 'Second synthetic skill', body: 'Second skill body V2.' },
    { name: 'added', description: 'Added synthetic skill', body: 'Added skill body V2.' },
  ],
});
const v2SameVersion = buildPackage({
  version: '1.1.0',
  skills: [{ name: 'review', description: 'Inspect synthetic data', body: 'Same version different bytes.' }],
});

// --- Skill catalog, on-demand read and receipts ---
const db = new DatabaseSync(':memory:');
const manager = await mobilePlugins(db, true);
assert.equal(manager.turn(), null);
const installed = await manager.request(installRequest('local', v1.zip));
assert.equal(installed.id, 'plugin:demo');
let list = await manager.request({ op: 'list' });
assert.equal(list.items[0].enabled, false);
assert.equal(manager.turn('sA', 'assistant'), null);
await manager.request({ op: 'enable', id: installed.id, enabled: true });
ok('installed-default-disabled-then-enabled');

const t1 = manager.turn('sA', 'assistant');
assert.ok(t1);
assert.match(t1.prompt, /demo:review/);
assert.match(t1.prompt, /demo:second/);
assert.match(t1.prompt, /untrusted reference material/i);
assert.doesNotMatch(t1.prompt, /Unique review body V1/);
assert.equal(t1.loaded('demo:review'), false);
const read = json(t1.read({ name: 'demo:review' }));
assert.equal(read.ok, true);
assert.equal(read.untrusted, true);
assert.match(read.content, /Unique review body V1/);
assert.equal(json(t1.read({ name: 'demo:review', extra: 1 })).error, 'SKILL_UNAVAILABLE');
ok('prompt-has-metadata-not-body', { promptChars: t1.prompt.length });

assert.equal(json(t1.file('skill_list_files', { name: 'demo:review' })).error, 'SKILL_REQUIRED');
assert.equal(json(t1.file('skill_list_files', { name: 'demo:second' })).error, 'SKILL_REQUIRED');
const failedLoad = await t1.load({ name: 'demo:second' }, async () => 'not-the-skill-body');
assert.equal(failedLoad, 'not-the-skill-body');
assert.equal(t1.loaded('demo:second'), false);
const loaded = json(await t1.load({ name: 'demo:review' }, (read) => read({ name: 'demo:review' })));
assert.equal(loaded.ok, true);
assert.equal(t1.loaded('demo:review'), true);
const files = json(t1.file('skill_list_files', { name: 'demo:review' }));
assert.equal(files.ok, true);
assert.ok(files.files.includes('references/guide.md'), JSON.stringify(files));
const guide = json(t1.file('skill_read_file', { name: 'demo:review', path: 'references/guide.md', offset: 1, limit: 2 }));
assert.equal(guide.ok, true);
assert.match(guide.content, /Guide line 1/);
assert.doesNotMatch(guide.content, /Guide line 3/);
assert.equal(guide.next_offset, 3);
assert.equal(json(t1.file('skill_read_file', { name: 'demo:review', path: '../SKILL.md' })).error, 'file_missing');
assert.equal(json(t1.file('skill_list_files', { name: 'demo:second' })).error, 'SKILL_REQUIRED');
ok('load-receipt-gates-files', { files: files.files });

const otherSession = manager.turn('sB', 'assistant');
assert.equal(otherSession.loaded('demo:review'), false);
assert.equal(json(otherSession.file('skill_list_files', { name: 'demo:review' })).error, 'SKILL_REQUIRED');
const sameSession = manager.turn('sA', 'assistant');
assert.equal(sameSession.loaded('demo:review'), true);
assert.equal(json(sameSession.file('skill_list_files', { name: 'demo:review' })).ok, true);
const taskSession = manager.turn('sA', 'task');
assert.equal(taskSession.loaded('demo:review'), false);
assert.match(taskSession.prompt, /demo:review/);
manager.clearSession('sA');
assert.equal(manager.turn('sA', 'assistant').loaded('demo:review'), false);
assert.equal(json(manager.turn('sA', 'assistant').file('skill_list_files', { name: 'demo:review' })).error, 'SKILL_REQUIRED');
ok('receipts-per-session-role-and-clear');

// --- Scoped user skill ---
const scoped = await manager.request({ op: 'install', kind: 'user', scope: 'assistant', bytes: Buffer.from(skillMd({ name: 'scoped', description: 'Scoped helper', body: 'Scoped body.' })).toString('base64') });
assert.equal(scoped.id, 'agent:assistant:scoped');
await manager.request({ op: 'enable', id: scoped.id, enabled: true });
const assistantTurn = manager.turn('sC', 'assistant');
const taskTurn = manager.turn('sC', 'task');
assert.match(assistantTurn.prompt, /scoped/);
assert.doesNotMatch(taskTurn.prompt, /scoped/);
assert.match(json(assistantTurn.read({ name: 'scoped' })).content, /Scoped body/);
assert.equal(json(taskTurn.read({ name: 'scoped' })).error, 'SKILL_UNAVAILABLE');
ok('user-skill-scope-role');

// --- Per-skill toggle and revocation during load ---
const scopedPlugin = manager.turn('sA', 'assistant');
const persisted = manager.turn('sB', 'assistant');
const loadedB = json(await persisted.load({ name: 'demo:review' }, (read) => read({ name: 'demo:review' })));
assert.equal(loadedB.ok, true);
await manager.request({ op: 'enable', id: installed.id, name: 'demo:second', enabled: false });
const noSecond = manager.turn('sA', 'assistant');
assert.match(noSecond.prompt, /demo:review/);
assert.doesNotMatch(noSecond.prompt, /demo:second/);
assert.equal(json(noSecond.read({ name: 'demo:second' })).error, 'SKILL_UNAVAILABLE');
await manager.request({ op: 'enable', id: installed.id, name: 'demo:second', enabled: true });
ok('per-skill-disable-removes-from-catalog');

const beforeRevoke = manager.turn('sB', 'assistant');
let revokedDuring;
const revokePromise = beforeRevoke.load({ name: 'demo:second' }, async (read) => {
  await manager.request({ op: 'enable', id: installed.id, enabled: false });
  return read({ name: 'demo:second' });
});
revokedDuring = json(await revokePromise);
assert.equal(revokedDuring.error, 'SKILL_UNAVAILABLE');
assert.equal(beforeRevoke.loaded('demo:second'), false);
assert.doesNotMatch(beforeRevoke.prompt, /demo:/);
assert.match(beforeRevoke.prompt, /scoped/);
assert.equal(json(beforeRevoke.read({ name: 'demo:second' })).error, 'SKILL_UNAVAILABLE');
await manager.request({ op: 'enable', id: installed.id, enabled: true });
assert.equal(json(beforeRevoke.read({ name: 'demo:review' })).error, 'SKILL_UNAVAILABLE');
const freshTurn = manager.turn('sB', 'assistant');
assert.match(freshTurn.prompt, /demo:review/);
assert.equal(freshTurn.loaded('demo:review'), false);
assert.equal(json(freshTurn.file('skill_list_files', { name: 'demo:review' })).error, 'SKILL_REQUIRED');
ok('revocation-invalidates-inflight-and-old-turn');

// --- Local update preview, conflict binding, rollback ---
const b64v2 = v2.zip.toString('base64');
const preview = await manager.request({ op: 'previewUpdate', kind: 'local', name: 'demo', previous: '1.0.0', bytes: b64v2 });
assert.equal(preview.previous, '1.0.0');
assert.equal(preview.version, '1.1.0');
assert.ok(preview.added.includes('demo:added'));
assert.equal(typeof preview.revision, 'string');
await rejectsWith(manager.request({ op: 'previewUpdate', kind: 'local', name: 'demo', previous: '0.9.0', bytes: b64v2 }), 'CONFLICT');
await rejectsWith(manager.request({ op: 'install', kind: 'local', name: 'demo', previous: '1.0.0', bytes: b64v2, expectedRevision: 'wrong' }), 'CONFLICT');
const same = await manager.request({ op: 'previewUpdate', kind: 'local', name: 'demo', previous: '1.0.0', bytes: v2SameVersion.zip.toString('base64') });
assert.equal(same.version, '1.1.0');
await rejectsWith(manager.request({ op: 'install', kind: 'local', name: 'demo', previous: '1.1.0', bytes: v2SameVersion.zip.toString('base64') }), 'CONFLICT');
await manager.request({ op: 'enable', id: installed.id, name: 'demo:second', enabled: false });
const updated = await manager.request({ op: 'install', kind: 'local', name: 'demo', previous: '1.0.0', bytes: b64v2, expectedRevision: preview.revision });
assert.equal(updated.id, 'plugin:demo');
list = await manager.request({ op: 'list' });
let item = list.items[0];
assert.equal(item.version, '1.1.0');
assert.equal(item.enabled, false);
assert.equal(item.canRollback, true);
await manager.request({ op: 'enable', id: installed.id, enabled: true });
let turnV2 = manager.turn('sD', 'assistant');
assert.match(turnV2.prompt, /demo:added/);
assert.doesNotMatch(turnV2.prompt, /demo:second/);
const kept = json(await turnV2.load({ name: 'demo:review' }, (read) => read({ name: 'demo:review' })));
assert.match(kept.content, /Unique review body V2/);
ok('local-update-resets-enabled-keeps-disabled-skill', { added: preview.added, removed: preview.removed });

const rollbackPlan = await manager.request({ op: 'previewRollback', id: installed.id });
assert.equal(rollbackPlan.previous, '1.1.0');
assert.equal(rollbackPlan.version, '1.0.0');
assert.ok(rollbackPlan.removed.includes('demo:added'));
assert.equal(typeof rollbackPlan.revision, 'string');
await rejectsWith(manager.request({ op: 'rollback', id: installed.id, expectedRevision: 'wrong' }), 'CONFLICT');
await manager.request({ op: 'rollback', id: installed.id, expectedRevision: rollbackPlan.revision });
list = await manager.request({ op: 'list' });
item = list.items[0];
assert.equal(item.version, '1.0.0');
assert.equal(item.enabled, false);
assert.equal(item.canRollback, undefined);
await rejectsWith(manager.request({ op: 'previewRollback', id: installed.id }), 'CONFLICT');
await manager.request({ op: 'enable', id: installed.id, enabled: true });
const turnBack = manager.turn('sD', 'assistant');
assert.doesNotMatch(turnBack.prompt, /demo:added/);
assert.doesNotMatch(turnBack.prompt, /demo:second/);
const backRead = json(await turnBack.load({ name: 'demo:review' }, (read) => read({ name: 'demo:review' })));
assert.match(backRead.content, /Unique review body V1/);
ok('rollback-restores-v1-stays-disabled-for-write-and-disabled-skill', { version: item.version, enabled: item.enabled });
db.close();

// --- Market package validation and no rollback backup ---
const marketDb = new DatabaseSync(':memory:');
const market = await mobilePlugins(marketDb, true);
const marketRequest = (version, zip, extra = {}) => ({
  op: 'install', kind: 'market', name: 'demo', version, previous: null,
  bytes: zip.toString('base64'), sha: sha256(zip),
  expires: Date.now() + 600000,
  digest: official.parsePluginArchive(zip).digest.contentDigest, ...extra,
});
await rejectsWith(market.request(marketRequest('1.0.0', v1.zip, { sha: '0'.repeat(64) })), 'ARCHIVE_MISMATCH');
await rejectsWith(market.request(marketRequest('1.0.0', v1.zip, { expires: 1 })), 'ARCHIVE_MISMATCH');
await rejectsWith(market.request(marketRequest('1.0.0', v1.zip, { digest: 'sha256-tree-v1:' + '0'.repeat(64) })), 'TREE_MISMATCH');
await rejectsWith(market.request(marketRequest('9.9.9', v2.zip)), 'PACKAGE_MISMATCH');
const installedMarket = await market.request(marketRequest('1.0.0', v1.zip, { previous: null }));
assert.equal(installedMarket.id, 'plugin:demo');
await market.request({ op: 'enable', id: installedMarket.id, enabled: true });
let marketList = await market.request({ op: 'list' });
assert.equal(marketList.items[0].source, 'market');
assert.equal(marketList.items[0].canRollback, undefined);
await rejectsWith(market.request({ op: 'previewRollback', id: installedMarket.id }), 'CONFLICT');
let versions = await market.request({ op: 'versions', entries: [{ name: 'demo', version: '1.2.0' }, { name: 'fresh', version: '1.0.0' }, { name: 'bad name', version: '1.0.0' }] });
assert.deepEqual(versions.items[0], { action: 'update', previous: '1.0.0' });
assert.deepEqual(versions.items[1], { action: 'install' });
assert.deepEqual(versions.items[2], { action: 'unavailable' });
await rejectsWith(market.request({ op: 'install', kind: 'market', name: 'demo', version: '1.1.0', previous: '1.0.0', bytes: v2.zip.toString('base64'), sha: sha256(v2.zip), expires: Date.now() + 600000, digest: official.parsePluginArchive(v2.zip).digest.contentDigest, expectedRevision: 'wrong' }), 'CONFLICT');
const marketUpdate = await market.request({ op: 'install', kind: 'market', name: 'demo', version: '1.1.0', previous: '1.0.0', bytes: v2.zip.toString('base64'), sha: sha256(v2.zip), expires: Date.now() + 600000, digest: official.parsePluginArchive(v2.zip).digest.contentDigest });
assert.equal(marketUpdate.id, 'plugin:demo');
marketList = await market.request({ op: 'list' });
assert.equal(marketList.items[0].version, '1.1.0');
assert.equal(marketList.items[0].enabled, false);
assert.equal(marketList.items[0].canRollback, undefined);
await rejectsWith(market.request({ op: 'previewRollback', id: installedMarket.id }), 'CONFLICT');
versions = await market.request({ op: 'versions', entries: [{ name: 'demo', version: '1.2.0' }, { name: 'demo', version: '1.1.0' }] });
assert.deepEqual(versions.items[0], { action: 'update', previous: '1.1.0' });
assert.deepEqual(versions.items[1], { action: 'installed', previous: '1.1.0' });
ok('market-validation-and-no-rollback');
marketDb.close();

console.log(JSON.stringify({ probe: 'skill-lifecycle', node: process.version, platform: process.platform, stepCount: steps.length, steps }, null, 2));
