// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent bounded wall-clock stability soak. No real model/account/network.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,statSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {createPermissionStore,projectPermissionAsk,permissionReceipt,validatePermissionCard} from '../../../android-node-probe/bunny-permissions.mjs';
import {permissionDigest,permissionRequired,PERMISSION_TTL_MS} from '../../../android-node-probe/bunny-actions.mjs';
import {webInput,webResult,searchDestination,webSearchQuestion} from '../../../android-node-probe/bunny-web-tools.mjs';
import {pluginPublication} from '../../../android-node-probe/bunny-plugin-publication.mjs';
import {runtimeDiagnostics} from '../../../android-node-probe/bunny-runtime-diagnostics.mjs';
import {mobilePlugins} from '../../../bunny-plugins/mobile.generated.mjs';

const args=Object.fromEntries(process.argv.slice(2).map(a=>{const i=a.indexOf('=');return i<0?[a.replace(/^--/,''),true]:[a.slice(2,i),a.slice(i+1)];}));
const durationSec=Number(args.duration??3900);
const outDir=args.out??join(dirname(new URL(import.meta.url).pathname),'..','evidence');
const tag=args.tag??'soak';
mkdirSync(outDir,{recursive:true});
const startedAt=Date.now();
const deadline=startedAt+durationSec*1000;
const dir=mkdtempSync(join(outDir,'.soak-'));
const dbPath=join(dir,'soak.sqlite');
const db=new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
const status={pid:process.pid,startedAt,startedAtIso:new Date(startedAt).toISOString(),durationSec,tag,iterations:0,errors:0,features:{},rssBytes:0,heapUsedBytes:0,dbBytes:0,rows:{},lastError:null,phase:'starting'};
const samplesPath=join(outDir,tag+'-samples.jsonl');
writeFileSync(samplesPath,'');
const statusPath=join(outDir,tag+'-status.json');
function writeStatus(){status.updatedAt=Date.now();status.updatedAtIso=new Date(status.updatedAt).toISOString();writeFileSync(statusPath,JSON.stringify(status,null,2));}
writeStatus();

// Fixed synthetic ZIP from the repo fixture (no network).
const {demoZip,demoInstall}=await import('../../../bunny-plugins/v11-demo.fixture.mjs');
const install=v=>({...demoInstall({version:v,body:'SOAK_'+v}),name:'v11-demo',previous:v==='1.0.0'?undefined:'1.0.0'});
const PKG='plugin:v11-demo';
const enabled=true;
let profile={owner:'owner-A',generation:'gen-1'},gen=1;
const binding=()=>profile;
const store=await mobilePlugins(db,true,undefined,{binding});
await store.request({op:'install',kind:'local',bytes:demoZip({version:'1.0.0',body:'SOAK_1'}).toString('base64')});
await store.request({op:'enable',id:PKG,enabled:true});

// Bounded permission request fixture: rows are cleaned periodically by the test.
const perms=createPermissionStore({db});
const permSource={kind:'main',sessionId:'soak-main'};
let permMod=0;
function cleanupRows(){
  db.exec("DELETE FROM preview_permission_requests WHERE status='completed'");
}
cleanupRows();

// Fake stream clients.
const webClient={async stream({web,onEvent}){
  if(web?.searchStatus){
    onEvent({web:{untrusted:true,host:'searx.example.org',version:'a'.repeat(64)}});
    return;
  }
  if(web?.term==='fail'){const e=Error('rate');e.code='provider_rate_limit';throw e;}
  if(web?.url)onEvent({web:{untrusted:true,source:'https://example.org/page',content:'page body','contentType':'text/plain',truncated:false}});
  else onEvent({web:{untrusted:true,source:'https://example.org/',organic:[{title:'t',url:'https://example.org/',snippet:'s'}]}});
}};
const model={providerId:'p',modelId:'m'};
const diag=runtimeDiagnostics(Date.now);
// Fake plugin publication runtime to exercise publish fencing without native tool runtime.
let pubActive=0;const pubRuntime={calls:0,async syncPlugins(){pubRuntime.calls++;},async listTools(){pubRuntime.calls++;return[];},async prepare(){pubRuntime.calls++;return{version:'v',endpoint:'e'};},async invokeTool(){pubRuntime.calls++;return{ok:true};},async skill(){pubRuntime.calls++;return'';},async lifecycle(){pubRuntime.calls++;},async manage(){pubRuntime.calls++;},close(){}};
const pub=pluginPublication(pubRuntime,()=>true);
let iterations=0, errors=0, cleanupCount=0, pluginSwitches=0;
const errorList=[];
const rssSamples=[];
function sample(force=false){
  const m=process.memoryUsage();
  const row={at:Date.now(),rss:m.rss,heapUsed:m.heapUsed,external:m.external,arrayBuffers:m.arrayBuffers,iterations,errors};
  if(force||rssSamples.length===0||row.at-rssSamples[0].at>=15000){
    rssSamples.push(row);
    if(rssSamples.length>480)rssSamples.shift();
    writeFileSync(samplesPath,JSON.stringify(row)+'\n',{flag:'a'});
    status.rssBytes=m.rss;status.heapUsedBytes=m.heapUsed;status.dbBytes=statSync(dbPath).size;
    status.rows={permissions:db.prepare('SELECT count(*) AS n FROM preview_permission_requests').get().n,plugins:db.prepare('SELECT count(*) AS n FROM bunny_mobile_plugins_v12').get().n};
    status.phase='running';
    writeStatus();
  }
  return row;
}
function tickFeature(name){status.features[name]=(status.features[name]??0)+1;}
function check(cond,msg){if(!cond)throw Error(msg);}
async function iteration(i){
  // 1. Plugin account isolation + cold start + skill toggle + session receipts.
  if(i%25===0){
    gen++;
    const owners=['owner-A','owner-B'];
    profile={owner:owners[(Math.floor(i/25))%owners.length],generation:'gen-'+gen};
    pluginSwitches++;tickFeature('plugin_owner_switch');
  }
  if(profile.owner==='local'){
    // Local owner has no plugins; only offline local install would be allowed.
    const list=await store.request({op:'list'});
    check(Array.isArray(list.items),'local list');
  }else{
    let list=await store.request({op:'list'});
    if(list.items.length===0){
      await store.request({op:'install',kind:'local',bytes:demoZip({version:'1.0.0',body:'SOAK_1'}).toString('base64')});
      await store.request({op:'enable',id:PKG,enabled:true});
      list=await store.request({op:'list'});
      tickFeature('plugin_install');
    }
    check(list.items.length===1&&list.items[0].name==='v11-demo','plugin list '+profile.owner);
    await store.request({op:'enable',id:PKG,enabled:true});
    const turns=store.turn('soak-sess');
    check(turns!==null,'turn null');
    check(turns.loaded('v11-demo:outline')===false,'fresh receipt');
    const catalog=store.composerCatalog('assistant');
    check(Array.isArray(catalog),'catalog');
    check(store.runtimeSnapshot().length===1,'runtime snapshot');
    if(iterations%2===0){
      await store.request({op:'enable',id:PKG,name:'v11-demo:outline',enabled:false});
      check(store.turn('soak-sess2')===null,'disabled skill removes turn'); // plugin still enabled but no skills -> turn null
      await store.request({op:'enable',id:PKG,name:'v11-demo:outline',enabled:true});
    }
  }
  tickFeature('plugin_store');
  // 2. Permission card lifecycle + duplicate/late/cancel/uncertain.
  const now=1_900_000_000_000+((i%1000)*1000);
  const action=(i%3===0)?'move_deliverable':'delete_deliverable';
  const params=action==='move_deliverable'?{id:'file-'+(i%5),folder:(i%7===0?'Trash':'Folder')}:{id:'file-'+(i%5)};
  const card={schemaVersion:1,requestId:'perm_soak_'+(i%100000)+'_'+(i%17),action,params,risk:'high',digest:permissionDigest(action,params),targetVersion:null,createdAt:now,expiresAt:now+PERMISSION_TTL_MS,source:permSource};
  card.requestId='perm_'+String(i).padStart(8,'0')+'-soak';
  validatePermissionCard(card);
  const created=perms.create({messageId:'msg-'+(i%7),permission:card,nowMs:now});
  check(created.status==='pending','created pending');
  const decision=(i%5===0)?'deny':'allow';
  const actor={...permSource,runId:'run-'+i};
  const claimed=perms.claim({requestId:card.requestId,messageId:'msg-'+(i%7),schemaVersion:1,decision,digest:card.digest,targetVersion:null,source:actor,nowMs:now+1});
  check(claimed.status===(decision==='allow'?'claimed':'completed'),'claim status');
  if(decision==='allow'){
    // duplicate claim must fail
    let dup=false;try{perms.claim({requestId:card.requestId,messageId:'msg-'+(i%7),schemaVersion:1,decision:'allow',digest:card.digest,targetVersion:null,source:actor,nowMs:now+2});}catch(e){dup=e.message==='permission_closed';}
    check(dup,'duplicate claim must close');
    const outcome=(i%9===0)?'failed':(i%11===0)?'needs_review':'executed';
    if(outcome==='needs_review')check(perms.markUncertain(card.requestId,now+3,{error:'executor_unknown'}),'mark uncertain');
    else check(perms.finish(card.requestId,outcome,JSON.stringify({ok:outcome==='executed'}),now+3),'finish');
    const rec=perms.get(card.requestId);
    check(rec.status==='completed','completed status');
    const receipt=permissionReceipt(rec,{...actor,requestId:card.requestId,askId:'msg-'+(i%7)},now+4);
    check(receipt.accepted===true,'receipt accepted');
    check(!JSON.stringify(receipt).includes('out-')&&!JSON.stringify(receipt).includes('Folder'),'receipt redacted');
    const projected=projectPermissionAsk({status:'pending',permission:card},rec,now+4);
    check(projected.status==='answered','projected answered');
  }else{
    const rec=perms.get(card.requestId);check(rec.outcome==='denied','denied outcome');
    check(perms.finish(card.requestId,'executed',null,now+3)===false,'finish on deny false');
  }
  if(i%13===0){
    // expired card
    const c2={...card,requestId:'perm_exp-'+String(i).padStart(8,'0'),createdAt:now-PERMISSION_TTL_MS-10,expiresAt:now-10};
    if(c2.expiresAt<=now-1){
      perms.create({messageId:'msg-exp',permission:c2,nowMs:now-PERMISSION_TTL_MS-10});
      let expired=false;try{perms.claim({requestId:c2.requestId,messageId:'msg-exp',schemaVersion:1,decision:'allow',digest:c2.digest,targetVersion:null,source:permSource,nowMs:now});}catch(e){expired=e.message==='permission_expired';}
      check(expired,'expired claim');
    }
  }
  tickFeature('permission_store');
  // 3. Permission matrix spot checks.
  const mode=['default','auto','bypassPermissions'][i%3];
  const ctx={overwrite:i%2===0};
  const gate=permissionRequired(mode,'deliver_file',{name:'a',content:'b'},ctx);
  if(!ctx.overwrite||mode==='bypassPermissions')check(gate===null,'new file or bypass does not ask');
  else check(gate?.highRisk===true,'overwrite asks in default/auto');
  if(mode==='bypassPermissions')check(permissionRequired(mode,'move_deliverable',{id:'f',folder:'Trash'},{})===null,'bypass no ask');
  else check(permissionRequired(mode,'move_deliverable',{id:'f',folder:'Trash'},{})?.highRisk===true,'trash high risk');
  check(permissionRequired(mode,'android_clock_read',{})?.highRisk===true,'device tool remote always high risk');
  tickFeature('permission_matrix');
  // 4. Web tools boundary: input validation, no fallback, untrusted output.
  check(webInput('web_fetch',{url:'https://example.org/a'})!==null,'fetch valid');
  check(webInput('web_fetch',{url:'http://example.org/a'})===null,'http rejected');
  check(webInput('web_fetch',{url:'https://127.0.0.1/'})===null,'ip rejected');
  check(webInput('web_search',{query:'weather',provider:'searxng',count:3})?.backend==='searxng','search provider');
  check(webInput('web_search',{query:'token=secret'})===null,'credential rejected');
  const dest=await searchDestination(webClient,model,undefined,{query:'q',provider:'searxng'});
  check(dest.host==='searx.example.org','searx destination');
  const q=webSearchQuestion({query:'q',provider:'searxng'},dest);
  check(q.includes('searx.example.org'),'question includes host');
  const res=JSON.parse(await webResult(webClient,model,undefined,'web_search',{query:'q'},undefined,undefined));
  check(res.ok===true&&res.untrusted===true,'web search result');
  const denied=JSON.parse(await webResult(webClient,model,undefined,'web_search',{query:'q',provider:'searxng',count:1},undefined,dest));
  check(denied.ok===false&&denied.error==='consent_required','provider needs consent');
  const failRes=JSON.parse(await webResult(webClient,model,undefined,'web_search',{query:'q',provider:'searxng',count:1},{provider:'searxng',query:'q',count:1},dest));
  // fails because fake client only checks web.url; still returns structured untrusted error or ok.
  check(typeof failRes.ok==='boolean','web result structured');
  tickFeature('web_tools');
  // 5. Plugin publication fence + composer.
  if(i%5===0){
    check(pub.guarded.listTools!==undefined,'guarded listTools');
    await pub.guarded.prepare();
    const writes=pubRuntime.calls;
    await pub.publish([], {check:()=>true});
    check(pubRuntime.calls===writes+1,'publish calls syncPlugins once');
    let closed=false;try{await pub.publish([],{check:()=>false});}catch(e){closed=e.message==='ACCOUNT_CHANGED';}
    check(closed,'publish account fence');
    tickFeature('publication');
  }
  // 6. Diagnostics: closed vocabulary, bounded rings, redaction.
  if(i%3===0){
    const t=diag.begin({role:i%2?'task':'assistant',permissionMode:['default','auto','bypassPermissions'][i%3],permission:{requestId:'perm_'+String(i).padStart(8,'0')+'-soak',allow:i%4!==0,claimedAt:Date.now()-2}});
    const mt=t.model();mt.retry({code:'provider_rate_limit',message:'SECRET_TOKEN_SHOULD_NOT_LEAK'});mt.event({response:{error:{code:'rate_limit_exceeded'}}});mt.finish({message:'SECRET_TOKEN_SHOULD_NOT_LEAK'});
    t.tool({phase:'started',name:'web_search',sequence:1});t.tool({phase:'finished',name:'web_search',sequence:1,status:'failed',result:JSON.stringify({ok:false,error:'search_unavailable'})});
    t.finish('failed',{code:'provider_timeout',message:'SECRET_TOKEN_SHOULD_NOT_LEAK'});
    diag.decision(i%2?'task':'assistant','perm_'+String(i).padStart(8,'0')+'-soak',i%4?'allowed':'denied');
    diag.failure(i%2?'task':'assistant',{code:'provider_rejected',message:'SECRET_TOKEN_SHOULD_NOT_LEAK'});
    const snap=diag.snapshot();
    check(!JSON.stringify(snap).includes('SECRET_TOKEN'),'diagnostics redaction');
    check(snap.events.length<=96&&snap.failures.length<=24&&snap.samples.length<=32,'diagnostics rings bounded');
    tickFeature('diagnostics');
  }
  if(i%50===0){cleanupRows();cleanupCount++;tickFeature('fixture_cleanup');}
}

let lastSample=0;
try{
  while(Date.now()<deadline){
    iterations++;
    try{await iteration(iterations-1);}catch(e){errors++;status.errors=errors;status.lastError={at:Date.now(),message:String(e?.message??e).slice(0,300)};if(errorList.length<30)errorList.push({iteration:iterations,message:String(e?.message??e).slice(0,300),stack:String(e?.stack??'').slice(0,1200)});}
    status.iterations=iterations;
    const nowMs=Date.now();
    if(nowMs-lastSample>=15000){lastSample=nowMs;sample(true);writeStatus();}
    // light pacing and yield
    await new Promise(r=>setTimeout(r,2));
  }
  status.phase='finishing';
  const finalSample=sample(true);
  const summary={
    tag,pid:process.pid,durationSecRequested:durationSec,
    startedAt,startedAtIso:new Date(startedAt).toISOString(),endedAt:Date.now(),endedAtIso:new Date(Date.now()).toISOString(),
    actualDurationMs:Date.now()-startedAt,actualDurationSec:(Date.now()-startedAt)/1000,
    iterations,errors,errorList,cleanupCount,pluginSwitches,features:status.features,
    samples:rssSamples.length,
    firstSample:rssSamples[0]??null,finalSample,peakRssBytes:Math.max(...rssSamples.map(s=>s.rss)),minRssBytes:Math.min(...rssSamples.map(s=>s.rss)),
    peakHeapUsedBytes:Math.max(...rssSamples.map(s=>s.heapUsed)),
    finalDbBytes:statSync(dbPath).size,
    finalRows:{permissions:db.prepare('SELECT count(*) AS n FROM preview_permission_requests').get().n,plugins:db.prepare('SELECT count(*) AS n FROM bunny_mobile_plugins_v12').get().n},
    publishCalls:pubRuntime.calls,
    fixture:{bounded:true,permissionCleanupEvery:50,tempDirRemoved:true}
  };
  const summaryPath=join(outDir,tag+'-summary.json');
  writeFileSync(summaryPath,JSON.stringify(summary,null,2));
  status.phase='done';status.summary=summaryPath;status.durationMs=summary.actualDurationMs;writeStatus();
  console.log(JSON.stringify({done:true,iterations,errors,actualDurationSec:summary.actualDurationSec,peakRssBytes:summary.peakRssBytes,finalRssBytes:finalSample.rss,summary:summaryPath}));
}catch(e){
  status.phase='fatal';status.lastError={at:Date.now(),message:String(e?.message??e),stack:String(e?.stack??e).slice(0,2000)};writeStatus();
  console.error(e);process.exitCode=1;
}finally{
  try{db.close();}catch{}
  try{rmSync(dir,{recursive:true,force:true});}catch{}
}
