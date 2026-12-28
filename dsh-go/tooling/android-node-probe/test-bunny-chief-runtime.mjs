// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {wakeRuntime} from './bunny-wake-runtime.mjs';
import {createChief} from './bunny-chief.mjs';
import {verdictNotices} from './bunny-chief-verdict.mjs';
import {borrowHandoff,handoffFiles,openHandoff,mainHelpers} from './bunny-evidence.mjs';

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
  let receipt;
  const start=()=>createChief({tasks,check(){},inScope:id=>id==='a',
    review:async()=>({current:()=>true,reportKey:'k',revision,verdict,reviewer:['p','m'],gate:verdict?(receipt===revision?'claimed':'unread'):null,claim(){receipt=revision;return {claimed:true};},requestReview:async()=>{revision='2';verdict='pass';}})});
  const chief=start();
  assert.doesNotMatch(JSON.stringify(await chief.state()),/private|foreign/);
  const create='assignment_create',claim='assignment_claim_verdict',close='assignment_summary';
  const grant=(action,p)=>({action,allow:true,source:{kind:"main"},targetVersion:p.body.version});
  const review={prompt:'check',review_of:'a',report_key:'k'};
  assert.equal((await chief.invoke(create,{...review,report_key:'bad'})).ok,false);
  const proposal=await chief.invoke(create,review);
  assert.equal((await chief.invoke(create,proposal.body,grant(create,proposal))).ok,true);
  revision='a'.repeat(64);
  assert.match(verdictNotices(await chief.state()),/<verdict-notice task="a"/);
  const args={sessionId:'a',summary:'verified'};
  assert.equal((await chief.invoke(close,args)).next,claim);
  assert.equal((await chief.invoke(claim,{session_id:'foreign'})).ok,false);
  assert.equal((await chief.invoke(claim,{session_id:'a'})).claimed,true);
  assert.equal(accepted,0);
  assert.doesNotMatch(verdictNotices(await start().state()),/<verdict-notice/);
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

import {coordinate} from './bunny-actions.mjs';
import {validatePermissionCard} from './bunny-permissions.mjs';

test('approved helper evidence is offline, has no continuation handle and requires a fresh card after edits',async()=>{
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
  const row={source:'task:a',version:'1',name:'doc',text:'private evidence'};
  const store={read:()=>row},scope=()=> 'p';
  const chief={handoff(ids,target){
    const ref=handoffFiles(store,scope,'p',ids,target);
    return {version:row.version,names:['doc'],open:()=>openHandoff(store,scope,ref,target)};
  }};
  let calls=0;
  const helpers=mainHelpers({limit:1,model,ctx:{check(){}},web:assert.fail,sessions:{record:assert.fail,recent:()=>[]},
    execute:async({grant})=>{
      calls++;
      assert.equal(grant.web,undefined);
      assert.equal(grant.read({index:0}).text,row.text);
      return 'verified';
    }});
  const params={agent_name:'verifier',prompt:'compare',description:'review',run_in_background:false,fileIds:['x']};
  const run={model,worker:model,id:'main',permissionMode:'bypassPermissions',source:{kind:'main',sessionId:'root'}};
  const invoke=r=>coordinate(r,{input:[{role:'user',content:'review evidence'}],chief,helpers,check(){},
    client:{stream({onEvent}){
      const delta=r.permission?{content:'done'}:{tool_calls:[{id:'tool',function:{name:'task',arguments:JSON.stringify(params)}}]};
      onEvent({choices:[{delta}]});
    }}},()=>{});
  await invoke(run);
  const card=run.ask.permission;
  validatePermissionCard(card);
  assert.equal(card.risk,'high');
  assert.equal(calls,0);
  const permission={...card,allow:true};
  row.version='2';
  await assert.rejects(invoke({...run,ask:null,permission}),/version_conflict/);
  assert.equal(calls,0);
  row.version='1';
  await invoke({...run,ask:null,permission});
  assert.equal(calls,1);
});

test('a model flag cannot reopen a stopped review or close without a user-requested fresh verdict',async()=>{
  let gate='stopped',rechecked=false;
  const chief=createChief({tasks:{getTask:async()=>({sessionId:'a',title:'t',state:'completed',turnId:'r'})},
    inScope:()=>true,check(){},review:async()=>({gate,verdict:gate==='claimed'?'pass':'stopped',
      current:()=>true,revision:'r',rechecked,requestReview(){assert.fail();},reportKey:'report',reviewer:['p','m']})});
  const close=user_asked_recheck=>chief.invoke('assignment_summary',{sessionId:'a',summary:'ok',user_asked_recheck});
  assert.equal((await close(true)).ok,false);
  assert.equal((await chief.invoke('assignment_create',{review_of:'a',prompt:'check'})).ok,false);
  gate='claimed';
  assert.equal((await close(true)).ok,false);
  rechecked=true;
  assert.equal((await close(false)).ok,false);
  assert.ok((await close(true)).body);
});

test('official assignment inputs normalize to one versioned mobile grant and reject mixed targets',async()=>{
  const chief=createChief({tasks:{getTask:async()=>({sessionId:'a',title:'job',state:'completed',turnId:'r'})},
    check(){},inScope:id=>id==='a',review:async()=>({revision:'rev',current:()=>true,reportKey:'key',
      requestReview(){assert.fail();},reviewer:['p','m'],gate:'claimed',verdict:'pass'})});
  const ref={session_id:'a',report_key:'key'};
  const review=review_of=>chief.invoke('assignment_create',{review_of,prompt:'check'});
  assert.deepEqual(await review(ref),await chief.invoke('assignment_create',{review_of:'a',report_key:'key',prompt:'check'}));
  assert.equal((await review({...ref,report_key:'old'})).ok,false);
  assert.equal((await review({...ref,sessionId:'foreign'})).ok,false);
  const item={session_id:'a',summary:'checked'};
  const summarize=items=>chief.invoke('assignment_summary',{items});
  const card=await summarize([item]);
  assert.equal(card.body.sessionId,'a');
  assert.deepEqual(card,await chief.invoke('assignment_summary',{sessionId:'a',summary:'checked'}));
  assert.equal((await summarize([item,item])).ok,false);
  assert.equal((await summarize([{...item,deliverables:['unverified']}])).ok,false);
});

test('delegated handoffs are scoped to one batch, never persisted or passed to another model',async t=>{
  const {createSubagents}=await import('../../runtime/minimax-bot-host/bunny-subagents.mjs');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const scope=()=> 'project',ids=['a','b'];
  const files={read:id=>({name:id,source:'task:origin',version:'1',text:'private '+id})};
  const parent=openHandoff(files,scope,handoffFiles(files,scope,'project',ids,'job'),'job');
  const args={role:'verifier',fileIds:['b']};
  for(const bad of [{fileIds:['a','a']},{fileIds:['c']},{attachmentIds:['other']},{web:true}])
    assert.throws(()=>borrowHandoff({...args,...bad},ids,parent));
  const grant=borrowHandoff(args,ids,parent);
  const model={modelId:'m',providerId:'p'};
  const ctx={sessionId:'job',turnId:'r',model,signal:new AbortController().signal,check(){}};
  const agents=createSubagents({db,execute:async({grant})=>{
    assert.equal(grant.read({index:1}).ok,false);
    const page=grant.read({index:0});
    assert.equal(page.index,0);
    return page.text;
  }});
  const run=m=>agents.forTurn(ctx,1,m,()=>1,{record:assert.fail}).delegate(['check'],grant);
  assert.equal((await run({...model,providerId:'other'})).error,'evidence_model_mismatch');
  const result=await run(model);
  assert.equal(result.results[0].result,'private b');
  assert.doesNotMatch(JSON.stringify(agents.list('job')),/private/);
  grant.release();
  assert.equal(grant.read({index:0}).ok,false);
  assert.equal(parent.read({index:1}).text,'private b');
});

test('repeated requests share a timer, earlier changes and wall clock jumps take precedence',async t=>{
  let wall=100000,elapsed=0,calls=0;
  const timers=t.mock.method(globalThis,'setTimeout');
  const runtime=wakeRuntime({clock:()=>wall,monotonic:()=>elapsed,handlers:{
    clock(){calls++;runtime.request('clock',900000);},
  }});
  t.after(()=>runtime.close());
  for(let i=0;i<100;i++)runtime.request('clock',900000);
  assert.equal(timers.mock.callCount(),1);
  runtime.request('clock',1000);
  assert.equal(timers.mock.callCount(),2);
  elapsed+=1000;wall+=1000;
  await runtime.pulse();
  assert.equal(calls,1);
  const count=timers.mock.callCount();
  for(let i=0;i<120;i++){
    elapsed+=5000;wall+=5000;
    runtime.checkTime();
  }
  assert.equal(timers.mock.callCount(),count);
  for(const jump of [3600000,-7200000]){
    wall+=jump;
    runtime.checkTime();
    await runtime.pulse();
  }
  assert.equal(calls,3);
  await runtime.close();
  wall+=3600000;
  runtime.checkTime();
  await runtime.pulse();
  assert.equal(calls,3);
});

test('clock corrections do not start idle jobs or bypass report delays',async t=>{
  let wall=1,elapsed=0;
  const calls=[];
  const runtime=wakeRuntime({clock:()=>wall,monotonic:()=>elapsed,handlers:{
    clock:()=>calls.push('clock'),reports:()=>calls.push('reports'),
  }});
  t.after(()=>runtime.close());
  wall+=3600000;
  runtime.checkTime();
  await runtime.pulse();
  assert.deepEqual(calls,[]);
  runtime.request('reports',2000);
  runtime.request('clock',900000);
  wall-=3600000;
  runtime.checkTime();
  await runtime.pulse();
  assert.deepEqual(calls,['clock']);
  wall+=2000;elapsed+=2000;
  await runtime.pulse();
  assert.deepEqual(calls,['clock','reports']);
});
