// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSubagents} from './bunny-subagents.mjs';
import {coordinate} from '../../tooling/android-node-probe/bunny-actions.mjs';

const model={modelId:'m',providerId:'test',apiFormat:'anthropic-messages',contextWindow:64000,effort:'high'};
function fixture(execute) {
  const db=new DatabaseSync(':memory:');
  const agents=createSubagents({db,execute});
  const owner=new AbortController();
  const ctx={sessionId:'a',turnId:'t',signal:owner.signal,check:()=>owner.signal.throwIfAborted(),
    client:{stream:async({onAdmitted})=>onAdmitted()}};
  return {agents,owner,ctx,db};
}

test('reserve concurrent slots atomically; completion and restart release slots',async()=>{
  const {agents,ctx,db}=fixture(async({client,onThinking,onToolCall,prompt})=>{
    await client.stream({});
    onThinking({text:'public summary'});
    onToolCall({sequence:1,name:'run_code',args:{script:'return 3'},status:'completed',result:'3'});
    return prompt+' result';
  });
  assert.equal(agents.forTurn(ctx,0,model),null);
  const parent=agents.forTurn(ctx,2,model);
  const active=parent.delegate(['left','right']);
  assert.equal((await parent.delegate(['extra'])).error,'child_limit');
  assert.equal((await active).ok,true);
  const again=createSubagents({db,execute:async()=> 'next'});
  assert.equal(again.forTurn(ctx,2,model).limit,2);
  const first=again.list('a')[0];
  assert.equal(first.result,'left result');
  assert.equal(first.tools[0].script,'return 3');
  assert.deepEqual(first.summaries,['public summary']);
  assert.equal(again.forTurn({...ctx,turnId:'u'},2,model).limit,2);
  assert.equal((await again.forTurn({...ctx,turnId:'u'},3,model).delegate(['question'])).ok,true);
  db.close();
});

test('one stop is scoped to its task, parent cancellation drains every remaining child',async()=>{
  const {agents,ctx,db,owner}=fixture(async({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  const work=agents.forTurn(ctx,2,model).delegate(['A','B']);
  const [a]=agents.list('a');
  assert.throws(()=>agents.stop({sessionId:'b',id:a.id}),/version_conflict/);
  agents.stop({sessionId:'a',id:a.id});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(agents.list('a').map(r=>r.status),['stopped','queued']);
  owner.abort();
  await assert.rejects(work,/abort/i);
  assert.deepEqual(agents.list('a').map(r=>r.status),['stopped','stopped']);
  db.close();
});

test('a leaf rejects every dispatch route even if passed parent capabilities',async()=>{
  for(const name of ['subagents','background_task','ask_user','deliver_file']){
    let calls=0;
    const dispatch=()=>{calls++};
    await assert.rejects(coordinate({role:'child',model,worker:model},{
      input:[{role:'user',content:'test'}],check(){},signal:new AbortController().signal,
      children:{delegate:dispatch},createTask:dispatch,client:{async stream({onEvent}){
        onEvent({type:'content_block_start',content_block:{type:'tool_use',id:'id',name,input:{}}});
        onEvent({type:'content_block_delta',delta:{type:'input_json_delta',partial_json:'{"prompts":["new"]}'}});
        onEvent({type:'content_block_stop'});
      }},
    },()=>{}),/unexpected_action/);
    assert.equal(calls,0);
  }
});

test('diagnostics do not leak into the task and interrupted work is not replayed',async()=>{
  const {agents,ctx,db}=fixture(async()=>{throw Error('provider diagnostics');});
  await agents.forTurn(ctx,1,model).delegate(['test']);
  assert.equal(agents.list('a')[0].error,'model_failed');
  db.exec("UPDATE bunny_children SET status='running'");
  const next=createSubagents({db,execute:async()=>assert.fail()});
  assert.equal(next.list('a')[0].status,'interrupted');
  db.close();
});

test('restart reclaims only interrupted child slots without inheriting grants and exposes usage',async()=>{
  const {agents,ctx,db}=fixture(async()=> 'old');
  await agents.forTurn(ctx,1,model).delegate(['test']);
  db.exec("UPDATE bunny_children SET status='running'");
  const next=createSubagents({db,execute:async({grant,onUsage})=>{
    assert.equal(grant,undefined);
    onUsage({inputTokens:120,outputTokens:3},80,1);
    return 'fresh';
  }});
  assert.equal(next.list('a')[0].status,'interrupted');
  assert.equal((await next.forTurn({...ctx,turnId:'next'},1,model).delegate(['fresh'])).ok,true);
  assert.deepEqual(next.list('a')[1].usage,{calls:1,input:120,output:3,cached:80,retries:1});
  assert.equal(next.forTurn(ctx,1,model).limit,1);
  db.close();
});

test('parent gets the verdict beyond UI preview, with redaction before truncation',async t=>{
  for(const length of [4100,40000]){
    const {agents,ctx,db}=fixture(async()=> 'x'.repeat(length)+' token=PRIVATE\nVERDICT');
    t.after(()=>db.close());
    const batch=await agents.forTurn(ctx,1,model).delegate(['check']);
    const [answer]=batch.results;
    assert.match(answer.result,/VERDICT$/);
    assert.doesNotMatch(answer.result,/PRIVATE/);
    assert.equal(answer.truncated,length>32768);
    assert.equal(agents.list('a')[0].result.length,4000);
    assert.equal(agents.list('a')[0].truncated,true);
  }
});

test('new work observes lower concurrency and a disabled child setting immediately',async t=>{
  const {agents,ctx,db}=fixture(async()=> 'done');
  t.after(()=>db.close());
  let limit=3;
  const parent=agents.forTurn(ctx,limit,model,()=>limit);
  limit=1;
  assert.equal((await parent.delegate(['x','y'])).error,'child_limit');
  for(let i=0;i<5;i++)assert.equal((await parent.delegate(['z'])).ok,true);
  limit=0;
  assert.equal((await parent.delegate(['z'])).error,'child_limit');
});

test('current attachment checks cannot transfer to a different model or leave child content for reuse',async()=>{
  const {agents,ctx,db}=fixture(async({onThinking,onToolCall})=>{
    onThinking({text:'private'});
    onToolCall({sequence:1,name:'run_code',args:{script:'private'},result:'private'});
    return 'private result';
  });
  ctx.model=model;
  const evidence={ephemeral:true,count:1,role:'verifier'};
  const wrong=agents.forTurn(ctx,1,{...model,modelId:'other'});
  assert.equal((await wrong.delegate(['check'],evidence)).error,'evidence_model_mismatch');
  const parent=agents.forTurn(ctx,1,model,()=>1,{record:()=>assert.fail('saved evidence')});
  const result=await parent.delegate(['private prompt'],evidence);
  assert.equal(result.results[0].result,'private result');
  assert.doesNotMatch(JSON.stringify(agents.list('a')),/private/);
  db.close();
});
