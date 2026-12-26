// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {coordinate} from './bunny-actions.mjs';
import {browserStatus,browserQuestion,browserArgs} from './bunny-browser.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const requestText='用内置浏览器打开 example.com，页面标题是什么？';
const tool=(name,params)=>({choices:[{delta:{tool_calls:[{id:'c',function:{name,arguments:JSON.stringify(params)}}]}}]});
const say=content=>({choices:[{delta:{content}}]});
const assign=tool('assignment_create',{prompt:requestText});
const fake='Dispatched — task mvs_invented';
const send=end_turn=>tool('send_to_user',{content:[fake],end_turn});
async function main(script,{text=requestText,create=()=>({status:'accepted',sessionId:'mvs_real'}),worker=model}={}){
  const published=[],requests=[],created=[];
  const run={id:'r',model,worker,source:{kind:'main',sessionId:'root'}};
  const result=await coordinate(run,{check(){},chief:{},publish:async p=>published.push(...p),
    input:[{role:'user',content:'old'},{role:'assistant',content:'Dispatched — task mvs_history'},{role:'user',content:text}],
    async createTask(a){created.push(a);return create(a);},
    client:{stream({request,onEvent}){requests.push(request);assert.ok(script.length);onEvent(script.shift());}}},()=>{});
  return {published,requests,created,result:result.join(' ')};
}
test('old conversation: suppress unsupported dispatch, surface only accepted session',async()=>{
  const r=await main([assign,say('已派发任务 mvs_wrong')]);
  assert.equal(r.created.length,1);
  assert.equal(r.created[0].prompt,requestText);
  assert.match(r.result,/#bunny\/task\/mvs_real/);
  assert.doesNotMatch(r.result,/wrong|invented|history/);
});
test('send_to_user progress and terminal responses cannot publish a fake receipt',async()=>{
  for(const end of [true,false]){
    const r=await main([send(end),say(fake)]);
    assert.equal(r.created.length,0);
    assert.equal(r.requests.length,1);
    assert.deepEqual(r.published,[]);
    assert.match(r.result,/未取得/);
  }
});
test('failed or deferred assignment cannot become successful via text or trigger another create',async()=>{
  for(const create of [()=>{throw Error('unavailable');},()=>({status:'waiting_for_dependencies'})]){
    const r=await main([assign,send(true)],{create});
    assert.equal(r.created.length,1);
    assert.doesNotMatch(r.result,/mvs_|已登记/);
    assert.match(r.result,/等待依赖|未取得/);
  }
});
test('no dispatch on direct-only, missing worker or unrelated chat',async()=>{
  for(const opts of [{text:'不要派发任务，用浏览器打开 example.com'},{worker:null},{text:'你好'}]){
    const r=await main([say(fake)],opts);
    assert.equal(r.requests.length,1);
    assert.equal(r.created.length,0);
    assert.doesNotMatch(r.result,/invented/);
  }
  assert.equal((await main([say('任务尚未派发')])).result,'任务尚未派发');
});
test('transient status loss retries read only; disabled, denied and cancelled stay closed',async()=>{
  let calls=0;
  const client={stream({web,onEvent}){assert.deepEqual(web,{browser:'status'});if(++calls===1)throw Error('transport');
    onEvent({web:{browser:true,enabled:true,vision:false}});}};
  assert.deepEqual(await browserStatus(client,model),{browser:true,browserVision:false});
  assert.equal(calls,2);
  assert.equal((await browserStatus({stream({onEvent}){calls++;onEvent({web:{browser:true,enabled:false}});}},model)).browser,false);
  await assert.rejects(browserStatus(client,model,AbortSignal.abort()));
  assert.equal(calls,3);
});
test('main → task → one-shot browser approval → navigate → inspect on same lease',async()=>{
  const r=await main([assign,say('Dispatched background task [mvs_real]')]);
  assert.equal(r.created.length,1);
  const base={model,role:'task',browser:true,browserVision:false,permissionMode:'default',
    browserLease:'11112222-3333-4444-5555-666677778888',source:{kind:'task',sessionId:'mvs_real'}};
  const run={...base};
  const input=()=>[{role:'user',content:r.created[0].prompt}];
  await coordinate(run,{input:input(),check(){},client:{stream({web,request,onEvent}){
    assert.equal(web,undefined);
    assert.ok(request.tools.some(t=>t.function.name==='browser'));
    onEvent(tool('browser',{action:'navigate',input:{},url:'example.com'}));
  }}},()=>{});
  const permission=run.ask.permission;
  validatePermissionCard(permission);
  assert.deepEqual(permission.params,{action:'navigate',input:{url:'https://example.com'}});
  const calls=[];
  const output=await coordinate({...base,permission:{...permission,allow:true}},
    {input:input(),check(){},client:{stream({web,request,onEvent}){
      if(web){calls.push(web);return onEvent({web:{browser:true,ok:true,text:web.browser==='inspect'?'Example Domain':'ready'}});}
      if(calls.length===1)return onEvent(tool('browser',{action:'inspect'}));
      assert.match(JSON.stringify(request.messages),/Example Domain/);
      onEvent(say('Example Domain'));
    }}},()=>{});
  assert.deepEqual(output,['Example Domain']);
  assert.deepEqual(calls.map(c=>c.browser),['navigate','inspect']);
  assert.equal(calls[0].approval,permission.requestId);
  assert.ok(calls.every(c=>c.session==='mvs_real' && c.lease===base.browserLease));
});
test('scalar navigation canonicalizes only unambiguous validated HTTPS targets',()=>{
  assert.ok(browserQuestion(browserArgs({action:'navigate',input:'example.org/docs'})));
  for(const p of [{input:'http://example.org'},{input:'example.org/?token=PRIVATE'},{input:'127.0.0.1'},
      {input:'https://example.org',url:'https://other.example'},{input:{url:'example.org'},approval:'x'},
      {url:'example.org',input:{vision:'x'}},{input:'javascript:alert(1)'}])
    assert.equal(browserQuestion(browserArgs({action:'navigate',...p})),null);
});
test('a question about the previous dispatch cannot create a new task',async()=>{
  for(const text of ['上次派发的后台任务为什么失败？','Did you dispatch a background task?','别派工，用浏览器打开 example.com']){
    const r=await main([say(fake)],{text});
    assert.equal(r.requests.length,1);
    assert.equal(r.created.length,0);
    assert.doesNotMatch(r.result,/invented/);
  }
});
test('main browser: skill required, direct approval, no worker, same lease on handback',async()=>{
  const base={model,mainBrowser:true,requireBrowserSkill:true,browser:true,browserVision:false,
    browserLease:'11112222-3333-4444-5555-666677778888',source:{kind:'main',sessionId:'root'}};
  const run={...base},calls=[];
  const navigate=tool('browser',{action:'navigate',url:'example.com'});
  const script=[navigate,tool('skill',{name:'control-in-app-browser'}),navigate,tool('browser',{action:'inspect'}),say('Example Domain')];
  const ctx=()=>({chief:{},check(){},input:[{role:'user',content:requestText}],client:{stream({request,onEvent,web}){
    if(web){calls.push(web);return onEvent({web:{browser:true,ok:true,text:web.browser==='inspect'?'Example Domain':'ready'}});}
    if(script.length===4)assert.match(JSON.stringify(request.messages),/SKILL_REQUIRED/);
    for(const name of ['skill','browser'])assert.equal(request.tools.filter(t=>t.function.name===name).length,1);
    onEvent(script.shift());
  }}});
  await coordinate(run,ctx(),()=>{});
  assert.equal(calls.length,0);
  const permission=validatePermissionCard(run.ask.permission);
  assert.deepEqual(await coordinate({...base,permission:{...permission,allow:true}},ctx(),()=>{}),['Example Domain']);
  assert.deepEqual(calls.map(c=>c.browser),['navigate','inspect']);
  assert.equal(calls[0].approval,permission.requestId);
  assert.ok(calls.every(c=>c.session==='bunny_main' && c.lease===base.browserLease));
});
test('catalog does not depend on chat keywords',async()=>{
  const catalog=async text=>(await main([say('OK')],{text})).requests[0].tools.map(t=>t.function.name);
  assert.deepEqual(await catalog('你好'),await catalog('派工'));
  assert.ok((await catalog('是什么？')).includes('assignment_create'));
});
test('unverified links and identifiers cannot escape through text, even after a negative sentence',async()=>{
  for(const text of ['[进度](#bunny/task/mvs_fake)','任务编号 mvs_fake','没有错误，已经帮你派发。','taskId: forged']) {
    assert.match((await main([say(text)])).result,/未取得/);
  }
  const plan='我会派发任务，稍后汇总。';
  const r=await main([tool('send_to_user',{content:[plan]}),assign,say('已派发。')]);
  assert.deepEqual(r.published,[plan]);
  assert.match(r.result,/mvs_real/);
});
test('structured project reuse locks the scope for later siblings',async()=>{
  for(const selected of ['explicit',null]){
    const run={model,worker:model,spaceId:selected,source:{kind:'main',sessionId:'root'}};
    const assigned=[];
    run.selectProject=async id=>{assert.equal(id,'a');run.spaceId=id;};
    const script=['a','b'].map(space_id=>tool('assignment_create',{space_id,prompt:'test'}));
    script.push(say('done'));
    await coordinate(run,{input:[{role:'user',content:'继续'}],chief:{},check(){},
      createTask({run}){assigned.push(run.spaceId);return {status:'accepted',sessionId:'mvs_1'};},
      client:{stream({onEvent}){onEvent(script.shift());}}},()=>{});
    assert.deepEqual(assigned,selected?[]:['a']);
  }
});

test('Skydive prefers grouped steps only for available tools without changing permissions',async()=>{
  for(const task of [false,true]){
    const catalogs=[];
    for(const skydive of [false,true,false]){
      const run={model,skydive,role:task?'task':'assistant',mainBrowser:!task,browser:!task,
        phoneApp:task?'org.example':null,source:{kind:'main',sessionId:'root'}};
      await coordinate(run,{check(){},input:[{role:'user',content:'check'}],client:{stream({request,onEvent}){
        const text=JSON.stringify(request.messages);
        assert.equal(text.includes('Skydive: after'),skydive && !task);
        assert.equal(text.includes('Skydive: prefer'),skydive && task);
        assert.equal(text.includes('verifiedAt refers only'),skydive && task);
        catalogs.push(request.tools);
        onEvent(say('OK'));
      }}},()=>{});
    }
    assert.deepEqual(catalogs[0],catalogs[1]);
    assert.deepEqual(catalogs[1],catalogs[2]);
  }
});
test('one public contract, legacy call normalized, host renders missing link',async()=>{
  const r=await main([tool('background_task',{prompt:'check'}),say('稍后汇总。')]);
  const names=r.requests[0].tools.map(t=>t.function.name);
  assert.equal(names.filter(n=>n==='assignment_create').length,1);
  assert.ok(!names.includes('background_task'));
  assert.equal(r.created.length,1);
  assert.match(r.result,/#bunny\/task\/mvs_real/);
});
test('unsupported reports blocked on both output paths; explanatory text survives',async()=>{
  for (const t of ['三项工作都交给后台了，稍后汇总。','三个调研任务都在跑了。','The jobs are running.']) {
    for(const event of [say(t),tool('send_to_user',{content:[t],end_turn:true})]){
      const r=await main([event]);
      assert.match(r.result,/未取得/);
      assert.equal(r.created.length,0);
    }
  }
  for(const t of ['已派发是什么意思？','“已派发”表示任务已登记。','我没有派发任务。'])assert.equal((await main([say(t)])).result,t);
});
test('legacy and canonical requests share the first host outcome including uncertain failures',async()=>{
  const legacy=tool('background_task',{prompt:requestText});
  for(const create of [()=>({status:'accepted',sessionId:'mvs_real',reused:true}),()=>{throw Error('unknown')}]) {
    const r=await main([legacy,assign,say('已经派发完成')],{create});
    assert.equal(r.created.length,1);
    assert.match(r.result,/已复用现有任务|未取得/);
    assert.doesNotMatch(r.result,/后台任务已登记|已经派发完成/);
  }
});

test('D: replayed progress call and final echo have one visible identity',async()=>{
  const progress=tool('send_to_user',{content:['正在核对价格'],end_turn:false});
  const r=await main([progress,progress,say('已核对')]);
  assert.deepEqual(r.published,['正在核对价格']);
  assert.match(JSON.stringify(r.requests[0]),/中文/);
  const echo=await main([progress,say('正在核对价格')]);
  assert.equal(echo.result,'');
});
