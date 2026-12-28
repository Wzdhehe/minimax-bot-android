// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { syncBuiltinESMExports } from 'node:module';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { mobilePlugins } from './mobile.generated.mjs';

function pack(version='1.0.0', text='old', name='demo', count=1, prefix='') {
  const files={}, skills=[];
  for(let i=0;i<count;i++){
    const root='skills/item'+i+'/';
    skills.push(root+'SKILL.md');
    files[prefix+root+'SKILL.md']=strToU8('---\nname: item'+i+'\ndescription: example\n---\n'+text);
    files[prefix+root+'references/help.md']=strToU8(text);
  }
  files[prefix+'.minimax-plugin/plugin.json']=strToU8(JSON.stringify({schemaVersion:1,name,version,
    author:'Test',description:'Sample',icon:'icon.png',category:'Other',exampleQueries:[],apps:[],mcpServers:[],skills}));
  files[prefix+'icon.png']=strToU8('icon');
  return Buffer.from(zipSync(files,{level:0,mtime:new Date(2000,0,1)})).toString('base64');
}
const install=(bytes,extra={})=>({op:'install',kind:'local',bytes,...extra});
const id='plugin:demo',name='demo:item0';
const enable={op:'enable',id,enabled:true};
const upgrade=()=>install(pack('2.0.0','new'),{previous:'1.0.0',name:'demo'});
async function setup(db=new DatabaseSync(':memory:'),publish){
  const m=await mobilePlugins(db,false,publish);
  await m.request(install(pack()));
  await m.request(enable);
  return m;
}
async function load(t){
  const data=await t.load({name},read=>read({name}));
  assert.equal(JSON.parse(data).ok,true);
}
const ref=t=>JSON.parse(t.file('skill_read_file',{name,path:'references/help.md'}));

test('repeat enable cannot invalidate receipts or republish',async()=>{
  let calls=0;
  const m=await setup(undefined,async()=>{calls++});
  const t=m.turn('one');
  await load(t);
  await Promise.all([m.request(enable),m.request(enable)]);
  assert.equal(ref(t).content,'old');
  assert.equal(calls,2);
  assert.equal(ref(m.turn('two')).error,'SKILL_REQUIRED');
  assert.equal(ref(m.turn('one','task')).error,'SKILL_REQUIRED');
});

test('preview approval cannot follow different bytes with identical version',async()=>{
  const m=await setup();
  const plan=await m.request({...upgrade(),op:'previewUpdate'});
  await assert.rejects(m.request({...upgrade(),bytes:pack('2.0.0','other'),expectedRevision:plan.revision}),/CONFLICT/);
  await assert.rejects(m.request({...upgrade(),bytes:pack('1.0.0','replacement')}),/CONFLICT/);
  assert.match(m.turn().read({name}),/old/);
});

test('manual ZIP cannot silently remove repository provenance',async()=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const repo={op:'repository',kind:'local',host:'github.com',repo:'owner/project',path:'.',
    commit:'a'.repeat(40),bytes:pack('1.0.0','original','demo',1,'repo/')};
  await m.request({...repo,confirm:(await m.request(repo)).digest});
  await assert.rejects(m.request(upgrade()),/CONFLICT/);
  assert.equal((await m.request({op:'list'})).items[0].git.repo,repo.repo);
});

test('offline catalogue expires and replacing the first page invalidates stale continuations',async t=>{
  t.mock.timers.enable({apis:['Date'],now:100000});
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  const page={plugins:[],has_more:true,next_cursor:'more'};
  const first={op:'marketPage',cursor:''},second={...first,cursor:'more'};
  await m.request({...first,page});
  await m.request({...second,page:{plugins:[]}});
  assert.ok((await m.request(second)).page);
  await m.request({...first,page:{...page,plugins:[{name:'new',version:'1.0.0'}]}});
  assert.deepEqual(await m.request(second),{});
  assert.ok((await (await mobilePlugins(db)).request(first)).page);
  t.mock.timers.tick(8*86400000);
  assert.deepEqual(await m.request(first),{});
});

for(const count of [100,1000])test('catalogue cost '+count,async t=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  for(let i=0;i<count/50;i++){
    const {id}=await m.request(install(pack('1.0.0','hidden','sample'+i,50)));
    await m.request({...enable,id});
  }
  let hashes=0,reads=0,parses=0;
  const hash=crypto.createHash,inflate=zlib.inflateRawSync,parse=JSON.parse;
  try{
    crypto.createHash=(...args)=>{hashes++;return hash(...args)};
    zlib.inflateRawSync=(...args)=>{reads++;return inflate(...args)};
    JSON.parse=(...args)=>{parses++;return parse(...args)};
    syncBuiltinESMExports();
    for(let i=0;i<10;i++){
      assert.equal((await m.request({op:'skills'})).items.length,count+1);
      assert.equal((await m.request({op:'list'})).items.length,count/50);
      assert.equal((await m.request({op:'versions',entries:Array.from({length:count},(_,j)=>({name:'sample'+j,version:'1.0.0'}))})).items.length,count);
      assert.doesNotMatch(m.turn('perf').prompt,/hidden/);
    }
    t.diagnostic(JSON.stringify({count,hashes,reads,parses}));
    assert.equal(reads,0);
    assert.equal(parses,0);
    assert.equal(hashes,0);
  }finally{
    crypto.createHash=hash;zlib.inflateRawSync=inflate;JSON.parse=parse;syncBuiltinESMExports();db.close();
  }
});
