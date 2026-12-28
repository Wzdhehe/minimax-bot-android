// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const changed=()=>{throw Error('ACCOUNT_CHANGED');};

// Only the host supplies this synchronous, read-only capability. Never derive
// the namespace from a client field, credential, model choice or login epoch.
export function identity(read){
  let value;
  try { value=read(); } catch { changed(); }
  const {owner,generation}=value??{};
  if(![owner,generation].every(s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(s)))changed();
  return Object.freeze({owner,generation,key:digest(['plugins-v12',owner]),ticket:digest(['session-v12',owner,generation])});
}

// V1 remains intact for downgrade. Only a known APK builtin can inherit its
// own device switch. Never take skill bytes or receipts from an unowned row.
export function scopedRows(db,key,builtin,sha){
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_mobile_plugins_v12(
    owner TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,checksum TEXT NOT NULL,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS bunny_local_previous_v12(
    owner TEXT NOT NULL,id TEXT NOT NULL,target TEXT NOT NULL,body TEXT NOT NULL,
    checksum TEXT NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(owner,id))`);
  const owner=id=>id===builtin?'device':key;
  const checksum=db.prepare('SELECT checksum FROM bunny_mobile_plugins_v12 WHERE owner=? AND id=?');
  const save=db.prepare('INSERT OR REPLACE INTO bunny_mobile_plugins_v12 VALUES(?,?,?,?)');
  const legacy=db.prepare('SELECT body,checksum FROM bunny_mobile_plugins_v1 WHERE id=?').get(builtin);
  if(legacy && !checksum.get('device',builtin) && sha(legacy.body)===legacy.checksum){
    let state;
    try {state=JSON.parse(legacy.body);} catch {}
    if(state?.kind==='builtin' && typeof state.enabled==='boolean'){
      const body=JSON.stringify({kind:'builtin',enabled:state.enabled,disabled:[]});
      db.prepare("INSERT OR IGNORE INTO bunny_mobile_plugins_v12 VALUES('device',?,?,?)").run(builtin,body,sha(body));
    }
  }
  const remove=db.prepare('DELETE FROM bunny_mobile_plugins_v12 WHERE owner=? AND id=?');
  const drop=db.prepare('DELETE FROM bunny_local_previous_v12 WHERE owner=? AND id=?');
  const previous=db.prepare('SELECT target,body,checksum FROM bunny_local_previous_v12 WHERE owner=? AND id=?');
  const backup=db.prepare('INSERT INTO bunny_local_previous_v12 VALUES(?,?,?,?,?,?)');
  return {
    all:()=>db.prepare(`SELECT id,body,checksum FROM bunny_mobile_plugins_v12
      WHERE (owner=? AND id<>?) OR (owner='device' AND id=?) ORDER BY rowid`).all(key,builtin,builtin),
    checksum:id=>checksum.get(owner(id),id),
    save:(id,body,sum)=>save.run(owner(id),id,body,sum),
    remove:id=>remove.run(owner(id),id),
    drop:id=>drop.run(key,id),
    previous:id=>previous.get(key,id),
    backups:()=>db.prepare('SELECT id,target FROM bunny_local_previous_v12 WHERE owner=?').all(key),
    used:()=>db.prepare('SELECT coalesce(sum(size),0) AS n FROM bunny_local_previous_v12 WHERE owner=?').get(key).n,
    backup:(...args)=>backup.run(key,...args),
  };
}

// Serialize switches with installation and restoration. Capture before queuing,
// so a delayed request can never be reinterpreted as work for the new login.
export function ownedPlugins(read,open,publish){
  let active,queue=Promise.resolve();
  function matches(ticket){
    try{return identity(read).ticket===ticket;}catch{return false;}
  }
  function current(){
    if(active && !matches(active.ticket))active=undefined;
    return active?.store;
  }
  function enqueue(work,{signal,isCurrent,ticket}={}){
    const bound=identity(read);
    const valid=()=>matches(bound.ticket) && (!isCurrent||isCurrent()===true);
    const guard=()=>{
      if(signal?.aborted)throw Error('CANCELLED');
      if((ticket!==undefined && ticket!==bound.ticket)||!valid())changed();
    };
    const job=queue.then(async()=>{
      guard();
      if(!current()){
        const epoch={ticket:bound.ticket};
        const live=()=>active===epoch&&matches(bound.ticket);
        const sync=publish && (async rows=>{
          if(!matches(bound.ticket))changed();
          await publish(rows,{owner:bound.owner,generation:bound.generation,isCurrent:()=>matches(bound.ticket)});
          if(!matches(bound.ticket))changed();
        });
        const store=await open(bound,sync,live);
        guard();
        if(sync)await sync(store.runtimeSnapshot());
        guard();
        active=Object.assign(epoch,{store});
      }
      guard();
      const result=await work(active.store,{signal,isCurrent:valid},bound);
      guard();
      return result;
    });
    queue=job.catch(()=>{});
    return job;
  }
  return {
    refresh:async options=>enqueue(()=>{},options),
    ticket:()=>identity(read).ticket,
    ownerMatches:owner=>!!current() && identity(read).owner===owner,
    request:async(a,options)=>enqueue((store,guard,bound)=>{
      if(!a||['owner','generation','profile','isCurrent'].some(k=>Object.hasOwn(a,k)))throw Error('INVALID_ACTION');
      if(a.kind==='market' && bound.owner==='local')throw Error('ACCOUNT_REQUIRED');
      return store.request(a,guard);
    },options),
    turn:(...args)=>current()?.turn(...args)??null,
    clearSession:id=>current()?.clearSession(id),
    composerCatalog:(...args)=>current()?.composerCatalog(...args)??[],
    resolveSelections:(...args)=>(current()??changed()).resolveSelections(...args),
    runtimeSnapshot:()=>current()?.runtimeSnapshot()??[],
    available:()=>current()?.available()??false,
    failure:()=>current()?.failure()??'ACCOUNT_CHANGED',
    quarantine:()=>current()?.quarantine(),
  };
}
