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
  const [m, h] = job.schedule.split(' ').map(Number);
  return nextDaily(after, job.timezone, h, m);
}

export function backgroundRequestId(run, call) {
  return 'mobile-bg-' + createHash('sha256').update(String(run) + ':' + String(call)).digest('hex').slice(0, 32);
}

export function createSchedules({db, now = Date.now, dispatch, lookup, followup, retire = () => {}, notify = () => {}, timeoutMs = 30000}) {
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
    status TEXT NOT NULL, sessionId TEXT UNIQUE, reason TEXT);
    CREATE INDEX IF NOT EXISTS bunny_cron_history ON bunny_cron_runs(cronId,scheduledFor DESC)`);
  const history = db.prepare('SELECT * FROM bunny_cron_runs WHERE cronId=? ORDER BY scheduledFor DESC LIMIT 50');
  const bySession = db.prepare('SELECT * FROM bunny_cron_runs WHERE sessionId=?');
  const recordRun = db.prepare(`INSERT INTO bunny_cron_runs VALUES(?,?,?,?,?,?)
    ON CONFLICT(runId) DO UPDATE SET status=excluded.status,reason=excluded.reason,
      sessionId=coalesce(excluded.sessionId,bunny_cron_runs.sessionId)
    WHERE bunny_cron_runs.status IN ('pending','unknown')`);
  const bind = db.prepare(`UPDATE bunny_cron_runs SET sessionId=?
    WHERE runId=? AND status IN ('pending','unknown') AND (sessionId IS NULL OR sessionId=?)`);
  function save(job) {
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
      check(recordRun.run(request,job.id,job.lastSlotMs,status,job.sessionId??null,job.reason??null).changes);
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
  for (const job of list()) if (job.status === 'dispatching') {
    save({...job, status:'unknown', reason:'runtime_interrupted', disabled:true, nextAtMs:null});
    notify({kind:'scheduleUnknown', id:job.id + ':' + job.version, sessionId:job.id});
  }

  const pendingFollowup=session=>list().find(j=>j.followup?.session===session && ['ready','dispatching'].includes(j.status));
  const running=new Map();
  function handle(body) { return change(body,false); }
  function change(body,approved) {
    check(body && typeof body === 'object');
    const {op, id, version} = body;
    if (op === 'runs') {
      check(typeof id === 'string' && read(id)?.kind === 'task');
      return {items:history.all(id)};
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
        const updated={...previous,version:version+1,nextAtMs:runAtMs,runAtMs,status:'ready',disabled:false};
        delete updated.reason;
        if(!db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=? AND data=?')
          .run(JSON.stringify(updated),id,JSON.stringify(previous)).changes) throw Error('version_conflict');
        return {id,version:updated.version};
      }
      if(previous?.followup && op==='delete' && previous.version===version){
        remove.run(id);
        running.get(id)?.abort();
        return {};
      }
      if(previous?.followup && op!=='acknowledge') throw Error('invalid_schedule');
      if (!previous || previous.version !== version || previous.status === 'dispatching') throw Error('version_conflict');
      if (previous.status === 'unknown') {
        if (op !== 'acknowledge') throw Error('schedule_uncertain');
        return save({...previous, status:'reviewed'});
      }
      if (op === 'runNow') {
        check(!closed && !previous.disabled && previous.nextAtMs != null);
        return tick(previous).then(() => read(id));
      }
      if (op === 'delete') { remove.run(id); return {}; }
      if (op === 'pause' || op === 'resume') {
        const disabled = op === 'pause';
        check(disabled ? previous.nextAtMs != null : previous.status === 'paused');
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
      kind, prompt: body.prompt.trim(), timezone, scheduleType, disabled: false, status: 'ready',
      session: {mode:'new'}, ...(scheduleType === 'once' ? {runAtMs, schedule:'once'} :
        {schedule: minutes + ' ' + hour + ' * * *'})};
    if (body.followup) job.followup=body.followup;
    if (body.title !== undefined) {
      check(typeof body.title === 'string' && body.title.trim() && body.title.length <= 100);
      job.title = body.title.trim();
    } else if (previous?.title) job.title = previous.title;
    if (previous) {
      job.nextAtMs = next(job, now());
      return save(job);
    }
    const digest = createHash('sha256').update(JSON.stringify([kind, job.prompt, timezone,
      scheduleType, job.runAtMs, job.schedule, ...(job.title ? [job.title] : []), ...(job.followup ? [job.followup] : [])])).digest('hex');
    const prior = receipt.get(body.requestId);
    if (prior) {
      const existing = read(prior.job);
      if (!existing || prior.digest !== digest) throw Error('version_conflict');
      return existing;
    }
    check(list().length < 100);
    job.nextAtMs = next(job, now());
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

  let timer, closed = false;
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
    const sessionId = await lookup(request);
    if (closed || typeof sessionId !== 'string' || !sessionId) return;
    const current = read(job.id);
    if (current?.status !== 'unknown' || current.version !== job.version ||
        current.lastSlotMs !== job.lastSlotMs) return;
    delete current.reason;
    // A verified assignment does not grant permission to resume future runs.
    save({...current, sessionId, status:'submitted'});
    retire(job.reason === 'runtime_interrupted' ? job.id + ':' + (job.version - 1) : source);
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
        scheduledFor:claim.lastSlotMs,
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
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(timeoutMs)]);
    try {
      const update=await followup.inspect(job,signal);
      if(closed || read(job.id)?.version!==job.version) return;
      if(!signal.aborted && update && followup.valid(job)){
        await followup.publish(job,update);
        if(read(job.id)?.version===job.version) save({...job,status:'reminded'});
      } else save({...job,status:signal.aborted?'missed':'silent'});
    } catch {
      if(!closed && read(job.id)?.version===job.version) save({...job,status:'missed'});
    } finally {running.delete(job.id);}
  }

  async function tick(manual = null) {
    if (closed) return;
    const time = now();
    const claimed = [];
    // Snapshot the clock and persist every claim before awaiting external work.
    for (const job of manual ? [manual] : list()) {
      if (job.disabled || job.status === 'dispatching' || job.nextAtMs == null || (!manual && job.nextAtMs > time)) continue;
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
    await Promise.allSettled(claimed);
  }
  return {
    handle, tick, now, followup, pendingFollowup,
    commitFollowup(body) {
      check(body.op==='create' ? Boolean(body.followup) : body.op==='delete' && read(body.id)?.followup);
      return change(body,true);
    },
    origin: request => origin.get(request),
    runForSession: id => bySession.get(id),
    bindSession(runId, sessionId) {
      check(typeof sessionId==='string' && sessionId && bind.run(sessionId,runId,sessionId).changes===1);
    },
    start() {
      if (timer || closed) return;
      for (const job of list()) if (job.status === 'unknown') track(reconcile(job));
      const poll = () => tick().catch(() => {});
      timer = setInterval(poll, 10000);
      timer.unref?.();
      poll();
    },
    async close() { closed = true; clearInterval(timer); for(const c of running.values()) c.abort(); await Promise.allSettled([...pending]); },
  };
}
