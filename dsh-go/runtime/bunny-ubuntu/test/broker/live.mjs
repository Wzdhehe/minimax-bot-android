// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic model and UI, real production coordinator, SQL, Main lease broker,
// Linux QEMU process and ARM64 guest. No Android framework or Binder here.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createUbuntuSessions} from '../../../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs';
import {createAttachmentStore} from '../../../../tooling/android-node-probe/bunny-attachments.mjs';
import {createDeliverableStore} from '../../../../tooling/android-node-probe/bunny-files.mjs';
import {coordinate} from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import {validatePermissionCard} from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import {createBunnyTaskEventRecorder,createBunnyTaskEventStore} from '../../../minimax-bot-host/bunny-task-events.mjs';
const [dir,qemu,jar]=process.argv.slice(2);
const child=spawn('java',[...(process.env.TEST_BROKER_CP?['-Dubuntu.test.nativeBroker=true']:[]),'-cp',dir+'/classes:'+jar+':'+(process.env.TEST_BROKER_CP||''),'bunny.ubuntu.Host',dir,qemu],{stdio:['pipe','pipe','inherit']});
const exit=once(child,'exit');
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
async function send(q){
  child.stdin.write(JSON.stringify(q)+'\n');
  return JSON.parse((await lines.next()).value);
}
const db=new DatabaseSync(':memory:');
db.transaction=fn=>(...args)=>{
  db.exec('BEGIN');
  try{const out=fn(...args);db.exec('COMMIT');return out;}
  catch(e){db.exec('ROLLBACK');throw e;}
};
const store=createDeliverableStore({db}),attachments=createAttachmentStore({db});
const bytes=Buffer.from('price\n7\n35\n'+'0\n'.repeat(60000));
const file=attachments.begin({name:'价格.csv',mime:'text/csv',size:bytes.length});
attachments.chunk({id:file.id,data:bytes.toString('base64')});
const item=attachments.finish({id:file.id});
const sessions=createUbuntuSessions();
const extra=store.publishUbuntu('second.csv',Buffer.from('n\n8\n'),'task:other');
let skills;
if(process.env.TEST_SKILLS){
  const {mobilePlugins}=await import('../../../../tooling/bunny-plugins/mobile.generated.mjs');
  const {createRequire}=await import('node:module');
  const {zipSync,strToU8}=createRequire(new URL('../../../../tooling/bunny-plugins/package.json',import.meta.url))('fflate');
  const manager=await mobilePlugins(db);
  const manifest={schemaVersion:1,name:'demo',version:'1.0.0',author:'Fixture',description:'Inspect files',icon:'icon.png',category:'Other',exampleQueries:[],apps:[],mcpServers:[],skills:['skills/demo/SKILL.md']};
  const raw=zipSync({
    '.minimax-plugin/plugin.json':strToU8(JSON.stringify(manifest)), 'icon.png':strToU8('icon'),
    'skills/demo/SKILL.md':strToU8('---\nname: demo\ndescription: Inspect files\n---\nSample'),
    'skills/demo/scripts/demo.py':strToU8('import sys, helper;print(sys.argv[1],helper.count())'),
    'skills/demo/scripts/helper.py':strToU8('from pathlib import Path; count=lambda:int((Path(__file__).parent.parent/"templates"/"answer.txt").read_text())'),
    'skills/demo/templates/answer.txt':strToU8('42'),
    'skills/demo/requirements.txt':strToU8('openpyxl==3.1.5\npypdf==6.4.2'),
    'skills/demo/scripts/demo.sh':strToU8('test -f "$BUNNY_SKILL_DIR/templates/answer.txt" && echo "$1"'),
  });
  await manager.request({op:'install',kind:'local',bytes:Buffer.from(raw).toString('base64')});
  await manager.request({op:'enable',id:'plugin:demo',enabled:true});
  skills=manager.turn('session1','task');
  const args={name:'demo:demo'};
  assert.equal(skills.bundle(args.name,'demo.py'),undefined);
  assert.equal(JSON.parse(await skills.load(args,read=>read(args))).ok,true);
}
const session='session1';
const chosen=sessions.stage(session,{action:'start',name:'extra.txt',size:2});
sessions.stage(session,{action:'chunk',id:chosen.id,offset:0,data:'NDI='});
sessions.select(session,[{kind:'library',id:extra.id,version:extra.version},{kind:'picked',id:chosen.id}],store);
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
let op,seen,plan,started,finished,round=0,dropOnce=true,runs=0,reads=0;
const events=createBunnyTaskEventStore({rawDb:db});
const recorder=createBunnyTaskEventRecorder({events});
const client={async stream({web,request,onEvent}){
  if(web){
    if(web.ubuntu==='plan')plan=web;
    const result=await send(web);
    if(web.ubuntu==='run')runs++;
    if(web.ubuntu==='take'){
      reads++;
      if(dropOnce){dropOnce=false;throw Object.assign(Error('lost final block'),{code:'ECONNRESET'});}
    }
    return onEvent({web:result});
  }
  assert(!JSON.stringify(request).includes(bytes.toString('base64').slice(0,200)));
  assert(JSON.stringify(request).length<60000);
  const tools=request.tools.map(t=>t.function.name);
  assert.equal(new Set(tools).size,tools.length);
  assert(tools.includes('python')&&tools.includes('run_code'));
  seen=JSON.stringify(request);
  const delta=op?{tool_calls:[{id:'call_1',function:{name:op.name,arguments:JSON.stringify(op.args)}}]}:{content:'done'};
  onEvent({choices:[{delta}]});
}};
async function turn(permission,items=[]){
  const a={items,store:attachments};
  const ubuntu=await sessions.connect({client,model,session,attachments:a,store,mode:'auto',resolveSkill:skills?.bundle});
  const run={role:'task',permissionMode:'auto',ubuntu,permission,model,source:{kind:'task',sessionId:session}};
  const id='r'+(++round);
  await coordinate(run,{client,mobileSkills:skills,input:[{role:'user',content:'Process the file'}],check(){},
    files:{store,attachments:a,taskSource:'task:'+session},onToolCall(e){
      recorder.toolCall(session,id,e);
      if(e.phase==='started')started=e;
      else finished=e;
    }},()=>{});
  return run;
}
async function execute(name,args,items=[]){
  op={name:name==='ubuntu_skill'?'skill_run':name,args};
  const ask=(await turn(undefined,items)).ask;
  const card=validatePermissionCard(ask.permission);
  assert.equal(plan.approval,card.requestId);
  const unapproved=await send({...plan,ubuntu:'run'});
  assert(!unapproved.ok);
  const ui=await send({testUi:true,session,mode:'auto',remember:round===1,approval:card.requestId});
  assert.equal(ui.automatic,name==='python' && round>1 && !restarted && !extended);
  if(!restarted)assert(ui.review.includes('second.csv') && ui.review.includes('attachment.csv') && ui.review.includes('extra.txt'));
  assert(ui.review.includes(plan.text));
  if(name==='ubuntu_skill'){
    assert(ui.review.includes('count=lambda:')&&ui.review.includes('templates/answer.txt'));
    assert(!seen.includes('count=lambda:'));
  }
  assert.equal((await send({...plan,ubuntu:'run',text:'{}'})).error,'approval_changed');
  op=null;
  await turn({...card,allow:true});
  assert.equal(started.name,name);
  assert.equal(finished.phase,'finished');
  assert(!(await send({...plan,ubuntu:'run'})).ok);
  return JSON.parse(finished.result);
}
let restarted=false,extended=false;
try{
  const fail=await execute('python',{code:'print(1/0)'},[item]);
  assert.equal(runs,1);assert.equal(reads,2);assert(fail.repair);
  assert.equal(fail.exit_code,1);assert(seen.includes('ZeroDivisionError'));
  const result=await execute('python',{code:"import csv; assert open('input/extra.txt').read()=='42' and open('input/second.csv').read().strip().endswith('8'); n=sum(int(r['price']) for r in csv.DictReader(open('input/attachment.csv'))); print(n);open('sum.csv','w').write(str(n))"});
  assert.equal(result.stdout,'42\n');assert.equal(result.stderr,'');
  const another=await send({...plan,session:'another',ubuntu:'take',offset:0});
  assert(!another.ok);
  assert.equal((await send({...plan,ubuntu:'append',offset:bytes.length,data:'eA=='})).error,'input_fixed');
  if(skills){
    for(const script of ['demo.py','demo.sh']){
      const literal='ARG with spaces';
      const r=await execute('ubuntu_skill',{skill:'demo:demo',script,arguments:[literal]});
      assert.equal(r.stdout,script.endsWith('.py')?literal+' 42\n':literal+'\n', JSON.stringify(r));
    }
    console.log('PASS enabled plugin to real guest Python and shell');
  }
  const missing=await execute('ubuntu_export',{path:'missing.csv'});
  assert.equal(missing.error,'artifact_unavailable');
  const file=await execute('ubuntu_export',{path:'sum.csv'});
  assert(file.ok && store.read(file.id).text==='42');
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE type='artifact.delivered'").get().n,1);
  const write=await execute('python',{code:"from PIL import Image;Image.new('RGB',(32,32)).save('image.png')"});
  assert.equal(write.exit_code,0);
  const png=await execute('ubuntu_export',{path:'image.png'});
  const meta=store.read(png.id);
  assert(meta.binary && !meta.text && !seen.includes('iVBOR'));
  const part=store.handle({op:'binaryPart',id:png.id,offset:0,version:meta.version});
  assert(part.data.startsWith('iVBOR'));
  assert.throws(()=>store.publishUbuntu('image.png',Buffer.from(part.data,'base64'),'task:session1'),/target_exists/);
  store.handle({op:'trashFile',id:png.id,version:meta.version});
  assert.throws(()=>store.handle({op:'binaryPart',id:png.id,version:meta.version,offset:0}));
  const trash=store.handle({op:'listTrash'}).items[0];
  store.handle({op:'restoreTrash',id:trash.id,version:trash.version});
  const restored=store.read(png.id);
  assert.equal(store.handle({op:'binaryPart',id:png.id,version:restored.version,offset:0}).data,part.data);
  store.handle({op:'trashFile',id:png.id,version:restored.version});
  const purge=store.handle({op:'listTrash'}).items[0];
  store.handle({op:'purgeTrash',id:purge.id,version:purge.version});
  assert.equal(db.prepare('SELECT count(*) AS n FROM ubuntu_binary').get().n,0);
  const docs=await execute('python',{code:"from docx import Document;from pptx import Presentation;d=Document();d.add_paragraph('42');d.save('result.docx');p=Presentation();p.slides.add_slide(p.slide_layouts[0]);p.save('result.pptx')"});
  assert.equal(docs.exit_code,0,JSON.stringify(docs));
  for(const name of ['result.docx','result.pptx']){
    const out=await execute('ubuntu_export',{path:name});
    assert(out.ok,JSON.stringify(out));
    const row=store.read(out.id);
    assert(row.binary && !row.text && row.size>10000 && !seen.includes('UEsDB'));
  }
  console.log('PASS lost frame recovered once, Word + PowerPoint delivered');
  const late=store.publishUbuntu('late.csv',Buffer.from('8'+' '.repeat(96*1024)),'task:other');
  const selected=sessions.select(session,[{kind:'library',id:late.id,version:late.version}],store);
  assert.equal(selected.fixed.length,3);
  extended=true;
  const sum=await execute('python',{code:"print(int(open('sum.csv').read())+int(open('input/late.csv').read()))"});
  assert.equal(sum.stdout,'50\n',JSON.stringify(sum));
  console.log('PASS additional input requires fresh approval and preserves old work');
  await send({testCrash:true});
  const after=await execute('bash',{command:'pwd'});
  assert(!after.ok);
  await sessions.release(session);
  restarted=true;
  const fresh=await execute('python',{code:"import os;print(os.listdir('input'),os.path.exists('sum.csv'))"});
  assert.equal(fresh.stdout,'[] False\n');
  console.log('PASS real coordinator → TaskBroker → QEMU: approval, CSV, repair, text and PNG delivery, process death and restart');
}finally{await sessions.release(session);child.stdin.end();await exit;db.close();}
