// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeDiagnostics} from '../../../android-node-probe/bunny-runtime-diagnostics.mjs';

test('diagnostics vocabulary: known codes/aliases pass, unknown codes and all free text become unknown',()=>{
  let clock=1_800_000_000_000;
  const d=runtimeDiagnostics(()=>clock);
  const t=d.begin({role:'assistant',permissionMode:'default'});
  const m=t.model();
  m.retry({code:'rate_limit_exceeded'});
  m.retry({code:'429'});
  m.retry({code:'503'});
  m.retry({code:'ETIMEDOUT'});
  m.retry({code:'custom-secret-token'});
  m.event({response:{error:{code:'overloaded_error'}}});
  m.finish({code:'SECRET_PROVIDER_MESSAGE',message:'Bearer sk-abcdefghijklmnop'});
  t.tool({phase:'started',name:'web_search',sequence:1});
  t.tool({phase:'finished',name:'web_search',sequence:1,status:'failed',result:JSON.stringify({ok:false,error:'search_unavailable'})});
  t.tool({phase:'started',name:'unknown_tool',sequence:2});
  t.tool({phase:'finished',name:'unknown_tool',sequence:2,status:'failed',error:'sk-secret-should-not-leak'});
  t.finish('failed',{code:'provider_timeout',message:'SECRET_FINISH_TEXT'});
  d.failure('task',{code:'provider_rejected',message:'SECRET_FAILURE_TEXT'});
  d.failure('assistant',{code:'arbitrary_failure_code',status:500});
  const snap=d.snapshot();
  const text=JSON.stringify(snap);
  assert.doesNotMatch(text,/SECRET|sk-abcdef|sk-secret|custom-secret/);
  const modelEvents=snap.events.filter(e=>e.stage==='model'&&e.status==='retry');
  assert.equal(modelEvents[0].code,'provider_rate_limit');
  assert.equal(modelEvents[1].code,'provider_rate_limit');
  assert.equal(modelEvents[2].code,'provider_overloaded');
  assert.equal(modelEvents[3].code,'provider_timeout');
  assert.equal(modelEvents[4].code,'unknown');
  const finishEv=snap.events.find(e=>e.stage==='model'&&e.status==='failed');
  assert.ok(finishEv,'model finish event retained');
  assert.equal(finishEv.code,'provider_overloaded');
  const toolFail=snap.events.find(e=>e.stage==='tool'&&e.tool==='web_search'&&e.status==='failed');
  assert.equal(toolFail.code,'search_unavailable');
  const unknownTool=snap.events.find(e=>e.stage==='tool'&&e.tool==='other'&&e.status==='failed');
  assert.equal(unknownTool.code,'unknown');
  const turnFail=snap.events.find(e=>e.stage==='turn'&&e.status==='failed');
  assert.equal(turnFail.code,'provider_timeout');
  const execFailures=snap.failures.filter(e=>e.stage==='executor');
  assert.deepEqual(execFailures.map(e=>e.code),['provider_rejected','unknown']);
});

test('diagnostics rings, sequence, turns, sampling and approval tickets stay bounded and correlation-safe',()=>{
  let clock=1_800_000_000_000;
  const d=runtimeDiagnostics(()=>clock);
  const initialSamples=d.snapshot().samples.length;
  assert.ok(initialSamples>=1&&initialSamples<=32);
  clock+=5000;
  const t1=d.begin({role:'task',permissionMode:'bypassPermissions'});
  const t2=d.begin({role:'weird',permissionMode:'invalid-mode'});
  clock+=20000;
  t2.finish('completed');
  const s=d.snapshot();
  assert.ok(s.samples.length>=initialSamples);
  assert.equal(s.samples.at(-1).atMs,clock);
  const started=s.events.filter(e=>e.stage==='turn'&&e.status==='started');
  assert.equal(started[0].role,'task');assert.equal(started[0].mode,'bypassPermissions');
  assert.equal(started[1].role,'assistant');assert.equal(started[1].mode,'unknown');
  assert.equal(started[0].turn,1);assert.equal(started[1].turn,2);
  // Sequence strictly increases; role coerced to task/assistant.
  const seqs=s.events.map(e=>e.seq);
  assert.deepEqual(seqs,[...seqs].sort((a,b)=>a-b));
  assert.equal(new Set(seqs).size,seqs.length);
  // Permission/turn approval correlation uses stable opaque 32-bit HMAC, not raw id.
  const id='perm_sensitive-request-id-0001';
  const t3=d.begin({role:'assistant',permissionMode:'auto',permission:{requestId:id,allow:true,claimedAt:clock-50,action:'web_fetch',targetVersion:'v',digest:'d'}});
  clock+=100;
  t3.model().finish();
  t3.finish('completed');
  d.decision('assistant',id,'allowed');
  d.decision('task','perm_other-0001','bogus');
  const snap=d.snapshot();
  const text=JSON.stringify(snap);
  assert.doesNotMatch(text,/perm_sensitive|perm_other/);
  assert.equal(typeof d.ticket(id),'number');
  assert.equal(d.ticket(id),d.ticket(id));
  assert.notEqual(d.ticket(id),d.ticket('perm_sensitive-request-id-0002'));
  assert.equal(d.ticket(''),undefined);
  assert.equal(d.ticket('x'.repeat(257)),undefined);
  const approvalEvents=snap.events.filter(e=>e.stage==='approval');
  assert.ok(approvalEvents.some(e=>e.status==='allowed'&&e.tool==='web_fetch'));
  assert.ok(approvalEvents.some(e=>e.stage==='approval'&&e.status==='allowed'));
  assert.ok(!approvalEvents.some(e=>e.status==='bogus'));
  // Fill past ring limits; arrays stay capped and snapshot returns defensive copies.
  for(let i=0;i<130;i++){
    clock+=16000;
    const t=d.begin({role:i%2?'task':'assistant',permissionMode:'default'});
    t.tool({phase:'started',name:'bash',sequence:i});
    t.tool({phase:'finished',name:'bash',sequence:i,status:'failed',result:JSON.stringify({ok:false,error:'tool_loop_limit'})});
    t.finish('failed',{code:'provider_timeout'});
    d.failure('task',{code:'provider_quota'});
  }
  const full=d.snapshot();
  assert.equal(full.events.length,96);
  assert.equal(full.failures.length,24);
  assert.ok(full.samples.length<=32);
  assert.ok(full.seq?true:full.events.at(-1).seq>130*3);
  full.events.push({fake:true});
  assert.equal(d.snapshot().events.length,96);
  // Oversized tool result is not parsed or retained; malformed JSON becomes unknown.
  const t4=d.begin({role:'assistant'});
  t4.tool({phase:'started',name:'run_code',sequence:1});
  t4.tool({phase:'finished',name:'run_code',sequence:1,status:'failed',result:'x'.repeat(9000)});
  t4.tool({phase:'started',name:'run_code',sequence:2});
  t4.tool({phase:'finished',name:'run_code',sequence:2,status:'failed',result:'{not-json'});
  t4.finish('unknown-status');
  const recent=d.snapshot().events.slice(-8);
  assert.equal(recent.find(e=>e.tool==='run_code'&&e.status==='failed').code,'unknown');
  assert.equal(recent.filter(e=>e.tool==='run_code'&&e.status==='failed').length,2);
  assert.ok(recent.some(e=>e.stage==='turn'&&e.status==='unknown'));
});
