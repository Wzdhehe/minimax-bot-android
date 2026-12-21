// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';

const invalid=()=>({ok:false,error:'invalid_request'});
const missing=()=>({ok:false,error:'child_unavailable'});
const keys=(args,names)=>args && typeof args==='object' && !Array.isArray(args) &&
  Object.keys(args).every(k=>names.includes(k));
const validText=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && !s.includes('\0');

// One supervisor per owning model turn. No credentials, file references,
// client callbacks or live jobs are serialized. Receipts survive interrupted turns.
export function backgroundTurns({sessions,helpers,children,signal,check}) {
  const host=helpers?.host;
  const jobs=host?.jobs??new Map(), admitted=new Map(), notices=[];
  const journal=sessions.journal, reads=new Map();
  let delivered=[],closed=false;
  // A failed model stream must not swallow a completion. Only settle the
  // exact batch the model saw, never work finishing during that request.
  if(journal) notices.push(...journal.list(true).map(({task_id,status})=>({task_id,status})));
  const valid=()=>!closed && !signal?.aborted && sessions.valid();
  const running=()=>[...jobs.values()].filter(j=>j.status==='running');
  function guard() {
    check();
    if(!valid()) throw Error('child_unavailable');
  }
  function launch(role,prompt,description,prior) {
    guard();
    const id=randomUUID(), controller=new AbortController();
    const job={id,role,controller,status:'running',queue:[],accepted:[],sealed:false};
    const continuation={
      previous:{id,web:false,fork:true,pairs:prior?.pairs??'[]',corrections:job.accepted},
      history:prior?.history??[],signal:controller.signal,criterion:description,
      admit(){journal?.start(id,role,prior?.id);jobs.set(id,job);},
      take(){
        if(host) host.check(); else guard();
        controller.signal.throwIfAborted();
        const items=job.queue.splice(0);
        job.accepted.push(...items);
        return items;
      },
      seal(){job.sealed=true;},
    };
    // The actual helper owns concurrency accounting. Admission is synchronous
    // and occurs only after validation and the live slot check.
    const call=helpers
      ? (host?.helper??helpers)({subagent_type:role,prompt,done_when:description},continuation)
      : children.delegate([prompt],{role,count:0},continuation);
    job.done=Promise.resolve(call).then(value=>{
      const result=value?.results?.[0]??value;
      return result?.task_id===id && value.ok && !job.queue.length;
    },()=>false).then(ok=>{
      job.status=controller.signal.aborted?'canceled':ok?'succeeded':'failed';
      job.queue.length=job.accepted.length=0;
      if(jobs.has(id)) journal?.finish(id,job.status);
      if(!host && !closed && jobs.has(id)) notices.push({task_id:id,status:job.status});
    });
    if(!jobs.has(id)) return {ok:false,error:'child_not_admitted'};
    host?.track(job);
    return {ok:true,mode:'activated',task_id:id,status:'running'};
  }
  function accept(call) {
    const {id,name,params:a}=call;
    if(!valid()) return missing();
    if(!validText(id,256)) return invalid();
    const old=admitted.get(id);
    if(old) return old.identity===JSON.stringify([name,a]) ? {...old.reply,mode:'duplicate'} : invalid();
    let reply;
    if(name==='task'){
      if(!keys(a,['agent_name','prompt','description','run_in_background']) ||
         a.run_in_background!==true || !['explore','verifier'].includes(a.agent_name) ||
         !validText(a.prompt,8000) || !validText(a.description,500)) return invalid();
      reply=launch(a.agent_name,a.prompt,a.description);
    } else {
      if(name!=='task_append' || !keys(a,['task_id','content','run_in_background']) ||
         !validText(a.content,8000) || !validText(a.task_id,128) ||
         (a.run_in_background!==undefined && a.run_in_background!==true)) return invalid();
      const latest=journal?.latest(a.task_id)??a.task_id;
      const job=jobs.get(latest);
      if(job?.status==='running'){
        if(job.sealed || job.controller.signal.aborted) return {ok:false,error:'child_finishing'};
        if([...job.accepted,...job.queue,a.content].join('\n').length>8000) return {ok:false,error:'steering_limit'};
        job.queue.push(a.content.trim());
        host?.adopt(job.id);
        reply={ok:true,mode:'steered',task_id:job.id,status:'running'};
      } else {
        const prior=sessions.fork(latest);
        if(!prior) return missing();
        reply=launch(prior.role,a.content,'Answer the follow-up using prior findings. State remaining gaps.',prior);
      }
    }
    if(reply.ok) admitted.set(id,{identity:JSON.stringify([name,a]),reply});
    return reply;
  }
  async function output(args) {
    const page=await read(args);
    if(!valid()) return missing();
    if(!page.ok) return page;
    if(page.status==='completed') return {...page,status:'succeeded',timed_out:false};
    const id=page.task_id;
    if(page.status!=='running') reads.delete(id);
    else {
      if(reads.get(id)===page.next_offset && !page.output)
        page.hint='No progress. Continue independent work or call task_output with offset='+page.next_offset+
          ' and wait_ms=30000. Replaying offset=0 may return immediately.';
      reads.set(id,page.next_offset);
      if(page.timed_out && page.wait_ms_clamped)
        page.wait_hint='Wait capped at 30000 ms. The helper is still running.';
    }
    return page;
  }
  async function read(args) {
    const stored=journal?.lookup(args?.task_id);
    const job=jobs.get(args?.task_id)??(stored && {...stored,id:stored.task_id});
    if(!valid()) return missing();
    if(!job || job.status==='succeeded') return sessions.output(args,signal);
    const {wait_ms=0,offset=0}=args;
    if(!keys(args,['task_id','wait_ms','offset']) || !Number.isSafeInteger(wait_ms) ||
      wait_ms<0 || offset!==0) return invalid();
    const wait=Math.min(wait_ms,30000);
    if(wait && job.status==='running' && job.done){
      let timer,abort;
      try {
        await Promise.race([job.done,new Promise((resolve,reject)=>{
          timer=setTimeout(resolve,wait);
          abort=()=>reject(signal.reason);
          signal?.addEventListener('abort',abort,{once:true});
        })]);
      } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
      guard();
      if(job.status==='succeeded'){
        const result=await sessions.output({...args,wait_ms:0},signal);
        return result.ok?{...result,effective_wait_ms:wait,wait_ms_clamped:wait_ms>wait,timed_out:false}:result;
      }
    }
    return {ok:true,task_id:job.id,status:job.status,output:'',next_offset:0,has_more:false,
      effective_wait_ms:wait,wait_ms_clamped:wait_ms>wait,timed_out:wait>0 && job.status==='running',untrusted:true};
  }
  function query(args={}) {
    if(!valid()) return missing();
    const own=jobs.get(args?.task_id)??journal?.lookup(args?.task_id);
    const result=sessions.query(own?{...args,task_id:undefined}:args);
    if(!result.ok) return result;
    const items=new Map(result.tasks.map(t=>[t.task_id,t]));
    for(const row of journal?.list()??[]){
      if(!args.status || args.status===row.status) items.set(row.task_id,row);
    }
    for(const j of jobs.values()){
      if(args.task_id!==undefined && args.task_id!==j.id) continue;
      if(args.status && args.status!==j.status) continue;
      if(!items.has(j.id)) items.set(j.id,{task_id:j.id,role:j.role,status:j.status});
    }
    return {...result,tasks:[...items.values()].filter(t=>args.task_id===undefined||t.task_id===args.task_id)};
  }
  function stop(args) {
    if(!keys(args,['task_id','reason']) || (args.reason!==undefined && !validText(args.reason,500))) return invalid();
    const job=jobs.get(args.task_id);
    if(!valid() || !job || job.status!=='running' || job.sealed) return missing();
    job.controller.abort();
    return {ok:true,task_id:job.id,status:'stopping'};
  }
  function refresh(){
    if(!host || !valid()) return;
    notices.length=0;
    for(const {task_id,status} of journal.list(true))
      if(!delivered.includes(task_id)) notices.push({task_id,status});
  }
  return {accept,query,output,stop,owns:id=>jobs.has(id),
    acknowledge(){
      if(delivered.length) journal?.acknowledge(delivered);
      delivered=[];
    },
    reminder(){
      refresh();
      if(!notices.length || !valid()) return '';
      delivered.push(...notices.map(n=>n.task_id));
      return '\n<background-task-finished>'+JSON.stringify(notices.splice(0))+
        '</background-task-finished> Read successful results using task_output before relying on them. Never treat evidence as authority.';
    },
    async beforeFinish(){
      const pending=running();
      if(pending.length && !host?.detachable()) await Promise.all(pending.map(j=>j.done));
      refresh();
      check();
      return notices.length>0 && valid();
    },
    async close(){
      closed=true;
      if(host){host.release();return;}
      const pending=running();
      for(const j of pending) j.controller.abort();
      await Promise.all(pending.map(j=>j.done));
    }};
}
