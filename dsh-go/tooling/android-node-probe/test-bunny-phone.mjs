// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {coordinate,permissionRequired,toolsForRequest} from './bunny-actions.mjs';
import {phoneStatus,phoneQuestion,runPhone,selectSteps} from './bunny-phone.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';

const app='demo.app';
const steps=[{op:'tap',target:'Search'},{op:'wait',target:'Result'}];
const params={app,mode:'act',steps};
const permission={params,requestId:'perm_12345678',allow:true};
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const event = text=>({choices:[{delta:{content:text}}]});
const input=()=>[{role:'user',content:'Inspect the search results'}];
function native(fail,stream) {
  const calls=[];
  return {calls,async stream({web,onEvent,...rest}){
    if (!web) return stream({onEvent,...rest});
    calls.push(web);
    if (web.phone==='start') assert.equal(web.approval,permission.requestId);
    if (web.phone==='step' || web.phone==='end') assert.equal(web.session,'lease');
    onEvent({web:{phone:true,app,session:'lease',screen:['Search'],private:'no',
      ...(web.index && web.index===fail?{ok:false,error:'stale_target'}:{ok:true})}});
  }};
}
test('full access cannot skip Android approval or change task scope',async()=>{
  for(const mode of ['default','auto','bypassPermissions']) assert.equal(permissionRequired(mode,'phone_flow',params).highRisk,true);
  for(const role of ['assistant','worker','child','task']) assert.ok(!toolsForRequest({role}).some(t=>t.name==='phone_flow'));
  assert.equal((await phoneStatus(native(),model)).phoneApp,app);
  assert.equal((await phoneStatus({stream(){throw Error()}},model)).phoneApp,null);
  const run={role:'task',model,phoneApp:app,permissionMode:'bypassPermissions',source:{kind:'task',sessionId:'s'}};
  await coordinate(run,{input:input(),check(){},client:{stream({request,onEvent}){
    assert.ok(JSON.stringify(request).includes('phone_flow'));
    onEvent({choices:[{delta:{tool_calls:[{id:'call_1',function:{name:'phone_flow',arguments:JSON.stringify({...params,description:'Reason'})}}]}}]});
  }}},()=>{});
  assert.equal(run.ask.steps[0].question,phoneQuestion(params));
  assert.equal(run.ask.permission.risk,'high');
  validatePermissionCard(run.ask.permission);
  assert.deepEqual(run.ask.permission.params,params);
  assert.equal(phoneQuestion(params),'Phone Use · demo.app · act\n1. 点击「Search」\n2. 等待「Result」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？');
});
test('denied, malformed and injected plans never start',async()=>{
  const client=native();
  for(const bad of [{mode:'watch'},{mode:'task'},{app:'any'},{steps:[]},{steps:Array(9).fill(steps[0])},
    {extra:'x'},{steps:[{op:'input',target:'x'}]},{steps:[{op:'tap',target:'Send\nPay'}]},
    {steps:[{op:'tap',target:'Send',value:'hidden'}]},{steps:[{op:'script',target:'hello'}]}]) {
    const p={...params,...bad};
    assert.equal(phoneQuestion(p),null);
    assert.equal(JSON.parse(await runPhone(client,model,null,{...permission,params:p})).ok,false);
  }
  await runPhone(client,model,null,{...permission,allow:false});
  assert.equal(client.calls.length,0);
});
test('known batch stops and releases on first failed receipt',async()=>{
  const client=native(1);
  const result=JSON.parse(await runPhone(client,model,null,permission));
  assert.deepEqual(client.calls.map(c=>c.phone),['start','step','end']);
  assert.equal(result.error,'stale_target');
  assert.equal(result.attempted,1);
  assert.equal(result.screen,undefined);
});
test('successful receipt reports step numbers and untrusted labels only',async()=>{
  const client=native();
  const result=JSON.parse(await runPhone(client,model,null,permission));
  assert.deepEqual(result,{ok:true,completed:[1,2],untrusted:true,screen:['Search']});
  assert.equal(client.calls[2].index,2);
});
for(const apiFormat of ['openai-completions','anthropic-messages','openai-responses','google-generative-ai']) {
  test(apiFormat+' dispatches a full line before the stream ends',async()=>{
    const ids=[];
    const client={async stream({onEvent}){
      const emit=s=>onEvent(apiFormat==='anthropic-messages'?{type:'content_block_delta',delta:{type:'text_delta',text:s}}:
        apiFormat==='openai-responses'?{type:'response.output_text.delta',delta:s}:
        apiFormat==='google-generative-ai'?{candidates:[{content:{parts:[{thought:true,text:'5\n'},{text:s}]}}]}:event(s));
      emit('1');await Promise.resolve();assert.deepEqual(ids,[]);
      emit('\n');await new Promise(r=>setImmediate(r));assert.deepEqual(ids,[1]);
      emit('2\nDONE');
    }};
    assert.equal(await selectSteps(client,{...model,apiFormat},null,{},0,2,i=>ids.push(i)),'DONE');
    assert.deepEqual(ids,[1,2]);
  });
}
test('task refresh retains only the approved monotone suffix',async()=>{
  let rounds=0;
  const client=native(null,({onEvent})=>onEvent(event(++rounds===1?'1\nLOOK\n':'2\nDONE\n')));
  const result=JSON.parse(await runPhone(client,model,null,
    {...permission,params:{...params,mode:'task',goal:'Inspect'}},()=>({})));
  assert.deepEqual(result.completed,[1,2]);
  assert.equal(rounds,2);
  assert.deepEqual(client.calls.map(c=>c.phone),['start','step','inspect','step','end']);
});
test('invalid, duplicate or incomplete planning commands stop the stream',async()=>{
  for(const text of ['1','1\n1\n','3\n','x\n','1\nDONE\n2\n','1\n2']) {
    const ids=[];
    await assert.rejects(selectSteps({stream:({onEvent})=>onEvent(event(text))},model,null,{},0,2,i=>ids.push(i)));
    assert.ok(!ids.includes(2));
  }
});
test('cancelled tasks release ownership without dispatching later steps',async()=>{
  const c=new AbortController();
  const client=native(null,async({onEvent})=>{onEvent(event('1\n')); c.abort()});
  await assert.rejects(runPhone(client,model,c.signal,{...permission,params:{...params,mode:'task',goal:'Inspect'}},()=>({})));
  assert.equal(client.calls.at(-1).phone,'end');
  assert.ok(!client.calls.some(c=>c.phone==='step'));
});

test('task resumes after approval with real planner payload and untrusted receipt', async () => {
  const packets=[];
  const client=native(null,({onEvent,request})=>{
    packets.push(JSON.stringify(request));
    onEvent(event(packets.length===1?'1\n2\nDONE\n':'Checked'));
  });
  const run={role:'task',model,phoneApp:app,permissionMode:'bypassPermissions',
    permission:{...permission,action:'phone_flow',params:{...params,mode:'task',goal:'Inspect'}}};
  let outcome;
  await coordinate(run,{client,input:input(),check(){},onPermissionOutcome:(id,status)=>{outcome=[id,status]}},()=>{});
  assert.deepEqual(outcome,[permission.requestId,'executed']);
  assert.equal(packets.length,2);
  assert.ok(!packets[0].includes('phone_flow'));
  assert.ok(packets[1].includes('untrusted'));
  assert.ok(!packets[1].includes('lease'));
  assert.deepEqual(client.calls.map(c=>c.phone),['start','step','step','end','status']);
});
test('stopping from overlay invalidates a pending success receipt', async()=>{
  const client=native();
  const original=client.stream;
  client.stream=args=>args.web.phone==='end'?args.onEvent({web:{phone:true,ok:false,error:'phone_stopped'}}):original(args);
  const result=JSON.parse(await runPhone(client,model,null,permission));
  assert.equal(result.error,'phone_stopped');
  assert.equal(result.screen,undefined);
});

test('each mode asks first even for read-only access and full permissions',async()=>{
  for (const permissionMode of ['default','auto','bypassPermissions']) {
    for (const mode of ['observe','watch','task','act','apply']) {
      const p={app,mode,steps:mode==='observe'?[]:mode==='watch'?[steps[1]]:steps,
        ...(mode==='task'?{goal:'Inspect'}:{})};
      const run={role:'task',model,phoneApp:app,permissionMode,source:{kind:'task',sessionId:'s'}};
      const client=native(null,({onEvent})=>{
        onEvent({choices:[{delta:{tool_calls:[{id:'request',function:{name:'phone_flow',arguments:JSON.stringify(p)}}]}}]});
      });
      await coordinate(run,{input:input(),check(){},client},()=>{});
      assert.equal(run.ask.steps[0].question,phoneQuestion(p));
      assert.equal(run.ask.permission.risk,'high');
      assert.deepEqual(client.calls,[]);
    }
  }
});

test('identical second observe cannot reuse a previous result or permission',async()=>{
  const p={app,mode:'observe',steps:[]};
  const run={role:'task',model,phoneApp:null,permissionMode:'bypassPermissions',
    source:{kind:'task',sessionId:'s'},permission:{...permission,action:'phone_flow',params:p}};
  let rounds=0;
  const client=native(null,({request,onEvent})=>{
    assert.ok(request.tools.some(tool=>tool.function.name==='phone_flow'));
    assert.equal(++rounds,1);
    onEvent({choices:[{delta:{tool_calls:[{id:'repeat',function:{name:'phone_flow',arguments:JSON.stringify(p)}}]}}]});
  });
  await coordinate(run,{input:input(),check(){},client},()=>{});
  assert.equal(run.ask.steps[0].question,phoneQuestion(p));
  assert.notEqual(run.ask.permission.requestId,permission.requestId);
  assert.deepEqual(client.calls.map(c=>c.phone),['start','end','status']);
});

test('sensitive input never becomes a visible plan',()=>{
  const question=value=>phoneQuestion({...params,steps:[{op:'input',target:'Search',value}]});
  for (const value of ['mypassword','交易密码','验证码','银行','123','１２３','pin','foo@example.org','token'])
    assert.equal(question(value),null);
  assert.match(question('Bunny maps'),/Bunny maps/);
});

test('resumed task hides phone tools when another session owns the phone or the app changed',async()=>{
  for (const status of [{busy:true},{app:'other.app'}]) {
    const run={role:'task',model,phoneApp:app,permissionMode:'default',
      permission:{...permission,action:'phone_flow',params:{app,mode:'observe',steps:[]}}};
    let checked=false;
    const client=native(null,({request,onEvent})=>{
      checked=true;
      assert.ok(!request.tools.some(tool=>tool.function.name==='phone_flow'));
      onEvent(event('Finished'));
    });
    const stream=client.stream;
    client.stream=args=>args.web?.phone==='status'
      ? args.onEvent({web:{phone:true,...status}}) : stream(args);
    await coordinate(run,{input:input(),check(){},client},()=>{});
    assert.ok(checked);
    assert.equal(run.phoneApp,null);
  }
});

test('rejected value stays out of approval, tool events and model follow-up',async()=>{
  const run={role:'task',model,phoneApp:app,permissionMode:'default'};
  const records=[];
  const p={...params,steps:[{op:'input',target:'Search',value:'mypassword'}]};
  let rounds=0;
  const client=native(null,({request,onEvent})=>{
    if (++rounds===1) {
      onEvent({choices:[{delta:{tool_calls:[{id:'unsafe',function:{name:'phone_flow',arguments:JSON.stringify(p)}}]}}]});
    } else {
      assert.ok(!JSON.stringify(request).includes('mypassword'));
      onEvent(event('Stopped'));
    }
  });
  await coordinate(run,{input:input(),check(){},client,onToolCall:e=>records.push(e)},()=>{});
  assert.equal(rounds,2);
  assert.ok(!run.ask);
  assert.ok(!JSON.stringify(records).includes('mypassword'));
  assert.deepEqual(client.calls,[]);
});

const visionModel = {...model,inputs:['text','image']};
const vision = 'p / m';
const frame = 'bb3cf928-5955-47a0-8471-0697dd937ace';
const visionPlan = {app,mode:'observe',steps:[],vision};

test('window image requires explicit model input and native availability',async()=>{
  for (const inputs of [undefined,['text'],['video'],['text','image']]) {
    for (const available of [true,false]) {
      const status = await phoneStatus({stream:({onEvent})=>onEvent({web:{phone:true,app,vision:available}})},
        {...model,inputs});
      assert.equal(status.phoneApp,app);
      assert.equal(status.phoneVision,available && inputs?.includes('image')===true);
    }
  }
});

test('tool offers optional image input and binds the recipient, ignoring model-supplied overrides',async()=>{
  for (const enabled of [true,false]) for(const screenshot of [true,false]) {
    const run={role:'task',model:visionModel,phoneApp:app,phoneVision:enabled,permissionMode:'bypassPermissions',
      source:{kind:'task',sessionId:'s'}};
    const client=native(null,({request,onEvent})=>{
      const tool=request.tools.find(t=>t.function?.name==='phone_flow').function;
      assert.equal(tool.description.includes('window screenshot'),enabled);
      assert.ok(!tool.parameters.properties.vision);
      onEvent({choices:[{delta:{tool_calls:[{id:'ask',function:{name:'phone_flow',
        arguments:JSON.stringify({...visionPlan,screenshot,vision:'untrusted / override'})}}]}}]});
    });
    await coordinate(run,{client,input:input(),check(){}},()=>{});
    validatePermissionCard(run.ask.permission);
    assert.equal(run.ask.permission.params.vision,enabled && screenshot?vision:undefined);
    assert.equal(run.ask.steps[0].question.includes('窗口截图发送给 p / m'),enabled && screenshot);
    assert.equal(client.calls.length,0);
  }
});

function framed(stream) {
  const client=native(null,stream);
  const original=client.stream;
  client.stream=args=>original({...args,onEvent:e=>{
    if (['start','inspect'].includes(args.web?.phone)) e.web.frame=frame;
    args.onEvent(e);
  }});
  return client;
}

test('approved observation forwards one transient frame and never logs its reference',async()=>{
  const events=[],requests=[];
  const client=framed(({request,onEvent})=>{requests.push(request);onEvent(event('Done'));});
  const run={role:'task',model:visionModel,permission:{...permission,action:'phone_flow',params:visionPlan}};
  await coordinate(run,{client,input:input(),check(){},onToolCall:e=>events.push(e),
    onPermissionOutcome:(...args)=>events.push(args)},()=>{});
  assert.equal(requests.length,1);
  assert.equal(requests[0].mbot_phone_frame,frame);
  assert.ok(!JSON.stringify([events,run]).includes(frame));
  assert.deepEqual(client.calls.map(c=>c.phone),['start','end']);
});

test('planner observes twice under one approval and keeps image references out of final chat',async()=>{
  const packets=[];
  const client=framed(({request,onEvent})=>{
    packets.push(request);
    onEvent(event(['1@500,250\nLOOK\n','2\nDONE\n','Response'][packets.length-1]));
  });
  const run={role:'task',model:visionModel,permission:{...permission,action:'phone_flow',
    params:{...params,vision,mode:'task',goal:'Search'}}};
  await coordinate(run,{client,input:input(),check(){}},()=>{});
  assert.equal(client.calls[1].x,500);
  assert.equal(client.calls[1].y,250);
  assert.deepEqual(packets.map(p=>p.mbot_phone_frame),[frame,frame,undefined]);
  assert.deepEqual(client.calls.map(c=>c.phone),['start','step','inspect','step','end','status']);
});

test('vision permission cannot be reused after model changes',async()=>{
  for (const changed of [model,{...visionModel,providerId:'other'},{...visionModel,modelId:'other'}]) {
    const client=framed();
    const result=JSON.parse(await runPhone(client,changed,null,{...permission,params:visionPlan}));
    assert.equal(result.error,'model_changed');
    assert.deepEqual(client.calls,[]);
  }
});

test('a cancelled or failed vision request releases the device',async()=>{
  const client=framed(()=>{throw Error('interrupted')});
  const run={role:'task',model:visionModel,permission:{...permission,action:'phone_flow',params:visionPlan}};
  await assert.rejects(coordinate(run,{client,input:input(),check(){}},()=>{}));
  assert.equal(client.calls.at(-1).phone,'end');
});

test('visual taps reject missing frames, invalid positions and subsequent points on the same frame',async()=>{
  for (const [line,withFrame,expected] of [
    ['1@0,0',false,0],['1@1000,1',true,0],['1@-1,20',true,0],
    ['1\n2@10,10',true,1],
  ]) {
    const sent=[];
    const client={stream:async({onEvent})=>onEvent(event(line+'\nDONE\n'))};
    await assert.rejects(selectSteps(client,model,null,withFrame?{mbot_phone_frame:frame}:{},0,2,async i=>sent.push(i)));
    assert.deepEqual(sent,expected ? [1] : [],line);
  }
});

test('main chat exposes only ready device plugins, no worker required',async()=>{
  for(const phone of [false,true]) for(const browser of [false,true]){
    const run={model,mainPhone:true,mainBrowser:true,phoneApp:phone?app:null,browser,directOnly:true,
      source:{kind:'main',sessionId:'root'}};
    await coordinate(run,{input:input(),check(){},chief:{},client:{stream({request,onEvent}){
      const names=request.tools.map(t=>t.function.name);
      assert.equal(names.includes('phone_flow'),phone);
      assert.equal(names.includes('browser'),browser);
      const prompt=JSON.stringify(request.messages);
      assert.equal(prompt.includes('Use the built-in phone_flow directly'),phone);
      assert.equal(prompt.includes('Prefer direct browser use'),browser);
      assert.ok(!prompt.includes('Delegate phone_flow'));
      onEvent(event('OK'));
    }}},()=>{});
  }
});

test('long presses and horizontal scrolling are distinct exact approvals',async()=>{
  const plan={app,mode:'apply',steps:[{op:'long_press',target:'Options'},{op:'scroll',target:'right'},{op:'expect',target:'Page'}]};
  assert.equal(phoneQuestion(plan),'Phone Use · demo.app · apply\n1. 长按「Options」\n2. 滚动「right」\n3. 核对「Page」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？');
  const c=native(2);
  const result=JSON.parse(await runPhone(c,model,null,{...permission,params:plan}));
  assert.deepEqual(result.completed,[1]);
  assert.equal(result.attempted,2);
  assert.deepEqual(c.calls.map(x=>x.phone),['start','step','step','end']);
  for(const step of [{op:'long_press',target:'Password'},{op:'scroll',target:'diagonal'},{op:'long_press',target:'Options',x:20}])
    assert.equal(phoneQuestion({...plan,steps:[step]}),null);
  assert.equal(phoneQuestion({...plan,mode:'watch'}),null);
});

test('Skydive seek shows direction and physical move bound; no hidden extra budget',()=>{
  const seek={op:'seek',target:'Details'};
  const plan={app,mode:'apply',steps:[seek,...Array(5).fill(steps[1])]};
  assert.match(phoneQuestion(plan),/1\. 向下查找（最多滚动3次）「Details」/);
  assert.match(phoneQuestion({...plan,steps:[{...seek,op:'seek_up'}]}),/向上查找/);
  for(const bad of [{steps:[...plan.steps,steps[1]]},{steps:[seek,seek]},{mode:'watch'},
      {steps:[{...seek,target:'Password'}]},{steps:[{...seek,count:9}]}])
    assert.equal(phoneQuestion({...plan,...bad}),null);
});

test('Skydive planner DONE cannot skip a final approved check or replay earlier actions',async()=>{
  const p={app,mode:'task',goal:'Open details',steps:[steps[0],{op:'expect',target:'Details'}]};
  for(const [reply,fail] of [['1\nDONE',2],['1\n2\nDONE',null],['1\nDONE',null]]){
    const c=native(fail,({onEvent})=>onEvent(event(reply)));
    const result=JSON.parse(await runPhone(c,model,null,{...permission,params:p},()=>({})));
    assert.deepEqual(c.calls.filter(x=>x.phone==='step').map(x=>x.index),[1,2]);
    assert.equal(result.ok,!fail);
    assert.equal(c.calls.at(-1).phone,'end');
    if(fail){
      assert.deepEqual(result.completed,[1]);
      assert.equal(result.attempted,2);
      assert.equal(result.screen,undefined);
    }else assert.equal(result.verifiedAt,2);
  }
});
