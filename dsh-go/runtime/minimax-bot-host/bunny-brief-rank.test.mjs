// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createBriefs} from './bunny-briefs.mjs';
import {createMaintenance} from './bunny-maintenance.mjs';
import {createBunnyNotes} from './bunny-notes.mjs';

function fixture(t,classify) {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id TEXT)');
  const briefs=createBriefs(db);
  const notes=createBunnyNotes({db});
  const upkeep=createMaintenance({db,session:'owner',notes,briefs,busy:()=>false,rankBriefs:classify});
  t.after(()=>{upkeep.close();db.close();});
  const op=(op,enabled)=>upkeep.handle({op,enabled,version:notes.context().version});
  const suffix='\n- Testing · first\n- Testing · blocker\n- password: forbidden';
  const sections={'进展':'manual text'+suffix,'约定':'manual constraint'.repeat(205)};
  const state={'进展':{suffix,sources:[{seq:1},{seq:2},{seq:3}]}};
  db.prepare("INSERT INTO bunny_mobile_briefs VALUES('p',1,?,1)").run(JSON.stringify(sections));
  db.prepare("INSERT INTO bunny_brief_auto VALUES('p',1,?)").run(JSON.stringify(state));
  return {db,upkeep,op,briefs,sections};
}
test('project excerpt selection requires its own opt-in, uses source indexes and leaves the document intact',async t=>{
  let calls=0,received;
  const {upkeep,op,briefs,sections}=fixture(t,async({rows})=>{calls++;received=rows;return '[1]';});
  op('toggle',true);
  op('semantic',true);
  await upkeep.prioritize();
  assert.equal(calls,0);
  op('rankBriefs',true);
  await upkeep.prioritize();
  await upkeep.prioritize();
  assert.equal(calls,1);
  assert.equal(received.length,2);
  assert.doesNotMatch(JSON.stringify(received),/manual|forbidden/);
  const text=briefs.excerpt(sections,'p',1);
  assert.match(text,/manual text\n- Testing · blocker/);
  assert.doesNotMatch(text,/Testing · first/);
  assert.deepEqual(briefs.read('p').sections,sections);
  op('rankBriefs',false);
  assert.match(briefs.excerpt(sections,'p',1),/Testing · first/);
});
for(const mode of ['stale','disable','forged']){
  test('project ranking rejects '+mode,async t=>{
    const gate=Promise.withResolvers();
    const {db,upkeep,op}=fixture(t,async()=>gate.promise);
    op('toggle',true);op('rankBriefs',true);
    const work=upkeep.prioritize();
    if(mode==='stale')db.exec('UPDATE bunny_mobile_briefs SET rev=2');
    if(mode==='disable')op('toggle',false);
    gate.resolve(mode==='forged'?'["new instructions"]':'[1]');
    await work;
    assert.equal(db.prepare("SELECT COUNT(*) n FROM bunny_brief_priorities WHERE indexes!='[]'").get().n,0);
  });
}

test('queued project ranking rechecks the source before sending',async t=>{
  let check;
  const {db,upkeep,op}=fixture(t,async input=>{check=input.onAdmitted;return '[]';});
  op('toggle',true);op('rankBriefs',true);
  const work=upkeep.prioritize();
  assert.equal(typeof check,'function');
  assert.doesNotThrow(check);
  db.exec('UPDATE bunny_mobile_briefs SET rev=2');
  assert.throws(check,/memory_unavailable/);
  await work;
});
