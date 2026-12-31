// SPDX-License-Identifier: AGPL-3.0-only
import {arrived} from './bunny-navigation.mjs';
import {randomUUID} from 'node:crypto';
import {init,only,plan,validText} from './bunny-duplex-tools.mjs';

const failure=error=>({ok:false,error});
const same=(a,b)=>a&&b&&['app','targetId','pageId','version','rotation'].every(k=>a[k]===b[k]);
const fresh=()=>({goal:'',instructions:[],constraints:'',result:'',pending:'',completed:0,recent:[],reply:'',unknown:null});
const recoverable=new Set(['timeout','context_exhausted','network_lost']);
const bounded=(values,item,n)=>[...values,item].slice(-n);

// One controller per user-initiated call. Only the trusted transport supplies
// scope. Capture it at ingress, never stamp delayed events with the latest run.
export function createDuplex(host,{now=()=>performance.now(),signal}={}){
  const {owner,epoch}=host.identity();
  if(!owner||!epoch||signal?.aborted)throw Error('ACCOUNT_CHANGED');
  let session,run=randomUUID(),phase='new',memory=fresh(),view,job,control,reading;
  let reconnects=0,kvCacheLength=0,confirmation=false,paused=false;
  const retiredTargets=new Set();
  const scope=()=>({sessionId:session?.id,runId:run});
  function stop(reason='client_closed'){
    if(phase==='closed')return;
    phase='closed';
    view=null;
    memory=fresh();
    job=control=reading=null;
    session?.abort.abort();
    host.stop({...scope(),reason});
  }
  signal?.addEventListener('abort',()=>stop(),{once:true});
  function live(){
    if(phase==='closed')return false;
    try{
      const id=host.identity();
      const stamp=host.screen();
      if(stamp?.protected===true||stamp?.blocked===true){stop('revoked');return false;}
      if(id.owner===owner&&id.epoch===epoch&&host.authorized()===true)return true;
    }catch{}
    stop('revoked');
    return false;
  }
  const matches=s=>live()&&session&&s?.sessionId===session.id&&s.runId===run;
  function screen(){
    if(!live())return;
    const s=host.screen();
    if(!s||!validText(s.app)||!validText(s.targetId)||!validText(s.pageId)||
       !Number.isSafeInteger(s.version)||s.version<0||![0,90,180,270].includes(s.rotation)||
       s.foreground!==s.app||host.allowed(s.app)!==true)return;
    const {app,targetId,pageId,version,rotation}=s;
    if(retiredTargets.has(targetId))return;
    return {app,targetId,pageId,version,rotation,foreground:s.foreground};
  }
  function status(){
    if(!live())return {phase:'closed'};
    const execution=job?{completed:job.count,attempt:job.attempt??null,sealed:!!job.sealed}:null;
    return structuredClone({phase,run,paused,confirmation,kvCacheLength,reconnects,execution,...memory});
  }
  function notify(s,data){
    if(!matches(s)||phase!=='ready')return false;
    host.send(s,{type:'input.standalone_event',event_id:randomUUID(),content:JSON.stringify({untrusted:true,...data})});
    return true;
  }
  function progress(s,text){
    if(!validText(text))return false;
    return notify(s,{progress:text});
  }
  async function observe(s){
    if(job||reading||control)return failure('busy');
    const lock=reading={};
    view=null;
    try{
      const frame=screen();
      if(!frame)return failure('target_required');
      const data=await host.observe(s,frame,session.abort.signal);
      if(!matches(s)||reading!==lock||!same(frame,screen())||typeof data!=='string')return failure('screen_changed');
      view={frame,id:randomUUID(),expires:now()+30000};
      memory.app=frame.app;
      return {ok:true,observation:view.id,previousApp:memory.previousApp,...frame,untrusted:true,visible:data.slice(0,4096),confirmation};
    }finally{if(reading===lock)reading=null;}
  }
  async function connect(reason){
    if(!live()||phase!=='new'&&phase!=='frozen')return;
    const recovery=phase==='frozen';
    phase='connecting';
    session={id:randomUUID(),abort:new AbortController(),seen:new Set()};
    const s=scope(),active=session.abort.signal;
    kvCacheLength=0;
    try{
      await host.open({...s,model:'MiniCPM-o-5.5',mode:'omni',reason,signal:active,
        init:init(run,recovery?status():null,{navigation:host.navigation===true,browser:host.browser===true})});
      if(!matches(s))return;
      if(recovery){
        const target=memory.app;
        const observed=await observe(s);
        if(!matches(s))return;
        if(!observed.ok||target&&target!==observed.app){
          confirmation=true;
          if(target)memory.app=target;
          observed.confirmation=true;
        }
        phase='ready';
        notify(s,{observed,confirmation,paused,remaining:memory.pending});
      }else phase='ready';
      return s;
    }catch{if(matches(s))stop('open_failed');}
  }
  async function disconnect(s,reason){
    if(!matches(s))return;
    if(phase==='frozen'){if(!recoverable.has(reason))stop(reason);return;}
    if(phase!=='ready'||!recoverable.has(reason)||reconnects>=2||(paused&&!memory.goal))return stop(reason);
    phase='frozen';
    reconnects++;
    const previous=session;
    if(job?.attempt)memory.unknown=job.attempt;
    if(job)memory.last={completed:job.count,failedAt:job.count+1,error:'disconnected'};
    confirmation ||= !memory.goal||!!memory.unknown||!!control;
    job=control=reading=view=null;
    previous.abort.abort();
    try{
      if(await host.stop({...s,reason})!=='stopped')return stop('stop_unknown');
      if(live()&&phase==='frozen'&&session===previous)return connect(reason);
    }catch{stop('stop_unknown');}
  }
  // Only local confirmation, after a fresh observation, can remove this latch.
  function confirm(s,observation){
    if(!matches(s)||phase!=='ready'||!confirmation||!view||view.id!==observation||
       now()>=view.expires||!same(view.frame,screen()))return false;
    confirmation=false;
    memory.unknown=null;
    return true;
  }
  function remember(name,a){
    if(name==='update_user_instruction'){
      if(!only(a,['run','goal','instruction','constraints'])||!validText(a.instruction)||
         ('goal'in a&&!validText(a.goal))||('constraints'in a&&a.constraints!==''&&!validText(a.constraints)))return failure('invalid');
      memory.instructions=bounded(memory.instructions,a.instruction,4);
      memory.goal=a.goal??(memory.goal||a.instruction);
      memory.constraints=a.constraints??memory.constraints;
    }else{
      if(!only(a,['run','result','pending'])||!validText(a.result)||(a.pending!==''&&!validText(a.pending)))return failure('invalid');
      memory.result=a.result;
      memory.pending=a.pending;
    }
    return {ok:true};
  }
  async function handoff(s,a){
    if(control||!only(a,['run','action','goal'])||!['pause','resume','cancel','replace'].includes(a.action)||
       (a.action==='replace'?!validText(a.goal):'goal'in a)||
       (a.action==='resume'&&(!paused||confirmation||!memory.goal))||
       (a.action==='pause'&&paused))return failure('invalid');
    const ticket=control={},nextRunId=randomUUID(),expires=now()+30000;
    const current=()=>matches(s)&&control===ticket&&phase==='ready';
    try{
      const request={...s,commandId:randomUUID(),nextRunId,action:a.action,goal:a.goal,expires,signal:session.abort.signal};
      let admitted;
      try{admitted=await host.approve(request);}catch{return failure('approval_unavailable');}
      if(admitted!==true||!current()||now()>=expires)return failure('denied');
      // Seal only after validation and approval. A dispatched action owns the
      // device until its receipt arrives. Never start the remaining steps.
      if(job){
        job.sealed=true;
        job.approval.abort();
        await job.done;
      }
      if(!current())return failure('stale');
      if(now()>=expires)return failure('expired');
      if(await host.handoff(request)!=='stopped'||!current()||now()>=expires){
        if(current())confirmation=true;
        return failure('stop_unknown');
      }
      view=reading=null;
      if(['replace','cancel'].includes(a.action)){
        const unknown=memory.unknown;
        memory=fresh();
        memory.unknown=unknown;
        memory.goal=a.goal??'';
      }
      paused=['pause','cancel'].includes(a.action);
      run=nextRunId;
      return {ok:true,run,paused,confirmation};
    }catch{
      if(current())confirmation=true;
      return failure('handoff_failed');
    }finally{if(control===ticket)control=null;}
  }
  async function execute(s,batch,v,j){
    const active=session.abort.signal;
    const current=()=>matches(s)&&phase==='ready'&&job===j;
    const check=cmd=>current()&&!j.sealed&&now()<v.expires&&same(v.frame,screen())&&
      (cmd.op!=='switch_app'||host.allowed(cmd.params.target)===true);
    let error,data;
    try{
      if(!batch.every(check))error='stale';
      else if(await host.approve({...s,commandId:j.id,batch:structuredClone(batch),frame:v.frame,expires:v.expires,signal:AbortSignal.any([active,j.approval.signal])})!==true)error='denied';
      for(const cmd of batch){
        if(error)break;
        if(!check(cmd)){error=j.sealed?'interrupted':'screen_changed_or_expired';break;}
        const index=j.count+1;
        j.attempt={index,op:cmd.op,app:v.frame.app,...cmd.op==='switch_app'&&{destination:cmd.params.target}};
        const proof={...s,commandId:j.id,index,frame:v.frame,expires:v.expires,signal:active,current:()=>check(cmd)};
        const result=await host.execute(cmd,proof);
        if(!current())return failure('stale');
        if(result?.ok!==true){
          if(result?.unknown||!['stale','denied','stopped'].includes(result?.error))throw Error();
          error=result.error;
          j.attempt=null;
          break;
        }
        if(cmd.op==='switch_app'){
          const to=screen();
          if(!to||!arrived(v.frame,cmd.params.target,to))throw Error('unconfirmed');
          retiredTargets.add(v.frame.targetId);
          memory.previousApp=v.frame.app;
          memory.app=to.app;
        }
        j.attempt=null;
        j.count++;
        memory.completed++;
        memory.recent=bounded(memory.recent,{app:v.frame.app,op:cmd.op,...cmd.op==='switch_app'&&{destination:cmd.params.target}},24);
        if(typeof result.data==='string')data=result.data.slice(0,4096);
      }
    }catch{
      error=j.attempt?'outcome_unknown':j.sealed?'interrupted':'unavailable';
      if(current()&&j.attempt){memory.unknown=j.attempt;confirmation=true;}
    }
    const receipt={ok:!error,completed:j.count,...error&&{failedAt:j.count+1,error}};
    if(current())memory.last=receipt;
    return {...receipt,...data&&{untrusted:true,data}};
  }
  function dispatch(s,name,a){
    if(name==='task_status'&&only(a,[]))return status();
    if(a?.run!==run)return failure('stale_run');
    if(name==='observe'&&only(a,['run']))return observe(s);
    if(['update_user_instruction','update_task_memory'].includes(name))return remember(name,a);
    if(name==='task_control')return handoff(s,a);
    if(paused||confirmation)return failure('confirmation_required');
    if(job||control||reading)return failure('busy');
    if(!view||a.observation!==view.id||now()>=view.expires)return failure('observe_first');
    const batch=plan(name,a,view.frame.app);
    if(!batch||name==='browser'&&host.browser!==true||
       batch.some(cmd=>cmd.op==='switch_app')&&host.navigation!==true)return failure('invalid');
    const v=view;
    view=null;
    const j=job={id:randomUUID(),count:0,approval:new AbortController()};
    j.done=execute(s,batch,v,j).finally(()=>{if(job===j)job=null;});
    return j.done;
  }
  async function event(s,e){
    if(!matches(s)||!e)return;
    s={sessionId:s.sessionId,runId:s.runId};
    if(e.type==='session.closed')return disconnect(s,e.reason);
    if(e.type==='error')return disconnect(s,e.error?.code??e.code??'error');
    if(phase!=='ready')return;
    const kv=e.kv_cache_length??e.usage?.kv_cache_length;
    if(Number.isSafeInteger(kv)&&kv>=0)kvCacheLength=kv;
    if(e.type==='response.spoken.delta'&&Array.isArray(e.steps)){
      for(const t of e.steps)if(t?.kind==='text'&&typeof t.text==='string')memory.reply=(memory.reply+t.text).slice(-320);
    }
    if(e.type!=='response.tool_call.done')return;
    const id=e.tool_call_id;
    if(!validText(id)||session.seen.has(id))return;
    if(session.seen.size>=8192)return stop('call_limit');
    session.seen.add(id);
    if(e.error)return;
    const before=session;
    let result;
    try{
      const raw=e.call.arguments??{};
      const json=typeof raw==='string'?raw:JSON.stringify(raw);
      if(json.length>16384)throw Error();
      result=await dispatch(s,e.call.name,JSON.parse(json));
    }catch{result=failure('invalid');}
    if(!live()||before!==session||phase!=='ready'||(s.runId!==run&&result.run!==run))return;
    host.send(scope(),{type:'input.tool_result',tool_call_id:id,content:JSON.stringify(result)});
    return result;
  }
  return {start:()=>connect('start'),scope,status,event,progress,disconnect,confirm,stop};
}
