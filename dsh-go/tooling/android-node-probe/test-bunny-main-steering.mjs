// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mainSteering,idleBarrier} from './bunny-main-steering.mjs';

function setup(t){
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE local_runtime_message_rows(session_id TEXT,msg_id TEXT)');
  t.after(()=>db.close());
  const run={id:'r',userId:'m'},account={owner:'local',generation:'one'};
  const open=()=>mainSteering({db,current:()=>run,session:'s',binding:()=>({...account}),settle:async()=>{}});
  const api=open();
  const port=run.mainSteering=api.open(run);
  const send=(n,extra={})=>api.submit({text:'text'+n,steer:{id:'r',sessionId:'s',requestId:'request-'+n},...extra});
  return {port,run,send,api,account,open};
}

test('three corrections during uncommitted generation coalesce even when transport ignores cancellation',async t=>{
  const {port,send,api}=setup(t);
  const gate=Promise.withResolvers();
  let cancelled=0;
  const first=port.generate(null,signal=>{
    signal.addEventListener('abort',()=>cancelled++);
    return gate.promise;
  });
  for(let n=1;n<=3;n++)assert(send(n).accepted);
  gate.resolve('stale action');
  assert.equal(await first,null);
  assert.equal(cancelled,1);
  assert.deepEqual(await port.take(),['text1','text2','text3']);
  assert(send(2).duplicate);
  assert.deepEqual(await port.take(),[]);
  assert.throws(()=>send(1,{text:'changed'}));
  assert.throws(()=>send(4,{permission:true}));
  const turns=[{userMsgId:'m',userContent:'original',messages:[{role:'user'}]}];
  api.restore('s',turns);
  assert.match(turns[0].messages[0].content,/original.*text1.*text2.*text3/s);
  assert.deepEqual(api.history(['x']).size,0);
});

test('withdraw before pickup only, hand off at finish, reject cross-account and expired run',async t=>{
  const {port,api,send,account}=setup(t);
  const withdraw=n=>api.submit({steer:{id:'r',sessionId:'s',requestId:'request-'+n,withdraw:true}});
  send(1);withdraw(1);
  assert.deepEqual(await port.take(),[]);
  send(2);await port.take();
  assert.throws(()=>withdraw(2));
  send(3);
  const next=port.finish('completed');
  assert.equal(next.text,'text3');
  next.done(true);
  assert.equal(send(3).status,'transferred');
  assert.throws(()=>send(4));
  account.owner='other';
  assert.equal(api.history(['m']).size,0);
  assert.throws(()=>send(2));
});
test('restart and stop never replay a pending user input',async t=>{
  const {port,run,send,open}=setup(t);
  send(1);
  assert.equal(open().history(['m']).get('m')[0].status,'interrupted');
  send(2);run.stopRequested=true;
  assert.equal(port.finish('aborted'),undefined);
  assert.equal(send(2).status,'cancelled');
});
test('idle gate yields to user, aborted waiter cannot publish',async()=>{
  let busy=true;
  const gate=idleBarrier(()=>busy),ctl=new AbortController();
  const wait=gate.wait(ctl.signal);
  ctl.abort();
  await assert.rejects(wait,{name:'AbortError'});
  busy=false;gate.resume();
  await gate.wait(new AbortController().signal);
});
