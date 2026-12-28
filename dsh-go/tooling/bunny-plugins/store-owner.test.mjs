// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from qa/v11-reference-recheck@9f781662 probe-account-scope.mjs.
// Reuse V11's synthetic package, same DB and skill receipt key in both scopes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mobilePlugins} from './mobile.generated.mjs';
import {demoInstall,selectItem} from './v11-demo.fixture.mjs';

const id='plugin:v11-demo', name='v11-demo:outline';
const install=(version,body,previous)=>({...demoInstall({version,body}),name:'v11-demo',previous});
const enable={op:'enable',id,enabled:true};
const load=turn=>turn.load({name},read=>read({name}));
const list=async store=>(await store.request({op:'list'})).items;
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'owner-v12-'));
  let db,profile,epoch=0;
  function login(owner){profile={owner,generation:'epoch-'+(++epoch)};}
  login('profile-A');
  const binding=()=>profile;
  function restart(){db?.close();db=new DatabaseSync(join(dir,'main.sqlite'));login(profile.owner);}
  restart();
  t.after(()=>{db.close();rmSync(dir,{recursive:true});});
  return {login,binding,restart,get db(){return db;},open:publish=>mobilePlugins(db,true,publish,{binding})};
}

test('same id, distinct contents, receipts and rollback across switch, logout, restart and deletion',async t=>{
  const f=fixture(t);
  let s=await f.open();
  await s.request(install('1.0.0','A_FIRST'));
  await s.request(install('2.0.0','A_SECOND','1.0.0'));
  await s.request(enable);
  const original=(await list(s))[0];
  const picks=s.composerCatalog('assistant').map(selectItem);
  const old=s.turn('same');
  assert.match(await load(old),/A_SECOND/);
  assert.ok(old.loaded(name));
  f.login('profile-B');
  assert.equal(old.prompt,'');
  assert.equal(old.loaded(name),false);
  assert.doesNotMatch(old.read({name}),/A_SECOND/);
  assert.deepEqual(s.runtimeSnapshot(),[]);
  assert.deepEqual(await list(s),[]);
  for(const input of [enable,{op:'view',id,name},{op:'delete',id},{op:'previewRollback',id}])
    await assert.rejects(s.request(input));
  await assert.rejects(s.request({op:'list',owner:'profile-A'}),/INVALID_ACTION/);
  await s.request(install('3.0.0','B_FIRST'));
  await s.request(install('4.0.0','B_SECOND','3.0.0'));
  await s.request(enable);
  assert.equal(s.turn('same').loaded(name),false);
  assert.match(await load(s.turn('same')), /B_SECOND/);
  assert.throws(()=>s.resolveSelections('assistant',picks),/SELECTION_STALE/);
  const planB=await s.request({op:'previewRollback',id});
  f.login('local');
  assert.deepEqual(await list(s),[]);
  await assert.rejects(s.request({op:'install',kind:'market'}),/ACCOUNT_REQUIRED/);
  await s.request(install('5.0.0','OFFLINE'));
  f.login('profile-A');
  f.restart();
  s=await f.open();
  assert.deepEqual((await list(s))[0],original);
  assert.equal(s.turn('same').loaded(name),false);
  assert.throws(()=>s.resolveSelections('assistant',picks),/SELECTION_STALE/);
  await assert.rejects(s.request({op:'rollback',id,expectedRevision:planB.revision}),/CONFLICT/);
  const planA=await s.request({op:'previewRollback',id});
  await s.request({op:'rollback',id,expectedRevision:planA.revision});
  assert.equal((await list(s))[0].enabled,false);
  await s.request(enable);
  assert.match(await load(s.turn('same')),/A_FIRST/);
  await s.request({op:'delete',id});
  f.login('profile-B');
  assert.equal((await list(s))[0].version,'4.0.0');
  await s.request({op:'rollback',id,expectedRevision:planB.revision});
  await s.request(enable);
  assert.match(await load(s.turn('same')),/B_FIRST/);
  f.login('local');
  assert.equal((await list(s))[0].version,'5.0.0');
});

test('V1 unowned records preserved unchanged, only APK builtin is device-wide',async t=>{
  const f=fixture(t);
  const legacy=await mobilePlugins(f.db,true);
  await legacy.request(install('1.0.0','OLD'));
  await legacy.request(install('2.0.0','HISTORICAL','1.0.0'));
  await legacy.request(enable);
  const snapshot=()=>['bunny_mobile_plugins_v1','bunny_local_previous_v1'].map(table=>f.db.prepare('SELECT * FROM '+table).all());
  const before=snapshot();
  const s=await f.open();
  assert.deepEqual(await list(s),[]);
  await s.request({op:'enable',id:'skill:code-review',enabled:true});
  f.login('profile-B');
  assert.deepEqual(await list(s),[]);
  assert.ok(s.composerCatalog('assistant').some(x=>x.id==='skill:code-review'));
  await s.request(install('3.0.0','NEW'));
  assert.deepEqual(snapshot(),before);
  assert.match(await load((await mobilePlugins(f.db,true)).turn('old')),/HISTORICAL/);
});

test('queued, pre-publish, in-publish and ABA fences prevent stale writes or compensation into B',async t=>{
  const f=fixture(t),events=[];
  let gate;
  const s=await f.open(async (rows,ctx)=>{
    if(gate){gate.enter.resolve();await gate.resume.promise;}
    if(ctx.isCurrent())events.push([ctx.owner,rows.map(r=>r.enabled)]);
  });
  await s.request(install('1.0.0','A_FIRST'));
  const ticket=s.ticket();
  const old=s.request(enable);
  f.login('profile-B');
  await assert.rejects(old,/ACCOUNT_CHANGED/);
  f.login('profile-A');
  await assert.rejects(s.request(enable,{ticket}),/ACCOUNT_CHANGED/);
  await s.refresh();
  const before=events.length;
  gate={enter:Promise.withResolvers(),resume:Promise.withResolvers()};
  const pending=s.request(enable);
  await gate.enter.promise;
  const queued=s.request({op:'delete',id});
  f.login('profile-B');
  gate.resume.resolve();
  await assert.rejects(pending,/ACCOUNT_CHANGED/);
  await assert.rejects(queued,/ACCOUNT_CHANGED/);
  assert.equal(events.length,before);
  gate=null;
  await Promise.all([s.refresh(),s.refresh(),list(s)]);
  assert.deepEqual(events.slice(before),[['profile-B',[]]]);
  f.login('profile-A');
  assert.equal((await list(s))[0].enabled,false);
  await s.request(enable);
  const count=events.length;
  await s.request(enable);
  assert.equal(events.length,count);
  const turn=s.turn('same');
  const stale=await turn.load({name},read=>{const result=read({name});f.login('profile-B');return result;});
  assert.equal(JSON.parse(stale).error,'SKILL_UNAVAILABLE');
  assert.equal(turn.loaded(name),false);
});
