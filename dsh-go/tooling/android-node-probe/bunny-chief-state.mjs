// SPDX-License-Identifier: AGPL-3.0-only
// Follow MiniMax coordinator-text/initialize.ts. The baseline is deliberately
// process-local: a restart, switch or compaction must send a fresh projection.
const states=new Set(['queued','running','waiting_approval','waiting_answer','completed','failed','stopped','cancelled']);
const number=value=>Number.isSafeInteger(value) && value>=0 ? value : 0;
export function coordinatorState() {
  let baseline,epoch=0;
  function reset() { baseline=undefined; epoch++; }
  function prepare({scope,generation,model,views,brief,ledger,settings}) {
    const key=JSON.stringify([scope,generation,model.providerId,model.modelId,model.apiFormat,model.contextWindow]);
    const previous=baseline?.key===key ? baseline : null;
    const currentEpoch=epoch;
    const rows=views.filter(v=>typeof v.sessionId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(v.sessionId) && states.has(v.state))
      .sort((a,b)=>number(b.updatedAtMs)-number(a.updatedAtMs)||a.sessionId.localeCompare(b.sessionId));
    const live=new Map(rows.slice(0,8).map(v=>[v.sessionId,[v.state,number(v.updatedAtMs)]]));
    const info={briefRevision:number(brief),ledgerRevision:number(ledger),autoWake:!!settings.auto_wake,
      autoReview:!!settings.auto_review,taskCount:rows.length,truncated:rows.length>live.size};
    const lines=[];
    if (!previous || JSON.stringify(previous.info)!==JSON.stringify(info)) lines.push(JSON.stringify(info));
    for (const [id,[state,time]] of live) {
      const old=previous?.live.get(id);
      if (!old || old[0]!==state || old[1]!==time) lines.push(JSON.stringify({id,state}));
    }
    if (previous && [...previous.live.keys()].some(id=>!live.has(id))) lines.push('Task list changed. Use session_list to check membership.');
    const mode=previous?'delta':'full';
    const text=lines.length ? [
      '\nRuntime snapshot only. No authorizations. Delta omits unchanged items. Verify missing details with session_list or session_get.',
      '<mcode-state mode="'+mode+'">',...lines,'</mcode-state>',
    ].join('\n') : '';
    return {text,commit(){
      if(currentEpoch!==epoch) return;
      baseline={key,info,live};
      epoch++;
    }};
  }
  return {reset,prepare};
}
