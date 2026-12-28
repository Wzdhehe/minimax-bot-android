// SPDX-License-Identifier: AGPL-3.0-only
// Known defect reproduction: the server preview revision is a review hash, not list revision, while confirm accepts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import { repositoryRequest, enablePlugin } from './_helpers.mjs';

test('DEFECT T01b Git update preview revision differs from list revision; server confirm accepts preview revision', async () => {
  const db = new DatabaseSync(':memory:');
  const m = await mobilePlugins(db);
  const browse = await m.request(repositoryRequest('1.0.0', 'GIT-OLD', 'c'));
  const q1 = { ...repositoryRequest('1.0.0', 'GIT-OLD', 'c'), path: browse.items[0] };
  const p1 = await m.request(q1);
  await m.request({ ...q1, confirm: p1.digest });
  const before = (await m.request({ op: 'list' })).items[0];
  await m.request(enablePlugin('demo'));

  const q2 = { ...repositoryRequest('2.0.0', 'GIT-NEW', 'd'), path: browse.items[0] };
  const preview = await m.request(q2);
  assert.equal(preview.name, 'demo');
  assert.equal(preview.previous, '1.0.0');
  assert.equal(preview.version, '2.0.0');
  assert.ok(preview.revision);
  assert.ok(before.revision);

  // What the Dart client computes at mobile_bridge.dart:272.
  const dartAccepts = preview.name === before.name && preview.previous === before.version && preview.revision === before.revision;
  assert.equal(dartAccepts, true,
    'Dart MobileAdmin.updateRepository compares plan.revision=' + preview.revision +
    ' with list revision=' + before.revision + ' and always rejects CONFLICT');

  // The server itself accepts exactly the preview revision, proving the client check is wrong.
  const confirmed = await m.request({ ...q2, confirm: preview.digest, expectedRevision: preview.revision });
  assert.equal(confirmed.id, 'plugin:demo');
  const after = (await m.request({ op: 'list' })).items[0];
  assert.equal(after.version, '2.0.0');
  assert.equal(after.enabled, false);
  db.close();
});
