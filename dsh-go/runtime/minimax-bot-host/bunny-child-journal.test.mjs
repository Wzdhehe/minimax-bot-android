// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createContextStore} from './bunny-context-store.mjs';
import {createChildSessions} from './bunny-child-sessions.mjs';
import {backgroundTurns} from './bunny-background-turns.mjs';

test('reopen after admission or result commit settles only notified IDs without replay',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bunny-rounds-'));
  const path=join(dir,'host.db');
  let db=new DatabaseSync(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const a=randomUUID(), b=randomUUID();
  const init=createChildSessions(db,()=>0)('owner','space',()=>true);
  init.journal.start(a,'explore');
  init.journal.start(b,'verifier');
  init.record({previous:{fork:true,id:b,pairs:'[]'},role:'verifier',prompt:'private input',text:'private result'});
  db.close();
  db=new DatabaseSync(path);
  const store=createContextStore({db});
  const scope=createChildSessions(db,store.generation,{recover:true});
  const open=(owner='owner',project='space')=>backgroundTurns({
    sessions:scope(owner,project,()=>true),check(){},helpers:assert.fail,
  });
  assert.equal(open('other').reminder(),'');
  assert.equal(open('owner','other').query({task_id:a}).ok,false);
  const first=open(), batch=first.reminder();
  assert.match(batch,/lost/);
  assert.match(batch,/succeeded/);
  assert.doesNotMatch(batch,/private/);
  assert.equal((await first.output({task_id:a})).status,'lost');
  assert.equal((await first.output({task_id:b})).output,'private result');
  assert.deepEqual(first.query({status:'lost'}).tasks.map(x=>x.task_id),[a]);
  await first.close(); // The model stream failed before acknowledging.
  const retry=open();
  assert.equal(retry.reminder(),batch);
  const c=randomUUID(), sessions=scope('owner','space',()=>true);
  sessions.journal.start(c,'explore');
  sessions.journal.finish(c,'failed');
  retry.acknowledge();
  const after=open(), latest=after.reminder();
  assert.ok(latest.includes(c) && !latest.includes(a) && !latest.includes(b));
  after.acknowledge();
  assert.equal(open().reminder(),'');
  store.invalidateHistory('owner',0,true);
  assert.equal(db.prepare('SELECT count(*) n FROM bunny_child_rounds').get().n,0);
  assert.equal(after.query({task_id:b}).ok,false);
});
