// SPDX-License-Identifier: AGPL-3.0-only
// Known defect reproduction: toggling one skill revokes untouched sibling skill receipts/pending loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import { pluginZip, localInstall, enablePlugin, enableSkill, fileRead } from './_helpers.mjs';

const gate = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((r) => setImmediate(r));

test('DEFECT T02: toggling one skill must not revoke receipts or pending loads of untouched sibling skills', async () => {
  const db = new DatabaseSync(':memory:');
  const m = await mobilePlugins(db);
  await m.request(localInstall(pluginZip('demo', '1.0.0', {
    review: { description: 'REVIEW one', body: 'REVIEW-V1', files: { 'references/help.md': 'REF-V1' } },
    notes: { description: 'NOTES one', body: 'NOTES-V1' },
  })));
  await m.request(enablePlugin('demo'));
  const t = m.turn('one');
  assert.equal((await enableSkill(t, 'demo:review')).ok, true);
  const release = gate();
  const pending = t.load({ name: 'demo:review' }, async (read) => {
    const result = read({ name: 'demo:review' });
    await release.promise;
    return result;
  });
  await tick();
  // Only notes is disabled; review is enabled and unchanged.
  await m.request({ op: 'enable', id: 'plugin:demo', name: 'demo:notes', enabled: false });
  release.resolve();
  const late = JSON.parse(await pending);
  assert.equal(late.ok, true, 'sibling toggle revoked pending review read: ' + JSON.stringify({ late, loaded: t.loadedSkills() }));
  assert.equal(fileRead(t, 'skill_read_file', { name: 'demo:review', path: 'references/help.md' }).content, 'REF-V1');
  assert.deepEqual(t.loadedSkills(), ['demo:review']);
  db.close();
});
