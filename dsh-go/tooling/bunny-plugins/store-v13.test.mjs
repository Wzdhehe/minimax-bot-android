// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {syncBuiltinESMExports} from 'node:module';
import zlib from 'node:zlib';
import {mobilePlugins} from './mobile.generated.mjs';
import {demoInstall} from './v11-demo.fixture.mjs';

const id='plugin:v11-demo',name='v11-demo:outline';
const install=(body,version='1.0.0')=>demoInstall({body,version,server:false});
const enable={op:'enable',id,enabled:true};
const view={op:'view',id,name};
function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const open=(owner='a')=>mobilePlugins(db,true,undefined,{binding:()=>({owner,generation:'session'})});
  const rows=()=>db.prepare('select * from bunny_projection_v13').all();
  return {db,open,rows};
}

test('verified hit is lazy, corruption revalidates and damaged source fails closed',async t=>{
  const {db,open,rows}=setup(t);
  const m=await open();
  await m.request(install('ORIGINAL'));
  await m.request(enable);
  const [saved]=rows();
  assert.equal(saved.version,'1.0.0');
  let packs=0,reads=0;
  const {deflateRawSync,inflateRawSync}=zlib;
  try{
    zlib.deflateRawSync=(...a)=>{packs++;return deflateRawSync(...a);};
    zlib.inflateRawSync=(...a)=>{reads++;return inflateRawSync(...a);};
    syncBuiltinESMExports();
    const next=await open();
    await next.request({op:'skills'});
    await next.request({op:'list'});
    assert.deepEqual([packs,reads],[0,0]);
    assert.match((await next.request(view)).content,/ORIGINAL/);
    assert.equal(reads,1);
    for(const key of ['body','seal','version']){
      db.exec("update bunny_projection_v13 set "+key+"='broken'");
      assert.match((await (await open()).request(view)).content,/ORIGINAL/);
      assert.deepEqual(rows(),[saved]);
    }
    assert.equal(packs,3);
    db.exec("update bunny_mobile_plugins_v12 set body='{}'");
    assert.deepEqual((await (await open()).request({op:'list'})).broken,[id]);
  }finally{
    Object.assign(zlib,{deflateRawSync,inflateRawSync});
    syncBuiltinESMExports();
  }
});

test('same plugin across accounts, stale replay, toggle, rollback and delete',async t=>{
  const {open,rows,db}=setup(t);
  const a=await open();
  await a.request(install('FIRST'));
  await a.request(enable);
  const [old]=rows();
  const b=await open('b');
  await b.request(install('SECOND'));
  db.prepare('update bunny_projection_v13 set body=?,seal=? where owner<>?').run(old.body,old.seal,old.owner);
  assert.match((await (await open('b')).request(view)).content,/SECOND/);
  await a.request({...install('UPGRADE','2.0.0'),name:'v11-demo',previous:'1.0.0'});
  await a.request(enable);
  await a.request({...enable,name,enabled:false});
  db.prepare('update bunny_projection_v13 set version=?,body=?,seal=? where owner=?').run(old.version,old.body,old.seal,old.owner);
  const next=await open();
  assert.match((await next.request(view)).content,/UPGRADE/);
  assert.equal((await next.request({op:'skills'})).items.find(s=>s.name===name).enabled,false);
  const plan=await next.request({op:'previewRollback',id});
  await next.request({op:'rollback',id,expectedRevision:plan.revision});
  assert.notEqual(rows().find(r=>r.owner===old.owner).seal,old.seal);
  const restored=await open();
  assert.match((await restored.request(view)).content,/FIRST/);
  assert.equal((await restored.request({op:'list'})).items[0].enabled,false);
  await restored.request({op:'delete',id});
  assert.equal(rows().length,1);
  assert.notEqual(rows()[0].owner,old.owner);
});

test('MCP stays on full parser, public page piggybacks versions, duplicate write is inert',async t=>{
  const {open,rows,db}=setup(t);
  const m=await open();
  await m.request(demoInstall({server:true}));
  assert.equal(rows().length,0);
  const entries=[{name:'demo',version:'1.0.0'}];
  const publicPage={cursor:'',page:{plugins:entries}};
  const op={op:'versions',entries,publicPage};
  assert.equal((await m.request(op)).items[0].action,'install');
  const changes=()=>db.prepare('select total_changes() n').get().n;
  const n=changes();
  await m.request(op);
  assert.equal(changes(),n);
  const result=await m.request({op:'marketPage',cursor:''});
  assert.equal(result.page.plugins[0].name,'demo');
});
