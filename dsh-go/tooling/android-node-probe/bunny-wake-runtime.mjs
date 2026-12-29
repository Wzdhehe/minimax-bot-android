// SPDX-License-Identifier: AGPL-3.0-only
// Durable events stay with the owner of each transaction (cron slots,
// report batches and peer receipts). Coalesce pulses, never the source rows.
export function wakeRuntime({parkReports=false,clock=Date.now, monotonic=clock===Date.now ? ()=>performance.now() : clock, handlers, busy=()=>false}) {
  const due=new Map(), active=new Map();
  let timer,armedAt,closed=false;
  let offset=clock()-monotonic();
  // Piggyback on Android connectivity snapshots. A wall-clock change or
  // sleep must not leave an old relative timer hiding a calendar deadline.
  function checkTime() {
    if (closed) return;
    const current=clock()-monotonic();
    if (Math.abs(current-offset)<1000) return;
    offset=current;
    // Relative delays use monotonic time and need no correction.
    if(due.has('clock')) request('clock');
  }
  function request(kind,delay=0) {
    if(closed || !Object.hasOwn(handlers,kind)) return;
    const at=monotonic()+delay;
    due.set(kind,Math.min(due.get(kind)??Infinity,at));
    arm();
  }
  // Preview signals idle on turn settlement, settings writes and reconnect.
  // Keep a blocked report in the existing due map without a 500 ms timer.
  const blocked=k=>parkReports && k==='reports' &&
    (busy() || [...active.keys()].some(other=>other!=='clock'));
  function arm() {
    if(closed) return;
    const next=Math.min(...[...due].filter(([k])=>!active.has(k) && !blocked(k)).map(([,v])=>v));
    if(timer && armedAt===next) return;
    clearTimeout(timer);
    timer=undefined;
    if(Number.isFinite(next)) {
      armedAt=next;
      timer=setTimeout(()=>{timer=undefined;pulse();},Math.max(0,next-monotonic()));
      timer.unref?.();
    }
  }
  function pulse() {
    if(closed) return;
    // Clock work must keep its deadlines while model work is blocked.
    for(const [kind,fn] of Object.entries(handlers)) {
      if(!due.has(kind)||due.get(kind)>monotonic()||active.has(kind)) continue;
      if(blocked(kind))continue;
      if(kind!=='clock' && (busy() || [...active.keys()].some(k=>k!=='clock'))) {
        due.set(kind,monotonic()+500);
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
  return {request,pulse,checkTime,resume:arm,close(){
    closed=true;clearTimeout(timer);due.clear();
    return Promise.allSettled([...active.values()]);
  }};
}
