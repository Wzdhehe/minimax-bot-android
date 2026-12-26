// SPDX-License-Identifier: AGPL-3.0-only
// Protocol fixtures only. Real Linux harness in live.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createUbuntuSessions} from '../../../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs';
const card={action:'bash',params:{command:'pwd'},requestId:'perm_0123456789'};
function fixture(){
  const sessions=createUbuntuSessions();
  let lease='',n=0;
  const sends=[];
  const client={async stream({web,onEvent}){
    sends.push(web.ubuntu);
    if(web.ubuntu==='open')lease='lease'+(++n);
    if(web.ubuntu==='release')lease='';
    const offset=web.ubuntu==='append'?web.offset+Buffer.from(web.data,'base64').length:0;
    onEvent({web:{ok:true,ubuntu:true,available:true,offset,lease}});
  }};
  return {sessions,sends,expire:()=>{lease='';},
    connect:(attachments={items:[]})=>sessions.connect({client,model:{},session:'t',attachments})};
}
test('no native bundle means no registration',async()=>{
  const client={stream:async({onEvent})=>onEvent({web:{ubuntu:true,ok:false,error:'not_bundled'}})};
  assert.equal(await createUbuntuSessions().connect({client,model:{},session:'t'}),null);
});
test('large authorized ZIP only travels in bounded frames, not in the prompt',async()=>{
  const f=fixture();
  let bytes=0;
  const item={id:'lf_attachment',kind:'reference',size:64*1024*1024,name:'input.zip'};
  const grant=await f.connect({items:[item],provider:{async read(id,pos,n){
    assert.equal(id,item.id);assert.equal(pos,bytes);assert(n<=49152);
    bytes+=n;
    return Buffer.alloc(n,42);
  }}});
  await grant.plan(card);
  assert.equal(bytes,item.size);
  assert(grant.prompt.includes('input.zip') && grant.prompt.length<1024);
  const later=await f.connect({items:[{...item,id:'lf_changed'}]});
  await assert.rejects(later.plan(card),/input_fixed/);
  assert.equal(f.sends.filter(name=>name==='open').length,1);
});
test('expired lease cannot be used to replay an approved command',async()=>{
  const f=fixture(),first=await f.connect();
  const targetVersion=await first.plan(card);
  f.expire();
  const next=await f.connect();
  assert.match(next.prompt,/lost/);
  const result=JSON.parse(await next.execute({...card,allow:true,targetVersion}));
  assert.equal(result.error,'workspace_lost');
  assert.deepEqual(f.sends,['status','open','plan','status']);
});
test('oversize and ambiguous inputs are denied before opening a workspace',async()=>{
  const f=fixture();
  const item={size:192*1024*1024+1,id:'lf_input',name:'file.zip'};
  for(const items of [[item],[item,item],[{...item,size:null}]]){
    const grant=await f.connect({items});
    await assert.rejects(grant.plan(card),/input_budget/);
  }
  assert.deepEqual(f.sends,['status','status','status']);
});

test('expired picker lease requests reselection and accepts a fresh file',async()=>{
  const f=fixture();
  const select=()=>{
    const {id}=f.sessions.stage('t',{action:'start',name:'input.txt',size:1});
    f.sessions.stage('t',{action:'chunk',offset:0,data:'YQ==',id});
    f.sessions.select('t',[{kind:'picked',id}]);
  };
  select();
  await (await f.connect()).plan(card);
  f.expire();
  const next=await f.connect();
  await assert.rejects(next.plan(card),/workspace_lost/);
  assert.deepEqual(f.sessions.select('t').items,[]);
  select();
  await (await f.connect()).plan(card);
  assert.equal(f.sends.filter(op=>op==='append').length,2);
});

test('status does not open a workspace, first denial releases only its own pending lease',async()=>{
  const f=fixture();
  for(let n=0;n<10;n++)await f.connect();
  assert.deepEqual(f.sends,Array(10).fill('status'));
  const first=await f.connect();
  const targetVersion=await first.plan(card);
  const next=await f.connect();
  await next.denied({...card,targetVersion:'stale'});
  assert(!f.sends.includes('release'));
  await next.denied({...card,targetVersion});
  await f.sessions.release('t');
  assert.deepEqual(f.sends.slice(11),['open','plan','status','release']);
  assert(!f.sends.includes('run'));
});

test('task end during native admission releases a late lease before uploading or planning',async()=>{
  const sessions=createUbuntuSessions(), sent=[];
  const client={async stream({web,onEvent}){
    sent.push(web.ubuntu);
    if(web.ubuntu==='open')await sessions.release('t');
    if(web.ubuntu==='release')assert.equal(web.lease,'late');
    onEvent({web:{ok:true,ubuntu:true,available:true,lease:web.ubuntu==='open'?'late':''}});
  }};
  const task=await sessions.connect({client,model:{},session:'t',attachments:{items:[]}});
  await assert.rejects(task.plan(card),/abort/i);
  assert.deepEqual(sent,['status','open','release']);
});

test('first plan failure immediately frees the slot without an execution',async()=>{
  const sessions=createUbuntuSessions(), sent=[];
  const client={async stream({web,onEvent}){
    sent.push(web.ubuntu);
    if(web.ubuntu==='plan')throw Error('invalid_request');
    onEvent({web:{ok:true,ubuntu:true,available:true,lease:web.ubuntu==='open'?'first':''}});
  }};
  const task=await sessions.connect({client,model:{},session:'t',attachments:{items:[]}});
  await assert.rejects(task.plan(card),/invalid_request/);
  assert.deepEqual(sent,['status','open','plan','release']);
});
