// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBriefs} from '../../runtime/minimax-bot-host/bunny-briefs.mjs';
import {createBunnyNotes} from '../../runtime/minimax-bot-host/bunny-notes.mjs';
import {createMaintenance} from '../../runtime/minimax-bot-host/bunny-maintenance.mjs';
import {createSchedules} from '../../runtime/minimax-bot-host/bunny-schedules.mjs';
import {createFollowup} from './bunny-followup.mjs';
import {prepareCron,commitCron} from './bunny-cron-tools.mjs';

const url='https://ci.example.org/runs/3';
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'bunny-continuity-'));
  const f={clock:1_800_000_000_000,visits:0,answers:[],visible:true,space:'alpha',model:{providerId:'test',modelId:'stub'}};
  const now=()=>f.clock;
  const main='root';
  f.open=()=>{
    const db=f.db=new DatabaseSync(join(dir,'test.db'));
    db.exec(`CREATE TABLE IF NOT EXISTS local_runtime_message_rows(id INTEGER PRIMARY KEY,msg_id,session_id,role,data_json);
      CREATE TABLE IF NOT EXISTS preview_messages(id PRIMARY KEY,meta);
      CREATE TABLE IF NOT EXISTS bunny_task_events(session_id,seq,type,payload_json,created_at_ms,round_id,dedupe_key,PRIMARY KEY(session_id,seq))`);
    f.add=(id,text,meta={},role='user')=>{
      db.prepare("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'root',?,?)").run(id,role,JSON.stringify({bunnyTurn:id,msg_content:text}));
      db.prepare('INSERT INTO preview_messages VALUES(?,?)').run(id,JSON.stringify(meta));
    };
    f.event=(id,seq,type,data)=>db.prepare('INSERT INTO bunny_task_events(session_id,seq,type,payload_json,created_at_ms) VALUES(?,?,?,?,?)').run(id,seq,type,JSON.stringify(data),now()+seq);
    f.briefs=createBriefs(db,now,id=>id==='t'?f.space:'beta');
    f.notes=createBunnyNotes({db,now});
    f.upkeep=createMaintenance({db,now,session:main,notes:f.notes,briefs:f.briefs,busy:()=>false,classify:req=>f.classify(req)});
    const followup=createFollowup({db,main,
      visible:()=>f.visible,meta:id=>JSON.parse(db.prepare('SELECT meta FROM preview_messages WHERE id=?').get(id).meta),
      automatic:()=>f.automatic,ready:async()=>f.model,
      client:{async stream(req){
        f.visits++; assert.deepEqual(req.web,{url});
        req.onEvent({web:{untrusted:true,source:url,content:'result: green'}});
      }},
      assess:async req=>{
        f.observed=JSON.parse(req.messages[0].content);
        return f.respond ? f.respond(req.signal):'{"reply":"测试通过","evidence":"green"}';
      },
      resume:(job,original,signal)=>f.resume(job,original,signal),
      publish:async(job,text)=>f.answers.push([job.followup.space,text]),
    });
    f.s=createSchedules({db,now,followup,online:()=>!f.offline});
    f.prepare=(params={action:'set',prompt:'Check CI once',delay_seconds:600},space='alpha')=>
      prepareCron(f.s,'self_reminder',params,{now:now(),model:f.model,worker:f.worker,space,source:{kind:'main',sessionId:main,userMessageId:'u'}});
    f.commit=(proposal,allow=true)=>commitCron(f.s,{action:'self_reminder',params:proposal.body,
      requestId:'test_'+(proposal.body.id??'set'),targetVersion:proposal.body.version?String(proposal.body.version):null,allow});
    f.items=()=>f.s.handle({op:'list'}).items;
    f.close=async()=>{f.upkeep.close();await f.s.close();db.close();};
  };
  f.open();
  f.restart=async()=>{await f.close();f.open();};
  f.add('u','Check pending CI '+url,{dispatchProject:'alpha'});
  t.after(async()=>{await f.close();rmSync(dir,{recursive:true,force:true});});
  return f;
}

// Scripted replies, not a second implementation of intent matching.
function enableBatch(f) {
  f.upkeep.handle({op:'semantic',version:f.notes.context().version,enabled:true});
}
async function decide(f,...picks) {
  f.classify=async()=>JSON.stringify(picks.map(([index,...replace])=>({index,replace})));
  f.upkeep.sweep();
  await f.upkeep.review();
  return f.upkeep.handle({op:'list'});
}

test('opt in, quoted/temporary/secret exclusion, confirmed correction preserves source and stale adoption fails',async t=>{
  const f=fixture(t);
  const act=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  f.add('old','我喜欢用英文回复');
  act('toggle',{enabled:true});
  enableBatch(f);
  f.add('first','我偏好中文回答');
  f.add('quote','我喜欢用英文回复',{quote:'q'});
  f.add('temp','我喜欢今天用英文');
  f.add('secret','请记住密码是xyz');
  f.add('bot','我偏好日语回答',{},'assistant');
  await decide(f,[0]);
  assert.deepEqual(act('list').candidates.map(x=>x.id),['first']);
  act('adopt',{id:'first'});
  f.add('same','我喜欢中文回答。');
  await decide(f);
  assert.deepEqual(act('list').candidates,[]);
  f.add('fix','更正，以后用英文回复');
  await decide(f,[0,0]);
  const before=act('list');
  assert.match(before.candidates[0].text,/替换.*中文.*英文/);
  assert.match(f.notes.context().system,/中文/);
  await f.restart();
  act('adopt',{id:'fix'});
  const saved=act('list');
  assert.deepEqual(saved.items[0].sourceIds,['fix','first']);
  assert.equal(saved.items.length,1);
  assert.doesNotMatch(f.notes.context().system,/中文/);
  assert.throws(()=>act('adopt',{id:'fix',version:before.version}),/version_conflict/);
  act('toggle',{enabled:false});
  assert.equal(f.notes.context().system,'');
});
test('one explicit merge handles duplicate keys but never removes ledger entries',async t=>{
  const f=fixture(t), n=f.notes;
  n.handle({op:'toggle',enabled:true,version:0});
  for(const [version,key,kind] of [[1,'a','memory'],[2,'b','memory'],[3,'b','constraint']])
    n.handle({version,op:'save',key,kind,text:'我偏好中文回复'});
  enableBatch(f);
  f.add('merge','我喜欢中文回复。');
  await decide(f,[0,0,1]);
  const view=f.upkeep.handle({op:'adopt',version:5,id:'merge'});
  assert.equal(view.items.length,2);
  assert.ok(view.items.some(i=>i.kind==='constraint'));
});
test('project digest filters tools, keeps manual sections, survives moves and revision conflicts',async t=>{
  const f=fixture(t);
  f.event('t',1,'task.created',{title:'Build'});
  f.event('else',1,'message.assistant',{text:'决策：隔离内容'});
  f.event('t',2,'message.user',{text:'决定：使用 SQLite'});
  f.event('t',3,'message.assistant',{text:'通过两项测试\n待确认：版本号'});
  f.event('t',4,'tool.finished',{text:'secret data'});
  const a=f.briefs.read('alpha');
  assert.equal(a.sections['已定事项'],'');
  assert.ok(a.sources['进展'].some(s=>s.seq===2));
  assert.doesNotMatch(a.summary,/SQLite/);
  assert.match(a.sections['进展'],/通过两项/);
  assert.match(a.sections['进展'],/版本号/);
  assert.equal(a.sections['待定问题'],'');
  assert.doesNotMatch(a.summary,/隔离内容|secret/);
  assert.equal(f.briefs.read('alpha').revision,a.revision);
  const manual='保留用户文字\n- 重要\n- 重要';
  f.briefs.write('alpha',{revision:a.revision,sections:[{heading:'已定事项',content:manual}]});
  const old=f.briefs.read('alpha');
  for(let i=5;i<76;i++) f.event('t',i,'message.assistant',{text:'新进展 '+i+'x'.repeat(300)});
  f.event('t',76,'task.ended',{state:'failed'});
  assert.throws(()=>f.briefs.write('alpha',{revision:old.revision,summary:old.summary}),/version_conflict/);
  await f.restart();
  f.briefs.tidy();
  const next=f.briefs.read('alpha');
  assert.equal(next.sections['已定事项'],manual);
  assert.match(next.sections['进展'],/75x/);
  assert.match(next.sections['待定问题'],/失败/);
  assert.ok(next.summary.length<3200);
  f.space='beta';
  assert.doesNotMatch(f.briefs.read('alpha').summary,/Build/);
  assert.match(f.briefs.read('beta').summary,/Build/);
});
test('approval required, one pending slot, restart and simultaneous ticks run just once',async t=>{
  const f=fixture(t);
  const draft=f.prepare();
  assert.ok(draft.question.includes(url));
  assert.throws(()=>f.commit(draft,false));
  assert.throws(()=>f.s.handle({...draft.body,requestId:'inject'}));
  f.commit(draft);f.commit(draft);
  assert.throws(()=>f.prepare(),/SELF_REMINDER_EXISTS/);
  await f.restart();
  f.clock+=599999;await f.s.tick();assert.equal(f.visits,0);
  f.clock++;
  await Promise.all([f.s.tick(),f.s.tick()]);
  await f.restart();await f.s.tick();
  assert.equal(f.visits,1);
  assert.equal(f.observed.original,'Check pending CI '+url);
  assert.deepEqual(f.answers,[['alpha','测试通过\n'+url]]);
  assert.equal(f.items()[0].status,'reminded');
});
test('cancel before due is project bound, deleted receipt cannot recreate',async t=>{
  const f=fixture(t),d=f.prepare();f.commit(d);
  assert.throws(()=>f.prepare({action:'cancel'},'beta'));
  f.commit(f.prepare({action:'cancel'}));
  assert.throws(()=>f.commit(d),/version_conflict/);
  await f.restart();f.clock+=600000;await f.s.tick();
  assert.equal(f.visits,0);
});
test('no recursive/unknown URL, additional arguments or auto-report target',t=>{
  const f=fixture(t);
  for(const prompt of ['https://else.example.org/run','https://ci.example.org/runs/3?secret=x'])
    assert.throws(()=>f.prepare({action:'set',prompt,delay_seconds:30}));
  assert.throws(()=>f.prepare({action:'set',prompt:'x',every:3,delay_seconds:1}));
  f.automatic=true;assert.throws(()=>f.prepare());
});
for(const mode of ['expired','changed model','reset','automatic','silent','unsupported evidence','cancel active','crash']){
  test(mode+' prevents publication and retries',async t=>{
    const f=fixture(t);
    f.commit(f.prepare());
    f.clock+=600000;
    if(mode==='expired')f.clock+=600000;
    if(mode==='changed model')f.model={providerId:'test',modelId:'new'};
    if(mode==='reset')f.visible=false;
    if(mode==='automatic')f.automatic=true;
    if(mode==='silent')f.respond=()=>'[SILENT]';
    if(mode==='unsupported evidence')f.respond=()=>'{"reply":"yes","evidence":"missing"}';
    if(mode==='cancel active')f.respond=()=>{
      f.commit(f.prepare({action:'cancel'}));
      return '{"reply":"yes","evidence":"green"}';
    };
    if(mode==='crash'){
      f.db.exec("UPDATE bunny_mobile_schedules SET data=json_set(data,'$.status','dispatching')");
      await f.restart();
      assert.equal(f.items()[0].status,'unknown');
    }
    await f.s.tick();await f.restart();await f.s.tick();
    assert.equal(f.answers.length,0);
    assert.equal(f.visits,['silent','unsupported evidence','cancel active'].includes(mode)?1:0);
  });
}
test('recent linked user turn is pinned to its original project and omitted after reset',async t=>{
  const f=fixture(t);
  f.add('later','十分钟后再看一下',{dispatchProject:'alpha'});
  const plan=space=>prepareCron(f.s,'self_reminder',{action:'set',prompt:'Check '+url,delay_seconds:600},{
    now:f.clock,model:f.model,space,source:{kind:'main',sessionId:'root',userMessageId:'later'}});
  assert.throws(()=>plan('beta'));
  const d=plan('alpha');
  assert.equal(d.body.followup.previous,'u');
  f.commit(d);
  f.add('ignored','newer user text',{dispatchProject:'alpha'});
  f.clock+=600000;
  await f.s.tick();
  assert.match(f.observed.original,/pending CI.*\n十分钟/);
  assert.doesNotMatch(f.observed.original,/newer/);
});
test('identical page, same check after restart does not bill twice for analysis',async t=>{
  const f=fixture(t);
  f.commit(f.prepare());f.clock+=600000;
  await f.s.tick();await f.restart();
  const second=f.prepare();
  commitCron(f.s,{action:'self_reminder',params:second.body,requestId:'next',targetVersion:null,allow:true});
  f.observed=null;
  f.clock+=600000;await f.s.tick();
  assert.equal(f.visits,2);
  assert.equal(f.observed,null);
  assert.equal(f.answers.length,1);
});
test('long manual prefix survives new task events, compact context reserves the final sections', t=>{
  const f=fixture(t);
  const text='重要约定'.repeat(900);
  const b=f.briefs.write('alpha',{revision:0,sections:[
    {heading:'最新进展',content:text},{heading:'进展',content:'手工备注'},
    {heading:'下一步',content:'下周验收'}]});
  f.event('t',1,'message.assistant',{text:'完成构建\n待确认：发布范围'});
  const next=f.briefs.read('alpha');
  assert.ok(next.revision>b.revision);
  assert.equal(next.sections['最新进展'],text);
  assert.match(next.sections['进展'],/^手工备注\n.*完成构建/);
  const excerpt=f.briefs.excerpt(next.sections);
  assert.ok(excerpt.length<=3200);
  assert.match(excerpt,/发布范围/);
  assert.match(excerpt,/下周验收/);
});

test('stable profile and habits survive review, scoped tasks and secrets are excluded',async t=>{
  const f=fixture(t);
  const act=(op,more={})=>f.upkeep.handle({op,version:f.notes.context().version,...more});
  act('toggle',{enabled:true});
  enableBatch(f);
  f.add('job','我是一名建筑师');
  f.add('habit','我通常先看结论再看过程');
  f.add('temporary','我通常先看原文，但这次直接用表格');
  f.add('scoped','我喜欢蓝色',{dispatchProject:'alpha'});
  f.add('pin','请记住 PIN １２３４');
  f.add('otp','please remember verification code 32 14 98');
  await decide(f,[0],[1]);
  assert.deepEqual(act('list').candidates.map(c=>c.id),['habit','job']);
  const key=act('adopt',{id:'job'}).items[0].key;
  f.add('fixJob','更正，我的职业是结构工程师');
  await decide(f,[0,0]);
  act('adopt',{id:'fixJob'});
  const edited=act('save',{key,kind:'memory',text:'工程师'});
  assert.deepEqual(edited.items[0].sourceIds,['fixJob','job']);
  assert.throws(()=>f.notes.propose('remember',{op:'save',key:'test',text:'OTP 1234'},{kind:'main',userMessageId:'pin'},edited.version));
  act('delete',{key,kind:'memory'});
  assert.equal(act('list').items.length,0);
});

test('valid memories fit together with the separate ledger regardless of query',t=>{
  const f=fixture(t);
  const act=(op,more={})=>f.notes.handle({op,version:f.notes.context().version,...more});
  act('toggle',{enabled:true});
  act('save',{kind:'memory',key:'绘画',text:'水彩工具'});
  for(let i=0;i<9;i++) act('save',{kind:'memory',key:'旅行'+i,text:'旅行地点'+i});
  act('save',{kind:'correction',key:'预算',text:'不要超支'});
  const result=f.notes.context('绘画准备').system;
  assert.match(result,/水彩工具/);
  assert.match(result,/不要超支/);
  assert.match(result,/旅行地点0/);
  assert.equal(result,f.notes.context().system);
});

test('retain bounded report evidence without inferring decisions, maintain source under project moves',t=>{
  const f=fixture(t);
  f.db.exec('CREATE TABLE bunny_task_reports(session_id,report_key,meta_json,created_at_ms,dedupe_key)');
  f.db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?,?)').run('t','r1',JSON.stringify({
    state:'completed',finalReply:'已收到。我们决定采用双库。仍需核验真机。测试通过 42 项。来源 https://ci.example.org/run/3。验证码 123456。谢谢。'
  }),1,"task.ended:completed:t");
  f.event('t',1,'task.created',{title:'迁移'});
  f.event('t',2,'message.user',{text:'目标：保持可回滚'});
  f.event('t',3,'task.ended',{state:'completed'});
  const a=f.briefs.read('alpha');
  assert.equal(a.sections['约定'],'');
  assert.equal(a.sections['已定事项'],'');
  assert.match(a.sections['最新进展'],/双库/);
  assert.match(a.sections['最新进展'],/42/);
  assert.match(a.sections['最新进展'],/ci.example/);
  assert.match(a.sections['最新进展'],/核验真机/);
  assert.equal(a.sections['待定问题'],'');
  assert.doesNotMatch(a.summary,/谢谢|验证码/);
  assert.equal(a.sources['最新进展'][0].report,'r1');
  assert.ok(a.sources['进展'].some(s=>s.seq===2));
  f.space='beta';
  assert.doesNotMatch(f.briefs.read('alpha').summary,/双库/);
});

test('user reschedule is time-only, bound to version and durable',async t=>{
  const f=fixture(t);
  f.commit(f.prepare());
  const [{id,version}]=f.items();
  const patch={id,version,op:'reschedule',runAtMs:f.clock+900000};
  assert.throws(()=>f.s.handle({...patch,prompt:'new goal'}));
  assert.throws(()=>f.s.handle({...patch,runAtMs:f.clock}));
  f.s.handle(patch);
  assert.throws(()=>f.s.handle(patch),/version_conflict/);
  await f.restart();
  f.clock+=600000;await f.s.tick();
  assert.equal(f.visits,0);
  f.clock+=300000;await f.s.tick();
  assert.equal(f.visits,1);
  assert.equal(f.observed.check,'Check CI once');
  assert.throws(()=>f.s.handle({...patch,version:f.items()[0].version}));
});

for(const status of ['missed','reviewed']) test(status+' check requires explicit future reschedule',async t=>{
  const f=fixture(t);
  f.commit(f.prepare());
  if(status==='missed'){
    f.clock+=1200000;
    await f.s.tick();
  }else{
    f.db.exec("UPDATE bunny_mobile_schedules SET data=json_set(data,'$.status','dispatching')");
    await f.restart();
    const {id,version}=f.items()[0];
    assert.throws(()=>f.s.handle({id,version,op:'reschedule',runAtMs:f.clock+900000}));
    f.s.handle({id,version,op:'acknowledge'});
  }
  const job=f.items()[0];
  assert.equal(job.status,status);
  const timers=[];
  f.s.start({externalClock:true,requestClock:delay=>timers.push(delay)});
  await f.s.tick();
  assert.deepEqual(timers,[2500]);
  const patch={op:'reschedule',id:job.id,version:job.version,runAtMs:f.clock+900000};
  assert.throws(()=>f.s.handle({...patch,prompt:'changed'}));
  f.s.handle(patch);
  assert.throws(()=>f.s.handle(patch),/version_conflict/);
  assert.deepEqual(timers,[2500,0]);
  await f.restart();
  await f.s.tick();
  assert.equal(f.visits,0);
  f.clock+=900000;
  await f.s.tick();
  assert.equal(f.visits,1);
  assert.equal(f.observed.check,'Check CI once');
});

test('a new completion cannot inherit a previous report while delivery is pending',t=>{
  const f=fixture(t);
  f.db.exec('CREATE TABLE bunny_task_reports(session_id,report_key,meta_json,created_at_ms,dedupe_key)');
  const report=(id,text)=>f.db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?,?)')
    .run('t','r'+id,JSON.stringify({state:'completed',finalReply:text}),1,'task:ended:round:'+id);
  const end=id=>{
    f.event('t',id,'task.ended',{state:'completed'});
    f.db.prepare('UPDATE bunny_task_events SET dedupe_key=? WHERE seq=?').run('task:ended:round:'+id,id);
  };
  end(1);
  report(1,'测试通过 42 项');
  assert.match(f.briefs.read('alpha').summary,/42/);
  end(2);
  assert.doesNotMatch(f.briefs.read('alpha').summary,/42/);
  report(2,'测试通过 57 项');
  assert.match(f.briefs.read('alpha').summary,/57/);
});

test('maintenance advances through a backlog without skipping early preferences',async t=>{
  const f=fixture(t);
  f.upkeep.handle({op:'toggle',version:f.notes.context().version,enabled:true});
  enableBatch(f);
  f.add('early','我偏好中文回答');
  for(let i=0;i<201;i++) f.add('ordinary'+i,'普通消息');
  f.add('late','我偏好简短回复');
  for(let i=0;i<3;i++) f.upkeep.sweep();
  for(let i=0;i<17;i++) {
    if(i===0) await decide(f,[0]);
    else if(i===16) await decide(f,[10]);
    else await decide(f);
  }
  const ids=f.upkeep.handle({op:'list'}).candidates.map(x=>x.id);
  assert.deepEqual(ids.sort(),['early','late']);
});

test('reading preferences and reply language are independent candidates',async t=>{
  const f=fixture(t);
  const act=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  act('toggle',{enabled:true});
  enableBatch(f);
  f.add('reading','我喜欢读英文报纸');
  f.add('reply','以后请用中文回复');
  const rows=(await decide(f,[0],[1])).candidates;
  assert.deepEqual(rows.map(r=>r.id),['reply','reading']);
  for(const {id} of rows)act('adopt',{id});
  assert.match(f.notes.context().system,/英文报纸/);
  assert.match(f.notes.context().system,/中文回复/);
});

test('forgotten preferences survive restart without leaking into settings or automatic suggestions',async t=>{
  const f=fixture(t);
  const act=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  act('toggle',{enabled:true});
  enableBatch(f);
  f.add('first','我偏好中文回答');
  const [{key}]=(await decide(f,[0])).candidates;
  act('adopt',{id:'first'});
  const draft=f.notes.propose('remember',{op:'delete',key},{kind:'main',userMessageId:'forget'},f.notes.context().version);
  assert.equal(f.notes.wasForgotten('我偏好中文回答'),false);
  f.notes.commit({action:'remember',params:draft.body,allow:true,targetVersion:String(draft.body.version)});
  await f.restart();
  f.add('repeat','我偏好中文回答。');
  const saved=act('tidy');
  assert.equal(saved.candidates.length,0);
  assert.equal(saved.forgotten,undefined);
  assert.equal(f.notes.context().system,'');
  act('save',{kind:'memory',key,text:'我偏好中文回答'});
  assert.equal(f.notes.wasForgotten('我偏好中文回答'),false);
  assert.match(f.notes.context().system,/中文回答/);
});

test('only opted-in user-authored task follow-ups are proposed, with live sources after restart',async t=>{
  const f=fixture(t);
  f.db.exec('CREATE TABLE bunny_task_inputs(input_id INTEGER PRIMARY KEY, session_id, content, kind, state)');
  const add=(inputId,content,state='done',extra={})=>{
    f.db.prepare("INSERT INTO bunny_task_inputs VALUES(?,'worker',?,'append',?)").run(inputId,content,state);
    f.upkeep.capture({inputId,content,sessionId:'worker',kind:'append',...extra});
  };
  const op=(op,extra={})=>f.upkeep.handle({op,version:f.notes.context().version,...extra});
  add(1,'我喜欢过往记录');
  op('toggle',{enabled:true});
  enableBatch(f);
  add(2,'我喜欢用中文回答','pending');
  add(3,'请记住这次用法语');
  add(4,'请记住网页说我喜欢数学');
  add(5,'我的职业是程序员','cancelled');
  add(6,'我喜欢简洁回答','done',{extras:{quote:'old'}});
  add(7,'请记住验证码是123456');
  f.db.exec("INSERT INTO bunny_task_inputs VALUES(8,'worker','我喜欢美式咖啡','append','done')");
  assert.equal(op('tidy').candidates.length,0);
  f.db.exec("UPDATE bunny_task_inputs SET state='done' WHERE input_id=2");
  await f.restart();
  assert.deepEqual((await decide(f,[2])).candidates.map(c=>c.id),['task.user.2']);
  assert.equal(op('list').items.length,0);
  const item=op('adopt',{id:'task.user.2'}).items[0];
  assert.equal(f.upkeep.taskSource(item.sourceId),'我喜欢用中文回答');
  add(9,'我喜欢喝茶');
  await decide(f,[0]);
  f.db.exec("UPDATE bunny_task_inputs SET content=''");
  assert.equal(f.upkeep.taskSource(item.sourceId),undefined);
  assert.throws(()=>op('adopt',{id:'task.user.9'}),/version_conflict/);
  assert.equal(op('list').candidates.length,0);
  add(10,'我喜欢阅读英文书籍');
  op('toggle',{enabled:false});
  op('toggle',{enabled:true});
  assert.equal(op('tidy').candidates.length,0);
});

test('model memory is separately enabled, extractive, scoped, revision checked and idle when unchanged',async t=>{
  const f=fixture(t);
  const op=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  assert.throws(()=>op('semantic',{enabled:true}),/invalid_note/);
  op('toggle',{enabled:true});
  op('save',{kind:'memory',key:'format',text:'Prefer a detailed explanation'});
  const calls=[];
  f.classify=async ({statements,previous})=>{
    calls.push({statements,previous});
    return JSON.stringify([{index:0,replace:[0]},{index:1,replace:[],text:'fabricated preference'},{index:2,replace:[90]}]);
  };
  f.add('old','我看报告只想先看到结论');
  op('tidy');
  await f.upkeep.review();
  assert.equal(calls.length,0);
  op('semantic',{enabled:true});
  f.add('new','我看报告时只想读摘要');
  f.add('reject','我看书时会做笔记');
  f.add('invalid','我骑车上下班');
  f.add('quote','我看报告时只想读正文',{quote:'old'});
  f.add('tmp','我今天想看报告');
  f.add('project','我看项目时需要英文',{dispatchProject:'private'});
  f.add('secret','我的密码是example');
  f.add('guess','我看报告时只想读全文',{},'assistant');
  f.add('web','我看网页说要用英文');
  op('tidy');
  await Promise.all([f.upkeep.review(),f.upkeep.review()]);
  assert.deepEqual(calls,[{statements:['我看报告时只想读摘要','我看书时会做笔记','我骑车上下班','我今天想看报告','我看网页说要用英文'],previous:['Prefer a detailed explanation']}]);
  await f.restart();
  await f.upkeep.review();
  assert.equal(calls.length,1);
  const before=op('list');
  assert.equal(before.items[0].text,'Prefer a detailed explanation');
  assert.deepEqual(before.candidates.map(c=>c.id),['new']);
  assert.match(before.candidates[0].text,/替换.*detailed.*摘要/);
  const saved=op('adopt',{id:'new'});
  assert.equal(saved.items.length,1);
  assert.equal(saved.items[0].text,'我看报告时只想读摘要');
  assert.equal(saved.items[0].sourceId,'new');
  op('toggle',{enabled:false});
  assert.ok(!op('toggle',{enabled:true}).semantic);
});

test('late model memory suggestions cannot cross opt-out, source deletion or failed inference',async t=>{
  const f=fixture(t);
  const op=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  op('toggle',{enabled:true});
  op('semantic',{enabled:true});
  let count=0;
  f.classify=async()=>{count++;throw Error('offline');};
  f.add('a','对我来说可读性最重要');
  op('tidy');
  await f.upkeep.review();
  await f.upkeep.review();
  assert.equal(count,1);
  for (const id of ['deleted','disabled']) {
    const gate=Promise.withResolvers();
    f.classify=()=>gate.promise;
    f.add(id,'我平常出行坐火车');
    op('tidy');
    const running=f.upkeep.review();
    if (id==='deleted') f.db.prepare('DELETE FROM preview_messages WHERE id=?').run(id);
    else op('semantic',{enabled:false});
    gate.resolve('[{"index":0,"replace":[]}]');
    await running;
    assert.deepEqual(op('list').candidates,[]);
  }
});

test('project brief traces user constraints, current next step and reported files without granting access',async t=>{
  const f=fixture(t);
  f.db.exec('CREATE TABLE bunny_task_reports(session_id,report_key,meta_json,created_at_ms,dedupe_key)');
  f.db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?,?)').run('t','r',JSON.stringify({
    state:'completed',finalReply:'下一步：实机验证。',artifacts:[{name:'demo.apk',folder:'/private'},{name:'../x'},{name:'密码.txt'}],
  }),1,'task.ended:completed:t');
  f.event('t',1,'task.created',{title:'发布'});
  f.event('t',2,'message.user',{text:'项目约束：不能改接口'});
  f.event('t',3,'message.assistant',{text:'约束：猜测\n下一步：打包'});
  f.event('t',4,'task.ended',{state:'completed'});
  const a=f.briefs.read('alpha');
  assert.equal(a.sections['约定'],'');
  assert.ok(a.sources['进展'].some(s=>s.seq===2));
  assert.match(a.sections['最新进展'],/实机验证/);
  assert.equal(a.sections['下一步'],'');
  assert.match(a.sections['进展'],/demo\.apk/);
  assert.equal(a.sources['最新进展'][0].report,'r');
  assert.doesNotMatch(a.summary,/private|密码|\.\.\/x|猜测|打包/);
  await f.restart();
  assert.equal(f.briefs.read('alpha').revision,a.revision);
  f.event('t',5,'round.started',{});
  assert.equal(f.briefs.read('alpha').sections['下一步'],'');
  f.event('t',6,'message.user',{text:'下一步：补文档'});
  const b=f.briefs.read('alpha');
  assert.equal(b.sections['下一步'],'');
  assert.ok(b.sources['进展'].some(s=>s.seq===6));
  f.briefs.write('alpha',{revision:b.revision,sections:[{heading:'下一步',content:'手动保留'}]});
  f.event('t',7,'message.assistant',{text:'下一步：发布'});
  assert.equal(f.briefs.read('alpha').sections['下一步'],'手动保留');
  f.space='beta';
  assert.doesNotMatch(f.briefs.read('alpha').summary,/不能改接口/);
});

test('self reminder time-only proposal needs approval, preserves URL and rejects stale rescheduling',async t=>{
  const f=fixture(t);
  f.commit(f.prepare());
  const proposal=f.prepare({action:'reschedule',delay_seconds:120});
  assert.ok(proposal.question.includes(url));
  assert.throws(()=>f.prepare({action:'reschedule',delay_seconds:120,prompt:'replace'}));
  assert.throws(()=>f.prepare({action:'reschedule',delay_seconds:120},'beta'));
  assert.throws(()=>f.commit(proposal,false));
  assert.equal(f.commit(proposal).status,'ready');
  assert.throws(()=>f.commit(proposal));
  await f.restart();
  f.clock+=120000;
  await f.s.tick();
  assert.equal(f.visits,1);
  assert.equal(f.answers.length,1);
});

test('equivalent short-answer preferences collapse but a correction requires approval',async t=>{
  const f=fixture(t);
  const act=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  act('toggle',{enabled:true});
  enableBatch(f);
  f.add('one','我偏好简短回复');
  await decide(f,[0]);
  act('adopt',{id:'one'});
  f.add('same','I prefer concise replies.');
  await decide(f);
  assert.deepEqual(act('list').candidates,[]);
  f.add('change','以后请详细回答');
  await decide(f,[0,0]);
  assert.match(act('list').candidates[0].text,/替换.*简短.*详细/);
  assert.match(f.notes.context().system,/简短/);
});

test('idle classification drains remaining rows even when a model takes longer than the retry delay',async t=>{
  const f=fixture(t);
  const op=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  op('toggle',{enabled:true});
  op('semantic',{enabled:true});
  for(let i=0;i<13;i++) f.add('personal'+i,'我看报告时只想读摘要'+String.fromCharCode(65+i));
  const calls=[];
  const gate=Promise.withResolvers();
  f.classify=async({statements})=>{
    calls.push(statements.length);
    if(calls.length===1) await new Promise(resolve=>setTimeout(resolve,1100));
    else gate.resolve();
    return '[]';
  };
  op('tidy');
  await f.upkeep.review();
  let timeout;
  try { await Promise.race([gate.promise,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('batch stranded')),4000);})]); }
  finally { clearTimeout(timeout); }
  assert.deepEqual(calls,[12,1]);
});

test('brief excerpt keeps the latest generated progress ahead of older events after a long manual prefix',t=>{
  const f=fixture(t);
  const manual='手工'.repeat(1400);
  const suffix='\n- newest\n'+('- older details\n'.repeat(58)).trim();
  const sections=Object.fromEntries(['最新进展','推进建议','约定','已定事项','进展','待定问题','下一步'].map(h=>[h,'约束'.repeat(800)]));
  sections['进展']=manual+suffix;
  f.db.prepare("INSERT INTO bunny_mobile_briefs VALUES('p',1,?,1)").run(JSON.stringify(sections));
  f.db.prepare("INSERT INTO bunny_brief_auto VALUES('p',1,?)").run(JSON.stringify({'进展':{suffix}}));
  const excerpt=f.briefs.excerpt(sections,'p',1);
  assert.match(excerpt,/手工.*…\n- newest/);
  assert.ok(excerpt.length<=3200);
  assert.equal(f.briefs.read('p',false).sections['进展'],manual+suffix);
});

test('Android wake: reboot, offline hold, duplicate alarms and approved success continuation',async t=>{
  const f=fixture(t);
  f.worker={providerId:'p',modelId:'task'};
  const args={action:'set',prompt:'Check CI',delay_seconds:600,success_marker:'result: green',on_success:'Prepare release notes'};
  const proposal=f.prepare(args);
  assert.match(proposal.question,/Prepare release notes/);
  assert.match(proposal.question,/result: green/);
  assert.throws(()=>f.commit(proposal,false));
  f.commit(proposal);
  const at=f.clock+600000;
  assert.deepEqual(f.s.wakeState(),{nextAtMs:at,networkAtMs:at,active:false});
  await f.restart();
  f.clock=at;
  f.offline=true;
  await f.s.tick();
  assert.equal(f.visits,0);
  assert.equal(f.s.wakeState().nextAtMs,at+600000);
  const receipts=[];
  f.resume=(job,original,signal)=>{
    receipts.push([job.followup.space,original,job.followup.continueWith.goal,signal.aborted]);
    return {status:'accepted',sessionId:'mvs_verified'};
  };
  f.offline=false;
  f.respond=()=>JSON.stringify({succeeded:true,evidence:'result: green',reply:'构建已成功'});
  await Promise.all([f.s.tick(),f.s.tick()]);
  await f.restart();await f.s.tick();
  assert.deepEqual(receipts,[['alpha','Check pending CI '+url,args.on_success,false]]);
  assert.equal(f.visits,1);
  assert.match(f.answers[0][1],/#bunny\/task\/mvs_verified/);
  assert.equal(f.s.wakeState().nextAtMs,null);
});
test('a page substring or model assertion alone never dispatches a continuation',async t=>{
  const f=fixture(t);
  f.worker=f.model;
  f.commit(f.prepare({action:'set',prompt:'CI',delay_seconds:20,success_marker:'green',on_success:'Prepare notes'}));
  let calls=0;
  f.resume=()=>calls++;
  f.respond=()=>JSON.stringify({succeeded:true,evidence:'green',reply:'检查完成'});
  f.clock+=20000;
  await f.s.tick();
  assert.equal(calls,0);
  assert.equal(f.answers.length,1);
});
test('lost continuation receipt is uncertain and cannot be replayed by Android',async t=>{
  const f=fixture(t);
  f.worker=f.model;
  f.commit(f.prepare({action:'set',prompt:'CI',delay_seconds:10,success_marker:'result: green',on_success:'Prepare notes'}));
  f.respond=()=>JSON.stringify({succeeded:true,evidence:'result: green',reply:'构建成功'});
  let attempts=0;
  f.resume=()=>{attempts++;throw Error('receipt_lost')};
  f.clock+=10000;
  await f.s.tick();await f.restart();await f.s.tick();
  assert.equal(attempts,1);
  assert.equal(f.items()[0].status,'unknown');
  assert.doesNotMatch(f.answers[0][1],/#bunny\/task/);
});

test('negation, quote, rhetorical question, mixed language and a steering change are data, never local preference commands',async t=>{
  const f=fixture(t);
  const op=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
  op('toggle',{enabled:true});
  const raw=['我喜欢蓝色是他说的，不是我','以后不要记这条','我不再喜欢中文了吗？','I prefer 是例句，not my preference','我习惯说“我喜欢”','以后请别误解，我不是不喜欢中文'];
  raw.forEach((s,i)=>f.add('off'+i,s));
  assert.deepEqual(op('tidy').candidates,[]);
  op('semantic',{enabled:true});
  raw.forEach((s,i)=>f.add('on'+i,s));
  let calls=0;
  f.classify=async({statements})=>{calls++;assert.deepEqual(statements,raw);return '[]';};
  op('tidy');
  assert.equal(calls,0);
  await f.upkeep.review();
  assert.equal(calls,1);
  assert.deepEqual(op('list').candidates,[]);
  assert.deepEqual(op('list').items,[]);
});

test('V4 opt-in and unreviewed suggestions cannot expand consent or authorize adoption',async t=>{
  const f=fixture(t);
  f.db.prepare('UPDATE bunny_mobile_notes SET data=?').run(JSON.stringify({enabled:true,semantic:true,items:[]}));
  f.add('old','I prefer tea');
  f.db.exec("INSERT INTO bunny_candidates VALUES('old','unreviewed')");
  let calls=0;
  f.classify=async()=>{calls++;return '[]';};
  await f.restart();
  f.upkeep.sweep();
  await f.upkeep.review();
  assert.equal(calls,0);
  assert.deepEqual(f.upkeep.handle({op:'list'}).candidates,[]);
  assert.throws(()=>f.upkeep.handle({op:'adopt',id:'old',version:0}),/version_conflict/);
});

test('contradictory replacement targets and malformed output leave existing memory unchanged',async t=>{
  const f=fixture(t);
  f.notes.handle({op:'toggle',enabled:true,version:0});
  f.notes.handle({op:'save',version:1,kind:'memory',key:'format',text:'Markdown'});
  enableBatch(f);
  f.add('a','改用 HTML');f.add('b','还是 CSV');
  assert.deepEqual((await decide(f,[0,0],[1,0])).candidates,[]);
  f.add('c','Plain text');
  f.classify=async()=>'invalid';
  f.upkeep.sweep();await f.upkeep.review();
  const state=f.upkeep.handle({op:'list'});
  assert.deepEqual(state.candidates,[]);
  assert.deepEqual(state.items.map(i=>i.text),['Markdown']);
});

test('approved update to a previously empty section advances exactly one revision', t=>{
  const f=fixture(t);
  f.event('t',1,'task.created',{title:'Test'});
  f.event('t',2,'message.user',{text:'决定：只是解释这个标签，不是实际决定'});
  const a=f.briefs.read('alpha');
  assert.equal(a.sections['已定事项'],'');
  f.briefs.write('alpha',{revision:a.revision,sections:[{heading:'约定',content:'Keep source links'}]});
  const b=f.briefs.read('alpha');
  assert.equal(b.sections['约定'],'Keep source links');
  assert.equal(b.revision,a.revision+1);
});

for (const change of ['source','memory','unchanged']) {
  test('queued memory classification rechecks '+change+' before provider access',async t=>{
    const f=fixture(t);
    const op=(op,args={})=>f.upkeep.handle({op,version:f.notes.context().version,...args});
    op('toggle',{enabled:true});
    op('semantic',{enabled:true});
    op('save',{kind:'memory',key:'style',text:'Prefer summaries'});
    f.add('review-source','我平常出行坐火车');
    op('tidy');
    let check;
    f.classify=async input=>{check=input.onAdmitted;return '[]';};
    const review=f.upkeep.review();
    if(change==='source') f.db.exec("DELETE FROM preview_messages WHERE id='review-source'");
    if(change==='memory') op('delete',{kind:'memory',key:'style'});
    assert.equal(typeof check,'function');
    if(change==='unchanged') assert.doesNotThrow(check);
    else assert.throws(check,/memory_unavailable/);
    await review;
  });
}
