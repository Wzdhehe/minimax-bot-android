// SPDX-License-Identifier: AGPL-3.0-only
import {disclose} from './bunny-deferred-tools.mjs';
// Synthetic, local serialization only. Never print message content.
import {planRequest,toolsForRequest} from './bunny-actions.mjs';
import assert from 'node:assert/strict';
const bytes=x=>Buffer.from(JSON.stringify(x));
for(const apiFormat of ['anthropic-messages','openai-completions','openai-responses','google-generative-ai']){
  const model={providerId:'fixture',apiFormat,modelId:'m',efforts:[],contextWindow:1000000,maxTokens:4096};
  const tools=disclose(toolsForRequest({role:'assistant',chief:true,recall:true,hasWorker:true}),new Map()).tools;
  const history=[];
  let last,previous,common,total=0;
  const start=performance.now(),heap=process.memoryUsage().heapUsed;
  for(let i=1;i<=1000;i++){
    history.push({role:'user',content:'turn '+i+' keep CSV',bunnyMinute:'2026-01-01T00:00+00:00 [UTC]'});
    const {request}=planRequest(model,history,tools,null,'assistant',{reminder:'settings '+(i%2)});
    const wire=bytes(request);
    const rows=request.contents??request.input??request.messages;
    assert.ok(rows.length>=2*i-1);
    const current=bytes([request.system??request.instructions??request.systemInstruction,request.tools,rows]);
    if(last){
      common=0;
      while(common<last.length&&last[common]===current[common])common++;
      if(i===100||i===1000)console.log(JSON.stringify({apiFormat,i,common,previous,wire:wire.length,
        toolBytes:bytes(request.tools).length,meanBytes:Math.round((total+wire.length)/i),
        heapDelta:process.memoryUsage().heapUsed-heap,elapsedMs:Math.round(performance.now()-start)}));
    }
    total+=wire.length;
    previous=current.length;
    last=current;
    history.push({role:'assistant',content:'ack '+i});
  }
}
