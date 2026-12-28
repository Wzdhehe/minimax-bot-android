// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mobilePlugins} from './mobile.generated.mjs';
import {demoInstall,selectItem} from './v11-demo.fixture.mjs';

const id='plugin:v11-demo', name='v11-demo:outline';
const enable={op:'enable',id,enabled:true};
async function setup(t,remote=true,notify){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const store=await mobilePlugins(db,remote,notify);
  return {store,db};
}
test('identical reinstall must not inherit the original connector binding',async t=>{
  const {store:m}=await setup(t);
  const zip=demoInstall();
  await m.request(zip);
  await m.request(enable);
  const old=m.runtimeSnapshot()[0];
  assert.deepEqual(old.servers[0].declared,['echo']);
  await m.request({op:'delete',id});
  await m.request(zip);
  await m.request(enable);
  assert.notEqual(m.runtimeSnapshot()[0].revision,old.revision);
});

test('composer lifecycle, projection, retry, account and per-skill revocation',async t=>{
  const {store:m,db}=await setup(t);
  const zip=demoInstall({description:'Bearer PRIVATE_TOKEN /private/data'});
  await m.request(zip);
  assert.deepEqual(m.composerCatalog('assistant'),[]);
  await m.request(enable);
  const rows=m.composerCatalog('assistant');
  assert.deepEqual(rows.map(s=>s.kind).sort(),['plugin','skill']);
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|private|SKILL.md|\.org|expand|epoch|read|https/);
  const skill=rows.find(x=>x.kind==='skill');
  assert.deepEqual(Object.keys(skill).sort(),['description','id','kind','label','name','revision','source']);
  assert.equal(skill.name,name);
  assert.equal(skill.source,'v11-demo');
  const picks=rows.map(selectItem);
  assert.deepEqual(m.resolveSelections('assistant',[...picks,...picks]),rows);
  assert.deepEqual(m.resolveSelections('assistant'),[]);
  assert.throws(()=>m.resolveSelections('task',picks),/SELECTION_STALE/);
  const signed=m.composerCatalog('assistant','profile-a').map(selectItem);
  assert.throws(()=>m.resolveSelections('assistant',signed,'profile-b'),/SELECTION_STALE/);
  assert.throws(()=>m.composerCatalog('child'),/INVALID_ACTION/);
  for(const bad of [null,'x',[skill],[{...selectItem(skill),path:'x'}],Array(33).fill(selectItem(skill))])
    assert.throws(()=>m.resolveSelections('assistant',bad),/INVALID_SELECTION/);
  const turn=m.turn('one');
  assert.deepEqual(turn.loadedSkills(),[]);
  const loaded=await turn.load({name},read=>read({name}));
  assert.match(loaded,/PRIVATE_FIXTURE_BODY/);
  assert.deepEqual(m.turn('two').loadedSkills(),[]);
  const restored=await mobilePlugins(db,true);
  assert.deepEqual(restored.resolveSelections('assistant',picks),rows);
  assert.deepEqual(restored.turn('one').loadedSkills(),[]);
  await restored.request({...enable,name,enabled:false});
  assert.deepEqual(restored.composerCatalog('assistant').map(x=>x.kind),['plugin']);
  await restored.request({...enable,name});
  assert.throws(()=>restored.resolveSelections('assistant',picks),/SELECTION_STALE/);
  await restored.request({...enable,enabled:false});
  assert.deepEqual(restored.composerCatalog('task'),[]);
  await restored.request({op:'delete',id});
  await restored.request(zip);
  await restored.request(enable);
  assert.throws(()=>restored.resolveSelections('assistant',picks),/SELECTION_STALE/);
});

test('role winners match the actual model turn, no silent fallback',async t=>{
  const {store:m}=await setup(t);
  const add=async scope=>{
    const bytes=Buffer.from('---\nname: code-review\ndescription: example\n---\nBody').toString('base64');
    const {id}=await m.request({op:'install',kind:'user',bytes,scope});
    await m.request({...enable,id});
    return id;
  };
  await m.request({...enable,id:'skill:code-review'});
  const builtin=m.composerCatalog('assistant').map(selectItem);
  const global=await add();
  const scoped=await add('task');
  assert.equal(m.composerCatalog('assistant')[0].id,global);
  assert.equal(m.composerCatalog('task')[0].id,scoped);
  assert.throws(()=>m.resolveSelections('assistant',builtin),/SELECTION_STALE/);
  const old=m.composerCatalog('task').map(selectItem);
  await m.request({op:'delete',id:scoped});
  assert.throws(()=>m.resolveSelections('task',old),/SELECTION_STALE/);
});

test('tool-only plugin visibility, no publication-time reads',async t=>{
  let block;
  const {store:m,db}=await setup(t,true,()=>block?.promise);
  await m.request(demoInstall({skill:false}));
  block=Promise.withResolvers();
  const pending=m.request(enable);
  await new Promise(r=>setImmediate(r));
  try {assert.deepEqual(m.composerCatalog('assistant'),[])}
  finally{block.resolve();await pending}
  assert.deepEqual(m.composerCatalog('assistant').map(x=>x.kind),['plugin']);
  assert.deepEqual((await mobilePlugins(db,false)).composerCatalog('assistant'),[]);
  m.quarantine();
  assert.deepEqual(m.composerCatalog('assistant'),[]);
});

const upgrade=(tools=['echo'])=>({...demoInstall({version:'2.0.0',tools}),name:'v11-demo',previous:'1.0.0'});
test('Git review matches MobileBridge installed revision and binds candidate bytes',async t=>{
  const {store:m}=await setup(t);
  const {zipSync,unzipSync}=await import('fflate');
  function repo(version,commit,description){
    const tree=unzipSync(Buffer.from(demoInstall({version,description}).bytes,'base64'));
    return {op:'repository',kind:'local',host:'github.com',repo:'fixture/demo',path:'tool',subdir:'',
      commit:commit.repeat(40),bytes:Buffer.from(zipSync(Object.fromEntries(
        Object.entries(tree).map(([path,b])=>['root/tool/'+path,b])))).toString('base64')};
  }
  const a=repo('1.0.0','a'),b=repo('2.0.0','b');
  await m.request({...a,confirm:(await m.request(a)).digest});
  await m.request(enable);
  const [item]=(await m.request({op:'list'})).items;
  const plan=await m.request(b);
  assert.equal(plan.revision,item.revision);
  const confirm={confirm:plan.digest,expectedRevision:item.revision};
  await assert.rejects(m.request({...repo('2.0.0','b','different'),...confirm}),/CONFLICT/);
  await assert.rejects(m.request({...b,repo:'different/demo',...confirm}),/CONFLICT/);
  await m.request({...b,...confirm});
  const [updated]=(await m.request({op:'list'})).items;
  assert.equal(updated.git.commit,b.commit);
  assert.equal(updated.enabled,false);
});

test('stale store cannot overwrite another installation or delete its rollback',async t=>{
  const {store:m,db}=await setup(t);
  await m.request(demoInstall());
  await m.request(enable);
  const stale=await mobilePlugins(db,true);
  await m.request(upgrade());
  await assert.rejects(stale.request({op:'delete',id}),/CONFLICT/);
  assert.deepEqual(stale.composerCatalog('assistant'),[]);
  const [row]=(await (await mobilePlugins(db,true)).request({op:'list'})).items;
  assert.equal(row.version,'2.0.0');
  assert.ok(row.canRollback);
});

test('abort in publication, disk failure and account changes cannot finalize an upgrade',async t=>{
  const controller=new AbortController();
  let published,abort=false;
  const {store:m,db}=await setup(t,true,async rows=>{
    published=rows;
    if(abort)controller.abort();
  });
  await m.request(demoInstall());
  await m.request(enable);
  const original=m.runtimeSnapshot();
  const picks=m.composerCatalog('assistant').map(selectItem);
  const next=upgrade(['echo','write']);
  const review=await m.request({...next,op:'previewUpdate'});
  abort=true;
  await assert.rejects(m.request({...next,expectedRevision:review.revision},{signal:controller.signal}),/CANCELLED/);
  assert.deepEqual(published,original);
  abort=false;
  db.exec("CREATE TRIGGER stop_update BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'disk_full'); END");
  await assert.rejects(m.request(next),/disk_full/);
  db.exec('DROP TRIGGER stop_update');
  assert.deepEqual(published,original);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_local_previous_v1').get().n,0);
  const reopened=await mobilePlugins(db,true);
  assert.equal(reopened.resolveSelections('assistant',picks).length,2);
  await reopened.request(next);
  assert.throws(()=>reopened.resolveSelections('assistant',picks),/SELECTION_STALE/);
  assert.deepEqual(reopened.composerCatalog('assistant'),[]);
  assert.ok(review.added.includes('MCP api.write'));
  const plan=await reopened.request({op:'previewRollback',id});
  await reopened.request({op:'rollback',id,expectedRevision:plan.revision});
  await reopened.request(enable);
  await assert.rejects(reopened.request({...next,expectedRevision:review.revision}),/CONFLICT/);
  await reopened.request(next);
  assert.equal(reopened.runtimeSnapshot()[0].enabled,false);
});

test('empty explicit tool list, missing transport and unsupported endpoints have actionable metadata',async t=>{
  for(const [remote,options,code] of [
    [true,{tools:[]},'NO_DECLARED_TOOLS'],[false,{},'MCP_UNAVAILABLE'],
    [true,{url:'https://example.org:9999/mcp'},'MCP_ENDPOINT']]){
    const {store:m}=await setup(t,remote);
    await m.request(demoInstall({...options,skill:false}));
    const [row]=(await m.request({op:'list'})).items;
    assert.ok(row.blockers.includes(code));
    assert.deepEqual(m.composerCatalog('assistant'),[]);
  }
});

test('host account guard stops a queued or publishing write without replacing the previous row',async t=>{
  let account='a',switchNow=false;
  const {store:m,db}=await setup(t,true,async()=>{if(switchNow)account='b'});
  await m.request(demoInstall());
  await m.request(enable);
  const original=m.runtimeSnapshot();
  const guard={isCurrent:()=>account==='a'};
  switchNow=true;
  await assert.rejects(m.request(upgrade(),guard),/ACCOUNT_CHANGED/);
  await assert.rejects(m.request({op:'delete',id},guard),/ACCOUNT_CHANGED/);
  assert.deepEqual((await mobilePlugins(db,true)).runtimeSnapshot(),original);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_local_previous_v1').get().n,0);
});

test('market install cannot be replaced locally or replayed after reinstall',async t=>{
  const {store:m}=await setup(t);
  const {createHash}=await import('node:crypto');
  const {parsePluginArchive}=await import('./official.generated.mjs');
  const zip=demoInstall();
  const bytes=Buffer.from(zip.bytes,'base64');
  const market={...zip,kind:'market',name:'v11-demo',version:'1.0.0',expires:Date.now()+60000,
    sha:createHash('sha256').update(bytes).digest('hex'),digest:parsePluginArchive(bytes).digest.contentDigest};
  await m.request(market);
  await m.request(enable);
  const picks=m.composerCatalog('assistant').map(selectItem);
  await assert.rejects(m.request(upgrade()),/CONFLICT/);
  await assert.rejects(m.request(market),/CONFLICT/);
  await m.request({op:'delete',id});
  await m.request(market);
  await m.request(enable);
  assert.throws(()=>m.resolveSelections('assistant',picks),/SELECTION_STALE/);
});

test('v11-demo: choosing is inert; mocked echo needs service binding, discovery and separate approval',async t=>{
  const {androidMcp}=await import('../android-node-probe/bunny-mcp-android.mjs');
  let device,service;
  const {store:m,db}=await setup(t,true,async()=>device.close());
  const calls=[],handles=new Map();
  device=androidMcp({stream({web:{mcp:q},onEvent}){
    const reply=data=>onEvent({web:{mcp:{ok:true,...data}}});
    if(q.op==='catalog')return reply({owner:'local',services:service?[service]:[]});
    if(q.op==='close'){handles.delete(q.handle);return reply({})}
    if(q.op==='read'){
      const body=handles.get(q.handle);
      handles.delete(q.handle);
      return reply(body?{bytes:Buffer.from(body).toString('base64')}:{done:true});
    }
    const {method,id,params}=JSON.parse(q.body);
    calls.push(method);
    if(method==='tools/call')assert.equal(params.name,'echo');
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{}}:
      method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object'}}]}:
      {content:[{type:'text',text:params?.arguments?.text??''}]};
    const handle=String(calls.length);
    handles.set(handle,JSON.stringify({jsonrpc:'2.0',id,result}));
    return reply({handle,status:id?200:202,headers:{'content-type':'application/json'}});
  }},m);
  t.after(device.close);
  await m.request(demoInstall());
  assert.deepEqual(device.sources(),[]);
  await m.request(enable);
  const picks=m.composerCatalog('task').map(selectItem);
  assert.equal(m.resolveSelections('task',picks).length,2);
  const run={model:{modelId:'model',providerId:'fixture'},source:{sessionId:'task1'},role:'task'};
  const ctx={role:'task',sessionId:'task1',signal:new AbortController().signal,check(){}};
  assert.equal(await device.turn(run,ctx),undefined);
  service={...device.sources()[0],enabled:true,generation:'g1'};
  const rt=await device.turn(run,ctx);
  assert.deepEqual(calls,[]);
  const search={name:'tool_search',params:{service:service.id,query:'echo'}};
  const approved=(call,n)=>({...ctx,permission:{allow:true,requestId:'perm_0000000'+n,
    action:call.name,targetVersion:rt.prepare(call,ctx).version}});
  await assert.rejects(rt.invokeTool(search,ctx));
  const found=await rt.invokeTool(search,approved(search,1));
  const call={name:'mcp_invoke',params:{service:service.id,tool_ref:found.result.data.tools[0].tool_ref,arguments:{text:'ok'}}};
  await assert.rejects(rt.invokeTool(call,approved(search,2)));
  const answer=await rt.invokeTool(call,approved(call,3));
  assert.equal(answer.result.data.content[0].text,'ok');
  const stale=approved(call,4);
  await m.request({...enable,enabled:false});
  await assert.rejects(rt.invokeTool(call,stale));
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/list','initialize','notifications/initialized','tools/call']);
  assert.equal(handles.size,0);
  assert.deepEqual((await mobilePlugins(db,true)).composerCatalog('task'),[]);
});

test('stale confirmations and explicit mutation preconditions cannot act on a replacement',async t=>{
  const {store:m}=await setup(t);
  await m.request(demoInstall());
  await m.request(enable);
  const [old]=(await m.request({op:'list'})).items;
  const next=upgrade();
  const plan=await m.request({...next,op:'previewUpdate'});
  await m.request({...enable,name,enabled:false});
  await assert.rejects(m.request({...next,expectedRevision:plan.revision}),/CONFLICT/);
  await m.request(next);
  const rollback=await m.request({op:'previewRollback',id});
  await m.request(enable);
  await assert.rejects(m.request({op:'rollback',id,expectedRevision:rollback.revision}),/CONFLICT/);
  for(const op of ['enable','delete'])
    await assert.rejects(m.request({id,op,enabled:false,expectedRevision:old.revision}),/CONFLICT/);
  const [row]=(await m.request({op:'list'})).items;
  assert.equal(row.version,'2.0.0');
  assert.equal(row.enabled,true);
  assert.ok(row.canRollback);
});

test('archive scratch is retired after success and failure without touching sibling files',async t=>{
  const {mkdtemp,readdir,writeFile,readFile,unlink,rmdir}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {parsePackage}=await import('./archive.mjs');
  const root=await mkdtemp(join(tmpdir(),'v11-owned-'));
  const marker=join(root,'sibling.txt');
  await writeFile(marker,'synthetic');
  t.after(async()=>{await unlink(marker);await rmdir(root)});
  const bytes=Buffer.from(demoInstall().bytes,'base64');
  assert.equal((await parsePackage(bytes,root)).info.name,'v11-demo');
  assert.deepEqual(await readdir(root),['sibling.txt']);
  await assert.rejects(parsePackage(bytes.subarray(0,100),root));
  assert.equal(await readFile(marker,'utf8'),'synthetic');
  assert.deepEqual(await readdir(root),['sibling.txt']);
});
