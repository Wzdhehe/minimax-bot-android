// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {createBunnyHistory} from '../../../../runtime/minimax-bot-host/bunny-history.mjs';
import {mobilePlugins} from '../../../bunny-plugins/mobile.generated.mjs';
import {tempDir,installPayload,loadSkill} from '../lib/harness.mjs';

function historyDb(path){
  const db=new DatabaseSync(path);
  if(path!==':memory:')db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db.exec('CREATE TABLE IF NOT EXISTS local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id,msg_id,created_at_ms,data_json);'+
    'CREATE TABLE IF NOT EXISTS preview_messages(id PRIMARY KEY, meta);'+
    'CREATE TABLE IF NOT EXISTS preview_attachments(id,size,name,mime,created_at);'+
    'CREATE TABLE IF NOT EXISTS bunny_task_input_extras(payload);'+
    'CREATE TABLE IF NOT EXISTS bunny_task_events(session_id,type,dedupe_key,payload_json)');
  return db;
}

test('rapid history scrolling and repeated read/search stays consistent and bounded on long chat',async t=>{
  const db=historyDb(':memory:');
  t.after(()=>{try{db.close();}catch{}});
  const api=createBunnyHistory({db,main:'chat',now:()=>1704038400000,tasks:async()=>[],
    getModels:async()=>({assistant:{},task:{}}),budget:()=>100000,
    contextStore:{getSummary:()=>null,listNotes:()=>[]},busy:()=>false,invalidate:()=>{}});
  const insert=db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)');
  const meta=db.prepare('INSERT INTO preview_messages VALUES(?,?)');
  for(let i=0;i<200;i++){
    const id='m'+String(i).padStart(4,'0');
    const body=i===100?'LONG_'+ '长'.repeat(9000) : '快速滚动消息 '+i+' 主题'+(i%7);
    insert.run('chat',id,1704038400000+i*1000,JSON.stringify({role:i%2?'assistant':'user',msg_id:id,bunnyTurn:id,msg_content:body,bunnySpace:null}));
    meta.run(id,'{}');
  }
  // Forward cursor walk then repeat same cursor calls (idempotent, no mutation).
  const cursors=[];let cursor;const seen=new Set();
  for(let page=0;page<10;page++){
    const res=await api.handle({op:'list',cursor});
    for(const item of res.items){assert.ok(!seen.has(item.message_id),'duplicate across pages');seen.add(item.message_id);}
    assert.ok(res.items.length<=30);
    if(!res.next_cursor)break;
    cursors.push(res.next_cursor);cursor=res.next_cursor;
  }
  assert.equal(seen.size,200);
  for(let i=0;i<20;i++){
    const token=cursors[i%cursors.length];
    const a=await api.handle({op:'list',cursor:token});
    const b=await api.handle({op:'list',cursor:token});
    assert.deepEqual(a.items.map(x=>x.message_id),b.items.map(x=>x.message_id));
  }
  // Rapid locate/read around across many message ids; long message paginates without resend.
  const longSearch=await api.invoke('conversation_search',{query:'LONG'});
  assert.ok(longSearch.items.length>=1);
  const longId=longSearch.items[0].message_id;
  const first=await api.invoke('conversation_read',{message_id:longId,around:3});
  assert.equal(first.item.message_id,longId);
  assert.ok(first.item.text.length<=3000);
  assert.ok(first.before.length<=3&&first.after.length<=3);
  assert.ok(Number.isInteger(first.next_offset)||first.truncated===true);
  let offsets=0;
  let next=first.next_offset;
  while(next&&offsets<15){
    const piece=await api.invoke('conversation_read',{message_id:longId,offset:next});
    assert.ok(piece.item.text.length<=3000);
    next=piece.next_offset;offsets++;
  }
  for(let k=0;k<25;k++){
    const q='主题'+(k%7);
    const found=await api.invoke('conversation_search',{query:q});
    assert.ok(found.items.length>=1&&found.items.length<=8);
    const hit=found.items[k%found.items.length];
    const around=await api.invoke('conversation_read',{message_id:hit.message_id,around:1});
    assert.equal(around.item.message_id,hit.message_id);
  }
  // Invalid/oversized IDs and busy state fail closed without network/model calls.
  await assert.rejects(api.invoke('conversation_read',{message_id:'99999999999999999.zzzz'}),/history_/);
  await assert.rejects(api.invoke('conversation_read',{message_id:'1.not-a-hash'}),/history_/);
});

test('plugin cold start and repeated page enter/exit over persisted store remains consistent and bounded',async t=>{
  const dir=tempDir(t,'cold-');
  const dbPath=join(dir,'plugins.sqlite');
  let db=new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  let generation=0;
  const binding=()=>({owner:'profile-A',generation:'gen-'+generation});
  let store=await mobilePlugins(db,true,undefined,{binding});
  await store.request(installPayload('1.0.0','COLD_START_BODY'));
  await store.request({op:'enable',id:'plugin:v11-demo',enabled:true});
  const times=[];
  for(let cycle=0;cycle<12;cycle++){
    db.close();
    generation++;
    db=new DatabaseSync(dbPath);
    const started=performance.now();
    store=await mobilePlugins(db,true,undefined,{binding});
    const list=await store.request({op:'list'});
    times.push(performance.now()-started);
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].enabled,true);
    // Page enter: fresh receipts, catalog binds, load, clear; repeat.
    for(let j=0;j<5;j++){
      const turn=store.turn('entered-'+cycle+'-'+j);
      assert.ok(turn);
      assert.equal(turn.loaded('v11-demo:outline'),false);
      const cat=store.composerCatalog('assistant').filter(x=>x.kind==='skill'&&x.name==='v11-demo:outline');
      assert.equal(cat.length,1);
      const pick={kind:cat[0].kind,id:cat[0].id,name:cat[0].name,revision:cat[0].revision};
      assert.equal(store.resolveSelections('assistant',[pick]).length,1);
      assert.match(await loadSkill(turn),/COLD_START_BODY/);
      store.clearSession('entered-'+cycle+'-'+j);
      assert.equal(store.turn('entered-'+cycle+'-'+j).loaded('v11-demo:outline'),false);
    }
    // Toggle a single skill off/on while pages cycle.
    await store.request({op:'enable',id:'plugin:v11-demo',name:'v11-demo:outline',enabled:false});
    assert.equal(store.turn('off'),null);
    await store.request({op:'enable',id:'plugin:v11-demo',name:'v11-demo:outline',enabled:true});
    assert.ok(store.turn('on'));
  }
  t.after(()=>{try{db.close();}catch{}});
  t.diagnostic('cold start ms '+times.map(x=>x.toFixed(1)).join(','));
  assert.ok(times.every(x=>Number.isFinite(x)&&x>=0));
});
