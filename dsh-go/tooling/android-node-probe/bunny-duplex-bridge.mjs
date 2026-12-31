// SPDX-License-Identifier: AGPL-3.0-only
import {reserveBrowser,withdrawBrowser} from './bunny-browser-sessions.mjs';
import {randomUUID} from 'node:crypto';
import {createDuplex} from './bunny-duplex.mjs';
import {bunnyExecutor} from './bunny-duplex-tools.mjs';

// Authenticated BunnyClient only. The native side owns media, live permission
// checks and the kill switch. Requests are delivered once, never retried.
export function duplexBridge({identity,client:broker,model,bindBrowser,releaseBrowser,signal,browser=false}){
  let active;
  function close(){
    const w=active;
    if(!w)return;
    active=null;
    w.agent.stop();
    w.clear();
  }
  signal.addEventListener('abort',close,{once:true});

  function start(navigation){
    if(active||signal.aborted)throw Error('busy');
    const key=randomUUID(),pending=new Map(),queue=[];
    let wake,screen,allowed=[],closed=false,watchdog;
    function clear(){
      clearTimeout(watchdog);
      queue.length=0;
      for(const finish of pending.values())finish();
      wake?.();
    }
    function pulse(){
      clearTimeout(watchdog);
      watchdog=setTimeout(()=>{if(active?.key===key)close();},45000);
      watchdog.unref?.();
    }
    function rpc(method,args){
      if(active?.key!==key||closed||queue.length>=64||pending.size>=64)throw Error('unavailable');
      const id=randomUUID();
      const {signal:abort,current,expires,...payload}=args;
      abort?.throwIfAborted();
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>finish(),30000);
        const cancel=()=>finish();
        function finish(result){
          if(!pending.delete(id))return;
          clearTimeout(timer);
          abort?.removeEventListener('abort',cancel);
          const i=queue.findIndex(item=>item.id===id);
          if(i>=0)queue.splice(i,1);
          if(!result||result.failed||method==='send'&&result.value!==true)return reject(Error('unavailable'));
          if(['open','observe','approve','grant','gesture','handoff'].includes(method)){
            screen=result.screen;
            allowed=result.allowed??[];
          }
          resolve(result.value);
        }
        pending.set(id,finish);
        abort?.addEventListener('abort',cancel,{once:true});
        queue.push({method,id,payload,expires});
        wake?.();
      });
    }
    async function poll(){
      pulse();
      if(!queue.length&&!closed)await new Promise(resolve=>{
        wake?.();
        const timer=setTimeout(done,10000);
        function done(){clearTimeout(timer);if(wake===done)wake=null;resolve();}
        wake=done;
      });
      const item=queue.shift();
      if(!item||!agent.status().run)return {closed:closed||active?.key!==key};
      const {method,id,payload,expires}=item;
      if(expires!==undefined)payload.remainingMs=Math.max(0,Math.floor(expires-performance.now()));
      return {method,id,payload};
    }
    const client={stream({web,signal,onEvent}){
      if(!model||!web||(!web.phone&&!web.browser))throw Error('local_only');
      return broker.stream({providerId:model.providerId,modelId:model.modelId,web,signal,onEvent});
    }};
    const executor=bunnyExecutor({
      client,model,
      grant:async(command,proof)=>{
        const id='perm_sky-'+randomUUID();
        return await rpc('grant',{...proof,command,id})===true?id:null;
      },
      revoke:(id,proof)=>rpc('revoke',{...proof,id}),
      gesture:(params,id,proof)=>rpc('gesture',{...proof,params,id}),
    });
    async function execute(command,proof){
      if(command.kind!=='browser')return executor(command,proof);
      const {runId,signal,current}=proof;
      const run={role:'task',source:{sessionId:runId,runId},model};
      bindBrowser(run,{client,model,signal},runId);
      Object.assign(run,await run.refreshBrowser());
      if(!current()||!run.browser)return {error:'stopped'};
      const card={params:command.params,requestId:'perm_'+randomUUID(),
        expiresAt:Date.now()+Math.floor(proof.expires-performance.now())};
      const ask={permission:card,steps:[{question:command.question}]};
      await reserveBrowser(run,runId,ask,client,signal);
      try{
        return await bunnyExecutor({
          client,model,browserRun:()=>run,
          grant:async()=>{
            const id=card.requestId;
            if(!current())return null;
            const approved=await rpc('grant',{...proof,id,lease:run.browserLease,
              command:{...command,question:ask.steps[0].question}});
            return approved===true?id:null;
          },
          revoke:(id,p)=>rpc('revoke',{...p,id})
        })(command,proof);
      }finally{await withdrawBrowser(run,runId,card,client);}
    }
    const host={
      identity,navigation,browser,authorized:()=>!closed&&active?.key===key,
      allowed:app=>Array.isArray(allowed)&&allowed.includes(app),screen:()=>screen,
      open:async req=>{
        if(await rpc('open',req)!==true)throw Error('open_failed');
      },
      observe:(s,frame,signal)=>rpc('observe',{...s,frame,signal}),
      approve:req=>rpc('approve',req),handoff:async req=>{
        const result=await rpc('handoff',req);
        if(result==='stopped')releaseBrowser?.(req.runId);
        return result;
      },execute,
      send:(s,message)=>{
        void rpc('send',{...s,message}).catch(()=>{if(active?.key===key&&agent.scope().sessionId===s.sessionId&&agent.scope().runId===s.runId&&agent.status().phase==='ready')close();});
      },
      stop:req=>{
        releaseBrowser?.(req.runId);
        clear();
        if(active?.key!==key||agent.status().phase==='closed'){
          closed=true;
          return;
        }
        pulse();
        return rpc('stop',req);
      }
    };
    const agent=createDuplex(host);
    active={key,agent,clear,poll,pending,update(b){
      screen=b.screen;allowed=b.allowed??[];
    }};
    pulse();
    void agent.start();
    return {key,...agent.scope()};
  }

  async function call(b){
    if(b.op==='start')return start(b.navigation===true);
    const w=active;
    if(!w||b.key!==w.key)throw Error('expired');
    const {agent}=w;
    if(b.op==='close'||b.op==='revoked'){close();return {closed:true};}
    // A restricted native receipt is terminal even if the individual RPC has
    // already expired. The attempt key above still has to match.
    if(b.op==='answer'&&(b.screen?.protected===true||b.screen?.blocked===true)){
      close();
      return {closed:true};
    }
    if(agent.status().phase==='closed'){close();return {closed:true};}
    if(b.op==='poll')return w.poll();
    if(b.op==='answer'){
      w.pending.get(b.id)?.(b);
      return {};
    }
    const s={sessionId:b.sessionId,runId:b.runId};
    const current=agent.scope();
    if(s.sessionId!==current.sessionId||s.runId!==current.runId)return {stale:true};
    if(b.screen?.protected===true||b.screen?.blocked===true){close();return {closed:true};}
    if(b.op==='progress')return {sent:agent.progress(s,b.text)};
    if(b.op==='confirm'){
      w.update(b);
      const ok=agent.confirm(s,b.observation);
      if(ok)agent.progress(s,'Local confirmation received. Observe before continuing unfinished work.');
      return {ok};
    }
    if(b.op==='event'){
      if(b.event?.type==='response.tool_call.done')w.update(b);
      // Keep the ingress lane free for speech and control while a tool waits.
      void agent.event(s,b.event).catch(()=>{if(active===w)close();});
      return {};
    }
    throw Error('invalid_action');
  }
  return {call,close,busy:()=>!!active};
}
