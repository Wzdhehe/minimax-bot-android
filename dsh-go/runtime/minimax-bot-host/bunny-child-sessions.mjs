// SPDX-License-Identifier: AGPL-3.0-only
// Private continuation data for synchronous, read-only children. Never store
// file handles, approval decisions, parent history, tool traces or credentials.
import { childJournal } from './bunny-child-journal.mjs';
import { randomUUID } from 'node:crypto';
import { safeText } from './bunny-task-events.mjs';

const MAX_BYTES = 256 * 1024;
const PAGE = 8192;
const unavailable = () => ({ok:false,error:'child_unavailable'});
const crop = (text,limit) => text.length <= limit ? text :
  text.slice(0,limit/2).replace(/[\uD800-\uDBFF]$/u,'') + '\n[… omitted …]\n' +
  text.slice(-limit/2).replace(/^[\uDC00-\uDFFF]/u,'');

export function createChildSessions(db, generation, {recover=false}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_child_context(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, project TEXT NOT NULL, epoch INTEGER NOT NULL,
    role TEXT NOT NULL, web INTEGER NOT NULL, revision INTEGER NOT NULL,
    pairs TEXT NOT NULL, output TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS bunny_child_owner ON bunny_child_context(owner,project,epoch)`);
  const journalScope=childJournal(db,recover);
  const load=db.prepare('SELECT * FROM bunny_child_context WHERE id=? AND owner=? AND project=? AND epoch=?');
  const busy=new Map();
  return function scope(owner, project, enabled) {
    const epoch=generation(owner);
    const key=[owner,project??'',epoch];
    const valid=()=>enabled() && generation(owner)===epoch;
    const journal=journalScope(key,valid);
    const get=id=>valid() && typeof id==='string' && id.length<=128 && load.get(id,...key);
    function record({role,prompt,text,web=false,previous}) {
      if (!valid()) return {};
      const id=previous?.id??randomUUID();
      const answer=safeText(text,MAX_BYTES);
      const output=(previous && !previous.fork ? previous.output+'\n' : '')+answer;
      if (Buffer.byteLength(output)>MAX_BYTES || text.length>MAX_BYTES)
        return {continuation_error:'child_output_limit'};
      const pairs=previous ? JSON.parse(previous.pairs) : [];
      // Keep the original objective and recent complete exchanges. Larger
      // results remain accessible by byte offset without reinjecting them.
      const instructions=[prompt,...(previous?.corrections??[])].join('\n');
      pairs.push([crop(safeText(instructions,16000),1500),crop(answer,3000)]);
      if (pairs.length>4) pairs.splice(1,pairs.length-4);
      if (previous && !previous.fork) {
        const changed=db.prepare(`UPDATE bunny_child_context SET pairs=?,output=?,revision=revision+1,web=?
          WHERE id=? AND owner=? AND project=? AND epoch=? AND revision=?`)
          .run(JSON.stringify(pairs),output,Number(web && !!previous.web),id,...key,previous.revision);
        if (!changed.changes) return {continuation_error:'child_unavailable'};
      } else {
        db.prepare('INSERT INTO bunny_child_context VALUES(?,?,?,?,?,?,1,?,?,0)')
          .run(id,...key,role,Number(Boolean(web)),JSON.stringify(pairs),output);
        db.prepare(`DELETE FROM bunny_child_context WHERE rowid IN
          (SELECT rowid FROM bunny_child_context WHERE owner=? ORDER BY rowid DESC LIMIT -1 OFFSET 32)`).run(owner);
      }
      return {task_id:id};
    }
    function output(args,signal) {
      signal?.throwIfAborted();
      const row=get(args?.task_id);
      if (!row) return unavailable();
      const offset=args.offset===undefined ? row.cursor : args.offset;
      if (Object.keys(args).some(k=>!['task_id','offset','wait_ms'].includes(k)) ||
          !Number.isSafeInteger(offset) || offset<0 ||
          (args.wait_ms!==undefined && (!Number.isSafeInteger(args.wait_ms) || args.wait_ms<0)))
        return {ok:false,error:'invalid_request'};
      const bytes=Buffer.from(row.output);
      if (offset>bytes.length || (bytes[offset]&192)===128) return {ok:false,error:'invalid_offset'};
      const wait=Math.min(args.wait_ms??0,30000);
      const timing={effective_wait_ms:wait,wait_ms_clamped:args.wait_ms>30000};
      const listeners=busy.get(row.id);
      if (listeners && wait && offset===bytes.length) {
        // Only sleep at EOF. Wake on completion and recheck ownership,
        // generation and the automatic cursor before reading again.
        return new Promise((resolve,reject)=>{
          const cleanup=()=>{
            clearTimeout(timer);
            listeners.delete(done);
            signal?.removeEventListener('abort',abort);
          };
          const abort=()=>{cleanup();reject(signal.reason);};
          const done=(timedOut=false)=>{
            cleanup();
            try {
              const page=output({...args,wait_ms:0},signal);
              resolve(page.ok ? {...page,...timing,timed_out:timedOut} : page);
            } catch(error) { reject(error); }
          };
          const timer=setTimeout(()=>done(true),wait);
          listeners.add(done);
          signal?.addEventListener('abort',abort,{once:true});
        });
      }
      let end=Math.min(offset+PAGE,bytes.length);
      while ((bytes[end]&192)===128) end--;
      if (args.offset===undefined)
        db.prepare('UPDATE bunny_child_context SET cursor=? WHERE id=? AND revision=?').run(end,row.id,row.revision);
      return {ok:true,task_id:row.id,untrusted:true,status:busy.has(row.id)?'running':'completed',
        ...timing,output:bytes.toString('utf8',offset,end),next_offset:end,has_more:end<bytes.length};
    }
    async function append(args, invoke) {
      const row=get(args?.task_id);
      if (!row) return unavailable();
      if (Object.keys(args).some(k=>!['task_id','content'].includes(k)) ||
          typeof args.content!=='string' || !args.content.trim() || args.content.length>8000)
        return {ok:false,error:'invalid_request'};
      if (busy.has(row.id)) return {ok:false,error:'child_busy'};
      if (Buffer.byteLength(row.output)>=MAX_BYTES) return {ok:false,error:'child_output_limit'};
      const listeners=new Set();
      busy.set(row.id,listeners);
      try {
        const history=JSON.parse(row.pairs).flatMap(([user,answer])=>[
          {role:'user',content:user},{role:'assistant',content:answer},
        ]);
        const result=await invoke(row.role,args.content.trim(),{previous:row,history});
        return valid() ? {...result,untrusted:true} : unavailable();
      } finally {
        busy.delete(row.id);
        for (const done of listeners) done();
      }
    }
    // Only opaque identifiers are advertised after a restart. The parent
    // explicitly reads evidence, rather than paying to inject previous outputs.
    const recent=()=>valid() ? db.prepare(`SELECT id AS task_id,role,revision FROM bunny_child_context
      WHERE owner=? AND project=? AND epoch=? ORDER BY rowid DESC LIMIT 8`).all(...key) : [];
    // Query metadata only. Never load or expose prompts, grants or replies.
    function query(args={}) {
      if (!valid()) return unavailable();
      if (!args || typeof args!=='object' || Array.isArray(args) ||
          Object.keys(args).some(k=>!['task_id','status'].includes(k)) ||
          (args.status!==undefined && !['queued','running','stopping','succeeded','failed','canceled','lost'].includes(args.status)))
        return {ok:false,error:'invalid_request'};
      const rows=db.prepare(`SELECT id AS task_id,role,revision FROM bunny_child_context
        WHERE owner=? AND project=? AND epoch=? ORDER BY rowid DESC LIMIT 32`).all(...key);
      if (args.task_id!==undefined && !rows.some(row=>row.task_id===args.task_id)) return unavailable();
      const tasks=rows.filter(row=>args.task_id===undefined || row.task_id===args.task_id)
        .map(row=>({...row,status:busy.has(row.task_id)?'running':'succeeded'}))
        .filter(row=>args.status===undefined || row.status===args.status);
      return {ok:true,untrusted:true,tasks};
    }
    function fork(id) {
      const row=get(id);
      if(!row || busy.has(id)) return;
      const history=JSON.parse(row.pairs).flatMap(([user,answer])=>[
        {role:'user',content:user},{role:'assistant',content:answer},
      ]);
      return {id:row.id,role:row.role,pairs:row.pairs,history};
    }
    return {record,append,output,recent,query,valid,fork,journal,scopeKey:JSON.stringify(key)};
  };
}
