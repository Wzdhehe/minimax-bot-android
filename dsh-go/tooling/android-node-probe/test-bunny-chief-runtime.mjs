// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {wakeRuntime} from './bunny-wake-runtime.mjs';
import {createChief} from './bunny-chief.mjs';
import {stateBlock,verdictGate} from './bunny-chief-state.mjs';
import {handoffFiles,openHandoff,mainHelpers} from './bunny-evidence.mjs';

test('coalesced background pulses defer to user work, clock deadlines continue, close prevents replay',async()=>{
  let time=0,busy=true;
  const calls=[];
  const runtime=wakeRuntime({clock:()=>time,busy:()=>busy,handlers:{
    clock:()=>calls.push('clock'),peer:()=>calls.push('peer'),reports:()=>calls.push('reports')}});
  for(const name of ['clock','reports','peer','peer']) runtime.request(name);
  await runtime.pulse();
  assert.deepEqual(calls,['clock']);
  busy=false;
  time+=500;await runtime.pulse();
  time+=500;await runtime.pulse();
  await runtime.close();
  runtime.request('peer');await runtime.pulse();
  assert.deepEqual(calls,['clock','peer','reports']);
});

test('review gate ties approval and claim to exact evidence, current project and report',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const task={sessionId:'a',turnId:'turn',state:'completed',title:'private',updatedAtMs:1};
  let revision='1',verdict=null,accepted=0;
  const tasks={listTasks:async()=>[task,{...task,sessionId:'foreign'}],getTask:async()=>task,
    accept:async(id,v,summary,valid)=>{assert(valid());accepted++;}};
  const start=()=>createChief({tasks,gate:verdictGate(db,'owner'),check(){},inScope:id=>id==='a',
    review:async()=>({current:()=>true,reportKey:'k',revision,verdict,start:async()=>{revision='2';verdict='pass';}})});
  const chief=start();
  assert.doesNotMatch(stateBlock(await chief.state()),/private|foreign/);
  const create='assignment_create',claim='assignment_claim_verdict',close='assignment_summary';
  const grant=(action,p)=>({action,allow:true,targetVersion:p.body.version});
  const review={prompt:'check',review_of:{session_id:'a',report_key:'k'}};
  assert.equal((await chief.invoke(create,{...review,review_of:{...review.review_of,report_key:'bad'}})).ok,false);
  const proposal=await chief.invoke(create,review);
  assert.equal((await chief.invoke(create,proposal.body,grant(create,proposal))).ok,true);
  const args={sessionId:'a',summary:'verified'};
  assert.equal((await chief.invoke(close,args)).next,claim);
  assert.equal((await chief.invoke(claim,{session_id:'foreign'})).ok,false);
  assert.equal((await chief.invoke(claim,{session_id:'a'})).claimed,true);
  assert.equal(accepted,0);
  const p=await start().invoke(close,args);
  revision='3';
  assert.equal((await chief.invoke(close,p.body,grant(close,p))).ok,false);
  await chief.invoke(claim,{session_id:'a'});
  const fresh=await chief.invoke(close,args);
  await chief.invoke(close,fresh.body,grant(close,fresh));
  assert.equal(accepted,1);
});

test('offline file handoff revalidates project, recipient, deletion and content per read',()=>{
  const row={source:'task:a',version:'1',name:'doc',text:'evidence'};
  const store={read:id=>{assert.equal(id,'x');return row;}};
  const spaces={a:'p',b:'p',c:'q'},scope=id=>spaces[id];
  const ref=handoffFiles(store,scope,'p',['x'],'b');
  assert.throws(()=>openHandoff(store,scope,ref,'c'));
  const file=openHandoff(store,scope,ref,'b');
  assert.equal(file.read({index:0}).text,'evidence');
  spaces.a='q';
  assert.equal(file.read({index:0}).ok,false);
  spaces.a='p';row.version='2';
  assert.equal(file.read({index:0}).ok,false);
  store.read=()=>{throw Error('deleted')};
  assert.equal(file.read({index:0}).ok,false);
});

test('one concurrent helper can process three calls before its separate total budget',async()=>{
  let live=0,peak=0;
  const helper=mainHelpers({limit:1,maxCalls:3,model:{},ctx:{check(){}},execute:async()=>{
    peak=Math.max(peak,++live);await new Promise(resolve=>setImmediate(resolve));live--;return 'ok';}});
  const call=()=>helper({agent_name:'verifier',prompt:'test',description:'ok'});
  const first=call();
  assert.equal((await call()).error,'child_limit');
  const rows=[await first,await call(),await call(),await call()];
  assert.equal(rows.at(-1).error,'child_budget');
  assert.equal(peak,1);
  assert.deepEqual(rows.map(r=>r.ok),[true,true,true,false]);
});
