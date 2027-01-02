// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinate} from './bunny-actions.mjs';
import {runtimeDiagnostics} from './bunny-runtime-diagnostics.mjs';
const send=(args={content:['ok'],end_turn:true})=>['send_to_user',args];
function turn(...steps){
  const diagnostics=runtimeDiagnostics(), saved=[],requests=[], jobs=[];
  const run={model:{providerId:'p',modelId:'m',apiFormat:'anthropic-messages',contextWindow:200000,maxTokens:1000},
    replyThroughSend:true,source:{kind:'main',sessionId:'root'}};
  const start=()=>coordinate(run,{diagnostics,turnId:'private-turn',chief:{},discoveries:new Map(),
    check(){},publish:async parts=>saved.push(...parts),createTask:async a=>jobs.push(a),
    input:[{role:'user',content:'synthetic'}],client:{async stream({request,onEvent}){
      requests.push(request);
      const step=steps.shift();
      if(!step) throw Error('unexpected_step');
      step.forEach(([name,args,bad],index)=>{
        onEvent({type:'content_block_start',index,content_block:{id:'c'+index,type:'tool_use',name,input:{}}});
        const json=JSON.stringify(args);
        for(const part of [json.slice(0,4),json.slice(4)])onEvent({type:'content_block_delta',index:bad?8:index,
          delta:{type:'input_json_delta',partial_json:part}});
        onEvent({type:'content_block_stop',index});
      });
    }}},()=>{});
  return {start,diagnostics,saved,requests,jobs};
}
test('mixed delivery or discovery rejects entire batch before execution and requests a clean step',async()=>{
  for(const first of [send(),['discover_tools',{query:'list'}]]){
    const f=turn([first,['assignment_create',{prompt:'private'}]],[send()]);
    assert.deepEqual(await f.start(),['ok']);
    assert.equal(f.jobs.length+f.saved.length,0);
    assert.equal(f.requests.length,2);
  }
});
test('bad delivery shape is never coerced and correction cannot launch a task',async()=>{
  const bad=send({content:{bad:'private'},end_turn:true});
  const ok=turn([bad],[send()]);
  assert.deepEqual(await ok.start(),['ok']);
  assert.deepEqual(ok.requests[1].tools.map(t=>t.name),['send_to_user']);
  const f=turn([bad],[bad]);
  await assert.rejects(f.start(),/invalid_field/);
  f.diagnostics.failure('assistant','invalid_field','private-turn');
  const rows=f.diagnostics.snapshot().events;
  const last=rows.at(-1);
  assert.equal(last.code,'invalid_field');
  assert.equal(last.field,'content');
  assert.equal(last.reason,'expected_array');
  assert.equal(last.tool,'send_to_user');
  assert.ok(last.turnId && last.turn===rows[0].turn);
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});
test('unknown stream index is not attached to the previous call',async()=>{
  const f=turn([[...send(),true]]);
  await assert.rejects(f.start(),/invalid_action/);
  assert.equal(f.diagnostics.snapshot().failures.at(-1).reason,'unknown_index');
});
test('browser errors distinguish policy refusal from DNS and do not expose the host',()=>{
  const d=runtimeDiagnostics(), t=d.begin({role:'assistant'},'private');
  for(const error of ['page_dns','page_address_blocked','page_tls','page_connect','page_http']){
    t.tool({phase:'finished',sequence:1,name:'browser',status:'failed',result:JSON.stringify({error,url:'private'})});
    assert.equal(d.snapshot().failures.at(-1).code,error);
  }
  assert.doesNotMatch(JSON.stringify(d.snapshot()),/private/);
});

import {subscriptionCatalog,resolveBunnyModel} from '../../runtime/minimax-bot-host/bunny-access.mjs';
test('hot catalog does not mutate launch descriptors or active model snapshots',()=>{
  const selected={providerId:'bunny-subscription',modelId:'DeepSeek-Flash'};
  const row=Object.freeze({providerId:selected.providerId,name:'Subscription',enabled:false,
    models:[selected.modelId],apiFormat:'anthropic-messages'});
  const descriptor={entryPath:'/runtime/main.mjs',port:8888,pinCommit:'0'.repeat(40),token:'1'.repeat(64),
    catalog:{providers:[row,{...row,providerId:'other',name:'Other'}]}};
  assert.throws(()=>resolveBunnyModel(descriptor,selected));
  const shown=subscriptionCatalog(descriptor,true);
  const active=resolveBunnyModel(shown,selected);
  assert.equal(row.enabled,false);
  assert.throws(()=>resolveBunnyModel(shown,{...selected,providerId:'other'}));
  const hidden=subscriptionCatalog(shown,false);
  assert.throws(()=>resolveBunnyModel(hidden,selected));
  assert.equal(active.modelId,selected.modelId);
  assert.throws(()=>subscriptionCatalog(descriptor,'true'));
});
test('official single string is one bubble and must still pass delivery checks',async()=>{
  const f=turn([send({content:'one',end_turn:true})]);
  assert.deepEqual(await f.start(),['one']);
  assert.equal(f.requests.length,1);
  for(const content of ['  ','x'.repeat(12001),'invalid\0']){
    const invalid=send({content,end_turn:true});
    await assert.rejects(turn([invalid],[invalid]).start(),/invalid_field/);
  }
});
test('ask_user rejection records a safe nested field without copying the invalid question',async()=>{
  const f=turn([['ask_user',{steps:[{question:'private',options:[{label:42}]}]}]]);
  await assert.rejects(f.start(),/invalid_field/);
  const trace=f.diagnostics.snapshot();
  const last=trace.failures.at(-1);
  assert.equal(last.tool,'ask_user');
  assert.equal(last.field,'steps[].options[].label');
  assert.doesNotMatch(JSON.stringify(trace),/private/);
});
import {browserResult} from './bunny-browser.mjs';
test('native failure reaches the tool result once, without bypass or a request for more consent',async()=>{
  for(const error of ['page_dns','page_address_blocked']){
    const run={role:'task',browser:true,model:{providerId:'p',modelId:'m'},source:{kind:'task',sessionId:'session1'}};
    let calls=0;
    const client={async stream({onEvent}){calls++;onEvent({web:{browser:true,ok:false,error}});}};
    const result=JSON.parse(await browserResult(run,client,undefined,
      {action:'navigate',input:{url:'https://example.org/docs'}},'approved'));
    assert.equal(result.error,error);
    assert.equal(calls,1);
    assert.ok(result.hint);
  }
});
test('OpenAI identity and function fragments may arrive separately, not conflict',async()=>{
  const execute=(id)=>coordinate({model:{providerId:'p',modelId:'m',apiFormat:'openai-completions',
    contextWindow:200000,maxTokens:1000},replyThroughSend:true,source:{kind:'main',sessionId:'root'}},
    {chief:{},publish:async()=>{},check(){},input:[{role:'user',content:'synthetic'}],client:{async stream({onEvent}){
      for(const call of [{index:0,id:'one',type:'function'},{index:0,id,function:{name:'send_to_user',arguments:'{"content":'}},
          {index:0,function:{arguments:'"ok","end_turn":true}'}}])onEvent({choices:[{delta:{tool_calls:[call]}}]});
    }}},()=>{});
  assert.deepEqual(await execute('one'),['ok']);
  await assert.rejects(execute('other'),/invalid_action/);
});

import {payload} from './bunny-actions.mjs';
test('subscription Flash sends only the selected effort and leaves default unset',()=>{
  for(const role of ['assistant','task']){
    for(const effort of [undefined,'none','low','high','max']){
      const req=payload({providerId:'bunny-subscription',modelId:'DeepSeek-Flash',apiFormat:'anthropic-messages',effort},
        [{role:'user',content:'fixture'}],[],undefined,role);
      assert.equal(req.model,'DeepSeek-Flash');
      assert.deepEqual(req.thinking,effort==='none'?{type:'disabled'}:undefined);
      assert.deepEqual(req.output_config,effort && effort!=='none'?{effort}:undefined);
    }
  }
});
