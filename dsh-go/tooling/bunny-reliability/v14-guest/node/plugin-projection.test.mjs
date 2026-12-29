// SPDX-License-Identifier: AGPL-3.0-only
// Independent executable check of V13 plugin projection index (source, no generated bundle).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {projections} from '../../../bunny-plugins/projection.mjs';
import {compactSkill} from '../../../bunny-plugins/skill-snapshot.mjs';

globalThis.BUNNY_READER = 'v14-guest-test-reader';
const sha = s => createHash('sha256').update(s).digest('hex');
function skill(name) {
  return compactSkill({name, description: 'd', scripts: new Map(), resources: null,
    documents: null, read: () => 'print(1)'});
}
function pkg(name, version = '1.0.0', servers = []) {
  return {info: {name, version, skills: ['main'], servers: servers.map(n => ({name: n}))},
    skills: [skill('main')], servers, hooks: []};
}
test('projection cache is owner-scoped, sealed and rejects invalid shapes', () => {
  const db = new DatabaseSync(':memory:');
  const a = projections(db, 'owner-a', sha);
  const b = projections(db, 'owner-b', sha);
  const p = pkg('demo');
  a.save('plugin:demo', 1, 'sum1', p);
  const hit = a.get('plugin:demo', 1, 'sum1');
  assert(hit && hit.info.name === 'demo');
  assert.equal(a.get('plugin:demo', 2, 'sum1'), undefined, 'revision mismatch');
  assert.equal(a.get('plugin:demo', 1, 'sum2'), undefined, 'checksum mismatch');
  assert.equal(b.get('plugin:demo', 1, 'sum1'), undefined, 'owner isolation');
  // Tamper body in DB: seal must reject.
  db.prepare('UPDATE bunny_projection_v13 SET body=? WHERE owner=? AND id=?').run('{"info":{"name":"demo","version":"1.0.0"},"skills":[]}', 'owner-a', 'plugin:demo');
  assert.equal(a.get('plugin:demo', 1, 'sum1'), undefined, 'tampered body rejected');
  // Invalid package shapes drop instead of caching.
  a.save('plugin:bad', 1, 'sum', pkg('bad', '1.0.0', ['srv']));
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_projection_v13 WHERE id=?').get('plugin:bad').n, 0, 'servers not cached');
  // Remove is owner-scoped.
  a.save('plugin:demo', 1, 'sum1', p);
  b.remove('plugin:demo');
  assert(a.get('plugin:demo', 1, 'sum1'), 'other owner cannot remove');
  a.remove('plugin:demo');
  assert.equal(a.get('plugin:demo', 1, 'sum1'), undefined);
  db.close();
});
