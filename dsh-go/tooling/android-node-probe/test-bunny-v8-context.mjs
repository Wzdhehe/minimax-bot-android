// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {coordinate, payload, planRequest} from './bunny-actions.mjs';
import {createBunnyNotes} from '../../runtime/minimax-bot-host/bunny-notes.mjs';
import {createStreamPool} from '../../runtime/minimax-bot-host/bunny-workbench.mjs';

const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const user={role:'user',content:'next'};
const call={role:'assistant',content:'',toolCall:{id:'same',name:'lookup',args:{}}};
const result={role:'tool',toolCallId:'same',name:'lookup',content:'valid-result'};
for (const apiFormat of ['openai-completions','openai-responses','anthropic-messages','google-generative-ai']) {
  test(apiFormat+' drops unpaired results only on the wire and before budgeting',()=>{
    const target={...model,apiFormat};
    const clean=[user,call,result,user,call,result,user];
    const bad={...result,content:'orphan'.repeat(50000)};
    const input=[bad,user,call,result,bad,user,call,result,{...bad,toolCallId:'unknown'},user];
    const copy=structuredClone(input);
    assert.deepEqual(payload(target,input,[]),payload(target,clean,[]));
    assert.deepEqual(planRequest(target,input,[]),planRequest(target,clean,[]));
    assert.deepEqual(input,copy);
  });
}

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const notes=createBunnyNotes({db});
  const edit=body=>notes.handle({...body,version:notes.context().version});
  edit({op:'toggle',enabled:true});
  edit({op:'save',kind:'memory',key:'format',text:'FixturePreference'});
  const sent=[];
  const start=client=>coordinate({model,role:'assistant'},{
    input:[user],client,notes,check(){},
  },()=>{});
  const answer=({request,onEvent})=>{
    sent.push(JSON.stringify(request).includes('FixturePreference'));
    onEvent({choices:[{delta:{content:'done'}}]});
  };
  return {edit,start,sent,answer};
}

test('a queued main request rechecks memory before opening a native descriptor',async t=>{
  const f=fixture(t);
  const gate=Promise.withResolvers();
  const pool=createStreamPool();
  const blockers=Array.from({length:4},()=>pool({stream:()=>gate.promise}).stream({}));
  const response=f.start(pool({stream:f.answer}));
  await new Promise(resolve=>setImmediate(resolve));
  f.edit({op:'toggle',enabled:false});
  gate.resolve();
  await Promise.all(blockers);
  assert.deepEqual(await response,['done']);
  assert.deepEqual(f.sent,[false]);
});

test('deleting memory during retry backoff never replays the stale prompt',async t=>{
  const f=fixture(t);
  let first=true;
  const response=await f.start({async stream(input){
    if(first){
      first=false;
      assert.match(JSON.stringify(input.request),/FixturePreference/);
      setTimeout(()=>f.edit({op:'delete',kind:'memory',key:'format'}),10);
      throw Object.assign(Error('fixture'),{code:'provider_network'});
    }
    f.answer(input);
  }});
  assert.deepEqual(response,['done']);
  assert.deepEqual(f.sent,[false]);
});

test('rebuilding a revoked prompt does not restore spent retries',async t=>{
  const f=fixture(t);
  const attempts=[];
  await assert.rejects(f.start({async stream({request}){
    attempts.push(JSON.stringify(request).includes('FixturePreference'));
    if(attempts.length===1) f.edit({op:'toggle',enabled:false});
    throw Object.assign(Error('fixture'),{code:'provider_network'});
  }}),{code:'provider_network'});
  assert.deepEqual(attempts,[true,false,false]);
});

test('a second revision race fails closed without sending or replaying actions',async t=>{
  const f=fixture(t);
  let admissions=0;
  await assert.rejects(f.start({queuesStreams:true,async stream(input){
    f.edit({op:'toggle',enabled:++admissions===2});
    input.onAdmitted();
    f.answer(input);
  }}),/version_conflict/);
  assert.equal(admissions,2);
  assert.deepEqual(f.sent,[]);
});

test('unmatched assistant calls keep visible prose but no dangling provider call',()=>{
  const bad={...call,content:'work in progress'};
  const unexpected={...result,name:'other'};
  const history=[user,bad,unexpected,call,user];
  const clean=[user,{role:'assistant',content:bad.content},user];
  assert.deepEqual(payload(model,history,[]),payload(model,clean,[]));
  assert.equal(history[1].toolCall,call.toolCall);
});

test('Google function responses recover a missing name from the adjacent call',()=>{
  const target={...model,apiFormat:'google-generative-ai'};
  const legacy=Object.freeze({role:'tool',toolCallId:'same',content:result.content});
  assert.deepEqual(payload(target,[user,call,legacy],[]),payload(target,[user,call,result],[]));
});
