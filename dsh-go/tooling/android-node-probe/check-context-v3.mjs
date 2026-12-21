// SPDX-License-Identifier: AGPL-3.0-only
// Integration probe for the merged helper lifecycle. No paid provider.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {coordinate} from './bunny-actions.mjs';
import {mainHelpers} from './bunny-evidence.mjs';
import {createSubagents} from '../../runtime/minimax-bot-host/bunny-subagents.mjs';
import {createChildSessions} from '../../runtime/minimax-bot-host/bunny-child-sessions.mjs';
const model={modelId:'m',providerId:'demo',apiFormat:'openai-completions',contextWindow:64000};
const call=(name,args,n)=>({tool_calls:[{index:0,id:'call'+n,function:{name,arguments:JSON.stringify(args)}}]});
for(const role of ['assistant','task']) {
  const db=new DatabaseSync(':memory:');
  const signal=AbortSignal.timeout(5000),check=()=>signal.throwIfAborted();
  const ctx={sessionId:'s',turnId:'turn',signal,check};
  const sessions=createChildSessions(db,()=>0)('s','p',()=>true);
  const gate=Promise.withResolvers();
  let leaf=0,parent=0,id;
  async function execute({steering,history,prompt,signal,check,grant}){
    assert.match(prompt,/Completion criterion: verify/);
    const response=await coordinate({role:'child',steering,model,grant},{
      signal,check,input:[...history,{role:'user',content:prompt}],
      client:{async stream({request,onEvent}){
        assert.ok(!request.tools.some(t=>t.function.name.startsWith('task')));
        if(!leaf++){
          await gate.promise;
          onEvent({choices:[{delta:call('deliver_file',{name:'obsolete'},0)}]});
        } else {
          assert.ok(JSON.stringify(request).includes('corrected goal'));
          onEvent({choices:[{delta:{content:'verified answer'}}]});
        }
      }},
    },()=>{});
    return response.join('\n');
  }
  const options=role==='task'?{children:createSubagents({db,execute}).forTurn(ctx,1,model,()=>1,sessions)}:
    {chief:{},helpers:mainHelpers({model,limit:1,execute,ctx,sessions})};
  const result=await coordinate({role,model,worker:model,source:{kind:role,sessionId:'s'}},{
    ...options,signal,check,input:[{role:'user',content:'check in parallel'}],
    client:{async stream({request,onEvent}){
      const raw=JSON.stringify(request);
      let delta;
      switch(++parent){
        case 1:
          assert.ok(request.tools.some(t=>t.function.name==='task_query'));
          delta=call('task',{agent_name:'verifier',prompt:'check',description:'verify'},1);break;
        case 2:
          id=JSON.parse(request.messages.at(-1).content).task_id;
          assert.ok(id);
          delta=call('task_append',{task_id:id,content:'corrected goal'},2);break;
        case 3:
          assert.ok(raw.includes('steered'));
          gate.resolve();
          delta={content:'too early'};break;
        case 4:
          assert.ok(raw.includes('background-task-finished'));
          delta=call('task_output',{task_id:id,offset:0},4);break;
        case 5:
          assert.ok(raw.includes('verified answer'));
          delta={content:'ready'};break;
        default:assert.fail('unexpected stream');
      }
      onEvent({choices:[{delta}]});
    }},
  },()=>{});
  assert.deepEqual(result,['ready']);
  assert.equal(leaf,2);
  db.close();
  console.log('PASS',role,'background, steering, stale action rejection, wake and output');
}
