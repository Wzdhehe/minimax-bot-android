// SPDX-License-Identifier: AGPL-3.0-only
// JSON-lines transport for the Flutter host test. Only phone and model are synthetic.
import {createInterface} from 'node:readline';
import {createSkydive} from './bunny-skydive.mjs';
const model={providerId:'fixture',modelId:'synthetic',apiFormat:'anthropic-messages',inputs:['text']};
let calls=0,steps=0;
const ctrl=createSkydive({
  identity:()=>({owner:'fixture',epoch:'test'}),available:[model],read:()=>model,write(){},retire(){},
  signal:new AbortController().signal,multi:()=>true,
  context:{abort(){},async prepareTurn(){return {history:[]};}},
  client:{async stream({web,onEvent}){
    if(web){
      if(web.phone==='step')steps++;
      onEvent({web:{phone:true,app:'test.one',ok:true,session:'fixture',screen:['A','B']}});
    }else if(++calls===1){
      const input={app:'test.one',mode:'apply',steps:[{op:'tap',target:'A'},{op:'expect',target:'B'}]};
      onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',name:'phone_flow',input}});
      onEvent({type:'content_block_stop',index:1});
    }else onEvent({type:'content_block_delta',delta:{type:'text_delta',text:'verified'}});
  }},
});
createInterface({input:process.stdin}).on('line',async line=>{
  const {id,body}=JSON.parse(line);
  const reply=await ctrl.call(body);
  console.log(JSON.stringify({id,reply,calls,steps}));
});
