// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {runPhone} from './bunny-phone.mjs';
const app='test.fixture';
const plan={app,mode:'apply',steps:[{op:'tap',target:'A'},{op:'expect',target:'B'}]};
const model={providerId:'bunny-subscription',modelId:'DeepSeek-Flash',apiFormat:'anthropic-messages',inputs:['image','text'],efforts:['none','high']};

test('interrupted phone batch keeps committed and uncertain step numbers',async()=>{
  const c=new AbortController(), steps=[], receipts=[];
  const client={async stream({web,onEvent}){
    if(web.phone==='step'){
      steps.push(web.index);
      if(web.index===2){c.abort();throw Error();}
    }
    onEvent({web:{phone:true,ok:true,session:'first',screen:['A']}});
  }};
  await assert.rejects(runPhone(client,model,c.signal,{params:plan,requestId:'perm_fixture1',allow:true},null,null,
    x=>receipts.push(x)));
  assert.deepEqual(steps,[1,2]);
  assert.deepEqual(receipts.at(-1)?.completed,[1]);
  assert.equal(receipts.at(-1)?.attempted,2);
});

import {collect,validate,perception,menu,pickModel} from './bunny-skydive-model.mjs';
test('subscription only label, exact capabilities and no fallback to another payer',()=>{
  const custom={...model,providerId:'other',efforts:[]};
  assert.equal(menu([model])[0].label,'DeepSeek V4.1 Flash 1214');
  assert.match(menu([custom])[0].label,/DeepSeek-Flash/);
  assert.equal(pickModel([custom],model),null);
  assert.equal(pickModel([custom],{...custom,effort:'none'}),null);
  assert.equal(pickModel([model],model).effort,undefined);
});
test('no thoughts, partial JSON, injected authority or unseen targets',()=>{
  const visible=[];
  const s=collect(model.apiFormat,x=>visible.push(x));
  s.onEvent({type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}});
  s.onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',name:'phone_flow'}});
  s.onEvent({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:JSON.stringify(plan)}});
  assert.throws(()=>s.finish());
  assert.deepEqual(visible,[]);
  s.onEvent({type:'content_block_stop',index:1});
  assert.equal(validate(s.finish(),app).read,false);
  for(const extra of [{vision:'x / y'},{app:'other.app'},{screenshot:true},{steps:Array(9).fill(plan.steps[0])}])
    assert.throws(()=>validate({...s.finish(),args:{...plan,...extra}},app));
  assert.equal(perception([]).readable,false);
  assert.equal(perception(['x','x']).sparse,true);
  const nodes=['a','b','c','d'].map(label=>({label,actionable:true}));
  assert.equal(perception(nodes).sparse,false);
  assert.equal(perception(nodes,true).sparse,true);
});

import {createSkydive} from './bunny-skydive.mjs';
import {payload} from './bunny-actions.mjs';
import {setImmediate as tick} from 'node:timers/promises';
const target={app,targetId:'fixture:1',pageId:'page1'};
const say=text=>({type:'content_block_delta',delta:{type:'text_delta',text}});
function emitTool(emit,args=plan,name='phone_flow'){
  emit({type:'content_block_start',index:1,content_block:{type:'tool_use',name,input:args}});
  emit({type:'content_block_stop',index:1});
}
function fixture(opts={}){
  const db=new Map(),requests=[],steps=[],epochs=[],sessions=[],controllers=[];
  let owner='one',epoch='one-1',n=0,peak=0;
  const signal=new AbortController();
  const client={async stream({web,request,signal,onEvent}){
    if(!web){
      requests.push(request);controllers.push(signal);
      return opts.answer?.(requests.length,onEvent,signal);
    }
    if(web.phone==='start'){sessions.push(web.approval);peak=Math.max(peak,++n);}
    if(web.phone==='step'){
      steps.push(web.index);
      await opts.step?.(steps.length,signal);
    }
    if(web.phone==='end')n--;
    onEvent({web:{phone:true,app,vision:true,ok:true,session:'fixture',screen:opts.screen??['A','B'],
      frame:'01234567-89ab-cdef-0123-456789abcdef'}});
  }};
  const ctrl=createSkydive({identity:()=>({owner,epoch}),available:[model],read:k=>db.get(k),write:(k,v)=>db.set(k,v),
    fallback:async()=>model,multi:()=>true,signal:signal.signal,client,
    context:opts.context??{abort(){},async prepareTurn(a){epochs.push(a.sessionId);return {history:a.turns.flatMap(t=>t.messages)};}},
    retire(){},});
  let state,order=0;
  async function send(op,extra={}){
    const {sessionId,runId,revision}=state??{};
    state=await ctrl.call({op,sessionId,runId,revision,...target,...extra});
    return state;
  }
  return {send,db,requests,steps,epochs,sessions,controllers,peak:()=>peak,
    input:(text='fixture',extra={})=>send('input',{order:++order,text,...extra}),
    read:async()=>{await tick();return send('watch',{seq:-1});},
    commit:()=>send('commit',{commandId:state.approval.commandId,status:'stopped'}),
    rotate:()=>{epoch='two-1';owner='two';},close:ctrl.close};
}

test('independent model, real serialization, owner rotation, stale selection and duplicate order',async()=>{
  const f=fixture({answer:(_,emit)=>emit(say('visible'))});
  const one=await f.send('open');
  assert.equal(one.models.length,1);
  await f.send('select',{selection:{...model,effort:'none'}});
  await f.input();
  await assert.rejects(f.send('input',{order:1,text:'duplicate'}));
  const state=await f.read();
  assert.equal(state.caption.text,'visible');
  assert.equal(state.runId,'');
  assert.equal(f.requests[0].thinking.type,'disabled');
  for(const role of ['task','assistant']){
    const request=payload(model,[{role:'user',content:'fixture'}],[],null,role);
    assert.equal(request.thinking,undefined);
  }
  await assert.rejects(f.send('select',{selection:{...model,modelId:'deleted'}}));
  f.rotate();
  await assert.rejects(f.input());
  const two=await f.send('open');
  assert.notEqual(two.sessionId,one.sessionId);
  assert.equal(two.caption,null);
  assert.equal(two.selection.effort,undefined);
  assert.equal(f.db.size,2);
  f.close();
});

test('pending batch survives delayed query and partial action, no double executor or replay',async()=>{
  const step=Promise.withResolvers(),half=Promise.withResolvers();
  const f=fixture({step:n=>n===1?step.promise:null,answer:async(n,emit)=>{
    if(n===2)return emit(say('visible'));
    if(n===3){
      emit({type:'content_block_start',index:1,content_block:{type:'tool_use',name:'phone_flow'}});
      await half.promise;
      emit({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:JSON.stringify(plan)}});
      emit({type:'content_block_stop',index:1});
    }else if(n===1)emitTool(emit);
  }});
  await f.send('open');await f.input();const offer=await f.read();
  assert.equal(offer.runId,'');assert.equal(f.steps.length,0);
  const running=await f.commit();await tick();
  assert.ok(running.runId);
  await f.input('query');assert.equal((await f.read()).caption.text,'visible');
  await f.input('new');assert.equal((await f.read()).approval,undefined);
  assert.deepEqual(f.steps,[1]);
  step.resolve();await tick();assert.deepEqual(f.steps,[1,2]);
  half.resolve();const next=await f.read();assert.ok(next.approval);
  const changed=await f.commit();assert.notEqual(changed.runId,running.runId);
  await tick();assert.equal(f.peak(),1);assert.deepEqual(f.steps,[1,2,1,2]);
  await assert.rejects(f.send('commit',{commandId:next.approval.commandId,status:'stopped'}));
  assert.equal(f.sessions.length,2);
  f.close();
});

test('latest only, page mismatch and unknown handoff stop all execution',async()=>{
  const old=Promise.withResolvers();
  const f=fixture({answer:async(n,emit)=>{if(n===1)await old.promise;emitTool(emit);}});
  await f.send('open');await f.input();await tick();await f.input('new');
  const state=await f.read();old.resolve();await tick();
  assert.equal((await f.read()).approval.commandId,state.approval.commandId);
  await assert.rejects(f.send('commit',{commandId:state.approval.commandId,status:'stopped',pageId:'changed'}));
  await f.input();const offer=await f.read();
  assert.equal((await f.send('commit',{commandId:offer.approval.commandId,status:'unknown'})).phase,'takeover');
  assert.equal(f.sessions.length,0);
  f.close();
});

test('pause waits for outstanding step and denies resume after unknown effect',async()=>{
  const gate=Promise.withResolvers();
  const f=fixture({answer:(_,emit)=>emitTool(emit),step:async()=>{await gate.promise;throw Error();}});
  await f.send('open');await f.input();await f.read();await f.commit();await tick();
  assert.equal((await f.send('pause',{status:'stopped'})).phase,'stopping');
  gate.resolve();await tick();const state=await f.read();
  assert.equal(state.phase,'paused');assert.equal(state.unknown,1);
  await assert.rejects(f.send('resume',{order:2}));
  await f.input();assert.equal((await f.read()).approval,undefined);
  assert.deepEqual(f.steps,[1]);f.close();
});

test('visual observe uses one private reference, no pixels in state, no run created',async()=>{
  const f=fixture({answer:(n,emit)=>n===1?emitTool(emit,{app,mode:'observe',steps:[],screenshot:true}):emit(say('ok'))});
  await f.send('open');await f.input();await f.read();await f.commit();
  const state=await f.read();
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[1].mbot_phone_frame.length,36);
  assert.ok(!JSON.stringify(state).includes('01234567'));
  assert.equal(state.runId,'');assert.equal(state.caption.text,'ok');f.close();
});

test('unreadable surface hands back without another model call',async()=>{
  const f=fixture({screen:[],answer:(_,emit)=>emitTool(emit,{app,mode:'observe',steps:[]})});
  await f.send('open');await f.input();await f.read();await f.commit();
  assert.equal((await f.read()).phase,'takeover');assert.equal(f.requests.length,1);f.close();
});

import {DatabaseSync} from 'node:sqlite';
import {createContextCompactor,TASK_HEADINGS} from '../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import {createContextStore} from '../../runtime/minimax-bot-host/bunny-context-store.mjs';
import {computeContextBudget} from '../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import {planTurn} from './bunny-skydive-model.mjs';
test('product compactor isolates task summaries, preserves latest corrections and rejects oversized instructions',async()=>{
  const db=new DatabaseSync(':memory:');
  const store=createContextStore({db});
  let summaries=0;
  const m={...model,contextWindow:32000,maxTokens:2048};
  const context=createContextCompactor({store,estimateBudget:async()=>computeContextBudget({model:m,system:'fixture',tools:[]}),
    requestSummary:async({messages})=>{
      assert.ok(!JSON.stringify(messages).includes('frame-secret'));
      summaries++;
      return TASK_HEADINGS.map(h=>'## '+h+'\nsynthetic-checkpoint').join('\n\n')+'\n<ledger_delta>\n</ledger_delta>';
    }});
  const turns=Array.from({length:85},(_,i)=>({turnId:'t'+i,userMsgId:'u'+i,lastMsgId:'a'+i,
    messages:[{role:'user',content:'fixture '+i},{role:'assistant',content:'测'.repeat(240)}]}));
  const requests=[];
  const args={context,id:'fixture-one',turns,model:m,app,goal:'retained',latest:'correction',progress:{unknown:2},
    signal:new AbortController().signal,visible(){},client:{async stream({request}){requests.push(JSON.stringify(request));}}};
  try{
    await planTurn(args);
    assert.ok(summaries>0);assert.ok(requests[0].includes('synthetic-checkpoint'));
    assert.ok(requests[0].includes('correction'));assert.ok(requests[0].includes('retained'));
    await planTurn({...args,id:'fixture-two',turns:[],latest:'another'});
    assert.ok(!requests[1].includes('synthetic-checkpoint'));
    await assert.rejects(planTurn({...args,latest:'超'.repeat(70000)}));
    assert.equal(requests.length,2);
  }finally{await context.close();db.close();}
});

test('isolated control follows authorized app only and cannot resume a cancelled goal',async()=>{
  const f=fixture({answer:(n,emit)=>n===1?emitTool(emit):emit(say('ready'))});
  await f.send('open');await f.input();await f.read();await f.commit();await tick();
  const pause=await f.send('pause',{status:'stopped'});
  assert.equal(pause.phase,'paused');
  await f.send('resume',{order:2});await tick();
  assert.match(JSON.stringify(f.requests.at(-1)),/completed/);
  assert.equal(f.sessions.length,1);
  await f.send('cancel',{status:'stopped'});
  await assert.rejects(f.send('resume',{order:3}));
  f.close();
});

test('scope changes and old account replies invalidate device admission',async()=>{
  const f=fixture({answer:(_,emit)=>emitTool(emit)});
  await f.send('open');await f.input();await f.read();
  await assert.rejects(f.input('new',{targetId:'elsewhere'}));
  await assert.rejects(f.commit());assert.equal(f.sessions.length,0);
  await f.send('open');await f.input();await f.read();f.rotate();
  await assert.rejects(f.commit());assert.equal(f.sessions.length,0);
  f.close();
});

test('valid transfer while first gesture is outstanding waits at its boundary and seals the old tail',async()=>{
  const barrier=Promise.withResolvers();
  const f=fixture({step:n=>n===1?barrier.promise:null,answer:(n,emit)=>{if(n<=2)emitTool(emit);}});
  await f.send('open');await f.input();await f.read();await f.commit();await tick();
  await f.input('replacement');
  const offer=await f.read();assert.ok(offer.approval);
  const moving=f.commit();await tick();
  assert.deepEqual(f.steps,[1]);barrier.resolve();await moving;await tick();
  assert.deepEqual(f.steps,[1,1,2]);assert.equal(f.peak(),1);assert.equal(f.sessions.length,2);f.close();
});
test('stale page needs another observe approval, then new target is replanned',async()=>{
  const f=fixture({answer:(_,emit)=>emitTool(emit)});
  await f.send('open');await f.input();const first=await f.read();
  const fresh=await f.send('reobserve',{pageId:'next',commandId:first.approval.commandId});
  assert.equal(fresh.approval.read,true);assert.notEqual(first.approval.commandId,fresh.approval.commandId);
  assert.equal(f.sessions.length,0);
  await f.send('commit',{pageId:'next',commandId:fresh.approval.commandId,status:'stopped'});
  const next=await f.read();assert.equal(next.approval.read,false);assert.equal(next.approval.pageId,'next');
  assert.equal(f.sessions.length,1);assert.deepEqual(f.steps,[]);f.close();
});

test('preflight rejects replaced commands and another target before any handoff',async()=>{
  const f=fixture({answer:(_,emit)=>emitTool(emit)});
  await f.send('open');await f.input();const first=await f.read();
  const commandId=first.approval.commandId;
  assert.equal((await f.send('check',{commandId})).admitted,true);
  await f.input('corrected');const fresh=await f.read();
  assert.equal((await f.send('check',{commandId})).admitted,false);
  assert.equal((await f.send('check',{commandId:fresh.approval.commandId,targetId:'different'})).admitted,false);
  assert.equal(f.sessions.length,0);f.close();
});

test('non-action waiting question emits only visible caption, bounded monotonic sequence',async()=>{
  const barrier=Promise.withResolvers();
  const f=fixture({answer:async(n,emit)=>{
    emit({type:'content_block_delta',delta:{type:'thinking_delta',thinking:'internal'}});
    emit(say('visible'));await barrier.promise;emit(say('?'));
    emitTool(emit,{op:'wait'},'control');
  }});
  await f.send('open');await f.input();const a=await f.read();
  assert.equal(a.caption.text,'visible');assert.equal(a.caption.final,false);
  barrier.resolve();const b=await f.read();
  assert.equal(b.caption.text,'visible?');assert.equal(b.caption.waitingForUser,true);
  assert.equal(b.caption.final,true);assert.ok(b.caption.seq>a.caption.seq);
  assert.equal(b.caption.replyId,a.caption.replyId);
  assert.equal(b.approval,undefined);assert.equal(f.sessions.length,0);f.close();
});

test('unavailable vision and malformed streams never become device actions',async()=>{
  for(const format of ['openai-completions','openai-responses','google-generative-ai']){
    const parts=[];const stream=collect(format,t=>parts.push(t));
    if(format==='openai-completions')stream.onEvent({choices:[{delta:{tool_calls:[{index:0,function:{name:'phone_flow',arguments:JSON.stringify(plan)}}]},finish_reason:'tool_calls'}]});
    if(format==='openai-responses')stream.onEvent({type:'response.output_item.done',item:{type:'function_call',name:'phone_flow',arguments:JSON.stringify(plan)}});
    if(format==='google-generative-ai')stream.onEvent({candidates:[{content:{parts:[{thought:true,text:'hidden'},{functionCall:{name:'phone_flow',args:plan}}]},finishReason:'STOP'}]});
    assert.deepEqual(validate(stream.finish(),app).params,plan);
    assert.equal(parts.length,0);
  }
  assert.throws(()=>validate({name:'phone_flow',args:{...plan,screenshot:true}},app,null),/vision_unavailable/);
  const stream=collect(model.apiFormat,()=>{});
  emitTool(stream.onEvent);
  assert.throws(()=>emitTool(stream.onEvent));
});

test('synthetic image and disabled thinking are serialized only for the selected role',()=>{
  const request=payload({...model,effort:'none'},[{role:'user',content:'fixture'}],[],{kind:'image',mime:'image/png',data:'YWJj'},'assistant',{system:'Skydive'});
  assert.equal(request.model,model.modelId);
  assert.equal(request.thinking.type,'disabled');
  assert.equal(request.messages.at(-1).content.at(-1).type,'image');
  assert.equal(payload(model,[],[],null,'assistant').thinking,undefined);
  assert.equal(payload(model,[],[],null,'task').thinking,undefined);
});

test('host-only timing sample separates observation, tool arrival, operation and terminal check',async()=>{
  const f=fixture({answer:(n,emit)=>{if(n===1)emitTool(emit);else emit(say('ok'));}});
  await f.send('open');await f.input();const offered=await f.read();
  assert.ok(offered.approval);
  await f.commit();await tick();
  const state=await f.read();
  assert.equal(state.phase,'completed');
  assert.deepEqual(f.steps,[1,2]);
  for(const field of ['observeMs','firstActionMs','executeMs','verifiedMs','batchMs']){
    assert.ok(Number.isFinite(state.metrics[field])&&state.metrics[field]>=0);
  }
  assert.equal(f.requests.length,2);
  console.log('synthetic host ms',state.metrics,'requests',f.requests.length,'batches',f.sessions.length);
  f.close();
});

test('planner deadline never cancels the executing task or admits a late action',async t=>{
  const step=Promise.withResolvers(),late=Promise.withResolvers(),deadline=new AbortController();
  const realTimeout=AbortSignal.timeout.bind(AbortSignal);
  let delayed=false;
  t.mock.method(AbortSignal,'timeout',ms=>delayed&&ms===40000?deadline.signal:realTimeout(ms));
  const f=fixture({step:n=>n===1?step.promise:null,answer:async(n,emit)=>{
    if(n===2)await late.promise;
    emitTool(emit);
  }});
  await f.send('open');await f.input();await f.read();await f.commit();await tick();
  delayed=true;await f.input('independent planner');await tick();
  deadline.abort();const during=await f.read();
  assert.equal(during.phase,'running');assert.equal(during.issue,'planning_timeout');
  assert.equal(f.controllers[1].aborted,true);
  late.resolve();step.resolve();const state=await f.read();
  assert.deepEqual(f.steps,[1,2]);assert.equal(state.phase,'completed');
  assert.equal(state.approval,undefined);assert.equal(f.sessions.length,1);
  f.close();
});

test('opening with no available model preserves the selection hint',async()=>{
  const ctrl=createSkydive({identity:()=>({owner:'test',epoch:'one'}),available:[],read:()=>null,
    write:()=>{},context:{abort(){}},fallback:async()=>null,retire:()=>{},signal:new AbortController().signal});
  try { assert.equal((await ctrl.call({op:'open'})).issue,'select_model'); }
  finally { ctrl.close(); }
});

test('ordinary switch, new observation, return to original app under same run and goal',async()=>{
  const f=fixture({answer(n,emit){
    if(n===1||n===2)emitTool(emit,{target:n===1?'test.other':app},'switch_app');
    else emit(say('complete'));
  }});
  await f.send('open');
  await f.input('continue both',{navigation:true});
  let state=await f.read(),from=target,run;
  for(const [i,to] of [{app:'test.other',targetId:'t2',pageId:'p2'},{app,targetId:'t3',pageId:'p3'}].entries()){
    assert.equal(state.approval.destination,to.app);
    const commandId=state.approval.commandId;
    assert.equal((await f.send('check',{...from,commandId})).admitted,true);
    assert.equal((await f.send('check',{...from,commandId})).admitted,false);
    const commit={...from,commandId,status:'stopped',arrival:{...to,foreground:to.app}};
    state=await f.send('commit',commit);
    run??=state.runId;
    assert.ok(run);
    assert.equal(state.runId,run);
    assert.equal(state.approval.read,true);
    assert.equal(state.approval.targetId,to.targetId);
    assert.equal((await f.send('check',{...from,commandId})).admitted,false);
    await assert.rejects(f.send('commit',commit));
    await f.send('commit',{...to,commandId:state.approval.commandId,status:'stopped'});
    state=await f.read();
    assert.equal(state.runId,run);
    assert.match(JSON.stringify(f.requests[i+1]),/continue both/);
    from=to;
  }
  assert.equal(state.caption.text,'complete');
  assert.equal(new Set(f.epochs).size,1);
  assert.deepEqual(f.steps,[]);
  assert.equal(f.sessions.length,2);
  assert.equal(f.requests[0].tools.some(t=>t.name==='browser'),false);
  assert.ok(f.requests[0].tools.some(t=>t.name==='switch_app'));
  f.close();
});

test('ordinary absent capability, rejected, stale and unproven switches never read destination',async()=>{
  for(const mode of ['disabled','denied','stale','same','wrong']){
    const f=fixture({answer:(_,emit)=>emitTool(emit,{target:'test.other'},'switch_app')});
    await f.send('open');
    await f.input('goal',{navigation:mode!=='disabled'});
    const state=await f.read();
    if(mode==='disabled'){
      assert.equal(state.approval,undefined);
      assert.ok(!f.requests[0].tools.some(t=>t.name==='switch_app'));
    }else{
      const commandId=state.approval.commandId;
      if(mode==='denied')await f.send('deny',{commandId});
      else if(mode==='stale')assert.equal((await f.send('check',{commandId,pageId:'changed'})).admitted,false);
      else{
        await f.send('check',{commandId});
        const arrival={app:'test.other',foreground:'test.other',targetId:target.targetId,pageId:'new'};
        if(mode==='wrong'){arrival.foreground='other.package';arrival.targetId='new';}
        assert.equal((await f.send('commit',{commandId,status:'stopped',arrival})).phase,'takeover');
      }
    }
    assert.equal(f.sessions.length,0);
    f.close();
  }
});

test('foreground change retires the previous approval and requires a new observation',async()=>{
  const f=fixture({answer:(_,emit)=>emitTool(emit)});
  const start=await f.send('open');
  await f.input('first',{navigation:true});
  const old=(await f.read()).approval;
  assert.ok(old);
  const to={navigation:true,targetId:'new:2',app:'test.other',pageId:'p2'};
  const next=await f.send('foreground',to);
  assert.equal(next.sessionId,start.sessionId);
  assert.equal(next.approval,undefined);
  assert.equal((await f.send('check',{...to,commandId:old.commandId})).admitted,false);
  await assert.rejects(f.send('foreground',{...target,navigation:true}));
  const again=await f.input('second',to);
  assert.equal(again.approval.read,true);
  assert.equal(again.approval.targetId,to.targetId);
  assert.equal(f.sessions.length,0);
  f.close();
});

test('return from a blocked app while idle never starts work or closes the overlay',async()=>{
  const f=fixture();
  const start=await f.send('open');
  await f.send('pause',{status:'stopped'});
  const to={...target,navigation:true,targetId:'fresh',pageId:'returned'};
  await f.send('foreground',to);
  const resumed=await f.send('resume',{...to,order:1});
  assert.equal(resumed.sessionId,start.sessionId);
  assert.equal(resumed.phase,'ready');
  assert.equal(f.requests.length,0);
  assert.equal(f.sessions.length,0);
  f.close();
});

test('a paused task waits for explicit resume and a new observation on return',async()=>{
  const f=fixture({answer:(n,emit)=>n===1?emitTool(emit,{...plan,steps:plan.steps.slice(0,1)}):emit(say('ready'))});
  await f.send('open');await f.input('first',{navigation:true});await f.read();await f.commit();await tick();
  assert.equal((await f.read()).taskState,'running');
  const paused=await f.send('pause',{status:'stopped'});
  const to={...target,navigation:true,targetId:'return:2',pageId:'fresh'};
  const next=await f.send('foreground',to);
  assert.equal(next.phase,'paused');
  assert.equal(next.approval,undefined);
  const result=await f.send('resume',{...to,order:2});
  assert.equal(result.runId,paused.runId);
  assert.equal(result.approval.read,true);
  assert.equal(result.approval.targetId,to.targetId);
  assert.equal(f.sessions.length,1);
  f.close();
});

test('terminal reply isolates the next task, including a fresh planner namespace and grant',async()=>{
  const f=fixture({answer:(n,emit)=>n===2?emit(say('first-result')):emitTool(emit)});
  assert.equal((await f.send('open')).taskState,'idle');
  await f.input('private-first-goal');
  const first=await f.read();
  assert.equal(first.taskState,'approval');
  await f.commit();
  const done=await f.read();
  assert.equal(done.taskState,'completed');
  assert.equal(done.completed,2);
  await f.send('pause',{status:'stopped'});
  const idle=await f.send('resume',{order:2});
  assert.equal(idle.approval,undefined);
  assert.equal(f.requests.length,2);
  await f.send('input',{order:3,text:'new-work'});
  const next=await f.read();
  assert.equal(next.completed,0);
  assert.notEqual(next.approval.nextRunId,done.runId);
  assert.notEqual(next.approval.requestId,first.approval.requestId);
  assert.notEqual(f.epochs.at(-1),f.epochs[0]);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)),/private-first-goal|first-result|mbot_phone_frame/);
  assert.equal((await f.send('check',{commandId:first.approval.commandId})).admitted,false);
  assert.deepEqual(f.steps,[1,2]);
  f.close();
});

test('editing hint revokes only, A-B-A needs fresh proof and exactly one v2 admission',async()=>{
  const f=fixture({answer:(_,emit)=>emitTool(emit)});
  const start=await f.send('open');
  const a={protocol:2,navigation:true};
  const b={...a,app:'test.other',targetId:'b:2',pageId:'b2'};
  const back={...a,targetId:'a:3',pageId:'a3'};
  await f.input('first',a);
  const old=(await f.read()).approval;
  const hint=await f.send('foreground',{...b,invalidateOnly:true,app:'',pageId:''});
  assert.equal(hint.approval,undefined);
  assert.equal((await f.input('no-proof',b)).rejection,'target_required');
  await f.send('foreground',{...b,beforeInput:true});
  await f.send('foreground',{...back,beforeInput:true});
  assert.equal((await f.input('retired',a)).rejection,'target_required');
  const accepted=await f.input('fresh',{...back,commandId:'draft'});
  assert.equal(accepted.accepted,true);
  assert.equal(accepted.commandId,'draft');
  assert.equal(accepted.sessionId,start.sessionId);
  assert.equal(accepted.approval.read,true);
  assert.equal(accepted.approval.pageId,'a3');
  assert.equal((await f.input('duplicate',{...back,commandId:'draft'})).accepted,false);
  assert.equal((await f.send('commit',{...back,commandId:old.commandId,status:'stopped'})).accepted,false);
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.sessions,[]);
  f.close();
});

test('unknown step survives background, return, repeated resume and fresh input',async()=>{
  const gate=Promise.withResolvers();
  const f=fixture({answer:(_,emit)=>emitTool(emit),step:async n=>{if(n===2)await gate.promise;}});
  await f.send('open');await f.input();await f.read();await f.commit();await tick();
  await f.send('pause',{status:'stopped'});
  gate.resolve();
  const paused=await f.read();
  assert.equal(paused.taskState,'unknown');
  assert.equal(paused.completed,1);
  assert.equal(paused.unknown,2);
  const back={protocol:2,navigation:true,targetId:'return:3',pageId:'new'};
  await f.send('foreground',back);
  for(const order of [2,3,4]){
    const r=await f.send(order===4?'input':'resume',{...back,order,text:'new'});
    assert.equal(r.rejection,'phone_outcome_unknown');
    assert.equal(r.unknown,2);
    assert.equal(r.approval,undefined);
  }
  assert.deepEqual(f.steps,[1,2]);
  assert.equal(f.requests.length,1);
  f.close();
});

test('completed task never requests observation on a fresh target after explicit resume',async()=>{
  const f=fixture({answer:(n,emit)=>n===1?emitTool(emit):emit(say('ready'))});
  await f.send('open');await f.input('first',{navigation:true});await f.read();await f.commit();await tick();
  assert.equal((await f.read()).taskState,'completed');
  const paused=await f.send('pause',{status:'stopped'});
  const to={...target,navigation:true,targetId:'return:2',pageId:'fresh'};
  const next=await f.send('foreground',to);
  assert.equal(next.phase,'paused');
  assert.equal(next.approval,undefined);
  const result=await f.send('resume',{...to,order:2});
  assert.equal(result.runId,paused.runId);
  assert.equal(result.taskState,'idle');
  assert.equal(result.approval,undefined);
  assert.equal(f.sessions.length,1);
  assert.equal(f.requests.length,2);
  f.close();
});

test('explicit done retires the previous goal even after an unverified batch',async()=>{
  const f=fixture({answer:(n,emit)=>n===1?emitTool(emit,{...plan,steps:plan.steps.slice(0,1)}):
    emitTool(emit,{op:'done'},'control')});
  await f.send('open');await f.input();await f.read();await f.commit();
  const done=await f.read();
  assert.equal(done.taskState,'completed');
  const switched=await f.send('foreground',{navigation:true,app:'test.other',targetId:'new',pageId:'fresh'});
  assert.equal(switched.approval,undefined);
  assert.equal(f.requests.length,2);
  assert.deepEqual(f.steps,[1]);
  f.close();
});
