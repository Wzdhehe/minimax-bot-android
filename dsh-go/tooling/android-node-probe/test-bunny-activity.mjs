// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinate} from './bunny-actions.mjs';

for(const mode of ['allow','deny','fail']){
  test('task control progress: '+mode, async()=>{
    const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
    const run={model,worker:model,id:'main',source:{kind:'main',sessionId:'root'},
      permission:{action:'assignment_stop',params:{title:'检查资料',sessionId:'private'},allow:mode!=='deny'}};
    let during,receipt;
    const work=coordinate(run,{input:[{role:'user',content:'stop'}],check(){},
      chief:{async invoke(){
        during=run.activity;
        if(mode==='fail')throw Error('version_conflict');
        return {ok:true};
      }},
      client:{stream({onEvent}){
        receipt=run.recentActivity?.value;
        onEvent({choices:[{delta:{content:'done'}}]});
      }}},()=>{});
    if(mode==='fail')await assert.rejects(work,/version_conflict/);
    else await work;
    const expected={tool:'assignment_stop',title:'检查资料'};
    assert.deepEqual(during,mode==='deny'?undefined:expected);
    assert.deepEqual(receipt,mode==='allow'?{...expected,done:true}:undefined);
    assert.equal(run.activity,undefined);
    assert.equal(run.recentActivity,undefined);
  });
}

test('main tool label only exists during the call, not the following model step',async()=>{
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
  const run={model,id:'list'};
  let calls=0,during;
  await coordinate(run,{input:[{role:'user',content:'检查任务'}],check(){},
    chief:{async invoke(){during=run.activity;return {ok:true};}},
    client:{stream({onEvent}){
      assert.equal(run.activity,undefined);
      const delta=++calls===1?{tool_calls:[{id:'list',function:{name:'session_list',arguments:'{}'}}]}:{content:'ok'};
      onEvent({choices:[{delta}]});
    }}},()=>{});
  assert.deepEqual(during,{tool:'session_list'});
  assert.equal(calls,2);
});
