// Deterministic source-faithful timing model for V13/V14 display refresh + thinking motion.
// It models the product source lines found in refresh_rate.dart / MainActivity.kt /
// bunny_motion.dart / bunny_motion_visibility.dart. It is NOT a Flutter engine.

export const DISPLAY_MODES = [
  { id: 1, width: 1080, height: 2400, hz: 60 },
  { id: 2, width: 1080, height: 2400, hz: 90 },
  { id: 3, width: 1080, height: 2400, hz: 120 },
  { id: 4, width: 1220, height: 2712, hz: 60 },
];

export function fastestModeId(modes = DISPLAY_MODES) {
  const cur = modes[0];
  const same = modes.filter((m) => m.width === cur.width && m.height === cur.height);
  let best = same[0];
  for (const m of same) if (m.hz > best.hz) best = m;
  return best.id;
}

class MinHeap {
  constructor() {
    this.a = [];
    this.seq = 0;
  }
  get size() {
    return this.a.length;
  }
  peek() {
    return this.a[0] || null;
  }
  push(time, fn) {
    const item = { time, seq: this.seq++, fn };
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].time < item.time || (a[p].time === item.time && a[p].seq <= item.seq)) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = item;
  }
  pop() {
    const a = this.a;
    if (!a.length) return null;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      let i = 0;
      while (true) {
        let l = i * 2 + 1;
        let r = l + 1;
        let m = i;
        if (l < a.length && (a[l].time < a[m].time || (a[l].time === a[m].time && a[l].seq < a[m].seq))) m = l;
        if (r < a.length && (a[r].time < a[m].time || (a[r].time === a[m].time && a[r].seq < a[m].seq))) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
      // Fix: last was placed at end before sift; standard approach below is safer.
    }
    return top;
  }
}

// Replace MinHeap with a simple sorted-array scheduler: event counts are a few thousand.
class EventQueue {
  constructor() {
    this.items = [];
    this.seq = 0;
  }
  get size() {
    return this.items.length;
  }
  peek() {
    return this.items[0] || null;
  }
  pushAt(time, fn) {
    const item = { time, seq: this.seq++, fn };
    const arr = this.items;
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const e = arr[mid];
      if (e.time < item.time || (e.time === item.time && e.seq < item.seq)) lo = mid + 1;
      else hi = mid;
    }
    arr.splice(lo, 0, item);
  }
  pop() {
    return this.items.shift() || null;
  }
}

function newTimerStats() {
  return {
    created: 0,
    cancelled: 0,
    fired: 0,
    ticks: 0,
    active: 0,
    activeOneShot: 0,
    activePeriodic: 0,
    peakActive: 0,
    oneShotExceededHorizon: 0,
    // Adapted: V14 static/idle scenarios create no timers, so timerSnapshot() must not assume bump() ran.
    byOwner: {},
  };
}

function bump(stat, owner, field, delta = 1) {
  stat[field] = (stat[field] || 0) + delta;
  if (!stat.byOwner) stat.byOwner = {};
  if (!stat.byOwner[owner]) stat.byOwner[owner] = newTimerStats();
  const o = stat.byOwner[owner];
  o[field] = (o[field] || 0) + delta;
}

export class DisplayWorld {
  constructor({ facts, variant = 'source', hz = 120, jitterUs = 0, seed = 1, idleOverrideMs = null } = {}) {
    this.facts = facts;
    this.variant = variant;
    this.hz = hz;
    this.now = 0;
    this.queue = new EventQueue();
    this.framesEnabled = true;
    this.lifecycleState = null;
    this.hasScheduledFrame = false;
    this.pendingActivity = false;
    this.pendingKinds = new Set();
    this.framePhaseUs = 0;
    this.frames = [];
    this.channelCalls = [];
    this.postFrameCallbacks = [];
    this.persistentCallbacks = [];
    this.drivers = new Set();
    this.lifecycleObservers = [];
    this.motion = null;
    this.timerStats = newTimerStats();
    this.droppedFrameRequests = 0;
    this.rng = mulberry32(seed);
    this.jitterUs = jitterUs;
    this.config = deriveConfig(facts, variant, idleOverrideMs);
    this.idleAfterUs = Math.round(this.config.idleAfterMs * 1000);
    this.motionDurationUs = Math.round(this.config.motionDurationMs * 1000);
    this.motionCycleUs = Math.round(this.config.motionCycleMs * 1000);
    this.displayModes = DISPLAY_MODES.map((m) => ({ ...m }));
    this.fastestId = fastestModeId(this.displayModes);
    this.activity = new MainActivityModel(this);
    this.service = new RefreshRateServiceModel(this);
  }

  jitter(rangeUs = null) {
    if (!this.jitterUs) return 0;
    const r = rangeUs == null ? this.jitterUs : Math.min(rangeUs, this.jitterUs);
    if (!r) return 0;
    // Uniform integer in [-r, +r], deterministic per seed/event order.
    const u = this.rng();
    return Math.round((u * 2 - 1) * r);
  }

  scheduleAt(timeUs, fn) {
    this.queue.pushAt(Math.max(this.now, Math.round(timeUs)), fn);
  }

  at(ms, fn) {
    this.scheduleAt(ms * 1000, fn);
  }

  runUntil(endUs) {
    while (this.queue.size) {
      const next = this.queue.peek();
      if (!next || next.time > endUs) break;
      this.queue.pop();
      this.now = next.time;
      next.fn();
    }
    this.now = endUs;
  }

  scheduleTimer(delayUs, cb, { owner = 'other', periodic = false, intervalUs = null } = {}) {
    const rec = {
      alive: true,
      owner,
      periodic,
      intervalUs: periodic ? Math.round(intervalUs) : null,
      createdAtUs: this.now,
      dueUs: this.now + Math.max(0, Math.round(delayUs)),
      fires: 0,
      cancel: () => this.cancelTimer(rec),
    };
    this._timerCreated(rec);
    const fire = () => {
      if (!rec.alive) return;
      if (rec.periodic) {
        rec.fires++;
        bump(this.timerStats, owner, 'ticks');
        cb(rec);
        if (rec.alive) {
          rec.dueUs += rec.intervalUs;
          this.scheduleAt(rec.dueUs, fire);
        }
      } else {
        rec.alive = false;
        rec.fires++;
        this._timerEnded(rec, 'fired');
        cb(rec);
      }
    };
    this.scheduleAt(rec.dueUs, fire);
    return rec;
  }

  _timerCreated(rec) {
    bump(this.timerStats, rec.owner, 'created');
    bump(this.timerStats, rec.owner, 'active');
    bump(this.timerStats, rec.owner, rec.periodic ? 'activePeriodic' : 'activeOneShot');
    const totalActive = this.timerStats.active;
    if (totalActive > this.timerStats.peakActive) this.timerStats.peakActive = totalActive;
    const o = this.timerStats.byOwner[rec.owner];
    if (o.active > o.peakActive) o.peakActive = o.active;
  }

  _timerEnded(rec, kind) {
    bump(this.timerStats, rec.owner, kind);
    bump(this.timerStats, rec.owner, 'active', -1);
    bump(this.timerStats, rec.owner, rec.periodic ? 'activePeriodic' : 'activeOneShot', -1);
  }

  cancelTimer(rec) {
    if (!rec.alive) return;
    rec.alive = false;
    this._timerEnded(rec, 'cancelled');
  }

  requestFrame(kind = 'other', activity = false) {
    if (!this.framesEnabled) {
      this.droppedFrameRequests++;
      return false;
    }
    if (this.hasScheduledFrame) {
      this.pendingActivity = this.pendingActivity || activity;
      this.pendingKinds.add(kind);
      return true;
    }
    this.hasScheduledFrame = true;
    this.pendingActivity = activity;
    this.pendingKinds = new Set([kind]);
    const t = this.nextVsyncAfter(this.now);
    this.scheduleAt(t, () => this._deliverFrame(t));
    return true;
  }

  nextVsyncAfter(nowUs) {
    // Vsync grid anchored at framePhaseUs; exact rational frame index.
    let idx = Math.floor(((nowUs - this.framePhaseUs) * this.hz) / 1e6) + 1;
    let t = Math.round(this.framePhaseUs + (idx * 1e6) / this.hz);
    while (t <= nowUs) {
      idx++;
      t = Math.round(this.framePhaseUs + (idx * 1e6) / this.hz);
    }
    return t;
  }

  _deliverFrame(timeUs) {
    this.now = timeUs;
    this.hasScheduledFrame = false;
    const activity = this.pendingActivity;
    const kinds = [...this.pendingKinds];
    this.pendingActivity = false;
    this.pendingKinds = new Set();
    this.frames.push({ tUs: timeUs, activity, kinds });

    // Transient callbacks: tickers / scroll drivers / cursor blink re-arm next frame.
    for (const d of [...this.drivers]) d.onFrame(timeUs);
    if (this.motion) this.motion.onFrame(timeUs);

    // Persistent frame callbacks (production path of RefreshRateService) OR activity pulse.
    if (this.config.trigger === 'persistent-frames') {
      for (const cb of [...this.persistentCallbacks]) cb(timeUs);
    } else if (activity && this.service.noteActivity) {
      // Adapted: V14 Bunny auto refresh is renewed only by touch and scroll interactions.
      if (!this.config.interactionOnly || kinds.some((k) => k === 'scroll' || k === 'tap')) {
        this.service.noteActivity(timeUs);
      }
    }

    // Post-frame callbacks (geometry visibility check runs here).
    const pfc = this.postFrameCallbacks;
    this.postFrameCallbacks = [];
    for (const cb of pfc) cb(timeUs);
  }

  addPostFrameCallback(cb) {
    this.postFrameCallbacks.push(cb);
  }

  addLifecycleObserver(cb) {
    this.lifecycleObservers.push(cb);
  }

  setLifecycle(state) {
    if (this.lifecycleState === state) return;
    this.lifecycleState = state;
    if (state === 'resumed' || state === 'inactive') this._setFramesEnabled(true);
    else this._setFramesEnabled(false);
    for (const cb of [...this.lifecycleObservers]) cb(state);
  }

  _setFramesEnabled(enabled) {
    if (this.framesEnabled === enabled) return;
    this.framesEnabled = enabled;
    if (enabled) this.requestFrame('lifecycle', false);
  }

  sendChannel(method, args) {
    this.channelCalls.push({ tUs: this.now, method, args: { ...args } });
    this.activity.handleChannel(method, args);
  }

  // Scenario helpers ---------------------------------------------------------
  coldStart({ startupFramesMs = [0, 16, 50, 150, 400, 800] } = {}) {
    const period = Math.round(1e6 / this.hz);
    const phase = this.jitterUs ? Math.round(this.rng() * period) : 0;
    this.framePhaseUs = Math.max(0, Math.min(period - 1, phase + this.jitter(500)));
    this.setLifecycle('resumed');
    this.activity.onResume();
    this.service.start();
    for (const ms of startupFramesMs) {
      const t = ms * 1000 + this.jitter(1000);
      this.scheduleAt(Math.max(0, t), () => this.requestFrame('startup', true));
    }
  }

  startContinuousFrames(fromMs, toMs, kind = 'scroll', activity = true) {
    this.at(fromMs, () => {
      const driver = {
        endUs: Math.round(toMs * 1000 + this.jitter(2000)),
        onFrame: (ts) => {
          if (this.nextVsyncAfter(ts) <= driver.endUs) this.requestFrame(kind, activity);
          else this.drivers.delete(driver);
        },
      };
      this.drivers.add(driver);
      this.requestFrame(kind, activity);
      this.scheduleAt(driver.endUs + 20000, () => this.drivers.delete(driver));
    });
  }

  frameAt(ms, kind = 'key', activity = true) {
    const t = ms * 1000 + this.jitter(500);
    this.scheduleAt(Math.max(0, t), () => this.requestFrame(kind, activity));
  }

  pulseFramesFromTo(fromMs, toMs, intervalMs, kind, activity) {
    for (let t = fromMs; t <= toMs; t += intervalMs) {
      const at = t * 1000 + this.jitter(1000);
      this.scheduleAt(Math.max(0, at), () => this.requestFrame(kind, activity));
    }
  }

  startCursorBlink(atMs, owner = 'frameworkCursor') {
    return this.at(atMs, () => {
      if (this.cursorBlinkTimer) return;
      this.cursorBlinkTimer = this.scheduleTimer(500 * 1000, () => {
        this.requestFrame('cursor', false);
      }, { owner, periodic: true, intervalUs: 500 * 1000 });
    });
  }

  stopCursorBlink(atMs) {
    this.at(atMs, () => {
      if (this.cursorBlinkTimer) {
        this.cursorBlinkTimer.cancel();
        this.cursorBlinkTimer = null;
      }
    });
  }

  mountThinking(atMs, { enabled = true, actualInView = true, mountFrameActivity = true } = {}) {
    this.at(atMs, () => {
      this.motion = new BunnyMotionModel(this, { enabled, actualInView });
      this.requestFrame('rebuild', mountFrameActivity);
    });
  }

  unmountThinking(atMs, { frameActivity = false } = {}) {
    this.at(atMs, () => {
      if (this.motion) {
        this.motion.disposeWidget();
        this.motion = null;
      }
      this.requestFrame('rebuild', frameActivity);
    });
  }

  thinkingScrollOut(atMs) {
    this.at(atMs, () => {
      if (!this.motion) return;
      this.motion.setActualInView(false);
      this.requestFrame('scroll', true);
    });
  }

  thinkingScrollIn(atMs) {
    this.at(atMs, () => {
      if (!this.motion) return;
      this.motion.setActualInView(true);
      this.requestFrame('scroll', true);
    });
  }

  thinkingSetAnimations(atMs, enabled) {
    this.at(atMs, () => {
      if (this.motion) this.motion.setAnimationsEnabled(enabled);
      this.requestFrame('rebuild', false);
    });
  }

  thinkingSetTicker(atMs, enabled) {
    this.at(atMs, () => {
      if (this.motion) this.motion.setTickerEnabled(enabled);
      this.requestFrame('rebuild', false);
    });
  }

  // Metrics ------------------------------------------------------------------
  highRefreshBetween(fromUs, toUs) {
    const timeline = this.activity.timeline;
    let high = false;
    let prevT = 0;
    let total = 0;
    for (const ev of timeline) {
      if (ev.tUs > fromUs && high) total += Math.max(0, Math.min(ev.tUs, toUs) - Math.max(prevT, fromUs));
      prevT = ev.tUs;
      high = ev.high;
      if (ev.tUs >= toUs) break;
    }
    if (high) total += Math.max(0, toUs - Math.max(prevT, fromUs));
    return Math.max(0, total) / 1000;
  }

  countFramesBetween(fromUs, toUs) {
    return this.frames.filter((f) => f.tUs >= fromUs && f.tUs <= toUs).length;
  }

  channelCounts() {
    const out = { setRefreshRateMode: 0, setFrameActiveTrue: 0, setFrameActiveFalse: 0 };
    for (const c of this.channelCalls) {
      if (c.method === 'setRefreshRateMode') out.setRefreshRateMode++;
      if (c.method === 'setFrameActive') {
        if (c.args.active === true) out.setFrameActiveTrue++;
        else if (c.args.active === false) out.setFrameActiveFalse++;
      }
    }
    return out;
  }

  timerSnapshot() {
    const byOwner = {};
    for (const [k, v] of Object.entries(this.timerStats.byOwner)) {
      byOwner[k] = {
        created: v.created,
        cancelled: v.cancelled,
        fired: v.fired,
        ticks: v.ticks,
        active: v.active,
        activeOneShot: v.activeOneShot,
        activePeriodic: v.activePeriodic,
        peakActive: v.peakActive,
      };
    }
    const appCreated = (byOwner.refreshRateIdle?.created || 0) + (byOwner.thinkingCycle?.created || 0);
    return {
      totalCreated: this.timerStats.created,
      totalCancelled: this.timerStats.cancelled,
      totalFired: this.timerStats.fired,
      totalTicks: this.timerStats.ticks,
      activeAtEnd: this.timerStats.active,
      activeOneShotAtEnd: this.timerStats.activeOneShot,
      activePeriodicAtEnd: this.timerStats.activePeriodic,
      peakActive: this.timerStats.peakActive,
      appTimersCreated: appCreated,
      appTimersActiveAtEnd: (byOwner.refreshRateIdle?.active || 0) + (byOwner.thinkingCycle?.active || 0),
      byOwner,
    };
  }

  summary(horizonMs) {
    const horizonUs = horizonMs * 1000;
    const highSessions = [];
    let inHigh = false;
    let start = 0;
    for (const ev of this.activity.timeline) {
      if (ev.high && !inHigh) {
        inHigh = true;
        start = ev.tUs;
      } else if (!ev.high && inHigh) {
        inHigh = false;
        highSessions.push({ startMs: start / 1000, endMs: ev.tUs / 1000, durationMs: (ev.tUs - start) / 1000 });
      }
    }
    if (inHigh) highSessions.push({ startMs: start / 1000, endMs: horizonMs, durationMs: (horizonUs - start) / 1000 });
    const framesByKind = {};
    for (const f of this.frames) {
      for (const k of f.kinds) framesByKind[k] = (framesByKind[k] || 0) + 1;
    }
    return {
      variant: this.variant,
      config: this.config,
      horizonMs,
      simulatedMs: this.now / 1000,
      highRefreshMs: this.highRefreshBetween(0, horizonUs),
      highRefreshSessions: highSessions,
      highRefreshSessionCount: highSessions.length,
      frames: this.frames.length,
      activityFrames: this.frames.filter((f) => f.activity).length,
      framesByKind,
      droppedFrameRequests: this.droppedFrameRequests,
      channelCalls: this.channelCalls.length,
      channelCounts: this.channelCounts(),
      channelLog: this.channelCalls.map((c) => ({ atMs: c.tUs / 1000, method: c.method, args: c.args })),
      native: {
        applyCalls: this.activity.applyCalls,
        applyNoops: this.activity.applyNoops,
        modeAttributeWrites: this.activity.writes.length,
        modeWriteLog: this.activity.writes.map((w) => ({ atMs: w.tUs / 1000, from: w.from, to: w.to, reason: w.reason, refreshMode: w.refreshMode, framesActive: w.framesActive })),
        preferredDisplayModeId: this.activity.preferredDisplayModeId,
        refreshMode: this.activity.refreshMode,
        framesActive: this.activity.framesActive,
        inForeground: this.activity.inForeground,
      },
      service: {
        mode: this.service.mode,
        active: this.service.active,
        started: this.service.started,
        idleArmed: !!(this.service.idle && this.service.idle.alive),
      },
      timers: this.timerSnapshot(),
      motion: this.motion ? { mounted: true, frames: this.motion.motionFrames, cyclesStarted: this.motion.motionCyclesStarted, stops: this.motion.motionStops, playing: this.motion.playing, running: this.motion.motionRunning, cycleTimersCreated: this.timerStats.byOwner.thinkingCycle?.created || 0 } : (this.motionStats || { mounted: false }),
      lifecycle: this.lifecycleState,
    };
  }
}

function deriveConfig(facts, variant, idleOverrideMs) {
  const f = facts?.flags || {};
  const c = facts?.constants || {};
  const source = {
    name: 'source',
    idleAfterMs: c.idleAfterMs ?? 700,
    motionDurationMs: c.motionDurationMs ?? 1200,
    motionCycleMs: c.motionCycleMs ?? 1320,
    trigger: f.persistentFrameCallback && !f.activityScopedHint ? 'persistent-frames' : 'activity-pulses',
    idleTimerStrategy: f.perFrameIdleTimer ? 'per-frame' : 'single-timestamp',
    resumeAction: f.resumeForcesFramesActive ? 'set-true' : f.resumeClearsFramesActive ? 'set-false' : 'none',
    initialFramesActive: f.defaultFramesActiveTrue ? true : false,
    modeSwitchResetsActive: !!f.modeSwitchResetsFramesActive,
    // Adapted for V14: Bunny starts interactionOnly; V14 setMode calls endInteraction().
    interactionOnly: !!f.interactionOnlyStart,
    setModeEndsInteraction: !!f.setModeEndsInteraction,
  };
  if (variant === 'source') return source;
  if (variant === 'baseline') {
    return {
      name: 'baseline',
      idleAfterMs: 700,
      motionDurationMs: 1200,
      motionCycleMs: 1320,
      trigger: 'persistent-frames',
      idleTimerStrategy: 'per-frame',
      resumeAction: 'set-true',
      initialFramesActive: true,
      modeSwitchResetsActive: false,
    };
  }
  if (variant === 'conservative') {
    return {
      name: 'conservative',
      idleAfterMs: 700,
      motionDurationMs: 1200,
      motionCycleMs: 1320,
      trigger: 'persistent-frames',
      idleTimerStrategy: 'single-timestamp',
      resumeAction: 'set-false',
      initialFramesActive: false,
      modeSwitchResetsActive: true,
    };
  }
  if (variant === 'activity-scoped') {
    return {
      name: 'activity-scoped',
      idleAfterMs: 700,
      motionDurationMs: 1200,
      motionCycleMs: 1320,
      trigger: 'activity-pulses',
      idleTimerStrategy: 'single-timestamp',
      resumeAction: 'set-false',
      initialFramesActive: false,
      modeSwitchResetsActive: true,
    };
  }
  if (variant === 'idle-450') {
    return {
      name: 'idle-450',
      idleAfterMs: 450,
      motionDurationMs: 1200,
      motionCycleMs: 1320,
      trigger: 'persistent-frames',
      idleTimerStrategy: 'single-timestamp',
      resumeAction: 'set-false',
      initialFramesActive: false,
      modeSwitchResetsActive: true,
    };
  }
  throw new Error('unknown variant ' + variant);
}

export class MainActivityModel {
  constructor(world) {
    this.world = world;
    this.refreshMode = 'auto';
    this.framesActive = world.config.initialFramesActive;
    this.inForeground = false;
    this.preferredDisplayModeId = 0;
    this.applyCalls = 0;
    this.applyNoops = 0;
    this.writes = [];
    this.timeline = [];
  }

  onResume() {
    this.inForeground = true;
    const action = this.world.config.resumeAction;
    if (action === 'set-true') this.framesActive = true;
    else if (action === 'set-false') this.framesActive = false;
    this.applyRefreshRate('onResume');
  }

  onPause() {
    this.inForeground = false;
    this.framesActive = false;
    this.applyRefreshRate('onPause');
  }

  handleChannel(method, args) {
    if (method === 'setRefreshRateMode') {
      const m = args.mode;
      if (m === 'auto' || m === 'max' || m === 'system') {
        this.refreshMode = m;
        if (m === 'auto' && this.world.config.modeSwitchResetsActive) this.framesActive = false;
      }
      this.applyRefreshRate('channel:setRefreshRateMode');
    } else if (method === 'setFrameActive') {
      if (typeof args.active === 'boolean') this.framesActive = args.active;
      this.applyRefreshRate('channel:setFrameActive');
    }
  }

  applyRefreshRate(reason) {
    this.applyCalls++;
    const fastest = this.world.fastestId;
    let target = 0;
    if (this.refreshMode === 'max') target = fastest;
    else if (this.refreshMode === 'system') target = 0;
    else target = this.framesActive ? fastest : 0;
    if (this.preferredDisplayModeId === target) {
      this.applyNoops++;
      return;
    }
    const from = this.preferredDisplayModeId;
    this.preferredDisplayModeId = target;
    const high = target === fastest;
    this.writes.push({
      tUs: this.world.now,
      from,
      to: target,
      reason,
      refreshMode: this.refreshMode,
      framesActive: this.framesActive,
    });
    this.timeline.push({ tUs: this.world.now, high });
  }
}

export class RefreshRateServiceModel {
  constructor(world) {
    this.world = world;
    this.mode = 'auto';
    this.active = false;
    this.started = false;
    this.idle = null;
    this.lastFrameUs = null;
    this.framesSeen = 0;
    this.noteActivityCalls = 0;
  }

  start() {
    if (this.started) return;
    this.started = true;
    if (this.world.config.trigger === 'persistent-frames') {
      // Production path: FLUTTER_TEST is not set, so _testing is false.
      this.world.persistentCallbacks.push((ts) => this.onFrame(ts));
    }
    this.sendMode();
  }

  setMode(mode) {
    if (this.mode === mode) return;
    if (this.world.config.setModeEndsInteraction) {
      // V14 RefreshRateService.setMode -> endInteraction() -> _release() -> setFrameActive(false).
      if (this.idle && this.idle.alive) {
        this.idle.cancel();
        this.idle = null;
      }
      if (this.active) {
        this.active = false;
        this.sendActive(false);
      }
    }
    this.mode = mode;
    if (!this.world.config.setModeEndsInteraction) {
      if (this.idle && this.idle.alive) {
        this.idle.cancel();
        this.idle = null;
      }
      if (mode !== 'auto') this.active = false;
    }
    this.sendMode();
  }

  sendMode() {
    this.world.sendChannel('setRefreshRateMode', { mode: this.mode });
  }

  sendActive(active) {
    this.world.sendChannel('setFrameActive', { active });
  }

  onFrame(ts) {
    if (this.mode !== 'auto') return;
    this.framesSeen++;
    if (this.world.config.idleTimerStrategy === 'per-frame') {
      if (this.idle && this.idle.alive) this.idle.cancel();
      this.idle = this.world.scheduleTimer(this.world.idleAfterUs, () => this.release(), { owner: 'refreshRateIdle' });
    } else {
      this.lastFrameUs = this.world.now;
      if (!this.idle || !this.idle.alive) {
        this.idle = this.world.scheduleTimer(this.world.idleAfterUs, () => this.onIdleTimer(), { owner: 'refreshRateIdle' });
      }
    }
    if (this.active) return;
    this.active = true;
    this.sendActive(true);
  }

  noteActivity(ts) {
    if (this.mode !== 'auto') return;
    this.noteActivityCalls++;
    this.lastFrameUs = this.world.now;
    if (!this.idle || !this.idle.alive) {
      this.idle = this.world.scheduleTimer(this.world.idleAfterUs, () => this.onIdleTimer(), { owner: 'refreshRateIdle' });
    }
    if (this.active) return;
    this.active = true;
    this.sendActive(true);
  }

  onIdleTimer() {
    this.idle = null;
    if (this.mode !== 'auto') return;
    const elapsed = this.world.now - (this.lastFrameUs ?? this.world.now);
    if (elapsed < this.world.idleAfterUs) {
      this.idle = this.world.scheduleTimer(this.world.idleAfterUs - elapsed, () => this.onIdleTimer(), { owner: 'refreshRateIdle' });
      return;
    }
    this.release();
  }

  release() {
    if (!this.active) return;
    this.active = false;
    this.sendActive(false);
  }
}

export class BunnyMotionModel {
  constructor(world, { enabled = true, actualInView = true } = {}) {
    this.world = world;
    this.mounted = true;
    this.active = true;
    this.tickerEnabled = true;
    this.animationsEnabled = enabled;
    this.routeCurrent = true;
    this.actualInView = actualInView;
    this.inView = true; // mixin resets _inView=true when a new ScrollPosition is attached
    this.positionAttached = false;
    this.queued = false;
    this.playing = false;
    this.cycle = null;
    this.motionRunning = false;
    this.motionStartUs = 0;
    this.motionFrames = 0;
    this.motionCyclesStarted = 0;
    this.motionStops = 0;
    this.lastMotionFrameUs = null;
    this.stats = { mounted: true, frames: 0, cyclesStarted: 0, stops: 0, cycleTimersCreated: 0 };
    world.motion = this;
    world.addLifecycleObserver((state) => this.onLifecycle(state));
    this.didChangeDependencies();
  }

  get enabled() {
    return this.tickerEnabled && this.animationsEnabled && this.routeCurrent;
  }

  didChangeDependencies() {
    const wasAttached = this.positionAttached;
    const nowAttached = this.enabled;
    this.positionAttached = nowAttached;
    if (nowAttached && !wasAttached) this.inView = true;
    this.checkAfterLayout();
    this.sync();
  }

  setAnimationsEnabled(enabled) {
    this.animationsEnabled = enabled;
    this.didChangeDependencies();
  }

  setTickerEnabled(enabled) {
    this.tickerEnabled = enabled;
    this.didChangeDependencies();
  }

  setRouteCurrent(current) {
    this.routeCurrent = current;
    this.didChangeDependencies();
  }

  setActualInView(inView) {
    this.actualInView = inView;
    this.checkAfterLayout();
  }

  onLifecycle(state) {
    this.sync();
    if (state === 'resumed') this.checkAfterLayout();
  }

  checkAfterLayout() {
    if (this.queued || !this.positionAttached || !this.active) return;
    this.queued = true;
    this.world.addPostFrameCallback(() => {
      this.queued = false;
      if (!this.mounted || !this.active || !this.positionAttached) return;
      this.inView = this.actualInView;
      this.sync();
    });
  }

  sync() {
    const state = this.world.lifecycleState;
    const play = this.active && this.enabled && this.inView && (state === null || state === 'resumed');
    if (play === this.playing) return;
    this.playing = play;
    this.motionChanged(play);
  }

  motionChanged(playing) {
    if (!playing) {
      if (this.cycle) {
        this.cycle.cancel();
        this.cycle = null;
      }
      if (this.motionRunning) {
        this.motionRunning = false;
        this.motionStops++;
      }
    } else if (!this.cycle) {
      this.forwardFromZero();
      this.cycle = this.makeCycleTimer();
    }
  }

  makeCycleTimer() {
    // Build a periodic timer whose first fire is at +motionCycleUs (matches Dart Timer.periodic).
    const world = this.world;
    const owner = 'thinkingCycle';
    const rec = {
      alive: true,
      owner,
      periodic: true,
      intervalUs: world.motionCycleUs,
      createdAtUs: world.now,
      dueUs: world.now + world.motionCycleUs,
      fires: 0,
      cancel: () => world.cancelTimer(rec),
    };
    world._timerCreated(rec);
    const tick = () => {
      if (!rec.alive) return;
      rec.fires++;
      bump(world.timerStats, owner, 'ticks');
      rec.dueUs += rec.intervalUs;
      world.scheduleAt(rec.dueUs, tick);
      if (rec.alive) this.forwardFromZero();
    };
    world.scheduleAt(rec.dueUs, tick);
    return rec;
  }

  forwardFromZero() {
    this.motionRunning = true;
    this.motionStartUs = this.world.now;
    this.motionCyclesStarted++;
    this.world.requestFrame('motion', false);
  }

  onFrame(ts) {
    if (!this.motionRunning) return;
    this.motionFrames++;
    this.lastMotionFrameUs = ts;
    if (ts - this.motionStartUs >= this.world.motionDurationUs) {
      this.motionRunning = false;
    } else {
      this.world.requestFrame('motion', false);
    }
  }

  disposeWidget() {
    if (!this.mounted) return;
    this.mounted = false;
    this.active = false;
    if (this.cycle) {
      this.cycle.cancel();
      this.cycle = null;
    }
    if (this.motionRunning) {
      this.motionRunning = false;
      this.motionStops++;
    }
    if (this.world.motion === this) this.world.motion = null;
    this.stats = {
      mounted: true,
      disposed: true,
      frames: this.motionFrames,
      cyclesStarted: this.motionCyclesStarted,
      stops: this.motionStops,
      cycleTimersCreated: this.world.timerStats.byOwner.thinkingCycle?.created || 0,
    };
    this.world.motionStats = this.stats;
  }
}

function bumpedTicks(world, owner) {
  bump(world.timerStats, owner, 'ticks');
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
