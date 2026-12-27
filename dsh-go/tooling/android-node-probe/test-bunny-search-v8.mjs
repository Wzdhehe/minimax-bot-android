// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createPermissionStore} from './bunny-permissions.mjs';
import {coordinate,permissionDigest} from './bunny-actions.mjs';
import {webInput,webResult} from './bunny-web-tools.mjs';
const query='星际 探测 & a+b',version='b'.repeat(64);
const tool=(name,params)=>({tool_calls:[{id:'step',function:{name,arguments:JSON.stringify(params)}}]});
const model={providerId:'third',modelId:'chat',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const hosts={crossref:'api.crossref.org',searxng:'search.example.org'};
function fixture(role,permissionMode,provider,opts={}) {
  const p={provider,query:opts.term??query,count:2};
  const run={role,browser:true,permissionMode,model:{...model,providerId:opts.chat??'third'},source:{kind:role==='task'?'task':'main',sessionId:'s'}};
  const outbound=[],events=[],responses=[];
  const steps=[tool('web_search',p),opts.attack?tool(opts.attack,opts.attack==='browser'?{action:'navigate',input:{url:'https://example.org'}}:{query:'another'}):{content:'done'},{content:'done'}];
  let rev=version,steered=false;
  if(opts.append)run.takeSteering=async()=>{if(steered)return [];steered=true;return ['continue'];};
  if(opts.chief){run.replyThroughSend=true;steps[1]=tool('send_to_user',{content:['done'],end_turn:true});}
  const ctx={...(opts.chief?{chief:{},publish:async()=>{}}:{}),checkClaim:opts.checkClaim,check(){},input:[{role:'user',content:'research'}],onToolCall:e=>events.push(e),
    client:{async stream({web,request,onEvent}){
      if(!web){responses.push(request);assert.ok(steps.length);return onEvent({choices:[{delta:steps.shift()}]});}
      if(web.searchStatus===true)return onEvent({web:{untrusted:true,...(opts.unset?{}:{host:hosts.searxng,version:rev})}});
      if (web.query && !opts.key) throw Object.assign(Error(),{code:'invalid_endpoint'});
      outbound.push(web);
      if(opts.error)throw Object.assign(Error(query),{code:opts.error});
      onEvent({web:{untrusted:true,source:'https://'+(hosts[provider]??'api.minimax.io')+'/',organic:[{title:'paper',link:'https://doi.org/10.2/a',snippet:'x',date:'2025'}]}});
    }}};
  return {run,outbound,events,responses,change:()=>{rev='c'.repeat(64);},
    start:()=>coordinate(run,ctx,()=>{}),
    resume:allow=>coordinate({...run,ask:undefined,permission:{...run.ask.permission,allow}},ctx,()=>{})};
}
for(const role of ['assistant','task'])for(const mode of ['default','auto','bypassPermissions'])
for(const provider of Object.keys(hosts))test([role,mode,provider].join(' '),async()=>{
  for(const append of role==='task'?[false,true]:[false])for(const allow of [true,false])for(const chat of ['third','thirdSignedIn','subscription','minimax'])
  for(const key of [false,true]){
    const f=fixture(role,mode,provider,{chat,append,key});
    await f.start();
    assert.equal(f.outbound.length,0);
    const {permission,steps}=f.run.ask;
    assert.ok(steps[0].question.includes(hosts[provider])&&steps[0].question.includes(query));
    assert.equal(permission.digest,permissionDigest('web_search',permission.params));
    assert.ok(permission.requestId&&permission.expiresAt>permission.createdAt&&permission.targetVersion);
    await f.resume(allow);
    assert.equal(f.outbound.length,+allow);
    if(allow){
      assert.equal(f.outbound[0].term,query);
      assert.ok(JSON.stringify(f.responses.at(-1)).includes('doi.org'));
    }
    assert.ok(!JSON.stringify(f.events).includes(query));
  }
});
test('model cannot grant or select arbitrary host',async()=>{
 for(const extra of [{host:'localhost'},{approved:true},{version},{requestId:'id'},{query:'token%3Dx'}])
   assert.equal(webInput('web_search',{provider:'searxng',query,...extra}),null);
 assert.equal(JSON.parse(await webResult({},model,null,'web_search',{provider:'crossref',query})).error,'consent_required');
});
test('unconfigured or changed backend sends nothing',async()=>{
  const f=fixture('task','auto','searxng',{unset:true});
  await f.start();assert.equal(f.run.ask,undefined);assert.equal(f.outbound.length,0);
  assert.ok(JSON.stringify(f.responses).includes('search_unconfigured'));
  const g=fixture('assistant','auto','searxng');
  await g.start();g.change();await g.resume(true);assert.equal(g.outbound.length,0);
});
for(const error of ['provider_timeout','provider_network','provider_rate_limit','provider_rejected'])
test(error+' is terminal for web tools',async()=>{
 for(const attack of ['browser','web_search']){
  const f=fixture('task','bypassPermissions','crossref',{error,attack});
  await f.start();await f.resume(true);assert.equal(f.outbound.length,1);
  assert.ok(JSON.stringify(f.responses.at(-1)).includes(error));
 }
});
test('SQLite claims bind session, id, digest, version, expiry and prevent replay',async()=>{
 const db=new DatabaseSync(':memory:');
 try {
   const store=createPermissionStore({db});
   for(const expire of [true,false]){
     const f=fixture('task','auto','searxng');
     await f.start();
     const {permission}=f.run.ask;
     const messageId='m'+expire;
     store.create({messageId,permission});
     const claim={...permission,messageId,decision:'allow'};
     for(const bad of [{requestId:'perm_invalid00'},{source:{kind:'task',sessionId:'other'}},{digest:'0'.repeat(64)},{targetVersion:null}])
       assert.throws(()=>store.claim({...claim,...bad}),/permission_/);
     if(expire)assert.throws(()=>store.claim({...claim,nowMs:permission.expiresAt}),/permission_expired/);
     else {store.claim(claim);await f.resume(true);}
     assert.throws(()=>store.claim(claim),/permission_closed/);
     assert.equal(f.outbound.length,+!expire);
   }
 } finally {db.close();}
});
test('expiry during status read prevents sending',async()=>{
 let checks=0;
 const f=fixture('assistant','auto','searxng',{checkClaim:()=>++checks===1});
 await f.start();await f.resume(true);
 assert.equal(f.outbound.length,0);
 assert.ok(JSON.stringify(f.responses.at(-1)).includes('permission_expired'));
});
test('chief can deliver after search or refusal',async()=>{
 for(const allow of [true,false]){
   const f=fixture('assistant','default','crossref',{chief:true});
   await f.start();assert.equal(f.outbound.length,0);
   assert.deepEqual(await f.resume(allow),['done']);
   assert.equal(f.outbound.length,+allow);
 }
});
test('cancel, empty and absent credential are distinct',async()=>{
 let calls=0;
 const client={stream({onEvent}){calls++;onEvent({web:{untrusted:true,source:'https://api.crossref.org/',organic:[]}});}};
 const p={provider:'crossref',query},plan={host:hosts.crossref};
 await assert.rejects(webResult(client,model,AbortSignal.abort(),'web_search',p,p,plan),/aborted/);
 assert.equal(calls,0);
 assert.equal(JSON.parse(await webResult(client,model,null,'web_search',p,p,plan)).status,'no_results');
 const missing={stream(){throw Object.assign(Error(),{code:'missing_key'});}};
 assert.equal(JSON.parse(await webResult(missing,model,null,'web_search',{query})).error,'search_unconfigured');
});

test('a truncated, hidden or redacted question cannot be approved',async()=>{
 for(const term of ['x'.repeat(450),'a'.repeat(32),'file:///tmp/private','{"id":1}']){
   const f=fixture('task','auto','searxng',{term});
   await f.start();assert.equal(f.run.ask,undefined);assert.equal(f.outbound.length,0);
   assert.ok(JSON.stringify(f.responses.at(-1)).includes('search_preview_invalid'));
 }
});

test('MiniMax stays on its own search grant, never substitutes anonymous sources',async()=>{
 for(const role of ['assistant','task'])for(const chat of ['third','thirdSignedIn','subscription','minimax'])
 for(const key of [false,true])for(const allow of [false,true]){
   const f=fixture(role,'default','minimax',{chat,key});
   await f.start();
   assert.equal(f.outbound.length,0);
   await f.resume(allow);
   assert.equal(f.outbound.length,Number(key&&allow));
   if(key&&allow)assert.deepEqual(f.outbound,[{query}]);
   if(!key&&allow)assert.ok(JSON.stringify(f.responses.at(-1)).includes('search_unconfigured'));
 }
});
