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

test('mobile query and select use closed schemas and one-shot permission cards',async()=>{
  assert.equal(browserQuestion({action:'query',input:{kind:'text'}}),'');
  for(const action of ['select','select_option','back','forward','reload']) {
    const params=action.startsWith('select') ? {action,input:{ref:'e2_1',values:['English']}} : {action};
    const run=task();
    await coordinate(run,{input:input(),check(){},client:{stream({onEvent}){onEvent(tool(params));}}},()=>{});
    validatePermissionCard(run.ask.permission);
    assert.equal(run.ask.steps[0].question,browserQuestion(params));
    assert.ok(browserQuestion(params).startsWith('Browser · '));
  }
});
test('reject non-public and ambiguous browser arguments before transport',()=>{
  for (const url of ['javascript:void(0)','content://files','file:///tmp','intent://open','https://127.0.0.1',
      'https://example.org/?access_token=private','https://example.org/?%74oken=value','https://user@example.org']) {
    assert.equal(browserQuestion({action:'navigate',input:{url}}),null);
  }
  for (const values of [[],['a','b'],[1],['password'],[' x'],['a\nb'],['a'.repeat(81)]])
    assert.equal(browserQuestion({action:'select',input:{ref:'e4_1',values}}),null);
  for(const p of [{action:'back',input:{url:'x'}},{action:'query',input:{kind:'network'}},
      {action:'inspect',input:{'':1}},{action:'fill',input:{'ref,text':true}},
      {action:'select_option',input:{ref:'e1_2',values:['A'],code:'x'}}]) assert.equal(browserQuestion(p),null);
});

test('one read-only flow takes one transport call, cannot smuggle writes or scripts',async()=>{
  const steps=[{op:'inspect'},{op:'scroll',target:'down'},{op:'wait',target:'More'},{op:'expect',target:'Docs'}];
  const params={action:'flow',input:{steps}};
  assert.equal(browserQuestion(params),'');
  let n=0;
  const output=JSON.parse(await browserResult(task(),{stream({web,onEvent}) {
    n++;
    assert.deepEqual(web.input.steps,steps);
    onEvent({web:{browser:true,ok:true,completed:steps.length}});
  }},null,params));
  assert.equal(n,1);
  assert.deepEqual([output.completed,output.untrusted],[4,true]);
  for(const invalid of [[],Array(7).fill({op:'inspect'}),[{op:'click',target:'e1_1'}],
      [{op:'wait',target:'password'}],[{op:'inspect',script:'x'}],[{op:'scroll',target:'left'}]])
    assert.equal(browserQuestion({action:'flow',input:{steps:invalid}}),null);
});
test('bounded wait and text query reject network and script variants',()=>{
  assert.equal(browserQuestion({action:'wait',input:{kind:'timeout',timeout:500}}),'');
  for(const timeout of [-1,3001,'500',0.5]) assert.equal(browserQuestion({action:'wait',input:{kind:'timeout',timeout}}),null);
  assert.equal(browserQuestion({action:'query',input:{kind:'text',selector:'input'}}),null);
});

test('seek branches are bounded read-only steps',()=>{
  for (const op of ['seek','seek_up']) {
    const ask=target=>browserQuestion({action:'flow',input:{steps:[{op,target}]}});
    assert.equal(ask('Guide'),'');
    for(const bad of ['password','',12,'a\nB']) assert.equal(ask(bad),null);
    assert.equal(browserQuestion({action:'flow',input:{steps:[{op,target:'X',then:'click'}]}}),null);
  }
});
test('locate pins the image model, asks once and never logs the frame handle',async()=>{
  const run={...task(),model:{...model,inputs:['text','image']}};
  const locate={action:'locate',input:{}};
  await coordinate(run,{input:input(),check(){},client:{stream({onEvent}){onEvent(tool(locate))}}},()=>{});
  const permission=run.ask.permission;
  validatePermissionCard(permission);
  assert.equal(run.ask.steps[0].question,'Browser · 图标定位\n允许发送当前公开网页的图标截图给 p / m 识别一次？');
  const frame='12345678-1234-1234-1234-123456789abc';
  const requests=[],events=[];
  const resumed={...run,permission:{...permission,allow:true}};
  await coordinate(resumed,{input:input(),check(){},onToolCall:e=>events.push(e),client:{stream({web,onEvent,request}){
    if(web) {
      if(web.browser==='inspect') return onEvent({web:{browser:true,ok:true}});
      assert.equal(web.approval,permission.requestId);
      return onEvent({web:{browser:true,ok:true,browserFrame:frame,elements:[{ref:'e1_1'}]}});
    }
    requests.push(request);
    if(requests.length===1) onEvent(tool({action:'inspect'}));
    else onEvent(tool(navigate));
  }}},()=>{});
  assert.equal(requests[0].mbot_browser_frame,frame);
  assert.equal(requests[0].mbot_phone_frame,undefined);
  assert.equal(requests[1].mbot_browser_frame,undefined);
  assert.ok(!JSON.stringify([events,requests[0].messages,resumed.permissionOutcome]).includes(frame));
  const bad=await browserResult(task(),null,null,permission.params,permission.requestId,{});
  assert.equal(JSON.parse(bad).error,'vision_unavailable');
});

test('status stays local, defaults closed, and disabled tools cannot resume',async()=>{
  const {browserStatus,textBrowserTool,browserTool}=await import('./bunny-browser.mjs');
  const unavailable=await browserStatus({stream(){throw Error()}},model);
  assert.deepEqual(unavailable,{browser:false,browserVision:false});
  const settings=await browserStatus({stream({web,onEvent}){
    assert.deepEqual(web,{browser:'status'});
    onEvent({web:{browser:true,enabled:true,vision:false}});
  }},model);
  assert.deepEqual(settings,{browser:true,browserVision:false});
  assert.ok(!textBrowserTool.parameters.properties.action.enum.includes('locate'));
  assert.ok(browserTool.parameters.properties.action.enum.includes('locate'));
  assert.doesNotMatch(textBrowserTool.description,/Use locate/);
  for (const [state,params] of [[unavailable,navigate],[settings,{action:'locate'}]]) {
    assert.equal(JSON.parse(await browserResult({...task(),...state},null,null,params,'old')).error,'browser_disabled');
    await coordinate({...task(),...state},{input:input(),check(){},client:{stream({request,onEvent}){
      const tool=request.tools.find(t=>t.function.name==='browser');
      assert.equal(Boolean(tool),state.browser);
      if(tool) assert.ok(!tool.function.parameters.properties.action.enum.includes('locate'));
      onEvent({choices:[{delta:{content:'Done'}}]});
    }}},()=>{});
  }
});

test('disabling the browser removes it before the next model step',async()=>{
  const availability=[];
  const run={...task(),refreshBrowser:async()=>({browser:false,browserVision:false})};
  const client={stream({web,request,onEvent}){
    if(web) return onEvent({web:{browser:true,ok:true,text:'Document'}});
    availability.push(request.tools.some(t=>t.function.name==='browser'));
    if(availability.length===1) return onEvent(tool({action:'inspect'}));
    onEvent({choices:[{delta:{content:'Done'}}]});
  }};
  await coordinate(run,{input:input(),check(){},client},()=>{});
  assert.deepEqual(availability,[true,false]);
});

test('semantic lookup, visible rows and text waits accept no unrestricted selectors',()=>{
  assert.equal(browserQuestion({action:'query',input:{kind:'rows'}}),'');
  for(const [action,kind] of [['query','semantic'],['wait','text']]) {
    const ask=input=>browserQuestion({action,input:{kind,text:'Specs',...input}});
    assert.equal(ask({}),'');
    for(const bad of [{selector:'a'},{text:'password'},{text:' abc'},{text:''},{timeout:3001},{text:1}])
      assert.equal(ask(bad),null);
    assert.equal(ask({timeout:500}),action==='wait'?'':null);
  }
});

test('Flash flat navigation and nested display metadata reach canonical approval',async()=>{
  for(const params of [{action:'navigate',url:'https://example.com'},
      {action:'navigate',input:{url:'https://example.com',description:'display only'}}]){
    const run={...task(),permissionMode:'default'};
    await coordinate(run,{input:input(),check(){},client:{stream({onEvent}){onEvent(tool(params));}}},()=>{});
    validatePermissionCard(run.ask.permission);
    assert.deepEqual(run.ask.permission.params,{action:'navigate',input:{url:'https://example.com'}});
    assert.match(run.ask.steps[0].question,/https:\/\/example\.com/);
  }
});
test('invalid browser arguments emit redacted failures and a specific stall',async()=>{
  for(const bad of [{action:'navigate'}, {...navigate,url:'https://other.example'},
      {action:'navigate',input:{url:'https://example.com/?token=PRIVATE'}},
      {action:'navigate',url:'https://example.com',approval:'PRIVATE'}]){
    const run=task(),events=[];
    let turns=0;
    await coordinate(run,{input:input(),check(){},onToolCall:e=>events.push(e),client:{stream({web,onEvent}){
      assert.equal(web,undefined);
      assert.ok(++turns<8);
      onEvent(tool(bad));
    }}},()=>{});
    assert.match(run.ask.steps[0].question,/invalid_browser_action/);
    assert.equal(events.length,turns*2);
    assert.equal(events[1].error,'invalid_browser_action');
    assert.match(events[1].result,/input/);
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE|other\.example/);
  }
});

test('missing URL can be corrected before approval; only approved target reaches broker, then inspect',async()=>{
  const run={...task(),permissionMode:'default'};
  let turns=0;
  await coordinate(run,{input:input(),check(){},client:{stream({web,request,onEvent}){
    assert.equal(web,undefined);
    if(!turns++)return onEvent(tool({action:'navigate'}));
    assert.match(JSON.stringify(request.messages),/invalid_browser_action/);
    onEvent(tool({action:'navigate',url:'https://example.com'}));
  }}},()=>{});
  const permission=run.ask.permission;
  validatePermissionCard(permission);
  const calls=[];
  const browserLease='bbbb1111-2222-3333-4444-555555555555';
  let commands=0;
  await coordinate({...task(),browserLease,onBrowserCommand(){commands++;},permissionMode:'default',permission:{...permission,allow:true}},
    {input:input(),check(){},client:{stream({web,request,onEvent}){
      if(web){
        calls.push(web);
        return onEvent({web:{browser:true,ok:true,text:web.browser==='inspect'?'Example Domain':'ready'}});
      }
      if(calls.length===1)return onEvent(tool({action:'inspect'}));
      assert.match(JSON.stringify(request.messages),/Example Domain/);
      onEvent({choices:[{delta:{content:'Example Domain'}}]});
    }}},()=>{});
  assert.equal(commands,2);
  assert.deepEqual(calls,[{lease:browserLease,browser:'navigate',input:{url:'https://example.com'},session:'session1',approval:permission.requestId},
    {lease:browserLease,browser:'inspect',session:'session1',input:{}}]);
});
