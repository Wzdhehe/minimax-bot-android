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
