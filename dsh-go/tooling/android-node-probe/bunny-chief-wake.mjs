// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {checkedWakeSummary} from './bunny-dispatch-receipts.mjs';
import {deliveryJournal} from './bunny-chief-delivery.mjs';
import {failureAdvice,reportGroups} from './bunny-chief-evidence.mjs';
// Reports remain authoritative. The optional assistant adds one read-only
// assessment per batch. A claimed request must never replay after process death.
export function createChiefWake({requestWake,waitIdle,recipients,db,main,ready,scope,assess,inspect,compare,supplement,autonomy,cronFor=()=>null,artifacts=()=>[],markDelivered=()=>{},onResult=()=>{},now=Date.now}) {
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
  // Existing installations already have the completion trigger. Keep the
  // legacy standalone consumer unchanged. Only Preview routes stopped events.
  if(requestWake)db.exec(`
    CREATE TRIGGER IF NOT EXISTS bunny_chief_stop AFTER UPDATE OF delivered_at_ms ON bunny_task_reports
    WHEN old.delivered_at_ms IS NULL AND new.delivered_at_ms IS NOT NULL AND new.state='stopped'
      AND (SELECT auto_wake FROM bunny_workbench WHERE singleton=1)=1
    BEGIN INSERT OR IGNORE INTO bunny_chief_queue(key) VALUES(new.report_key); END;
    CREATE TABLE IF NOT EXISTS bunny_chief_window(receiver TEXT NOT NULL,at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS bunny_chief_rate ON bunny_chief_window(receiver,at_ms);
  `);
  // Count actual batch admissions, not timers, per receiver across projects,
  // cron identities, queue deletion, rechecks and process restarts.
  const receiver=lease=>lease?JSON.stringify([main,lease.owner]):main;
  const params=lease=>recipients?[main,lease?.owner??null]:[main];
  const ownership=recipients?` AND EXISTS(SELECT 1 FROM bunny_chief_origins o
    WHERE o.receiver=r.main_session_id AND o.task=r.session_id AND o.account=?)`:'';
  const latest=db.prepare(`SELECT report_key FROM bunny_task_reports
    WHERE main_session_id=? AND session_id=? AND delivered_at_ms IS NOT NULL
    ORDER BY rowid DESC LIMIT 1`);
  function remaining(lease){
    if(!requestWake)return 0;
    const t=now();
    const row=db.prepare(`SELECT at_ms FROM bunny_chief_window WHERE receiver=? AND at_ms>?
      ORDER BY at_ms DESC LIMIT 1 OFFSET 2`).get(receiver(lease),t-60000);
    return row?Math.min(60000,row.at_ms+60000-t):0;
  }
  const groups=reportGroups(db,main,scope);
  const pending=db.prepare(`SELECT r.report_key AS key,r.session_id AS id,r.state,r.title,r.text,r.error
    FROM bunny_chief_queue q JOIN bunny_task_reports r ON q.key=r.report_key
    JOIN preview_messages p ON p.id=r.message_id
    WHERE r.main_session_id=? AND q.claimed IS NULL ${ownership} ORDER BY r.delivered_at_ms,q.rowid LIMIT 20`);
  const claim=db.prepare('UPDATE bunny_chief_queue SET claimed=?,batch=? WHERE key=? AND claimed IS NULL');
  const save=db.prepare('UPDATE bunny_chief_queue SET reply=? WHERE key=? AND batch=?');
  const get=db.prepare('SELECT reply FROM bunny_chief_queue WHERE key=?');
  const revision=db.prepare('SELECT count(reply) AS n FROM bunny_chief_queue');
  const queued=db.prepare(`SELECT 1 FROM bunny_chief_queue q JOIN bunny_task_reports r ON q.key=r.report_key
    JOIN preview_messages p ON p.id=r.message_id
    WHERE r.main_session_id=? AND q.claimed IS NULL ${ownership} LIMIT 1`);
  const journal=deliveryJournal(db,main);
  const members=db.prepare(`SELECT r.state FROM bunny_chief_queue q
    JOIN bunny_task_reports r ON q.key=r.report_key JOIN preview_messages p ON p.id=r.message_id
    WHERE q.batch=? AND r.main_session_id=? AND q.claimed IS NOT NULL`);
  const fallback=db.prepare(`UPDATE bunny_chief_queue SET reply=? WHERE key=? AND batch=?
    AND claimed IS NOT NULL AND reply IS NULL AND
    (SELECT auto_wake FROM bunny_workbench WHERE singleton=1)=1`);
  function interrupted(key) {
    const rows=members.all(key,main);
    if(!rows.length) return;
    const done=rows.filter(r=>r.state==='completed').length;
    const stopped=rows.filter(r=>r.state==='stopped').length;
    fallback.run('已收到 '+rows.length+' 份任务报告，完成 '+done+' 项，'+
      (stopped?'停止 '+stopped+' 项，':'')+'失败 '+(rows.length-done-stopped)+
      ' 项。综合核验中断，尚无最终结论。请查看原报告或重新核验。',key,key);
  }
  // A preflight can resume. Beyond it, model admission or a coordinator write
  // may already have happened. Recover a local status, never replay that work.
  journal.atomic(()=>{
    for(const {item,proof} of journal.entries('report')) {
      if(proof==='prepared') db.prepare(`UPDATE bunny_chief_queue SET claimed=NULL,batch=NULL
        WHERE batch=? AND reply IS NULL AND (SELECT auto_wake FROM bunny_workbench WHERE singleton=1)=1`).run(item);
      else interrupted(item);
      journal.finish('report',item,proof);
    }
  });
  let timer,running,controller,closed=false;
  function schedule() {
    if(closed || timer || running)return;
    const lease=recipients?.snapshot();
    if(!queued.get(...params(lease)))return;
    if(requestWake) return requestWake(Math.max(2000,remaining(lease)));
    timer=setTimeout(()=>{ timer=null; drain().catch(()=>{}); },2000);
    timer.unref?.();
  }
  async function processBatch() {
    if (closed) return;
    const lease=recipients?.snapshot();
    const sameAccount=()=>!recipients || recipients.current(lease);
    if(!sameAccount() || remaining(lease)>0)return;
    const model=await ready();
    if (!model || closed || !sameAccount()) return;
    const page=pending.all(...params(lease));
    // Do not assess an old version merely because its delivery arrived late.
    // Keep the original task report accessible and mark only its wake consumed.
    const fresh=row=>!requestWake || cronFor(row.id,row.key) || latest.get(main,row.id)?.report_key===row.key;
    const candidates=page.filter(row=>{
      if(fresh(row))return true;
      claim.run(now(),row.key,row.key);
      return false;
    });
    if (!candidates.length) return;
    const space=scope(candidates[0].id);
    const group=groups.group(candidates[0].id);
    // Cron turns have their own delivery identity. Neither another cron run
    // nor a regular task in the same space may consume their report.
    const cron=cronFor(candidates[0].id,candidates[0].key);
    const batch=cron ? [candidates[0]] : candidates.filter(r=>
      scope(r.id)===space && groups.group(r.id)===group && !cronFor(r.id,r.key)).slice(0,group?20:5);
    const key=batch.at(-1).key;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(requestWake){
        if(remaining(lease)>0){db.exec('ROLLBACK');return;}
        const t=now();
        db.prepare('DELETE FROM bunny_chief_window WHERE receiver=? AND at_ms<=?').run(receiver(lease),t-60000);
        db.prepare('INSERT INTO bunny_chief_window VALUES(?,?)').run(receiver(lease),t);
      }
      for (const row of batch) {
        if (!claim.run(now(),key,row.key).changes) throw Error('version_conflict');
      }
      journal.begin('report',key,main,'prepared');
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]);
    let failed=false,superseded=false,stale=false,silent=false,phase='prepared';
    const enterExecution=()=>{
      phase='executing';
      journal.begin('report',key,main,phase);
    };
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
      // File edits and a new review can invalidate a pass without a task event.
      // Keep all inspected passes, including parents from an earlier page.
      const guards=new Map();
      const remember=(id,review)=>{
        if(review?.stillValid) guards.set(id,()=>review.stillValid());
      };
      const currentEvidence=()=>{
        for(const check of guards.values()) if(!check()) { stale=true; break; }
        return !stale;
      };
      const currentRows=()=>{
        if(!sameAccount() || rows.some(r=>!fresh(r) || (recipients && !recipients.owns(r.id,lease)))){
          superseded=true;
          return false;
        }
        return true;
      };
      const valid=()=>!signal.aborted && !closed && group!==false && currentRows() &&
        rows.every(r=>scope(r.id)===space && groups.group(r.id)===group && (!versions.has(r.id) || versions.get(r.id)===autonomy.sequence(r.id))) &&
        (!group || unchanged()) && currentEvidence();
      if (!valid() || !rows.length || (group && !batch.some(r=>keys.includes(r.key)))) return;
      const data=[];
      for (const row of rows) {
        const {key,id,title,state,text,error}=row;
        const review=inspect ? await inspect(row,signal) : null;
        remember(id,review);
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
      // A batch can contain several plans with the same parents. One verdict
      // per evidence set per drain, never a blanket pass for a different set.
      enterExecution();
      const comparisons=new Map();
      const verify=async (items,live)=>{
        if (!compare || !live()) return;
        const ids=createHash('sha256').update(JSON.stringify(items.map(item=>[
          item.id,item.state,item.report,item.files,item.review,autonomy?.sequence?.(item.id),
        ]).sort((a,b)=>a[0].localeCompare(b[0])))).digest('hex');
        if (!comparisons.has(ids)) comparisons.set(ids,await compare(items,signal,live));
        return comparisons.get(ids);
      };
      let supplemented=false;
      const allowParents=async (parents,live)=>{
        const result=await verify(parents,live);
        if (!live()) {
          if (valid() && parents.some(r=>r.review.stillValid && !r.review.stillValid())) {
            data[0].dependencyError='前置任务的文件或复核结果已变更，请重新复核。';
            data[0].crossReview={verdict:'uncertain',reason:data[0].dependencyError};
          }
          return false;
        }
        if (!result || result.verdict==='pass') return true;
        data[0].crossReview=result;
        data[0].dependencyError='前置任务交叉核验未通过，后续任务尚未启动。';
        if (!supplemented && result.recheck && parents.some(p=>p.id===result.recheck) && supplement)
          supplemented=await supplement(result.recheck,live);
        return false;
      };
      const prior = async id => {
        if ((recipients && !recipients.owns(id,lease)) || !inspect || scope(id)!==space || groups.group(id)!==group) return;
        const row=groups.snapshot(id,[id]).find(r=>r.id===id);
        if (!row?.key || row.pending || row.state!=='completed') return;
        const review=await inspect(row,signal);
        remember(id,review);
        return {id,state:row.state,report:row.text.slice(0,1200),review};
      };
      const started=group && autonomy && await autonomy.release(data,group,space??null,valid,
        paged ? prior : undefined,allowParents);
      if(!valid())return;
      if(supplemented || (started && !data[0].dependencyError)) { silent=true; return; }
      const cross=data[0].crossReview ?? (group && !pendingCount && !peers.some(r=>!r.key)
        ? await verify(data,valid):null);
      if(!valid())return;
      if(cross) data[0].crossReview=cross;
      const blocked=cross && cross.verdict!=='pass';
      if(blocked) data[0].incompleteGroup=true;
      if(blocked && !data[0].dependencyError && cross.recheck && supplement && await supplement(cross.recheck,valid)){
        silent=true;
        return;
      }
      if (pendingCount || data[0].waitingFor || peers.length>20 || peers.some(r=>!r.key)) data[0].incompleteGroup=true;
      if (pendingCount && !data[0].dependencyError && data.every(r=>r.state==='completed' && !r.files.length)) {
        silent=true;
        return;
      }
      const execute=group && autonomy ? await autonomy.prepare(data,group,space??null,valid) : null;
      if(!valid())return;
      let reply;
      try {
        if(waitIdle) await waitIdle(signal);
        if(!valid())return;
        reply=await assess(model,data,signal);
      } catch (error) {
        if (!cron || !valid()) throw error;
      }
      // Only an actual synthesis consumes ordinary reports. Interrupted
      // executions and local fallback notices leave the evidence available.
      const synthesized=typeof reply==='string' && reply.trim() && reply.trim()!=='[SILENT]';
      if (cron && (!reply?.trim() || reply.trim()==='[SILENT]')) {
        // Never paste untrusted worker output into the main response on failure.
        reply=data[0].state==='completed'
          ? '定时任务已执行，Bunny 未能生成摘要。请打开工作会话查看结果。'
          : '定时任务执行失败，请打开工作会话查看原因。';
      }
      if(!valid())return;
      if(waitIdle)await waitIdle(signal);
      if(!valid())return;
      if(execute)reply=await execute(reply,id=>versions.delete(id));
      else reply=checkedWakeSummary(reply,data);
      if (!valid()) return;
      if(waitIdle)await waitIdle(signal);
      if(!valid())return;
      if (data[0].dependencyError)
        reply=[reply?.trim()==='[SILENT]'?'':reply,data[0].dependencyError].filter(Boolean).join('\n');
      if (reply?.trim()==='[SILENT]') {
        if (!blocked && !data[0].incompleteGroup && data.every(r=>r.state==='completed' && !r.files.length && (!r.review || r.review.verdict==='pass'))) { silent=true; return; }
        reply=data.map(r=>r.title+' · '+r.state+(r.error?' · '+r.error:'')).join('\n');
      }
      if (!signal.aborted && !closed && typeof reply==='string' && reply.trim()) {
        journal.atomic(()=>{
          if (!save.run(reply.trim().slice(0,2000),key,key).changes) return;
          if (cron || synthesized) markDelivered(rows.map(row=>row.key));
          journal.finish('report',key,phase);
        });
      } else failed=true;
    } catch {
      failed=true;
    } finally {
      // A local failure notice is also a publication. Do not let a timeout
      // bypass the idle gate. Shutdown/disable can still cancel this wait.
      if(!closed && (failed || signal.aborted || stale) && !controller.signal.aborted){
        try{
          if(waitIdle)await waitIdle(controller.signal);
          if(!closed && !controller.signal.aborted && sameAccount() && batch.every(fresh)) interrupted(key);
        }catch(error){if(!controller.signal.aborted)throw error;}
      }
      if (!closed) {
        journal.finish('report',key,phase);
      }
      controller=null;
      if (!closed) onResult(batch,silent || superseded || !sameAccount());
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
    db.prepare('UPDATE bunny_chief_queue SET claimed=NULL,batch=NULL,reply=NULL WHERE key=?').run(row.key);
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

// Called inside scheduler.append's insertion transaction, exclusively from
// /task/append. Permission/answer continuations preserve the initiating input.
export function taskInputOrigin(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS preview_direct_inputs (
    input_id INTEGER PRIMARY KEY REFERENCES bunny_task_inputs(input_id) ON DELETE CASCADE)`);
  const mark=db.prepare(`INSERT OR IGNORE INTO preview_direct_inputs
    SELECT input_id FROM bunny_task_inputs WHERE session_id=? AND kind='append'
    ORDER BY input_id DESC LIMIT 1`);
  const latest=db.prepare(`SELECT d.input_id AS local FROM bunny_task_inputs i
    LEFT JOIN preview_direct_inputs d ON d.input_id=i.input_id
    WHERE i.session_id=? AND i.kind='append' AND i.state IN ('done','failed')
    AND i.updated_at_ms<=? ORDER BY i.updated_at_ms DESC,i.input_id DESC LIMIT 1`);
  return {
    mark:id=>mark.run(id),
    local:report=>!!latest.get(report.sessionId,report.createdAtMs)?.local,
  };
}
