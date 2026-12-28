// SPDX-License-Identifier: AGPL-3.0-only
// Mobile subset of MiniMax-AI/minimax-code 787f87af, packages/agent-modules/cron/src/types.ts.
// The official Bunny schedule origin table is for IM addresses, not job storage.
import { createHash, randomUUID } from 'node:crypto';

const check = ok => { if (!ok) throw Error('invalid_schedule'); };
const minute = 60000;
const format = timezone => new Intl.DateTimeFormat('en-GB', {
  timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  year: 'numeric', month: '2-digit', day: '2-digit',
});
const local = (formatter, ms) => {
  const fields = Object.fromEntries(formatter.formatToParts(ms).map(x => [x.type, x.value]));
  return Date.UTC(+fields.year, +fields.month - 1, +fields.day, +fields.hour, +fields.minute);
};

// At most one run per civil day, rolling gaps forward to the first valid minute like Croner.
export function nextDaily(after, timezone, hour, minutes) {
  const formatter = format(timezone);
  const wall = local(formatter, after);
  const day = 86400000;
  let target = Math.floor(wall / day) * day + (hour * 60 + minutes) * minute;
  if (target <= wall) target += day;
  for (let i = 0; i < 4; i++, target += day) {
    const candidates = new Set(), probes = [];
    for (const offset of [-day, 0, day]) {
      const probe = target + offset;
      const utc = target - (local(formatter, probe) - probe);
      probes.push(utc);
      if (local(formatter, utc) === target) candidates.add(utc);
    }
    if (!candidates.size) {
      let low = Math.min(...probes), high = Math.max(...probes);
      while (high - low > minute) {
        const mid = Math.floor((high + low) / (2 * minute)) * minute;
        if (local(formatter, mid) < target) low = mid;
        else high = mid;
      }
      if (local(formatter, high) >= target) candidates.add(high);
    }
    const first = Math.min(...candidates);
    if (Number.isFinite(first) && first > after) return first;
  }
  throw Error('invalid_schedule');
}

function next(job, after) {
  if (job.scheduleType === 'once') {
    check(Number.isSafeInteger(job.runAtMs) && job.runAtMs > after && job.runAtMs < 8640000000000000);
    return job.runAtMs;
  }
  if (job.intervalMs) {
    const first = job.runAtMs;
    return first > after ? first : first + (Math.floor((after-first)/job.intervalMs)+1)*job.intervalMs;
  }
  const [m, h] = job.schedule.split(' ').map(Number);
  let at = nextDaily(after, job.timezone, h, m);
  if (job.weekday == null && job.monthDay == null) return at;
  const formatter = format(job.timezone);
  // Calendar dates are in the pinned zone. Skip months without the chosen date.
  for (let i=0; i<64; i++) {
    const date = new Date(local(formatter,at));
    if (date.getUTCDay()===job.weekday || date.getUTCDate()===job.monthDay) return at;
    at=nextDaily(at,job.timezone,h,m);
  }
  throw Error('invalid_schedule');
}

export function backgroundRequestId(run, call) {
  return 'mobile-bg-' + createHash('sha256').update(String(run) + ':' + String(call)).digest('hex').slice(0, 32);
}

export function createSchedules({db, now = Date.now, dispatch, lookup, followup, online = () => true, retire = () => {}, notify = () => {}, timeoutMs = 30000}) {
  // A task survives schedule deletion. Keep only its opaque origin and due time.
  db.exec('CREATE TABLE IF NOT EXISTS bunny_mobile_origins (request TEXT PRIMARY KEY, job TEXT NOT NULL, slot INTEGER NOT NULL)');
  const recordOrigin = db.prepare('INSERT OR IGNORE INTO bunny_mobile_origins VALUES (?,?,?)');
  const origin = db.prepare('SELECT job,slot FROM bunny_mobile_origins WHERE request=?');
  db.exec('CREATE TABLE IF NOT EXISTS bunny_mobile_schedules (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  // Retain request fingerprints even after deletion, never the deleted prompt.
  db.exec('CREATE TABLE IF NOT EXISTS bunny_schedule_receipts (request TEXT PRIMARY KEY, job TEXT NOT NULL, digest TEXT NOT NULL)');
  const receipt = db.prepare('SELECT job,digest FROM bunny_schedule_receipts WHERE request=?');
  const remember = db.prepare('INSERT INTO bunny_schedule_receipts VALUES (?,?,?)');
  const all = db.prepare('SELECT data FROM bunny_mobile_schedules');
  const put = db.prepare('INSERT OR REPLACE INTO bunny_mobile_schedules VALUES (?,?)');
  const get = db.prepare('SELECT data FROM bunny_mobile_schedules WHERE id=?');
  const remove = db.prepare('DELETE FROM bunny_mobile_schedules WHERE id=?');
  const read = id => JSON.parse(get.get(id)?.data ?? 'null');
  const list = () => all.all().map(row => JSON.parse(row.data))
    .sort((a, b) => (a.nextAtMs ?? Infinity) - (b.nextAtMs ?? Infinity));
  // Mirror the official cron definition/run split. A delivery is not the
  // worker's terminal result. Store routing data only, never a second prompt.
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_cron_runs(
    runId TEXT PRIMARY KEY, cronId TEXT NOT NULL, scheduledFor INTEGER NOT NULL,
    status TEXT NOT NULL, sessionId TEXT, reason TEXT);
    CREATE INDEX IF NOT EXISTS bunny_cron_history ON bunny_cron_runs(cronId,scheduledFor DESC)`);
  // Old builds enforced one run per session. Keep all run IDs and pending claims.
  if (db.prepare("PRAGMA index_list('bunny_cron_runs')").all().some(i=>i.origin==='u')) {
    db.exec(`SAVEPOINT cron_upgrade;
      ALTER TABLE bunny_cron_runs RENAME TO bunny_cron_legacy;
      CREATE TABLE bunny_cron_runs(runId TEXT PRIMARY KEY, cronId TEXT NOT NULL, scheduledFor INTEGER NOT NULL,
        status TEXT NOT NULL, sessionId TEXT, reason TEXT);
      INSERT INTO bunny_cron_runs SELECT * FROM bunny_cron_legacy;
      DROP TABLE bunny_cron_legacy;
      CREATE INDEX bunny_cron_history ON bunny_cron_runs(cronId,scheduledFor DESC);
      RELEASE cron_upgrade`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS bunny_cron_session ON bunny_cron_runs(sessionId,scheduledFor DESC);
    CREATE TABLE IF NOT EXISTS bunny_cron_reports(runId TEXT PRIMARY KEY,reportKey TEXT UNIQUE)`);
  const byReport=db.prepare('SELECT r.* FROM bunny_cron_reports m JOIN bunny_cron_runs r USING(runId) WHERE m.reportKey=? AND r.sessionId=?');
  const openRun=db.prepare('SELECT r.runId FROM bunny_cron_runs r JOIN bunny_cron_reports m USING(runId) WHERE r.sessionId=? AND m.reportKey IS NULL ORDER BY r.rowid DESC LIMIT 1');
  // Mobile persists the same ordering keys as local-runtime-v2's CronRun
  // repository. Old rows have only a scheduled time and the slot-derived ID.
  const columns=new Set(db.prepare("PRAGMA table_info('bunny_cron_runs')").all().map(c=>c.name));
  for(const key of ['createdAtMs','deliveredAtMs','failedAtMs','triggerSource']) {
    if(!columns.has(key)) db.exec('ALTER TABLE bunny_cron_runs ADD COLUMN '+key+' INTEGER');
  }
  db.exec(`CREATE INDEX IF NOT EXISTS bunny_cron_page ON bunny_cron_runs(
    cronId,coalesce(createdAtMs,scheduledFor) DESC,runId DESC)`);
  const ordered=' ORDER BY coalesce(createdAtMs,scheduledFor) DESC,runId DESC LIMIT ?';
  const history=db.prepare('SELECT * FROM bunny_cron_runs WHERE cronId=?'+ordered);
  const older=db.prepare(`SELECT * FROM bunny_cron_runs WHERE cronId=?
    AND (coalesce(createdAtMs,scheduledFor),runId)<(?,?)`+ordered);
  // CronV2GeneratedClient.listCronRuns, consumed by createLocalMavisCronAdapter.
  // Never grant model access to prompts, permissions or raw error bodies.
  function listCronRuns({cronId,limit=50,cursor}) {
    check(typeof cronId==='string' && read(cronId)?.kind==='task');
    check(Number.isInteger(limit) && limit>=1 && limit<=100);
    let rows;
    if(cursor===undefined) rows=history.all(cronId,limit+1);
    else {
      check(typeof cursor==='string' && /^[A-Za-z0-9_-]{1,1024}$/.test(cursor));
      let before;
      try { before=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')); }
      catch { throw Error('invalid_schedule'); }
      check(before?.version===1 && before.kind==='runs' && before.scope?.cronId===cronId &&
        Number.isSafeInteger(before.createdAtMs) && before.createdAtMs>=0 &&
        typeof before.id==='string' && before.id.length>0);
      rows=older.all(cronId,before.createdAtMs,before.id,limit+1);
    }
    const hasMore=rows.length>limit;
    const runs=rows.slice(0,limit).map(row=>{
      const scheduled=backgroundRequestId('scheduled',cronId+':'+row.scheduledFor);
      const failed=row.status==='failed' || row.status==='missed';
      return {cronId,runId:row.runId,createdAt:row.createdAtMs??row.scheduledFor,
        triggerSource:row.triggerSource??(row.runId===scheduled?1:0),
        status:failed?2:row.status==='delivered'?1:0,
        ...(row.sessionId!=null && {sessionId:row.sessionId}),
        ...(row.deliveredAtMs!=null && {deliveredAt:row.deliveredAtMs}),
        ...(row.failedAtMs!=null && {failedAt:row.failedAtMs}),
        ...(row.status==='unknown' ? {errorCode:'needs_review'} :
          failed ? {errorCode:row.reason??row.status} : {})};
    });
    const last=runs.at(-1);
    return {runs,hasMore,...(hasMore && {nextCursor:Buffer.from(JSON.stringify({
      version:1,kind:'runs',scope:{cronId},createdAtMs:last.createdAt,id:last.runId,
    })).toString('base64url')})};
  }
  const bySession = db.prepare('SELECT * FROM bunny_cron_runs WHERE sessionId=? ORDER BY scheduledFor DESC,rowid DESC LIMIT 1');
  const recordRun = db.prepare(`INSERT INTO bunny_cron_runs
    (runId,cronId,scheduledFor,status,sessionId,reason,createdAtMs,triggerSource,deliveredAtMs,failedAtMs)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(runId) DO UPDATE SET status=excluded.status,reason=excluded.reason,
      deliveredAtMs=excluded.deliveredAtMs,failedAtMs=excluded.failedAtMs,
      sessionId=coalesce(excluded.sessionId,bunny_cron_runs.sessionId)
    WHERE bunny_cron_runs.status IN ('pending','unknown')`);
  const bind = db.prepare(`UPDATE bunny_cron_runs SET sessionId=?
    WHERE runId=? AND status IN ('pending','unknown') AND (sessionId IS NULL OR sessionId=?)`);
  // This store is the sole schedule writer. Never retain prompts or model
  // configuration between Android notification polls.
  let timing;
  function save(job) {
    timing=undefined;
    job.version++;
    const status = {dispatching:'pending',submitted:'delivered',missed:'missed',failed:'failed',unknown:'unknown'}[job.status];
    if (job.kind !== 'task' || !status || !Number.isSafeInteger(job.lastSlotMs)) {
      put.run(job.id, JSON.stringify(job));
      return job;
    }
    const request=backgroundRequestId('scheduled',job.id+':'+(job.manualSlot ?? job.lastSlotMs));
    db.exec('SAVEPOINT cron_delivery');
    try {
      if (status!=='missed') recordOrigin.run(request,job.id,job.lastSlotMs);
      const stamp=now();
      check(recordRun.run(request,job.id,job.lastSlotMs,status,job.sessionId??null,job.reason??null,
        stamp,job.manualSlot?0:1,status==='delivered'?stamp:null,
        status==='failed'||status==='missed'?stamp:null).changes);
      put.run(job.id,JSON.stringify(job));
      db.exec('RELEASE cron_delivery');
    } catch (error) {
      db.exec('ROLLBACK TO cron_delivery; RELEASE cron_delivery');
      throw error;
    }
    return job;
  }
  // A crash between claim and assignment leaves an uncertain result. Never
  // repeat a potentially billable action when the runtime comes back.
  const unknownNoticeId = job => job.id + ':' + (job.reason === 'runtime_interrupted'
    ? job.version - 1 : job.manualSlot ?? job.lastSlotMs);
  for (const job of list()) {
    const current = job.status === 'dispatching'
      ? save({...job, status:'unknown', reason:'runtime_interrupted', disabled:true, nextAtMs:null})
      : job;
    // Rebuild pending decisions only. A delivered reminder must not ring again.
    if (current.status === 'unknown')
      notify({kind:'scheduleUnknown', id:unknownNoticeId(current), sessionId:current.id});
  }

  const pendingFollowup=session=>list().find(j=>j.followup?.session===session && ['ready','dispatching'].includes(j.status));
  const running=new Map();
  const paused = job => job.status === 'paused' || (job.scheduleType === 'cron' &&
    job.disabled === true && job.nextAtMs == null && ['submitted','reviewed'].includes(job.status));
  function handle(body) { return change(body,false); }
  let requestClock;
  function change(body,approved) {
    const result = applyChange(body,approved);
    // Deletes and follow-up CAS edits bypass save().
    if (body.op==='delete' || body.op==='reschedule') timing=undefined;
    // An idle external clock has no timer. Only admitted changes can restart it.
    // Follow-up reschedule returns an id/version receipt, not a full job.
    if (!closed && (result?.nextAtMs != null || ['reschedule','pause','delete','runNow'].includes(body.op))) requestClock?.(0);
    return result;
  }
  function applyChange(body,approved) {
    check(body && typeof body === 'object');
    const {op, id, version} = body;
    if (op === 'runs') {
      check(typeof id === 'string' && read(id)?.kind === 'task');
      return {items:history.all(id,50)};
    }
    if (op === 'list') return {items:list().map(({followup,...job})=>followup?{...job,selfReminder:true}:job)};
    check(!body.followup || (approved && op==='create' && body.kind==='reminder' && body.scheduleType==='once' &&
      followup?.valid(body)));
    const previous = typeof id === 'string' ? read(id) : null;
    if (op === 'create') {
      check(id === undefined && typeof body.requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(body.requestId));
    } else {
      // Direct user action from the schedule page. No model tool can edit
      // the target, approved context, chargeable operation or recurrence.
      if(previous?.followup && op==='reschedule'){
        const time=now();
        if(previous.version!==version || !['ready','missed','reviewed'].includes(previous.status))
          throw Error('version_conflict');
        check(Object.keys(body).every(k=>['id','op','version','runAtMs'].includes(k)) &&
          (previous.status!=='ready' || previous.nextAtMs>time) && followup?.valid(previous));
        const pending=pendingFollowup(previous.followup.session);
        if(pending && pending.id!==id) throw Error('SELF_REMINDER_EXISTS');
        const runAtMs=next({...previous,runAtMs:body.runAtMs},time);
        // The new approval also covers a fresh status check; the original
        // continuation id remains stable across uncertain outcomes.
        const updated={...previous,version:version+1,nextAtMs:runAtMs,runAtMs,status:'ready',disabled:false};
        delete updated.reason;
        if(!db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=? AND data=?')
          .run(JSON.stringify(updated),id,JSON.stringify(previous)).changes) throw Error('version_conflict');
        return {id,version:updated.version};
      }
      if(previous?.followup && op==='delete' && previous.version===version){
        remove.run(id);
        if (previous.status === 'unknown') retire(unknownNoticeId(previous));
        running.get(id)?.abort();
        return {};
      }
      if(previous?.followup && op!=='acknowledge') throw Error('invalid_schedule');
      if (!previous || previous.version !== version || previous.status === 'dispatching') throw Error('version_conflict');
      if (previous.status === 'unknown') {
        if (op !== 'acknowledge') throw Error('schedule_uncertain');
        const reviewed = save({...previous, status:'reviewed'});
        retire(unknownNoticeId(previous));
        return reviewed;
      }
      if (op === 'runNow') {
        check(!closed && !previous.disabled && previous.nextAtMs != null);
        return tick(previous).then(() => read(id));
      }
      if (op === 'delete') { remove.run(id); return {}; }
      if (op === 'pause' || op === 'resume') {
        const disabled = op === 'pause';
        check(disabled ? previous.nextAtMs != null : paused(previous));
        return save({...previous, disabled, nextAtMs: disabled ? null : next(previous, now()),
          status: disabled ? 'paused' : 'ready'});
      }
      check(op === 'edit');
    }
    const {kind, timezone, scheduleType, runAtMs, hour, minutes} = body;
    check(['task','reminder'].includes(kind) && ['once','cron'].includes(scheduleType));
    check(typeof timezone === 'string' && timezone.length > 0 && timezone.length <= 80);
    try { format(timezone); } catch { throw Error('invalid_schedule'); }
    check(typeof body.prompt === 'string' && body.prompt.trim() && body.prompt.length <= 2000);
    if (scheduleType === 'cron') check(Number.isInteger(hour) && hour >= 0 && hour < 24 &&
      Number.isInteger(minutes) && minutes >= 0 && minutes < 60);
    const job = {id: previous?.id ?? randomUUID(), version: previous?.version ?? 0,
      createdAtMs:previous ? previous.createdAtMs??0 : now(),
      kind, prompt: body.prompt.trim(), timezone, scheduleType, disabled: false, status: 'ready',
      session: {mode:'new'}, ...(scheduleType === 'once' ? {runAtMs, schedule:'once'} :
        {schedule: minutes + ' ' + hour + ' * * *'})};
    if (body.followup) job.followup=body.followup;
    if(body.intervalMs!=null){
      check(scheduleType==='cron' && Number.isSafeInteger(body.intervalMs) && body.intervalMs>=minute &&
        body.intervalMs<=365*86400000 && body.intervalMs%minute===0 && Number.isSafeInteger(runAtMs) &&
        runAtMs>0 && runAtMs<8640000000000000);
      job.intervalMs=body.intervalMs;
      job.runAtMs=runAtMs;
    }
    if (body.weekday!=null || body.monthDay!=null) {
      check(scheduleType==='cron' && !job.intervalMs);
      if(body.weekday!=null){
        check(body.monthDay==null && Number.isInteger(body.weekday) && body.weekday>=0 && body.weekday<7);
        job.weekday=body.weekday;
        job.schedule=minutes+' '+hour+' * * '+body.weekday;
      }else{
        check(Number.isInteger(body.monthDay) && body.monthDay>=1 && body.monthDay<=31);
        job.monthDay=body.monthDay;
        job.schedule=minutes+' '+hour+' '+body.monthDay+' * *';
      }
    }
    if (kind==='task') {
      const session=body.session??{mode:'new'};
      check(['new','dedicated','sessionId'].includes(session.mode));
      if(session.mode==='sessionId') {
        check(typeof session.sessionId==='string' && session.sessionId.length>0 && session.sessionId.length<=128);
        job.session={mode:'sessionId',sessionId:session.sessionId};
      } else if(session.mode==='dedicated') {
        job.session={mode:'dedicated'};
        if(previous?.session?.mode==='dedicated' && previous.session.sessionId) job.session.sessionId=previous.session.sessionId;
      }
      if(body.model) {
        const {providerId,modelId}=body.model;
        check([providerId,modelId].every(v=>typeof v==='string' && v.length && v.length<=512));
        job.model={providerId,modelId};
        if(body.model.effort) job.model.effort=body.model.effort;
        if(body.model.contextWindow) job.model.contextWindow=body.model.contextWindow;
      }
      if(body.projectId!=null){
        check(typeof body.projectId==='string' && body.projectId.length && body.projectId.length<=256);
        job.projectId=body.projectId;
      }
    }
    if (body.title !== undefined) {
      check(typeof body.title === 'string' && body.title.trim() && body.title.length <= 100);
      job.title = body.title.trim();
    } else if (previous?.title) job.title = previous.title;
    if (previous) {
      // Editing validates the new time but cannot grant permission to resume.
      const at = next(job, now());
      if (paused(previous)) return save({...job, status:'paused', disabled:true, nextAtMs:null});
      job.nextAtMs = at;
      return save(job);
    }
    const startPaused=body.enabled===false;
    if (body.enabled!==undefined) check(scheduleType==='cron' && typeof body.enabled==='boolean');
    const digest = createHash('sha256').update(JSON.stringify([kind, job.prompt, timezone,
      scheduleType, job.runAtMs, job.schedule, ...(job.title ? [job.title] : []), ...(job.followup ? [job.followup] : []),
      ...(job.intervalMs ? [job.intervalMs] : []), ...(job.session.mode!=='new' ? [job.session] : []),
      ...(job.model ? [job.model] : []), ...(job.projectId ? [job.projectId] : []), ...(startPaused ? [{enabled:false}] : [])])).digest('hex');
    const prior = receipt.get(body.requestId);
    if (prior) {
      const existing = read(prior.job);
      if (!existing || prior.digest !== digest) throw Error('version_conflict');
      return existing;
    }
    check(list().length < 100);
    job.nextAtMs = next(job, now());
    if(startPaused) Object.assign(job,{status:'paused',disabled:true,nextAtMs:null});
    db.exec('SAVEPOINT schedule_create');
    try {
      if(job.followup && pendingFollowup(job.followup.session)) throw Error('SELF_REMINDER_EXISTS');
      remember.run(body.requestId, job.id, digest);
      save(job);
      db.exec('RELEASE schedule_create');
      return job;
    } catch (error) {
      db.exec('ROLLBACK TO schedule_create; RELEASE schedule_create');
      throw error;
    }
  }

  let timer, timerAt, started=false, closed = false;
  const pending = new Set();
  function track(operation) {
    pending.add(operation);
    operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  }

  async function reconcile(job) {
    if (closed || !lookup || job.status !== 'unknown' || job.kind !== 'task' ||
        !Number.isSafeInteger(job.lastSlotMs)) return;
    const source = job.id + ':' + (job.manualSlot ?? job.lastSlotMs);
    const request = backgroundRequestId('scheduled', source);
    const sessionId = db.prepare('SELECT sessionId FROM bunny_cron_runs WHERE runId=?').get(request)?.sessionId ?? await lookup(request);
    if (closed || typeof sessionId !== 'string' || !sessionId) return;
    const current = read(job.id);
    if (current?.status !== 'unknown' || current.version !== job.version ||
        current.lastSlotMs !== job.lastSlotMs) return;
    delete current.reason;
    // A verified assignment does not grant permission to resume future runs.
    if(current.session?.mode==='dedicated') current.session.sessionId=sessionId;
    save({...current, sessionId, status:'submitted'});
    retire(unknownNoticeId(job));
  }

  async function submit(claim, source) {
    const controller = new AbortController();
    let deadline;
    const expiry = new Promise(resolve => {
      deadline = setTimeout(() => {
        resolve({status:'unknown', reason:'dispatch_timeout', disabled:true, nextAtMs:null});
        controller.abort();
      }, timeoutMs);
    });
    const work = Promise.resolve().then(async () => {
      const result = await dispatch(claim.prompt, source, controller.signal, {
        cronId:claim.id, cronName:claim.title, runId:backgroundRequestId('scheduled',source),
        scheduledFor:claim.lastSlotMs, session:claim.session, model:claim.model, projectId:claim.projectId,
      });
      check(result?.sessionId);
      if (result.kickFailed) return {sessionId:result.sessionId, status:'failed', reason:'queue_start_unconfirmed'};
      return {sessionId:result.sessionId, status:'submitted'};
    }).catch(error => error?.message === 'bunny_assignment_outcome_unknown'
      ? {status:'unknown', reason:'assignment_uncertain', disabled:true, nextAtMs:null}
      : {
        status:'failed',
        reason: ['bunny_model_unavailable','bunny_assignment_space_unavailable','bunny_task_busy']
          .includes(error?.message) ? error.message : 'dispatch_failed',
      });
    let outcome;
    try { outcome = await Promise.race([work, expiry]); }
    finally { clearTimeout(deadline); }
    const current = read(claim.id);
    if (current?.version !== claim.version || current.status !== 'dispatching') return;
    if(current.session?.mode==='dedicated' && outcome.sessionId) current.session.sessionId=outcome.sessionId;
    const saved = save({...current, ...outcome});
    if (outcome.status === 'unknown' && lookup) {
      // Do not keep close() waiting for a hung dispatch. Only track the lookup.
      void work.then(() => { if (!closed) track(reconcile(saved)); });
    }
    if (outcome.status !== 'submitted') {
      notify({kind:outcome.status === 'unknown' ? 'scheduleUnknown' : 'scheduleFailed', id:source, sessionId:claim.id});
    }
  }

  async function visit(job) {
    const controller=new AbortController();
    running.set(job.id,controller);
    let attempted=false,confirmed=false;
    function uncertain(){
      const row=save({...job,status:'unknown',reason:'runtime_interrupted',disabled:true,nextAtMs:null});
      notify({kind:'scheduleUnknown',id:unknownNoticeId(row),sessionId:job.id});
    }
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(timeoutMs)]);
    try {
      const update=await followup.inspect(job,signal);
      if(closed || read(job.id)?.version!==job.version) return;
      if(!signal.aborted && update && followup.valid(job)){
        let reply=update;
        if(typeof update==='object'){
          // The persisted dispatching claim precedes all work. Never replay an
          // ambiguous task request, even after Android process death.
          let receipt;
          try {
            attempted=true;
            receipt=await followup.resume(job,signal);
          } catch {}
          if(closed || read(job.id)?.version!==job.version)return;
          if(signal.aborted){uncertain();return;}
          const ok=receipt?.status==='accepted' && typeof receipt.sessionId==='string' &&
            /^[a-zA-Z0-9_-]{1,128}$/.test(receipt.sessionId);
          confirmed=ok;
          reply=update.text+'\n'+(ok?'后续任务已登记 [查看任务](#bunny/task/'+receipt.sessionId+')':'后续任务未确认，请检查任务列表。');
        }
        await followup.publish(job,reply);
        if(read(job.id)?.version===job.version){
          if(attempted && !confirmed)uncertain();
          else save({...job,status:'reminded'});
        }
      } else save({...job,status:signal.aborted?'missed':'silent'});
    } catch {
      if(!closed && read(job.id)?.version===job.version) {
        if(attempted){uncertain();return;}
        save({...job,status:'missed'});
        notify({kind:'missed',id:job.id+':'+job.lastSlotMs,sessionId:job.id});
      }
    } finally {running.delete(job.id);}
  }

  async function tick(manual = null) {
    if (closed) return;
    const time = now();
    const claimed = [];
    // Snapshot the clock and persist every claim before awaiting external work.
    const jobs = manual ? [manual] : list();
    for (const job of jobs) {
      if (job.disabled || job.status === 'dispatching' || job.nextAtMs == null || (!manual && job.nextAtMs > time)) continue;
      // Offline time never consumes the single approved fetch. Ordinary local
      // alarms still run; keep the pre-existing late-execution cutoffs.
      const grace=job.followup ? 10*minute : minute;
      if(!manual && (job.followup || job.kind==='task') && time-job.nextAtMs<grace && !online()) continue;
      const early = manual && job.nextAtMs > time;
      const slot = manual ? time : job.nextAtMs;
      if (manual) job.manualSlot = 'manual-' + job.version;
      else delete job.manualSlot;
      const source = job.id + ':' + (job.manualSlot ?? slot);
      job.disabled = job.scheduleType === 'once';
      job.nextAtMs = job.disabled ? null : early ? job.nextAtMs : next(job, time);
      job.lastSlotMs = slot;
      delete job.reason;
      delete job.sessionId;
      delete job.lastAtMs;
      if (job.kind === 'task' && time - slot >= minute) {
        save({...job, status:'missed'});
        notify({kind:'missed', id:source, sessionId:job.id});
        continue;
      }
      job.lastAtMs = time;
      if(job.followup) {
        if(time-slot<10*minute && followup?.busy?.()) continue;
        const prev=get.get(job.id)?.data;
        if(!prev || JSON.parse(prev).version!==job.version) continue;
        const expired=time-slot>=10*minute || !followup;
        const claim={...job,version:job.version+1,status:expired?'missed':'dispatching'};
        const taken=db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=? AND data=?')
          .run(JSON.stringify(claim),job.id,prev).changes;
        if(taken) timing=undefined;
        if(taken && expired) notify({kind:'missed',id:source,sessionId:job.id});
        if(taken && !expired) claimed.push(track(visit(claim)));
        continue;
      }
      if (job.kind === 'reminder') {
        save({...job, status:'reminded'});
        notify({kind:'reminder', id:source, sessionId:job.id});
        continue;
      }
      save({...job, status:'dispatching'});
      claimed.push(track(submit(read(job.id), source)));
    }
    if (!manual && requestClock && !closed) {
      const {nextAtMs,active,networkAtMs}=wakeState();
      // Retain the old cadence for blocked work. Distant deadlines only
      // need a bounded wall-clock safety check, never a 10s scan loop.
      if (nextAtMs!=null || active) {
        const remaining=nextAtMs==null ? Infinity : nextAtMs-now();
        const blocked=active || (networkAtMs!=null && networkAtMs<=time);
        const safety=blocked ? 10000 : 15*minute;
        requestClock(remaining<=0 ? 10000 : Math.min(remaining,safety));
      }
    }
    await Promise.allSettled(claimed);
  }
  function wakeState() {
    timing ??= list().map(j=>({
      active:j.status==='dispatching',
      at:j.disabled || !Number.isSafeInteger(j.nextAtMs) ? null : j.nextAtMs,
      grace:j.followup ? 10*minute : j.kind==='task' ? minute : 0,
    }));
    let nextAtMs=null,networkAtMs=null,active=false;
    const time=now();
    for(const j of timing){
      if(j.active){active=true;continue;}
      if(j.at==null)continue;
      if(j.grace)networkAtMs=Math.min(networkAtMs??Infinity,j.at);
      const due=j.grace && j.at<=time && !online() ? j.at+j.grace : j.at;
      nextAtMs=Math.min(nextAtMs??Infinity,due);
    }
    return {nextAtMs,networkAtMs,active};
  }
  return {
    wakeState,
    handle, tick, now, listCronRuns, followup, pendingFollowup,
    commitFollowup(body) {
      check(body.op==='create' ? Boolean(body.followup) : ['delete','reschedule'].includes(body.op) && read(body.id)?.followup);
      return change(body,true);
    },
    origin: request => origin.get(request),
    runForSession: id => bySession.get(id),
    // A session can also receive ordinary user messages. A past cron origin
    // alone never labels a new turn as a scheduled wake.
    hasOpenDelivery: id => Boolean(openRun.get(id)),
    runForReport(id,key) {
      const row=byReport.get(key,id);
      if(row) return row;
      // Compatibility for reports predating per-run association.
      return db.prepare('SELECT r.* FROM bunny_cron_runs r LEFT JOIN bunny_cron_reports m USING(runId) WHERE sessionId=? AND m.runId IS NULL LIMIT 1').get(id);
    },
    completeSession(id,key) {
      // A replayed terminal event belongs to the old run, even after restart.
      if (byReport.get(key,id)) return;
      const row=openRun.get(id);
      if(row) db.prepare('UPDATE bunny_cron_reports SET reportKey=? WHERE runId=? AND reportKey IS NULL').run(key,row.runId);
    },
    bindSession(runId, sessionId) {
      check(typeof sessionId==='string' && sessionId && bind.run(sessionId,runId,sessionId).changes===1);
      db.prepare('INSERT OR IGNORE INTO bunny_cron_reports(runId) VALUES(?)').run(runId);
    },
    start({externalClock=false, requestClock:arm}={}) {
      if (started || closed) return;
      started=true;
      for (const job of list()) if (job.status === 'unknown') track(reconcile(job));
      if (externalClock) {
        requestClock = arm;
        requestClock?.(2500);
        return;
      }
      const poll = () => tick().catch(() => requestClock(10000));
      requestClock=delay=>{
        if (closed || (timer && timerAt<=now()+delay)) return;
        clearTimeout(timer);
        timerAt=now()+delay;
        timer=setTimeout(()=>{timer=undefined;poll();},delay);
        timer.unref?.();
      };
      poll();
    },
    async close() { closed = true; clearTimeout(timer); for(const c of running.values()) c.abort(); await Promise.allSettled([...pending]); },
  };
}
