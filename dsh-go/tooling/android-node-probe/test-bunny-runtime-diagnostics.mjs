// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {runtimeDiagnostics} from './bunny-runtime-diagnostics.mjs';
import {coordinate} from './bunny-actions.mjs';
import {streamSafely} from './bunny-stream-v3.mjs';

test('a browser failure stays distinct from an allowed decision and later model failure',()=>{
  let at=100000;
  const d=runtimeDiagnostics(()=>at);
  const trace=d.begin({role:'task',permissionMode:'auto',permission:{allow:true,action:'browser',requestId:'secret'}});
  trace.tool({name:'browser',sequence:1,phase:'started',args:{url:'secret'}});
  at+=225;
  trace.tool({name:'browser',sequence:1,phase:'finished',status:'failed',
    result:'{"ok":false,"error":"page_network","text":"secret"}'});
  const model=trace.model();
  at+=57000;
  model.finish(Error('provider_timeout'));
  trace.finish('failed',Error('secret'));
  const {events,failures}=d.snapshot();
  assert.equal(events[1].status,'allowed');
  assert.equal(failures[0].ms,225);
  assert.equal(failures[0].code,'page_network');
  assert.equal(failures[1].ms,57000);
  assert.equal(failures[1].code,'provider_timeout');
  assert.equal(failures[2].code,'unknown');
  assert.equal(new Set(events.map(x=>x.turn)).size,1);
  assert.ok(!JSON.stringify(events).includes('secret'));
});

test('stream error preserves safe provider cause before generic model failure',async()=>{
  const diagnostics=runtimeDiagnostics();
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
  await assert.rejects(coordinate({model},{diagnostics,check(){},input:[{role:'user',content:'secret'}],
    client:{stream({onEvent}){onEvent({error:{type:'insufficient_quota',message:'secret'}});}}},()=>{}),/bunny_model_failed/);
  const data=diagnostics.snapshot();
  assert.deepEqual(data.failures.map(r=>r.code),['provider_quota','bunny_model_failed']);
  assert.ok(!JSON.stringify(data).includes('secret'));
});

test('retries are observable but diagnostic callbacks never reach the transport',async()=>{
  const d=runtimeDiagnostics();
  const m=d.begin({}).model();
  let attempts=0;
  const n=await streamSafely({async stream(opts){
    assert.ok(!('onDiagnosticRetry' in opts));
    if (!attempts++) throw Error('provider_network');
  }},{onDiagnosticRetry:m.retry},true,()=>{},async()=>{});
  m.finish();
  assert.equal(n,1);
  assert.equal(d.snapshot().events.at(-2).code,'provider_network');
  assert.equal(d.snapshot().events.at(-1).retries,1);
});

test('faults survive normal traffic, all rings bounded, no raw payloads',()=>{
  const d=runtimeDiagnostics();
  for(let i=0;i<35;i++) d.failure('assistant','secret');
  for(let i=0;i<150;i++) {
    const t=d.begin({permissionMode:'secret'});
    t.tool({sequence:i,name:'secret',phase:'finished',status:'secret',result:'secret'});
    t.finish('completed');
    d.snapshot();
  }
  const data=d.snapshot();
  assert.equal(data.events.length,96);
  assert.equal(data.samples.length,32);
  assert.equal(data.failures.length,24);
  assert.ok(!JSON.stringify(data).includes('secret'));
});
