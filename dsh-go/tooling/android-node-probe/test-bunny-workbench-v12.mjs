// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {progressStore} from './bunny-harness-v2.mjs';
import {taskPlan} from './bunny-plan-v4.mjs';
import {createDeliverableStore} from './bunny-files.mjs';
import {createBunnyTaskEventStore,createBunnyTaskQuery} from '../../runtime/minimax-bot-host/bunny-task-events.mjs';

const todos=['completed','cancelled','in_progress','pending'].map((status,i)=>({status,content:'step '+i,priority:'medium'}));
function project(store,id){
  const row={sessionId:id};
  store.project([row],true);
  return row;
}
test('restart after interruption, TTL migration, closed and superseded writers, explicit clear',t=>{
  const dir=mkdtempSync(join(tmpdir(),'bunny-v12-'));
  let db=new DatabaseSync(join(dir,'app.db'));
  t.after(()=>{db.close();rmSync(dir,{recursive:true});});
  const before=progressStore(db,()=>1);
  const a=before.open('a','first',{},true),b=before.open('b','second',{},true);
  assert.ok(taskPlan(a.continuity).write({todos}).ok);
  assert.ok(taskPlan(b.continuity).write({todos:todos.slice(0,1)}).ok);
  b.close();
  assert.throws(()=>b.continuity.update([]),/stale/);
  db.prepare('INSERT INTO bunny_plan_v4 VALUES(?,?,?)').run('legacy',1,JSON.stringify({todos,pages:[]}));
  db.close();
  db=new DatabaseSync(join(dir,'app.db'));
  const after=progressStore(db,()=>86400000*8);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_plan_v4').get().n,0);
  for(const id of ['a','legacy'])assert.deepEqual(project(after,id),{
    sessionId:id,todos,todoCompleted:1,todoTotal:4,todoCurrent:'step 2'});
  assert.equal(project(after,'b').todoTotal,1);
  assert.deepEqual(project(after,'old').todos,[]);
  const stale=after.open('a','first',{},true);
  assert.deepEqual(stale.continuity.todos,[]);
  const fresh=after.open('a','first',{},true);
  assert.throws(()=>stale.continuity.update([]),/stale/);
  stale.close();
  const plan=taskPlan(fresh.continuity);
  assert.equal(plan.write({todos:[{...todos[0],status:'failed'}]}).ok,false);
  assert.equal(project(after,'a').todoTotal,4);
  assert.equal(plan.write({todos:[]}).ok,true);
  assert.deepEqual(project(after,'a').todos,[]);
  db.exec("UPDATE bunny_todos_v12 SET items='broken'");
  assert.deepEqual(project(after,'b').todos,[]);
});
test('1000 parallel task snapshots use constant read count and omit file contents',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const reads=[];
  const rawDb={transaction:fn=>fn,exec:s=>db.exec(s),prepare(sql){
    const stmt=db.prepare(sql);
    return Object.fromEntries(['all','get','run','iterate'].map(key=>[key,(...args)=>{
      if(key!=='run')reads.push(sql);
      return stmt[key](...args);
    }]));
  }};
  originDb(db);
  const origins=taskOrigins(rawDb,'main');
  const events=createBunnyTaskEventStore({rawDb}),progress=progressStore(rawDb);
  const files=createDeliverableStore({db:rawDb});
  const rows=Array.from({length:1000},(_,i)=>({sessionId:'s'+i,state:['cancelled','stopped','failed','running'][i%4],updatedAtMs:1001-i}));
  for(const r of rows){
    const run={id:r.sessionId,userId:'u'};
    origins.remember(run);
    origins.bind(run,r.sessionId);
    db.prepare("INSERT INTO bunny_assignment_creates VALUES('main',?,?,'complete')").run(r.sessionId,r.sessionId);
    const p=progress.open(r.sessionId,'t',{},true);
    assert.ok(taskPlan(p.continuity).write({todos}).ok);
    p.close();
    events.append(r.sessionId,{type:'message.user',payload:{messageId:'u',text:'test'}});
  }
  db.exec("INSERT INTO preview_files(id,name,folder,mime,size,created_at,updated_at,source,content) VALUES('f','demo','','text/plain',6,1,1,'task:s0','SECRET')");
  const tasks={listTasks:async()=>rows,getTask:async id=>rows.find(r=>r.sessionId===id)};
  const query=createBunnyTaskQuery({tasks,events,mainSessionId:'main',projectWorkbench(rows,full){
    progress.project(rows,full);
    origins.project(rows,full);
  }});
  reads.length=0;
  const start=performance.now();
  const page=await query.listTasks({},all=>all);
  files.projectTaskFiles(page);
  t.diagnostic('1000 projection + files '+(performance.now()-start).toFixed(2)+' ms, SQL reads '+reads.length);
  assert.equal(reads.length,4); // events, Todos, sources, files
  assert.equal(page.length,1000);
  for(const r of page){
    assert.equal(r.originMessageId,'u');
    assert.equal(r.todoTotal,4);
    assert.equal(r.todoCompleted,1);
    assert.equal(r.latestSeq,1);
    assert.equal(r.files.length,r.sessionId==='s0'?1:0);
    assert.ok(!('todos' in r));
  }
  assert.doesNotMatch(JSON.stringify(page),/SECRET/);
  for(const r of rows.slice(0,4)){
    const {task}=await query.getTask({sessionId:r.sessionId});
    assert.equal(task.state,r.state);
    assert.deepEqual(task.todos,todos);
  }
  await assert.rejects(query.getTask({sessionId:'unknown'}),/not_found/);
});

import {resolveTaskRefs,taskRefIds,taskOrigins,taskRefReminder} from './bunny-workbench-v12.mjs';
import {dispatchReceipts,invalidTaskLinks} from './bunny-dispatch-receipts.mjs';
import {createPreviewSendController} from './bunny-preview.mjs';

function originDb(db) {
  db.exec(`CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id TEXT,msg_id TEXT,role TEXT,data_json TEXT,created_at_ms INTEGER);
    CREATE TABLE bunny_assignment_creates(caller_session_id TEXT,request_id TEXT,session_id TEXT,state TEXT);
    INSERT INTO local_runtime_message_rows VALUES
      (1,'main','u','user','{}',1),(2,'main','approval','user','{}',2),
      (3,'other','u','user','{}',3),(4,'main','bot','assistant','{}',4)`);
}
test('deferred dispatch, reused request, repeated approval, crash recovery, deletion and owner isolation',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  originDb(db);
  let api=taskOrigins(db,'main');
  const run={id:'g',userId:'approval',fromAsk:true,dispatchOrigin:'u'};
  api.remember(run);
  api.bind(run,'r1');
  api.remember({id:'bad',userId:'bot'});
  api.bind({id:'bad'},'bot');
  api=taskOrigins(db,'main');
  api.bind({id:'g',autonomous:true},'r2');
  db.exec(`INSERT INTO bunny_assignment_creates VALUES ('main','r1','a','complete'),
    ('main','r2','b','creating'),('other','r1','c','complete'),('main','bot','d','complete')`);
  const rows=['a','b','c','d'].map(sessionId=>({sessionId}));
  const check=()=>{
    api.project(rows,true);
    return rows.map(r=>r.originMessageId);
  };
  assert.deepEqual(check(),['u',null,null,null]);
  db.exec("UPDATE bunny_assignment_creates SET state='complete' WHERE session_id='b'");
  api.remember({id:'g2',userId:'approval'});
  api.bind({id:'g2'},'r1');
  assert.deepEqual(check(),['u','u',null,null]);
  assert.match(rows[1].originHistoryId,/^1\.[0-9a-f]{24}$/);
  db.exec("DELETE FROM local_runtime_message_rows WHERE session_id='main' AND msg_id='u'");
  assert.ok(check().every(id=>id===null));
  assert.ok(rows.every(r=>r.originHistoryId===null));
  api.bind({id:'g2'},'r1');
  assert.ok(check().every(id=>id===null));
});
test('references are metadata only, never authority, project crossing, stale and malformed inputs fail closed',async()=>{
  const scope=new Map([['a','internal'],['b','internal'],['c','other']]);
  const views=['a','b','c','z'].map(sessionId=>({sessionId,title:'<tag>',state:sessionId==='z'?'archived':'running',grant:'SECRET',files:['private']}));
  const refs=[{sessionId:'a'},{sessionId:'b'},{sessionId:'a'}];
  const resolve=(items,project)=>resolveTaskRefs(items,project,{
    tasks:{listTasks:async()=>views},scope:id=>scope.get(id),internalSpace:async()=>'internal',
    progress:{project(){}},titles(){}
  });
  for(const bad of [null,{},[null],[{sessionId:'a',grant:true}],[{sessionId:'a/b'}],Array(9).fill(refs[0])])
    assert.throws(()=>taskRefIds(bad),/invalid/);
  const items=await resolve(refs);
  assert.deepEqual(items.map(i=>i.sessionId),['a','b']);
  assert.doesNotMatch(taskRefReminder(items),/SECRET|private|<tag>/);
  const evidence=dispatchReceipts();
  evidence.observed('session_list',{ok:true,items});
  assert.equal(evidence.claims(['[A](#bunny/task/a) [B](#bunny/task/b)']),false);
  assert.equal(evidence.claims(['[X](bunny://task/missing)']),true);
  assert.equal(evidence.claims(['已派发任务 [A](#bunny/task/a)']),true);
  assert.equal(await invalidTaskLinks(['[A](#bunny/task/a) [B](#bunny/task/b)'],ids=>ids.every(id=>id==='a')),true);
  for(const id of ['c','z','missing'])await assert.rejects(resolve([{sessionId:id}]),/unavailable/);
  await assert.rejects(resolve(refs,'other'),/unavailable/);
  scope.set('b','other');
  await assert.rejects(resolve(refs),/unavailable/);
  views.shift();
  await assert.rejects(resolve([refs[0]]),/unavailable/);
});
test('main send and retry bind IDs every time without changing user text or granting tools',async()=>{
  const runs=[],messages=[];
  let count=0;
  const send=createPreviewSendController({
    selection:()=>({}),permissionMode:()=>'default',quoteOf:q=>q,fileOf:f=>f,
    bindTasks:async refs=>{assert.deepEqual(refs,[{sessionId:'a'}]);if(++count>1)throw Error('task_ref_unavailable');},
    onStart:r=>runs.push(r),onFinish(){},
    submitText:async text=>{messages.push(text);return {completion:Promise.resolve({status:'completed'})};}
  });
  const body={text:'核对原任务',taskRefs:[{sessionId:'a'},{sessionId:'a'}]};
  await send(body);
  await assert.rejects(send(body),/unavailable/);
  await send({text:'普通聊天'});
  assert.deepEqual(messages,[body.text,'普通聊天']);
  assert.equal(runs[0].permission,undefined);
  assert.equal(runs[0].taskRefs.length,1);
  assert.equal(runs[1].taskRefs,undefined);
  assert.equal(count,2);
});

import {createBunnyTaskScheduler} from '../../runtime/minimax-bot-host/bunny-task-scheduler.mjs';
test('1000 cold assignment rows seed once and warm workbench does not write',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let reads=0,writes=0;
  const rawDb={exec:sql=>db.exec(sql),prepare(sql){
    const stmt=db.prepare(sql);
    return {
      get(...args){reads++;return stmt.get(...args);},
      all(...args){reads++;return stmt.all(...args);},
      run(...args){writes++;return stmt.run(...args);}
    };
  }};
  const unused=()=>assert.fail('list must not start or mutate a worker');
  const seed=['completed','cancelled','taken_over',undefined];
  const views=Array.from({length:1000},(_,i)=>({sessionId:'s'+i,assignment:{
    completion:seed[i%4]?{state:seed[i%4]}:undefined,pendingStart:i===3
  }}));
  const scheduler=createBunnyTaskScheduler({mainSessionId:'root',rawDb,
    tasks:{getTask:unused,listTasks:async({callerSessionId})=>{assert.equal(callerSessionId,'root');return views;}},
    repo:{clearPendingStart:unused,close:unused},ingress:{submit:unused,abort:unused,cancelQueued:unused},
    executor:{stage:unused},resolveModel:unused});
  for(const cold of [true,false]){
    reads=writes=0;
    const start=performance.now();
    const rows=await scheduler.listTasks();
    t.diagnostic('scheduler '+(cold?'cold':'warm')+' '+(performance.now()-start).toFixed(2)+' ms, reads '+reads+', writes '+writes);
    assert.equal(rows.length,1000);
    assert.deepEqual(rows.slice(0,4).map(t=>t.state),['completed','cancelled','cancelled','queued']);
    assert.equal(rows.at(-1).state,'stopped');
    assert.equal(writes,cold?1:0);
    assert.ok(reads<5);
  }
});
