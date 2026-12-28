// SPDX-License-Identifier: AGPL-3.0-only
// Independent V11 regression: complete Git update revision contract (base state,
// private review, confirm digest and expectedRevision).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mobilePlugins } from '../../bunny-plugins/mobile.generated.mjs';
import { repositoryRequest, enablePlugin } from '../v10/_helpers.mjs';

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const m = await mobilePlugins(db);
  const browse = await m.request(repositoryRequest('1.0.0', 'GIT-1', 'a'));
  assert.ok(browse.items.includes('plugins/demo'), 'synthetic repository exposes the plugin path');
  const path = 'plugins/demo';
  const request = (version, body, letter, extra = {}) => ({
    ...repositoryRequest(version, body, letter),
    path,
    ...extra,
  });
  const list = async () => (await m.request({ op: 'list' })).items[0];
  const backups = () => db.prepare('SELECT count(*) AS n FROM bunny_local_previous_v1').get().n;
  const initial = await m.request(request('1.0.0', 'GIT-1', 'a'));
  assert.equal(initial.name, 'demo');
  assert.equal(initial.version, '1.0.0');
  assert.equal(initial.previous, undefined, 'fresh repository import has no previous version');
  assert.equal(initial.revision, undefined, 'fresh repository import has no installed base revision');
  assert.equal(typeof initial.digest, 'string');
  assert.ok(initial.digest.length > 0);
  const installed = await m.request(request('1.0.0', 'GIT-1', 'a', { confirm: initial.digest }));
  assert.equal(installed.id, 'plugin:demo');
  return { db, m, request, list, backups };
}

test('P1 Git update: preview revision is the installed state revision; digest binds review/bytes; cancel and bad confirms do not mutate', async (t) => {
  const { m, request, list, backups } = await setup(t);
  await m.request(enablePlugin('demo'));
  const before = await list();
  assert.equal(before.enabled, true);
  assert.equal(before.version, '1.0.0');
  assert.equal(before.git.commit, 'a'.repeat(40));
  const rev1 = before.revision;
  assert.ok(rev1);

  // MobileAdmin.updateRepository fetches this preview, then asks the user.
  // A cancel (decide returns false) sends no confirm request and changes nothing.
  const p2 = await m.request(request('2.0.0', 'GIT-2', 'b'));
  assert.equal(p2.name, 'demo');
  assert.equal(p2.previous, '1.0.0');
  assert.equal(p2.version, '2.0.0');
  assert.equal(p2.revision, rev1, 'preview revision must equal the list state revision');
  assert.notEqual(p2.digest, rev1, 'digest is not the installed revision');
  assert.equal(backups(), 0);
  const afterPreview = await list();
  assert.equal(afterPreview.version, '1.0.0');
  assert.equal(afterPreview.enabled, true);
  assert.equal(afterPreview.revision, rev1);
  assert.equal(backups(), 0);

  // Wrong combinations: revision as digest, digest as expectedRevision, altered bytes,
  // or an origin/commit mismatch all fail closed with CONFLICT.
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.revision, expectedRevision: rev1 })),
    /CONFLICT/,
  );
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: p2.digest })),
    /CONFLICT/,
  );
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: rev1.replace(/.$/, rev1.endsWith('0') ? '1' : '0') })),
    /CONFLICT/,
  );
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2-other', 'b', { confirm: p2.digest, expectedRevision: rev1 })),
    /CONFLICT/,
  );
  assert.equal((await list()).version, '1.0.0');
  assert.equal(backups(), 0);

  // Exact MobileAdmin fields: confirm=digest, expectedRevision=preview revision (installed base).
  const confirmed = await m.request(
    request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: p2.revision }),
  );
  assert.equal(confirmed.id, 'plugin:demo');
  const after = await list();
  assert.equal(after.version, '2.0.0');
  assert.equal(after.enabled, false, 'updated plugin starts disabled');
  assert.equal(after.git.commit, 'b'.repeat(40));
  assert.notEqual(after.revision, rev1);
  assert.equal(backups(), 1);

  // Duplicate confirmation / old preview replay cannot reinstall or alter the installed row.
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: rev1 })),
    /CONFLICT/,
  );
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: after.revision })),
    /CONFLICT/,
  );
  const again = await list();
  assert.equal(again.revision, after.revision);
  assert.equal(again.version, '2.0.0');
  assert.equal(again.enabled, false);
  assert.equal(backups(), 1);
});

test('P1 Git update: skill toggle, concurrent preview, rollback, replay and single backup consumption hold', async (t) => {
  const { m, request, list, backups } = await setup(t);
  await m.request(enablePlugin('demo'));
  const rev1 = (await list()).revision;

  // Preview v2, then mutate plugin state (skill toggle) before confirmation.
  // The installed revision stays the same, but the private review/changeId rotates.
  const p2 = await m.request(request('2.0.0', 'GIT-2', 'b'));
  assert.equal(p2.revision, rev1);
  await m.request({ op: 'enable', id: 'plugin:demo', name: 'demo:review', enabled: false });
  assert.equal((await list()).revision, rev1, 'skill toggle does not change list revision');
  await assert.rejects(
    m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2.digest, expectedRevision: rev1 })),
    /CONFLICT/,
    'preview digest must be invalidated by state change',
  );
  assert.equal((await list()).version, '1.0.0');

  // Re-preview after the mutation, then confirm normally.
  const p2b = await m.request(request('2.0.0', 'GIT-2', 'b'));
  assert.equal(p2b.revision, rev1);
  assert.notEqual(p2b.digest, p2.digest, 'digest binds the rotated state changeId');
  await m.request(request('2.0.0', 'GIT-2', 'b', { confirm: p2b.digest, expectedRevision: p2b.revision }));
  const after2 = await list();
  assert.equal(after2.version, '2.0.0');
  assert.equal(after2.enabled, false);
  assert.notEqual(after2.revision, rev1);
  const rev2 = after2.revision;

  // Two independent previews against the same installed state; only the current
  // confirmation wins if the installed state changes before replay.
  await m.request(enablePlugin('demo'));
  const p3 = await m.request(request('3.0.0', 'GIT-3', 'c'));
  const p4 = await m.request(request('4.0.0', 'GIT-4', 'd'));
  assert.equal(p3.revision, rev2);
  assert.equal(p4.revision, rev2);
  const p3b = await m.request(request('3.0.0', 'GIT-3', 'c'));
  assert.equal(p3b.digest, p3.digest, 'same installed state and bytes give the same preview digest');
  await m.request(request('3.0.0', 'GIT-3', 'c', { confirm: p3.digest, expectedRevision: rev2 }));
  const after3 = await list();
  assert.equal(after3.version, '3.0.0');
  const rev3 = after3.revision;
  assert.notEqual(rev3, rev2);

  // Concurrent/stale v4 preview prepared before v3 landed cannot replay.
  await assert.rejects(
    m.request(request('4.0.0', 'GIT-4', 'd', { confirm: p4.digest, expectedRevision: rev2 })),
    /CONFLICT/,
  );
  await assert.rejects(
    m.request(request('4.0.0', 'GIT-4', 'd', { confirm: p4.digest, expectedRevision: rev3 })),
    /CONFLICT/,
    'old digest still binds the superseded review/state',
  );
  assert.equal((await list()).version, '3.0.0');

  // Fresh preview for v4 succeeds and replaces the single backup.
  const p4b = await m.request(request('4.0.0', 'GIT-4', 'd'));
  assert.equal(p4b.revision, rev3);
  await m.request(request('4.0.0', 'GIT-4', 'd', { confirm: p4b.digest, expectedRevision: p4b.revision }));
  const after4 = await list();
  assert.equal(after4.version, '4.0.0');
  assert.equal(after4.enabled, false);
  assert.equal(backups(), 1, 'only one backup row is kept');

  // Rollback preview does not consume; wrong expectedRevision fails; correct review works once.
  const rb = await m.request({ op: 'previewRollback', id: 'plugin:demo' });
  assert.ok(rb.revision);
  assert.equal((await list()).version, '4.0.0');
  assert.equal(backups(), 1);
  await assert.rejects(
    m.request({ op: 'rollback', id: 'plugin:demo', expectedRevision: after4.revision }),
    /CONFLICT/,
  );
  await m.request({ op: 'rollback', id: 'plugin:demo', expectedRevision: rb.revision });
  const rolled = await list();
  assert.equal(rolled.version, '3.0.0');
  assert.equal(rolled.enabled, false, 'rollback keeps the plugin disabled');
  assert.notEqual(rolled.revision, rev3);
  assert.equal(backups(), 0, 'rollback consumes the only backup');

  await assert.rejects(
    m.request({ op: 'rollback', id: 'plugin:demo', expectedRevision: rb.revision }),
    /CONFLICT/,
    'rollback review cannot be replayed after the backup is consumed',
  );
  await assert.rejects(
    m.request(request('4.0.0', 'GIT-4', 'd', { confirm: p4b.digest, expectedRevision: rolled.revision })),
    /CONFLICT/,
    'pre-rollback preview digest cannot be replayed against the restored state',
  );
});
