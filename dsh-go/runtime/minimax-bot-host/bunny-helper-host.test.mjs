// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {helperHost} from './bunny-helper-host.mjs';
import {createChildSessions} from './bunny-child-sessions.mjs';
import {backgroundTurns} from './bunny-background-turns.mjs';
import {helperControls,mainHelpers} from '../../tooling/android-node-probe/bunny-evidence.mjs';
import {coordinate} from '../../tooling/android-node-probe/bunny-actions.mjs';

const model={providerId:'local',modelId:'demo',apiFormat:'openai-completions',contextWindow:64000};
const task={id:'c1',name:'task',params:{agent_name:'explore',prompt:'check prices',description:'cite',run_in_background:true}};
function setup(t){
  const db=new DatabaseSync(':memory:');
  const controls=helperControls(),gate=Promise.withResolvers(),sent=[],calls=[];
  const state={epoch:0,wake:true,selected:model,signals:[],requests:0};
  const scope=createChildSessions(db,()=>state.epoch);
  const manager=helperHost({
    enabled:()=>true,autoWake:()=>state.wake,request:()=>state.requests++,
    select:async()=>state.selected,
    async summarize(args){calls.push(args);return state.respond?state.respond(args):'checked';},
    async publish(...args){sent.push(args);},
  });
  t.after(async()=>{gate.resolve();await manager.close();db.close();});
  function open(project='p'){
    manager.supersede();
    const sessions=scope('owner',project,()=>true);
    const parent=new AbortController();
    const check=()=>parent.signal.throwIfAborted();
    const common={model,limit:state.limit??1,sessions,controls,async execute({signal,grant,steering,prompt}){
      assert.ok(!grant.web && !grant.read);
      state.signals.push(signal);
      if(prompt.startsWith('fast sibling')) return 'early result';
      await Promise.race([gate.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
      signal.throwIfAborted();
      state.corrections=steering.take();
      steering.seal();
      if(state.fail) throw Error('no result');
      return 'price 42';
    }};
    const host=manager.open({sessions,model,project,create:ctx=>mainHelpers({...common,ctx})});
    const helpers=mainHelpers({...common,host,ctx:{signal:parent.signal,check}});
    const bg=backgroundTurns({sessions,helpers,signal:parent.signal,check});
    return {bg,host,parent,sessions,helpers,check};
  }
  return {state,open,manager,gate,sent,calls};
}
const settle=()=>new Promise(r=>setImmediate(r));
test('real coordinator returns before the leaf, then posts one scoped read-only follow-up',async t=>{
  const {open,manager,gate,state,sent,calls}=setup(t);
  const {helpers,parent,host,check,sessions}=open();
  let step=0;
  const {run_in_background,...args}=task.params;
  const reply=await coordinate({role:'assistant',model,worker:model},{
    helpers,chief:{},input:[{role:'user',content:'private parent'}],signal:parent.signal,check,
    client:{async stream({onEvent}){
      const delta=++step===1?{tool_calls:[{index:0,id:'c1',function:{name:'task',arguments:JSON.stringify(args)}}]}:{content:'checking'};
      onEvent({choices:[{delta}]});
    }},
  },()=>{});
  assert.deepEqual(reply,['checking']);
  host.finish(true);
  parent.abort();
  assert.equal(state.signals[0].aborted,false);
  assert.equal(state.requests,0);
  gate.resolve();await settle();
  assert.equal(state.requests,1);
  await Promise.all([manager.drain(),manager.drain()]);
  assert.equal(calls.length,1);
  assert.doesNotMatch(JSON.stringify(calls),/private parent/);
  assert.equal(calls[0].evidence[0].answer,'price 42');
  assert.deepEqual(sent,[[sessions.recent()[0].task_id,'checked','p']]);
  assert.equal(sessions.journal.list(true).length,0);
});
test('new parent can steer a detached helper without granting another slot or crossing projects',async t=>{
  const {open,gate,state,manager,sent}=setup(t);
  const first=open();
  const {task_id}=first.bg.accept(task);
  await first.bg.close();first.host.finish(true);
  const other=open('q');
  assert.equal(other.bg.query({task_id}).ok,false);
  assert.equal(other.bg.accept(task).ok,false);
  await other.bg.close();other.host.finish(true);
  const next=open();
  assert.equal(next.bg.accept({name:'task_append',id:'next',params:{task_id,content:'include tax'}}).mode,'steered');
  gate.resolve();await settle();
  assert.deepEqual(state.corrections,['include tax']);
  assert.match(next.bg.reminder(),/succeeded/);
  next.bg.acknowledge();
  await next.bg.close();next.host.finish(true);
  await manager.drain();
  assert.equal(sent.length,0);
});
for(const kind of ['history reset','model changed','automatic wake disabled','parent aborted','shutdown','explicit stop','new user during summary','failed summary']){
  test(kind+' prevents stale delivery',async t=>{
    const {open,manager,gate,state,sent,calls}=setup(t);
    const {bg,host,parent,sessions}=open();
    const {task_id}=bg.accept(task);
    if(kind==='explicit stop') assert.equal(bg.stop({task_id}).ok,true);
    if(kind==='parent aborted') parent.abort();
    await bg.close();
    host.finish(kind!=='parent aborted');
    if(kind==='history reset') state.epoch++;
    if(kind==='model changed') state.selected={...model,modelId:'other'};
    if(kind==='automatic wake disabled') state.wake=false;
    if(kind==='shutdown') await manager.close();
    if(kind==='new user during summary') state.respond=()=>{manager.supersede();return 'late';};
    if(kind==='failed summary') state.respond=()=>{throw Error('offline');};
    gate.resolve();await settle();
    await manager.drain();await manager.drain();
    assert.equal(sent.length,0);
    if(state.respond){
      assert.equal(calls.length,1);
      assert.equal(sessions.journal.list(true).length,1);
    }else assert.equal(calls.length,0);
    if(kind==='parent aborted') assert.equal(sessions.output({task_id}).output,'price 42');
  });
}
test('unrelated later input never adopts a prior pending automatic reply',async t=>{
  const {open,gate,state,manager,sent}=setup(t);
  const a=open();
  const {task_id}=a.bg.accept(task);
  await a.bg.close();a.host.finish(true);
  const b=open();
  await b.bg.close();b.host.finish(true);
  gate.resolve();await settle();
  await manager.drain();
  assert.equal(state.requests,0);
  assert.equal(sent.length,0);
  assert.equal(b.sessions.output({task_id}).output,'price 42');
});
test('failed leaf returns an honest local notice without a model retry',async t=>{
  const {open,gate,state,manager,sent,calls}=setup(t);
  const a=open();
  state.fail=true;
  a.bg.accept(task);
  await a.bg.close();a.host.finish(true);
  gate.resolve();await settle();
  await manager.drain();
  assert.equal(calls.length,0);
  assert.match(sent[0][1],/未能完成/);
});
test('disabled automation retains same-turn join and no automatic follow-up',async t=>{
  const {open,gate,state,manager,sent}=setup(t);
  const a=open();
  a.bg.accept(task);
  state.wake=false;
  let finished=false;
  const joined=a.bg.beforeFinish().then(value=>{finished=true;return value;});
  await settle();
  assert.equal(finished,false);
  gate.resolve();
  assert.equal(await joined,true);
  assert.match(a.bg.reminder(),/succeeded/);
  a.bg.acknowledge();
  await a.bg.close();a.host.finish(true);
  await manager.drain();
  assert.equal(sent.length,0);
});
test('a late sibling wakes exactly once with both results from this batch',async t=>{
  const {state,open,gate,manager,calls,sent}=setup(t);
  state.limit=2;
  const a=open();
  assert.ok(a.bg.accept(task).ok);
  assert.ok(a.bg.accept({...task,id:'c2',params:{...task.params,prompt:'fast sibling'}}).ok);
  await settle();
  assert.match(a.bg.reminder(),/succeeded/);
  a.bg.acknowledge();
  await a.bg.close();a.host.finish(true);
  assert.equal(state.requests,0);
  gate.resolve();await settle();await manager.drain();
  assert.equal(state.requests,1);
  assert.equal(sent.length,1);
  assert.deepEqual(calls[0].evidence.map(x=>x.answer),['price 42','early result']);
  assert.equal(calls[0].incomplete,0);
});
