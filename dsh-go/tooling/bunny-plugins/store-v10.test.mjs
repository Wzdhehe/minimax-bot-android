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
    assert.equal((await m.request({op:"view",name:"sample0:item0"})).content.includes("hidden"),true);
    assert.equal(reads,1);
    assert.equal(parses,1);
  }finally{
    crypto.createHash=hash;zlib.inflateRawSync=inflate;JSON.parse=parse;syncBuiltinESMExports();db.close();
  }
});

test('local rollback survives interruption, consumes one verified backup and revokes old reads',async()=>{
  const db=new DatabaseSync(':memory:');
  let m=await setup(db);
  const old=m.turn('one');
  const originalRevision=m.runtimeSnapshot()[0].revision;
  await load(old);
  await m.request(upgrade());
  assert.equal(ref(old).error,'SKILL_UNAVAILABLE');
  await m.request(enable);
  m=await mobilePlugins(db);
  const current=m.turn('one');
  await load(current);
  assert.equal(ref(current).content,'new');
  const available=async()=> (await m.request({op:'list'})).items.find(p=>'plugin:'+p.name===id).canRollback===true;
  assert.equal(await available(),true);
  const plan=await m.request({op:'previewRollback',id});
  assert.equal(plan.version,'1.0.0');
  const rollback={op:'rollback',id,expectedRevision:plan.revision};
  await assert.rejects(m.request({...rollback,expectedRevision:'stale'}),/CONFLICT/);
  db.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'disk_full'); END");
  await assert.rejects(m.request(rollback),/disk_full/);
  assert.equal(ref(current).content,'new');
  db.exec('DROP TRIGGER fail_restore');
  await m.request(rollback);
  assert.equal(await available(),false);
  assert.equal(ref(current).error,'SKILL_UNAVAILABLE');
  assert.equal(m.turn('one'),null);
  await assert.rejects(m.request(rollback),/CONFLICT/);
  m=await mobilePlugins(db);
  await m.request(enable);
  const restored=m.turn('one');
  assert.notEqual(m.runtimeSnapshot()[0].revision,originalRevision);
  assert.equal(ref(restored).error,'SKILL_REQUIRED');
  await load(restored);
  assert.equal(ref(restored).content,'old');
  await m.request(upgrade());
  await m.request({op:'delete',id});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bunny_local_previous_v1').get().n,0);
  assert.equal((await mobilePlugins(db)).turn('one'),null);
  db.close();
});

test('repository browser never inflates skill bodies before selection',async t=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const files=Object.fromEntries(Array.from({length:100},(_,i)=>['root/item'+i+'/SKILL.md',
    strToU8('---\nname: item'+i+'\ndescription: sample\n---\n'+'example'.repeat(100))]));
  const bytes=Buffer.from(zipSync(files)).toString('base64');
  const q={op:'repository',kind:'user',bytes};
  const descriptor=Object.getOwnPropertyDescriptor(zlib,'createInflateRaw');
  let reads=0;
  try{
    Object.defineProperty(zlib,'createInflateRaw',{...descriptor,value(...args){reads++;return descriptor.value(...args)}});
    syncBuiltinESMExports();
    assert.equal((await m.request(q)).items.length,100);
    t.diagnostic('browse reads='+reads);
    assert.equal(reads,0);
    assert.equal((await m.request({...q,path:'item4'})).name,'item4');
    assert.equal(reads,1);
  }finally{Object.defineProperty(zlib,'createInflateRaw',descriptor);syncBuiltinESMExports()}
});

test('failed catalogue refresh preserves pages, public records exclude account and download fields',async()=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  const query={op:'marketPage',cursor:''};
  const page={plugins:[{name:'demo',version:'1.0.0',account:'private-a',token:'private-b'}],has_more:true,next_cursor:'more'};
  await m.request({...query,page});
  await m.request({...query,cursor:'more',page:{plugins:[]}});
  db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON bunny_market_public_v1 BEGIN SELECT RAISE(ABORT,'full'); END");
  await assert.rejects(m.request({...query,page:{plugins:[]}}),/full/);
  const reopened=await mobilePlugins(db);
  assert.doesNotMatch(JSON.stringify(await reopened.request(query)),/private/);
  assert.equal((await reopened.request(query)).page.next_cursor,'more');
  assert.ok((await reopened.request({...query,cursor:'more'})).page);
  db.close();
});

test('MCP and mixed packages expose only supported declarations, no command execution',async()=>{
  for(const mixed of [false,true]){
    const m=await mobilePlugins(new DatabaseSync(':memory:'),true);
    const manifest={schemaVersion:1,name:'demo',version:'1.0.0',author:'Test',description:'Demo',
      icon:'icon.png',category:'Other',exampleQueries:[],apps:[],skills:mixed?['skills/item0/SKILL.md']:[],
      mcpServers:['tools.mcp.json']};
    const files={
      '.minimax-plugin/plugin.json':strToU8(JSON.stringify(manifest)),
      'icon.png':strToU8('icon'),
      'tools.mcp.json':strToU8(JSON.stringify({schemaVersion:1,mcpServers:{
        api:{type:'streamable-http',url:'https://example.org/api',tools:[]},
        ...(mixed?{blocked:{type:'stdio',command:'never'}}:{})}})),
    };
    if(mixed)files['skills/item0/SKILL.md']=strToU8('---\nname: item0\ndescription: demo\n---\nBody');
    await m.request(install(Buffer.from(zipSync(files)).toString('base64')));
    await m.request(enable);
    const [row]=m.runtimeSnapshot();
    assert.deepEqual(row.servers.map(s=>s.name),['api']);
    assert.deepEqual(row.servers[0].declared,[]);
    assert.deepEqual(row.hooks,[]);
    if(mixed){
      assert.ok((await m.request({op:'list'})).items[0].unsupported.includes('stdio'));
      await load(m.turn('test'));
    }
    await m.request({op:'delete',id});
    assert.deepEqual(m.runtimeSnapshot(),[]);
  }
});

test('separate stores cannot borrow receipts, package state or offline pages',async()=>{
  const a=await setup(),b=await setup();
  await load(a.turn('same'));
  assert.equal(ref(b.turn('same')).error,'SKILL_REQUIRED');
  await a.request({...enable,enabled:false});
  assert.ok(b.turn('same'));
  await a.request({op:'marketPage',cursor:'',page:{plugins:[]}});
  assert.deepEqual(await b.request({op:'marketPage',cursor:''}),{});
});

for(const role of ['assistant','task']){
  test(role+' drops a late skill body and stops advertising revoked skills within the turn',async()=>{
    const m=await setup();
    const turn=m.turn('one',role);
    assert.match(turn.prompt,/demo:item0/);
    const late=await turn.load({name},async read=>{
      const result=read({name});
      assert.equal(JSON.parse(result).ok,true);
      await m.request({...enable,enabled:false});
      return result;
    });
    assert.deepEqual(JSON.parse(late),{ok:false,error:'SKILL_UNAVAILABLE'});
    assert.doesNotMatch(turn.prompt,/demo:item0/);
    await m.request(enable);
    assert.doesNotMatch(turn.prompt,/demo:item0/);
    assert.match(m.turn('one',role).prompt,/demo:item0/);
    assert.equal(ref(m.turn('one',role)).error,'SKILL_REQUIRED');
  });
}

test('an open turn keeps unaffected skills but does not adopt new installations',async()=>{
  const m=await setup();
  await m.request(install(pack('1.0.0','second','second')));
  await m.request({...enable,id:'plugin:second'});
  const turn=m.turn('one');
  await load(turn);
  await m.request({...enable,id:'plugin:second',enabled:false});
  await m.request(install(pack('1.0.0','third','third')));
  await m.request({...enable,id:'plugin:third'});
  assert.match(turn.prompt,/demo:item0/);
  assert.doesNotMatch(turn.prompt,/second:item0|third:item0/);
  assert.equal(ref(turn).content,'old');
  assert.match(m.turn('one').prompt,/third:item0/);
});

test('a hook cannot transfer a receipt to a different skill by changing the arguments',async()=>{
  const m=await setup();
  const turn=m.turn('one');
  const args={name};
  await turn.load(args,read=>{
    const result=read(args);
    args.name='other:skill';
    return result;
  });
  assert.deepEqual(turn.loadedSkills(),[name]);
});
