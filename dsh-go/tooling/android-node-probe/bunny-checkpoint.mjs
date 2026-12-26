// SPDX-License-Identifier: AGPL-3.0-only
import {projectFacts} from '../../runtime/minimax-bot-host/bunny-turn-facts.mjs';

// Mirrors harness/compaction/execution/checkpoint-shared-prefix.ts. A tool
// response can only invalidate this attempt, never enter action dispatch.
export function checkpointToolCall(e){
  return e?.content_block?.type==='tool_use' || e?.delta?.stop_reason==='tool_use' ||
    !!e?.choices?.some(c=>c.delta?.tool_calls?.length || c.finish_reason==='tool_calls') ||
    e?.item?.type==='function_call' || !!e?.response?.output?.some(o=>o.type==='function_call') ||
    !!e?.candidates?.some(c=>c.content?.parts?.some(p=>p.functionCall));
}
export async function checkpointRequest({shared,...args},send,project){
  const isolated=()=>send({...args,messages:project(args.messages)});
  if(!shared || shared.history.length!==args.messages.length-1) return isolated();
  const rows=shared.history;
  if(!rows.every((r,i)=>!r.toolCall && ['user','assistant'].includes(r.role) &&
      r.role===args.messages[i].role && r.content===args.messages[i].content)) return isolated();
  const control={role:'user',content:args.system+'\n'+args.messages.at(-1).content};
  try{
    return await send({...args,system:shared.system,checkpointTools:shared.tools,
      messages:[...projectFacts(project(rows)),control]});
  }catch(e){
    if(args.signal?.aborted || !['checkpoint_tool_call','context_window_too_small','request_too_large'].includes(e.message)) throw e;
    return isolated();
  }
}
