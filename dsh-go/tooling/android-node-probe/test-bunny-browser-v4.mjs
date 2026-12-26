// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import * as browser from './bunny-browser.mjs';

test('ordinary exam search and explicit fetch never probe the browser; permission is sticky across recovery',async()=>{
  const db=new DatabaseSync(':memory:');
  const p=browser.browserPolicy(db);
  let calls=0;
  const probe=async()=>{calls++;return {browser:true}};
  for(const text of ['帮我调研今年国考报名时间','读取 https://example.org','用 web_fetch 看看公告']){
    p.user('main',text);
    assert.equal((await p.status('main',probe)).browser,false);
  }
  p.user('main','不要使用内置浏览器，查考试公告');
  p.inherit('taskA','main');
  p.user('main','继续');
  assert.equal(calls,0);
  const restored=browser.browserPolicy(db);
  assert.equal(restored.allowed('taskA'),false);
  assert.equal(restored.allowed('main'),false);
  restored.user('main','用内置浏览器打开 example.com');
  restored.inherit('taskB','main');
  assert.equal(restored.allowed('taskB'),true);
  assert.equal(restored.allowed('taskA'),false);
  restored.user('taskB','别用浏览器了');
  restored.user('taskB','continue');
  assert.equal(restored.allowed('taskB'),false);
  restored.user('main','do not use the browser');
  assert.equal(restored.allowed('main'),false);
  db.close();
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

test('URL punctuation preserves veto and closing one page leaves other owners alone',()=>{
  const p=browser.browserPolicy(new DatabaseSync(':memory:'));
  p.user('main','用浏览器');
  p.inherit('b','main');
  p.user('main','关闭浏览器');
  assert.equal(p.allowed('b'),true);
  p.user('main','用浏览器访问 https://example.org/，不要使用内置浏览器');
  assert.equal(p.allowed('main'),false);
  assert.equal(p.allowed('b'),false);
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
