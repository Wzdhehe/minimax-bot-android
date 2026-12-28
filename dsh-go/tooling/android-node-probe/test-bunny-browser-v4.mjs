// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import * as browser from './bunny-browser.mjs';

test('browser capability has no text or inheritance interface',()=>{
  assert.deepEqual(Object.keys(browser.browserPolicy()).sort(),['allowed','block','status']);
});

test('execution checks policy again after approval and close needs no navigate grant',async()=>{
  let calls=0;
  const run={browser:true,role:'task',model:{},source:{sessionId:'a'},browserAllowed:()=>false,browserLease:'lease'};
  const client={stream({web,onEvent}){calls++;assert.equal(web.browser,'close');onEvent({web:{browser:true,ok:true,closed:true}})}};
  const result=await browser.browserResult(run,client,null,{action:'navigate',input:{url:'https://example.com'}},'perm_12345678');
  assert.equal(calls,0);
  assert.equal(JSON.parse(result).error,'browser_disabled');
  assert.equal(browser.browserQuestion({action:'close_tab'}),'');
  assert.equal(JSON.parse(await browser.browserResult(run,client,null,{action:'close_tab'})).closed,true);
  assert.equal(calls,1);
});

import {coordinate} from './bunny-actions.mjs';
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const tool=(name,params)=>({choices:[{delta:{tool_calls:[{id:'c',function:{name,arguments:JSON.stringify(params)}}]}}]});
test('stale skill, browser retry and denied fallback never reach the transport',async()=>{
  const base={model,role:'task',source:{sessionId:'a',kind:'task'},permissionMode:'default',browser:true};
  const ctx=fn=>({input:[{role:'user',content:'research'}],check(){},client:{stream:fn}});
  const nav=tool('browser',{action:'navigate',url:'example.org'});
  for(const attempt of [nav,tool('skill',{name:'control-in-app-browser'})]){
    let allowed=true;
    const run={...base,requireBrowserSkill:true,browserAllowed:()=>allowed};
    await coordinate(run,ctx(({web,onEvent})=>{
      assert.equal(web,undefined);
      allowed=false; // user steering while a model call is in flight
      onEvent(attempt);
    }),()=>{});
    assert.equal(run.ask,undefined);
  }
  const run={...base};
  await coordinate(run,ctx(({onEvent})=>onEvent(nav)),()=>{});
  const resumed={...base,permission:{...run.ask.permission,allow:false}};
  await coordinate(resumed,ctx(({web,onEvent,request})=>{
    assert.equal(web,undefined);
    assert.equal(request.tools?.length??0,0);
    onEvent(tool('web_fetch',{url:'https://example.org'}));
  }),()=>{});
  assert.equal(resumed.ask,undefined);
});

test('official single-tab close action is scoped and recorded as a tool result',async()=>{
  const log=[],events=[];
  const run={model,role:'task',source:{sessionId:'a',kind:'task'},browser:true,browserLease:'t',requireBrowserSkill:true};
  await coordinate(run,{check(){},input:[{role:'user',content:'close'}],onToolCall:e=>events.push(e),
    client:{stream({web,onEvent}) {
      if(web){log.push(web);return onEvent({web:{browser:true,ok:true,closed:true}});}
      onEvent(log.length?{choices:[{delta:{content:'closed'}}]}:tool('browser',{action:'close_tab'}));
    }}},()=>{});
  assert.deepEqual(log,[{browser:'close',session:'a',lease:'t',input:{}}]);
  assert.ok(events.some(e=>e.name==='browser' && e.phase==='finished' && e.status==='completed'));
});

test('a blocked run discards a late enabled status',async()=>{
  const gate=browser.browserPolicy();
  const pending=gate.status(async()=>({browser:true}));
  gate.block();
  assert.deepEqual(await pending,{browser:false,browserVision:false});
});

test('revocation removes stale browser schemas before the first model request',async()=>{
  const run={model,role:'task',source:{sessionId:'a',kind:'task'},browser:true,
    requireBrowserSkill:true,browserAllowed:()=>false};
  let names;
  await coordinate(run,{check(){},input:[{role:'user',content:'research'}],
    client:{stream({request,onEvent}){
      names=(request.tools??[]).map(t=>t.function?.name??t.name);
      onEvent({choices:[{delta:{content:'done'}}]});
    }}},()=>{});
  assert.ok(!names.includes('browser') && !names.includes('skill'));
});

test('explicit close uses the existing empty-input, owner-bound close path',async()=>{
  assert.deepEqual(browser.browserArgs({action:'close'}),{action:'close_tab'});
  assert.equal(browser.browserQuestion({action:'close',input:{url:'https://example.org'}}),null);
  let closed=0;
  const run={browser:true,role:'task',model:{},source:{sessionId:'a'},browserLease:'lease',onBrowserClosed(){closed++;}};
  const client={stream({web,onEvent}){
    assert.deepEqual(web,{browser:'close',session:'a',lease:'lease',input:{}});
    onEvent({web:{browser:true,ok:true,closed:true}});
  }};
  for(let i=0;i<2;i++) assert.equal(JSON.parse(await browser.browserResult(run,client,null,{action:'close'})).closed,true);
  assert.equal(closed,2);
});

test('video commands bind one ref and never accept URL, seek or generated approval',()=>{
  for(const [op,label] of [['play','播放视频'],['pause','暂停视频']]){
    assert.ok(browser.browserTool.parameters.properties.action.enum.includes(op));
    const input={ref:'e11_1'};
    assert.equal(browser.browserQuestion({action:op,input}),'Browser · '+label+' e11_1');
    for(const extra of [{url:'https://example.org/'},{time:99},{ref:'video'},{approval:true}])
      assert.equal(browser.browserQuestion({action:op,input:{...input,...extra}}),null);
  }
});

test('all permission modes route video refs through the host, revocation stops a late approval',async()=>{
  for(const permissionMode of ['default','auto','bypassPermissions']) {
    for(const action of ['play','pause']) {
      const input={ref:'e1_2'};
      const run={model,role:'task',source:{kind:'task',sessionId:'lesson'},browser:true,browserLease:'t',permissionMode};
      const pending={input:[{role:'user',content:'public video'}],check(){},client:{stream({web,onEvent}){
        assert.equal(web,undefined);
        onEvent(tool('browser',{action,input}));
      }}};
      await coordinate(run,pending,()=>{});
      const grant=run.ask.permission;
      assert.equal(grant.risk,'high');
      assert.deepEqual(grant.params,{action,input});
      for(const enabled of [false,true]){
        const sent=[];
        const resumed={...run,ask:undefined,browserAllowed:()=>enabled,permission:{...grant,allow:true}};
        await coordinate(resumed,{...pending,client:{stream({web,onEvent}){
          if(web) {
            sent.push(web);
            return onEvent({web:{browser:true,ok:true,elements:[]}});
          }
          onEvent({choices:[{delta:{content:'checked'}}]});
        }}},()=>{});
        assert.deepEqual(sent,enabled?[{browser:action,input,session:'lesson',lease:'t',approval:grant.requestId}]:[]);
      }
    }
  }
});
