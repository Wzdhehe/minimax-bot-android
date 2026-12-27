// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinate} from './bunny-actions.mjs';
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const text=content=>({content});
const tool=(name,args,id='id')=>({tool_calls:[{id,function:{name,arguments:JSON.stringify(args)}}]});
const send=(part,end_turn=true,id)=>tool('send_to_user',{...(part?{content:[part]}:{}),end_turn},id);
function fixture(...script) {
  const saved=[], requests=[], jobs=[];
  const run={model,worker:model,replyThroughSend:true,source:{kind:'main',sessionId:'root'}};
  const start=()=>coordinate(run,{
    check(){},chief:{},publish:async parts=>saved.push(...parts),
    input:[{role:'user',content:'compare phones'}],
    async createTask(a){jobs.push(a);return {status:'accepted',sessionId:'mvs_1'};},
    client:{async stream({request,onEvent}){
      requests.push(request);
      const step=script.shift();
      if(!step)throw Error('unexpected_step');
      for(const delta of [step].flat())onEvent({choices:[{delta}]});
    }},
  },()=>{});
  return {start,saved,requests,jobs};
}
test('one final bubble and no assistant preamble',async()=>{
  const f=fixture([text('private'),send('answer')]);
  assert.deepEqual(await f.start(),['answer']);
  assert.equal(f.requests.length,1);
});
test('one hidden follow-up, then explicit missing reply',async()=>{
  const f=fixture(text('private'),send('visible'));
  assert.deepEqual(await f.start(),['visible']);
  assert.match(JSON.stringify(f.requests[1]),/private/);
  for(const initial of [text('private'),send(null)]) {
    const bad=fixture(initial,text('private again'));
    await assert.rejects(bad.start(),/bunny_empty_reply/);
    assert.equal(bad.requests.length,2);
  }
});
test('tool preamble retry happens before dispatch and only once',async()=>{
  const mixed=[text('private'),tool('assignment_create',{prompt:'compare phones'})];
  const f=fixture(mixed,mixed,send('done'));
  assert.doesNotMatch((await f.start()).join(''),/private/);
  assert.equal(f.jobs.length,1);
  assert.equal(f.requests.length,3);
});
test('acknowledged progress survives new call ids, repeated final and disconnect',async()=>{
  const f=fixture(send('working',false),send('working',false,'two'),send('working',true,'three'));
  assert.deepEqual(await f.start(),[]);
  assert.deepEqual(f.saved,['working']);
  const g=fixture(send('working',false),send(null));
  assert.deepEqual(await g.start(),[]);
  const h=fixture(send('working',false));
  await assert.rejects(h.start());
  assert.deepEqual(h.saved,['working']);
});

import {DatabaseSync} from 'node:sqlite';
import {taskInputOrigin} from './bunny-chief-wake.mjs';
import {runtimeDiagnostics} from './bunny-runtime-diagnostics.mjs';
test('local append remains local through approval and restart, not next assignment',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE bunny_task_inputs(input_id INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,state TEXT,updated_at_ms INTEGER)');
    const origin=taskInputOrigin(db);
    db.exec("INSERT INTO bunny_task_inputs VALUES(1,'a','append','pending',1)");
    origin.mark('a');
    const report={sessionId:'a',createdAtMs:4};
    assert.equal(origin.local(report),false);
    db.exec("UPDATE bunny_task_inputs SET state='done'; INSERT INTO bunny_task_inputs VALUES(2,'a','permission','done',2),(3,'b','append','done',3)");
    assert.equal(taskInputOrigin(db).local(report),true);
    assert.equal(origin.local({...report,sessionId:'b'}),false);
    db.exec("INSERT INTO bunny_task_inputs VALUES(4,'a','append','failed',5)");
    assert.equal(origin.local(report),true);
    assert.equal(origin.local({...report,createdAtMs:6}),false);
  } finally { db.close(); }
});
test('approval trace correlates queue, tool, model and result with no request payload',()=>{
  const d=runtimeDiagnostics(()=>150);
  const requestId='private-identifier';
  d.decision('task',requestId,'allowed');
  const t=d.begin({role:'task',permission:{requestId,action:'browser',allow:true,claimedAt:100}});
  t.tool({name:'browser',phase:'started',sequence:1,args:'private-url'});
  t.tool({name:'browser',phase:'finished',sequence:1,status:'completed'});
  t.model().retry(Error('private-body'));
  t.finish('failed',Error('private-key'));
  const rows=d.snapshot().events;
  assert.ok(rows.some(r=>r.queueMs===50));
  assert.ok(rows.every(r=>r.approval===d.ticket(requestId)));
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});

for (const role of ['assistant','task']) {
  test(role+' rechecks claim at execution boundary before model and tool',async()=>{
    const outcomes=[];
    const run={role,model,permission:{requestId:'p',allow:true,action:'browser',params:{}}};
    const work=coordinate(run,{
      check(){},checkClaim:()=>false,input:[{role:'user',content:'allow'}],
      onPermissionOutcome:(...args)=>outcomes.push(args),
      client:{stream(){assert.fail('no model or tool after expiry');}},
    },()=>{});
    if (role==='task') await assert.rejects(work,/permission_expired/);
    else assert.match((await work).join(''),/超时未执行/);
    assert.deepEqual(outcomes,[['p','queue_expired',null]]);
  });
}
test('repair step cannot repeat a write or convert preface into dispatch',async()=>{
  const f=fixture(text('draft'),tool('assignment_create',{prompt:'compare phones'}));
  await assert.rejects(f.start(),/bunny_empty_reply/);
  assert.equal(f.jobs.length,0);
});
test('prior turn progress never satisfies another delivered input',async()=>{
  const first=fixture(send('working',false),send(null));
  await first.start();
  const second=fixture(send(null),send(null));
  await assert.rejects(second.start(),/bunny_empty_reply/);
  assert.deepEqual(second.saved,[]);
});
test('repair unsupported assertion without discarding unrelated verified findings',async()=>{
  const f=fixture(send('Dispatched — task mvs_fake'),send('A is less expensive. No background work confirmed.'));
  assert.deepEqual(await f.start(),['A is less expensive. No background work confirmed.']);
  assert.equal(f.jobs.length,0);
});
test('partially repeated progress is committed once',async()=>{
  const f=fixture(send('progress',false),tool('send_to_user',{content:['progress','answer'],end_turn:true}));
  assert.deepEqual(await f.start(),['answer']);
  assert.deepEqual(f.saved,['progress']);
});
