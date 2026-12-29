// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinate} from './bunny-actions.mjs';
import {browserPolicy,browserResult,browserStatus,MAIN_BROWSER} from './bunny-browser.mjs';
import {bindBrowserSession,browserReuse,reserveBrowser} from './bunny-browser-sessions.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';

const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const nav={action:'navigate',input:{url:'https://example.org/docs'}};
const tool=params=>({choices:[{delta:{tool_calls:[{id:'c',function:{name:'browser',arguments:JSON.stringify(params)}}]}}]});
const realm='a'.repeat(36);
const scope='perm_12345678';
const options=client=>({client,input:[{role:'user',content:'fixture'}],check(){}});
function turn(owner,leases,probe,mode='auto') {
  const main=owner===MAIN_BROWSER;
  const run={role:main?'assistant':'task',mainBrowser:main,permissionMode:mode,model,
    source:{kind:main?'main':'task',sessionId:owner,runId:'turn_'+owner}};
  bindBrowserSession(run,owner,leases,browserPolicy(),probe);
  return run;
}

test('native scope is necessary, never derived from text, mode or a successful open',async()=>{
  for(const mode of ['default','auto','bypassPermissions']) {
    const leases=new Map();
    const webCalls=[];
    const answers=[tool(nav)];
    let grant;
    const client={stream({web,onEvent}){
      if(!web)return onEvent(answers.shift()??{choices:[{delta:{content:'done'}}]});
      if(web.browser==='status')return onEvent({web:{browser:true,enabled:true,accountEpoch:realm,
        ...(grant?{owned:true,scope:grant,site:'example.org'}:{})}});
      webCalls.push(web);
      if(web.browser==='navigate' && web.approval)grant=web.approval;
      onEvent({web:{browser:true,ok:true}});
    }};
    const probe=opts=>browserStatus(client,model,null,opts);
    const first=turn('B',leases,probe,mode);
    Object.assign(first,await first.refreshBrowser());
    await coordinate(first,options(client),()=>{});
    const card=validatePermissionCard(first.ask.permission);
    assert.match(first.ask.steps[0].question,/本会话在此站点/);
    assert.deepEqual(webCalls.map(w=>w.browser),['reserve']);
    assert.equal(webCalls[0].request,card.requestId);
    const next=turn('B',leases,probe,mode);
    Object.assign(next,await next.refreshBrowser());
    assert.equal(browserReuse(next,'B',nav),undefined);
    next.permission={...card,allow:true};
    answers.push(tool({action:'click',input:{ref:'e1_1'}}),tool({action:'navigate',input:{url:'https://example.org/more'}}));
    await coordinate(next,options(client),()=>{});
    assert.equal(next.ask,undefined);
    assert.deepEqual(webCalls.map(w=>w.browser),['reserve','navigate','click','navigate']);
    assert.equal(webCalls[1].approval,card.requestId);
    for(const w of webCalls.slice(2)) {
      assert.equal(w.scope,card.requestId);
      assert.equal(w.lease,webCalls[0].lease);
      assert.equal(w.approval,undefined);
    }
    for(const action of ['fill','select','play','pause','reload','forward','back'])
      assert.equal(browserReuse(next,'B',{action}),card.requestId);
    for(const params of [{action:'locate'},{action:'navigate',input:{url:'https://other.example/docs'}},
      {action:'navigate',input:{url:'https://example.org/%6Cogin'}}])
      assert.equal(browserReuse(next,'B',params),undefined);
    assert.equal(browserReuse(next,'D',nav),undefined);
    if(mode!=='default'){
      next.currentPermission=()=> 'default';
      assert.equal(browserReuse(next,'B',nav),undefined);
    }
  }
});

test('B and D yield permission cards while main holds page; C reports independently',async()=>{
  const leases=new Map();
  const probe=async()=>({browser:true,accountEpoch:realm});
  const main=turn(MAIN_BROWSER,leases,probe);
  Object.assign(main,await main.refreshBrowser());
  main.onBrowserCommand();
  const arrivals=[];
  for(const task of ['B','D']) {
    const run=turn(task,leases,probe);
    Object.assign(run,await run.refreshBrowser());
    await coordinate(run,options({stream({web,onEvent}){
      if(!web)return onEvent(tool(nav));
      assert.equal(web.browser,'reserve');
      arrivals.push(web.session);
      onEvent({web:{browser:true,ok:true}});
    }}),()=>{});
    assert.equal(run.ask.status,'pending');
    if(task==='B') {
      const other=turn('C',leases,probe);
      const text=await coordinate(other,options({stream({onEvent}){onEvent({choices:[{delta:{content:'report'}}]});}}),()=>{});
      assert.ok(JSON.stringify(text).includes('report'));
      assert.equal(leases.has('C'),false);
    }
  }
  assert.deepEqual(arrivals,['B','D']);
  assert.equal(new Set([...leases.values()].map(v=>v.lease)).size,3);
  assert.equal(leases.get(MAIN_BROWSER).lease,main.browserLease);
});

test('retirement fences a late read; mode, manual and account probes cannot revive a ticket',async()=>{
  const leases=new Map();
  let state={browser:true,accountEpoch:realm,site:'example.org',scope};
  const run=turn('B',leases,async()=>state);
  Object.assign(run,await run.refreshBrowser());
  run.onBrowserCommand();
  const barrier=Promise.withResolvers();
  const read=browserResult(run,{async stream({onEvent}){
    await barrier.promise;
    onEvent({web:{browser:true,ok:true,text:'forbidden_fixture'}});
  }},null,{action:'inspect'});
  leases.delete('B');
  barrier.resolve();
  assert.equal(JSON.parse(await read).error,'browser_stopped');
  state={...state,manual:true};
  const next=turn('B',leases,async()=>state);
  assert.equal((await next.refreshBrowser()).browser,false);
  state={browser:true,accountEpoch:'b'.repeat(36)};
  assert.equal((await next.refreshBrowser()).browser,false);
  assert.equal(next.browserAllowed(),false);
});

test('cancellation while registering withdraws the exact request without a second open',async()=>{
  const r=turn('D',new Map(),async()=>({browser:true,accountEpoch:realm}));
  Object.assign(r,await r.refreshBrowser());
  const controller=new AbortController();
  const sent=[];
  const ask={permission:{params:nav,requestId:scope,expiresAt:Date.now()+30000},steps:[{}]};
  await assert.rejects(reserveBrowser(r,'D',ask,{stream({web,onEvent}){
    sent.push(web);
    controller.abort();
    onEvent({web:{browser:true,ok:true}});
  }},controller.signal));
  assert.deepEqual(sent.map(s=>s.browser),['reserve','withdraw']);
  for(const field of ['lease','session','accountEpoch','request']) assert.equal(sent[0][field],sent[1][field]);
});

test('late predecessor cannot delete a newer route; a UI close rotates the next lease',async()=>{
  const leases=new Map();
  let activeLease=true;
  const probe=async()=>({browser:true,accountEpoch:realm,activeLease,site:'example.org',scope});
  const a=turn('B',leases,probe);
  Object.assign(a,await a.refreshBrowser());
  a.onBrowserCommand();
  const b=turn('B',leases,probe);
  Object.assign(b,await b.refreshBrowser());
  assert.equal(a.browserCurrent(),false);
  assert.equal(b.browserCurrent(),true);
  a.onBrowserClosed();
  assert.equal(leases.get('B').lease,b.browserLease);
  assert.equal(browserReuse(b,'B',nav),scope);
  activeLease=false;
  const c=turn('B',leases,probe);
  Object.assign(c,await c.refreshBrowser());
  assert.notEqual(c.browserLease,b.browserLease);
  assert.equal(browserReuse(c,'B',nav),undefined);
  assert.equal(c.browserCurrent(),false);
});

test('expired approval withdraws before any model or browser action',async()=>{
  const r=turn('D',new Map(),async()=>({browser:true,accountEpoch:realm}));
  Object.assign(r,await r.refreshBrowser());
  r.permission={action:'browser',params:nav,requestId:scope,allow:true};
  const calls=[];
  await assert.rejects(coordinate(r,{...options({stream({web}){calls.push(web?.browser);}}),
    checkClaim:()=>false},()=>{}),/permission_expired/);
  assert.deepEqual(calls,['withdraw']);
});
