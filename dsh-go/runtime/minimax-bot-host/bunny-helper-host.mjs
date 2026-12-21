// SPDX-License-Identifier: AGPL-3.0-only
// Main-chat leaves use a host-owned client and controller. No parent lease,
// user files, web grants, raw model traces or replayable work in the wake queue.
export function helperHost({enabled,autoWake,request,select,summarize,publish}) {
  const groups=new Map();
  let current, closed=false, waking;
  function supersede(){
    current=undefined;
    waking?.abort();
  }
  function open({sessions,model,project,create}) {
    if(closed || !sessions.valid()) return;
    const key=sessions.scopeKey;
    let group=groups.get(key);
    if(!group) {
      group={jobs:new Map(),controller:new AbortController()};
      groups.set(key,group);
    }
    group.idle=false;
    const {jobs,controller}=group;
    const check=()=>{
      controller.signal.throwIfAborted();
      if(closed || !enabled() || !sessions.valid()) throw Error('child_unavailable');
    };
    const batch={model,project,sessions,group,ids:new Set(),released:false};
    current=batch;
    const helper=create({signal:controller.signal,check});
    function ready(){
      if(closed || current!==batch || !batch.released || jobs.size) return;
      if(batch.ids.size && autoWake()) request();
      else current=undefined;
    }
    group.ready=ready;
    return {
      jobs,helper,check,
      detachable:()=>!closed && current===batch && autoWake() && sessions.valid(),
      adopt(id){batch.ids.add(id);},
      track(job){
        batch.ids.add(job.id);
        const remove=()=>{
          jobs.delete(job.id);
          if(!jobs.size && group.idle) groups.delete(key);
          group.ready();
        };
        job.done.then(remove,remove).catch(()=>{});
      },
      release(){
        group.idle=true;
        if(!jobs.size) groups.delete(key);
      },
      finish(ok){
        if(current!==batch) return;
        group.idle=true;
        if(!jobs.size) groups.delete(key);
        if(!ok){current=undefined;return;}
        batch.released=true;
        ready();
      },
    };
  }
  async function drain(){
    const batch=current;
    if(!batch?.released || batch.group.jobs.size || waking || closed) return;
    const {sessions,model,ids}=batch;
    const controller=new AbortController();
    waking=controller;
    const valid=()=>!closed && current===batch && enabled() && autoWake() &&
      !controller.signal.aborted && sessions.valid();
    const same=m=>m && m.providerId===model.providerId && m.modelId===model.modelId;
    try {
      if(!valid() || !same(await select()) || !valid()) return;
      const pending=sessions.journal.list(true).filter(row=>ids.has(row.task_id));
      if(!pending.some(row=>['succeeded','failed'].includes(row.status))) return;
      // A sibling can finish before the parent exits. Include its bounded
      // result in the joint answer, but only late work can trigger a wake.
      const evidence=[];
      for(const id of ids){
        const row=sessions.journal.lookup(id);
        if(row?.status!=='succeeded') continue;
        const pair=sessions.fork(row.task_id)?.history.slice(-2);
        if(pair?.length===2) evidence.push({question:pair[0].content,answer:pair[1].content});
      }
      // Never invent a user turn or allow a helper result to invoke tools.
      if(!evidence.length && !pending.some(row=>row.status==='failed')) return;
      const text=evidence.length
        ? await summarize({model,evidence,incomplete:ids.size-evidence.length,signal:controller.signal})
        : '后台助手未能完成核查，本次没有可用的核查结果。';
      if(typeof text!=='string' || !text.trim() || !valid() || !same(await select()) || !valid()) return;
      await publish(pending[0].task_id,text.trim(),batch.project);
      sessions.journal.acknowledge(pending.map(row=>row.task_id));
    } catch {
      // No paid retry. The journal remains unread for the next normal turn.
    } finally {
      if(current===batch) current=undefined;
      waking=undefined;
    }
  }
  async function close(){
    closed=true;
    supersede();
    const pending=[];
    for(const group of groups.values()){
      group.controller.abort();
      for(const job of group.jobs.values()) pending.push(job.done);
    }
    await Promise.allSettled(pending);
    groups.clear();
  }
  return {open,supersede,drain,close};
}
