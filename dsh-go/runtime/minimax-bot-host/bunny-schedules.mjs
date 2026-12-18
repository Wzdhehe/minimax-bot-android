// SPDX-License-Identifier: AGPL-3.0-only
// Mobile subset of MiniMax-AI/minimax-code 787f87af, packages/agent-modules/cron/src/types.ts.
// The official Bunny schedule origin table is for IM addresses, not job storage.
import { randomUUID } from 'node:crypto';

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

// At most one run per civil day, skipping a non-existent spring-forward time.
export function nextDaily(after, timezone, hour, minutes) {
  const formatter = format(timezone);
  const wall = local(formatter, after);
  const day = 86400000;
  let target = Math.floor(wall / day) * day + (hour * 60 + minutes) * minute;
  if (target <= wall) target += day;
  for (let i = 0; i < 4; i++, target += day) {
    const candidates = new Set();
    for (const offset of [-day, 0, day]) {
      const probe = target + offset;
      const utc = target - (local(formatter, probe) - probe);
      if (local(formatter, utc) === target) candidates.add(utc);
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

export function createSchedules({db, now = Date.now, dispatch, notify = () => {}}) {
  db.exec('CREATE TABLE IF NOT EXISTS bunny_mobile_schedules (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  const all = db.prepare('SELECT data FROM bunny_mobile_schedules');
  const put = db.prepare('INSERT OR REPLACE INTO bunny_mobile_schedules VALUES (?,?)');
  const get = db.prepare('SELECT data FROM bunny_mobile_schedules WHERE id=?');
  const remove = db.prepare('DELETE FROM bunny_mobile_schedules WHERE id=?');
  const read = id => JSON.parse(get.get(id)?.data ?? 'null');
  const list = () => all.all().map(row => JSON.parse(row.data))
    .sort((a, b) => (a.nextAtMs ?? Infinity) - (b.nextAtMs ?? Infinity));
  function save(job) {
    job.version++;
    put.run(job.id, JSON.stringify(job));
    return job;
  }
  // A crash between claim and assignment leaves an uncertain result. Never
  // repeat a potentially billable action when the runtime comes back.
  for (const job of list()) if (job.status === 'dispatching') {
    save({...job, status: 'unknown', disabled: true, nextAtMs: null});
  }

  function handle(body) {
    check(body && typeof body === 'object');
    const {op, id, version} = body;
    if (op === 'list') return {items: list()};
    const previous = typeof id === 'string' ? read(id) : null;
    if (op === 'create') {
      check(id === undefined && list().length < 100);
    } else {
      check(previous && previous.version === version && previous.status !== 'dispatching');
      if (op === 'delete') { remove.run(id); return {}; }
      if (op === 'pause' || op === 'resume') {
        const disabled = op === 'pause';
        return save({...previous, disabled, nextAtMs: disabled ? null : next(previous, now()),
          status: disabled ? 'paused' : 'ready'});
      }
      check(op === 'edit');
    }
    const {kind, timezone, scheduleType, runAtMs, hour, minutes} = body;
    check(['task','reminder'].includes(kind) && ['once','cron'].includes(scheduleType));
    check(typeof timezone === 'string' && timezone.length > 0 && timezone.length <= 80);
    format(timezone);
    check(typeof body.prompt === 'string' && body.prompt.trim() && body.prompt.length <= 2000);
    if (scheduleType === 'cron') check(Number.isInteger(hour) && hour >= 0 && hour < 24 &&
      Number.isInteger(minutes) && minutes >= 0 && minutes < 60);
    const job = {id: previous?.id ?? randomUUID(), version: previous?.version ?? 0,
      kind, prompt: body.prompt.trim(), timezone, scheduleType, disabled: false, status: 'ready',
      session: {mode:'new'}, ...(scheduleType === 'once' ? {runAtMs, schedule:'once'} :
        {schedule: minutes + ' ' + hour + ' * * *'})};
    job.nextAtMs = next(job, now());
    return save(job);
  }

  let running, timer, closed = false;
  async function due() {
    for (const candidate of list()) {
      if (closed) return;
      const job = read(candidate.id);
      const time = now();
      if (!job || job.disabled || job.nextAtMs == null || job.nextAtMs > time) continue;
      const slot = job.nextAtMs;
      const source = job.id + ':' + slot;
      if (job.kind === 'task' && time - slot >= minute) {
        save({...job, disabled:true, nextAtMs:null, status:'missed'});
        notify({kind:'missed', id:source, sessionId:job.id});
        continue;
      }
      job.disabled = job.scheduleType === 'once';
      job.nextAtMs = job.disabled ? null : next(job, time);
      job.lastAtMs = time;
      delete job.sessionId;
      if (job.kind === 'reminder') {
        save({...job, status:'reminded'});
        notify({kind:'reminder', id:source, sessionId:job.id});
        continue;
      }
      save({...job, status:'dispatching'});
      try {
        const result = await dispatch(job.prompt, source);
        check(result?.sessionId);
        job.sessionId = result.sessionId;
        job.status = 'submitted';
      } catch {
        job.status = 'failed';
      }
      save(job);
      if (job.status === 'failed') notify({kind:'scheduleFailed', id:source, sessionId:job.id});
    }
  }
  function tick() {
    if (!running) running = due().finally(() => { running = null; });
    return running;
  }
  return {
    handle, tick,
    start() {
      if (timer || closed) return;
      const poll = () => tick().catch(() => {});
      timer = setInterval(poll, 10000);
      timer.unref?.();
      poll();
    },
    async close() { closed = true; clearInterval(timer); await running; },
  };
}
