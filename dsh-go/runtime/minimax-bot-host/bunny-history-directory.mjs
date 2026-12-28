// SPDX-License-Identifier: AGPL-3.0-only
const day = 86400000;
const days = new Set([0,1,3,7,14,30,60,90]);
const terminal = new Set(['completed','cancelled','stopped','failed','archived']);
const clean = text => String(text??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();

export function shortTitle(prompt, user='', purpose=''){
  const line = clean(String(prompt??'').split('\n').find(s=>s.trim()));
  const call = /^(?:call|use) (?:the )?([\w-]+) tool\b/i.exec(line);
  const detail=call && line.slice(call[0].length).replace(/^\s*(?:exactly once)?[\s,:.-]*(?:with\s+)?/i,'');
  const source = clean(purpose) || (call ? call[1]+(detail?' · '+detail:'') : line) || clean(user);
  const value = source.replace(/^(?:请你|请帮我|帮我|请|please\s+|can you\s+|your task is (?:to )?)\s*/i,'')
    .split(/[。！？\n]|[.!?]\s/)[0].trim() || source;
  const chars=Array.from(value);
  return chars.length>38?chars.slice(0,37).join('')+'…':value;
}

export function historyDirectory(db, now){
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_history_rules(
    id INTEGER PRIMARY KEY, archive INTEGER, expiry INTEGER, changed INTEGER);
    CREATE TABLE IF NOT EXISTS bunny_history_names(session TEXT PRIMARY KEY,title TEXT NOT NULL)`);
  const read=db.prepare('SELECT archive,expiry,changed FROM bunny_history_rules WHERE id=1');
  const names=db.prepare('SELECT title FROM bunny_history_names WHERE session=?');
  const get=()=>read.get()??{archive:7,expiry:0,changed:0};
  function policy({archive,expiry}) {
    if(!days.has(archive)||!days.has(expiry)||(!archive&&expiry))throw Error('invalid_request');
    const before=get();
    if(before.archive!==archive||before.expiry!==expiry || !read.get())
      db.prepare('INSERT OR REPLACE INTO bunny_history_rules VALUES(1,?,?,?)').run(archive,expiry,now());
    return get();
  }
  function rename(id,value){
    const title=clean(value);
    if(typeof value!=='string'||!title||Array.from(title).length>60)throw Error('invalid_request');
    db.prepare('INSERT OR REPLACE INTO bunny_history_names VALUES(?,?)').run(id,title);
    return {title};
  }
  function title(id,fallback,words){
    return names.get(id)?.title || shortTitle(fallback,words) || ('#'+id.slice(-8));
  }
  function describe(v,rule,name){
    const ended=terminal.has(v.state);
    const timestamp=Number.isSafeInteger(v.updatedAtMs)&&v.updatedAtMs>0?v.updatedAtMs:0;
    const at=timestamp && (v.state==='archived'?timestamp:rule.archive?timestamp+rule.archive*day:0);
    const archived=Boolean(ended&&at&&at<=now());
    // Existing archives receive at least one full retention period after opt-in.
    const expires=archived&&['completed','cancelled','archived'].includes(v.state)&&rule.expiry?Math.max(rule.changed,at)+rule.expiry*day:0;
    return {id:v.sessionId,title:name??title(v.sessionId,v.title,v.preview),ended,archived,expires,updated:timestamp};
  }
  function titles(rows){
    const named=new Map(db.prepare('SELECT session,title FROM bunny_history_names WHERE session IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(rows.map(r=>r.sessionId))).map(r=>[r.session,r.title]));
    for(const row of rows)row.title=named.get(row.sessionId)||shortTitle(row.title,row.preview)||('#'+row.sessionId.slice(-8));
  }
  return {get,policy,rename,title,titles,describe};
}
