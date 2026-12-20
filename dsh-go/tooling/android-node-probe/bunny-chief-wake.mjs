// SPDX-License-Identifier: AGPL-3.0-only
import {failureAdvice,reportGroups} from './bunny-chief-evidence.mjs';
// Reports remain authoritative. The optional assistant adds one read-only
// assessment per batch. A claimed request must never replay after process death.
export function createChiefWake({db,main,ready,scope,assess,inspect,compare,supplement,autonomy,cronFor=()=>null,artifacts=()=>[],onResult=()=>{},now=Date.now}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bunny_chief_queue(
      key TEXT PRIMARY KEY, batch TEXT, claimed INTEGER, reply TEXT);
    CREATE INDEX IF NOT EXISTS bunny_chief_pending ON bunny_chief_queue(claimed);
    CREATE INDEX IF NOT EXISTS bunny_chief_batch ON bunny_chief_queue(batch);
    CREATE INDEX IF NOT EXISTS bunny_chief_message ON bunny_task_reports(message_id);
    CREATE TRIGGER IF NOT EXISTS bunny_chief_enqueue AFTER UPDATE OF delivered_at_ms ON bunny_task_reports
    WHEN old.delivered_at_ms IS NULL AND new.delivered_at_ms IS NOT NULL AND
      new.state IN ('completed','failed') AND (SELECT auto_wake FROM bunny_workbench WHERE singleton=1)=1
    BEGIN
      INSERT OR IGNORE INTO bunny_chief_queue(key) VALUES(new.report_key);
    END;
    CREATE TRIGGER IF NOT EXISTS bunny_chief_disable AFTER UPDATE OF auto_wake ON bunny_workbench
    WHEN new.auto_wake=0 BEGIN DELETE FROM bunny_chief_queue WHERE claimed IS NULL; END;
    CREATE TRIGGER IF NOT EXISTS bunny_chief_forget AFTER DELETE ON preview_messages
    BEGIN
      DELETE FROM bunny_chief_queue WHERE batch IN (
        SELECT q.batch FROM bunny_chief_queue q JOIN bunny_task_reports r ON r.report_key=q.key WHERE r.message_id=old.id
      ) OR key IN (SELECT report_key FROM bunny_task_reports WHERE message_id=old.id);
    END;
  `);
  const groups=reportGroups(db,main,scope);
  const pending=db.prepare(`SELECT r.report_key AS key,r.session_id AS id,r.state,r.title,r.text,r.error
    FROM bunny_chief_queue q JOIN bunny_task_reports r ON q.key=r.report_key
    JOIN preview_messages p ON p.id=r.message_id
    WHERE r.main_session_id=? AND q.claimed IS NULL ORDER BY r.delivered_at_ms,q.rowid LIMIT 20`);
  const claim=db.prepare('UPDATE bunny_chief_queue SET claimed=?,batch=? WHERE key=? AND claimed IS NULL');
  const save=db.prepare('UPDATE bunny_chief_queue SET reply=? WHERE key=? AND batch=?');
  const get=db.prepare('SELECT reply FROM bunny_chief_queue WHERE key=?');
  const revision=db.prepare('SELECT count(reply) AS n FROM bunny_chief_queue');
  const queued=db.prepare(`SELECT 1 FROM bunny_chief_queue q JOIN bunny_task_reports r ON q.key=r.report_key
    JOIN preview_messages p ON p.id=r.message_id
    WHERE r.main_session_id=? AND q.claimed IS NULL LIMIT 1`);
  let timer,running,controller,closed=false;
  function schedule() {
    if (closed || timer || running || !queued.get(main)) return;
    timer=setTimeout(()=>{ timer=null; drain().catch(()=>{}); },2000);
    timer.unref?.();
  }
  async function processBatch() {
    if (closed) return;
    const model=await ready();
    if (!model || closed) return;
    const candidates=pending.all(main);
    if (!candidates.length) return;
    const space=scope(candidates[0].id);
    const group=groups.group(candidates[0].id);
    // Cron turns have their own delivery identity. Neither another cron run
    // nor a regular task in the same space may consume their report.
    const cron=cronFor(candidates[0].id);
    const batch=cron ? [candidates[0]] : candidates.filter(r=>
      scope(r.id)===space && groups.group(r.id)===group && !cronFor(r.id)).slice(0,group?20:5);
    const key=batch.at(-1).key;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of batch) {
        if (!claim.run(now(),key,row.key).changes) throw Error('version_conflict');
      }
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]);
    let silent=false;
    try {
      // Keep this page in the bounded snapshot even for very large cohorts.
      // Never attach an earlier page's assessment to a later report key.
      const priority=batch.map(r=>r.id);
      const snapshot=()=>groups.snapshot(batch[0].id,priority);
      const peers=snapshot();
      const keys=peers.map(r=>r.key);
      const original=peers.map(r=>[r.id,r.key]);
      const unchanged=()=>{
        const latest=snapshot();
        return latest.length>=original.length && original.every(([id,key],i)=>latest[i].id===id && latest[i].key===key) &&
          latest.slice(original.length).every(r=>!r.key);
      };
      // A later queue page owns the combined reply if it contains a newer peer.
      const paged=peers.length>20;
      if (!paged && peers.some(r=>r.pending)) { silent=true; return; }
      const rows=!group ? batch : paged
        ? batch.filter(b=>peers.some(p=>p.key===b.key))
        : peers.filter(r=>r.key);
      if (paged && !rows.some(r=>r.key===key)) { silent=true; return; }
      const versions=new Map();
      const valid=()=>!signal.aborted && !closed && group!==false &&
        rows.every(r=>scope(r.id)===space && groups.group(r.id)===group && (!versions.has(r.id) || versions.get(r.id)===autonomy.sequence(r.id))) &&
        (!group || unchanged());
      if (!valid() || !rows.length || (group && !batch.some(r=>keys.includes(r.key)))) return;
      const data=[];
      for (const row of rows) {
        const {key,id,title,state,text,error}=row;
        const review=inspect ? await inspect(row,signal) : null;
        if(autonomy)versions.set(id,autonomy.sequence(id));
        if (!valid()) return;
        data.push({id,title,state,error,files:artifacts(key,id),
          ...(cron ? {scheduledFor:cron.scheduledFor} : {}),
          ...(review?{review}:{}),
          ...(state==='failed'?{failureAdvice:failureAdvice(error)}:{}),
          report:review?.superseded?'':text.length>2200?text.slice(0,800)+'…[truncated]…'+text.slice(-1400):text});
      }
      // Only the last pending batch synthesizes a simultaneous dispatch.
      if (group && rows.some(r=>!batch.some(b=>b.key===r.key) &&
          db.prepare('SELECT 1 FROM bunny_chief_queue WHERE key=? AND claimed IS NULL').get(r.key))) {
        silent=true;
        return;
      }
      let pendingCount=data.filter(r=>r.review?.superseded).length;
      for (const peer of peers.filter(r=>!paged && !r.key)) {
        if (!inspect || (await inspect(peer,signal))?.pending) pendingCount++;
      }
      if (!valid()) return;
      const cross=group && compare && !pendingCount && !peers.some(r=>!r.key)
        ? await compare(data,signal,valid):null;
      if(!valid())return;
      if(cross) data[0].crossReview=cross;
      const blocked=cross && cross.verdict!=='pass';
      if(blocked) data[0].incompleteGroup=true;
      if(blocked && cross.recheck && supplement && await supplement(cross.recheck,valid)){
        silent=true;
        return;
      }
      const prior = async id => {
        if (!inspect || scope(id)!==space || groups.group(id)!==group) return;
        const row=groups.snapshot(id,[id]).find(r=>r.id===id);
        if (!row?.key || row.pending || row.state!=='completed') return;
        const review=await inspect(row,signal);
        return {id,state:row.state,report:row.text.slice(0,1200),review};
      };
      if(!blocked && group && autonomy && await autonomy.release(data,group,space??null,valid,paged ? prior : undefined)) {
        silent=true;
        return;
      }
      if(!valid())return;
      if (pendingCount || data[0].waitingFor || peers.length>20 || peers.some(r=>!r.key)) data[0].incompleteGroup=true;
      if (pendingCount && data.every(r=>r.state==='completed' && !r.files.length)) {
        silent=true;
        return;
      }
      const execute=group && autonomy ? await autonomy.prepare(data,group,space??null,valid) : null;
      if(!valid())return;
      let reply;
      try {
        reply=await assess(model,data,signal);
      } catch (error) {
        if (!cron || !valid()) throw error;
      }
      if (cron && (!reply?.trim() || reply.trim()==='[SILENT]')) {
        // Never paste untrusted worker output into the main response on failure.
        reply=data[0].state==='completed'
          ? '定时任务已执行，Bunny 未能生成摘要。请打开工作会话查看结果。'
          : '定时任务执行失败，请打开工作会话查看原因。';
      }
      if(!valid())return;
      if(execute)reply=await execute(reply,id=>versions.delete(id));
      if (!valid()) return;
      if (data[0].dependencyError)
        reply=[reply?.trim()==='[SILENT]'?'':reply,data[0].dependencyError].filter(Boolean).join('\n');
      if (reply?.trim()==='[SILENT]') {
        if (!blocked && !data[0].incompleteGroup && data.every(r=>r.state==='completed' && !r.files.length && (!r.review || r.review.verdict==='pass'))) { silent=true; return; }
        reply=data.map(r=>r.title+' · '+r.state+(r.error?' · '+r.error:'')).join('\n');
      }
      if (!signal.aborted && !closed && typeof reply==='string' && reply.trim())
        save.run(reply.trim().slice(0,2000),key,key);
    } catch { /* Keep the original cards. No paid retry on an ambiguous error. */ }
    finally {
      controller=null;
      if (!closed) onResult(batch,silent);
    }
  }
  function drain() {
    if (!running) running=processBatch().finally(()=>{ running=null; schedule(); });
    return running;
  }
  function recheck(id) {
    if (closed || !groups.group(id)) return;
    const row=groups.snapshot(id,[id]).find(r=>r.id===id);
    if (!row?.key || row.pending || row.state!=='completed') return;
    db.prepare('UPDATE bunny_chief_queue SET claimed=NULL WHERE key=?').run(row.key);
    schedule();
  }
  function moved(id) {
    db.prepare('DELETE FROM bunny_chief_groups WHERE owner=? AND session=?').run(main,id);
    db.prepare(`DELETE FROM bunny_chief_queue WHERE claimed IS NULL AND key IN
      (SELECT report_key FROM bunny_task_reports WHERE session_id=? AND main_session_id=?)`).run(id,main);
  }
  return {track:groups.track,recheck,moved,schedule,drain,handles:key=>Boolean(get.get(key)),reply:key=>get.get(key)?.reply,revision:()=>revision.get().n,
    disable(){ controller?.abort(); },
    async close(){ closed=true; clearTimeout(timer); controller?.abort(); await running; }};
}
