// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createChiefWake } from './bunny-chief-wake.mjs';
import { createWorkbench } from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { createChief } from './bunny-chief.mjs';

async function fixture(t) {
  const db=new DatabaseSync(':memory:');
  const board=createWorkbench({db,session:{listSpaces:async()=>[]}});
  db.exec(`CREATE TABLE preview_messages(id TEXT PRIMARY KEY);
    CREATE TABLE bunny_task_reports(report_key TEXT PRIMARY KEY, session_id TEXT, main_session_id TEXT,
      message_id TEXT, delivered_at_ms INTEGER, state TEXT, title TEXT, text TEXT, error TEXT)`);
  const calls=[];
  let time=1000;
  const config={db,main:'main',now:()=>time,scope:id=>id[0],ready:async()=>true,
    assess:async(model,rows)=>{calls.push(rows);return 'assessment';}};
  function start(extra={}) {
    const service=createChiefWake({...config,...extra});
    t.after(()=>service.close());
    return service;
  }
  function deliver(key,state='completed') {
    db.prepare('INSERT INTO preview_messages VALUES(?)').run(key);
    db.prepare("INSERT INTO bunny_task_reports VALUES(?,?,'main',?,NULL,?,'title','report',NULL)").run(key,key,key,state);
    db.prepare('UPDATE bunny_task_reports SET delivered_at_ms=? WHERE report_key=?').run(++time,key);
  }
  async function toggle(autoWake) {
    return board.change({op:'settings',revision:board.read().revision,slots:2,autoReview:false,autoWake});
  }
  return {db,start,calls,deliver,toggle,advance:()=>{time+=61000;}};
}

test('default-on, idle wait, restart, merge by space, exclude stopped and deduplicate',async t=>{
  const {db,start,calls,deliver,toggle}=await fixture(t);
  const busy=start({ready:async()=>null});
  assert.equal((await toggle(false)).autoWake,false);
  deliver('a0');
  await toggle(true);
  deliver('a1'); deliver('b1'); deliver('a2','failed'); deliver('a3','stopped');
  await busy.drain();
  assert.equal(calls.length,0);
  await busy.close();
  const wake=start();
  await Promise.all([wake.drain(),wake.drain()]);
  assert.deepEqual(calls[0].map(r=>r.id),['a1','a2']);
  assert.equal(calls[0][1].state,'failed');
  assert.equal(wake.reply('a2'),'assessment');
  await wake.drain();
  await wake.drain();
  assert.equal(calls.length,2);
  assert.equal(wake.revision(),2);
  db.exec("DELETE FROM preview_messages WHERE id='a1'");
  assert.equal(wake.revision(),1);
  assert.equal(wake.reply('a2'),undefined);
});

test('failed inference is never replayed, disable drops backlog and aborts in-flight work',async t=>{
  const {start,calls,deliver,toggle}=await fixture(t);
  const failed=start({assess:async()=>{throw Error('offline');}});
  await toggle(true);
  deliver('a1');
  await failed.drain();
  await failed.close();
  const wake=start();
  await wake.drain();
  assert.equal(calls.length,0);
  deliver('b1');
  await toggle(false);
  await toggle(true);
  await wake.drain();
  assert.equal(calls.length,0);
  const pending=start({assess:async(_,rows,signal)=>{
    await toggle(false);
    pending.disable();
    assert.equal(signal.aborted,true);
    return 'late';
  }});
  deliver('b2');
  await pending.drain();
  assert.match(wake.reply('a1'),/综合核验中断/);
  assert.equal(pending.revision(),1);
  assert.ok(!pending.reply('b2'));
});

test('limit five per batch and no rate cap across restarts',async t=>{
  const {start,calls,deliver,toggle,advance}=await fixture(t);
  const wake=start();
  await toggle(true);
  for(let i=0;i<26;i++) deliver('a'+i);
  for(let i=0;i<4;i++) await wake.drain();
  assert.deepEqual(calls.map(b=>b.length),[5,5,5,5]);
  await wake.close();
  const next=start();
  await next.drain();
  await next.drain();
  assert.deepEqual(calls.map(b=>b.length),[5,5,5,5,5,1]);
});

test('stop and cancel use distinct versioned scheduler operations and review blocks acceptance',async()=>{
  const calls=[];
  const task={sessionId:'job',state:'running',title:'Title',interruptVersion:'v1'};
  const chief=createChief({tasks:{getTask:async()=>task,
    cancelTask:(id,v)=>calls.push([id,v]),interrupt:arg=>calls.push(arg)},
    inScope:()=>true,review:async()=>'revise',check(){}});
  for(const action of ['assignment_stop','assignment_cancel']) {
    const {body}=await chief.invoke(action,{sessionId:'job'});
    const result=await chief.invoke(action,body,{action,allow:true,targetVersion:'v1'});
    assert.equal(result.ok,true);
  }
  assert.deepEqual(calls,[{sessionId:'job',version:'v1'},['job','v1']]);
  Object.assign(task,{state:'completed',turnId:'t',interruptVersion:null});
  assert.equal((await chief.invoke('assignment_summary',{sessionId:'job',summary:'done'})).error,'version_conflict');
});

import {createChiefMeter, needsReview, reportFiles} from './bunny-chief-policy.mjs';
import {createStreamPool} from '../../runtime/minimax-bot-host/bunny-workbench.mjs';

test('daily counters survive restart, count failed calls and leave manual work available',async()=>{
  const db=new DatabaseSync(':memory:');
  let clock=Date.UTC(2026,11,1,23,59,59);
  const board=createWorkbench({db,session:{listSpaces:async()=>[]}});
  const options={op:'settings',revision:0,slots:2,autoWake:true,autoReview:true,
    autoRework:true,riskOnly:true};
  for (const patch of [{riskOnly:3}])
    await assert.rejects(board.change({...options,...patch}),/bunny_space_invalid/);
  assert.equal((await board.change(options)).riskOnly,true);
  const meter=createChiefMeter(db,board.read,()=>clock);
  const opened=[];
  const client=createStreamPool(meter)({stream:async input=>{
    assert.equal(input.chiefKind,undefined);
    opened.push(input);
    if (input.offline) throw Error('offline');
  }},'main');
  const result=await Promise.allSettled([client.stream({chiefKind:'wake',offline:true}),
    client.stream({chiefKind:'wake'}),client.stream({chiefKind:'autoReview'})]);
  assert.deepEqual(result.map(r=>r.reason?.message),['offline',undefined,undefined]);
  await client.stream({chiefKind:'review'});
  await client.stream({web:{query:'example'}});
  await client.stream({});
  meter.charge('rework');
  meter.charge('rework');
  const restored=createChiefMeter(db,board.read,()=>clock);
  assert.deepEqual(restored.stats(),{main:1,task:0,total:5,compact:0,review:1,autoReview:1,rework:2,wake:2});
  assert.equal(opened.length,6);
  clock+=1000;
  assert.equal(restored.stats().total,0);
  assert.equal(restored.allowed('wake'),true);
  db.close();
});

test('risk review selects consequential work, sensitive tools, errors and incomplete evidence',()=>{
  const task={goal:'Summarize the weather'};
  const plain=[{type:'message.user',payload:{text:'Weather please'}}];
  assert.equal(needsReview(task,plain,[]),false);
  assert.ok(needsReview(task,plain,[{id:'a'}]));
  assert.ok(needsReview({goal:'发布应用',reviewRisk:'consequential'},plain,[]));
  for (const goal of ['不要发布应用','“删除”是什么意思？','do not deploy','不需要 review 吗？']) {
    assert.equal(needsReview({goal},plain,[]),false);
    assert.equal(needsReview({goal,reviewRisk:'routine'},plain,[{id:'file'}]),true);
  }
  for(const e of [{type:'tool.started',payload:{name:'phone_flow'}},{truncated:true},
      {payload:{status:'failed'}},{payload:{permission:{}}}]) assert.ok(needsReview(task,[e],[]));
});

test('silent success keeps cards, but a failed task or an artifact forces a visible assessment',async t=>{
  const {start,deliver,toggle}=await fixture(t);
  const silent=[];
  const wake=start({assess:async()=>'[SILENT]',artifacts:key=>key==='c'?['report.txt']:[],
    onResult:(_,quiet)=>silent.push(quiet)});
  await toggle(true);
  deliver('a'); deliver('b','failed'); deliver('c');
  for(let i=0;i<3;i++) await wake.drain();
  assert.deepEqual(silent,[true,false,false]);
  assert.equal(wake.revision(),2);
  assert.match(wake.reply('b'),/failed/);
  assert.doesNotMatch(wake.reply('c'),/SILENT/);
});

test('deliverable projection rejects other rounds, owners, sessions and deleted files',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bunny_task_reports(report_key,session_id,state,dedupe_key);
    CREATE TABLE bunny_task_events(session_id,seq,round_id,type,payload_json);
    CREATE TABLE preview_files(id,source);
    INSERT INTO bunny_task_reports VALUES('key','one','completed','task:ended:round:r2');
    INSERT INTO preview_files VALUES('a','task:one'),('b','task:two'),('c','task:one');`);
  const add=db.prepare("INSERT INTO bunny_task_events VALUES('one',?,?,'artifact.delivered',?)");
  for (const [i,id] of ['a','b','c','c'].entries()) add.run(i,i?'r2':'r1',JSON.stringify({artifactId:id}));
  const read=reportFiles(db,{filesMeta:ids=>ids});
  assert.deepEqual(read('key','two'),[]);
  assert.deepEqual(read('key','one'),['c']);
  db.exec("DELETE FROM preview_files WHERE id='c'");
  assert.deepEqual(read('key','one'),[]);
  db.close();
});

test('legacy caps cannot block wake, review or rework and explicit opt-out persists',async()=>{
  const db=new DatabaseSync(':memory:');
  const session={listSpaces:async()=>[]};
  const board=createWorkbench({db,session});
  for (const name of ['wake_limit','review_limit','rework_limit'])
    db.exec('ALTER TABLE bunny_workbench ADD COLUMN '+name+' INTEGER NOT NULL DEFAULT 0');
  await board.change({op:'settings',slots:2,revision:0,autoReview:true,autoRework:true});
  const meter=createChiefMeter(db,board.read);
  for (let i=0;i<101;i++) for (const kind of ['wake','autoReview','rework']) meter.charge(kind);
  assert.equal(meter.stats().total,202);
  assert.equal(meter.stats().rework,101);
  await board.change({op:'settings',slots:2,revision:1,autoReview:false,autoWake:false});
  assert.equal((await createWorkbench({db,session}).list()).autoWake,false);
  for (const kind of ['wake','autoReview','rework']) assert.throws(()=>meter.charge(kind),/disabled/);
  db.close();
});

test('approved cron → independent sessions → report to Bunny → one visible summary per run', async t => {
  const {createSchedules}=await import('../../runtime/minimax-bot-host/bunny-schedules.mjs');
  const {prepareCron,commitCron}=await import('./bunny-cron-tools.mjs');
  const {createBunnyTaskReports}=await import('../../runtime/minimax-bot-host/bunny-task-reports.mjs');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE preview_messages(id TEXT PRIMARY KEY)');
  createWorkbench({db,session:{listSpaces:async()=>[]}});
  let now=Date.UTC(2026,0,1), busy=true;
  const runs=[], seen=[], keys=[];
  const reports=createBunnyTaskReports({
    rawDb:db,mainSessionId:'main',now:()=>now,
    postMessage:async ({messageId})=>db.prepare('INSERT INTO preview_messages VALUES(?)').run(messageId),
    readTask:async sessionId=>({task:{sessionId,title:sessionId},
      events:[{type:'message.assistant',payload:{text:'output-'+sessionId}}]}),
    onDelivered:row=>keys.push(row.reportKey),
  });
  const schedules=createSchedules({db,now:()=>now,dispatch:async (prompt,source,signal,run)=>{
    const sessionId='work-'+runs.length;
    runs.push(run);
    schedules.bindSession(run.runId,sessionId);
    await reports.deliver({sessionId,state:'completed',dedupeKey:'round-1'});
    return {sessionId};
  }});
  const start=()=>createChiefWake({db,main:'main',scope:()=>null,cronFor:schedules.runForSession,
    ready:async()=>busy?null:true,assess:async (_,rows)=>{
      seen.push(rows);
      return rows[0].scheduledFor ? 'Bunny summary '+rows[0].id : 'ordinary';
    }});
  const wake=start();
  await reports.deliver({sessionId:'other',state:'completed',dedupeKey:'round-1'});
  for(const title of ['news','weather']){
    const {body}=prepareCron(schedules,'cron_create',
      {kind:'task',cron_name:title,prompt:title,after:'1m',session:{mode:'new'}},
      {timezone:'UTC',now,hasWorker:true});
    commitCron(schedules,{allow:true,action:'cron_create',requestId:title,params:body,targetVersion:null});
  }
  assert.equal(runs.length,0);
  now+=60000;
  await Promise.all([schedules.tick(),schedules.tick()]);
  assert.equal(runs.length,2);
  const context=reports.undelivered(20, row=>
    !(schedules.runForSession(row.taskId) && wake.handles(row.reportKey)));
  assert.deepEqual(context.map(row=>row.taskId),['other']);
  await wake.drain();
  assert.equal(seen.length,0);
  busy=false;
  for(let i=0;i<3;i++) await wake.drain();
  assert.deepEqual(seen.map(rows=>rows.map(r=>r.id)),[['other'],['work-0'],['work-1']]);
  assert.ok(seen[1][0].report.includes('output-work-0'));
  assert.equal(seen[1][0].scheduledFor,now);
  assert.equal(wake.reply(keys[1]),'Bunny summary work-0');
  assert.equal(wake.reply(keys[2]),'Bunny summary work-1');
  await wake.close();
  const restarted=start();
  await restarted.drain();
  assert.equal(seen.length,3);
  assert.equal(restarted.reply(keys[1]),'Bunny summary work-0');
  await restarted.close();
  await schedules.close();
});

test('scheduled completion is not silently dropped on empty, silent or failed summarization',async t=>{
  for(const response of ['', '[SILENT]', null]){
    const f=await fixture(t);
    const wake=f.start({cronFor:()=>({scheduledFor:1000}),assess:async()=>{
      if(response===null)throw Error('unavailable');
      return response;
    }});
    f.deliver('cron');
    await wake.drain();
    assert.match(wake.reply('cron'),/未能生成摘要/);
  }
});

test('restart resumes prepared reports but never repeats ambiguous model execution',async t=>{
  const {db,start,calls,deliver,toggle}=await fixture(t);
  const first=start();
  await toggle(true);
  deliver('a1');deliver('b1');
  await first.close();
  db.exec(`UPDATE bunny_chief_queue SET claimed=1,batch=key;
    INSERT INTO bunny_chief_delivery VALUES('main','report','a1','main','prepared'),
    ('main','report','b1','main','executing')`);
  const second=start();
  await second.drain();
  assert.equal(second.reply('a1'),'assessment');
  assert.match(second.reply('b1'),/综合核验中断/);
  await second.close();
  const third=start();
  await third.drain();
  assert.equal(third.revision(),2);
  assert.deepEqual(calls.map(rows=>rows[0].id),['a1']);
});

test('a pending summary cannot reuse an invalidated review',async()=>{
  let verdict='pass';
  const chief=createChief({tasks:{getTask:async()=>({sessionId:'job',state:'completed',turnId:'r',title:'job'}),
    accept(){throw Error('unexpected close');}},inScope:()=>true,review:async()=>verdict,check(){}});
  const action='assignment_summary';
  const {body}=await chief.invoke(action,{sessionId:'job',summary:'ok'});
  verdict=null;
  assert.equal((await chief.invoke(action,body,{action,allow:true,targetVersion:body.version})).error,'version_conflict');
});

test('usage follows admission day, counts provider maxima once and separates compression estimates',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let clock=Date.UTC(2026,1,1,23,59,59);
  const day=clock;
  const meter=createChiefMeter(db,()=>({}),()=>clock);
  const pool=createStreamPool(meter);
  const seen=[];
  const client=pool({async stream({onEvent}){
    await onEvent({type:'message_start',message:{usage:{input_tokens:40,cache_read_input_tokens:15,output_tokens:1}}});
    clock+=1000;
    await onEvent({type:'message_delta',usage:{output_tokens:10}});
    await onEvent({type:'message_delta',usage:{output_tokens:10}});
    throw Error('disconnected');
  }},'main');
  await assert.rejects(client.stream({chiefKind:'memory',apiFormat:'anthropic-messages',onEvent:e=>seen.push(e)}),/disconnected/);
  assert.equal(seen.length,3);
  assert.equal(meter.stats().tokens,undefined);
  clock=day;
  meter.compacted({turns:5,transcript:900,summary:110});
  meter.compacted({turns:3,transcript:600,summary:130});
  const restored=createChiefMeter(db,()=>({}),()=>clock).stats();
  assert.deepEqual(restored.tokens,{memory:{reported:1,input:55,output:10,cached:15}});
  assert.equal(restored.total,1);
  assert.deepEqual(restored.compaction,{turns:8,transcript:1500,summary:240});
});

test('assignment_claim_verdict reads the current outcome without accepting or bypassing scoped approval',async()=>{
  let gate='unread',allowed=true,accepted=0,claims=0;
  const task={sessionId:'job',title:'job',state:'completed',turnId:'turn',updatedAtMs:3};
  const chief=createChief({tasks:{getTask:async()=>task,accept:()=>{accepted++;}},
    inScope:()=>allowed,check(){},review:async()=>({verdict:'pass',gate,revision:'v1',current:()=>true,
      claim(){claims++;gate='claimed';return {outcome:'pass',reason:'checked'};}})});
  const claim=()=>chief.invoke('assignment_claim_verdict',{session_id:'job'});
  const args={sessionId:'job',summary:'done'};
  const summary=()=>chief.invoke('assignment_summary',args);
  assert.equal((await summary()).error,'ASSIGNMENT_VERDICT_REQUIRED');
  assert.equal((await chief.invoke('session_get',{sessionId:'job'})).verdictState,'unread');
  allowed=false;
  assert.equal((await claim()).ok,false);
  assert.equal(claims,0);
  allowed=true;
  assert.equal((await claim()).reason,'checked');
  assert.equal(accepted,0);
  const {body}=await summary();
  assert.equal(accepted,0);
  const approve=()=>chief.invoke('assignment_summary',body,{action:'assignment_summary',allow:true,targetVersion:body.version});
  gate='stale';
  assert.equal((await approve()).ok,false);
  assert.equal((await claim()).ok,false);
  assert.equal(accepted,0);
  gate='claimed';
  assert.equal((await approve()).ok,true);
  assert.equal(accepted,1);
});

test('review_of binds the exact report, focus, selected reviewer and approval',async()=>{
  let calls=0,reviewer=['native','a'];
  const task={sessionId:'job',state:'completed',title:'job',turnId:'turn'};
  const chief=createChief({tasks:{getTask:async()=>task},inScope:()=>true,check(){},
    review:async()=>({revision:'v1',current:()=>true,gate:'unread',reportKey:'key',reviewer,
      requestReview:async focus=>{assert.equal(focus,'check amount');calls++;}})});
  const action='assignment_create',args={review_of:'job',prompt:'check amount'};
  for(const extra of [{report_key:'stale'},{takes_over:'other'},{depends_on:['other']}]){
    assert.equal((await chief.invoke(action,{...args,...extra})).ok,false);
  }
  const {body}=await chief.invoke(action,args);
  assert.equal(body.report_key,'key');
  const apply=(params=body)=>chief.invoke(action,params,{action,source:{kind:'main'},allow:true,targetVersion:body.version});
  assert.equal((await apply({...body,prompt:'changed'})).ok,false);
  reviewer=['native','b'];
  assert.equal((await apply()).ok,false);
  assert.equal(calls,0);
  reviewer=['native','a'];
  assert.equal((await apply()).next,'assignment_claim_verdict');
  assert.equal(calls,1);
});

test('wake commits only the synthesized evidence with the reply, across restarts',async t=>{
  const {db,start,deliver}=await fixture(t);
  db.exec('CREATE TABLE receipts(key TEXT PRIMARY KEY)');
  const record=keys=>{ for(const key of keys) db.prepare('INSERT INTO receipts VALUES(?)').run(key); };
  const receipts=()=>db.prepare('SELECT key FROM receipts ORDER BY key').all().map(row=>row.key);
  const first=start({markDelivered:record});
  deliver('a1');deliver('b1');deliver('a2');
  await first.drain();
  assert.deepEqual(receipts(),['a1','a2']);
  assert.equal(first.reply('a2'),'assessment');
  await first.close();
  const second=start({markDelivered:keys=>{record(keys);throw Error('write failed');}});
  await second.drain();
  assert.match(second.reply('b1'),/综合核验中断/);
  assert.deepEqual(receipts(),['a1','a2']);
  await second.close();
  const third=start({markDelivered:record,assess:async()=>{throw Error('offline');}});
  deliver('c1');
  await third.drain();
  assert.match(third.reply('c1'),/综合核验中断/);
  assert.deepEqual(receipts(),['a1','a2']);
  assert.equal(third.reply('a2'),'assessment');
});

test('deleting a report during synthesis leaves no delivery receipt or reply',async t=>{
  const {db,start,deliver}=await fixture(t);
  const marked=[];
  const wake=start({markDelivered:keys=>marked.push(...keys),assess:async()=>{
    db.exec("DELETE FROM preview_messages WHERE id='a1'");
    return 'late';
  }});
  deliver('a1');
  await wake.drain();
  assert.deepEqual(marked,[]);
  assert.equal(wake.reply('a1'),undefined);
});

import {reviewBridge} from './bunny-chief-evidence.mjs';
import {createIndependentReview} from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
for(const change of ['file','review']) test('wake leaves the batch unread when synthesis races a '+change,async t=>{
  const {db,start,deliver}=await fixture(t);
  const task={sessionId:'a1',turnId:'turn',state:'completed',latestSeq:3,goal:'compare',userWords:'compare',doneWhen:['source']};
  const file={id:'doc',name:'price.txt',version:'1',text:'100'};
  const files=()=>[file],events={latestSeq:()=>3,list:()=>({events:[
    {type:'message.user',payload:{text:'compare'}},{type:'message.assistant',payload:{turnId:'turn',text:'100'}},
    {type:'task.ended',roundId:'R',payload:{}}]})};
  const reviews=createIndependentReview({db,events,getTask:async()=>task,files,
    ask:async()=>JSON.stringify({verdict:'pass',reason:'100'})});
  await reviews.start('a1','turn',{wait:true});
  const {inspect}=reviewBridge({db,files,reviews,events,query:{getTask:async()=>({task})}});
  const marked=[],seen=[];
  const wake=start({inspect,autonomy:{sequence:()=>3},artifacts:()=>[file.name],markDelivered:k=>marked.push(...k),
    assess:async(model,[row])=>{
      seen.push([row.review.verdict,row.review.stillValid()]);
      if(change==='file'){file.version='2';file.text='200';}
      else await reviews.start('a1','turn',{wait:true});
      seen.push(row.review.stillValid());
      return 'verified price 100';
    }});
  deliver('a1');
  db.exec("ALTER TABLE bunny_task_reports ADD COLUMN dedupe_key TEXT;UPDATE bunny_task_reports SET dedupe_key='task:ended:round:R'");
  await wake.drain();
  await wake.drain();
  assert.deepEqual(seen,[['pass',true],false]);
  assert.match(wake.reply('a1'),/尚无最终结论/);
  assert.doesNotMatch(wake.reply('a1'),/100/);
  assert.deepEqual(marked,[]);
});

test('preview wake schedules a fourth isolated batch after the rolling minute across restart',async t=>{
  const {start,calls,deliver,advance}=await fixture(t);
  const delays=[];
  const options={requestWake:delay=>delays.push(delay)};
  const w=start(options);
  for(const key of ['a','b','c','d']) deliver(key);
  w.schedule();
  assert.equal(delays.at(-1),2000);
  for(let n=0;n<3;n++)await w.drain();
  await w.close();
  const recovered=start(options);
  recovered.schedule();
  assert.equal(delays.at(-1),60000);
  await recovered.drain();
  assert.equal(calls.length,3);
  advance();
  await recovered.drain();
  assert.equal(calls.length,4);
});

test('preview stopped result wakes once without treating stop as failure',async t=>{
  const {start,calls,deliver}=await fixture(t);
  const w=start({requestWake:()=>{}});
  deliver('s','stopped');
  await w.drain();
  assert.equal(calls.length,1);
  assert.equal(calls[0][0].state,'stopped');
});

test('V15 A is busy while B and C finish: one wake, no model before idle or duplicate after restart',async t=>{
  const {start,deliver,calls}=await fixture(t);
  const {wakeRuntime}=await import('./bunny-wake-runtime.mjs');
  let time=0,busy=true;
  const wake=start({scope:()=>null,requestWake:delay=>runtime.request('reports',delay)});
  const runtime=wakeRuntime({clock:()=>time,parkReports:true,busy:()=>busy,handlers:{reports:wake.drain}});
  t.after(()=>runtime.close());
  deliver('B');wake.schedule();
  time=1000;deliver('C','failed');wake.schedule();
  time=1999;await runtime.pulse();
  time=30000;await runtime.pulse();
  assert.equal(calls.length,0);
  busy=false;runtime.resume();await runtime.pulse();
  assert.deepEqual(calls.map(rows=>rows.map(r=>r.id)),[['B','C']]);
  await wake.close();
  await start({requestWake:()=>{}}).drain();
  assert.equal(calls.length,1);
});

test('V15 a newer round supersedes the pending synthesis of the same task',async t=>{
  const {db,start,deliver}=await fixture(t);
  const w=start({requestWake:()=>{},assess:async()=>{
    deliver('a2');
    db.exec("UPDATE bunny_task_reports SET session_id='a1' WHERE report_key='a2'");
    return 'outdated synthesis';
  }});
  deliver('a1');
  await w.drain();
  assert.notEqual(w.reply('a1'),'outdated synthesis');
  assert.equal(db.prepare("SELECT claimed FROM bunny_chief_queue WHERE key='a2'").get().claimed,null);
});

test('V15 report lease fences account switch during synthesis and isolates cold pending owners',async t=>{
  const {reportRecipients}=await import('./bunny-chief-delivery.mjs');
  const {db,start,deliver}=await fixture(t);
  let owner='A',generation='1';
  const recipients=reportRecipients(db,'main',()=>({owner,generation}));
  const assessed=[];
  const config={recipients,requestWake:()=>{},assess:async(_,rows)=>{
    assessed.push(rows.map(r=>r.id));
    if(owner==='A'){owner='B';generation='2';return 'wrong generation';}
    return 'ok';
  }};
  const first=start(config);
  recipients.bind('xA',recipients.snapshot());
  recipients.bind('xB',{owner:'B'});
  deliver('xA');deliver('xB');
  await first.drain();
  assert.notEqual(first.reply('xA'),'wrong generation');
  await first.close();
  const next=start(config);
  await next.drain();
  assert.equal(next.reply('xB'),'ok');
  assert.deepEqual(assessed,[['xA'],['xB']]);
});

test('V15 user starts during assessment; publication waits for idle and repeated drain cannot double-send',async t=>{
  const {idleBarrier}=await import('./bunny-main-steering.mjs');
  const {start,deliver}=await fixture(t);
  let busy=false,admissions=0;
  const barrier=idleBarrier(()=>busy);
  const blocked=Promise.withResolvers();
  const w=start({requestWake:()=>{},waitIdle(signal){
    if(busy)blocked.resolve();
    return barrier.wait(signal);
  },assess:async()=>{admissions++;busy=true;return 'independent';}});
  deliver('b');
  const drain=w.drain();
  await blocked.promise;
  assert.equal(w.reply('b'),null);
  busy=false;barrier.resume();
  await drain;
  assert.equal(w.reply('b'),'independent');
  await w.drain();
  assert.equal(admissions,1);
});

test('V15 late failed assessment defers fallback until idle, restart does not assess again',async t=>{
  const {idleBarrier}=await import('./bunny-main-steering.mjs');
  const {start,deliver,calls}=await fixture(t);
  const blocked=Promise.withResolvers();
  let busy=false;
  const barrier=idleBarrier(()=>busy);
  const w=start({requestWake:()=>{},waitIdle(signal){
    if(busy)blocked.resolve();
    return barrier.wait(signal);
  },assess:async()=>{calls.push(1);busy=true;throw Error('offline');}});
  deliver('c','failed');
  const drain=w.drain();
  await blocked.promise;
  assert.equal(w.reply('c'),null);
  busy=false;barrier.resume();
  await drain;
  assert.match(w.reply('c'),/综合核验中断/);
  await w.close();
  await start({requestWake:()=>{}}).drain();
  assert.equal(calls.length,1);
});
