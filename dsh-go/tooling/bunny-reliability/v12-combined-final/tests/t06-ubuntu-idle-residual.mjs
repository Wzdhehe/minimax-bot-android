// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createUbuntuSessions,ubuntuQuestion,recovery,isUbuntu} from '../../../android-node-probe/bunny-ubuntu-runtime.mjs';
import {permissionRequired} from '../../../android-node-probe/bunny-actions.mjs';
import {runtimeDiagnostics} from '../../../android-node-probe/bunny-runtime-diagnostics.mjs';

const model={providerId:'p',modelId:'m'};

function ubuntuClient(){
  const calls=[];let leaseSeq=0;const leases=new Map();let available=true;
  const hash=Buffer.from(JSON.stringify({ok:true,exit_code:0,output:'pwd-ok',truncated:false}));
  const client={calls,setAvailable(v){available=v;},get leases(){return leases;},
    async stream({web,onEvent,signal}){
      assert.equal(web.ubuntu!==undefined,true);
      const q=web;
      calls.push({...q});
      const reply=v=>onEvent({web:{ubuntu:true,ok:true,...v}});
      if(q.ubuntu==='status'){if(!available)return reply({available:false});return reply({available:true,lease:leases.get(q.session)?.lease??null});}
      if(q.ubuntu==='open'){const lease='lease-'+(++leaseSeq);leases.set(q.session,{lease,inputs:q.inputs,released:false});return reply({lease});}
      if(q.ubuntu==='plan'){return reply({});}
      if(q.ubuntu==='release'){const row=[...leases.values()].find(x=>x.lease===q.lease);if(row)row.released=true;return reply({});}
      if(q.ubuntu==='run')return reply({bytes:hash.length,sha256:createHash('sha256').update(hash).digest('hex')});
      if(q.ubuntu==='take'){const part=hash.subarray(q.offset,q.offset+49152);return reply({data:part.toString('base64')});}
      throw Error('unexpected ubuntu op '+q.ubuntu);
    }};
  return client;
}

test('Ubuntu on-demand: unavailable guest stays offline, approved plan/execute works, denial and lost lease reclaim',async t=>{
  assert.equal(isUbuntu('bash'),true);assert.equal(isUbuntu('ubuntu_read'),true);
  for(const mode of ['default','auto','bypassPermissions'])
    assert.equal(permissionRequired(mode,'bash',{command:'pwd'})?.highRisk,true,'ubuntu always gated '+mode);
  const q=ubuntuQuestion('bash',{command:'rm -rf /work/tmp'});
  assert.match(q,/运行 Shell/);assert.match(q,/离线执行/);
  const rec=recovery({error:'nonzero_exit',stderr:'UnicodeDecodeError'});
  assert.match(rec.repair,/encoding/);
  assert.match(recovery({error:'nonzero_exit',stderr:'FileNotFoundError'}).repair,/ubuntu_glob/);
  assert.match(recovery({error:'workspace_lost'}).repair,/Temporary files are gone/);
  assert.match(recovery({error:'artifact_unavailable'}).repair,/regular top-level/);
  assert.deepEqual(recovery({error:'unknown'}),{});

  const client=ubuntuClient();
  const sessions=createUbuntuSessions();
  const base={client,model,session:'task-1',attachments:{items:[],store:{}},store:null};
  client.setAvailable(false);
  assert.equal(await sessions.connect({...base,resolveSkill:()=>true}),null);
  assert.equal(client.leases.size,0);
  client.setAvailable(true);
  const conn=await sessions.connect({...base,resolveSkill:()=>true});
  assert.ok(conn);
  assert.ok(conn.tools.some(x=>x.name==='bash')&&conn.tools.some(x=>x.name==='ubuntu_skill'));
  assert.match(conn.prompt,/managed offline workspace/);
  assert.match(conn.prompt,/Temporary files expire at task end or after 45s idle/);
  const card={requestId:'perm_ubuntu-0001',action:'bash',params:{command:'pwd'},source:{kind:'task',sessionId:'task-1'},expiresAt:Date.now()+60000};
  const lease=await conn.plan(card);
  assert.equal(lease,'lease-1');
  assert.equal(client.leases.get('task-1').inputs.length,0);
  assert.ok(client.calls.some(x=>x.ubuntu==='open'));
  assert.ok(client.calls.some(x=>x.ubuntu==='plan'&&x.lease==='lease-1'&&x.approval==='perm_ubuntu-0001'));
  const result=JSON.parse(await conn.execute({...card,allow:true,targetVersion:lease}));
  assert.equal(result.ok,true);assert.equal(result.output,'pwd-ok');assert.equal(result.untrusted,true);
  assert.ok(client.calls.some(x=>x.ubuntu==='run'&&x.approval==='perm_ubuntu-0001'));
  assert.ok(client.calls.some(x=>x.ubuntu==='take'));
  const conn2=await sessions.connect({...base,session:'task-2'});
  const card2={...card,requestId:'perm_ubuntu-0002',source:{kind:'task',sessionId:'task-2'}};
  const lease2=await conn2.plan(card2);
  assert.equal(lease2,'lease-2');
  await conn2.denied({requestId:'perm_ubuntu-0002',targetVersion:lease2});
  const releaseCall=client.calls.filter(x=>x.ubuntu==='release');
  assert.ok(releaseCall.some(x=>x.lease==='lease-2'));
  const staleResult=JSON.parse(await conn2.execute({...card2,allow:true,targetVersion:lease2}));
  assert.equal(staleResult.ok,false);
  assert.ok(['denied','workspace_lost'].includes(staleResult.error));
  assert.ok(!client.calls.some(x=>x.ubuntu==='run'&&x.approval==='perm_ubuntu-0002'));
  const conn3=await sessions.connect({...base,session:'task-3'});
  const card3={...card,requestId:'perm_ubuntu-0003',source:{kind:'task',sessionId:'task-3'}};
  const lease3=await conn3.plan(card3);
  client.leases.set('task-3',{lease:'lease-expired',released:false});
  const afterIdle=await sessions.connect({...base,session:'task-3'});
  assert.match(afterIdle.prompt,/previous workspace expired/);
  const expiredResult=JSON.parse(await afterIdle.execute({...card3,allow:true,targetVersion:lease3}));
  assert.equal(expiredResult.ok,false);
  assert.equal(expiredResult.error,'workspace_lost');
  assert.ok(!client.calls.some(x=>x.ubuntu==='run'&&x.approval==='perm_ubuntu-0003'));
  await sessions.release('task-1');
  await sessions.release('task-3');
});

test('Node idle residual: staging unref timer, diagnostics sampler and plugin store exit without keeping process alive',async()=>{
  const root=fileURLToPath(new URL('../../../..',import.meta.url));
  const script="import {staging} from './tooling/android-node-probe/bunny-ubuntu-inputs.mjs';\nimport {runtimeDiagnostics} from './tooling/android-node-probe/bunny-runtime-diagnostics.mjs';\nconst s=staging();\ns.command('task',{action:'start',name:'a.txt',size:3});\nconst d=runtimeDiagnostics();const t=d.begin({role:'assistant',permissionMode:'default'});t.finish('completed');d.snapshot();\nconsole.log('IDLE_OK');";
  const started=Date.now();
  const res=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:root,encoding:'utf8',timeout:4000});
  assert.equal(res.status,0,res.stderr||res.stdout);
  assert.match(res.stdout,/IDLE_OK/);
  assert.ok(Date.now()-started<3000,'child exited promptly');
  const d=runtimeDiagnostics(()=>1_800_000_000_000);
  for(let i=0;i<200;i++){
    const t=d.begin({role:'assistant',permissionMode:'default'});
    t.tool({phase:'started',name:'bash',sequence:i});
    t.tool({phase:'finished',name:'bash',sequence:i,status:'failed',result:JSON.stringify({ok:false,error:'unknown'})});
    t.finish('failed',{code:'provider_timeout',message:'SECRET'});
    d.failure('task',{code:'provider_timeout',message:'SECRET'});
  }
  const snap=d.snapshot();
  assert.ok(snap.events.length<=96&&snap.failures.length<=24&&snap.samples.length<=32);
  assert.ok(!JSON.stringify(snap).includes('SECRET'));
});
