// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';

// The existing host approval still decides whether to issue a grant. A mode
// change may narrow reuse, never mint it. No model fields are capabilities.
export function browserMode(run) {
  const ceiling=run.permissionMode ?? 'default';
  return ['auto','bypassPermissions'].includes(ceiling) &&
    (!run.currentPermission || run.currentPermission()===ceiling) ? ceiling : 'default';
}

export function browserReuse(run,owner,params) {
  const grant=run.browserScope;
  if(!grant || grant.owner!==owner || grant.token!==run.browserLease ||
      grant.realm!==run.browserRealm || grant.mode!==browserMode(run) ||
      run.browserAllowed?.()===false || run.peerOnly || run.recovery) return;
  if(params.action==='navigate') {
    const url=params.input?.url;
    try {
      if(new URL(url).hostname!==grant.site ||
         /login|sign[ _-]?in|captcha|password|token|auth|checkout|pay|bank|logout|delete|submit|send|unsubscribe|confirm|purchase|支付|银行|登录|密码|验证码|删除|提交|发送|购买/i.test(decodeURIComponent(url))) return;
    } catch { return; }
  } else if(!['click','fill','select','select_option','back','forward','reload','play','pause'].includes(params.action)) return;
  return grant.id;
}

// A reservation lives alongside a normal pending permission card. End the
// coordinate step immediately; no stream or execution slot waits for a page.
export async function reserveBrowser(run,owner,ask,client,signal) {
  const card=ask.permission;
  if(!run.browserRealm || card.params.action!=='navigate')return;
  if(!owner || !run.browserLease || run.browserAllowed?.()===false)throw Error('browser_disabled');
  const turn=run.source?.runId;
  const web={browser:'reserve',session:owner,lease:run.browserLease,request:card.requestId,
    accountEpoch:run.browserRealm,input:card.params.input,mode:browserMode(run),
    turn:typeof turn==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(turn)?turn:randomUUID(),
    ttl:Math.min(60000,card.expiresAt-Date.now())};
  if(web.ttl<=0) throw Error('browser_expired');
  run.onBrowserCommand?.();
  let reserved=false;
  try {
    await client.stream({providerId:run.model.providerId,modelId:run.model.modelId,web,signal,
      onEvent(event){reserved=event?.web?.browser===true && event.web.ok===true;}});
    signal?.throwIfAborted();
    if(!reserved || run.browserAllowed?.()===false)throw Error('browser_unavailable');
    ask.steps[0].question='Browser · '+web.input.url+
      '\n允许本会话在此站点阅读、滚动、点击、搜索、选择、导航和控制播放？页面文字将发给任务模型。';
  } catch(error) {
    await withdrawBrowser(run,owner,card,client);
    throw error;
  }
}

export async function withdrawBrowser(run,owner,card,client) {
  if(!run.browserRealm || !owner || !run.browserLease || card.params?.action!=='navigate')return;
  try {
    await client.stream({providerId:run.model.providerId,modelId:run.model.modelId,
      web:{browser:'withdraw',session:owner,lease:run.browserLease,request:card.requestId,accountEpoch:run.browserRealm},
      signal:AbortSignal.timeout(3000),onEvent(){}});
  } catch { /* Native monotonic expiry is independent of transport recovery. */ }
}

export function bindBrowserSession(run,owner,leases,gate,probe) {
  const prior=leases.get(owner);
  // Retain only the routing record. A new turn gets a distinct object even
  // when it resumes the same lease, fencing late replies from its predecessor.
  let record=prior && {...prior};
  if(record)leases.set(owner,record);
  run.browserLease=prior?.lease ?? randomUUID();
  run.browserRealm=prior?.realm;
  let closed=false;
  const current=()=>!closed && leases.get(owner)===record;
  run.browserCurrent=()=>!!record && current();
  run.browserAllowed=()=>current() && gate.allowed();
  run.blockBrowser=gate.block;
  run.refreshBrowser=()=>gate.status(async()=>{
    const mode=browserMode(run);
    const options=run.browserRealm ? {session:owner,lease:run.browserLease,accountEpoch:run.browserRealm,mode} : {};
    const {accountEpoch,scope,site,manual,activeLease,...status}=await probe(options);
    run.browserScope=undefined;
    if(!current())return {browser:false,browserVision:false};
    if(run.browserRealm && !accountEpoch)return {browser:false,browserVision:false};
    if(run.browserRealm && accountEpoch!==run.browserRealm) {
      if(record && leases.get(owner)===record)leases.delete(owner);
      gate.block();
      return {browser:false,browserVision:false};
    }
    // A UI close can race a subsequent turn without a Node close call.
    // Do not recycle that lease for a new page or a late terminal release.
    if(activeLease===false && record) {
      leases.delete(owner);
      record=undefined;
      run.browserLease=randomUUID();
    }
    run.browserRealm=accountEpoch;
    if(scope && site && accountEpoch && options.lease===run.browserLease && !manual)
      run.browserScope={id:scope,site,owner,token:run.browserLease,realm:accountEpoch,mode};
    if(manual)return {browser:false,browserVision:false};
    return status;
  });
  run.onBrowserCommand=()=>{
    if(!run.browserAllowed())throw Error('browser_stopped');
    record={providerId:run.model.providerId,modelId:run.model.modelId,
      lease:run.browserLease,realm:run.browserRealm};
    leases.set(owner,record);
  };
  run.onBrowserClosed=()=>{
    closed=true;
    if(record && leases.get(owner)===record)leases.delete(owner);
    run.browser=false;
    run.refreshBrowser=null;
  };
}
