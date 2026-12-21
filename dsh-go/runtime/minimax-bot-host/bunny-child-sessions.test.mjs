// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createContextStore} from './bunny-context-store.mjs';
import {createChildSessions} from './bunny-child-sessions.mjs';
import {createSubagents} from './bunny-subagents.mjs';
import {mainHelpers} from '../../tooling/android-node-probe/bunny-evidence.mjs';
import {coordinate} from '../../tooling/android-node-probe/bunny-actions.mjs';

const model={providerId:'demo',modelId:'m',apiFormat:'openai-completions',contextWindow:64000};
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const store=createContextStore({db});
  const scope=createChildSessions(db,store.generation);
  const sessions=scope('main','project',()=>true);
  return {db,store,scope,sessions};
}

test('byte paging, explicit replay, owner and project isolation, deletion and stale writes',async t=>{
  const {db,store,scope,sessions}=fixture(t);
  const text='中🙂'.repeat(4000);
  const {task_id}=sessions.record({role:'explore',prompt:'compare',text});
  assert.ok(task_id);
  for (const other of [scope('task','project',()=>true),scope('main','another',()=>true),scope('main','project',()=>false)]) {
    assert.equal(other.output({task_id}).error,'child_unavailable');
    assert.equal((await other.append({task_id,content:'again'},assert.fail)).error,'child_unavailable');
  }
  assert.equal(sessions.output({task_id,offset:1}).error,'invalid_offset');
  const first=sessions.output({task_id,offset:0});
  assert.ok(first.has_more);
  assert.deepEqual(sessions.output({task_id}),first);
  let combined=first.output;
  const reopened=createChildSessions(db,store.generation)('main','project',()=>true);
  while (combined.length<text.length) {
    const page=reopened.output({task_id});
    assert.ok(page.output);
    combined+=page.output;
  }
  assert.equal(combined,text);
  assert.equal(reopened.output({task_id}).output,'');
  assert.equal(reopened.output({task_id,offset:0}).output,first.output);
  const gate=Promise.withResolvers();
  const args={task_id,content:'price?'};
  const wait=reopened.append(args,()=>gate.promise);
  assert.equal((await reopened.append(args,assert.fail)).error,'child_busy');
  store.invalidateHistory('main',0,true);
  gate.resolve({ok:true});
  assert.equal((await wait).error,'child_unavailable');
  assert.deepEqual(sessions.record({role:'explore',prompt:'late',text:'late'}),{});
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_child_context').get().n,0);
});

test('main helper continues the same investigation after restart and cannot gain web access',async t=>{
  const {sessions,db,store}=fixture(t);
  const ctx={check(){}};
  const args={agent_name:'explore',prompt:'compare phones',description:'include prices'};
  const start=mainHelpers({model,ctx,limit:1,sessions,execute:async()=> 'Phone A costs 42. token=hidden'});
  const {task_id}=await start(args);
  assert.ok(task_id);
  const resumed=createChildSessions(db,store.generation)('main','project',()=>true);
  assert.equal(resumed.recent()[0].task_id,task_id);
  assert.doesNotMatch(JSON.stringify(resumed.recent()),/phones|hidden|42\./);
  let attempts=0;
  const helpers=mainHelpers({model,ctx,limit:1,sessions:resumed,web:assert.fail,
    async execute({history,prompt,grant}) {
      assert.equal(grant.role,'explore');
      assert.ok(!grant.web);
      assert.match(history[0].content,/compare phones/);
      assert.match(history[1].content,/42/);
      assert.doesNotMatch(JSON.stringify(history),/hidden|private parent/);
      assert.match(prompt,/source/);
      attempts++;
      return 'Source A';
    }});
  let next;
  const calls=[['task_append',{task_id,content:'include the source'}],['task_output',{task_id,offset:0}]];
  const requests=[];
  await coordinate({model,worker:model,id:'other'},{
    chief:{},helpers,check(){},input:[{role:'user',content:'private parent'}],
    createTask:assert.fail,client:{stream({onEvent,request}){
      requests.push(request);
      const call=calls.shift();
      if(call?.[0]==='task_output') {
        const receipt=JSON.parse(request.messages.at(-1).content);
        assert.equal(receipt.mode,'activated');
        next=receipt.task_id;
        assert.ok(next && next!==task_id);
        call[1]={task_id:next,offset:0,wait_ms:1000};
      }
      const delta=call?{tool_calls:[{id:'call'+requests.length,index:0,
        function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{content:'done'};
      onEvent({choices:[{delta}]});
    }},
  },()=>{});
  assert.equal(attempts,1);
  assert.ok(JSON.stringify(requests[0]).includes(task_id));
  assert.match(JSON.stringify(requests.at(-1)),/Source A/);
  assert.doesNotMatch(resumed.output({task_id,offset:0}).output,/Source A/);
  assert.equal(resumed.output({task_id:next,offset:0}).output,'Source A');
  assert.equal(resumed.journal.latest(task_id),next);
  for (const name of ['task_output','task_append']) {
    await assert.rejects(coordinate({role:'child',model,grant:{role:'explore'}},{
      helpers,check(){},input:[{role:'user',content:'inject'}],
      client:{stream({onEvent,request}){
        assert.ok(!request.tools.some(tool=>tool.function.name===name));
        onEvent({choices:[{delta:{tool_calls:[{id:'x',index:0,function:{name,arguments:JSON.stringify({task_id})}}]}}]});
      }},
    },()=>{}),/unexpected_action/);
  }
});

test('task helper follows up offline, retains its role, and a cancelled append leaves output intact',async t=>{
  const {db,scope}=fixture(t);
  const sessions=scope('job',null,()=>true);
  const controller=new AbortController();
  const ctx={sessionId:'job',turnId:'one',signal:controller.signal,check:()=>controller.signal.throwIfAborted()};
  const agents=createSubagents({db,execute:async ({history,grant,prompt})=>{
    if (!history) return 'original finding';
    assert.equal(grant.role,'verifier');
    assert.equal(grant.count,0);
    assert.equal(grant.read,undefined);
    assert.match(history[1].content,/original finding/);
    if (prompt==='cancel') controller.abort();
    return 'more';
  }});
  const children=agents.forTurn(ctx,1,model,()=>1,sessions);
  const {task_id}=(await children.delegate(['first'],{role:'verifier',count:1,read:assert.fail})).results[0];
  const append=content=>sessions.append({task_id,content},async (role,prompt,continuation)=>
    (await children.delegate([prompt],{role,count:0},continuation)).results[0]);
  assert.equal((await append('again')).task_id,task_id);
  await assert.rejects(append('cancel'),/abort/i);
  assert.equal(sessions.output({task_id}).output,'original finding\nmore');
  assert.equal(agents.list('job').at(-1).status,'stopped');
});

test('task_output waits only at a running EOF, supports abort, and wakes on append commit',async t=>{
  const {sessions}=fixture(t);
  const {task_id}=sessions.record({role:'explore',prompt:'prices',text:'first'});
  const gate=Promise.withResolvers();
  const run=sessions.append({task_id,content:'sources'},async(role,prompt,continuation)=>{
    await gate.promise;
    return sessions.record({role,prompt,text:'来源🙂',previous:continuation.previous});
  });
  const args={task_id,wait_ms:60000};
  const first=await sessions.output(args);
  assert.equal(first.output,'first');
  assert.equal(first.effective_wait_ms,30000);
  assert.equal(first.wait_ms_clamped,true);
  const timeout=await sessions.output({...args,wait_ms:1});
  assert.equal(timeout.timed_out,true);
  assert.equal(timeout.status,'running');
  const controller=new AbortController();
  const aborted=sessions.output(args,controller.signal);
  controller.abort();
  await assert.rejects(aborted,{name:'AbortError'});
  const page=sessions.output(args);
  const explicit=sessions.output({...args,offset:first.next_offset});
  gate.resolve();
  await run;
  for (const read of [await page,await explicit]) {
    assert.equal(read.timed_out,false);
    assert.equal(read.output,'\n来源🙂');
    assert.equal(read.status,'completed');
  }
  assert.equal((await sessions.output(args)).output,'');
});

test('a waiting read rechecks history deletion before returning',async t=>{
  const {sessions,store}=fixture(t);
  const {task_id}=sessions.record({role:'verifier',prompt:'verify',text:'one'});
  const gate=Promise.withResolvers();
  const run=sessions.append({task_id,content:'more'},()=>gate.promise);
  const page=sessions.output({task_id,offset:3,wait_ms:5000});
  store.invalidateHistory('main',0,true);
  gate.resolve({ok:true});
  await run;
  assert.equal((await page).error,'child_unavailable');
});
test('query scopes metadata across restarts and lists active continuations without exposing text',async t=>{
  const {db,store,scope,sessions}=fixture(t);
  const {task_id}=sessions.record({role:'verifier',prompt:'private prompt',text:'private reply'});
  const child=createChildSessions(db,store.generation)('main','project',()=>true);
  const result=child.query({status:'succeeded'});
  assert.equal(result.tasks[0].task_id,task_id);
  assert.doesNotMatch(JSON.stringify(result),/private/);
  assert.equal(child.query({status:'unknown'}).error,'invalid_request');
  assert.equal(scope('main','other',()=>true).query({task_id}).error,'child_unavailable');
  assert.deepEqual(scope('foreign','project',()=>true).query().tasks,[]);
  assert.equal(scope('main','project',()=>false).query().error,'child_unavailable');
  await child.append({task_id,content:'more'},async()=>{
    assert.equal(child.query({status:'running'}).tasks[0].task_id,task_id);
    return {ok:false};
  });
  assert.deepEqual(child.query({status:'running'}).tasks,[]);
});
