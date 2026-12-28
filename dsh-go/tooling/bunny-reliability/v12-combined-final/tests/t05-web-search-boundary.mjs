// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {webTools,consentWebTools,webInput,webSearchQuestion,searchDestination,webResult} from '../../../android-node-probe/bunny-web-tools.mjs';
import {browserArgs,browserQuestion,browserFailure,browserPolicy,browserOwner,MAIN_BROWSER} from '../../../android-node-probe/bunny-browser.mjs';
import {createHash} from 'node:crypto';

const model={providerId:'p',modelId:'m'};
const fakeClient=()=>{const calls=[];return {calls,async stream({web,onEvent,signal}){
  calls.push(web);
  if(signal?.aborted){const e=Error('aborted');e.name='AbortError';throw e;}
  if(web.searchStatus){onEvent({web:{untrusted:true,host:'search.example.org',version:'c'.repeat(64)}});return;}
  if(web.url)onEvent({web:{untrusted:true,source:'https://example.org/page',content:'UNTRUSTED_BODY',contentType:'text/plain',truncated:true}});
  else onEvent({web:{untrusted:true,source:'https://api.minimax.io/',organic:Array.from({length:12},(_,i)=>({title:'t'+i,url:'https://example.org/'+i,snippet:'s'}))}});
}};};

test('web input: default minimax schema has no provider switch; external providers need valid public inputs and no credentials',()=>{
  assert.equal(webTools[0].parameters.properties.provider,undefined);
  assert.deepEqual(consentWebTools[0].parameters.properties.provider.enum,['minimax','wikipedia_zh','wikipedia_en','crossref','searxng']);
  assert.deepEqual(webInput('web_search',{query:'月球'}),{query:'月球'});
  assert.deepEqual(webInput('web_search',{query:'moon',provider:'searxng',count:3}),{backend:'searxng',term:'moon'});
  assert.deepEqual(webInput('web_search',{query:'moon',provider:'crossref'}),{backend:'crossref',term:'moon'});
  assert.deepEqual(webInput('web_search',{query:'moon',provider:'wikipedia_zh'}),{encyclopedia:'zh',term:'moon'});
  for(const bad of [
    null,{},{query:''},{query:'   '},{query:'x'.repeat(451)},{query:'a\nb'},{query:'a\u202eb'},
    {query:'q',count:0},{query:'q',count:11},{query:'q',count:1.5},{query:'q',freshness:'week'},{query:'q',search_type:'news'},
    {query:'q',provider:'other'},{query:'q',provider:null},{query:'q',host:'evil'},{query:'q',requestId:'x'},
    {query:'token=abc'},{query:'password%3Dx'},{query:'token%253Dx'},{query:'Bearer abc'},{query:'sk-abcdefghijklmnop'},
    {query:'密码：123'},{query:'%E5%AF%86%E7%A0%81%3Dx'},
  ])assert.equal(webInput('web_search',bad),null,JSON.stringify(bad));
  for(const good of ['https://example.org/','https://sub.example.org/a?b=1','https://example.org:443/x']){
    assert.ok(webInput('web_fetch',{url:good}),good);
  }
  for(const bad of [
    'http://example.org/','https://user:pass@example.org/','https://example.org:8443/','https://127.0.0.1/',
    'https://[::1]/','https://localhost/','https://foo.local/','https://x.internal/','https://a.lan/','https://b.home/','https://c.arpa/',
    'https://example.org/a b','https://example.org/#x','https://example.org/\\x','https://example.org/'+ 'a'.repeat(460),
  ])assert.equal(webInput('web_fetch',{url:bad}),null,bad.slice(0,50));
  assert.equal(webInput('web_fetch',{url:'https://example.org/',method:'POST'}),null);
  assert.equal(webInput('web_fetch',{url:'https://example.org/',provider:'searxng'}),null);
  assert.equal(webInput('other',{query:'q'}),null);
  // Question text names destination explicitly and includes the query.
  assert.match(webSearchQuestion({query:'月球'}),/MiniMax.*\n月球/);
  assert.match(webSearchQuestion({query:'q',provider:'crossref'}),/Crossref/);
  assert.match(webSearchQuestion({query:'q',provider:'searxng'},{host:'search.example.org'}),/search\.example\.org.*\nq/);
  assert.match(webSearchQuestion({query:'q',provider:'wikipedia_en'}),/en\.wikipedia\.org.*仅搜索百科/);
});

test('search destination consent: exact provider/query/count/plan binding, no fallback and closed error vocabulary',async()=>{
  const client=fakeClient();const calls=client.calls;
  // Searxng destination validates host/version from stream; invalid/missing is rejected.
  assert.deepEqual(await searchDestination(client,model,undefined,{provider:'searxng',query:'q'}),{host:'search.example.org',version:'c'.repeat(64)});
  const badHosts=[
    {stream({onEvent}){onEvent({web:{untrusted:true,host:'localhost',version:'c'.repeat(64)}});}},
    {stream({onEvent}){onEvent({web:{untrusted:true,host:'search.example.org',version:'short'}});}},
    {stream({onEvent}){onEvent({web:{untrusted:true}});}},
    {stream(){throw Error('network');}},
  ];
  await assert.rejects(searchDestination(badHosts[0],model,undefined,{provider:'searxng',query:'q'}),/search_unavailable/);
  await assert.rejects(searchDestination(badHosts[1],model,undefined,{provider:'searxng',query:'q'}),/search_unavailable/);
  await assert.rejects(searchDestination(badHosts[2],model,undefined,{provider:'searxng',query:'q'}),/search_unconfigured/);
  await assert.rejects(searchDestination(badHosts[3],model,undefined,{provider:'searxng',query:'q'}),/search_unavailable/);
  await assert.rejects(searchDestination(client,model,AbortSignal.abort(),{provider:'searxng',query:'q'}),/aborted/);
  // Deterministic public hosts without requiring chat credentials.
  assert.equal((await searchDestination({},model,undefined,{provider:'crossref',query:'q'})).host,'api.crossref.org');
  assert.equal((await searchDestination({},model,undefined,{provider:'wikipedia_zh',query:'q'})).host,'zh.wikipedia.org');
  for(const p of ['crossref','wikipedia_zh']){
    const r=await searchDestination({},model,undefined,{provider:p,query:'q'});
    assert.equal(r.version,createHash('sha256').update('public-search-v1:'+r.host).digest('hex'));
  }
  // Consent mismatch sends nothing.
  const p={provider:'searxng',query:'q',count:2};
  const plan={host:'search.example.org',version:'c'.repeat(64)};
  calls.length=0;
  for(const approved of [undefined,{...p,provider:'crossref'},{...p,query:'other'},{...p,count:3},{}]){
    assert.equal(JSON.parse(await webResult(client,model,undefined,'web_search',p,approved,plan)).error,'consent_required');
  }
  assert.equal(calls.length,0);
  // Matching consent sends exact backend and caps count; wrong source host rejected as web_unavailable.
  const ok=JSON.parse(await webResult(client,model,undefined,'web_search',p,p,plan));
  assert.equal(ok.ok,false); // fake returns organic from api.minimax source, not plan host -> must fail closed
  assert.equal(ok.error,'search_unavailable');
  const hostClient={stream({onEvent}){onEvent({web:{untrusted:true,source:'https://search.example.org/',organic:Array.from({length:12},(_,i)=>({title:'t'+i}))}});}};
  const ok2=JSON.parse(await webResult(hostClient,model,undefined,'web_search',p,p,plan));
  assert.equal(ok2.ok,true);assert.equal(ok2.untrusted,true);assert.equal(ok2.organic.length,2);
  // Default minimax without search credentials reports search_unconfigured (no silent alternate provider/browser).
  const missing={stream(){throw Object.assign(Error('missing'),{code:'missing_key'});}};
  assert.deepEqual(JSON.parse(await webResult(missing,model,undefined,'web_search',{query:'q'})),{ok:false,error:'search_unconfigured'});
  const rejected={stream(){throw Object.assign(Error('SECRET_PROVIDER_BODY sk-123'),{code:'provider_rejected'});}};
  assert.deepEqual(JSON.parse(await webResult(rejected,model,undefined,'web_fetch',{url:'https://example.org/'})),{ok:false,error:'provider_rejected'});
  const unknown={stream(){throw Error('SECRET_UPSTREAM_TEXT');}};
  assert.deepEqual(JSON.parse(await webResult(unknown,model,undefined,'web_fetch',{url:'https://example.org/'})),{ok:false,error:'web_unavailable'});
  assert.equal(JSON.parse(await webResult(unknown,model,undefined,'web_search',{query:'q'})).error,'search_unavailable');
  // Aborts send nothing and throw aborted.
  let sent=0;const abortClient={stream(){sent++;}};
  await assert.rejects(webResult(abortClient,model,AbortSignal.abort(),'web_search',{query:'q'}),/aborted/);
  assert.equal(sent,0);
  // Fetch returns content marked untrusted and truncated flag.
  const fetchRes=JSON.parse(await webResult(client,model,undefined,'web_fetch',{url:'https://example.org/page'}));
  assert.equal(fetchRes.ok,true);assert.equal(fetchRes.untrusted,true);assert.equal(fetchRes.content,'UNTRUSTED_BODY');assert.equal(fetchRes.truncated,true);
});

test('browser boundary: canonical args require exact public HTTPS evidence, sensitive URLs rejected, policy latch is sticky',async()=>{
  assert.deepEqual(browserArgs({action:'navigate',input:{url:'example.org'}}),{action:'navigate',input:{url:'https://example.org'}});
  assert.deepEqual(browserArgs({action:'inspect',ref:'e1_2'}),{action:'inspect',input:{ref:'e1_2'}});
  assert.equal(browserArgs({action:'close'}).action,'close_tab');
  const q=(params)=>browserQuestion(browserArgs(params));
  assert.equal(q({action:'close_tab'}),'');
  assert.equal(q({action:'inspect'}),'');
  assert.equal(q({action:'navigate',input:{url:'https://example.org/'}}),'Browser · https://example.org/\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。');
  for(const bad of [
    {action:'navigate',input:{url:'http://example.org/'}},
    {action:'navigate',input:{url:'https://localhost/'}},
    {action:'navigate',input:{url:'https://example.org/?token=abc'}},
    {action:'navigate',input:{url:'https://example.org/?access_token=abc'}},
    {action:'navigate',input:{url:'https://example.org/#frag'}},
    {action:'navigate',input:{url:'https://example.org/',vision:true}},
    {action:'click',input:{ref:'wrong'}},
    {action:'fill',input:{ref:'e1_1',text:'password=123'}},
    {action:'query',input:{kind:'text',text:'api_key=1'}},
    {action:'unknown'},
  ])assert.equal(q(bad),null,JSON.stringify(bad));
  assert.equal(browserQuestion({action:'inspect',extra:1}),null);
  const fail=browserFailure({action:'navigate',input:{url:'http://x'}});
  assert.equal(fail.ok,false);assert.equal(fail.error,'invalid_browser_action');assert.equal(fail.shape,'nested');
  const policy=browserPolicy();
  assert.equal(policy.allowed(),true);
  let probes=0;
  assert.deepEqual(await policy.status(async()=>{probes++;return {browser:true,browserVision:false};}),{browser:true,browserVision:false});
  policy.block();
  assert.equal(policy.allowed(),false);
  assert.deepEqual(await policy.status(async()=>{probes++;return {browser:true};}),{browser:false,browserVision:false});
  assert.equal(probes,1);
  assert.equal(browserOwner({source:{kind:'main',sessionId:'s'},mainBrowser:true}),MAIN_BROWSER);
  assert.equal(browserOwner({source:{kind:'main',sessionId:'s'},recovery:true,mainBrowser:true}),null);
  assert.equal(browserOwner({role:'task',source:{sessionId:'t'}}),'t');
  assert.equal(browserOwner({role:'task',source:{sessionId:MAIN_BROWSER}}),null);
});
