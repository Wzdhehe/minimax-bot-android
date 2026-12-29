// SPDX-License-Identifier: AGPL-3.0-only
// Real coordinator with synthetic host responses. No remote provider.
import assert from 'node:assert/strict';
import {coordinate} from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import {createUbuntuSessions,ubuntuNames} from '../../../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs';
const sessions=createUbuntuSessions();
const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:200000,maxTokens:1000};
const mobileSkills={prompt:'Fixture skill',bundle:()=>undefined};
let probes=0;
const catalogs=[];
for(const [role,enabled] of [['assistant',true],['task',true],['task',false],['task',true]]){
  const client={async stream({web,request,onEvent}){
    if(web){
      assert.equal(web.ubuntu,'status');
      probes++;
      return onEvent({web:{ubuntu:true,ok:true,available:enabled,lease:''}});
    }
    catalogs.push(request.tools.map(t=>t.function.name).sort());
    onEvent({choices:[{delta:{content:'done'}}]});
  }};
  const ubuntu=role==='task'?await sessions.connect({client,model,session:'t',attachments:{items:[]},
    resolveSkill:mobileSkills.bundle}):null;
  await coordinate({role,model,ubuntu,source:{kind:role,sessionId:'t'}},
    {client,mobileSkills,input:[{role:'user',content:'fixture'}],check(){}},()=>{});
}
assert.equal(probes,3);
assert.equal(catalogs.length,4);
const [main,on,off,resumed]=catalogs;
const guest=name=>name==='skill_run'||ubuntuNames.includes(name);
assert(!main.some(guest));
assert(on.includes('python') && on.includes('bash') && on.includes('skill_run'));
assert(off.includes('skill') && off.includes('run_code'));
assert.deepEqual(off,on.filter(name=>!guest(name)));
assert.deepEqual(resumed,on);
console.log('PASS catalogs main/on/off/resumed',catalogs.map(c=>c.length));
