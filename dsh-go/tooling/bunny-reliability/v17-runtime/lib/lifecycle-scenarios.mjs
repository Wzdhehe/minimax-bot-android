// SPDX-License-Identifier: AGPL-3.0-only
// Phase 2 state-machine scenarios for browser and Ubuntu resource ownership.
// No Android runtime is available on the host; models mirror Kotlin/Java
// sources with line anchors in PHASE2.md and are labelled as Node state machines.
import fs from 'node:fs';
import path from 'node:path';
import { VirtualClock } from './runtime-model.mjs';
import { elapsedMs, nowNs } from './stats.mjs';

export const LIFE_T0 = 1_800_000_000_000n;

// ---------------- Browser model (BunnyBrowser.kt + BrowserLease.kt + BrowserQueue.kt) ----------------
export class BrowserLeaseModel {
  constructor(clock) { this.clock = clock; this.grant = null; this.owner = null; this.token = null; this.manual = false; this.generation = 0; this.scope = null; this.origin = null; this.needsInspect = false; this.used = new Set(); }
  matches(task, lease) { return this.owner === task && this.token === lease; }
  occupied(task) { return (this.owner != null && this.owner !== task) || (this.grant?.until ?? -1) > Number(this.clock.now); }
  approve(task, id, question) { this.grant = { task, id, question, until: Number(this.clock.now) + 30000 }; }
  revoke(id) { if (this.grant?.id === id) this.grant = null; }
  release(task, lease, terminal = false) {
    const pending = this.grant;
    if (terminal && pending?.task === task) {
      const expected = pending.request?.token ?? this.token;
      if (expected == null || expected === lease) this.grant = null;
    }
    if (!this.matches(task, lease) || (this.manual && !terminal)) return false;
    this.clear();
    return true;
  }
  claimNavigate(task, lease, host) {
    if (this.manual) throw Error('user_control');
    if (!(this.owner === task || (this.owner == null))) throw Error('not_owner');
    if (this.owner != null && this.token !== lease) throw Error('not_owner');
    this.origin = host; this.token = lease; this.owner = task; this.generation++;
    return this.generation;
  }
  controls(ticket) { return !this.manual && this.owner != null && this.generation === ticket; }
  handoff(toUser) {
    if (this.owner == null || this.manual === toUser) throw Error('invalid_handoff');
    this.needsInspect = true; this.manual = toUser; this.invalidate();
  }
  invalidate() { this.generation++; this.grant = null; }
  clear() { this.invalidate(); this.scope = null; this.origin = null; this.owner = null; this.token = null; this.manual = false; this.needsInspect = false; }
}

export class BrowserQueueModel {
  constructor(clock) { this.clock = clock; this.requests = new Map(); }
  add(task, token, turn, id, question, mode, ttl) {
    if (this.requests.size >= 32 || [...this.requests.values()].some((r) => r.task === task) || this.requests.has(id)) throw Error('queue_invalid');
    this.requests.set(id, { task, token, turn, id, question, mode, until: Number(this.clock.now) + ttl });
  }
  removeByTaskToken(task, token) {
    const hit = [...this.requests.values()].find((r) => r.task === task && r.token === token);
    if (!hit) return null; this.requests.delete(hit.id); return hit;
  }
  remove(id) { this.requests.delete(id); }
  head(owner) { return [...this.requests.values()].find((r) => r.until > Number(this.clock.now) && (owner == null || r.task === owner)) || null; }
  set() { return [...this.requests.keys()]; }
}

export class BrowserRuntimeModel {
  constructor(clock) {
    this.clock = clock; this.lease = new BrowserLeaseModel(clock); this.queue = new BrowserQueueModel(clock);
    this.page = null; this.activity = true; this.expireEvent = null; this.slots = [];
    this.nodeRecords = new Map(); this.realm = 1; this.events = []; this.notifications = 0; this.instance = 0;
    this.detachExpiryScheduled = 0; this.expiryFired = 0;
  }
  log(name, data = {}) { this.events.push({ t: Number(this.clock.now) - Number(LIFE_T0), name, ...data }); }
  newToken(task) { this.instance++; return `token-${this.instance}`; }
  openForTask(task, lease, host = 'example.test') {
    this.nodeRecords.set(task, { lease, realm: this.realm });
    this.lease.approve(task, 'perm_abcdef12', `Browser · ${host}`);
    this.lease.claimNavigate(task, lease, host);
    this.slots = [{ task }];
    this.page = { task, host, alive: true, paused: false, hidden: false, manual: false, frameCleared: false, approvedPageCleared: false, url: `https://${host}/` };
    this.log('page_open', { task, lease });
    return { task, lease, page: this.page };
  }
  handoff(task, toUser) {
    if (!this.page || this.page.task !== task) throw Error('no_page');
    this.lease.handoff(toUser);
    this.page.manual = toUser; this.page.paused = false;
    this.log('handoff', { task, toUser });
  }
  refreshBrowserState(task) {
    const record = this.nodeRecords.get(task);
    if (!record) return { browser: false, browserVision: false };
    if (this.page && this.page.alive && this.page.task === task) {
      if (this.page.manual) return { browser: false, browserVision: false, recordRetained: true };
      return { browser: true, browserVision: true, activeLease: true, manual: false };
    }
    return { browser: false, browserVision: false, recordRetained: true };
  }
  closeCommand(task, lease) {
    if (this.lease.owner == null) {
      const removed = this.queue.removeByTaskToken(task, lease);
      if (removed) this.lease.revoke(removed.id);
      return { ok: true, alreadyClosed: true };
    }
    if (this.lease.manual) return { ok: false, error: 'user_control' };
    if (!this.lease.matches(task, lease)) return { ok: false, error: 'not_owner' };
    this.closePage('user_close');
    this.nodeRecords.delete(task);
    return { ok: true, closed: true };
  }
  releaseCommandFromNode(task) {
    const record = this.nodeRecords.get(task);
    if (!record) return { sent: false };
    this.nodeRecords.delete(task);
    const token = record.lease;
    this.queue.removeByTaskToken(task, token);
    const released = this.lease.release(task, token, true);
    if (released) this.closePage('terminal_release');
    this.log('release_command', { task, token, released, manualBefore: undefined });
    return { sent: true, ok: true, released, closed: released };
  }
  mount(slotTasks) {
    const owner = this.lease.owner;
    const present = owner != null && slotTasks.includes(owner);
    if (!present) {
      if (this.page) {
        this.page.hidden = true; this.page.frameCleared = true; this.page.approvedPageCleared = true;
        this.page.mounted = false;
      }
      this.log('mount_hide', { pageAlive: Boolean(this.page?.alive) });
      return { mounted: false, pageAlive: Boolean(this.page?.alive) };
    }
    if (this.page) this.page.mounted = true;
    return { mounted: true, pageAlive: Boolean(this.page?.alive) };
  }
  attach() {
    if (this.expireEvent) { this.expireEvent.cancelled = true; this.expireEvent = null; }
    this.activity = true;
    if (this.page) this.page.paused = false;
    this.log('attach', { pageAlive: Boolean(this.page?.alive) });
  }
  detach({ finishing = false, configChange = false } = {}) {
    if (finishing || configChange) { this.reset('detach_finishing'); return { reset: true, pageAlive: false }; }
    this.activity = false;
    if (this.page) {
      this.lease.invalidate();
      this.page.paused = true;
      const delay = 120000;
      this.detachExpiryScheduled++;
      const event = this.clock.schedule(this.clock.now + BigInt(delay), () => {
        if (!this.activity && this.page) { this.expiryFired++; this.closePage('expire_background'); }
      });
      this.expireEvent = event;
    }
    this.log('detach', { pageAlive: Boolean(this.page?.alive), scheduledAt: Number(this.clock.now) - Number(LIFE_T0) + 120000 });
    return { reset: false, pageAlive: Boolean(this.page?.alive), paused: Boolean(this.page?.paused) };
  }
  closePage(why) {
    if (!this.page) return;
    const owner = this.lease.owner;
    if (owner != null) { const h = this.queue.head(owner); if (h) this.queue.remove(h.id); }
    this.lease.clear();
    this.page.alive = false; this.page.destroyed = true; this.page.destroyReason = why;
    this.page = null;
    this.log('page_destroyed', { why });
  }
  reset(why) {
    if (this.expireEvent) { this.expireEvent.cancelled = true; this.expireEvent = null; }
    if (this.page) { this.closePage(why); }
    else { const owner = this.lease.owner; if (owner != null) { const h = this.queue.head(owner); if (h) this.queue.remove(h.id); } this.lease.clear(); }
    this.slots = [];
  }
  retire() { this.reset('retire'); }
  processDestroy() {
    if (this.page) { this.page.alive = false; this.page.destroyed = true; this.page.destroyReason = 'process_destroy'; this.page = null; }
    this.lease.clear(); this.queue.requests.clear(); this.nodeRecords.clear(); this.slots = [];
    this.activity = true; this.realm++;
    this.log('process_destroy');
  }
  state() {
    return {
      pageAlive: Boolean(this.page?.alive), pageTask: this.page?.task ?? null, hidden: Boolean(this.page?.hidden),
      paused: Boolean(this.page?.paused), pageManual: Boolean(this.page?.manual),
      leaseOwner: this.lease.owner, leaseManual: this.lease.manual, generation: this.lease.generation,
      queue: this.queue.set(), nodeRecords: [...this.nodeRecords.keys()], realm: this.realm,
      detached: !this.activity, slots: this.slots.map((s) => s.task),
    };
  }
}

// ---------------- Ubuntu model (UbuntuHost.java + TaskBroker.java + WorkerClient.java + Node admission) ----------------
const UUID_RE = /^[0-9a-f-]{36}$/;
const STAGE_MAX_FILES = 32;
const STAGE_MAX_BYTES = 64 * 1024 * 1024;
const STAGE_TTL = 10 * 60 * 1000;
const IDLE = 45000, PRESSURE = 30000, TRANSFER = 120000, APPROVAL = 60000;

class DiskArea {
  constructor(root) { this.root = root; }
  ensure(rel) { fs.mkdirSync(path.join(this.root, rel), { recursive: true }); }
  write(rel, bytes = 0) { const p = path.join(this.root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(Math.min(bytes, 1024))); }
  remove(rel) { try { fs.rmSync(path.join(this.root, rel), { recursive: true, force: true }); } catch {} }
  exists(rel) { return fs.existsSync(path.join(this.root, rel)); }
  entries(rel) { try { return fs.readdirSync(path.join(this.root, rel)); } catch { return []; } }
  counts() {
    let files = 0, bytes = 0; const parts = [];
    const walk = (dir, prefix = '') => {
      let rows = [];
      try { rows = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const row of rows) {
        const rel = prefix ? `${prefix}/${row.name}` : row.name;
        if (row.isDirectory()) walk(path.join(dir, row.name), rel);
        else { files++; const sz = fs.statSync(path.join(dir, row.name)).size; bytes += sz; parts.push(`${rel}:${sz}`); }
      }
    };
    walk(this.root); parts.sort();
    return { files, bytes, parts };
  }
}

export class UbuntuWorld {
  constructor(clock, rootDir) {
    this.clock = clock; this.dir = rootDir; this.disk = new DiskArea(path.join(rootDir, 'ubuntu-v2'));
    fs.rmSync(rootDir, { recursive: true, force: true }); fs.mkdirSync(rootDir, { recursive: true });
    this.broker = null; this.active = null; this.seq = 0; this.pids = 0; this.guestsAlive = new Set();
    this.bundleChecks = 0; this.bundleCached = false; this.brokerCreated = 0; this.workerClients = 0; this.guestsSpawned = 0;
    this.events = []; this.notifications = 0; this.pressure = false; this.sessions = new Map(); this.waiting = new Map();
    this.expiryEvent = null; this.expiryGeneration = 0; this.leaseConflicts = 0; this.statusProbes = 0; this.stagingExpired = 0;
    this.jobsRecovered = 0; this.unpacksRecovered = 0; this.maxConcurrentGuests = 0; this.maxActiveSlots = 0;
  }
  log(name, data = {}) { this.events.push({ t: Number(this.clock.now) - Number(LIFE_T0), name, ...data }); }
  checkBundle() { if (!this.bundleCached) { this.bundleChecks++; this.bundleCached = true; } }
  snap() { return { files: this.disk.counts(), guestsAlive: [...this.guestsAlive].sort(), pids: this.pids, broker: Boolean(this.broker), active: this.active ? this.active.task : null, activeLease: this.active?.key ?? null }; }
  // UbuntuHost.broker + TaskBroker constructor.
  ensureBroker() {
    if (this.broker) return this.broker;
    this.checkBundle();
    this.brokerCreated++;
    this.disk.ensure('transfer');
    for (const name of this.disk.entries('transfer')) {
      if (/^[0-9a-f-]{36}\.(in|out)$/.test(name)) this.disk.remove(`transfer/${name}`);
    }
    this.broker = { watchdog: true, closed: false };
    this.log('broker_created');
    return this.broker;
  }
  nextId() { this.seq++; return String(this.seq).padStart(6, '0'); }
  nextUuid() { this.seq++; return '00000000-0000-0000-0000-' + String(this.seq).padStart(12, '0'); }
  transferring(s) { return !s.digest || (s.resultId != null && s.lastBlock == null); }
  awaiting(s) { return s.approval != null; }
  // TaskBroker.nextCheck + armExpiry.
  armExpiry(slot) {
    this.expiryGeneration++; const gen = this.expiryGeneration;
    if (this.expiryEvent) this.expiryEvent.cancelled = true;
    const time = Number(this.clock.now);
    let due;
    if (this.awaiting(slot)) due = slot.expires;
    else {
      const transfer = this.transferring(slot);
      due = slot.used + (transfer ? TRANSFER : IDLE);
      if (!transfer && slot.guest != null && time < slot.used + PRESSURE) due = slot.used + PRESSURE;
      if (slot.lastBlock != null) due = Math.min(due, slot.replayUntil);
    }
    this.expiryEvent = this.clock.schedule(BigInt(due), () => {
      if (gen !== this.expiryGeneration) return;
      this.expire();
      if (this.active === slot && !slot.running) this.armExpiry(slot);
    });
  }
  expire() {
    const s = this.active; if (!s || s.running) return;
    const time = Number(this.clock.now);
    if (s.lastBlock != null && time >= s.replayUntil) { s.lastBlock = null; s.lastResult = null; s.resultId = null; }
    const idle = time - s.used, transfer = this.transferring(s), awaiting = this.awaiting(s);
    if (awaiting ? time >= s.expires : idle >= (transfer ? TRANSFER : IDLE)) { this.retire(s, 'expired'); return; }
    if (s.guest != null && this.pressureEvictable(idle, transfer, awaiting) && this.pressure) this.retire(s, 'expired');
  }
  pressureEvictable(idle, transferring, awaiting) { return idle >= PRESSURE && !transferring && !awaiting; }
  retire(slot, why) {
    if (this.active !== slot) return;
    slot.stopped = why;
    if (slot.guest) { this.guestsAlive.delete(slot.guest.pid); slot.guest.closed = true; slot.guest = null; }
    for (const part of slot.parts) this.disk.remove(`transfer/${part.file}`);
    if (slot.output) this.disk.remove(`transfer/${slot.output}`);
    if (slot.jobDir) this.disk.remove(`jobs/${slot.jobDir}`);
    if (!slot.running) this.active = null;
    if (this.expiryEvent) { this.expiryEvent.cancelled = true; this.expiryEvent = null; }
    this.log('slot_retired', { task: slot.task, why, lease: slot.key });
  }
  // WorkerClient constructor + begin at first run in slot.
  ensureWorker(slot) {
    if (slot.guest) return;
    this.workerClients++;
    this.disk.ensure('cache'); this.disk.ensure('jobs');
    for (const name of this.disk.entries('cache')) {
      if (/^unpack-[0-9]+\.part$/.test(name)) { this.disk.remove(`cache/${name}`); this.unpacksRecovered++; }
    }
    // JobDirectory.recover: normal stale job dirs contain .lease/initrd only.
    for (const name of this.disk.entries('jobs')) {
      const jobPath = path.join(this.disk.root, 'jobs', name);
      if (!fs.statSync(jobPath).isDirectory()) continue;
      const rows = fs.readdirSync(jobPath);
      if (rows.every((r) => r === '.lease' || r === 'initrd')) { fs.rmSync(jobPath, { recursive: true, force: true }); this.jobsRecovered++; }
    }
    if (!this.disk.exists('cache/' + 'a'.repeat(64))) this.disk.write('cache/' + 'a'.repeat(64), 4096);
    const jobId = 'job-' + this.nextId();
    this.disk.write(`jobs/${jobId}/.lease`, 0); this.disk.write(`jobs/${jobId}/initrd`, 0);
    slot.jobDir = jobId;
    this.guestsSpawned++; slot.pid = ++this.pids; slot.guest = { pid: slot.pid, closed: false };
    this.guestsAlive.add(slot.pid);
    this.maxConcurrentGuests = Math.max(this.maxConcurrentGuests, this.guestsAlive.size);
    // Installing inputs into guest consumes host staging input files.
    for (const part of slot.parts) { if (part.written) this.disk.remove(`transfer/${part.file}`); }
    this.log('worker_guest_spawned', { task: slot.task, pid: slot.pid });
  }
  hostCommand(op, body = {}) {
    // UbuntuHost.command: status/capability use probe=true (never construct TaskBroker).
    if (op !== 'open') {
      this.checkBundle();
      if (!this.broker) {
        this.statusProbes++;
        return { ubuntu: true, ok: true, available: true, occupied: false, lease: '', inputs: 0 };
      }
    }
    if (op === 'open') {
      this.ensureBroker();
      this.expire();
      if (this.active) throw Error('busy');
      if (this.pressure) throw Error('memory_pressure');
      const task = body.session; const inputs = body.inputs || [];
      if (inputs.length > 16) throw Error('input_budget');
      const total = inputs.reduce((a, x) => a + Number(x.size || 0), 0);
      if (total > 192 * 1024 * 1024) throw Error('input_budget');
      const key = this.nextUuid();
      const parts = inputs.map((x) => ({ alias: x.alias, title: x.title || x.alias, size: Number(x.size || 0), file: this.nextUuid() + '.in', written: false }));
      const slot = { task, key, inputs: [...inputs], parts, output: key + '.out', size: total, used: Number(this.clock.now), state: 'open', digest: null, approval: null, expires: 0, running: false, resultId: null, lastBlock: null, guest: null, installed: 0, jobDir: null, pid: null };
      this.active = slot; this.maxActiveSlots = Math.max(this.maxActiveSlots, 1);
      this.armExpiry(slot); this.log('slot_open', { task, lease: key, inputs: parts.length });
      return { ubuntu: true, ok: true, lease: key, inputs: parts.length };
    }
    if (!this.broker) throw Error('workspace_lost');
    this.expire();
    const s = this.active;
    if (op === 'status') {
      this.statusProbes++;
      if (!s) return { ubuntu: true, ok: true, available: true, occupied: false, lease: '', inputs: 0 };
      return { ubuntu: true, ok: true, available: true, occupied: s.task !== body.session, lease: s.task === body.session ? s.key : '', inputs: s.task === body.session ? s.parts.length : 0 };
    }
    if (!s || s.task !== body.session || s.key !== body.lease || s.stopped != null) throw Error('workspace_lost');
    if (op === 'release') { this.retire(s, 'cancelled'); return { ubuntu: true, ok: true }; }
    if (s.running) throw Error('busy');
    if (op === 'append') {
      if (s.digest != null || (s.offset ?? 0) !== (body.offset ?? 0)) throw Error('input_fixed');
      const part = s.parts[s.nextPart ?? 0]; if (!part) throw Error('input_limit');
      const raw = part.size;
      if (raw > 65536) throw Error('input_limit');
      this.disk.write(`transfer/${part.file}`, raw); part.written = true;
      s.nextPart = (s.nextPart ?? 0) + 1;
      s.offset = (s.offset || 0) + raw; s.used = Number(this.clock.now);
      return { ubuntu: true, ok: true, offset: s.offset };
    }
    if (op === 'plan') {
      if (s.size !== (s.offset ?? 0)) throw Error('short_input');
      s.approval = body.approval; s.policy = body.mode || 'default'; s.digest = 'digest-' + this.nextId();
      s.used = Number(this.clock.now); s.expires = s.used + APPROVAL; s.proof = 'proof-' + this.nextId();
      this.armExpiry(s);
      return { ubuntu: true, ok: true };
    }
    if (op === 'take') {
      if (s.resultId == null || s.resultId !== body.approval) throw Error('no_output');
      if (s.lastBlock != null) return { ubuntu: true, ok: true, data: s.lastBlock };
      this.disk.remove(`transfer/${s.output}`); s.lastBlock = 'block'; s.replayUntil = Number(this.clock.now) + 15000;
      s.used = Number(this.clock.now);
      this.armExpiry(s);
      return { ubuntu: true, ok: true, data: 'block' };
    }
    if (op === 'run') {
      if (s.approval == null || s.approval !== body.approval) throw Error('approval_expired');
      const id = s.approval;
      s.running = true; s.approval = null; s.expires = 0;
      this.ensureWorker(s);
      for (const part of s.parts) if (part.written) this.disk.remove(`transfer/${part.file}`);
      this.disk.write(`transfer/${s.output}`, 128);
      s.resultId = id; s.lastBlock = null; s.running = false; s.used = Number(this.clock.now); s.installed = s.parts.length;
      s.state = 'done';
      if (this.active === s) this.armExpiry(s);
      this.log('slot_run_done', { task: s.task, pid: s.pid, outputBytes: 128 });
      return { ubuntu: true, ok: true, bytes: 128 };
    }
    throw Error('unknown_operation');
  }
  clearCache() {
    this.expire();
    if (this.active) throw Error('busy');
    if (!this.disk.exists('cache')) return { cleared: 0 };
    let cleared = 0;
    for (const name of this.disk.entries('cache')) {
      if (/^[a-f0-9]{64}$|^unpack-[0-9]+\.part$/.test(name)) { this.disk.remove(`cache/${name}`); cleared++; }
    }
    this.log('cache_cleared', { cleared }); return { cleared };
  }
  shutdownHost() {
    if (this.broker) { if (this.active) this.retire(this.active, 'shutdown'); }
    this.broker = null; this.log('host_shutdown');
  }
  nextSessionId() { return 'sess-' + this.nextId(); }
  stageInput(sessionId, alias, size) {
    const s = this.sessions.get(sessionId); if (!s) throw Error('session_missing');
    this.expireStaging();
    if (s.entries.length >= STAGE_MAX_FILES) throw Error('too_many_files');
    if (s.entriesBytes + size > STAGE_MAX_BYTES) throw Error('staging_too_large');
    s.entries.push({ alias, size, expiresAt: Number(this.clock.now) + STAGE_TTL }); s.entriesBytes += size;
    return s.entries.length;
  }
  expireStaging() {
    const time = Number(this.clock.now);
    for (const s of this.sessions.values()) {
      const kept = s.entries.filter((e) => e.expiresAt > time);
      this.stagingExpired += s.entries.length - kept.length;
      s.entries = kept; s.entriesBytes = kept.reduce((a, e) => a + e.size, 0);
    }
  }
  createSession(sessionId) {
    const s = { id: sessionId, lease: null, task: null, entries: [], entriesBytes: 0, waiting: null, aborted: false, statusProbes: 0, retries: 0, openAttempts: 0 };
    this.sessions.set(sessionId, s); return s;
  }
  // Node createUbuntuSessions connect: status probe then admission retry every 500ms.
  connect(sessionId, task, { immediate = true } = {}) {
    const s = this.sessions.get(sessionId); if (!s) throw Error('session_missing');
    s.task = task;
    this.tryAdmit(s, immediate);
  }
  tryAdmit(s, immediate) {
    if (s.aborted || s.lease) return;
    const now = Number(this.clock.now);
    if (s.waiting && now >= s.waiting.deadline) {
      this.log('admission_timeout', { session: s.id }); s.waiting = null; return;
    }
    // Node admission(): send('open') in queue order; busy/memory_pressure retry every 500ms.
    s.openAttempts++;
    try {
      const open = this.hostCommand('open', { session: s.task, inputs: s.entries.map((e) => ({ alias: e.alias, size: e.size, title: e.alias })) });
      s.lease = open.lease; s.waiting = null; this.waiting.delete(s.id);
      this.log('session_admitted', { session: s.id, task: s.task, lease: s.lease, retries: s.retries });
    } catch (e) {
      if (e.message === 'busy' || e.message === 'memory_pressure') {
        if (!s.waiting && this.waiting.size >= 8) { this.log('admission_rejected', { session: s.id, reason: 'queue_full' }); return; }
        s.retries++; this.scheduleRetry(s);
      } else {
        this.log('admission_failed', { session: s.id, error: e.message });
      }
    }
  }
  scheduleRetry(s) {
    if (!s.waiting) {
      s.waiting = { deadline: Number(this.clock.now) + 60000 };
      this.waiting.set(s.id, s.waiting);
    }
    this.clock.schedule(this.clock.now + 500n, () => { this.tryAdmit(s, false); });
  }
  appendFirstInput(sessionId, data = 'sample-input') {
    const s = this.sessions.get(sessionId);
    if (!s?.lease) throw Error('no_lease');
    const slot = this.active;
    if (!slot.parts.length) return { ubuntu: true, ok: true, offset: 0 };
    const offset = slot.offset || 0;
    return this.hostCommand('append', { session: s.task, lease: s.lease, offset, data });
  }
  planRun(sessionId, approval = 'perm_abcdef12') {
    const s = this.sessions.get(sessionId); if (!s?.lease) throw Error('no_lease');
    const slot = this.active;
    this.hostCommand('plan', { session: s.task, lease: s.lease, approval, mode: 'default' });
    const res = this.hostCommand('run', { session: s.task, lease: s.lease, approval });
    return res;
  }
  takeOutput(sessionId, approval = 'perm_abcdef12') {
    const s = this.sessions.get(sessionId); if (!s?.lease) throw Error('no_lease');
    return this.hostCommand('take', { session: s.task, lease: s.lease, approval });
  }
  cancelSession(sessionId) {
    const s = this.sessions.get(sessionId); if (!s) return;
    s.aborted = true; s.waiting = null; this.waiting.delete(sessionId);
    const staged = s.entries.length; s.entries = []; s.entriesBytes = 0;
    this.sessions.delete(sessionId);
    this.log('session_cancelled', { session: sessionId, stagedCleared: staged });
  }
  releaseSession(sessionId) {
    const s = this.sessions.get(sessionId); if (!s) return { released: false };
    const staged = s.entries.length; s.entries = []; s.entriesBytes = 0;
    this.waiting.delete(sessionId); s.waiting = null;
    let hostResult = null;
    if (s.lease) {
      try { hostResult = this.hostCommand('release', { session: s.task, lease: s.lease }); }
      catch (e) { hostResult = { ok: false, error: e.message }; }
    }
    this.sessions.delete(sessionId);
    this.log('session_released', { session: sessionId, stagedCleared: staged, hostResult });
    return { released: true, hostResult, stagedCleared: staged };
  }
  killProcess() {
    for (const pid of [...this.guestsAlive]) this.guestsAlive.delete(pid);
    if (this.active) { this.active.guest = null; }
    this.broker = null; this.active = null; this.sessions.clear(); this.waiting.clear();
    if (this.expiryEvent) { this.expiryEvent.cancelled = true; this.expiryEvent = null; }
    this.log('process_killed');
  }
}

// ---------------- Scenarios ----------------
async function runBrowserScenario(name, clock, extra = {}) {
  const m = new BrowserRuntimeModel(clock);
  const checks = []; const findings = []; const steps = {};
  const assert = (n, ok, detail) => checks.push({ name: n, ok: Boolean(ok), ...(detail ? { detail } : {}) });
  if (name === 'browser_auto') {
    const token = m.newToken('task-a');
    const opened = m.openForTask('task-a', token);
    steps.opened = m.state();
    assert('page-owned-by-task-a', m.lease.owner === 'task-a' && m.page?.alive === true);
    const end = m.releaseCommandFromNode('task-a');
    const st = m.state();
    steps.released = { end, state: st };
    assert('task-end-closes-auto-page', end.sent && end.released && !st.pageAlive && st.leaseOwner === null);
    assert('no-record-left', st.nodeRecords.length === 0 && st.queue.length === 0);
  } else if (name === 'browser_manual_handoff_close') {
    const token = m.newToken('task-a');
    m.openForTask('task-a', token);
    m.handoff('task-a', true);
    steps.handedOff = m.state();
    assert('manual-flag-visible', m.lease.manual === true && m.page.manual === true);
    const refresh = m.refreshBrowserState('task-a');
    steps.refresh = refresh;
    assert('refresh-hides-model-tools-in-manual', refresh.browser === false && refresh.recordRetained === true);
    const close = m.closeCommand('task-a', token);
    steps.closeDuringManual = close;
    assert('close-command-rejected-user-control', close.ok === false && close.error === 'user_control' && m.page?.alive === true);
    m.handoff('task-a', false);
    const close2 = m.closeCommand('task-a', token);
    steps.closeAfterHandback = close2;
    assert('close-succeeds-after-handback', close2.ok === true && !m.state().pageAlive);
  } else if (name === 'browser_hide_detach_expiry') {
    const token = m.newToken('task-a');
    m.openForTask('task-a', token);
    const hide = m.mount(['task-b']);
    steps.hidden = { hide, state: m.state() };
    assert('hide-does-not-destroy', hide.pageAlive === true && m.page.hidden === true && m.page.alive === true);
    const detach = m.detach();
    steps.detached = { detach, state: m.state() };
    assert('detach-pauses-invalidates-keeps-page', detach.reset === false && detach.pageAlive === true && m.page.paused === true && m.lease.generation > 1);
    // Attach before 120s cancels expiry and resumes page.
    await clock.runUntil(clock.now + 60000n);
    m.attach();
    steps.reattached = { state: m.state() };
    await clock.runUntil(clock.now + 90000n);
    assert('attach-before-120s-cancels-expiry', m.state().pageAlive === true && m.expiryFired === 0);
    // Detach again and let 120s expire.
    m.detach();
    await clock.runUntil(clock.now + 120001n);
    steps.expired = { state: m.state(), expiryFired: m.expiryFired };
    assert('detached-120s-expires-page', m.state().pageAlive === false && m.expiryFired === 1);
  } else if (name === 'browser_task_switch') {
    const tokenA = m.newToken('task-a');
    m.openForTask('task-a', tokenA);
    const tokenB = m.newToken('task-b');
    m.lease.approve('task-b', 'perm_bbbbbbbb', 'Browser · example.test');
    m.queue.add('task-b', tokenB, 'turn-b', 'perm_bbbbbbbb', 'Browser · example.test', 'default', 60000);
    let blocked = null;
    try { m.lease.claimNavigate('task-b', tokenB, 'example.test'); } catch (e) { blocked = e.message; }
    steps.switchAttempt = { blocked, queue: m.queue.set(), state: m.state() };
    assert('other-task-cannot-steal-lease', blocked === 'not_owner' && m.lease.owner === 'task-a');
    assert('waiter-holds-no-page', m.page?.task === 'task-a' && m.queue.set().includes('perm_bbbbbbbb'));
    const hide = m.mount(['task-b']);
    assert('switching-slot-hides-not-destroys', hide.pageAlive === true && m.page.hidden === true);
    m.releaseCommandFromNode('task-a');
    steps.afterRelease = m.state();
    assert('task-a-release-destroys-own-page', m.state().pageAlive === false);
    assert('waiter-not-auto-opened', m.lease.owner === null && m.queue.set().includes('perm_bbbbbbbb'));
  } else if (name === 'browser_end_during_manual') {
    const token = m.newToken('task-a');
    m.openForTask('task-a', token);
    m.handoff('task-a', true);
    steps.beforeEnd = m.state();
    const closeAttempt = m.closeCommand('task-a', token);
    const release = m.releaseCommandFromNode('task-a');
    const st = m.state();
    steps.afterTaskEnd = { closeAttempt, release, state: st };
    assert('close-command-guards-manual', closeAttempt.ok === false && closeAttempt.error === 'user_control');
    assert('manual-handoff-active-before-end', steps.beforeEnd.leaseManual === true && steps.beforeEnd.pageAlive === true);
    const ok = st.pageAlive === true;
    assert('invariant-manual-page-survives-task-end', ok, 'terminal release must not destroy a user-owned page');
    if (!ok) {
      findings.push({
        id: 'BROWSER_MANUAL_TERMINAL_RELEASE',
        severity: 'high',
        title: 'Task end while browser is under manual user control destroys the page',
        expected: 'manual handoff (user login) survives task end like close command (user_control)',
        actual: 'release command with terminal=true bypasses manual guard; BrowserLease.release clears and BunnyBrowser.close destroys page',
        repro: 'open page for task-a -> handoff(task-a,true) -> task finishes/cancels -> Node releaseBrowser(task-a) sends {browser:"release"} -> page destroyed',
        source: [
          'dsh-go/tooling/android-node-probe/bunny-preview.mjs:1275 releaseBrowser sends web.browser=release',
          'dsh-go/tooling/android-node-probe/bunny-preview.mjs:1506 onTaskEnded -> releaseBrowser(payload.sessionId)',
          'dsh-go/tooling/android-node-probe/bunny-preview.mjs:1989 non-completed main run -> releaseBrowser(MAIN_BROWSER)',
          'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt:424 close rejects manual with user_control',
          'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt:430 release -> lease.release(task,token,terminal=true) -> close()',
          'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt release(): (manual && !terminal) only blocks non-terminal',
        ],
        minimalFix: 'In BunnyBrowser release handler (or BrowserLease.release), never clear/close when lease.manual is true; return ok without destroying, matching close user_control. Optionally also keep Node browserLeases record while manual so a later stale release cannot carry the old token. Add a regression test: handoff(true) then release command leaves page alive and manual=true.',
        counterexample: { closeCommandResult: closeAttempt, releaseResult: release, stateAfter: st },
      });
    }
  } else if (name === 'browser_process_destroy') {
    const token = m.newToken('task-a');
    m.openForTask('task-a', token);
    m.lease.grant = { task: 'task-b', id: 'perm_cccccccc', until: Number(clock.now) + 30000 };
    m.queue.add('task-b', m.newToken('task-b'), 'turn-b', 'perm_dddddddd', 'Browser · example.test', 'default', 60000);
    m.processDestroy();
    steps.afterKill = m.state();
    assert('process-destroy-clears-page-lease-queue-records', !m.state().pageAlive && m.state().leaseOwner === null && m.state().nodeRecords.length === 0 && m.queue.set().length === 0);
    assert('restart-realm-is-fresh', m.state().realm === 2);
    assert('old-node-record-not-present', !m.nodeRecords.has('task-a') && m.lease.owner === null);
  } else if (name === 'browser_detach_finishing') {
    const token = m.newToken('task-a'); m.openForTask('task-a', token);
    const r = m.detach({ finishing: true }); steps.finishing = { r, state: m.state() };
    assert('finishing-activity-resets-page', r.reset === true && !m.state().pageAlive && m.lease.owner === null);
  }
  return { name, mode: 'Node state machine (Kotlin mirror)', checks, findings, steps, events: m.events };
}

async function runUbuntuScenario(name, clock, tmpDir) {
  const checks = []; const findings = []; const steps = {};
  const root = path.join(tmpDir, 'lifecycle-' + name);
  const w = new UbuntuWorld(clock, root);
  const assert = (n, ok, detail) => checks.push({ name: n, ok: Boolean(ok), ...(detail ? { detail } : {}) });
  if (name === 'ubuntu_chat_search_settings_status') {
    const s1 = w.hostCommand('status', { session: 'chat' });
    const s2 = w.hostCommand('status', { session: 'search' });
    const s3 = w.hostCommand('capability', { session: 'settings' });
    steps.probes = { s1, s2, s3, snap: w.snap() };
    assert('status-probes-do-not-create-broker', w.brokerCreated === 0 && w.disk.counts().files === 0);
    assert('status-probes-do-not-create-dirs', !w.disk.exists('transfer') && !w.disk.exists('cache') && !w.disk.exists('jobs'));
    assert('status-probes-no-guest', w.guestsAlive.size === 0 && w.pids === 0);
    assert('bundle-check-cached-once', w.bundleChecks === 1);
    assert('idle-status-shape', s1.ok === true && s1.occupied === false && s1.lease === '' && s1.inputs === 0);
  } else if (name === 'ubuntu_first_run') {
    const sid = w.nextSessionId(); w.createSession(sid); w.stageInput(sid, 'input-1', 12);
    w.connect(sid, 'task-first');
    steps.afterOpen = w.snap();
    assert('status-then-open-no-cache-yet', w.hostCommand('status', { session: 'task-first' }).occupied === false && !w.disk.exists('cache') && w.disk.exists('transfer'));
    w.appendFirstInput(sid, 'synthetic input');
    steps.afterAppend = w.snap();
    assert('open-has-broker-only', w.brokerCreated === 1 && w.workerClients === 0 && w.pids === 0);
    assert('append-writes-host-transfer', w.disk.counts().files === 1 && w.disk.entries('transfer').some((f) => f.endsWith('.in')));
    w.planRun(sid);
    steps.afterRun = w.snap();
    assert('run-creates-cache-jobs-and-guest', w.workerClients === 1 && w.guestsAlive.size === 1 && w.disk.exists('cache') && w.disk.exists('jobs'));
    assert('run-discards-input-writes-output', w.disk.entries('transfer').some((f) => f.endsWith('.out')) && !w.disk.entries('transfer').some((f) => f.endsWith('.in')));
    assert('cache-has-rootfs-entry', w.disk.exists('cache/' + 'a'.repeat(64)));
    assert('job-dir-has-lease', w.disk.entries('jobs').length === 1 && w.disk.entries('jobs')[0].startsWith('job-'));
    w.takeOutput(sid);
    steps.afterTake = w.snap();
    assert('take-discards-output-keeps-guest-until-idle', !w.disk.entries('transfer').some((f) => f.endsWith('.out')) && w.guestsAlive.size === 1);
  } else if (name === 'ubuntu_two_tasks_cancel_waiting') {
    const a = w.nextSessionId(), b = w.nextSessionId();
    w.createSession(a); w.createSession(b);
    w.stageInput(a, 'a-in', 32); w.stageInput(b, 'b-in', 16);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a);
    const snapA = w.snap();
    w.connect(b, 'task-b');
    steps.waiting = { state: w.snap(), b: { ...w.sessions.get(b), entries: [...w.sessions.get(b).entries] } };
    assert('second-task-does-not-open-second-slot', w.active?.task === 'task-a' && w.sessions.get(b).lease === null);
    assert('second-task-staged-inputs-kept-while-waiting', w.sessions.get(b).entries.length === 1 && w.sessions.get(b).openAttempts === 1);
    await clock.runUntil(clock.now + 2000n);
    steps.retries = { probes: w.sessions.get(b).statusProbes, retries: w.sessions.get(b).retries, state: w.snap() };
    assert('admission-polls-500ms', w.sessions.get(b).retries >= 3 && w.sessions.get(b).openAttempts >= 4);
    assert('only-one-guest-pid-during-wait', w.guestsAlive.size === 1 && w.pids === 1 && JSON.stringify(w.snap().pids) === JSON.stringify(snapA.pids));
    w.cancelSession(b);
    steps.cancelled = { state: w.snap(), sessions: [...w.sessions.keys()] };
    assert('cancel-waiter-clears-staging-no-lease', !w.sessions.has(b) && w.active?.task === 'task-a' && w.pids === 1);
    w.releaseSession(a);
    steps.released = w.snap();
    assert('holder-release-retires-slot-and-guest', w.active === null && w.guestsAlive.size === 0 && w.disk.entries('jobs').length === 0);
    assert('release-clears-transfer-and-output', w.disk.entries('transfer').length === 0);
    assert('release-keeps-broker-cache', w.broker !== null && w.disk.exists('cache/' + 'a'.repeat(64)));
  } else if (name === 'ubuntu_two_tasks_handoff') {
    const a = w.nextSessionId(), b = w.nextSessionId();
    w.createSession(a); w.createSession(b);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a); w.takeOutput(a);
    w.connect(b, 'task-b');
    assert('b-waits-before-a-release', w.sessions.get(b).lease === null && w.active?.task === 'task-a');
    w.releaseSession(a);
    await clock.runUntil(clock.now + 600n);
    steps.handoff = { state: w.snap(), a: !w.sessions.has(a), bLease: w.sessions.get(b).lease, events: w.events.filter((e) => /admitted|released|retired/.test(e.name)) };
    assert('b-admitted-after-a-release', w.sessions.get(b).lease != null && w.active?.task === 'task-b');
    assert('no-overlap-of-guests', w.guestsAlive.size === 0 && w.pids === 1 && w.maxConcurrentGuests === 1);
    assert('a-slot-cleaned-and-cache-retained', w.disk.exists('cache/' + 'a'.repeat(64)) && w.disk.entries('jobs').length <= 1);
    w.appendFirstInput(b); w.planRun(b); w.takeOutput(b);
    w.releaseSession(b);
    steps.afterB = w.snap();
    assert('after-b-release-idle-broker-remains', w.active === null && w.guestsAlive.size === 0 && w.broker !== null && w.disk.entries('transfer').length === 0);
  } else if (name === 'ubuntu_idle_expiry_restart') {
    const a = w.nextSessionId(); w.createSession(a);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a); w.takeOutput(a);
    const firstPid = w.active.pid;
    await clock.runUntil(clock.now + 40000n);
    w.hostCommand('status', { session: 'status-reader' });
    w.hostCommand('status', { session: 'task-a' });
    steps.at40s = w.snap();
    assert('status-does-not-renew-idle', w.active?.task === 'task-a' && w.active.used === Number(clock.now) - 40000);
    await clock.runUntil(clock.now + 5001n);
    steps.at45s = w.snap();
    assert('idle-45s-retires-slot-guest', w.active === null && w.guestsAlive.size === 0 && w.disk.entries('transfer').length === 0);
    assert('idle-retire-cleans-job-keeps-cache', w.disk.entries('jobs').length === 0 && w.disk.exists('cache/' + 'a'.repeat(64)));
    const b = w.nextSessionId(); w.createSession(b); w.connect(b, 'task-b'); w.appendFirstInput(b); w.planRun(b);
    steps.restart = { state: w.snap(), firstPid, newPid: w.active.pid };
    assert('next-task-restarts-worker-guest', w.active.pid !== firstPid && w.workerClients === 2 && w.guestsAlive.size === 1);
    w.releaseSession(b);
  } else if (name === 'ubuntu_pressure_and_approval') {
    const a = w.nextSessionId(); w.createSession(a);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a); w.takeOutput(a);
    w.pressure = true;
    await clock.runUntil(clock.now + 29000n);
    assert('pressure-not-before-30s', w.active?.task === 'task-a' && w.guestsAlive.size === 1);
    await clock.runUntil(clock.now + 1001n);
    steps.pressure = w.snap();
    assert('pressure-evicts-at-30s-idle', w.active === null && w.guestsAlive.size === 0);
    // Approval pending uses 60s window and does not renew on status reads.
    const b = w.nextSessionId(); w.createSession(b); w.pressure = false;
    w.connect(b, 'task-b'); w.appendFirstInput(b);
    w.hostCommand('plan', { session: 'task-b', lease: w.sessions.get(b).lease, approval: 'perm_abcdef12', mode: 'default' });
    const used = w.active.used;
    await clock.runUntil(clock.now + 30000n);
    w.hostCommand('status', { session: 'task-b' });
    await clock.runUntil(clock.now + 30001n);
    steps.approval = { snap: w.snap(), used };
    assert('approval-expires-60s-status-no-renew', w.active === null && w.guestsAlive.size === 0);
  } else if (name === 'ubuntu_broker_shutdown_status') {
    const a = w.nextSessionId(); w.createSession(a);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a);
    const filesBefore = w.disk.counts().files;
    w.shutdownHost();
    const st = w.hostCommand('status', { session: 'reader' });
    steps.afterShutdown = { state: w.snap(), st };
    assert('shutdown-closes-guest-clears-slot', w.guestsAlive.size === 0 && w.active === null && w.broker === null);
    assert('status-after-shutdown-no-broker-recreate', w.broker === null && w.brokerCreated === 1 && st.ok === true);
    assert('cache-kept-transfer-cleaned', w.disk.exists('cache/' + 'a'.repeat(64)) && w.disk.entries('transfer').length === 0);
    const b = w.nextSessionId(); w.createSession(b); w.connect(b, 'task-b');
    assert('open-after-shutdown-recreates-broker', w.brokerCreated === 2 && w.active?.task === 'task-b' && w.disk.exists('cache/' + 'a'.repeat(64)));
    w.releaseSession(b);
  } else if (name === 'ubuntu_process_death_recovery') {
    // Pre-seed stale transfer file and unpack partial + normal stale job dir.
    w.disk.ensure('transfer'); w.disk.ensure('cache'); w.disk.ensure('jobs');
    w.disk.write('transfer/' + '11111111-1111-1111-1111-111111111111.in', 8);
    w.disk.write('transfer/old-part.out', 8);
    w.disk.write('cache/unpack-7.part', 8);
    w.disk.write('cache/' + 'a'.repeat(64), 2048);
    w.disk.write('jobs/stale-job/.lease', 0); w.disk.write('jobs/stale-job/initrd', 0);
    const a = w.nextSessionId(); w.createSession(a);
    w.connect(a, 'task-a'); w.appendFirstInput(a); w.planRun(a);
    const pidBefore = w.active.pid;
    w.killProcess();
    // Simulate files left by the killed worker or app process.
    w.disk.write('jobs/stale-after-kill/.lease', 0); w.disk.write('jobs/stale-after-kill/initrd', 0);
    w.disk.write('cache/unpack-9.part', 8);
    steps.afterKill = w.snap();
    assert('kill-leaves-no-guest-broker', w.broker === null && w.active === null && w.guestsAlive.size === 0 && w.sessions.size === 0);
    const b = w.nextSessionId(); w.createSession(b);
    w.connect(b, 'task-b');
    steps.reopen = { state: w.snap(), staleJob: w.disk.exists('jobs/stale-job'), transfer: w.disk.entries('transfer'), unpacks: w.disk.entries('cache').filter((f) => f.startsWith('unpack-')) };
    assert('new-broker-clears-uuid-transfer-files', !w.disk.entries('transfer').includes('11111111-1111-1111-1111-111111111111.in'));
    assert('cache-rootfs-survives-restart', w.disk.exists('cache/' + 'a'.repeat(64)));
    w.appendFirstInput(b); w.planRun(b);
    assert('stale-job-dir-recovered', !w.disk.exists('jobs/stale-after-kill'));
    assert('job-dir-recreated', w.disk.entries('jobs').length === 1 && !w.disk.exists('jobs/stale-after-kill'));
    assert('recovered-unpack-partial-removed', !w.disk.entries('cache').some((f) => f.startsWith('unpack-')));
    assert('new-guest-pid', w.active.pid !== pidBefore && w.guestsAlive.size === 1);
    w.releaseSession(b);
  } else if (name === 'ubuntu_staging_limits') {
    const a = w.nextSessionId(); w.createSession(a);
    let limitError = null;
    for (let i = 0; i < 32; i++) w.stageInput(a, 'f' + i, 1024);
    try { w.stageInput(a, 'f32', 1024); } catch (e) { limitError = e.message; }
    steps.filesLimit = { count: w.sessions.get(a).entries.length, limitError };
    assert('max-32-files', w.sessions.get(a).entries.length === 32 && limitError === 'too_many_files');
    w.cancelSession(a);
    const b = w.nextSessionId(); w.createSession(b);
    let sizeError = null;
    w.stageInput(b, 'big', 64 * 1024 * 1024 - 10);
    try { w.stageInput(b, 'over', 20); } catch (e) { sizeError = e.message; }
    steps.sizeLimit = { bytes: w.sessions.get(b).entriesBytes, sizeError };
    assert('max-64MB', sizeError === 'staging_too_large');
    await clock.runUntil(clock.now + BigInt(10 * 60 * 1000 + 1000));
    w.expireStaging();
    steps.ttl = { entries: w.sessions.get(b).entries.length, expired: w.stagingExpired };
    assert('staged-inputs-expire-10min', w.sessions.get(b).entries.length === 0 && w.stagingExpired >= 1);
    w.cancelSession(b);
  }
  const disk = w.disk.counts();
  return { name, mode: 'Node state machine (Java/Node mirror)', checks, findings, steps, events: w.events, metrics: { brokerCreated: w.brokerCreated, workerClients: w.workerClients, guestsSpawned: w.guestsSpawned, maxConcurrentGuests: w.maxConcurrentGuests, maxActiveSlots: w.maxActiveSlots, statusProbes: w.statusProbes, stagingExpired: w.stagingExpired, bundleChecks: w.bundleChecks, notifications: w.notifications, diskFiles: disk.files, diskBytes: disk.bytes, diskParts: disk.parts } };
}

const BROWSER_SCENARIOS = ['browser_auto', 'browser_manual_handoff_close', 'browser_hide_detach_expiry', 'browser_task_switch', 'browser_end_during_manual', 'browser_process_destroy', 'browser_detach_finishing'];
const UBUNTU_SCENARIOS = ['ubuntu_chat_search_settings_status', 'ubuntu_first_run', 'ubuntu_two_tasks_cancel_waiting', 'ubuntu_two_tasks_handoff', 'ubuntu_idle_expiry_restart', 'ubuntu_pressure_and_approval', 'ubuntu_broker_shutdown_status', 'ubuntu_process_death_recovery', 'ubuntu_staging_limits'];

async function runOne({ root, scenarioName, tmpDir }) {
  const started = nowNs();
  const clock = new VirtualClock(LIFE_T0);
  const result = scenarioName.startsWith('browser_')
    ? await runBrowserScenario(scenarioName, clock, { root })
    : await runUbuntuScenario(scenarioName, clock, tmpDir);
  result.hostElapsedMs = elapsedMs(started);
  return result;
}

export async function runLifecycleSuite({ root, seed = 1, repeats = 5, warmup = 1, tmpDir }) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const scenarios = [];
  for (const scenarioName of [...BROWSER_SCENARIOS, ...UBUNTU_SCENARIOS]) {
    let coldStart = null;
    if (warmup > 0) {
      coldStart = await runOne({ root, scenarioName, tmpDir });
      for (let i = 1; i < warmup; i++) await runOne({ root, scenarioName, tmpDir });
    }
    const runs = [];
    for (let i = 0; i < repeats; i++) runs.push(await runOne({ root, scenarioName, tmpDir }));
    const strip = (r) => JSON.stringify({ ...r, hostElapsedMs: undefined });
    const deterministic = new Set(runs.map(strip)).size === 1;
    const representative = runs[0];
    const findings = representative.findings;
    const failedChecks = representative.checks.filter((c) => !c.ok);
    scenarios.push({
      name: scenarioName, mode: representative.mode, deterministic, repeatCount: runs.length,
      checks: representative.checks, findings, failedChecks: failedChecks.filter((c) => !c.name.startsWith('invariant-manual-page-survives-task-end')),
      counterexampleChecks: failedChecks.filter((c) => c.name.startsWith('invariant-manual-page-survives-task-end')),
      metrics: representative.metrics ?? null,
      steps: representative.steps, events: representative.events,
      coldStart: coldStart ? { hostElapsedMs: coldStart.hostElapsedMs, checks: coldStart.checks, metrics: coldStart.metrics ?? null } : null,
      hostElapsedMs: { n: runs.length, min: Math.min(...runs.map((r) => r.hostElapsedMs)), max: Math.max(...runs.map((r) => r.hostElapsedMs)), median: runs.map((r) => r.hostElapsedMs).sort((a, b) => a - b)[Math.floor(runs.length / 2)] },
      runs,
    });
  }
  return { mode: 'Node state machines; Android native not executed', scenarios };
}
