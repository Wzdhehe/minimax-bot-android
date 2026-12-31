// SPDX-License-Identifier: AGPL-3.0-only
import {arrived} from './bunny-navigation.mjs';
import {randomUUID} from 'node:crypto';
import {payload} from './bunny-actions.mjs';
import {runPhone,phoneStatus,visionTarget,phoneQuestion} from './bunny-phone.mjs';
import {menu,choice,pickModel,planTurn,perception} from './bunny-skydive-model.mjs';

const token=v=>typeof v==='string' && /^[\w.:-]{1,160}$/.test(v);
const fail=code=>{throw Error(code);};
const now=()=>Math.round(performance.now());
const safeError=e=>['vision_unavailable','invalid_action','context_window_too_small','request_too_large',
  'model_changed','target_required','incomplete','reply_limit','ACCOUNT_CHANGED'].includes(e?.message)?e.message:'planning_failed';

// One open window, an independently cancellable latest planner and a single
// device lease. Neither the model nor a Flutter response can mint a PhoneGate grant.
export function createSkydive({identity,available,read,write,fallback,client,context,retire,multi,signal}) {
  let s,device;
  const key=owner=>'preview.skydive.'+owner;
  function valid(w){
    try{return w===s && !signal.aborted && identity().epoch===w.epoch;}catch{return false;}
  }
  function wake(w){w.seq++;w.wake?.();}
  function cancelPlan(w){
    w.plan?.abort();w.plan=null;w.offer=null;
    context.abort(w.history);
  }
  function close(){
    const w=s;if(!w)return;
    cancelPlan(w);w.action?.abort();w.caption=null;wake(w);
    try{retire(w.history);}finally{s=null;}
  }
  signal.addEventListener('abort',close,{once:true});
  function catalog(owner){
    const saved=read(key(owner));
    const model=pickModel(available,saved);
    return {binding:identity().epoch,models:menu(available),selection:model?choice(model):null,issue:model?null:'select_model'};
  }
  // runId is also the native fence. Keep it until a successful handoff,
  // but never use a nonempty fence as evidence that work remains.
  function taskState(w){
    if(w.cancelled)return 'cancelled';
    if(w.uncertain||w.receipt.attempted&&!w.action)return 'unknown';
    if(w.paused||w.blocked)return 'paused';
    if(w.offer)return 'approval';
    if(w.finished)return w.phase==='ready'?'idle':'completed';
    return w.action||w.plan||w.goal?'running':'idle';
  }
  function uncertain(w,issue='phone_outcome_unknown'){
    w.blocked=w.uncertain=w.paused=true;
    w.phase='takeover';w.issue=issue;
  }
  function complete(w){
    w.goal=null;w.finished=true;w.phase='completed';w.mustObserve=false;
    w.previousApp=w.previousBatch=w.lastFramePage=null;
    w.canSee=false;
  }
  function resetHistory(w){
    context.abort(w.history);retire(w.history);
    w.history='skydive-'+randomUUID();w.turns=[];
    w.previousApp=w.previousBatch=w.lastFramePage=null;
    w.canSee=false;w.receipt={completed:[]};
  }
  function snap(w){
    if(!valid(w))return {closed:true};
    const {id:sessionId,runId,revision,seq,phase,activity,caption,offer,issue,metrics}=w;
    return {sessionId,runId,revision,seq,phase,taskState:taskState(w),paused:!!(w.paused||w.uncertain),activity,caption,issue,metrics:{...metrics},
      completed:w.receipt.completed.length,unknown:w.receipt.attempted??null,
      pending:!!(w.plan||w.action),...offer&&{approval:{commandId:offer.commandId,
        question:offer.question,requestId:offer.requestId,nextRunId:offer.nextRunId,op:offer.op??'phone_flow',
        read:offer.read===true,...offer.destination&&{destination:offer.destination},pageId:offer.pageId,targetId:w.targetId}}};
  }
  function record(w,messages){
    const id=randomUUID();
    w.turns.push({turnId:id,userMsgId:id,lastMsgId:id,messages});
  }
  function caption(w,id,text,final,waitingForUser=false){
    if(!text.trim())return;
    w.caption={replyId:id,seq:++w.captionSeq,text:Array.from(text).slice(-512).join(''),final,waitingForUser};
    wake(w);
  }
  function observeAgain(w,text,resume){
    const params={app:w.app,mode:'observe',steps:[]};
    const question=phoneQuestion(params);
    if(!question||w.blocked||device)fail('target_required');
    w.offer={params,question,read:true,order:w.order,text,model:w.model,resume,run:w.runId,
      issued:now(),pageId:w.pageId,commandId:randomUUID(),requestId:'perm_sky-'+randomUUID(),nextRunId:w.runId};
    wake(w);
  }
  function launch(w,text,{resume=false,observation,frame,follow=false}={}){
    cancelPlan(w);
    const controller=w.plan=new AbortController(),id=randomUUID();
    const started=now(),timeout=AbortSignal.timeout(40000);
    const active=AbortSignal.any([signal,timeout,controller.signal]);
    const current=()=>valid(w)&&w.plan===controller;
    const model=w.model,run=w.runId,app=w.app;
    w.issue=null;
    if(!follow){
      w.caption=null;
      record(w,[{role:'user',content:text}]);
    }
    const history=w.turns.slice(0,follow?undefined:-1);
    wake(w);
    async function request(){
      if(!model)fail('model_changed');
      if(w.turns.length>512)fail('context_window_too_small');
      if(!device && app && !frame){
        const state=await phoneStatus(client,model,active);
        if(!current()||active.aborted)return;
        if(state.phoneApp!==app)fail('target_required');
        w.canSee=state.phoneVision;
      }
      if(!current())return;
      const planned=await planTurn({client,context,id:w.history,turns:history,model,app,
        navigation:w.navigation,previousApp:w.previousApp,vision:w.canSee&&w.lastFramePage!==w.pageId?visionTarget(model):null,goal:w.goal,latest:text,
        progress:{phase:w.phase,completed:w.receipt.completed,unknown:w.receipt.attempted,
          paused:w.paused,verified:w.receipt.verified===true},observation,frame,signal:active,multi:multi(),
        visible:value=>{if(current()&&!active.aborted)caption(w,id,value,false);}});
      if(!current()||active.aborted||run!==w.runId)return;
      if(planned.cutoff){
        const index=w.turns.findIndex(t=>t.lastMsgId===planned.cutoff);
        if(index>0)w.turns.splice(0,index);
      }
      caption(w,id,planned.text,true,planned.op==='wait');
      if(planned.text&&!observation)record(w,[{role:'assistant',content:planned.text}]);
      if(!planned.params&&!planned.destination&&!['pause','cancel'].includes(planned.op)){
        if(!w.receipt.attempted&&!w.blocked&&(follow||!w.action)&&
           (planned.op==='done'||!planned.op&&w.phase==='verifying'))complete(w);
        else if(planned.op==='wait'&&w.phase==='verifying')w.phase='waiting';
        return;
      }
      if(!app||w.blocked||w.handing||(!resume&&w.paused&&planned.op!=='cancel'))fail('target_required');
      if(planned.op&&!run)return;
      if(planned.read&&device&&!follow){w.issue='phone_busy';return;}
      if((planned.params||planned.destination)&&w.receipt.attempted&&!w.action)fail('invalid_action');
      if((planned.params||planned.destination)&&resume&&!follow){observeAgain(w,text,true);return;}
      if(follow&&planned.params&&planned.question===w.previousBatch)fail('invalid_action');
      w.metrics.firstActionMs=now()-started;
      if(planned.params && planned.params.vision && w.lastFramePage===w.pageId)fail('vision_unavailable');
      if(w.phase==='verifying')w.phase='waiting';
      w.offer={...planned,order:w.order,text,model,resume,run,issued:now(),pageId:w.pageId,
        commandId:randomUUID(),requestId:'perm_sky-'+randomUUID(),
        nextRunId:planned.read||planned.op||resume||(follow||planned.destination)&&run&&!w.detached?run:randomUUID()};
    }
    const deadline=new Promise((_,reject)=>active.addEventListener('abort',()=>reject(Error('expired')),{once:true}));
    return Promise.race([request(),deadline]).catch(e=>{
      if(current()){w.issue=timeout.aborted?'planning_timeout':safeError(e);if(w.caption?.replyId===id)w.caption=null;}
    }).finally(()=>{if(current()){w.plan=null;wake(w);}});
  }
  function stop(w,op,confirmed){
    if(w.offer?.destination&&w.offer.checked)w.uncertain=true;
    cancelPlan(w);
    const old=w.action;
    old?.abort();
    w.revision++;w.activity=null;w.caption=null;
    w.uncertain=!!(w.uncertain||w.receipt.attempted||!confirmed);
    w.paused=true;w.blocked=w.uncertain;
    if(w.uncertain)w.issue='phone_outcome_unknown';
    w.phase=confirmed?'stopping':'takeover';
    if(op==='cancel'){w.cancelled=true;w.goal=null;w.blocked=true;}
    const settled=()=>{
      if(valid(w)&&w.phase==='stopping'){
        w.phase=op==='pause'?'paused':'ended';wake(w);
      }
    };
    if(device)device.then(settled,settled);else settled();
    wake(w);
  }
  function execute(w,offer){
    const controller=w.action=new AbortController();
    const elapsed=now(),model=offer.model,frames={};
    const active=AbortSignal.any([controller.signal,signal,AbortSignal.timeout(65000)]);
    const current=()=>valid(w)&&w.action===controller&&!controller.signal.aborted;
    let stepStarted;
    const guarded={stream:async args=>{
      if(args.web?.phone!=='end'&&(!current()||active.aborted))fail('ACCOUNT_CHANGED');
      const begin=now();
      await client.stream(args);
      if(!current())return;
      if(['start','inspect'].includes(args.web?.phone))w.metrics.observeMs=now()-begin;
    }};
    w.phase=offer.read?'observing':'running';w.activity=offer.params.mode;
    if(!offer.read){w.receipt={completed:[]};w.paused=false;}
    w.previousBatch=offer.question;wake(w);
    async function work(){
      try{
        const result=JSON.parse(await runPhone(guarded,model,active,
          {params:offer.params,requestId:offer.requestId,allow:true},
          (system,content)=>payload(model,[{role:'user',content}],[],null,'assistant',{system,maxOutputTokens:256}),
          frames,r=>{
            if(!current()||w.handing&&r.op)fail('superseded');
            if(!offer.read)w.receipt=r;
            if(r.op){w.activity=r.op;stepStarted=now();}
            else if(stepStarted!==undefined){
              if(r.verified)w.metrics.verifiedMs=now()-stepStarted;
              else w.metrics.executeMs=now()-stepStarted;
            }
            wake(w);
          }));
        if(!current())return;
        w.metrics.batchMs=now()-elapsed;
        const observation=perception(result.screen,!result.ok);
        const summary={ok:result.ok,completed:result.completed,unknown:result.attempted,verifiedAt:result.verifiedAt,error:result.error};
        // Store only paired, de-identified action kinds and receipts. No labels,
        // input values, frames, window content or tool authorization in summaries.
        const callId=randomUUID();
        record(w,[{role:'assistant',content:'',toolCall:{id:callId,name:'phone_flow',
          args:{mode:offer.params.mode,operations:offer.params.steps.map(x=>x.op)}}},
          {role:'tool',name:'phone_flow',toolCallId:callId,content:JSON.stringify(summary)}]);
        if(w.handing)return;
        if(result.attempted){uncertain(w);return;}
        if(!result.ok||!observation.readable){
          w.phase='takeover';w.blocked=true;w.issue=result.error||'unreadable';return;
        }
        if(offer.read)w.mustObserve=false;
        w.phase=offer.read?'ready':result.verifiedAt?'verifying':'awaiting_verification';
        if(frames.ref)w.lastFramePage=offer.pageId;
        if(!w.plan&&!w.offer&&w.order===offer.order && !controller.signal.aborted){
          const follow=launch(w,offer.text,{resume:offer.resume,follow:true,observation,frame:frames.ref});
          // A live frame lease must end after the request has consumed it.
          // Text-only reconciliation does not hold the device.
          if(frames.ref)await follow;
        }else if(w.phase==='verifying'&&!w.plan&&!w.offer)complete(w);
      }catch{
        if(current()&&!w.handing){
          if(offer.read){w.issue='unreadable';w.mustObserve=true;w.phase='ready';}
          else uncertain(w);
        }
      }finally{
        await frames.close?.().catch(()=>{});
        if(w.action===controller){w.action=null;w.activity=null;wake(w);}
      }
    }
    device=work().finally(()=>{device=null;});
  }
  async function commit(w,b){
    const offer=w.offer;
    if(!offer||offer.commandId!==b.commandId||w.handing||offer.order!==w.order||offer.run!==w.runId
        ||offer.model!==w.model)fail('expired');
    w.offer=null;
    if(now()-offer.issued>30000){
      if(offer.destination&&offer.checked)uncertain(w,'switch_unknown');
      else w.issue='expired';
      wake(w);fail('expired');
    }
    if(offer.destination&&(!offer.checked||device||b.app!==w.app))fail('expired');
    if(b.status!=='stopped'){
      if(b.status==='unknown')stop(w,'pause',false);
      else {w.issue='stale';wake(w);}
      return;
    }
    if(offer.op){stop(w,offer.op,true);return;}
    if(b.pageId!==offer.pageId||b.targetId!==w.targetId||w.blocked||(!offer.resume&&w.paused))fail('target_required');
    if(offer.read&&device)fail('phone_busy');
    w.handing=true;
    try{
      if(device){
        // A gesture already issued may still return a valid receipt. Seal
        // new steps synchronously, then wait for the executing boundary.
        if(!w.receipt.attempted)w.action?.abort();
        await device;
      }
      if(!valid(w)||w.order!==offer.order||w.offer||w.paused&&!offer.resume||w.blocked)return;
      if(w.receipt.attempted){uncertain(w);return;}
      if(now()-offer.issued>30000){w.issue='expired';fail('expired');}
      if(!offer.read){
        if(!offer.resume&&w.runId&&w.runId!==offer.nextRunId){
          // The next task receives its own receipt and compaction namespace.
          if(!w.detached)resetHistory(w);
          if(!w.turns.length)record(w,[{role:'user',content:offer.text}]);
        }
        if(!offer.resume&&(!w.goal||w.runId!==offer.nextRunId))w.goal=offer.text;
        w.runId=offer.nextRunId;w.detached=false;
        w.revision++;
      }
      if(offer.destination){
        const to=b.arrival;
        if(!w.navigation||!offer.checked||b.app!==w.app||!arrived(w,offer.destination,to)||w.retiredTargets.has(to.targetId)){
          uncertain(w,'switch_unknown');return;
        }
        const source=w.app;
        w.retiredTargets.add(w.targetId);
        Object.assign(w,{previousApp:source,app:to.app,pageId:to.pageId,targetId:to.targetId,
          lastFramePage:null,previousBatch:null,phase:'observing',mustObserve:true,canSee:false});
        w.receipt={completed:[],switched:true};
        const id=randomUUID();
        record(w,[{role:'assistant',content:'',toolCall:{id,name:'switch_app',args:{target:to.app}}},
          {role:'tool',name:'switch_app',toolCallId:id,content:JSON.stringify({ok:true,from:source,app:to.app})}]);
        observeAgain(w,offer.text,false);
        return;
      }
      execute(w,offer);
    }finally{w.handing=false;wake(w);}
  }
  async function call(b){
    let auth;
    try{auth=identity();}catch{close();fail('ACCOUNT_CHANGED');}
    const {owner,epoch}=auth;
    if(s&&s.epoch!==epoch)close();
    if(!owner||!epoch||signal.aborted)fail('ACCOUNT_CHANGED');
    if(b.op==='configure'){
      if(b.binding!==epoch||s?.action||s?.handing)fail('expired');
      const model=pickModel(available,b.selection);
      if(!model)fail('model_changed');
      if(s){cancelPlan(s);s.model=model;s.caption=null;s.revision++;wake(s);}
      write(key(owner),choice(model));
      return {...catalog(owner),...(s?snap(s):{})};
    }
    if(b.op==='catalog'||b.op==='open'){
      let saved=read(key(owner));
      if(!saved){
        const first=await fallback();
        if(identity().epoch!==epoch)fail('ACCOUNT_CHANGED');
        if(first&&!read(key(owner))&&pickModel(available,first))write(key(owner),choice({...first,effort:undefined}));
      }
      const info=catalog(owner);
      if(b.op==='catalog')return info;
      if(!s)s={epoch,id:randomUUID(),history:'skydive-'+randomUUID(),runId:'',seq:1,revision:1,order:0,
        submissions:new Set(),retiredTargets:new Set(),captionSeq:0,phase:'ready',caption:null,issue:info.issue,model:pickModel(available,info.selection),turns:[],
        activity:null,receipt:{completed:[]},metrics:{}};
      return {...info,...snap(s)};
    }
    const w=s;
    if(!w||b.sessionId!==w.id)fail('expired');
    if(b.op==='close'){close();return {closed:true};}
    if(b.op==='watch'){
      if(w.seq===b.seq&&(w.action||w.plan)){
        await new Promise(resolve=>{
          w.wake?.();
          const timer=setTimeout(done,15000);
          function done(){clearTimeout(timer);if(w.wake===done)w.wake=null;resolve();}
          w.wake=done;
        });
      }
      return snap(w);
    }
    if(w.runId!==b.runId||b.revision!==w.revision)fail('expired');
    if(b.op==='foreground'){
      // Editing can suppress proof. A hint may invalidate work but cannot
      // bind an app, authorize a read, or manufacture a page identity.
      if(w.offer?.destination&&w.offer.checked)fail('phone_busy');
      if(b.invalidateOnly===true){
        if(!token(b.targetId)||w.retiredTargets.has(b.targetId)||w.handing)fail('target_required');
        cancelPlan(w);w.action?.abort();
        w.invalidated=true;w.mustObserve=true;w.lastFramePage=null;w.canSee=false;
        if(w.receipt.attempted)uncertain(w);
        wake(w);return snap(w);
      }
      if(!token(b.app)||!token(b.targetId)||!token(b.pageId)||b.navigation!==true||
         w.retiredTargets.has(b.targetId)||w.handing)fail('target_required');
      if(w.targetId===b.targetId&&w.app!==b.app)fail('target_required');
      if(!w.invalidated&&(!w.targetId||w.targetId===b.targetId&&w.pageId===b.pageId))return snap(w);
      w.invalidated=false;
      const old=w.targetId, goal=w.goal;
      if(old&&old!==b.targetId){
        w.retiredTargets.add(old);
        w.previousApp=w.app;
      }
      cancelPlan(w);
      w.action?.abort();
      Object.assign(w,{app:b.app,pageId:b.pageId,targetId:b.targetId,lastFramePage:null,
        previousBatch:null,canSee:false,mustObserve:true,caption:null,activity:null});
      if(w.receipt.attempted)uncertain(w);
      wake(w);
      if(device)await device;
      if(valid(w)&&!b.beforeInput&&!w.finished&&!w.paused&&!w.blocked&&w.targetId===b.targetId&&w.pageId===b.pageId&&
         !w.plan&&!w.offer&&!device&&goal&&w.runId&&w.phase!=='ended')observeAgain(w,goal,false);
      return snap(w);
    }
    if(b.op==='select'){
      const m=pickModel(available,b.selection);
      if(!m)fail('model_changed');
      if(w.action||w.handing){w.issue='phone_busy';wake(w);return snap(w);}
      cancelPlan(w);write(key(owner),choice(m));w.model=m;w.issue=null;w.caption=null;w.revision++;wake(w);
      return {...catalog(owner),...snap(w)};
    }
    if(['pause','cancel'].includes(b.op)){
      stop(w,b.op,b.status==='stopped');return snap(w);
    }
    if(b.op==='reobserve'){
      const old=w.offer;
      if(!old||old.commandId!==b.commandId||old.order!==w.order||w.handing||old.op||
        b.targetId!==w.targetId||b.app!==w.app||!token(b.pageId)||b.pageId===w.pageId)fail('expired');
      w.offer=null;w.pageId=b.pageId;
      if(device){w.issue='page_changed';wake(w);}
      else observeAgain(w,old.text,old.resume);
      return snap(w);
    }
    if(b.op==='check'){
      const offer=w.offer;
      if(offer?.destination && offer.commandId===b.commandId && device){
        // A switch cannot outrun an outstanding phone receipt or frame lease.
        await device;
        if(!valid(w)||w.offer!==offer)return {...snap(w),admitted:false};
      }
      if(!offer || offer.commandId!==b.commandId || offer.order!==w.order || w.handing ||
          offer.model!==w.model || offer.run!==w.runId || now()-offer.issued>30000 ||
          (!offer.op && (w.blocked || b.pageId!==offer.pageId || b.targetId!==w.targetId ||
             b.app!==w.app || w.paused&&!offer.resume || offer.read&&device))){
        if(offer?.commandId===b.commandId){w.offer=null;w.issue='stale';wake(w);}
        return {...snap(w),admitted:false};
      }
      if(offer.destination){
        if(offer.checked||!w.navigation||device||w.receipt.attempted)return {...snap(w),admitted:false};
        offer.checked=true;
      }
      return {...snap(w),admitted:true,commandId:offer.commandId,remainingMs:30000-(now()-offer.issued)};
    }
    if(b.op==='commit'){await commit(w,b);return snap(w);}
    if(b.op==='deny'&&b.commandId===w.offer?.commandId){w.offer=null;wake(w);return snap(w);}
    if(!['input','resume'].includes(b.op)||!Number.isSafeInteger(b.order)||b.order<=w.order||w.handing)fail('expired');
    if(!token(b.targetId)||!token(b.pageId)||!token(b.app))fail('target_required');
    if(w.invalidated||w.retiredTargets.has(b.targetId))fail('target_required');
    if(w.targetId&&(b.targetId!==w.targetId||b.app!==w.app)){
      if(b.protocol!==2)close();
      fail('target_required');
    }
    const resume=b.op==='resume';
    if(w.cancelled)fail('expired');
    if(resume&&(w.phase!=='paused'||w.blocked||w.receipt.attempted))fail('expired');
    if(resume&&!w.goal){
      // Returning from a protected app while idle has no task to replay.
      w.paused=false;w.phase='ready';w.order=b.order;wake(w);
      return {...snap(w),accepted:true,order:b.order};
    }
    if(!resume&&(w.uncertain||w.blocked||w.paused)){
      if(b.protocol===2)fail('expired');
      w.issue=w.uncertain?'phone_outcome_unknown':'paused';wake(w);return snap(w);
    }
    const text=resume?w.goal:b.text;
    if(typeof text!=='string'||!text.trim()||text.length>4096||w.phase==='ended')fail('invalid_action');
    if(w.offer?.destination&&w.offer.checked){if(b.protocol===2)fail('phone_busy');w.issue='phone_busy';wake(w);return snap(w);}
    if(!resume&&b.commandId!=null){
      if(!token(b.commandId)||w.submissions.has(b.commandId)||w.submissions.size>=4096)fail('expired');
    }
    if(device&&(w.finished||w.mustObserve||resume))fail('phone_busy');
    if(!resume&&w.finished){
      resetHistory(w);w.finished=false;w.detached=true;w.phase='ready';w.caption=null;
    }
    if(resume){w.paused=false;w.phase='ready';w.mustObserve=true;}
    w.issue=null;
    w.navigation=b.navigation===true;
    Object.assign(w,{app:b.app,targetId:b.targetId,pageId:b.pageId,order:b.order});
    if(w.mustObserve){
      cancelPlan(w);
      if(!resume)record(w,[{role:'user',content:text}]);
      observeAgain(w,text,resume);
    }else void launch(w,text,{resume});
    if(!resume&&b.commandId)w.submissions.add(b.commandId);
    return {...snap(w),accepted:true,commandId:b.commandId,order:b.order};
  }
  // The preview HTTP transport discards most 409 codes. Carry expected
  // refusals in-band for v2 clients, keeping the original strict API.
  async function request(b){
    try{return await call(b);}catch(e){
      if(b.protocol!==2||!['expired','target_required','phone_busy','invalid_action','stale','model_changed'].includes(e.message))throw e;
      if(!s||s.id!==b.sessionId||!valid(s))return {closed:true};
      return {...snap(s),accepted:false,rejection:s.uncertain?'phone_outcome_unknown':e.message};
    }
  }
  return {call:request,close,busy:()=>!!(s||device),owns:id=>s?.history===id};
}
