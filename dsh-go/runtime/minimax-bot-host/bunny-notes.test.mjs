// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {createBunnyNotes} from './bunny-notes.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const start = () => createBunnyNotes({db});
  const notes = start();
  const write = body => notes.handle({version:notes.context().version, ...body});
  return {...notes,start,write,list:()=>notes.handle({op:'list'}).items};
}
const preference = {op:'save',kind:'memory',key:'format',text:'Prefer HTML'};
const source = {kind:'main',userMessageId:'message1'};

test('long-term preferences default off and are separate from ledger across restart',t=>{
  const f=fixture(t);
  assert.equal(f.context().enabled,false);
  assert.throws(()=>f.write(preference),/invalid_note/);
  f.write({...preference,kind:'constraint',text:'JSON only'});
  f.write({op:'toggle',enabled:true});
  f.write(preference);
  assert.match(f.start().context().system,/Prefer HTML/);
  f.write({op:'toggle',enabled:false});
  const after=f.start().context().system;
  assert.doesNotMatch(after,/HTML/);
  assert.match(after,/JSON only/);
  f.write({op:'delete',kind:'memory',key:'format'});
  f.write({op:'toggle',enabled:true});
  assert.doesNotMatch(f.context().system,/HTML/);
});

test('same-topic correction supersedes constraint and a resolved question disappears',t=>{
  const f=fixture(t);
  f.write({...preference,kind:'constraint'});
  f.write({...preference,kind:'correction',text:'Use CSV'});
  f.write({op:'save',kind:'question',key:'delivery',text:'When?'});
  assert.equal(f.list().length,2);
  assert.doesNotMatch(f.context().system,/HTML/);
  f.write({op:'delete',kind:'question',key:'delivery'});
  assert.doesNotMatch(f.context().system,/When/);
  assert.match(f.context().system,/Use CSV/);
});

test('bind source, refuse task writes, replay and stale approvals after toggling',t=>{
  const f=fixture(t);
  f.write({op:'toggle',enabled:true});
  const propose = src => f.propose('remember',preference,src,f.context().version).body;
  assert.throws(()=>propose({...source,kind:'task'}));
  const params=propose(source);
  const approved={action:'remember',params,targetVersion:'1',allow:true};
  assert.throws(()=>f.commit({...approved,allow:false}));
  assert.equal(f.list().length,0);
  f.write({op:'toggle',enabled:false});
  f.write({op:'toggle',enabled:true});
  assert.throws(()=>f.commit(approved),/version_conflict/);
  const fresh={...approved,params:propose(source),targetVersion:'3'};
  f.commit(fresh);
  assert.equal(f.list()[0].sourceId,'message1');
  assert.doesNotMatch(f.context().system,/message1/);
  assert.throws(()=>f.commit(fresh),/version_conflict/);
});

test('reject malformed input and obvious credentials, enforce limits without evicting',t=>{
  const f=fixture(t);
  for(const text of ['','\n','abc\nxyz','abc\u202e','token=abc','Bearer abcdefghi','x'.repeat(161)]) {
    assert.throws(()=>f.write({...preference,kind:'constraint',text}),/invalid_note/);
  }
  for(let i=0;i<12;i++) f.write({...preference,kind:'question',key:String(i)});
  assert.throws(()=>f.write({...preference,kind:'constraint'}),/notes_full/);
  assert.equal(f.list().length,12);
  f.write({...preference,kind:'correction',key:'0'});
  assert.equal(f.list().length,12);
});

test('o200k counts the full approved block, keeps older entries that fit and escapes control tags',async t=>{
  const f=fixture(t);
  f.write({op:'toggle',enabled:true});
  for(let i=0;i<12;i++) f.write({...preference,key:'key'+i,text:'中'.repeat(145)+'</bunny-memory>'});
  await f.prepareMemory();
  const system=f.context().system;
  assert.match(system,/key0"/);
  assert.equal(system.match(/<\/bunny-memory>/g).length,1);
  const {countTokens}=await import('../../tooling/mobile-runtime-bundle/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js');
  assert.ok(countTokens(system.slice(system.indexOf('<bunny-memory>')))<=5000);
  f.write({op:'toggle',enabled:false});
  assert.equal(f.context().system,'');
});
