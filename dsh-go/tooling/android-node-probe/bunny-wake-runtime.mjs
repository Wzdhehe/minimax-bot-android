// SPDX-License-Identifier: AGPL-3.0-only
// Durable events stay with the owner of each transaction (cron slots,
// report batches and peer receipts). Coalesce pulses, never the source rows.
export function wakeRuntime({clock=Date.now, handlers, busy=()=>false}) {
  const due=new Map(), active=new Map();
  let timer,closed=false;
  function request(kind,delay=0) {
    if(closed || !Object.hasOwn(handlers,kind)) return;
    const at=clock()+delay;
    due.set(kind,Math.min(due.get(kind)??Infinity,at));
    arm();
  }
  function arm() {
    clearTimeout(timer);
    if(closed) return;
    const next=Math.min(...[...due].filter(([k])=>!active.has(k)).map(([,v])=>v));
    if(Number.isFinite(next)) {
      timer=setTimeout(pulse,Math.max(0,next-clock()));
      timer.unref?.();
    }
  }
  function pulse() {
    if(closed) return;
    // Clock work must keep its deadlines while model work is blocked.
    for(const [kind,fn] of Object.entries(handlers)) {
      if(!due.has(kind)||due.get(kind)>clock()||active.has(kind)) continue;
      if(kind!=='clock' && (busy() || [...active.keys()].some(k=>k!=='clock'))) {
        due.set(kind,clock()+500);
        continue;
      }
      due.delete(kind);
      const run=Promise.resolve().then(()=>{if(!closed)return fn();})
        .catch(()=>request(kind,5000)).finally(()=>{active.delete(kind);arm();});
      active.set(kind,run);
    }
    arm();
    return Promise.allSettled([...active.values()]);
  }
  return {request,pulse,close(){
    closed=true;clearTimeout(timer);due.clear();
    return Promise.allSettled([...active.values()]);
  }};
}
