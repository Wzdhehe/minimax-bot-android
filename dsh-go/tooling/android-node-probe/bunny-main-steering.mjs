// SPDX-License-Identifier: AGPL-3.0-only
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(key=>keys.includes(key));
const requireValid=ok=>{if(!ok)throw Error('steering_changed');};

// One inbox per existing main turn. Do not submit another ingress while
// a generation or a tool owns the turn. No approval payload crosses this API.
export function mainSteering({db,session,binding,current,settle=signal=>delay(80,undefined,{signal})}){
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_main_steering(
    owner TEXT NOT NULL,session TEXT NOT NULL,run TEXT NOT NULL,request TEXT NOT NULL,
    message TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,
    PRIMARY KEY(owner,session,run,request));
    CREATE INDEX IF NOT EXISTS bunny_main_steer_history ON bunny_main_steering(owner,session,message);
    CREATE TRIGGER IF NOT EXISTS bunny_main_steer_delete AFTER DELETE ON local_runtime_message_rows
      BEGIN DELETE FROM bunny_main_steering WHERE session=old.session_id AND message=old.msg_id; END;`);
  // A process lost before pickup cannot safely replay an input as a new turn.
  db.prepare("UPDATE bunny_main_steering SET status='interrupted' WHERE session=? AND status IN ('queued','transferring')").run(session);
  const get=db.prepare('SELECT body,status FROM bunny_main_steering WHERE owner=? AND session=? AND run=? AND request=?');
  const insert=db.prepare("INSERT INTO bunny_main_steering VALUES(?,?,?,?,?,?,'queued')");
  const update=db.prepare('UPDATE bunny_main_steering SET status=? WHERE owner=? AND session=? AND run=? AND status=?');
  const pending=db.prepare("SELECT body FROM bunny_main_steering WHERE owner=? AND session=? AND run=? AND status='queued' ORDER BY rowid");
  const owner=()=>digest(binding().owner);
  function open(run){
    let identity;
    try{identity={...binding()};}catch{return undefined;}
    if(!identity.owner || !identity.generation)return undefined;
    const sameAccount=()=>{
      try{return digest(binding())===digest(identity);}catch{return false;}
    };
    const key=[digest(identity.owner),session,run.id];
    const live=()=>!closed && current()===run && !run.stopRequested && sameAccount();
    let controller,closed=false;
    function queued(){return pending.all(...key).map(r=>r.body);}
    return {
      live,queued,
      interrupt(){if(controller){controller.abort();return true;}return false;},
      async take(signal){
        if(!queued().length)return [];
        await settle(signal);
        signal?.throwIfAborted();
        requireValid(!closed && live());
        const items=queued();
        update.run('consumed',...key,'queued');
        return items;
      },
      async generate(signal,work){
        requireValid(!closed && live());
        if(queued().length)return null;
        controller=new AbortController();
        const child=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
        try{
          const value=await work(child);
          signal?.throwIfAborted();
          requireValid(live());
          return controller.signal.aborted?null:value;
        }catch(error){
          if(controller.signal.aborted && !signal?.aborted && live())return null;
          throw error;
        }finally{controller=null;}
      },
      finish(status){
        const wasLive=live();closed=true;
        const items=queued();
        if(!items.length)return;
        const transfer=status==='completed' && wasLive;
        update.run(transfer?'transferring':run.stopRequested?'cancelled':'interrupted',...key,'queued');
        if(!transfer)return;
        return {text:items.join('\n\n'),valid:sameAccount,
          done:ok=>update.run(ok?'transferred':'interrupted',...key,'transferring')};
      },
    };
  }
  function submit(body){
    const s=body?.steer;
    // BunnyClient adds timezone to every send, including withdrawals.
    // Accept it as transport metadata, never as a change to this turn.
    requireValid(exact(body,['steer','text','timezone']) &&
      (body.timezone===undefined || (typeof body.timezone==='string' && body.timezone.length<=128)) && exact(s,['id','sessionId','requestId','withdraw']) &&
      s.sessionId===session && typeof s.id==='string' && typeof s.requestId==='string' &&
      /^[a-zA-Z0-9:_-]{8,128}$/.test(s.requestId) &&
      (s.withdraw===true?body.text===undefined:s.withdraw===undefined &&
        typeof body.text==='string' && body.text.trim() && body.text.length<=16000));
    let account;
    try{account=owner();}catch{throw Error('steering_changed');}
    const key=[account,session,s.id,s.requestId];
    const prior=get.get(...key);
    const receipt={id:s.id,sessionId:session,requestId:s.requestId,accepted:true};
    if(prior && !s.withdraw){
      requireValid(prior.body===body.text.trim());
      return {...receipt,status:prior.status,duplicate:true};
    }
    const run=current(),port=run?.mainSteering;
    requireValid(port && run.id===s.id && run.userId && port.live());
    if(s.withdraw){
      requireValid(prior?.status==='queued');
      db.prepare("UPDATE bunny_main_steering SET status='withdrawn',body='' WHERE owner=? AND session=? AND run=? AND request=?").run(...key);
      return {...receipt,status:'withdrawn'};
    }
    const waiting=port.queued();
    requireValid(waiting.length<16 && waiting.join('\n\n').length+body.text.trim().length+(waiting.length?2:0)<=16000);
    insert.run(...key,run.userId,body.text.trim());
    return {...receipt,status:'queued',preemptRequested:port.interrupt()};
  }
  function history(ids){
    const result=new Map();
    if(!ids.length || !db.prepare('SELECT 1 FROM bunny_main_steering WHERE session=? LIMIT 1').get(session))
      return result;
    let account;
    try{account=owner();}catch{return result;}
    for(let i=0;i<ids.length;i+=256){
      const page=ids.slice(i,i+256);
      const rows=db.prepare(`SELECT message,request AS requestId,run AS id,body AS text,status
        FROM bunny_main_steering WHERE owner=? AND session=? AND message IN (${page.map(()=>'?').join(',')})
        AND status!='withdrawn' ORDER BY rowid`).all(account,session,...page);
      for(const {message,...row} of rows){
        if(!result.has(message))result.set(message,[]);
        result.get(message).push(row);
      }
    }
    return result;
  }
  function restore(id,turns){
    if(id!==session)return;
    const records=history(turns.map(t=>t.userMsgId).filter(Boolean));
    for(const turn of turns)for(const row of records.get(turn.userMsgId)??[]){
      if(row.status!=='consumed')continue;
      turn.userContent+='\n\n[用户在本轮补充] '+row.text;
      turn.messages[0].content=turn.userContent;
    }
  }
  return {open,submit,history,restore};
}

// No polling: the owner notifies on settlement, reconnect or shutdown.
export function idleBarrier(busy){
  const waiters=new Set();
  return {
    async wait(signal){
      while(busy()){
        signal.throwIfAborted();
        await new Promise((resolve,reject)=>{
          const abort=()=>{waiters.delete(done);reject(signal.reason);};
          function done(){signal.removeEventListener('abort',abort);resolve();}
          waiters.add(done);signal.addEventListener('abort',abort,{once:true});
        });
      }
      signal.throwIfAborted();
    },
    resume(){if(!busy()){for(const done of waiters)done();waiters.clear();}},
  };
}
