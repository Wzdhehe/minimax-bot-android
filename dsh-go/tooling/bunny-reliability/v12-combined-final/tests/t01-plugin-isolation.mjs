// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {identity} from '../../../bunny-plugins/owner-store.mjs';
import {mobilePlugins} from '../../../bunny-plugins/mobile.generated.mjs';
import {demoZip} from '../../../bunny-plugins/v11-demo.fixture.mjs';
import {pluginWorld,installPayload,loadSkill,selectSkill,tempDir} from '../lib/harness.mjs';

const SKILL='v11-demo:outline';
const PKG='plugin:v11-demo';

test('owner identity: only trusted host binding, strict alphabet, stable ticket and scope key',()=>{
  const a=identity(()=>({owner:'profile-A',generation:'gen-1'}));
  const b=identity(()=>({owner:'profile-A',generation:'gen-2'}));
  assert.equal(a.key,b.key);
  assert.notEqual(a.ticket,b.ticket);
  assert.equal(identity(()=>({owner:'profile-A',generation:'gen-1'})).ticket,a.ticket);
  for(const bad of [{owner:'A B',generation:'g'},{owner:'A',generation:'g/1'},{owner:'',generation:'g'},{owner:'A'},{owner:'A',generation:'x'.repeat(161)},{owner:'A',generation:'g'},{owner:'x'.repeat(161),generation:'g'},{owner:'A.',generation:'g'}]){
    if(bad.owner==='A'&&bad.generation==='g')continue;
    assert.throws(()=>identity(()=>bad),/ACCOUNT_CHANGED/);
  }
  assert.throws(()=>identity(()=>{throw Error('native binding unavailable');}),/ACCOUNT_CHANGED/);
});

test('A/B switch, logout offline, repeated login and restart preserve each owner isolation',async t=>{
  const w=pluginWorld(t);
  let s=await w.open();
  await s.request(installPayload('1.0.0','A_SECRET_BODY'));
  await s.request({op:'enable',id:PKG,enabled:true});
  const turnA=s.turn('sess-1');
  assert.match(await loadSkill(turnA),/A_SECRET_BODY/);
  assert.equal(turnA.loaded(SKILL),true);
  const picks=s.composerCatalog('assistant');
  const rawPick=selectSkill(picks);
  assert.ok(rawPick?.revision);
  const skillPick={kind:rawPick.kind,id:rawPick.id,name:rawPick.name,revision:rawPick.revision};
  assert.equal(s.resolveSelections('assistant',[skillPick]).length,1);
  const ticketA=s.ticket();

  // B: empty namespace, old turn dead, old ticket rejected even after switching back.
  w.login('profile-B');
  assert.equal(turnA.prompt,'');
  assert.equal(turnA.loaded(SKILL),false);
  assert.doesNotMatch(turnA.read({name:SKILL}),/A_SECRET_BODY/);
  assert.deepEqual((await s.request({op:'list'})).items,[]);
  assert.deepEqual(s.runtimeSnapshot(),[]);
  await assert.rejects(s.request({op:'enable',id:PKG,enabled:true}),/INVALID_ACTION/);
  await assert.rejects(s.request({op:'list'},{ticket:ticketA}),/ACCOUNT_CHANGED/);
  await s.request(installPayload('2.0.0','B_SECRET_BODY'));
  await s.request({op:'enable',id:PKG,enabled:true});
  assert.match(await loadSkill(s.turn('same-session')),/B_SECRET_BODY/);
  assert.throws(()=>s.resolveSelections('assistant',[skillPick]),/SELECTION_STALE/);

  // Logout/local: no account plugins; offline local install allowed; market forbidden.
  w.login('local');
  assert.deepEqual((await s.request({op:'list'})).items,[]);
  await assert.rejects(s.request({op:'install',kind:'market'}),/ACCOUNT_REQUIRED|ACCOUNT_CHANGED/);
  await s.request(installPayload('5.0.0','OFFLINE_LOCAL_BODY'));
  await s.request({op:'enable',id:PKG,enabled:true});
  assert.match(await loadSkill(s.turn('local-session')),/OFFLINE_LOCAL_BODY/);

  // Back to A, new login generation, processed restart: A state intact, receipt not carried.
  w.login('profile-A');
  w.restart();
  s=await w.open();
  assert.equal((await s.request({op:'list'})).items[0].version,'1.0.0');
  assert.equal(s.turn('sess-1').loaded(SKILL),false);
  assert.match(await loadSkill(s.turn('sess-1')),/A_SECRET_BODY/);
  assert.throws(()=>s.resolveSelections('assistant',[skillPick]),/SELECTION_STALE/);
  assert.equal(s.turn('sess-1').loaded(SKILL),true);

  // B survives independently after restart and switching.
  w.login('profile-B');
  assert.equal((await s.request({op:'list'})).items[0].version,'2.0.0');
  assert.match(await loadSkill(s.turn('sess-1')),/B_SECRET_BODY/);

  // Client-supplied owner/generation/callbacks are rejected.
  for(const forbidden of [{owner:'profile-A'},{generation:'gen-x'},{profile:'profile-A'},{isCurrent:()=>true}]){
    await assert.rejects(s.request({op:'list',...forbidden}),/INVALID_ACTION/);
  }
});

test('repeated cold start and rapid enter/exit never leak receipts or stale runtime state',async t=>{
  const w=pluginWorld(t);
  let s=await w.open();
  await s.request(installPayload('1.0.0','COLD_BODY'));
  await s.request({op:'enable',id:PKG,enabled:true});
  for(let i=0;i<30;i++){
    w.state.generation='gen-cycle-'+i;
    await s.refresh();
    const before=s.turn('cycle');
    assert.equal(before.loaded(SKILL),false);
    // leave page mid-load: old turn object must stop being live after account generation changes
    const oldTurn=s.turn('cycle');
    w.state.generation='gen-cycle-mid-'+i;
    await s.refresh();
    assert.equal(oldTurn.prompt,'');
    assert.equal(oldTurn.loaded(SKILL),false);
    const fresh=s.turn('cycle');
    assert.ok(fresh);
    assert.match(await loadSkill(fresh),/COLD_BODY/);
    s.clearSession('cycle');
    assert.equal(s.turn('cycle').loaded(SKILL),false);
    assert.equal((await s.request({op:'list'})).items[0].enabled,true);
  }
});

test('corrupt persisted row is quarantined, isolated, deletable and rollback tamper rejected',async t=>{
  const w=pluginWorld(t,{install:false});
  const idA=identity(()=>({owner:'profile-A',generation:'gen-1'})).key;
  let s=await w.open();
  await s.request(installPayload('1.0.0','GOOD_ONE'));
  await s.request({...installPayload('2.0.0','GOOD_TWO'),name:'v11-demo',previous:'1.0.0'});
  // Inject corrupted V12 rows: bad checksum, bad JSON, and valid checksum with invalid body schema.
  w.db.prepare('INSERT OR REPLACE INTO bunny_mobile_plugins_v12 VALUES(?,?,?,?)').run(idA,'plugin:bad-sum','{"bad":','0'.repeat(64));
  const badBody='{"kind":"local","bytes":"!!!","enabled":true,"disabled":[]}';
  const sha=(await import('node:crypto')).createHash('sha256').update(badBody).digest('hex');
  w.db.prepare('INSERT OR REPLACE INTO bunny_mobile_plugins_v12 VALUES(?,?,?,?)').run(idA,'plugin:bad-body',badBody,sha);
  w.restart();
  s=await w.open();
  const list=await s.request({op:'list'});
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].name,'v11-demo');
  assert.deepEqual(list.broken.sort(),['plugin:bad-body','plugin:bad-sum']);
  // Broken entries never expose skills/runtime.
  assert.ok(!(await s.request({op:'skills'})).items.some(x=>x.id.includes('bad-')));
  // Delete broken rows recovers cleanly.
  await s.request({op:'delete',id:'plugin:bad-sum'});
  await s.request({op:'delete',id:'plugin:bad-body'});
  const after=await s.request({op:'list'});
  assert.deepEqual(after.broken,[]);
  assert.equal(after.items.length,1);
  // Corrupt rollback backup: previewRollback/sha mismatch must fail CONFLICT.
  w.db.prepare("UPDATE bunny_local_previous_v12 SET body='{}' WHERE owner=? AND id=?").run(idA,PKG);
  const backup=w.db.prepare('SELECT * FROM bunny_local_previous_v12 WHERE owner=? AND id=?').get(idA,PKG);
  assert.ok(backup);
  await assert.rejects(s.request({op:'previewRollback',id:PKG}),/CONFLICT/);
  // Plugin can still be disabled and removed despite corrupt backup.
  await s.request({op:'enable',id:PKG,enabled:false});
  await s.request({op:'delete',id:PKG});
  assert.equal((await s.request({op:'list'})).items.length,0);
});

test('legacy V1 rows are never adopted as account data except safe builtin switch',async t=>{
  const dir=tempDir(t,'legacy-');
  const db=new DatabaseSync(join(dir,'legacy.sqlite'));
  t.after(()=>{try{db.close();}catch{}});
  // Legacy standalone store writes unowned V1 rows.
  const legacy=await mobilePlugins(db,true,promises=>promises);
  await legacy.request(installPayload('1.0.0','OLD_UNOWNED_BODY'));
  await legacy.request({op:'enable',id:PKG,enabled:true});
  await legacy.request({op:'enable',id:'skill:code-review',enabled:true});
  const before=db.prepare('SELECT * FROM bunny_mobile_plugins_v1 ORDER BY id').all();
  assert.equal(before.length,2);
  // Reuse the same database file for host-owned store.
  db.close();
  const hostDb=new DatabaseSync(join(dir,'legacy.sqlite'));
  t.after(()=>{try{hostDb.close();}catch{}});
  const host=await mobilePlugins(hostDb,true,undefined,{binding:()=>({owner:'profile-X',generation:'gen-1'})});
  // Only builtin device-wide switch migrates; unowned plugin body is not visible to any owner.
  const list=await host.request({op:'list'});
  assert.deepEqual(list.items,[]);
  const skills=await host.request({op:'skills'});
  const builtin=skills.items.find(x=>x.id==='skill:code-review');
  assert.ok(builtin&&builtin.enabled);
  assert.ok(!skills.items.some(x=>x.name==='v11-demo:outline'));
  const after=db==null?[]:hostDb.prepare('SELECT * FROM bunny_mobile_plugins_v1 ORDER BY id').all();
  assert.deepEqual(after,before);
  // No data loss for downgrade: the old standalone reader still sees original plugin.
  const downgrade=await mobilePlugins(hostDb,true);
  assert.match(await loadSkill(downgrade.turn('old')),/OLD_UNOWNED_BODY/);
});
