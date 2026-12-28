// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPermissionStore,validatePermissionCard,projectPermissionAsk,permissionReceipt,isStructuredPermission,permissionSourceMatches} from '../../../android-node-probe/bunny-permissions.mjs';
import {permissionRequired,permissionSignature,permissionDigest,PERMISSION_TTL_MS} from '../../../android-node-probe/bunny-actions.mjs';
import {createApprovalQueue,classifyAskSend,expireAskForTime,askKindOf,skipPreviewAsk,previewErrorCode,createPreviewAskStore} from '../../../android-node-probe/bunny-preview.mjs';
import {memoryDb} from '../lib/harness.mjs';

const NOW=1_800_000_000_000;
function card(over={}){
  const action=over.action??'delete_deliverable';
  const params=over.params??{id:'file-1'};
  const createdAt=over.createdAt??NOW;
  return {schemaVersion:1,requestId:over.requestId??'perm_12345678-abcd',action,params,
    risk:over.risk??'high',digest:over.digest??permissionDigest(action,params),
    targetVersion:over.targetVersion??null,createdAt,expiresAt:over.expiresAt??createdAt+PERMISSION_TTL_MS,
    source:over.source??{kind:'main',sessionId:'s1'}};
}

test('permission matrix: local mutations follow mode; external/device/network tools always require approval',()=>{
  const modes=['default','auto','bypassPermissions'];
  const cases=[
    ['deliver_file new',{name:'a',content:'b'},{},[null,null,null]],
    ['deliver_file overwrite',{name:'a',content:'b'},{overwrite:true},[{highRisk:true},{highRisk:true},null]],
    ['write overwrite',{name:'a',content:'b'},{overwrite:true},[{highRisk:true},{highRisk:true},null]],
    ['edit_deliverable',{id:'f',newText:'x'},{},[{highRisk:true},{highRisk:true},null]],
    ['delete_deliverable',{id:'f'},{},[{highRisk:true},{highRisk:true},null]],
    ['move_deliverable normal',{id:'f',folder:'docs'},{},[{highRisk:false},null,null]],
    ['move_deliverable trash',{id:'f',folder:'Trash'},{},[{highRisk:true},{highRisk:true},null]],
    ['move_folder normal',{folder:'a',parent:'b'},{},[{highRisk:false},null,null]],
    ['move_folder trash',{folder:'a',parent:'回收站'},{},[{highRisk:true},{highRisk:true},null]],
    ['web_search minimax',{query:'q'},{},[{highRisk:true},{highRisk:true},null]],
    ['web_search external',{query:'q',provider:'searxng'},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['web_fetch',{url:'https://example.org/'},{},[{highRisk:true},{highRisk:true},null]],
    ['browser navigate',{action:'navigate',url:'https://example.org'},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['android_clock_read',{},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['mcp_invoke',{service:'s'},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['ubuntu_read',{path:'/work/a'},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['mmx',{},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
    ['phone_flow',{app:'x'},{},[{highRisk:true},{highRisk:true},{highRisk:true}]],
  ];
  for(const [label,params,ctx,expected] of cases){
    const name=label.split(' ')[0]==='deliver_file'?'deliver_file':label.split(' ')[0]==='write'?'write':label.split(' ')[0]==='web_search'?'web_search':label.split(' ')[0]==='web_fetch'?'web_fetch':label.split(' ')[0]==='move_deliverable'?'move_deliverable':label.split(' ')[0]==='edit_deliverable'?'edit_deliverable':label.split(' ')[0]==='delete_deliverable'?'delete_deliverable':label.split(' ')[0]==='move_folder'?'move_folder':label.split(' ')[0];
    const actual=modes.map(mode=>permissionRequired(mode,name,params,ctx));
    for(let i=0;i<modes.length;i++){
      if(expected[i]===null)assert.equal(actual[i],null,label+' '+modes[i]);
      else assert.equal(actual[i]?.highRisk,expected[i].highRisk,label+' '+modes[i]);
    }
  }
  // Canonical signature ignores object key order and changes with values.
  assert.equal(permissionSignature('deliver_file',{b:2,a:1}),permissionSignature('deliver_file',{a:1,b:2}));
  assert.notEqual(permissionSignature('deliver_file',{a:1}),permissionSignature('deliver_file',{a:2}));
  assert.notEqual(permissionSignature('write',{a:1}),permissionSignature('edit',{a:1}));
});

test('permission store: exact card binding, one-time claims, expiry, revocation, interrupted recovery and receipt redaction',async t=>{
  const db=memoryDb(t);
  let clock=NOW;
  const store=createPermissionStore({db,now:()=>clock});
  const source={kind:'main',sessionId:'s1'};
  const base=card({source});
  validatePermissionCard(base);
  assert.equal(isStructuredPermission(base),true);
  // validate card rejects tampering and weakened remote/file cards.
  const bads=[
    {...base,digest:'0'.repeat(64)},{...base,expiresAt:base.expiresAt+1},{...base,risk:'low'},
    {...base,requestId:'bad'},{...base,action:'unknown'},{...base,params:null},
    {...base,action:'mcp_invoke',risk:'normal'},
    {...base,action:'mcp_invoke',risk:'high',targetVersion:null},
    {...base,action:'deliver_file',risk:'normal'},
    {...base,source:{kind:'main'}},
  ];
  for(const bad of bads)assert.equal(isStructuredPermission(bad),false);
  // create idempotent; conflicting duplicate rejected.
  const created=store.create({messageId:'msg-1',permission:base,nowMs:NOW});
  assert.equal(created.status,'pending');
  assert.equal(store.create({messageId:'msg-1',permission:base,nowMs:NOW}).requestId,base.requestId);
  await assert.rejects(async()=>store.create({messageId:'msg-2',permission:base,nowMs:NOW}),/permission_duplicate_conflict/);
  // claim binding mismatches do not mutate.
  const valid={requestId:base.requestId,messageId:'msg-1',schemaVersion:1,decision:'allow',digest:base.digest,targetVersion:null,source:{...source,runId:'run-1'},nowMs:NOW+1};
  for(const [patch,error] of [
    [{messageId:'wrong'},/permission_message_mismatch/],
    [{schemaVersion:2},/permission_schema_mismatch/],
    [{digest:'f'.repeat(64)},/permission_digest_mismatch/],
    [{targetVersion:'x'},/permission_version_mismatch/],
    [{source:{kind:'task',sessionId:'s1'}},/permission_source_mismatch/],
    [{decision:'maybe'},/permission_decision_invalid/],
  ])assert.throws(()=>store.claim({...valid,...patch}),error);
  assert.equal(store.get(base.requestId).status,'pending');
  // one-time allow claim, duplicate/deny/finish races.
  const claimed=store.claim(valid);
  assert.equal(claimed.status,'claimed');assert.equal(claimed.decision,'allow');
  assert.throws(()=>store.claim(valid),/permission_closed/);
  assert.equal(store.finish(base.requestId,'executed',JSON.stringify({ok:true}),NOW+2),true);
  assert.equal(store.finish(base.requestId,'executed','{}',NOW+3),false);
  const rec=store.get(base.requestId);
  assert.equal(rec.outcome,'executed');assert.equal(rec.status,'completed');
  assert.equal(JSON.stringify(rec.result),JSON.stringify({ok:true}));
  // receipt exposes only bounded fields, refuses wrong source/message.
  const owner={...source,requestId:base.requestId,askId:'msg-1',runId:'run-1'};
  const receipt=permissionReceipt(rec,owner,NOW+4);
  assert.deepEqual(receipt,{requestId:base.requestId,accepted:true,decision:'allow',outcome:'executed',id:'run-1'});
  assert.ok(!JSON.stringify(receipt).includes('file-1'));
  assert.throws(()=>permissionReceipt(rec,{...owner,sourceKind:'x',kind:'task'}),/permission_missing/);
  assert.throws(()=>permissionReceipt(rec,{...owner,requestId:'perm_other1234'}),/permission_missing/);
  assert.throws(()=>permissionReceipt(rec,{...owner,askId:'wrong'}),/permission_missing/);
  // denied claim closes without finish permission.
  const denied=card({requestId:'perm_denied-1'});
  store.create({messageId:'m2',permission:denied,nowMs:NOW});
  const d=store.claim({...valid,requestId:denied.requestId,messageId:'m2',decision:'deny',digest:denied.digest,nowMs:NOW+1});
  assert.equal(d.status,'completed');assert.equal(d.outcome,'denied');
  assert.equal(store.finish(denied.requestId,'executed','{}',NOW+2),false);
  // late approval at exact expiry fails and marks expired; revoke pending marks expired.
  const late=card({requestId:'perm_late-0001'});
  store.create({messageId:'m3',permission:late,nowMs:NOW});
  assert.throws(()=>store.claim({...valid,requestId:late.requestId,messageId:'m3',digest:late.digest,nowMs:late.expiresAt}),/permission_expired/);
  assert.equal(store.get(late.requestId).outcome,'expired');
  const revoked=card({requestId:'perm_revoke-01'});
  store.create({messageId:'m4',permission:revoked,nowMs:NOW});
  assert.equal(store.revoke(revoked.requestId,'wrong'),false);
  assert.equal(store.revoke(revoked.requestId,'m4'),true);
  assert.equal(store.get(revoked.requestId).outcome,'expired');
  assert.equal(store.revoke(revoked.requestId,'m4'),false);
  // execution failure / uncertain outcomes and restart recovery.
  const failed=card({requestId:'perm_failed-01'});
  store.create({messageId:'m5',permission:failed,nowMs:NOW});
  store.claim({...valid,requestId:failed.requestId,messageId:'m5',digest:failed.digest,nowMs:NOW+1});
  assert.equal(store.finish(failed.requestId,'failed',JSON.stringify({ok:false,error:'executor_failed'}),NOW+2),true);
  assert.equal(store.get(failed.requestId).outcome,'failed');
  const uncertain=card({requestId:'perm_uncertain1'});
  store.create({messageId:'m6',permission:uncertain,nowMs:NOW});
  store.claim({...valid,requestId:uncertain.requestId,messageId:'m6',digest:uncertain.digest,nowMs:NOW+1});
  assert.equal(store.markUncertain(uncertain.requestId,NOW+2,{reason:'lost_reply'}),true);
  assert.equal(store.get(uncertain.requestId).outcome,'needs_review');
  const interrupted=card({requestId:'perm_interrupt1'});
  store.create({messageId:'m7',permission:interrupted,nowMs:NOW});
  store.claim({...valid,requestId:interrupted.requestId,messageId:'m7',digest:interrupted.digest,nowMs:NOW+1});
  assert.equal(store.recoverInterrupted(NOW+3),1);
  assert.equal(store.get(interrupted.requestId).outcome,'needs_review');
  assert.equal(store.recoverInterrupted(NOW+4),0);
  // projection: pending, expired-by-time, answered, denied, expired outcome, missing record.
  const pPending=card({requestId:'perm_proj-pend1'});
  const pExpired=card({requestId:'perm_proj-exp01',createdAt:NOW-1000});
  const pDenied=card({requestId:'perm_proj-deny1'});
  store.create({messageId:'pm1',permission:pPending,nowMs:NOW});
  const baseAsk={status:'pending',permission:pPending};
  assert.equal(projectPermissionAsk(baseAsk,store.get(pPending.requestId),NOW).status,'pending');
  assert.equal(projectPermissionAsk(baseAsk,store.get(pPending.requestId),pPending.expiresAt).status,'skipped');
  const missing=projectPermissionAsk(baseAsk,null,NOW);
  assert.equal(missing.status,'skipped');
  assert.equal(missing.permission.unavailable,'reissue_required');
  const projDenied={...baseAsk,permission:pDenied,status:'pending'};
  store.create({messageId:'pm2',permission:pDenied,nowMs:NOW});
  store.claim({...valid,requestId:pDenied.requestId,messageId:'pm2',decision:'deny',digest:pDenied.digest,nowMs:NOW+1});
  const pd=projectPermissionAsk(projDenied,store.get(pDenied.requestId),NOW+2);
  assert.equal(pd.status,'answered');assert.equal(pd.permission.outcome,'denied');
  // TS source helper matches kind/session only and ignores extra host fields.
  assert.equal(permissionSourceMatches({kind:'main',sessionId:'s1'},{kind:'main',sessionId:'s1',runId:'r'}),true);
  assert.equal(permissionSourceMatches({kind:'main',sessionId:'s1'},{kind:'main',sessionId:'s2'}),false);
});

test('approval queue, ask expiry, duplicate/late responses and error-code boundary',async t=>{
  // Queue is a FIFO capacity-1 gate; stop/cancel drops waiting jobs without starting them.
  let busy=true;const started=[];const cancelled=[];const queue=createApprovalQueue(()=>busy);
  const job=n=>({expired:()=>false,start:()=>started.push(n),cancel:r=>cancelled.push([n,r])});
  queue.schedule(job('a'));queue.schedule(job('b'));
  assert.deepEqual(started,[]);
  busy=false;queue.advance();
  assert.deepEqual(started,['a']);
  busy=true;
  queue.cancel();
  assert.equal(started.includes('b'),false);
  // Expired jobs are cancelled with queue_expired and skipped to the next live job.
  let b1=true;const s2=[],c2=[];const q2=createApprovalQueue(()=>b1);
  q2.schedule({expired:()=>true,start:()=>s2.push('expired'),cancel:r=>c2.push(r)});
  q2.schedule({expired:()=>false,start:()=>s2.push('live'),cancel:r=>c2.push(r)});
  b1=false;q2.advance();
  assert.deepEqual(c2,['queue_expired']);assert.deepEqual(s2,['live']);
  // Ask deadline uses permission expiresAt if present else createdAt+timeout.
  const permAsk={status:'pending',createdAt:NOW,expiresAt:NOW+500,permission:{action:'delete_deliverable',params:{id:'f'}}};
  assert.equal(expireAskForTime(permAsk,NOW+499).status,'pending');
  assert.equal(expireAskForTime(permAsk,NOW+500).status,'skipped');
  assert.equal(askKindOf(permAsk),'permission');
  assert.equal(askKindOf({permission:undefined}),'ask');
  const normalAsk={status:'pending',createdAt:NOW};
  const cls=classifyAskSend(permAsk,NOW+1,60000);assert.equal(cls.kind,'permission');
  assert.throws(()=>classifyAskSend(permAsk,NOW+500,60000),/permission_expired/);
  assert.throws(()=>classifyAskSend({...permAsk,status:'answered'},NOW+1,60000),/permission_closed/);
  assert.throws(()=>classifyAskSend({...permAsk,status:'answered'},NOW+500,60000),/permission_expired/);
  assert.equal(classifyAskSend(normalAsk,NOW+1,60000).kind,'ask');
  assert.throws(()=>classifyAskSend(normalAsk,NOW+60000,60000),/ask_closed/);
  assert.throws(()=>classifyAskSend({status:'answered',createdAt:NOW},NOW+1),/ask_closed/);
  // skipPreviewAsk persists skipped once and forbids skipping answered/expired.
  const rows=new Map([['a1',JSON.stringify({ask:{...permAsk,createdAt:NOW,expiresAt:NOW+60000}})],['a2',JSON.stringify({ask:{...permAsk,createdAt:NOW,expiresAt:NOW+60000,status:'answered'}})]]);
  const read=id=>rows.get(id);const write=(id,v)=>rows.set(id,v);
  const askStore=createPreviewAskStore({read,write,now:()=>NOW+1});
  assert.deepEqual(skipPreviewAsk({askId:'a1',meta:askStore.meta,patch:askStore.patch,now:()=>NOW+1}),{});
  assert.equal(JSON.parse(rows.get('a1')).ask.status,'skipped');
  assert.throws(()=>skipPreviewAsk({askId:'a2',meta:askStore.meta,patch:askStore.patch,now:()=>NOW+1}),/ask_answered/);
  assert.throws(()=>skipPreviewAsk({askId:'missing',meta:askStore.meta,patch:askStore.patch,now:()=>NOW+1}),/ask_not_found/);
  // HTTP error boundary hides internal messages and normalizes state errors.
  assert.equal(previewErrorCode(Error('permission_digest_mismatch')),'ask_state_changed');
  assert.equal(previewErrorCode(Error('permission_expired')),'permission_expired');
  assert.equal(previewErrorCode(Error('composer_reselect')),'composer_reselect');
  assert.equal(previewErrorCode(Error('SQLITE_CORRUPT: secret path /data')),'preview_unavailable');
  assert.equal(previewErrorCode(Error('runtime_internal_detail')),'preview_unavailable');
});
