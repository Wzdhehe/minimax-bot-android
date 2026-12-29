// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {accountScope,assignmentPolicy,effectiveMode,automaticAllowed} from './bunny-approval-policy.mjs';
import {claimGuard,taskApprovalPorts} from './bunny-approval-ports.mjs';
import {createPermissionStore,permissionReceipt,permissionSourceMatches} from './bunny-permissions.mjs';
import {permissionRequired,permissionDigest,PERMISSION_TTL_MS} from './bunny-actions.mjs';
import {createChief} from './bunny-chief.mjs';

for (const mode of ['default','auto','bypassPermissions']) {
  test(mode+' inherited through host lineage with independent gates',()=>{
    for(const depth of [1,2,5]) {
      const m=effectiveMode(mode,Array(depth).fill('follow'));
      assert.equal(m,mode);
      assert.equal(!!permissionRequired(m,'move_deliverable',{folder:'docs'}),mode==='default');
      assert.equal(!!permissionRequired(m,'delete_deliverable',{}),mode!=='bypassPermissions');
      for(const name of ['phone_flow','remember','mcp_invoke','self_reminder','bash'])
        assert.ok(permissionRequired(m,name,{}));
    }
    assert.equal(effectiveMode(mode,['follow',null]),'default');
    for (const name of ['assignment_create','assignment_send','assignment_stop','assignment_cancel']) {
      const base={owned:true,resolved:true,initial:mode,live:mode};
      for (const error of [{denied:true},{owned:false},{resolved:false}])
        assert.equal(assignmentPolicy(name,{...base,...error}),'deny');
      assert.equal(assignmentPolicy(name,{...base,sensitive:true}),'ask');
    }
  });
  test(mode+' real Chief dispatch and control',async()=>{
    let live=mode,owned=true,resolved=true;
    const calls=[];
    const chief=createChief({
      tasks:{getTask:async sessionId=>({sessionId,title:'allow',interruptVersion:'v1',state:'running'}),
        append:async a=>calls.push(['send',a.expectedVersion]),interrupt:async a=>calls.push(['stop',a.version]),
        cancelTask:async (_,v)=>calls.push(['cancel',v])},
      inScope:()=>true,check(){},review:async()=>null,
      authorize:(name,_,sensitive)=>assignmentPolicy(name,{owned,resolved,initial:mode,live,sensitive}),
    });
    const send=()=>chief.invoke('assignment_send',{sessionId:'t',text:'fixture'});
    assert.equal((await send()).ok,true);
    assert.deepEqual(calls,[['send','v1']]);
    for (const tool of ['stop','cancel']) {
      const r=await chief.invoke('assignment_'+tool,{sessionId:'t'});
      if (mode==='bypassPermissions') assert.equal(r.ok,true);
      else assert.ok(r.body);
    }
    live='default';
    assert.ok((await chief.invoke('assignment_stop',{sessionId:'t'})).body);
    resolved=false;
    assert.equal((await send()).ok,false);
    resolved=true;owned=false;
    assert.equal((await send()).ok,false);
    assert.equal(calls.length,mode==='bypassPermissions'?3:1);
  });
}

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let clock=1000,generation='one',mode='auto';
  const now=()=>clock;
  const scope=()=>accountScope(()=>({owner:'fixture',generation}));
  const store=createPermissionStore({db,now,scope});
  const ports=taskApprovalPorts({permissions:store,scope,now,diagnostics:{decision(){}}});
  function issue(id, action='move_deliverable') {
    const sessionId='session-'+id, messageId='msg-'+id, requestId='perm_fixture-'+id;
    const source={kind:'task',sessionId,runId:'run-'+id,accountScope:scope()};
    const params={command:'image generate',text:'private-fixture'};
    const card={source,schemaVersion:1,requestId,action,params,risk:'high',targetVersion:'v1',
      createdAt:now(),expiresAt:now()+PERMISSION_TTL_MS,digest:permissionDigest(action,params)};
    const request={sessionId,messageId,requestId,turnId:'turn-'+id};
    ports.createPermission({...request,runId:source.runId,permission:card,nowMs:now()});
    return {card,request,claim:(decision='allow',automaticMode)=>ports.claimPermission({
      request,ask:{permission:card},decision,automaticMode,nowMs:now()}),
      receipt:()=>permissionReceipt(store.get(requestId),{...source,requestId,accountScope:scope()},now())};
  }
  return {issue,store,ports,now,scope,db,guard:claimGuard({permissions:store,now,mode:()=>mode}),
    switch:()=>generation='two',tighten:()=>mode='default',advance:()=>clock+=PERMISSION_TTL_MS};
}

test('independent pending, out-of-order deny, response loss and restart',t=>{
  const f=fixture(t),a=f.issue('a'),b=f.issue('b'),c=f.issue('c');
  assert.equal(f.store.pending().length,3);
  assert.doesNotMatch(JSON.stringify(f.store.pending()),/private-fixture|accountScope/);
  b.claim('deny');
  assert.equal(b.receipt().outcome,'denied');
  a.claim();
  assert.equal(a.receipt().accepted,true);
  assert.equal(a.receipt().outcome,'claimed');
  assert.throws(()=>a.claim(),/closed/);
  const restored=createPermissionStore({db:f.db,now:f.now,scope:f.scope});
  assert.equal(restored.recoverInterrupted(),1);
  assert.equal(restored.recoverInterrupted(),0);
  assert.equal(a.receipt().outcome,'needs_review');
  assert.equal(f.store.finish(a.request.requestId,'executed',null),false);
  assert.deepEqual(restored.pending().map(p=>p.requestId),[c.request.requestId]);
  f.ports.closePermission(c.request,false);
  assert.equal(c.receipt().outcome,'queue_cancelled');
  assert.throws(()=>c.claim(),/closed/);
});
test('identity, original run, app switch, stale automatic mode and expiry',t=>{
  const f=fixture(t),a=f.issue('a'),b=f.issue('b'),c=f.issue('c','mmx'),d=f.issue('d','mmx');
  for (const change of [{accountScope:'different'},{runId:'other'},{kind:'unknown'}])
    assert.equal(permissionSourceMatches(a.card.source,{...a.card.source,...change}),false);
  assert.equal(automaticAllowed(a.card,'auto',()=>false),false);
  assert.throws(()=>a.claim('allow','auto'),/changed/);
  const grant=c.claim('allow','auto');
  assert.ok(f.guard(grant));
  f.tighten();
  assert.throws(()=>f.guard(grant),/changed/);
  assert.equal(c.receipt().outcome,'queue_cancelled');
  const prior=b.claim();
  f.switch();
  assert.deepEqual(f.store.pending(),[]);
  assert.throws(a.receipt,/missing/);
  assert.throws(()=>a.claim(),/missing/);
  assert.throws(()=>f.guard(prior),/closed/);
  assert.equal(f.store.get(b.request.requestId).outcome,'queue_cancelled');
  const late=f.issue('late'),queued=f.issue('queued'),g=queued.claim();
  f.advance();
  assert.throws(()=>late.claim(),/expired/);
  assert.equal(late.receipt().outcome,'expired');
  assert.equal(f.guard(g),false);
  assert.equal(f.store.finish(g.requestId,'queue_expired',null),true);
  assert.equal(queued.receipt().outcome,'queue_expired');
  assert.equal(d.card.source.accountScope,a.card.source.accountScope);
});
