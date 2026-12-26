// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {normalize} from '../../tools.mjs';
import {admission} from '../../../../tooling/android-node-probe/bunny-ubuntu-inputs.mjs';
import {createUbuntuSessions,recovery,ubuntuQuestion} from '../../../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs';

test('selected ZIP names use literal paths only',()=>{
  const args={path:'input/a.zip',destination:'unpacked'};
  const select=members=>normalize('ubuntu_unzip',{...args,members});
  assert.deepEqual(select(['财务/合计.csv']).args.members,['财务/合计.csv']);
  for(const names of [['..'],['/ab'],['../b'],['a//b'],['a','a'],[],['a\\b'],['a:b']])
    assert.throws(()=>select(names));
});

test('trusted resolver binds whole bundle, cannot replace script or smuggle model resources',()=>{
  const params={skill:'a:b',script:'main.py'};
  const f={path:'assets/a',base64:'NDI=',sha256:createHash('sha256').update('42').digest('hex')};
  const bundle=files=>()=>({source:'pass',files});
  const run=files=>normalize('ubuntu_skill',params,bundle(files));
  assert.notEqual(run([f]).text,run([]).text);
  assert.throws(()=>normalize('ubuntu_skill',{...params,files:[f]},bundle([])));
  for(const file of [{path:'scripts/main.py'},{path:'assets/../x'},{base64:'NDM='},{sha256:'bad'}])
    assert.throws(()=>run([{...f,...file}]));
  assert.throws(()=>run([f,f]));
});

test('under memory pressure admission waits, observes cancellation and gives a bounded reason',async()=>{
  let n=0;
  const send=async()=>{if(++n<3)throw Error('memory_pressure');return 'lease'};
  assert.equal(await admission({pollMs:1})(send,[]),'lease');
  n=0;
  await assert.rejects(admission({waitMs:0})(send,[]),/memory_pressure/);
  const stop=new AbortController();
  const wait=admission({pollMs:1})(send,[],stop.signal);
  stop.abort();
  await assert.rejects(wait,/abort/i);
});

test('normal file operations use task terms, not installation instructions',()=>{
  assert(!ubuntuQuestion('python',{code:'print(42)'}).includes('Ubuntu'));
  assert.match(recovery({error:'nonzero_exit',stderr:'UnicodeDecodeError'}).repair,/gb18030/);
  for(const error of ['denied','cancelled','timeout'])assert.deepEqual(recovery({error}),{});
});

test('file view stays read-only and task-scoped after a plan',async()=>{
  const sessions=createUbuntuSessions();
  const client={async stream({web,onEvent}){
    onEvent({web:{ok:true,ubuntu:true,available:true,lease:web.ubuntu==='status'?'':'L',offset:2}});
  }};
  const run=await sessions.connect({client,model:{},session:'a',attachments:{
    items:[{name:'sum.csv',id:'a',size:2}],store:{range:()=>Buffer.from('42')}}});
  await run.plan({requestId:'perm_01928374',action:'python',params:{code:'pass'}});
  assert.deepEqual(sessions.select('a'),{locked:true,items:[{name:'sum.csv',alias:'sum.csv',size:2}]});
  assert.throws(()=>sessions.select('a',[]),/input_fixed/);
  assert.deepEqual(sessions.select('b'),{items:[]});
  await sessions.release('a');
});

test('a completed lease accepts additional picker bytes once and keeps original aliases',async()=>{
  const sessions=createUbuntuSessions(), sent=[];
  const raw=Buffer.from(JSON.stringify({ok:true,exit_code:0,stdout:'42',stderr:'',truncated:false}));
  let lease='';
  const client={async stream({web,onEvent}){
    sent.push(web);
    if(web.ubuntu==='open')lease='same';
    onEvent({web:{ok:true,ubuntu:true,available:true,lease,offset:2,
      bytes:raw.length,sha256:createHash('sha256').update(raw).digest('hex'),data:raw.toString('base64')}});
  }};
  const connect=()=>sessions.connect({client,model:{},session:'a',attachments:{
    items:[{name:'sum.csv',id:'a',size:2}],store:{range:()=>Buffer.from('42')}}});
  const card={requestId:'perm_01928374',action:'python',params:{code:'pass'}};
  const first=await connect();
  const targetVersion=await first.plan(card);
  const result=await first.execute({...card,targetVersion,allow:true});
  assert.equal(JSON.parse(result).ok,true);
  const {id}=sessions.stage('a',{action:'start',size:2,name:'SUM.csv'});
  sessions.stage('a',{action:'chunk',offset:0,id,data:'NDM='});
  assert.throws(()=>sessions.select('b',[{kind:'picked',id}]));
  const view=sessions.select('a',[{kind:'picked',id}]);
  assert.equal(view.fixed[0].alias,'sum.csv');
  const next=await connect();
  assert.match(next.prompt,/input\/2_SUM.csv/);
  assert.equal(await next.plan({...card,requestId:'perm_01928375'}),targetVersion);
  assert.equal(sent.filter(q=>q.ubuntu==='open').length,1);
  assert.equal(sent.filter(q=>q.ubuntu==='extend').length,1);
  assert.equal(sent.filter(q=>q.ubuntu==='append').at(-1).data,'NDM=');
  assert.equal(sessions.select('a').items.length,2);
  await sessions.release('a');
});
