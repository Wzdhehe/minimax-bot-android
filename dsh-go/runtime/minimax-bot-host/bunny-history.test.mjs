// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {shortTitle} from './bunny-history-directory.mjs';
import {createContextStore} from './bunny-context-store.mjs';
import {createBunnyHistory} from './bunny-history.mjs';

function fixture(t,real=false) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id,msg_id,created_at_ms,data_json);'+
    'CREATE TABLE preview_messages(id PRIMARY KEY, meta); CREATE TABLE preview_attachments(id,size,name,mime,created_at); CREATE TABLE bunny_task_input_extras(payload);'+
    'CREATE TABLE bunny_task_events(session_id,type,dedupe_key,payload_json)');
  const config={now:1,sessionId:'job',state:'completed',capacity:2000,model:'one',invalidations:0};
  const store=createContextStore({db});
  const api=createBunnyHistory({db,main:'chat',now:()=>config.now,
    reviewing:()=>config.reviewing, segmentWindow:()=>config.filter,
    tasks:async()=>config.denied?[]:config.views??[{sessionId:'job',title:'Review',state:config.state}],
    getModels:async()=>({assistant:config.model,task:'worker'}),budget:()=>config.capacity,
    contextStore:real?store:{getSummary:()=>config.summary,listNotes:()=>[]},busy:()=>config.busy,
    invalidate:()=>config.invalidations++,
  });
  const add=(msg_id,msg_content,{role='user',session='chat',turn=msg_id,meta={},kind,at=1704038400000,visible}={})=>{
    const m={role,msg_id,msg_content,bunnyTurn:turn,bunnySpace:null,kind};
    db.prepare('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)').run(session,msg_id,at,JSON.stringify(m));
    if(session==='chat')db.prepare('INSERT INTO preview_messages VALUES(?,?)').run(msg_id,JSON.stringify(meta));
    if(visible)db.prepare('INSERT INTO bunny_task_events VALUES(?,?,?,?)')
      .run(session,'message.'+role,'message:'+msg_id,JSON.stringify({messageId:msg_id,text:visible,thought:'private'}));
  };
  const list=(args={})=>api.handle({op:'list',...args});
  const preview=(...ids)=>api.handle({op:'preview',ids});
  const remove=token=>api.handle({op:'delete',token});
  return {db,api,add,list,preview,remove,config,store};
}
test('search only visible projections, authorized task and report, never tool bytes',async t=>{
  const {api,add,list,config}=fixture(t);
  add('a','hidden',{kind:'system'});
  add('b','hidden',{session:'foreign',visible:'hidden'});
  add('c','hidden',{session:'job',visible:'核对 Atlas 价格'});
  add('d','hidden',{session:'job'});
  add('e','hidden',{role:'assistant',meta:{taskReport:{title:'Review',taskId:'job',state:'completed',finalReply:'private report preview'},filePath:'hidden'}});
  add('f','Atlas 价格',{meta:{file:'report.csv',fileThumb:'hidden',quote:{text:'hidden'}}});
  const result=await list();
  assert.equal(result.items.length,3);
  assert.doesNotMatch(JSON.stringify(result),/hidden|private/);
  assert.equal((await list({file:true,query:'REPORT.CSV'})).items.length,1);
  assert.equal((await list({role:'report'})).items[0].lock,'task');
  assert.equal((await list({role:'report',query:'private report preview'})).items.length,0);
  const page=api.taskPage('job','Task');
  assert.deepEqual(page.items.map(i=>i.text),['核对 Atlas 价格']);
  assert.doesNotMatch(JSON.stringify(page),/hidden|private/);
  const matches=await api.invoke('conversation_search',{query:'价格 "ATLAS" OR nope',task:'job'});
  assert.equal(matches.items.length,1);
  const message_id=matches.items[0].message_id;
  const read=await api.invoke('conversation_read',{message_id});
  assert.equal(read.item.text,'核对 Atlas 价格');
  assert.deepEqual(read.before.concat(read.after),[]);
  await assert.rejects(api.invoke('conversation_read',{message_id,op:'delete'}));
  await assert.rejects(api.invoke('delete',{}));
  config.denied=true;
  await assert.rejects(api.invoke('conversation_read',{message_id}),/history_missing/);
  await assert.rejects(list({task:'job'}));
});
test('calendar filtering, stable cursor under inserts, original and adjacent messages',async t=>{
  const {api,add,list}=fixture(t);
  for(let i=0;i<42;i++)add('m'+i,'早上 '+i);
  const day={since:'2024-01-01',until:'2024-01-01',query:'早上'};
  assert.equal((await api.invoke('conversation_search',day,'UTC')).items.length,0);
  assert.equal((await api.invoke('conversation_search',day,'Asia/Shanghai')).items.length,8);
  await assert.rejects(list({since:'2025-02-30'}));
  const page=await list();
  assert.equal(page.items.length,30);
  add('new','new');
  const next=await list({cursor:page.next_cursor});
  assert.equal(next.items.length,12);
  const id=next.items[0].message_id;
  const data=await api.invoke('conversation_read',{message_id:id,around:1});
  assert.deepEqual([data.before[0],data.item,data.after[0]].map(m=>m.text),['早上 10','早上 11','早上 12']);
});
test('complete turns and summary cutoff stay protected, missing budget stays unknown',async t=>{
  const {config,add,list,preview}=fixture(t);
  add('u','问');add('a','答',{role:'assistant',turn:'u'});
  add('v','再问');add('b','再答',{role:'assistant',turn:'v'});
  config.summary={version:1,summaryText:'old',cutoffMsgId:'a',coveredTurns:['u']};
  const rows=(await list()).items;
  assert.deepEqual(rows.map(r=>r.state),['raw','raw','summary','summary']);
  await assert.rejects(preview(rows[3].message_id));
  config.capacity=1;
  assert.equal((await list()).items[0].lock,'unknown');
  config.summary.cutoffMsgId='gone';
  assert.ok((await list()).items.every(x=>x.lock==='unknown'));
});
test('stale preview, in-flight change, expiry and model change fail closed',async t=>{
  const {config,add,list,preview,remove}=fixture(t);
  add('a','remove');
  const id=(await list()).items[0].message_id;
  const p=await preview(id);
  config.busy=true;
  await assert.rejects(remove(p.token));
  config.busy=false;config.state='waiting_answer';
  await assert.rejects(remove(p.token));
  config.state='completed';config.model='two';
  await assert.rejects(remove(p.token));
  const q=await preview(id);
  config.now+=120001;
  await assert.rejects(remove(q.token));
  const r=await preview(id);
  add('b','new message');
  await assert.rejects(remove(r.token));
  assert.equal((await list()).items.length,2);
});
test('atomic removal only touches selected originals and copied quotes, retries are idempotent',async t=>{
  const {db,config,add,list,api,preview,remove}=fixture(t);
  add('a','one',{meta:{file:'a.png',fileId:'asset'}});
  db.exec("INSERT INTO preview_attachments(id,size) VALUES('asset',42)");
  add('b','two',{role:'assistant',turn:'a'});
  add('c','three',{meta:{quote:{text:'one',role:'user'}}});
  const id=(await list()).items[2].message_id;
  const p=await preview(id);
  assert.deepEqual([p.raw,p.attachments,p.quotes],[1,1,1]);
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON local_runtime_message_rows BEGIN SELECT RAISE(ABORT,'blocked'); END");
  await assert.rejects(remove(p.token));
  assert.match(db.prepare("SELECT meta FROM preview_messages WHERE id='c'").get().meta,/one/);
  db.exec('DROP TRIGGER fail');
  assert.equal((await remove(p.token)).deleted,1);
  assert.equal((await remove(p.token)).deleted,1);
  assert.equal(config.invalidations,1);
  assert.equal(db.prepare("SELECT meta FROM preview_messages WHERE id='c'").get().meta,'{"quoteDeleted":true}');
  const kept=await list();
  assert.equal(kept.stats.attachments,42);
  assert.deepEqual(kept.items.map(r=>r.snippet),['three','two']);
  assert.equal(kept.items[1].state,'outside');
  await assert.rejects(api.invoke('conversation_read',{message_id:id}));
});

test('removing a summarized message invalidates derived context atomically, never the independent ledger', async t=>{
  const {store,db,add,list,preview,remove}=fixture(t,true);
  add('u','old'); add('a','reply',{turn:'u',role:'assistant'});
  add('u2','keep'); add('a2','yes',{turn:'u2',role:'assistant'});
  const input={sessionId:'chat',expectedVersion:0,cutoffMsgId:'a',cutoffTurnId:'u',
    coveredTurns:['u'],summaryText:'old',summaryModel:'m',sourceFingerprint:'s',summaryBudgetTokens:300,
    notes:[{op:'add',kind:'decision',text:'old',sourceMsgIds:['u']}]};
  store.commitCompaction(input);
  store.commitCompaction({...input,sessionId:'job'});
  db.exec("CREATE TABLE bunny_mobile_notes(data TEXT); INSERT INTO bunny_mobile_notes VALUES('approved')");
  const item=(await list({query:'old'})).items[0];
  assert.equal(item.lock,null);
  const draft=await preview(item.message_id);
  assert.equal(draft.summaries,1);
  assert.equal(draft.derivedNotes,1);
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON local_runtime_message_rows BEGIN SELECT RAISE(ABORT,'test'); END");
  await assert.rejects(remove(draft.token));
  assert.equal(store.generation('chat'),0);
  assert.equal(store.listNotes('chat').length,1);
  assert.equal(store.getSummary('chat').summaryText,'old');
  db.exec('DROP TRIGGER fail');
  await remove(draft.token);
  assert.equal(store.getSummary('chat'),null);
  assert.equal(store.getSummary('job').summaryText,'old');
  assert.equal(store.listNotes('chat',{includeClosed:true}).length,0);
  assert.equal(db.prepare('SELECT data FROM bunny_mobile_notes').get().data,'approved');
  assert.deepEqual((await list()).items.map(r=>r.state),['raw','raw','outside']);
  const fresh=createContextStore({db});
  assert.equal(fresh.commitCompaction(input).status,'conflict');
  assert.equal(fresh.commitCompaction({...input,expectedGeneration:1,cutoffMsgId:'a2',cutoffTurnId:'u2',
    coveredTurns:['u2'],notes:[],summaryText:'new'}).status,'committed');
  assert.equal(fresh.getSummary('chat').summaryText,'new');
});

test('local asset deletion requires the opt-in ticket and rechecks both task and chat references',async t=>{
  const {db,add,list,preview,remove}=fixture(t,true);
  const meta={fileKind:'local',fileId:'asset',file:'demo.txt',fileMime:'text/plain',fileSize:12,
    filePath:'/attachments/asset/demo.txt'};
  db.exec("INSERT INTO preview_attachments VALUES('asset',12,'demo.txt','text/plain',123)");
  add('u','upload',{meta});
  const id=(await list()).items[0].message_id;
  const initial=await preview(id);
  assert.equal(initial.copyBytes,12);
  assert.ok(initial.copyToken && initial.copyToken!==initial.token);
  db.prepare('INSERT INTO bunny_task_input_extras VALUES(?)').run(JSON.stringify({attachmentId:'asset'}));
  await assert.rejects(remove(initial.copyToken),/version_conflict/);
  assert.equal((await preview(id)).copies,0);
  db.exec('DELETE FROM bunny_task_input_extras');
  add('v','other',{meta});
  const second=(await list()).items[0].message_id;
  const shared=await preview(id);
  assert.equal(shared.copyToken,undefined);
  assert.equal((await preview(id,second)).copies,1);
  await remove(shared.token);
  assert.equal((await list()).stats.attachments,12);
  const alone=await preview(second);
  assert.deepEqual(await remove(alone.copyToken),{deleted:1,copies:1});
  assert.deepEqual(await remove(alone.copyToken),{deleted:1,copies:1});
  assert.equal((await list()).stats.attachments,null);
  await assert.rejects(remove(alone.token));
});

test('default deletion preserves an exclusive copy and cannot be upgraded after commit',async t=>{
  const {db,add,list,preview,remove}=fixture(t,true);
  db.exec("INSERT INTO preview_attachments VALUES('x',1,'x','text/plain',123)");
  add('a','single',{meta:{fileKind:'local',fileId:'x',file:'x',fileMime:'text/plain',fileSize:1,filePath:'/attachments/x/x'}});
  const draft=await preview((await list()).items[0].message_id);
  assert.equal(draft.copies,1);
  await remove(draft.token);
  await assert.rejects(remove(draft.copyToken));
  assert.equal((await list()).stats.attachments,1);
});

test('outside-only tickets cannot delete a current turn',async t=>{
  const {api,db,config,add,list,remove}=fixture(t,true);
  db.exec("CREATE TABLE bunny_mobile_segments(session,space,boundary); INSERT INTO bunny_mobile_segments VALUES('chat','',2)");
  config.filter=rows=>rows.slice(2);
  for(const turn of ['old','current']){
    add(turn,turn);
    add(turn+'a','response',{role:'assistant',turn});
  }
  const rows=(await list()).items;
  await assert.rejects(api.handle({op:'preview',outsideOnly:true,ids:[rows[0].message_id]}));
  const plan=await api.handle({op:'outsidePreview'});
  assert.equal(plan.messages,2);
  await remove(plan.token);
  assert.equal((await list()).items.length,2);
  assert.equal((await api.handle({op:'outsidePreview'})).messages,0);
});

test('archive opt-in, grace, pending review and single task isolation',async t=>{
  const {api,db,config,add}=fixture(t,true);
  db.exec(`ALTER TABLE bunny_task_events ADD COLUMN seq INTEGER;
    ALTER TABLE bunny_task_input_extras ADD COLUMN input_id;
    CREATE TABLE bunny_task_inputs(input_id,session_id,content,permission_json);
    CREATE TABLE bunny_task_requests(session_id,payload_json,answer);
    CREATE TABLE bunny_task_reports(session_id,model_delivered,main_session_id,report_key);
    CREATE TABLE bunny_chief_queue(key,batch);`);
  const day=86400000;
  config.views=['job','live'].map(sessionId=>({sessionId,title:'Test',state:sessionId==='job'?'completed':'running',updatedAtMs:1}));
  for(const session of ['job','live','chat'])add(session,'msg',{session});
  config.now=day*100;
  const count=()=>db.prepare('SELECT session_id FROM local_runtime_message_rows ORDER BY id').all().map(x=>x.session_id);
  await api.sweep();
  assert.equal(count().length,3);
  await api.handle({op:'renameTask',task:'job',title:'Weekly review'});
  await api.handle({op:'historyPolicy',archive:7,expiry:1});
  await api.sweep();
  const spec={op:'clearPreview',scope:'task'};
  await assert.rejects(api.handle({...spec,task:'live'}));
  const {token}=await api.handle({...spec,task:'job'});
  await assert.rejects(api.handle({...spec,op:'clearHistory',token,task:'live'}));
  assert.equal(count().length,3);
  config.now+=day;
  config.reviewing=true;
  await api.sweep();
  assert.equal(count().length,3);
  config.reviewing=false;
  config.now+=day;
  await api.sweep();
  assert.deepEqual(count(),['live','chat']);
  assert.equal((await api.handle({op:'directory'})).tasks[0].title,'Weekly review');
  assert.equal((await api.handle({op:'archiveDays',archive:0})).expiry,0);
});

test('task titles prefer purpose, shorten tool requests and preserve names',()=>{
  assert.equal(shortTitle('Call the ask_user tool exactly once with a question'),'ask_user · a question');
  assert.equal(shortTitle('Call the deliver_file tool exactly once','', '请帮我交付 report.md。保留格式'),'交付 report.md');
  assert.equal(shortTitle('Please inspect example.com. Report details'),'inspect example.com');
  assert.equal([...shortTitle('任务'.repeat(50))].length,38);
});

test('byte cap keeps the boundary locked without hiding a complete recent turn',async t=>{
  const {add,list,preview}=fixture(t);
  add('big','x'.repeat(8*1024*1024));
  add('orphan','boundary',{role:'assistant',turn:'big'});
  add('recent','question');add('reply','answer',{role:'assistant',turn:'recent'});
  const [reply,user,orphan]=(await list()).items;
  assert.equal(reply.state,'raw');
  assert.equal((await preview(user.message_id)).raw,1);
  assert.equal(orphan.lock,'unknown');
  await assert.rejects(preview(orphan.message_id),/version_conflict/);
});

test('ID-backed quote survives deleting an identical neighbour but not its source',async t=>{
  const {db,add,list,preview,remove}=fixture(t);
  add('original','same');
  add('neighbour','same');
  add('reply','answer',{meta:{quote:{role:'user',text:'same',messageId:'original'}}});
  const [,,original]=(await list()).items;
  const neighbour=(await list()).items[1];
  const other=await preview(neighbour.message_id);
  assert.equal(other.quotes,0);
  await remove(other.token);
  const p=await preview(original.message_id);
  assert.equal(p.quotes,1);
  await remove(p.token);
  assert.deepEqual(JSON.parse(db.prepare("SELECT meta FROM preview_messages WHERE id='reply'").get().meta),{quoteDeleted:true});
});

test('sweep coalesces pending enumeration and retries after transient busy or error',async t=>{
  const {api,config}=fixture(t,true);
  await api.handle({op:'historyPolicy',archive:7,expiry:1});
  let calls=0;
  Object.defineProperty(config,'views',{get(){
    calls++;
    if(calls===2)throw Error('temporary');
    return [];
  }});
  const first=api.sweep();
  const concurrent=api.sweep();
  config.busy=true;
  await Promise.all([first,concurrent]);
  assert.equal(calls,1);
  config.busy=false;
  await assert.rejects(api.sweep(),/temporary/);
  await api.sweep();
  await api.sweep();
  assert.equal(calls,3);
});
