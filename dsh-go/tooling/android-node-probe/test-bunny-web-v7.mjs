// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {webInput,webResult,webSearchQuestion,consentWebTools,webTools} from './bunny-web-tools.mjs';

const p={query:'月球',provider:'wikipedia_zh'};
test('no provider substitution or private inputs',()=>{
  assert.deepEqual(webInput('web_search',{query:'news'}),{query:'news'});
  assert.equal(webTools[0].parameters.properties.provider,undefined);
  assert.ok(consentWebTools[0].parameters.properties.provider.enum.includes(p.provider));
  for(const provider of ['other',null,{},false]) assert.equal(webInput('web_search',{...p,provider}),null);
  assert.equal(webInput('web_fetch',{url:'https://example.org',provider:p.provider}),null);
  assert.equal(webInput('web_search',{...p,query:'token%253Dx'}),null);
  assert.match(webSearchQuestion(p),/zh.wikipedia.org.*仅搜索百科.*\n月球/);
});
test('only matching host consent can send a query',async()=>{
  let calls=0;
  const client={stream({web,onEvent}){
    calls++;
    assert.deepEqual(web,{encyclopedia:'zh',term:p.query});
    onEvent({web:{source:'https://zh.wikipedia.org',untrusted:true,organic:[]}});
  }};
  for(const grant of [undefined,{...p,provider:'wikipedia_en'},{...p,query:'other'}])
    assert.equal(JSON.parse(await webResult(client,{},null,'web_search',p,grant)).error,'consent_required');
  assert.equal(calls,0);
  assert.deepEqual(JSON.parse(await webResult(client,{},null,'web_search',p,p)).organic,[]);
  assert.equal(calls,1);
});
test('cancel and redact upstream errors without retry',async()=>{
  let calls=0;
  const client={stream(){calls++;throw Object.assign(Error('private'),{code:'provider_rate_limit'});}};
  await assert.rejects(webResult(client,{},AbortSignal.abort(),'web_search',p,p),/aborted/);
  assert.equal(calls,0);
  assert.deepEqual(JSON.parse(await webResult(client,{},null,'web_search',p,p)),{ok:false,error:'provider_rate_limit'});
  assert.equal(calls,1);
});
