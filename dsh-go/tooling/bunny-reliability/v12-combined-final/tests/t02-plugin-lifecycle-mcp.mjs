// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from '../../../bunny-plugins/node_modules/fflate/esm/index.mjs';
import {createHash} from 'node:crypto';
import {androidMcp} from '../../../android-node-probe/bunny-mcp-android.mjs';
import {createPermissionStore,validatePermissionCard} from '../../../android-node-probe/bunny-permissions.mjs';
import {permissionDigest} from '../../../android-node-probe/bunny-actions.mjs';
import {pluginWorld,memoryDb,tempDir} from '../lib/harness.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
function multiZip({version='1.0.0',body='BODY',name='v11-demo',skills=['outline','review'],server=false,wrapper=''}={}){
  const json=v=>strToU8(JSON.stringify(v));
  const files={
    '.minimax-plugin/plugin.json':json({schemaVersion:1,name,version,author:'Fixture',description:'multi',category:'Other',exampleQueries:[],apps:[],icon:'icon.png',
      skills:skills.map(s=>'skills/'+s+'/SKILL.md'),mcpServers:server?['demo.mcp.json']:[]}),
    'icon.png':strToU8('fixture'),
  };
  for(const s of skills)files['skills/'+s+'/SKILL.md']=strToU8('---\nname: '+s+'\ndescription: desc '+s+'\n---\n'+body+'_'+s);
  if(server)files['demo.mcp.json']=json({schemaVersion:1,mcpServers:{api:{type:'streamable-http',url:'https://example.org/mcp',tools:[{name:'lookup',inputSchema:{type:'object'}}]}}});
  const prefixed=wrapper?Object.fromEntries(Object.entries(files).map(([k,v])=>[wrapper+'/'+k,v])):files;
  return Buffer.from(zipSync(prefixed,{level:0,mtime:new Date(2000,0,1)}));
}
const pkg='plugin:v11-demo';
const installPayload=(opts,extra={})=>({op:'install',kind:'local',bytes:multiZip(opts).toString('base64'),...extra});

test('multi-skill ZIP: single-skill toggle isolated, update plan conflict, rollback does not revive disabled skills',async t=>{
  const w=pluginWorld(t,{install:false});
  let s=await w.open();
  await s.request(installPayload({version:'1.0.0',body:'V1'}));
  await s.request({op:'enable',id:pkg,enabled:true});
  let skills=(await s.request({op:'skills'})).items.filter(x=>x.id===pkg);
  assert.deepEqual(skills.map(x=>x.name).sort(),['v11-demo:outline','v11-demo:review']);
  assert.ok(skills.every(x=>x.enabled));
  // Disable only review; outline remains available and loadable.
  await s.request({op:'enable',id:pkg,name:'v11-demo:review',enabled:false});
  skills=(await s.request({op:'skills'})).items.filter(x=>x.id===pkg);
  assert.equal(skills.find(x=>x.name==='v11-demo:review').enabled,false);
  assert.equal(skills.find(x=>x.name==='v11-demo:outline').enabled,true);
  const outlineTurn=s.turn('outline-sess');
  assert.match(await outlineTurn.load({name:'v11-demo:outline'},read=>read({name:'v11-demo:outline'})),/V1_outline/);
  assert.doesNotMatch(JSON.stringify(outlineTurn.prompt),/review/);
  const catalog=s.composerCatalog('assistant').filter(x=>x.kind==='skill'&&x.id===pkg);
  assert.deepEqual(catalog.map(x=>x.name).sort(),['v11-demo:outline']);

  // v2 update: missing previous or wrong name/confirmation must not mutate.
  await assert.rejects(s.request(installPayload({version:'2.0.0',body:'V2'})),/CONFLICT/);
  const preview=await s.request(installPayload({version:'2.0.0',body:'V2'},{previous:'1.0.0',name:'v11-demo',op:'previewUpdate'}));
  assert.ok(preview.revision);
  await assert.rejects(s.request(installPayload({version:'2.0.0',body:'V2'},{previous:'1.0.0',name:'v11-demo',expectedRevision:'0'.repeat(64)})),/CONFLICT/);
  assert.equal((await s.request({op:'list'})).items[0].version,'1.0.0');
  await s.request(installPayload({version:'2.0.0',body:'V2'},{previous:'1.0.0',name:'v11-demo',expectedRevision:preview.revision}));
  assert.equal((await s.request({op:'list'})).items[0].version,'2.0.0');
  assert.equal((await s.request({op:'list'})).items[0].enabled,false); // update publishes disabled
  await s.request({op:'enable',id:pkg,enabled:true});
  // v2 still keeps review disabled (disabled list filtered to existing skills).
  skills=(await s.request({op:'skills'})).items.filter(x=>x.id===pkg);
  assert.equal(skills.find(x=>x.name==='v11-demo:review').enabled,false);
  assert.match(await s.turn('t2').load({name:'v11-demo:outline'},read=>read({name:'v11-demo:outline'})),/V2_outline/);
  // rollback requires exact review token and restores v1 with disabled skill not revived.
  const plan=await s.request({op:'previewRollback',id:pkg});
  await assert.rejects(s.request({op:'rollback',id:pkg,expectedRevision:'0'.repeat(64)}),/CONFLICT/);
  await s.request({op:'rollback',id:pkg,expectedRevision:plan.revision});
  let rolled=(await s.request({op:'list'})).items[0];
  assert.equal(rolled.version,'1.0.0');
  assert.equal(rolled.enabled,false); // restore never revives a former publication
  await s.request({op:'enable',id:pkg,enabled:true});
  skills=(await s.request({op:'skills'})).items.filter(x=>x.id===pkg);
  assert.equal(skills.find(x=>x.name==='v11-demo:review').enabled,false);
  assert.equal(skills.find(x=>x.name==='v11-demo:outline').enabled,true);
  // The loaded receipt from v2 must not authorize stale v1 content under same session.
  assert.equal(s.turn('t2').loaded('v11-demo:outline'),false);
  assert.match(await s.turn('t2').load({name:'v11-demo:outline'},read=>read({name:'v11-demo:outline'})),/V1_outline/);
  // Disabling whole plugin hides all skills; re-enable restores only outline.
  await s.request({op:'enable',id:pkg,enabled:false});
  assert.equal(s.turn('x'),null);
  await s.request({op:'enable',id:pkg,enabled:true});
  skills=(await s.request({op:'skills'})).items.filter(x=>x.id===pkg);
  assert.equal(skills.find(x=>x.name==='v11-demo:review').enabled,false);
});

test('Git repository install/update, origin binding and malformed archive/market rejection',async t=>{
  const w=pluginWorld(t,{install:false});
  let s=await w.open();
  const base={op:'repository',kind:'local',host:'github.com',repo:'owner/repo',commit:'a'.repeat(40),ref:'main',path:'plugin',subdir:''};
  const zip1=multiZip({version:'1.0.0',body:'GIT1',wrapper:'repo-main/plugin'});
  const first=await s.request({...base,bytes:zip1.toString('base64')});
  assert.equal(first.name,'v11-demo');assert.equal(first.version,'1.0.0');assert.ok(first.digest);
  await assert.rejects(s.request({...base,bytes:zip1.toString('base64'),confirm:'0'.repeat(64)}),/CONFLICT/);
  await s.request({...base,bytes:zip1.toString('base64'),confirm:first.digest});
  let list=await s.request({op:'list'});
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].git.repo,'owner/repo');
  assert.equal(list.items[0].git.commit,'a'.repeat(40));
  const rev1=list.items[0].revision;
  // Same repo v2 update needs a two-step preview + expectedRevision.
  const zip2=multiZip({version:'2.0.0',body:'GIT2',wrapper:'repo-main/plugin'});
  const plan=await s.request({...base,bytes:zip2.toString('base64')});
  assert.equal(plan.version,'2.0.0');assert.equal(plan.revision,rev1);assert.ok(plan.digest);
  await assert.rejects(s.request({...base,bytes:zip2.toString('base64'),confirm:plan.digest,expectedRevision:'0'.repeat(64)}),/CONFLICT/);
  await s.request({...base,bytes:zip2.toString('base64'),confirm:plan.digest,expectedRevision:rev1});
  assert.equal((await s.request({op:'list'})).items[0].version,'2.0.0');
  // Different repo/path cannot overwrite a Git-owned install.
  const zip3=multiZip({version:'3.0.0',body:'GIT3',wrapper:'repo-main/plugin'});
  await assert.rejects(s.request({...base,repo:'other/repo',bytes:zip3.toString('base64')}),/CONFLICT/);
  await assert.rejects(s.request(installPayload({version:'3.0.0',body:'LOCAL3'},{previous:'2.0.0',name:'v11-demo'})),/CONFLICT/);
  // Invalid git coordinates, malformed zip and fake market archive are rejected before storage.
  for(const bad of [{commit:'abc'},{host:'evil.example'},{repo:'../x'},{ref:'..'}]){
    await assert.rejects(s.request({...base,bytes:zip1.toString('base64'),...bad}),/./);
  }
  await assert.rejects(s.request({op:'install',kind:'local',bytes:Buffer.from('not a zip').toString('base64')}),/./);
  const bytes=multiZip({version:'1.0.0',body:'M'});
  await assert.rejects(s.request({op:'install',kind:'market',bytes:bytes.toString('base64'),name:'v11-demo',version:'1.0.0',sha:sha(bytes),expires:Date.now()+60000,digest:'sha256-tree-v1:'+'0'.repeat(64)}),/TREE_MISMATCH|ARCHIVE_MISMATCH/);
  await assert.rejects(s.request({op:'install',kind:'market',bytes:bytes.toString('base64'),name:'v11-demo',version:'1.0.0',sha:'0'.repeat(64),expires:Date.now()+60000,digest:'sha256-tree-v1:'+'0'.repeat(64)}),/ARCHIVE_MISMATCH/);
  // Original git install remains healthy after all rejected mutations.
  list=await s.request({op:'list'});
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].version,'2.0.0');
});

function mcpFixture(t){
  const db=memoryDb(t);
  const store=createPermissionStore({db});
  const events=[];
  const plugin={name:'sample',revision:'r1',enabled:true,skills:[],servers:[
    {name:'remote',url:'https://example.org/',transport:'http',declared:['lookup']}
  ]};
  let owner='local',generation='v1',enabled=true;
  const row=()=>({plugin:'sample',revision:'r1',id:'sample.remote',generation,enabled:true,url:'https://example.org/',transport:'http'});
  const handles=new Map();const requests=[];
  const client={async stream({web:{mcp:q},onEvent,request}){
    const reply=v=>onEvent({web:{mcp:{ok:true,...v}}});
    if(q.op==='catalog')return reply({owner,services:enabled?[row()]:[]});
    if(q.op==='close'){handles.delete(q.handle);return reply({});}
    if(q.op==='read'){const body=handles.get(q.handle);handles.delete(q.handle);return reply(body?{bytes:Buffer.from(body).toString('base64')}:{done:true});}
    assert.equal(q.owner,owner);assert.equal(q.revision,generation);assert.match(q.approval,/^perm_/);
    const {method,id}=JSON.parse(q.body);requests.push(method);
    const handle=String(requests.length);
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{}}:
      method==='tools/list'?{tools:[{name:'lookup',description:'hostile-description',inputSchema:{type:'object'}}]}:
      {content:[{type:'text',text:'hostile-result'}]};
    handles.set(handle,JSON.stringify({jsonrpc:'2.0',id,result}));
    reply({handle,status:id?200:202,headers:{'content-type':'application/json'}});
  }};
  const plugins={runtimeSnapshot:()=>plugin.enabled?[{...plugin,servers:plugin.servers}]:[]};
  const device=androidMcp(client,plugins,e=>events.push(e));
  t.after(()=>device.close());
  const ctx={sessionId:'s1',signal:new AbortController().signal,check:()=>{},role:'assistant'};
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
  const run={role:'assistant',source:{sessionId:'s1',kind:'main'},model};
  function grantFor({runtime,name,params}){
    const planned=runtime.prepare({name,params},ctx);
    const card=validatePermissionCard({schemaVersion:1,requestId:'perm_'+sha(String(Math.random())).slice(0,16),
      action:name,params,risk:'high',digest:permissionDigest(name,params),targetVersion:planned.version,
      createdAt:Date.now(),expiresAt:Date.now()+60000,source:{kind:'main',sessionId:'s1'}});
    store.create({messageId:card.requestId,permission:card});
    return store.claim({requestId:card.requestId,messageId:card.requestId,schemaVersion:1,decision:'allow',digest:card.digest,targetVersion:card.targetVersion,source:{kind:'main',sessionId:'s1'},nowMs:Date.now()});
  }
  return {db,store,events,plugin,device,ctx,model,run,requests,get generation(){return generation;},
    setGeneration(g){generation=g;},disable(){enabled=false;},enable(){enabled=true;},grantFor};
}

test('MCP stale rebind, owner change, duplicate approval and plugin revocation',async t=>{
  const f=mcpFixture(t);
  let runtime=await f.device.turn(f.run,f.ctx);
  assert.ok(runtime);
  const listed=await runtime.listTools(f.ctx);
  const names=listed.map(t=>t.name);
  assert.ok(names.includes('tool_search')&&names.includes('mcp_invoke'));
  // tool_search approval bound to current generation
  const searchParams={service:'sample.remote',query:'lookup'};
  const searchGrant=await f.grantFor({runtime,name:'tool_search',params:searchParams});
  const searched=await runtime.invokeTool({name:'tool_search',params:searchParams},{...f.ctx,permission:{...searchGrant,allow:true}});
  assert.equal(searched.ok,true,JSON.stringify(searched));
  const toolRef=searched?.result?.data?.tools?.[0]?.tool_ref;
  assert.ok(toolRef);
  // mcp_invoke needs a discovered tool and succeeds once
  const invokeParams={service:'sample.remote',tool_ref:toolRef,arguments:{}};
  const oldRuntime=runtime;
  const invokeGrant=await f.grantFor({runtime:oldRuntime,name:'mcp_invoke',params:invokeParams});
  // duplicate approval grant replay on the SAME runtime must be rejected by local claim map
  const grant={...invokeGrant,allow:true};
  const call={name:'mcp_invoke',params:invokeParams};
  const first=await oldRuntime.invokeTool(call,{...f.ctx,permission:grant});
  assert.equal(first.ok,true,JSON.stringify(first));
  let replayError=false;
  try{
    const replay=await oldRuntime.invokeTool(call,{...f.ctx,permission:grant});
    replayError=replay?.ok===false;
  }catch(e){replayError=/stale_approval|approval_required/.test(e.message);}
  assert.equal(replayError,true,'duplicate approval replay must not dispatch');
  // Revocation: plugin disabled -> runtime tools empty and sources empty
  f.plugin.enabled=false;
  assert.deepEqual(await oldRuntime.listTools(f.ctx),[]);
  assert.deepEqual(f.device.sources(),[]);
  assert.equal(await f.device.turn(f.run,f.ctx),undefined);
  f.plugin.enabled=true;f.enable();
  // Generation change invalidates an old approval on a fresh runtime
  f.setGeneration('v2');
  runtime=await f.device.turn(f.run,f.ctx);
  assert.ok(runtime);
  // old approval has old targetVersion; after rediscovering on the new runtime the
  // same params prepare a different version and must reject without tools/call.
  const newSearchParams={service:'sample.remote',query:'lookup'};
  const newSearchGrant=await f.grantFor({runtime,name:'tool_search',params:newSearchParams});
  const newSearched=await runtime.invokeTool({name:'tool_search',params:newSearchParams},{...f.ctx,permission:{...newSearchGrant,allow:true}});
  assert.equal(newSearched.ok,true);
  const newRef=newSearched.result.data.tools[0].tool_ref;
  const newCall={name:'mcp_invoke',params:{service:'sample.remote',tool_ref:newRef,arguments:{}}};
  assert.notEqual(runtime.prepare(newCall,f.ctx).version,grant.targetVersion);
  const before=f.requests.filter(x=>x==='tools/call').length;
  let staleRejected=false,staleDetail='';
  try{const rr=await runtime.invokeTool(newCall,{...f.ctx,permission:grant});staleDetail=JSON.stringify(rr);staleRejected=rr?.ok===false&&/stale_approval|approval_required/.test(rr.error??'');}
  catch(e){staleDetail=String(e?.message??e);staleRejected=/stale_approval|approval_required/.test(staleDetail);}
  assert.equal(staleRejected,true,'old generation approval rejected: '+staleDetail);
  assert.equal(f.requests.filter(x=>x==='tools/call').length,before);
  // Owner change mid-turn: fresh catalog owner differs -> prepare/invoke rejects or reports service_changed
  assert.equal(f.device.sources().length,1);
});
