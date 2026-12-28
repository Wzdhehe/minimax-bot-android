// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {createBunnyHistory} from '../../../../runtime/minimax-bot-host/bunny-history.mjs';
import {taskOrigins,taskRefIds,resolveTaskRefs,taskRefReminder} from '../../../android-node-probe/bunny-workbench-v12.mjs';
import {createComposer,references} from '../../../android-node-probe/bunny-composer.mjs';
import {tempDir} from '../lib/harness.mjs';

function historyFixture(t,path=':memory:'){
  const db=new DatabaseSync(path);
  t.after(()=>{try{db.close();}catch{}});
  if(path!==':memory:')db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db.exec('CREATE TABLE IF NOT EXISTS local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id,msg_id,created_at_ms,data_json);'+
    'CREATE TABLE IF NOT EXISTS preview_messages(id PRIMARY KEY, meta);'+
    'CREATE TABLE IF NOT EXISTS preview_attachments(id,size,name,mime,created_at);'+
    'CREATE TABLE IF NOT EXISTS bunny_task_input_extras(payload);'+
    'CREATE TABLE IF NOT EXISTS bunny_task_events(session_id,type,dedupe_key,payload_json)');
  const cfg={now:1704038400000,summary:null,busy:false,capacity:100000,state:'completed'};
  const api=createBunnyHistory({db,main:'chat',now:()=>cfg.now,
    tasks:async()=>[{sessionId:'job',title:'审计',state:cfg.state}],
    getModels:async()=>({assistant:{},task:{}}),budget:()=>cfg.capacity,
    contextStore:{getSummary:()=>cfg.summary,listNotes:()=>[]},
    busy:()=>cfg.busy,invalidate:()=>{},
  });
  let seq=0;
  function add(text,{role='user',session='chat',turn,at,visible}={}){
    seq++;
    const msg_id='m'+String(seq).padStart(4,'0');
    const m={role,msg_id,msg_content:text,bunnyTurn:turn??msg_id,bunnySpace:null};
    db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)').run(session,msg_id,at??cfg.now+seq*1000,JSON.stringify(m));
    if(session==='chat')db.prepare('INSERT INTO preview_messages VALUES(?,?)').run(msg_id,JSON.stringify({}));
    if(visible)db.prepare('INSERT INTO bunny_task_events VALUES(?,?,?,?)').run(session,'message.'+role,'message:'+msg_id,JSON.stringify({messageId:msg_id,text:visible,thought:'private'}));
    return msg_id;
  }
  return {db,api,cfg,add,list:(a={})=>api.handle({op:'list',...a}),preview:(...ids)=>api.handle({op:'preview',ids})};
}

test('long history pages, cursor stability under inserts, restart, locate and search stay ordered and bounded',async t=>{
  const dir=tempDir(t,'history-');
  const path=join(dir,'history.sqlite');
  let f=historyFixture(t,path);
  for(let i=0;i<150;i++)f.add('历史消息 '+i+' 关键词'+(i%10));
  const seen=[];let cursor;let pages=0;
  while(true){
    const page=await f.list({cursor});
    assert.ok(page.items.length<=30);
    for(const item of page.items)seen.push(item.message_id);
    pages++;cursor=page.next_cursor;
    if(!cursor)break;
    assert.ok(pages<20);
  }
  assert.equal(seen.length,150);
  assert.equal(new Set(seen).size,150);
  // Insert during paging must not duplicate or resurrect earlier page entries.
  const first=await f.list();
  assert.equal(first.items.length,30);
  const inserted=f.add('插入的新消息');
  const second=await f.list({cursor:first.next_cursor});
  assert.equal(second.items.length,30);
  assert.ok(!second.items.some(x=>x.message_id===inserted));
  assert.equal(new Set([...first.items,...second.items].map(x=>x.message_id)).size,60);
  // Restart from disk: same cursor still returns remaining ordered rows.
  const cursorBeforeRestart=second.next_cursor;
  f.db.close();
  f=historyFixture(t,path);
  const third=await f.list({cursor:cursorBeforeRestart});
  assert.equal(third.items.length,30);
  assert.ok(![...first.items,...second.items].some(x=>third.items.some(y=>y.message_id===x.message_id)));
  // Search and read around a match returns original and adjacent in order.
  const search=await f.api.invoke('conversation_search',{query:'关键词3'});
  assert.ok(search.items.length>=1&&search.items.length<=8);
  const mid=search.items[Math.floor(search.items.length/2)];
  const around=await f.api.invoke('conversation_read',{message_id:mid.message_id,around:2});
  assert.equal(around.item.message_id,mid.message_id);
  assert.ok(around.before.length<=2&&around.after.length<=2);
  const ordered=[...around.before,around.item,...around.after].map(x=>Number(x.message_id.slice(1)));
  assert.deepEqual(ordered,[...ordered].sort((a,b)=>a-b));
  // Summary cutoff keeps complete turns protected; summary rows cannot be previewed.
  const small=historyFixture(t);
  const u=small.add('问');
  const a=small.add('答',{role:'assistant',turn:u});
  const v=small.add('再问');
  small.add('再答',{role:'assistant',turn:v});
  small.cfg.summary={version:1,summaryText:'old',cutoffMsgId:a,coveredTurns:[u]};
  const states=(await small.list()).items;
  assert.deepEqual(states.map(x=>x.state),['raw','raw','summary','summary']);
  await assert.rejects(small.preview(states[3].message_id),/version_conflict|history_invalid|protected|lock/);
  // Task chat projection only exposes visible event text, never hidden tool payloads.
  f.add('hidden',{session:'job'});
  const taskPage=f.api.taskPage('job','审计');
  assert.ok(!JSON.stringify(taskPage).includes('hidden'));
});

test('task origins survive restart and crash windows; task references fail closed across scope and injection',async t=>{
  const dir=tempDir(t,'origins-');
  const path=join(dir,'origins.sqlite');
  let db=new DatabaseSync(path);
  t.after(()=>{try{db.close();}catch{}});
  db.exec("CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id TEXT,msg_id TEXT,role TEXT,data_json TEXT,created_at_ms INTEGER);\n    CREATE TABLE bunny_assignment_creates(caller_session_id TEXT,request_id TEXT,session_id TEXT,state TEXT);\n    INSERT INTO local_runtime_message_rows VALUES(1,'main','u','user','{\"msg_content\":\"original\"}',1);\n    INSERT INTO local_runtime_message_rows VALUES(2,'main','approval','user','{}',2);");
  let origins=taskOrigins(db,'main');
  const run={id:'group-1',userId:'approval',fromAsk:true,dispatchOrigin:'u'};
  origins.remember(run);
  origins.bind(run,'req-1');
  db.exec("INSERT INTO bunny_assignment_creates VALUES('main','req-1','task-a','creating')");
  let rows=[{sessionId:'task-a'}];
  origins.project(rows,true);
  assert.equal(rows[0].originMessageId,null);
  db.close();db=new DatabaseSync(path);
  origins=taskOrigins(db,'main');
  db.exec("UPDATE bunny_assignment_creates SET state='complete' WHERE session_id='task-a'");
  rows=[{sessionId:'task-a'}];
  origins.project(rows,true);
  assert.equal(rows[0].originMessageId,'u');
  assert.match(rows[0].originHistoryId,/^\d+\.[a-f0-9]{24}$/);
  origins.remember({id:'cron-1',cron:true,userId:'u'});
  origins.remember({id:'auto-1',autonomous:true,userId:'u'});
  origins.bind({id:'cron-1',cron:true},'req-x');
  db.exec("INSERT INTO bunny_assignment_creates VALUES('main','req-x','task-x','complete')");
  const x=[{sessionId:'task-x'}];origins.project(x,true);
  assert.equal(x[0].originMessageId,null);
  db.exec("DELETE FROM local_runtime_message_rows WHERE session_id='main' AND msg_id='u'");
  rows=[{sessionId:'task-a'}];origins.project(rows,true);
  assert.equal(rows[0].originMessageId,null);

  const scope=new Map([['a','internal'],['b','internal'],['c','other']]);
  const views=['a','b','c','z'].map(id=>({sessionId:id,title:'<img src=x onerror=1>',state:id==='z'?'archived':'completed',grant:'SECRET'}));
  const resolve=(refs,project)=>resolveTaskRefs(refs,project,{
    tasks:{listTasks:async()=>views},scope:id=>scope.get(id),internalSpace:async()=>'internal',
    progress:{project(){}},titles(){}
  });
  for(const bad of [null,{},[{}],[{sessionId:'a',extra:1}],[{sessionId:'a b'}],Array(9).fill({sessionId:'a'})])
    assert.throws(()=>taskRefIds(bad),/task_ref_invalid/);
  assert.deepEqual(taskRefIds([{sessionId:'a'},{sessionId:'a'},{sessionId:'b'}]),['a','b']);
  const items=await resolve([{sessionId:'a'},{sessionId:'b'}],undefined);
  assert.deepEqual(items.map(x=>x.sessionId),['a','b']);
  const reminder=taskRefReminder(items);
  assert.match(reminder,/\\u003cimg/);
  assert.doesNotMatch(reminder,/<img|SECRET/);
  for(const id of ['c','z','missing'])await assert.rejects(resolve([{sessionId:id}]),/task_ref_unavailable/);
  await assert.rejects(resolve([{sessionId:'a'}],'wrong-project'),/task_ref_unavailable/);
  scope.set('b','other');
  await assert.rejects(resolve([{sessionId:'b'}]),/task_ref_unavailable/);
});

function composerFixture(){
  const state={
    ticket:'ticket-1',available:true,owner:'acct-1',snapshotOwner:null,refreshError:null,onRefresh:null,
    catalog:[
      {kind:'skill',id:'plugin:demo',name:'outline',revision:'s1',label:'Outline',description:'desc',source:'local'},
      {kind:'plugin',id:'plugin:demo',revision:'p1',label:'Demo',description:'pkg',source:'plugin'},
      {kind:'skill',id:'agent:assistant:local',name:'assistant-only',revision:'a1',label:'A',source:'agent'},
      {kind:'skill',id:'agent:task:local',name:'task-only',revision:'t1',label:'T',source:'agent'},
      {kind:'skill',id:'disabled',name:'off',revision:'d1',label:'Off',source:'local',enabled:false},
      {kind:'skill',id:'allowed-off',name:'not-allowed',revision:'x1',label:'X',source:'local',allowed:false},
      {kind:'skill',id:'parent-off',name:'parent-off',revision:'y1',label:'Y',source:'local',parentEnabled:false},
    ],
    packages:[{name:'demo',revision:'p1',enabled:true,skills:['outline','review'],servers:[
      {name:'api',url:'https://example.org/mcp',transport:'http',declared:['echo']}
    ]}],
    services:[{id:'demo.api',plugin:'demo',revision:'p1',generation:'g1',enabled:true,connected:true,requiresLogin:true,
      url:'https://example.org/mcp',transport:'http'}],
  };
  const calls=[];
  const plugins={
    ticket:()=>state.ticket,
    available:()=>state.available,
    ownerMatches:owner=>owner===state.owner,
    async refresh({ticket}={}){calls.push(['refresh',ticket]);if(state.onRefresh)state.onRefresh();if(state.refreshError)throw Error(state.refreshError);},
    composerCatalog(role){calls.push(['catalog',role]);return state.catalog;},
    runtimeSnapshot:()=>state.packages,
  };
  const snap=async(model)=>({owner:state.snapshotOwner??state.owner,services:state.services});
  const composer=createComposer({plugins,mainSessionId:'main',mainModel:()=>({providerId:'prov',modelId:'m1'}),
    taskModel:async id=>({providerId:'prov',modelId:'task-'+id}),snapshot:snap});
  return {state,plugins,composer,calls};
}

test('composer bindings bind owner/session/model/ticket/skill-set and escape untrusted names',async t=>{
  const f=composerFixture();
  const cat=await f.composer.catalog({});
  assert.ok(cat.items.some(x=>x.name==='outline'&&x.id==='plugin:demo'));
  assert.ok(!cat.items.some(x=>x.name==='task-only'||x.name==='off'||x.name==='not-allowed'||x.name==='parent-off'));
  const pick=cat.items.find(x=>x.kind==='skill'&&x.name==='outline');
  const bound=await f.composer.bind([{kind:pick.kind,id:pick.id,name:pick.name,revision:pick.revision}],undefined);
  assert.equal(bound.length,1);
  const reminder=await f.composer.reminder(bound,undefined);
  assert.match(reminder,/Explicit user selections/);
  assert.ok(reminder.includes('outline'));
  assert.match(reminder,/{.*"kind":"skill"/);
  const taskCat=await f.composer.catalog({sessionId:'task-1'});
  assert.ok(taskCat.items.some(x=>x.name==='task-only'));
  assert.ok(!taskCat.items.some(x=>x.name==='assistant-only'));
  const mainPick=cat.items.find(x=>x.name==='assistant-only');
  await assert.rejects(f.composer.bind([{kind:'skill',id:mainPick.id,name:mainPick.name,revision:mainPick.revision}],'task-1'),/composer_reselect/);
  await assert.rejects(f.composer.catalog({sessionId:'main'}),/composer_reselect/);
  for(const bad of [
    [{...pick,extra:1}],
    [pick,{...pick,revision:'other'}],
    Array.from({length:17},(_,i)=>({kind:'skill',id:pick.id,name:'x'+i,revision:'r'+i})),
    [{kind:'plugin',id:'plugin:demo',name:'x',revision:'r'}],
    [{kind:'skill',id:'plugin:demo',name:'outline',revision:''}],
  ])assert.throws(()=>references(bad),/composer_reselect/);
  const pluginItem=cat.items.find(x=>x.kind==='plugin');
  const pluginBound=await f.composer.bind([{kind:'plugin',id:pluginItem.id,revision:pluginItem.revision}],undefined);
  assert.equal(pluginBound.length,1);
  f.state.packages[0].skills=['outline','review','extra'];
  f.state.catalog=[...f.state.catalog,{kind:'skill',id:'plugin:demo',name:'extra',revision:'s2',label:'Extra',source:'local'}];
  await assert.rejects(f.composer.bind([{kind:'plugin',id:pluginItem.id,revision:pluginItem.revision}],undefined),/composer_reselect/);
  f.state.packages[0].skills=['outline','review'];
  f.state.catalog=f.state.catalog.filter(x=>x.name!=='extra');
  // Ticket/owner changing between refresh start and completion invalidates the catalog.
  f.state.onRefresh=()=>{f.state.ticket='ticket-mid';};
  await assert.rejects(f.composer.bind(bound,undefined),/composer_reselect/);
  f.state.onRefresh=null;
  f.state.snapshotOwner='acct-1';f.state.owner='acct-2';
  await assert.rejects(f.composer.bind(bound,undefined),/composer_reselect/);
  f.state.snapshotOwner=null;f.state.owner='acct-1';f.state.ticket='ticket-1';
  f.state.available=false;
  await assert.rejects(f.composer.bind(bound,undefined),/composer_unavailable/);
  f.state.available=true;
  f.state.services=[{...f.state.services[0],enabled:false}];
  const keptSkills=await f.composer.catalog({});
  assert.ok(keptSkills.items.some(x=>x.kind==='skill'&&x.name==='outline'));
  f.state.catalog=[];
  const cat3=await f.composer.catalog({});
  assert.ok(!cat3.items.some(x=>x.kind==='plugin'));
  f.state.catalog=[{kind:'skill',id:'plugin:demo',name:'outline',revision:'s1',label:'Outline',source:'local'},{kind:'plugin',id:'plugin:demo',revision:'p1',label:'Demo',source:'plugin'},{kind:'skill',id:'agent:assistant:local',name:'assistant-only',revision:'a1',label:'A',source:'agent'}];
  f.state.services=[{...f.state.services[0],enabled:true}];
  f.state.catalog=[{kind:'skill',id:'plugin:demo',name:'x<y>',revision:'r1',label:'x<y>',source:'local'}];
  f.state.packages[0].skills=['x<y>','review'];
  const evil=await f.composer.catalog({});
  const evilPick=evil.items.find(x=>x.kind==='skill');
  const evilBound=await f.composer.bind([{kind:evilPick.kind,id:evilPick.id,name:evilPick.name,revision:evilPick.revision}],undefined);
  const evilReminder=await f.composer.reminder(evilBound,undefined);
  assert.doesNotMatch(evilReminder,/<y>/);
  assert.match(evilReminder,/\\u003c/);
});
