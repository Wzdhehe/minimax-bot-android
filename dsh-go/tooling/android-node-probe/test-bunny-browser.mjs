// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {coordinate,toolsForRequest} from './bunny-actions.mjs';
import {browserQuestion,browserResult} from './bunny-browser.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';

const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const navigate={action:'navigate',input:{url:'https://example.org/docs'}};
const task=()=>({role:'task',model,browser:true,permissionMode:'bypassPermissions',source:{kind:'task',sessionId:'session1'}});
const input=()=>[{role:'user',content:'Browse the docs'}];
const tool=params=>({choices:[{delta:{tool_calls:[{id:'call_1',function:{name:'browser',arguments:JSON.stringify({...params,description:'Browse docs'})}}]}}]});
test('browser scoped to task and only safe actions',()=>{
  for(const role of ['assistant','worker','child']) assert.ok(!toolsForRequest({...task(),role}).some(t=>t.name==='browser'));
  for(const bad of [{action:'execute'},{action:'navigate',input:{url:'http://example.org'}},
    {action:'inspect',input:{js:'bad'}},{action:'click',input:{ref:'button'}},
    {action:'fill',input:{ref:'e1_1',text:'password'}}]) assert.equal(browserQuestion(bad),null);
});
test('navigation needs a one-shot card even in bypass mode and read uses the same session',async()=>{
  const run=task();
  await coordinate(run,{input:input(),check(){},client:{stream({request,onEvent}){
    assert.ok(request.tools.some(t=>t.function.name==='browser'));
    onEvent(tool(navigate));
  }}},()=>{});
  const permission=run.ask.permission;
  validatePermissionCard(permission);
  assert.equal(run.ask.steps[0].question,browserQuestion(navigate));
  const calls=[];
  let turn=0;
  const client={stream({web,onEvent}){
    if(web){
      calls.push(web);
      return onEvent({web:{browser:true,ok:true,text:'Document'}});
    }
    if(!turn++) return onEvent(tool({action:'inspect'}));
    onEvent(tool({action:'click',input:{ref:'e2_1'}}));
  }};
  const resumed={...task(),permission:{...permission,allow:true}};
  await coordinate(resumed,{input:input(),check(){},client},()=>{});
  assert.deepEqual(calls,[{browser:'navigate',session:'session1',input:navigate.input,approval:permission.requestId},
    {browser:'inspect',session:'session1',input:{}}]);
  assert.equal(resumed.ask.steps[0].question,'Browser · 点击同站链接 e2_1');
  assert.notEqual(resumed.ask.permission.requestId,permission.requestId);
});
test('missing approval fails before transport and manual takeover is not retried',async()=>{
  let count=0;
  const client={stream({onEvent}){count++;onEvent({web:{browser:true,ok:false,error:'user_control'}})}};
  assert.equal(JSON.parse(await browserResult(task(),client,null,navigate)).ok,false);
  assert.equal(count,0);
  assert.equal(JSON.parse(await browserResult(task(),client,null,{action:'inspect'})).error,'user_control');
  assert.equal(count,1);
});
