// SPDX-License-Identifier: AGPL-3.0-only
// Reports remain authoritative. The optional assistant adds one read-only
// assessment per batch. A claimed request must never replay after process death.
export function createChiefWake({db,main,ready,scope,assess,artifacts=()=>[],onResult=()=>{},now=Date.now}) {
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
    const batch=candidates.filter(r=>scope(r.id)===space).slice(0,5);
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
      const data=batch.map(({key,id,title,state,text,error})=>({id,title,state,error,files:artifacts(key,id),report:text.length>2200?text.slice(0,800)+'…[truncated]…'+text.slice(-1400):text}));
      let reply=await assess(model,data,signal);
      if (reply?.trim()==='[SILENT]') {
        if (data.every(r=>r.state==='completed' && !r.files.length)) { silent=true; return; }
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
  return {schedule,drain,reply:key=>get.get(key)?.reply,revision:()=>revision.get().n,
    disable(){ controller?.abort(); },
    async close(){ closed=true; clearTimeout(timer); controller?.abort(); await running; }};
}
