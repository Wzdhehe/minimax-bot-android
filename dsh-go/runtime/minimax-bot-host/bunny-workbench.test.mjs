// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createIndependentReview,createWorkbench,createStreamPool} from './bunny-workbench.mjs';

const flush = () => new Promise(resolve=>setImmediate(resolve));
test('settings validate limits, keep current space and reject stale writes',async()=>{
  const db=new DatabaseSync(':memory:');
  let kicks=0,resets=0;
  const session={listSpaces:async()=>[{name:'A',id:'a'}]};
  const board=createWorkbench({db,session,kick:()=>kicks++,invalidate:()=>resets++});
  await board.change({op:'select',revision:0,id:'a'});
  const config={op:'settings',autoReview:true,revision:1};
  for (const slots of [1,4,1.2,5,'2']) await assert.rejects(board.change({...config,slots}),/invalid/);
  await board.change({...config,slots:0});
  await assert.rejects(board.change({op:'select',revision:1,id:null}),/version_conflict/);
  assert.deepEqual([board.read().selected,kicks,resets],['a',1,1]);
  db.close();
});

function fixture(ask,extra={},rework) {
  const db=new DatabaseSync(':memory:');
  const task={sessionId:'a',turnId:'turn',state:'completed',latestSeq:4,goal:'g',userWords:'request',doneWhen:['criteria']};
  const file={name:'output',id:'x',text:'content',version:'v1'};
  const events={list:()=>({events:[
    {type:'message.user',payload:{text:'new requirement',...extra}},
    {type:'thinking.summary',payload:{text:'hidden'}},
    {type:'tool.finished',payload:{text:'unrelated'}},
    {type:'message.assistant',payload:{turnId:task.turnId,text:'answer'}},
  ]})};
  const review=createIndependentReview({db,ask,rework,getTask:async id=>id==='a'?{...task}:null,files:()=>[file],events});
  return {review,task,file,db,status:()=>review.status(task,[file])};
}
const verdict=JSON.stringify({verdict:'pass',reason:'ok'});
test('review scopes evidence, deduplicates in flight and invalidates on file change',async()=>{
  let captured,count=0;
  const gate=Promise.withResolvers();
  const f=fixture(async(system,input)=>{captured=input;count++;return gate.promise;});
  await Promise.all([f.review.start('a','turn'),f.review.start('a','turn')]);
  assert.equal(count,1);
  assert.equal(f.status().verdict,'checking');
  assert.match(captured,/criteria.*new requirement.*answer.*content/);
  assert.doesNotMatch(captured,/hidden|unrelated/);
  gate.resolve(verdict);
  await flush();
  assert.equal(f.status().verdict,'pass');
  f.file.version='v2';
  assert.equal(f.status(),null);
  f.db.close();
});

test('an old review cannot approve a newer result or a cleared conversation',async()=>{
  const gate=Promise.withResolvers();
  const f=fixture(()=>gate.promise);
  await assert.rejects(f.review.start('a','other'),/version_conflict/);
  await f.review.start('a','turn');
  f.task.turnId='later';
  gate.resolve(verdict);
  await flush();
  assert.equal(f.status(),null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM bunny_reviews').get().n,0);
  f.task.latestSeq=0;
  await assert.rejects(f.review.start('a','later'),/version_conflict/);
  f.db.close();
});

test('partial evidence, malformed answers and errors never produce a pass',async()=>{
  for(const [ask,expected] of [[()=>verdict,'partial'],
    [()=>'{bad','error'],[()=>{throw Error('private diagnostics');},'error'],
    [()=>JSON.stringify({verdict:'pass',reason:''}),'error']]) {
    const f=fixture(ask);
    f.file.text='x'.repeat(1900);
    await f.review.start('a','turn');
    await flush();
    assert.equal(f.status().verdict,expected);
    assert.doesNotMatch(f.status().reason,/private/);
    f.db.close();
  }
});

test('only four native streams run across clients and a waiting abort never opens a channel',async()=>{
  const pool=createStreamPool(), gates=[],started=[];
  const create=()=>pool({stream:async({i})=>{
    started.push(i);
    return (gates[i]=Promise.withResolvers()).promise;
  }});
  const clients=[create(),create()];
  const ctrl=new AbortController();
  const runs=Array.from({length:6},(_,i)=>clients[i%2].stream({i,signal:i===4?ctrl.signal:undefined}));
  await flush();
  assert.deepEqual(started,[0,1,2,3]);
  ctrl.abort();
  await assert.rejects(runs[4],/broker_cancelled/);
  gates[1].resolve();
  await flush();
  assert.deepEqual(started,[0,1,2,3,5]);
  gates.forEach(g=>g.resolve());
  await Promise.allSettled(runs);
});

test('omitted attachments and quotes prevent full approval',async()=>{
  for (const extra of [{file:'notes.pdf'},{quote:{text:'requirements'}}]) {
    const f=fixture(()=>verdict,extra);
    await f.review.start('a','turn');
    await flush();
    assert.equal(f.status().verdict,'partial');
    f.db.close();
  }
});

test('upgrade preserves selection and review choice, resets retired slots and validates child limits',async()=>{
  for(const old of [1,4]){
    const db=new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE bunny_workbench(singleton INTEGER PRIMARY KEY,selected TEXT,slots INTEGER,
      auto_review INTEGER,revision INTEGER); INSERT INTO bunny_workbench VALUES(1,'current',${old},1,7)`);
    const board=createWorkbench({db,session:{listSpaces:async()=>[]},invalidate(){},kick(){}});
    const s=await board.list();
    assert.deepEqual([s.slots,s.childLimit,s.autoReview,s.autoRework,s.selected,s.revision],[2,4,true,false,'current',7]);
    const opts={op:'settings',slots:3,revision:7,autoReview:true,autoRework:true};
    for(const childLimit of [-1,9,1.5,'3'])await assert.rejects(board.change({...opts,childLimit}),/invalid/);
    await board.change({...opts,childLimit:0});
    await board.change({op:'settings',revision:8,slots:0,autoReview:false});
    assert.equal(board.read().child_limit,0);
    assert.equal(board.read().auto_rework,0);
    db.close();
  }
});

test('a new turn supersedes a pending review without waiting for its stale answer',async()=>{
  let release, firstSignal, calls=0;
  const f=fixture(async (_,__,signal)=>{
    if (++calls===1) {
      firstSignal=signal;
      return new Promise(resolve=>{release=resolve});
    }
    return verdict;
  });
  await f.review.start('a','turn',{automatic:true});
  f.task.turnId='next';
  f.task.latestSeq++;
  await f.review.start('a','next',{automatic:true,wait:true});
  assert.equal(calls,2);
  assert.ok(firstSignal.aborted);
  release('{"verdict":"revise","reason":"stale"}');
  await flush();
  assert.equal(f.status().verdict,'pass');
  await f.review.close();
  f.db.close();
});

test('approval revisions change on identical re-review and on file replacement',async()=>{
  const f=fixture(async()=>verdict);
  const stamp=()=>f.review.revision(f.task,[f.file]);
  try {
    await f.review.start('a','turn',{wait:true});
    const first=stamp();
    await f.review.start('a','turn',{wait:true});
    const second=stamp();
    assert.equal(f.status().verdict,'pass');
    assert.notEqual(first,second);
    f.file.version='new';
    assert.notEqual(second,stamp());
  } finally {await f.review.close();f.db.close();}
});

test('claim is durable and binds an exact review, file version and task turn',async t=>{
  const f=fixture(async()=>verdict);
  t.after(()=>f.db.close());
  const items=[f.file],id='a';
  assert.equal(f.review.gate(f.task,items),null);
  await f.review.start(id,'turn',{wait:true});
  const first=f.review.revision(f.task,items);
  assert.equal(f.review.gate(f.task,items),'unread');
  assert.equal(f.review.claim(f.task,first).reason,'ok');
  const restored=createIndependentReview({db:f.db,files:()=>items});
  assert.equal(restored.gate(f.task,items),'claimed');
  assert.equal(restored.claim(f.task,first).outcome,'pass');
  await f.review.start(id,'turn',{wait:true});
  assert.equal(restored.gate(f.task,items),'unread');
  assert.throws(()=>restored.claim(f.task,first),/version_conflict/);
  f.file.version='v2';
  assert.equal(restored.gate(f.task,items),'stale');
  assert.throws(()=>restored.claim(f.task,restored.revision(f.task,items)),/version_conflict/);
  f.task.turnId='new';
  assert.equal(restored.gate(f.task,items),null);
});

test('a long series of steering corrections cannot earn a pass with omitted requirements',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const task={sessionId:'t',turnId:'r',latestSeq:10,state:'completed'};
  const events={list:()=>({events:[...Array.from({length:9},(_,i)=>({type:'message.user',payload:{text:'correction '+i}})),
    {type:'message.assistant',payload:{turnId:'r',text:'answer'}}]})};
  const reviews=createIndependentReview({db,files:()=>[],getTask:()=>task,events,ask:async()=>verdict});
  await reviews.start('t','r',{wait:true});
  assert.equal(reviews.status(task,[]).verdict,'partial');
});

test('focused review refuses changed inputs before billing',async t=>{
  let calls=0;
  const f=fixture(async(system,input)=>{calls++;assert.equal(JSON.parse(input).reviewFocus,'verify pricing');return verdict;});
  t.after(()=>f.db.close());
  const expectedRevision=f.review.revision(f.task,[f.file]);
  const run=()=>f.review.start('a','turn',{wait:true,focus:'verify pricing',expectedRevision});
  f.file.version='v2';
  await assert.rejects(run(),/version_conflict/);
  assert.equal(calls,0);
  f.file.version='v1';
  await run();
  assert.equal(calls,1);
  assert.equal(f.status().verdict,'pass');
  await assert.rejects(run(),/version_conflict/);
});

test('stop invalidates a prior pass, rejects delayed replies and needs an explicit one-use restart',async t=>{
  const delayed=Promise.withResolvers();
  let calls=0,signal;
  const f=fixture(async(_,input,s)=>{signal=s;return ++calls===2?delayed.promise:verdict;});
  t.after(async()=>{await f.review.close();f.db.close();});
  const run=options=>f.review.start('a','turn',options);
  const revision=()=>f.review.revision(f.task,[f.file]);
  await run({wait:true});
  const old=revision();
  f.review.claim(f.task,old);
  await run({});
  const {runId}=f.status();
  assert.throws(()=>f.review.stop('a','wrong',runId),/version_conflict/);
  f.review.stop('a','turn',runId);
  assert(signal.aborted);
  delayed.resolve(verdict);
  await flush();
  assert.equal(f.status().verdict,'stopped');
  assert.throws(()=>f.review.claim(f.task,old),/version_conflict/);
  await run({automatic:true});
  await assert.rejects(run({}),/version_conflict/);
  await assert.rejects(run({restartRun:'wrong'}),/version_conflict/);
  assert.equal(calls,2);
  await Promise.all([run({restartRun:runId,wait:true}),assert.rejects(run({restartRun:runId}),/version_conflict/)]);
  assert.equal(calls,3);
  assert.equal(f.review.rechecked(f.task),true);
  assert.equal(f.review.gate(f.task,[f.file]),'unread');
  assert.notEqual(revision(),old);
  assert.throws(()=>f.review.stop('a','turn',runId),/version_conflict/);
});

test('review restart after process loss cannot revive an old verdict or bill automatically',async t=>{
  const f=fixture(async()=>verdict);
  t.after(()=>f.db.close());
  await f.review.start('a','turn',{wait:true});
  f.db.prepare("UPDATE bunny_review_runs SET state='running'").run();
  let attempts=0;
  const recovered=createIndependentReview({db:f.db,events:{list:()=>({events:[]})},
    files:()=>[f.file],getTask:()=>f.task,ask:async()=>{attempts++;return verdict;}});
  assert.equal(recovered.gate(f.task,[f.file]),'interrupted');
  await recovered.start('a','turn',{automatic:true});
  assert.equal(attempts,0);
  await recovered.start('a','turn',{restartRun:recovered.status(f.task,[f.file]).runId,wait:true});
  assert.equal(attempts,1);
  assert.equal(recovered.gate(f.task,[f.file]),'unread');
});

test('Skydive defaults on and survives reopening independently of space revisions',()=>{
  const db=new DatabaseSync(':memory:');
  const board=createWorkbench({db});
  assert.equal(board.skydive(),true);
  assert.equal(board.skydive(true),true);
  assert.throws(()=>board.skydive('false'),/invalid/);
  assert.equal(createWorkbench({db}).skydive(),true);
  assert.equal(board.skydive(false),false);
  assert.equal(createWorkbench({db}).skydive(),false);
  assert.equal(board.read().revision,0);
  db.close();
});

test('PTC persists independently of Skydive and rejects non-boolean settings',()=>{
  const db=new DatabaseSync(':memory:');
  const board=createWorkbench({db});
  assert.equal(board.ptc(),true);
  assert.equal(board.ptc(false),false);
  board.skydive(true);
  assert.equal(createWorkbench({db}).ptc(),false);
  assert.throws(()=>board.ptc(1),/bunny_space_invalid/);
  assert.equal(board.skydive(),true);
  db.close();
});

test('uncertain prose and malformed followups cannot authorize rework',async()=>{
  for (const [fields,count] of [[{},0],[{followup:'request_sources',extra:true},0],
    [{followup:'yes'},0],[{followup:'request_sources'},1]]) {
    let observed=0;
    const f=fixture(async()=>JSON.stringify({verdict:'uncertain',reason:'引用“缺少证据”，不用补查',...fields}),
      {},async()=>{observed++;});
    await f.review.start('a','turn',{automatic:true,wait:true,allowRework:true,
      missing:(v,code)=>v==='uncertain' && code==='request_sources'});
    assert.equal(observed,count);
    f.db.close();
  }
});
