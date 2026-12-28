// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mobilePlugins} from './mobile.generated.mjs';
import {demoInstall,selectItem} from './v11-demo.fixture.mjs';

const id='plugin:v11-demo', name='v11-demo:outline';
const enable={op:'enable',id,enabled:true};
async function setup(t,remote=true,notify){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const store=await mobilePlugins(db,remote,notify);
  return {store,db};
}
test('identical reinstall must not inherit the original connector binding',async t=>{
  const {store:m}=await setup(t);
  const zip=demoInstall();
  await m.request(zip);
  await m.request(enable);
  const old=m.runtimeSnapshot()[0];
  assert.deepEqual(old.servers[0].declared,['echo']);
  await m.request({op:'delete',id});
  await m.request(zip);
  await m.request(enable);
  assert.notEqual(m.runtimeSnapshot()[0].revision,old.revision);
});

test('composer lifecycle, projection, retry, account and per-skill revocation',async t=>{
  const {store:m,db}=await setup(t);
  const zip=demoInstall({description:'Bearer PRIVATE_TOKEN /private/data'});
  await m.request(zip);
  assert.deepEqual(m.composerCatalog('assistant'),[]);
  await m.request(enable);
  const rows=m.composerCatalog('assistant');
  assert.deepEqual(rows.map(s=>s.kind).sort(),['plugin','skill']);
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|private|SKILL.md|\.org|expand|epoch|read|https/);
  const skill=rows.find(x=>x.kind==='skill');
  assert.deepEqual(Object.keys(skill).sort(),['description','id','kind','label','name','revision','source']);
  assert.equal(skill.name,name);
  assert.equal(skill.source,'v11-demo');
  const picks=rows.map(selectItem);
  assert.deepEqual(m.resolveSelections('assistant',[...picks,...picks]),rows);
  assert.deepEqual(m.resolveSelections('assistant'),[]);
  assert.throws(()=>m.resolveSelections('task',picks),/SELECTION_STALE/);
  const signed=m.composerCatalog('assistant','profile-a').map(selectItem);
  assert.throws(()=>m.resolveSelections('assistant',signed,'profile-b'),/SELECTION_STALE/);
  assert.throws(()=>m.composerCatalog('child'),/INVALID_ACTION/);
  for(const bad of [null,'x',[skill],[{...selectItem(skill),path:'x'}],Array(33).fill(selectItem(skill))])
    assert.throws(()=>m.resolveSelections('assistant',bad),/INVALID_SELECTION/);
  const turn=m.turn('one');
  assert.deepEqual(turn.loadedSkills(),[]);
  const loaded=await turn.load({name},read=>read({name}));
  assert.match(loaded,/PRIVATE_FIXTURE_BODY/);
  assert.deepEqual(m.turn('two').loadedSkills(),[]);
  const restored=await mobilePlugins(db,true);
  assert.deepEqual(restored.resolveSelections('assistant',picks),rows);
  assert.deepEqual(restored.turn('one').loadedSkills(),[]);
  await restored.request({...enable,name,enabled:false});
  assert.deepEqual(restored.composerCatalog('assistant').map(x=>x.kind),['plugin']);
  await restored.request({...enable,name});
  assert.throws(()=>restored.resolveSelections('assistant',picks),/SELECTION_STALE/);
  await restored.request({...enable,enabled:false});
  assert.deepEqual(restored.composerCatalog('task'),[]);
  await restored.request({op:'delete',id});
  await restored.request(zip);
  await restored.request(enable);
  assert.throws(()=>restored.resolveSelections('assistant',picks),/SELECTION_STALE/);
});

test('role winners match the actual model turn, no silent fallback',async t=>{
  const {store:m}=await setup(t);
  const add=async scope=>{
    const bytes=Buffer.from('---\nname: code-review\ndescription: example\n---\nBody').toString('base64');
    const {id}=await m.request({op:'install',kind:'user',bytes,scope});
    await m.request({...enable,id});
    return id;
  };
  await m.request({...enable,id:'skill:code-review'});
  const builtin=m.composerCatalog('assistant').map(selectItem);
  const global=await add();
  const scoped=await add('task');
  assert.equal(m.composerCatalog('assistant')[0].id,global);
  assert.equal(m.composerCatalog('task')[0].id,scoped);
  assert.throws(()=>m.resolveSelections('assistant',builtin),/SELECTION_STALE/);
  const old=m.composerCatalog('task').map(selectItem);
  await m.request({op:'delete',id:scoped});
  assert.throws(()=>m.resolveSelections('task',old),/SELECTION_STALE/);
});

test('tool-only plugin visibility, no publication-time reads',async t=>{
  let block;
  const {store:m,db}=await setup(t,true,()=>block?.promise);
  await m.request(demoInstall({skill:false}));
  block=Promise.withResolvers();
  const pending=m.request(enable);
  await new Promise(r=>setImmediate(r));
  try {assert.deepEqual(m.composerCatalog('assistant'),[])}
  finally{block.resolve();await pending}
  assert.deepEqual(m.composerCatalog('assistant').map(x=>x.kind),['plugin']);
  assert.deepEqual((await mobilePlugins(db,false)).composerCatalog('assistant'),[]);
  m.quarantine();
  assert.deepEqual(m.composerCatalog('assistant'),[]);
});
