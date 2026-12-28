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
  const events=createBunnyTaskEventStore({rawDb}),progress=progressStore(rawDb);
  const files=createDeliverableStore({db:rawDb});
  const rows=Array.from({length:1000},(_,i)=>({sessionId:'s'+i,state:['cancelled','stopped','failed','running'][i%4],updatedAtMs:1001-i}));
  for(const r of rows){
    const p=progress.open(r.sessionId,'t',{},true);
    assert.ok(taskPlan(p.continuity).write({todos}).ok);
    p.close();
    events.append(r.sessionId,{type:'message.user',payload:{messageId:'u',text:'test'}});
  }
  db.exec("INSERT INTO preview_files(id,name,folder,mime,size,created_at,updated_at,source,content) VALUES('f','demo','','text/plain',6,1,1,'task:s0','SECRET')");
  const tasks={listTasks:async()=>rows,getTask:async id=>rows.find(r=>r.sessionId===id)};
  const query=createBunnyTaskQuery({tasks,events,mainSessionId:'main',projectWorkbench:progress.project});
  reads.length=0;
  const start=performance.now();
  const page=await query.listTasks({},all=>all);
  files.projectTaskFiles(page);
  t.diagnostic('1000 projection + files '+(performance.now()-start).toFixed(2)+' ms, SQL reads '+reads.length);
  assert.equal(reads.length,3);
  assert.equal(page.length,1000);
  for(const r of page){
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
