// SPDX-License-Identifier: AGPL-3.0-only
// Faithful JavaScript model of the pure Kotlin wake/poll/ledger classes at
// dsh-go/app/android/.../runtime/{BunnyPolling,BunnyWakePlan,BunnyNoticeLedger,BunnyBackground}.kt.
// Virtual time only; wall-clock timings are measured separately by the caller.

export class Cadence {
  constructor() { this.delay = 0n; this.localDeadline = 0n; }
  observe(plan) { if (plan != null) this.localDeadline = BigInt(plan.at || 0); }
  next(now, plan, urgent, changed, pending) {
    now = BigInt(now);
    this.observe(plan);
    let delay;
    if (plan == null) delay = 5000n;
    else if (urgent) delay = 2000n;
    else if (changed || pending || plan.active || this.delay < 5000n) delay = 5000n;
    else delay = this.delay * 2n < 30000n ? this.delay * 2n : 30000n;
    this.delay = delay;
    if (plan == null) {
      return this.localDeadline > now ? (delay < this.localDeadline - now ? delay : this.localDeadline - now) : delay;
    }
    const at = BigInt(plan.at || 0);
    if (at >= 1n && at <= now) return 2000n < delay ? 2000n : delay;
    if (at > now) return delay < at - now ? delay : at - now;
    return delay;
  }
}

// Virtual-time event queue. Timer handles are cancelled by generation.
export class VirtualClock {
  constructor(start = 0n) {
    this.now = BigInt(start);
    this.seq = 0;
    this.events = [];
  }
  schedule(at, fn) {
    const event = { at: BigInt(at), seq: ++this.seq, fn, cancelled: false };
    this.events.push(event);
    return event;
  }
  cancel(event) { if (event) event.cancelled = true; }
  async runUntil(until, stepLimit = 5_000_000) {
    until = BigInt(until);
    let steps = 0;
    while (steps++ < stepLimit) {
      let next = null;
      for (const e of this.events) {
        if (e.cancelled || e.at > until) continue;
        if (!next || e.at < next.at || (e.at === next.at && e.seq < next.seq)) next = e;
      }
      if (!next) { this.now = until; return steps; }
      next.cancelled = true;
      this.now = next.at;
      const result = next.fn();
      if (result && typeof result.then === 'function') await result;
    }
    throw Error('virtual_step_limit');
  }
}

export function planOf(wake) {
  return {
    at: Number(wake?.at || 0),
    network: Number(wake?.network || 0),
    active: Boolean(wake?.active),
    recheck: false,
  };
}

export function withExpiry(plan, expiry) {
  if (expiry != null && expiry > 0 && (plan.at <= 0 || expiry < plan.at)) {
    return { ...plan, at: expiry };
  }
  return plan;
}

export function planUpdated(plan, now, previous, wasActive) {
  if (!plan.active) return plan.at;
  const checkpoint = wasActive && previous > now ? Math.min(previous, now + 120000) : now + 120000;
  return plan.at > 0 ? Math.min(plan.at, checkpoint) : checkpoint;
}

export function mirrorChange(oldPlan, nextPlan, precision, force = false) {
  const local = force || oldPlan.at !== nextPlan.at;
  const network = force || oldPlan.network !== nextPlan.network;
  const alarm = local || oldPlan.active !== nextPlan.active || (precision && nextPlan.at > 0 && !nextPlan.active);
  const persist = oldPlan.at !== nextPlan.at || oldPlan.network !== nextPlan.network ||
    oldPlan.active !== nextPlan.active || oldPlan.recheck !== nextPlan.recheck || precision;
  return { local, network, alarm, persist, any: local || network || alarm || persist };
}

// Model of BunnyNoticeLedger.update. Returns {changed, cancelled, shown}.
export class NoticeLedger {
  constructor() { this.seen = new Set(); this.posted = new Set(); }
  static key(e) { return e.session + '\u0000' + e.kind + '\u0000' + e.id; }
  static category(e) {
    if (e.kind === 'mainAsk') return 'ask';
    if (e.kind === 'mainPermission') return 'permission';
    if (['reminder', 'missed', 'scheduleFailed', 'scheduleUnknown'].includes(e.kind)) return 'schedule';
    return e.kind;
  }
  delivered() { return this.seen; }
  get postedCount() { return this.posted.size; }
  retry(e) {
    const key = NoticeLedger.key(e);
    this.seen = new Set([...this.seen].filter(k => k !== key));
    for (const p of [...this.posted]) if (NoticeLedger.key(p) === key) this.posted.delete(p);
  }
  update(events, pending, foreground, show, cancel, muted = new Set(), inApp = () => true) {
    const current = new Map();
    for (const e of events) current.set(NoticeLedger.key(e), e);
    for (const e of pending) current.set(NoticeLedger.key(e), e);
    const currentKeys = new Set(current.keys());
    const postedArr = [...this.posted];
    const unchanged = currentKeys.size === this.seen.size && [...currentKeys].every(k => this.seen.has(k)) &&
      postedArr.every(p => currentKeys.has(NoticeLedger.key(p)) && !muted.has(NoticeLedger.category(p)));
    if (unchanged) return { changed: false, cancelled: 0, shown: 0 };
    let cancelled = 0, shown = 0;
    for (const p of postedArr) {
      if (!currentKeys.has(NoticeLedger.key(p)) || muted.has(NoticeLedger.category(p))) {
        cancel(p); cancelled++; this.posted.delete(p);
      }
    }
    const fresh = [];
    for (const [k, e] of current) if (!this.seen.has(k)) fresh.push(e);
    this.seen = currentKeys;
    for (const e of fresh) {
      if (foreground) {
        if (NoticeLedger.category(e) === 'ask' || NoticeLedger.category(e) === 'permission' || !inApp(e)) this.retry(e);
      } else if (!muted.has(NoticeLedger.category(e))) {
        this.posted.add(e); shown++;
        show(e);
      }
    }
    return { changed: true, cancelled, shown };
  }
}

export class PollLoop {
  constructor({ read, clock, name = 'bunny-notices' }) {
    this.read = read;
    this.clock = clock;
    this.cadence = new Cadence();
    this.timer = null;
    this.generation = 0n;
    this.started = false;
    this.closed = false;
    this.pending = null;
    this.running = null;
    this.confirmation = null; // {resolve}
    this.confirming = null;
    this.wake = false;
    this.polls = 0;
    this.timerSchedules = 0;
    this.timerCancels = 0;
    this.urgentTicks = 0;
  }
  schedule(delay) {
    if (this.timer) { this.clock.cancel(this.timer); this.timerCancels++; }
    const id = ++this.generation;
    this.timerSchedules++;
    const at = this.clock.now + (delay < 0n ? 0n : delay);
    this.timer = this.clock.schedule(at, () => this.tick(id));
  }
  start() { if (!this.started && !this.closed) { this.started = true; this.schedule(1000n); } }
  signal(clock = false) {
    if (!this.started || this.closed) return { ok: false };
    this.wake = this.wake || clock;
    if (this.pending) return { promise: this.pending.promise, reused: true };
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    this.pending = { promise, resolve };
    this.schedule(0n);
    return { promise, reused: false };
  }
  wakeAndConfirm() {
    const sig = this.signal(true);
    return sig.promise.then((ok) => {
      if (!ok) return false;
      if (!this.confirmation) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        this.confirmation = { promise, resolve };
      }
      return this.confirmation.promise;
    });
  }
  async tick(id) {
    if (this.closed || this.generation !== id) return;
    this.timer = null;
    const clock = this.wake;
    this.wake = false;
    if (clock) this.urgentTicks++;
    const observer = this.confirmation;
    this.confirming = observer;
    this.confirmation = null;
    const completion = this.pending;
    this.pending = null;
    this.running = completion;
    this.polls++;
    let sample = null;
    try { sample = await this.read(clock); } catch { sample = null; }
    this.running = null;
    this.confirming = null;
    if (!this.closed) {
      if (this.timer == null) {
        const next = this.cadence.next(this.clock.now, sample?.plan ?? null, clock,
          sample?.changed === true, sample?.pending === true);
        this.schedule(next);
      } else {
        this.cadence.observe(sample?.plan ?? null);
      }
    }
    if (observer) observer.resolve(!this.closed && sample != null);
    if (completion) completion.resolve(!this.closed && sample != null);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) this.clock.cancel(this.timer);
    this.pending?.resolve(false);
    this.confirmation?.resolve(false);
  }
}

// Delivery mirror of BunnyNotifications.poll + BunnyBackground.sync.
export class NotificationDelivery {
  constructor(clock, { foreground = () => false, muted = () => new Set(), notifierEnabled = () => true, precision = true } = {}) {
    this.clock = clock;
    this.ledger = new NoticeLedger();
    this.foreground = foreground;
    this.muted = muted;
    this.notifierEnabled = notifierEnabled;
    this.precision = precision;
    this.mirror = { at: 0, network: 0, active: false, recheck: false, exact: false };
    this.syncCalls = 0;
    this.workLocal = 0;
    this.workNetwork = 0;
    this.alarmCancels = 0;
    this.exactAlarmSets = 0;
    this.inexactAlarmSets = 0;
    this.lastPollAt = null;
    this.notificationWrites = 0;
    this.cancels = 0;
    this.retries = 0;
    this.ledgerWrites = 0;
    this.mirrorWrites = 0;
    this.workEnqueues = 0;
    this.alarmSets = 0;
    this.preferencesWrites = 0;
  }
  poll(response) {
    const now = Number(this.clock.now);
    const wake = response.wake ?? { nextAtMs: 0, networkAtMs: 0, active: false };
    const events = response.events ?? [];
    const rawPending = response.pending ?? [];
    const deadlines = new Map();
    const pending = [];
    for (const row of rawPending) {
      const e = { session: row.sessionId, kind: row.kind, id: row.id };
      const expiry = Number(row.expiresAtMs || 0);
      if (expiry > 0) deadlines.set(NoticeLedger.key(e), expiry);
      pending.push(e);
    }
    const valid = pending.filter((e) => (deadlines.get(NoticeLedger.key(e)) ?? Number.MAX_SAFE_INTEGER) > now);
    const beforeSeen = new Set(this.ledger.seen);
    const beforePosted = this.ledger.postedCount;
    let blocked = false;
    const show = (e) => {
      if (!this.notifierEnabled()) { blocked = true; this.ledger.retry(e); this.retries++; return; }
      this.notificationWrites++;
    };
    const cancel = () => { this.cancels++; };
    const update = this.ledger.update(events, valid, this.foreground(), show, cancel, this.muted());
    const changed = beforeSeen.size !== this.ledger.seen.size || [...beforeSeen].some(k => !this.ledger.seen.has(k)) ||
      beforePosted !== this.ledger.postedCount;
    if (changed) this.ledgerWrites++;
    let minExpiry = null;
    for (const e of valid) {
      const d = deadlines.get(NoticeLedger.key(e));
      if (d != null && (minExpiry == null || d < minExpiry)) minExpiry = d;
    }
    const recheck = blocked || valid.some((e) => !deadlines.has(NoticeLedger.key(e)));
    let plan = { at: Number(wake.nextAtMs || 0), network: Number(wake.networkAtMs || 0), active: Boolean(wake.active), recheck };
    plan = withExpiry(plan, minExpiry);
    const old = { ...this.mirror };
    const next = { ...plan, at: planUpdated(plan, now, old.at, old.active) };
    const ch = mirrorChange(old, next, old.exact !== this.precision, false);
    this.syncCalls++;
    if (ch.any) {
      if (ch.local) { this.workEnqueues++; this.workLocal++; }
      if (ch.network) { this.workEnqueues++; this.workNetwork++; }
      if (ch.alarm) {
        if (next.at <= 0) this.alarmCancels++;
        else {
          this.alarmSets++;
          if (this.precision && !next.active) this.exactAlarmSets++;
          else this.inexactAlarmSets++;
        }
      }
      if (ch.persist) {
        this.preferencesWrites++;
        this.mirror = { ...next, exact: this.precision };
        this.mirrorWrites++;
      }
    }
    this.lastPollAt = now;
    return { plan, changed, pending: valid.length > 0, blocked, update, mirrorChange: ch };
  }
}
