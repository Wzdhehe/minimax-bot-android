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
