// SPDX-License-Identifier: AGPL-3.0-only
import {createHmac,randomBytes} from 'node:crypto';
import {estimateTokens} from '../../runtime/minimax-bot-host/bunny-context-budget.mjs';

// The weak key is the wire object, never added to its serializable fields.
const hints=new WeakMap();
export function tagPlan(request,scope,role,plan,system,reminder){
  hints.set(request,{scope,role,history:plan.messageTokens,system:estimateTokens(system),dynamic:estimateTokens(reminder)});
}
const valid=n=>Number.isSafeInteger(n)&&n>=0;
const elapsed=(now,start)=>Math.max(0,Math.round(now()-start));
function token(e){
  return e?.delta?.text || e?.delta?.thinking || e?.delta?.partial_json ||
    e?.content_block?.text || e?.content_block?.type==='tool_use' ||
    e?.choices?.[0]?.delta?.content || e?.choices?.[0]?.delta?.tool_calls?.length ||
    (typeof e?.delta==='string' && e.delta) || e?.item?.type==='function_call' ||
    e?.candidates?.[0]?.content?.parts?.some(p=>p.text || p.functionCall);
}
export function contextMetrics(now=()=>performance.now()){
  const key=randomBytes(32), prior=new Map(),samples=[];
  let count=0,before=0,after=0;
  const digest=v=>createHmac('sha256',key).update(JSON.stringify(v??null)).digest('base64url');
  function start(kind,{request:q,apiFormat,providerId,modelId}){
    if(!q || typeof q!=='object') return;
    const hint=hints.get(q);
    const scope=hint?.scope;
    const role=hint?.role??kind;
    const rows=q.messages??q.contents??q.input??[];
    if(!Array.isArray(rows)) return;
    const offset=rows[0]?.role==='system'?1:0;
    const system=q.instructions??q.systemInstruction??q.system??(offset?rows[0].content:'');
    const sample={role:['assistant','task','worker','child','compact'].includes(role)?role:'other',
      estimatedTools:estimateTokens(q.tools),estimatedSystem:hint?.system??estimateTokens(system),
      estimatedHistory:hint?.history??estimateTokens(rows.slice(offset)),estimatedDynamic:hint?.dynamic??null,
      change:'unknown'};
    if(scope){
      const id=digest([scope,role]);
      const previous=prior.get(id);
      // Only process-local keyed fingerprints; no raw request snapshots.
      const next=[digest([providerId,modelId,apiFormat,q.model,q.thinking,q.reasoning,q.reasoning_effort,q.output_config,
        q.generationConfig,q.max_tokens,q.max_output_tokens,q.max_completion_tokens]),digest(system),digest(q.tools)];
      const end=Math.min(rows.length,offset+2048);
      for(let i=offset;i<end;i++) next.push(digest(rows[i]));
      if(previous){
        let i=0;
        while(i<previous.length && i<next.length && previous[i]===next[i]) i++;
        sample.change=['settings','system','tools'][i]??(i===previous.length && i===next.length?
          (end<rows.length?'unknown':'same'):i===previous.length?'append':'message');
        if(['append','message'].includes(sample.change)) sample.messageIndex=i-3;
      }else sample.change='first';
      prior.delete(id);
      if(prior.size>=32)prior.delete(prior.keys().next().value);
      prior.set(id,next);
    }
    const started=now();
    let read=null,creation=null,first=null;
    return {
      event(e){
        if(first===null && token(e)) first=elapsed(now,started);
        const u=e?.message?.usage??e?.response?.usage??e?.usage;
        const r=u?.cache_read_input_tokens??u?.prompt_tokens_details?.cached_tokens??
          u?.input_tokens_details?.cached_tokens??e?.usageMetadata?.cachedContentTokenCount;
        if(valid(r))read=Math.max(read??0,r);
        if(valid(u?.cache_creation_input_tokens))creation=Math.max(creation??0,u.cache_creation_input_tokens);
      },
      finish(usage){
        const input=usage?.inputTokens??null,output=usage?.outputTokens??null;
        const known=valid(input)&&valid(read)&&(apiFormat!=='anthropic-messages'||valid(creation));
        const uncached=known?input-read-(creation??0):null;
        if(samples.length>=16)samples.shift();
        samples.push({...sample,input,output,cacheRead:read,cacheCreation:creation,
          uncached:valid(uncached)?uncached:null,elapsedMs:elapsed(now,started),firstTokenMs:first});
      }
    };
  }
  return {start,compacted(sizes){count++;before+=sizes.transcript;after+=sizes.summary;},
    snapshot:()=>({count,before,after,samples:samples.slice()})};
}
