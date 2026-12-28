// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: concurrent skill reads, revocation, role isolation and Ubuntu gating.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import { coordinate } from '../../android-node-probe/bunny-actions.mjs';
import { pluginZip, localInstall, enablePlugin, enableSkill, fileRead } from './_helpers.mjs';

const MODEL = { providerId: 'p', modelId: 'm', apiFormat: 'openai-completions', contextWindow: 64000 };

function demoV1() {
  return pluginZip('demo', '1.0.0', {
    review: { description: 'REVIEW one', body: 'REVIEW-V1', files: { 'references/help.md': 'REF-V1', 'scripts/run.py': 'print("v1")' } },
    notes: { description: 'NOTES one', body: 'NOTES-V1', files: { 'references/notes.md': 'NOTE-REF' } },
  });
}
function otherV1() {
  return pluginZip('other', '1.0.0', {
    extra: { description: 'EXTRA one', body: 'EXTRA-V1', files: { 'references/help.md': 'EXTRA-REF' } },
  });
}
function demoV2() {
  return pluginZip('demo', '2.0.0', {
    review: { description: 'REVIEW two', body: 'REVIEW-V2', files: { 'references/help.md': 'REF-V2' } },
    notes: { description: 'NOTES two', body: 'NOTES-V2' },
  });
}
async function setup() {
  const db = new DatabaseSync(':memory:');
  const m = await mobilePlugins(db);
  await m.request(localInstall(demoV1()));
  await m.request(enablePlugin('demo'));
  await m.request(localInstall(otherV1()));
  await m.request(enablePlugin('other'));
  return { db, m };
}
const gate = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise((r) => setImmediate(r));

test('T02 concurrent different-skill reads across main/task: disable drops only the revoked plugin, keeps unrelated receipt and blocks cross-role reuse', async () => {
  const { db, m } = await setup();
  const main = m.turn('shared');
  const task = m.turn('shared', 'task');
  const loadedMain = await enableSkill(main, 'demo:review');
  assert.equal(loadedMain.ok, true);
  assert.equal(loadedMain.name, 'demo:review');
  assert.equal(loadedMain.untrusted, true);
  assert.match(loadedMain.content, /REVIEW-V1/);
  assert.equal(loadedMain.content, JSON.parse(main.read({ name: 'demo:review' })).content);
  assert.match(main.prompt, /demo:review/);
  assert.match(main.prompt, /other:extra/);

  // Task receipt cannot be borrowed from main for the same session id.
  let cross = fileRead(task, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' });
  assert.equal(cross.error, 'SKILL_REQUIRED', 'task role has catalog but no receipt');
  cross = fileRead(m.turn('shared', 'task'), 'skill_read_file', { name: 'demo:review', path: 'references/help.md' });
  assert.equal(cross.error, 'SKILL_REQUIRED', 'same session id but task role has no receipt');
  assert.match(task.prompt, /demo:review/);

  const releaseMain = gate(), releaseTask = gate();
  const pendingMain = main.load({ name: 'demo:notes' }, async (read) => {
    const result = read({ name: 'demo:notes' });
    await releaseMain.promise;
    return result;
  });
  const pendingTask = task.load({ name: 'other:extra' }, async (read) => {
    const result = read({ name: 'other:extra' });
    await releaseTask.promise;
    return result;
  });
  await tick();
  await m.request(enablePlugin('demo', false));
  releaseMain.resolve();
  releaseTask.resolve();
  const lateMain = JSON.parse(await pendingMain);
  const lateTask = JSON.parse(await pendingTask);
  assert.equal(lateMain.error, 'SKILL_UNAVAILABLE', 'disabled plugin pending body is dropped');
  assert.equal(lateTask.ok, true, 'unrelated plugin pending skill still succeeds');
  assert.deepEqual(task.loadedSkills(), ['other:extra']);
  assert.doesNotMatch(main.prompt, /demo:/, 'revoked plugin removed from old turn');
  assert.match(main.prompt, /other:extra/, 'unaffected skill stays in old turn prompt');
  assert.match(task.prompt, /other:extra/);
  const unaffected = fileRead(task, 'skill_read_file', { name: 'other:extra', path: 'references/help.md' });
  assert.equal(unaffected.ok, true);
  assert.equal(unaffected.content, 'EXTRA-REF');
  assert.equal(fileRead(main, 'skill_read_file', { name: 'other:extra', path: 'references/help.md' }).error, 'SKILL_REQUIRED', 'main cannot use task receipt');
  // Re-enable must not resurrect the old turn's catalog or receipt.
  await m.request(enablePlugin('demo', true));
  assert.doesNotMatch(main.prompt, /demo:review/);
  assert.equal(fileRead(main, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).error, 'SKILL_UNAVAILABLE');
  assert.equal(JSON.parse(await main.load({ name: 'demo:review' }, (r) => r({ name: 'demo:review' }))).error, 'SKILL_UNAVAILABLE');
  assert.match(m.turn('shared').prompt, /demo:review/);
  db.close();
});

test('T02 uninstall and version switch during a pending read reject late body and keep other plugins valid', async () => {
  for (const mode of ['uninstall', 'switch']) {
    const { db, m } = await setup();
    const main = m.turn('s1');
    const task = m.turn('s2', 'task');
    assert.equal((await enableSkill(task, 'other:extra')).ok, true);
    const release = gate();
    const pending = main.load({ name: 'demo:review' }, async (read) => {
      const result = read({ name: 'demo:review' });
      await release.promise;
      return result;
    });
    await tick();
    if (mode === 'uninstall') {
      await m.request({ op: 'delete', id: 'plugin:demo' });
    } else {
      const update = localInstall(demoV2(), { name: 'demo', previous: '1.0.0' });
      const plan = await m.request({ ...update, op: 'previewUpdate' });
      await m.request({ ...update, expectedRevision: plan.revision });
      await m.request(enablePlugin('demo'));
    }
    release.resolve();
    const late = JSON.parse(await pending);
    assert.equal(late.ok, false, mode + ': late body must not return');
    assert.equal(late.error, 'SKILL_UNAVAILABLE', mode + ': pending load rejected');
    assert.doesNotMatch(main.prompt, /demo:/, mode + ': old turn loses switched package');
    assert.match(main.prompt, /other:extra/, mode + ': unrelated skills remain');
    assert.equal(fileRead(main, 'skill_read_file', { name: 'other:extra', path: 'references/help.md' }).error, 'SKILL_REQUIRED');
    const taskRef = fileRead(task, 'skill_read_file', { name: 'other:extra', path: 'references/help.md' });
    assert.equal(taskRef.ok, true, mode + ': task receipt unaffected');
    assert.equal(taskRef.content, 'EXTRA-REF');
    if (mode === 'switch') {
      const fresh = m.turn('s1');
      assert.match(fresh.prompt, /REVIEW two/);
      assert.equal(fileRead(fresh, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).error, 'SKILL_REQUIRED');
      const loaded = await enableSkill(fresh, 'demo:review');
      assert.match(loaded.content, /REVIEW-V2/);
      assert.equal(fileRead(fresh, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).content, 'REF-V2');
      assert.equal(fresh.script('demo:review', 'run.py'), undefined, 'removed script not available');
    } else {
      assert.equal((await enableSkill(main, 'other:extra')).ok, true, 'other plugin still loadable after delete');
    }
    db.close();
  }
});

test('T02 clearSession cancels pending reads for both roles of that session only and keeps other session receipt', async () => {
  const { db, m } = await setup();
  const keep = m.turn('keep');
  assert.equal((await enableSkill(keep, 'demo:review')).ok, true);
  const s1main = m.turn('s1');
  const s1task = m.turn('s1', 'task');
  assert.equal((await enableSkill(s1main, 'demo:notes')).ok, true);
  assert.equal((await enableSkill(s1task, 'demo:review')).ok, true);
  const release = gate();
  const pending = s1task.load({ name: 'other:extra' }, async (read) => {
    const result = read({ name: 'other:extra' });
    await release.promise;
    return result;
  });
  await tick();
  m.clearSession('s1');
  release.resolve();
  assert.equal(JSON.parse(await pending).error, 'SKILL_UNAVAILABLE');
  assert.deepEqual(m.turn('s1').loadedSkills(), []);
  assert.deepEqual(m.turn('s1', 'task').loadedSkills(), []);
  assert.equal(fileRead(s1main, 'skill_read_file', { name: 'demo:notes', path: 'references/notes.md' }).ok, false);
  assert.equal(fileRead(s1main, 'skill_read_file', { name: 'demo:notes', path: 'references/notes.md' }).error, 'SKILL_REQUIRED');
  assert.deepEqual(m.turn('keep').loadedSkills(), ['demo:review']);
  assert.equal(fileRead(m.turn('keep'), 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).content, 'REF-V1');
  db.close();
});

test('T02 old turn never adopts a newly installed plugin and retains its own loaded skills', async () => {
  const { db, m } = await setup();
  const old = m.turn('old');
  assert.equal((await enableSkill(old, 'demo:review')).ok, true);
  await m.request(localInstall(pluginZip('third', '1.0.0', { fresh: { body: 'FRESH' } })));
  await m.request(enablePlugin('third'));
  assert.doesNotMatch(old.prompt, /third:fresh/);
  assert.match(old.prompt, /demo:review/);
  assert.equal(JSON.parse(await old.load({ name: 'third:fresh' }, (r) => r({ name: 'third:fresh' }))).error, 'SKILL_UNAVAILABLE');
  assert.equal(fileRead(old, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).content, 'REF-V1');
  assert.equal(fileRead(old, 'skill_read_file', { name: 'third:fresh', path: 'SKILL.md' }).error, 'SKILL_UNAVAILABLE');
  const next = m.turn('old');
  assert.match(next.prompt, /third:fresh/);
  assert.equal(fileRead(next, 'skill_read_file', { name: 'third:fresh', path: 'SKILL.md' }).ok, false);
  db.close();
});
