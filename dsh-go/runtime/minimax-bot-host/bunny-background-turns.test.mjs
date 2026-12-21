// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {backgroundTurns} from './bunny-background-turns.mjs';
import {createChildSessions} from './bunny-child-sessions.mjs';
import {createSubagents} from './bunny-subagents.mjs';
import {mainHelpers} from '../../tooling/android-node-probe/bunny-evidence.mjs';

const model={modelId:'m',providerId:'demo',apiFormat:'openai-completions',contextWindow:64000};
const task={id:'call1',name:'task',params:{agent_name:'explore',prompt:'first',description:'verify',run_in_background:true}};
function setup(t,role,execute) {
  const db=new DatabaseSync(':memory:');
  const owner=new AbortController();
  const ctx={sessionId:'s',turnId:'turn',signal:owner.signal,check:()=>owner.signal.throwIfAborted()};
  let epoch=0;
  const scope=createChildSessions(db,()=>epoch);
  const sessions=scope('s','p',()=>true);
  const helper=mainHelpers({model,limit:1,ctx,sessions,execute,web:assert.fail});
  const children=createSubagents({db,execute}).forTurn(ctx,1,model,()=>1,sessions);
  const bg=backgroundTurns({...ctx,sessions,...(role==='main'?{helpers:helper}:{children})});
  t.after(async()=>{await bg.close();db.close();});
  return {bg,sessions,db,owner,reset(){epoch++;}};
}
for(const role of ['main','task']){
  test(role+' admits one helper, steers once and forks without changing the original handle',async t=>{
    const gate=Promise.withResolvers();
    let calls=0;
    const {bg,db}=setup(t,role,async({steering,history,grant})=>{
      calls++;
      assert.ok(!grant.web && !grant.read);
      await gate.promise;
      if(calls===1) {
        assert.deepEqual(steering.take(),['correction']);
        steering.seal();
        return 'checked';
      }
      assert.match(history[0].content,/correction/);
      assert.equal(history[1].content,'checked');
      return 'new finding';
    });
    const {task_id}=bg.accept(task);
    assert.ok(task_id);
    assert.equal(bg.accept(task).mode,'duplicate');
    assert.equal(bg.accept({...task,id:'extra'}).ok,false);
    const add={name:'task_append',id:'call2',params:{task_id,content:'correction'}};
    assert.equal(bg.accept(add).mode,'steered');
    assert.equal(bg.accept(add).mode,'duplicate');
    assert.equal(bg.query({status:'running'}).tasks.length,1);
    assert.equal((await bg.output({task_id,wait_ms:1})).timed_out,true);
    const reading=bg.output({task_id,wait_ms:60000});
    gate.resolve();
    const page=await reading;
    assert.equal(page.output,'checked');
    assert.equal(page.status,'succeeded');
    assert.equal(page.effective_wait_ms,30000);
    assert.equal(page.wait_ms_clamped,true);
    assert.equal(page.timed_out,false);
    assert.equal(await bg.beforeFinish(),true);
    assert.match(bg.reminder(),/background-task-finished/);
    assert.equal(bg.reminder(),'');
    const fork=bg.accept({...add,id:'next'});
    assert.notEqual(fork.task_id,task_id);
    await bg.beforeFinish();
    assert.equal(calls,2);
    assert.equal((await bg.output({task_id:fork.task_id})).output,'new finding');
    const scope=createChildSessions(db,()=>0);
    assert.equal(scope('s','p',()=>true).output({task_id,offset:0}).output,'checked');
    assert.equal(scope('s','b',()=>true).output({task_id,offset:0}).ok,false);
  });
  test(role+' cancels work and never publishes a late response',async t=>{
    const {bg,sessions}=setup(t,role,({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve('late'))));
    assert.equal(bg.accept({...task,params:{...task.params,fileIds:['private']}}).ok,false);
    assert.equal(bg.accept({...task,params:{...task.params,attachmentIds:['file']}}).ok,false);
    const {task_id}=bg.accept(task);
    assert.equal(bg.stop({task_id:'other'}).ok,false);
    assert.equal(bg.stop({task_id}).ok,true);
    await bg.beforeFinish();
    assert.equal((await bg.output({task_id})).status,'canceled');
    assert.equal(sessions.recent().length,0);
  });
}
test('reset during work prevents both a completion notice and late reads',async t=>{
  const gate=Promise.withResolvers();
  const {bg,reset}=setup(t,'main',async()=>gate.promise);
  const {task_id}=bg.accept(task);
  reset();gate.resolve('old result');
  await bg.beforeFinish();
  assert.equal(bg.reminder(),'');
  assert.equal((await bg.output({task_id})).ok,false);
});

test('old handles steer the current round and repeated reads get scoped progress guidance',async t=>{
  const gate=Promise.withResolvers();
  let runs=0;
  const {bg}=setup(t,'main',async({steering})=>{
    if(++runs===1) return 'original';
    await gate.promise;
    assert.deepEqual(steering.take(),['correct direction']);
    return 'revised';
  });
  const {task_id}=bg.accept(task);
  await bg.beforeFinish();
  const follow={id:'second',name:'task_append',params:{task_id,content:'revise'}};
  const next=bg.accept(follow);
  assert.equal(next.mode,'activated');
  const latest=bg.accept({...follow,id:'third',params:{task_id,content:'correct direction'}});
  assert.equal(latest.mode,'steered');
  assert.equal(latest.task_id,next.task_id);
  const read={task_id:next.task_id};
  assert.equal((await bg.output(read)).hint,undefined);
  assert.equal((await bg.output({task_id})).output,'original');
  assert.match((await bg.output(read)).hint,/30000/);
  gate.resolve();
  const result=await bg.output({...read,wait_ms:40000});
  assert.equal(result.output,'revised');
  assert.equal(result.wait_ms_clamped,true);
  assert.equal(result.effective_wait_ms,30000);
  assert.equal(result.hint,undefined);
  assert.equal(runs,2);
});
