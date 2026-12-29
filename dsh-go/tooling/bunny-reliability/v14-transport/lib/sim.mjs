// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic client-side behavioral model of the V13 polling code paths.
// This is a mirror model, not Flutter execution; every constant and branch is
// anchored to bunny_home.dart / bunny_task_detail.dart / BunnyPolling.kt in
// tests/static-audit.mjs. Time is simulated milliseconds; latency is seeded.
import {bytes, nowMs, p95, round, summarize} from './measure.mjs';

export const FIXTURE = {
  messageChars: 220, stateMessages: 30, historyMessages: 30, taskEventsInitial: 3,
};

function messagesJson(n, chars = FIXTURE.messageChars, prefix = 'm') {
  return Array.from({length: n}, (_, i) => ({
    id: prefix + i, role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(chars),
    createdAtMs: 1700000000000 + i * 1000, status: 'complete',
  }));
}
function msgPayload(n, active) {
  return {preview: true, messages: messagesJson(n), nextCursor: 'cursor-' + n, active, terminal: 'idle',
    permission: 'default', tools: [{name: 'task', description: 'd'.repeat(1200), parameters: {type: 'object'}}],
    models: {assistant: {providerId: 'native', modelId: 'assistant'}, task: {providerId: 'native', modelId: 'worker'}}};
}
function activePayload(progress = 0, read = false) {
  return {id: 'turn-1', read, widgetDraft: null, progress, projectCreated: false};
}
function makePayloads() {
  const active = activePayload();
  const state = bytes(msgPayload(FIXTURE.stateMessages, active));
  const history = bytes({messages: messagesJson(FIXTURE.historyMessages, FIXTURE.messageChars, 'old'), nextCursor: 'old'});
  const progress = bytes({active});
  const inboxBase = {mainSessionId: 'main', active: false, requests: [], reports: {total: 0, latestAtMs: 0, pending: 0, replies: 0}};
  const inboxActive = {mainSessionId: 'main', active: true, requests: [], reports: {total: 0, latestAtMs: 0, pending: 0, replies: 0}};
  const taskUnchanged = {mainSessionId: 'main', widgetsEnabled: true, events: [], nextCursor: 3, hasMore: false,
    task: {sessionId: 'task-a', title: '后台任务', state: 'running', latestSeq: 3, updatedAtMs: 1700000003000,
      todoTotal: 2, todoCompleted: 1, todoCurrent: '核对列表', preview: 'x'.repeat(120), originMessageId: 'm1',
      space: {id: 'space-1', name: '内部空间'}, model: {providerId: 'native', modelId: 'worker', available: true},
      goal: 'x'.repeat(180), doneWhen: ['完成任务'], userWords: 'x'.repeat(100), files: []}};
  const taskEvents = {mainSessionId: 'main', widgetsEnabled: true, hasMore: false, nextCursor: 3,
    task: taskUnchanged.task,
    events: Array.from({length: 3}, (_, i) => ({eventId: 'task-a:' + (i + 1), sessionId: 'task-a', seq: i + 1,
      type: 'message.assistant', payload: {messageId: 'a' + i, text: 'x'.repeat(180)}, createdAtMs: 1700000000000 + i}))};
  const notificationsIdle = {events: [], pending: [], wake: {active: false, at: 0, nextAtMs: 0, networkAtMs: 0}};
  const notificationsActive = {events: [], pending: [], wake: {active: true, at: 0, nextAtMs: 0, networkAtMs: 0}};
  return {
    progressBytes: progress, stateBytes: state, historyBytes: history,
    inboxIdleBytes: bytes(inboxBase), inboxActiveBytes: bytes(inboxActive),
    taskUnchangedBytes: bytes(taskUnchanged), taskEventsBytes: bytes(taskEvents),
    notificationsIdleBytes: bytes(notificationsIdle), notificationsActiveBytes: bytes(notificationsActive),
    raw: {inboxBase, inboxActive, taskUnchanged, taskEvents, notificationsIdle, notificationsActive},
  };
}
export const PAYLOADS = makePayloads();

function rng(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}
const BASE_RTT = {progress: 7, inbox: 14, state: 26, task: 15, notifications: 14, history: 22};
function rtt(rand, endpoint) {
  const base = BASE_RTT[endpoint] || 15;
  return base + rand() * base * 0.9;
}
function paceDelay(quietMs, normal, ceiling) {
  return quietMs >= 8 ? ceiling : quietMs >= 4 ? Math.floor((normal + ceiling) / 2) : normal;
}

class World {
  constructor(seed) {
    this.rng = rng(seed);
    this.t = 0;
    this.queue = [];
    this.seq = 0;
    this.dead = false;
    this.stats = new Map();
    this.lastSignature = new Map();
    this.log = [];
  }
  at(time, fn, label = 'event') {
    if (this.dead) return null;
    const item = {at: Math.max(time, this.t), seq: ++this.seq, fn, label, cancelled: false};
    this.queue.push(item);
    this.queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
    return item;
  }
  cancel(item) { if (item) item.cancelled = true; }
  run(duration, stopWhen) {
    let guard = 0;
    while (this.queue.length && guard++ < 200000) {
      const item = this.queue.shift();
      if (item.cancelled) continue;
      if (item.at > duration) break;
      this.t = item.at;
      item.fn();
      if (stopWhen && stopWhen()) break;
    }
    this.t = duration;
    this.dead = true;
  }
  record(endpoint, {requestBytes = 0, meta = null, failed = false} = {}) {
    let s = this.stats.get(endpoint);
    if (!s) {
      s = {requests: 0, failed: 0, changes: 0, requestBytes: 0, responseBytes: 0, latency: [], meta: []};
      this.stats.set(endpoint, s);
    }
    s.requests += 1;
    if (failed) s.failed += 1;
    s.requestBytes += requestBytes;
    const latency = rtt(this.rng, endpoint);
    s.latency.push(latency);
    if (meta) s.meta.push(meta);
    return latency;
  }
  // A successful response counts as an effective change when its normalized
  // projection differs from the previous successful response on that endpoint.
  observe(endpoint, signature) {
    const changed = this.lastSignature.get(endpoint) !== signature;
    if (changed) this.lastSignature.set(endpoint, signature);
    if (changed) this.stats.get(endpoint).changes += 1;
    return changed;
  }
}
function responseBytes(endpoint, mode = 'idle') {
  if (endpoint === 'progress') return PAYLOADS.progressBytes;
  if (endpoint === 'state') return PAYLOADS.stateBytes;
  if (endpoint === 'history') return PAYLOADS.historyBytes;
  if (endpoint === 'inbox') return mode === 'active' ? PAYLOADS.inboxActiveBytes : PAYLOADS.inboxIdleBytes;
  if (endpoint === 'task') return mode === 'changed' ? PAYLOADS.taskEventsBytes : PAYLOADS.taskUnchangedBytes;
  if (endpoint === 'notifications') return mode === 'active' ? PAYLOADS.notificationsActiveBytes : PAYLOADS.notificationsIdleBytes;
  return 0;
}
function addResponse(w, endpoint, latency, mode, changed, meta) {
  const s = w.stats.get(endpoint);
  if (s) s.responseBytes += responseBytes(endpoint, mode);
  if (changed !== undefined) {
    // caller records change explicitly through record(); this hook is unused
  }
}

export const SCENARIOS = {
  main_60s_no_first_token: {duration: 60000, activeInitial: true, progressEvents: [], tasks: 0, notificationsActive: true},
  token_by_token_60s: {duration: 60000, activeInitial: true, progressEvents: Array.from({length: 120}, (_, i) => 250 + i * 500), tasks: 0, notificationsActive: true},
  long_thinking_120s: {duration: 120000, activeInitial: true, progressEvents: [], tasks: 0, notificationsActive: true},
  tasks_1_active_60s: {duration: 60000, activeInitial: false, tasks: 1, detail: true, taskEventsAt: [2000, 5000, 9000]},
  tasks_4_active_60s: {duration: 60000, activeInitial: false, tasks: 4, detail: true, taskEventsAt: [2000, 5000, 9000]},
  read_old_history_60s: {duration: 60000, activeInitial: true, progressEvents: Array.from({length: 30}, (_, i) => 1000 + i * 2000), readOldAt: Array.from({length: 12}, (_, i) => 5000 + i * 300)},
  covered_default_60s: {duration: 60000, activeInitial: true, covered: true, progressEvents: [], tasks: 0, notificationsActive: true},
  covered_auto_60s: {duration: 60000, activeInitial: true, covered: true, autoMode: true, progressEvents: [], tasks: 0, notificationsActive: true},
  locked_local_file_60s: {duration: 60000, activeInitial: true, backgrounded: true, localAuthorized: true, progressEvents: [], tasks: 0, notificationsActive: true},
  progress_disconnect_60s: {duration: 60000, activeInitial: true, progressEvents: [], tasks: 0, disconnectAt: [10000, 32000], reconnectAt: [15000, 37000], notificationsActive: true},
  repeated_reconnect_60s: {duration: 60000, activeInitial: true, progressEvents: Array.from({length: 30}, (_, i) => 1000 + i * 2000), tasks: 0,
    disconnectAt: [5000, 15000, 25000, 35000, 45000, 55000], reconnectAt: [6000, 16000, 26000, 36000, 46000, 56000], notificationsActive: true},
};

export function simulate(name, {seed = 1, policy = 'current'} = {}) {
  const cfg = SCENARIOS[name];
  if (!cfg) throw Error('unknown scenario ' + name);
  const w = new World(seed);
  const wallStart = nowMs();
  const events = {
    progress: 0, inbox: 0, state: 0, task: 0, notifications: 0, history: 0,
  };
  let activeInitial = cfg.activeInitial;
  let active = activeInitial;
  let waiting = activeInitial;
  let progressCount = 0;
  let pageProgressCount = 0;
  let activeRead = false;
  let read = false;
  let paceQuiet = 0;
  let failed = false;
  let stateDataLoaded = false;
  let backgrounded = Boolean(cfg.backgrounded);
  let covered = Boolean(cfg.covered);
  let localAuthorized = Boolean(cfg.localAuthorized);
  let visible = !backgrounded && !covered;
  let autoMode = Boolean(cfg.autoMode);
  let workersActive = cfg.tasks > 0;
  let stateGen = 0;
  let progressTimer = null, progressInFlight = false, progressDue = false;
  let inboxTimer = null, inboxInFlight = false, inboxTrailing = false;
  let inboxSeconds = 4, confirmedIdle = 0, baselineReady = false;
  let taskTimer = null, taskInFlight = false, taskCursor = 0, taskQuiet = 0, taskLive = false, taskEventsAdded = cfg.taskEventsAt?.length || 0;
  let noticeTimer = null, noticeActive = cfg.notificationsActive || cfg.tasks > 0;
  const disconnectTimes = [...(cfg.disconnectAt || [])];
  let disconnectIndex = 0;
  let offline = false;
  const failures = [];

  const canPoll = () => !backgrounded && !covered;
  const canTrackTurn = () => canPoll() || localAuthorized || (!backgrounded && autoMode && waiting);
  const trackInbox = () => !backgrounded && (visible || autoMode || workersActive);

  function scheduleProgress(immediate = false) {
    w.cancel(progressTimer);
    progressTimer = null;
    if (failed || !waiting || !canTrackTurn()) return;
    const delay = immediate ? 0 : (covered && !localAuthorized ? 3000
      : localAuthorized ? 350 : paceDelay(paceQuiet, 350, 700));
    progressTimer = w.at(w.t + delay, doProgress, 'progress_timer');
  }
  function doProgress() {
    progressTimer = null;
    if (failed || !waiting || !canTrackTurn()) return;
    if (progressInFlight) { progressDue = true; return; }
    progressInFlight = true;
    const epoch = stateGen;
    const disconnected = !offline && disconnectIndex < disconnectTimes.length && w.t >= disconnectTimes[disconnectIndex];
    if (disconnected) disconnectIndex += 1;
    const latency = w.record('progress', {failed: false});
    w.at(w.t + latency, () => {
      progressInFlight = false;
      if (disconnected) {
        offline = true;
        failed = true; waiting = false; progressDue = false;
        failures.push({endpoint: 'progress', at: w.t, kind: 'socket'});
        const s = w.stats.get('progress'); s.failed += 1;
        return;
      }
      if (failed) return;
      w.observe('progress', JSON.stringify({active, progressCount, read, waiting}));
      w.stats.get('progress').responseBytes += responseBytes('progress');
      if (active === false) {
        // terminal: _load discovers terminal and releases local authorization
        startLoad({reconnect: false, refreshInbox: true});
        return;
      }
      if (progressCount > pageProgressCount) {
        startLoad({reconnect: false, refreshInbox: true});
        return;
      }
      const newRead = read;
      const changed = newRead !== activeRead;
      if (changed) {
        activeRead = newRead;
        paceQuiet = 0;
      } else {
        paceQuiet = Math.min(8, paceQuiet + 1);
      }
      scheduleProgress();
      if (progressDue) { progressDue = false; w.cancel(progressTimer); scheduleProgress(true); }
    });
  }
  function startLoad({reconnect = false, refreshInbox = true} = {}) {
    w.cancel(progressTimer); progressTimer = null;
    const gen = ++stateGen;
    const latency = w.record('state');
    w.at(w.t + latency, () => {
      if (gen !== stateGen) return;
      failed = false;
      offline = false;
      stateDataLoaded = true;
      pageProgressCount = progressCount;
      paceQuiet = 0;
      activeRead = read;
      waiting = active;
      if (!active) localAuthorized = false;
      const s = w.stats.get('state');
      w.observe('state', JSON.stringify({progressCount, read, active, waiting}));
      s.responseBytes += responseBytes('state');
      scheduleProgress();
      if (refreshInbox) {
        confirmedIdle = 0; inboxSeconds = 4;
        refreshInboxNow();
      }
    });
  }
  function scheduleInbox(immediate = false) {
    w.cancel(inboxTimer); inboxTimer = null;
    if (failed || !stateDataLoaded || !trackInbox()) return;
    inboxTimer = w.at(w.t + (immediate ? 0 : inboxSeconds * 1000), refreshInboxNow, 'inbox_timer');
  }
  function refreshInboxNow() {
    w.cancel(inboxTimer); inboxTimer = null;
    if (failed || !stateDataLoaded || !trackInbox()) return;
    if (inboxInFlight) { inboxTrailing = true; return; }
    inboxInFlight = true;
    const epoch = stateGen;
    const latency = w.record('inbox');
    w.at(w.t + latency, () => {
      inboxInFlight = false;
      if (!failed && stateDataLoaded && epoch === stateGen && trackInbox()) {
        const s = w.stats.get('inbox');
        w.observe('inbox', JSON.stringify({workersActive, waiting}));
        s.responseBytes += responseBytes('inbox', workersActive ? 'active' : 'idle');
        const idle = !workersActive && !changedReport() && !waiting;
        confirmedIdle = idle && baselineReady ? confirmedIdle + 1 : 0;
        baselineReady = true;
        inboxSeconds = confirmedIdle >= 5 ? 30 : confirmedIdle >= 2 ? 16 : confirmedIdle === 1 ? 8 : 4;
      }
      scheduleInbox(inboxTrailing);
      inboxTrailing = false;
    });
  }
  function changedReport() { return false; }
  w.at(0, () => startLoad({reconnect: true, refreshInbox: true}), 'initial_state');

  if (cfg.detail) {
    const beginTask = () => {
      taskInFlight = true;
      const latestSeq = taskCursor + taskEventsAdded;
      const latency = w.record('task');
      w.at(w.t + latency, () => {
        taskInFlight = false;
        const changed = w.observe('task', 'seq:' + latestSeq);
        if (taskEventsAdded > 0) {
          taskCursor += taskEventsAdded; taskEventsAdded = 0; taskQuiet = 0;
        } else taskQuiet = Math.min(8, taskQuiet + 1);
        const s = w.stats.get('task'); s.responseBytes += responseBytes('task', changed ? 'changed' : 'unchanged');
        scheduleTask();
      });
    };
    const scheduleTask = (immediate = false) => {
      w.cancel(taskTimer); taskTimer = null;
      if (!cfg.tasks || failed) return;
      const base = taskLive ? 280 : 650;
      const delay = immediate ? 0 : paceDelay(taskQuiet, base, 1000);
      taskTimer = w.at(w.t + delay, beginTask, 'task_timer');
    };
    // initial _load() calls task immediately, then schedules
    w.at(800, () => { if (cfg.tasks) beginTask(); }, 'task_open');
    for (const at of cfg.taskEventsAt || []) w.at(at, () => { taskEventsAdded += 1; }, 'task_event');
  }

  // Native notification loop: start 1000ms, active=5000, idle backoff 5/10/20/30s.
  let noticeDelay = 1000;
  const noticeTick = (urgent = false) => {
    const planActive = noticeActive;
    const latency = w.record('notifications');
    w.at(w.t + latency, () => {
      const s = w.stats.get('notifications');
      w.observe('notifications', JSON.stringify({planActive}));
      s.responseBytes += responseBytes('notifications', planActive ? 'active' : 'idle');
      noticeDelay = planActive ? 5000 : Math.min(30000, noticeDelay * 2);
      scheduleNotice(false);
    });
  };
  const scheduleNotice = urgent => {
    w.cancel(noticeTimer); noticeTimer = null;
    const delay = urgent ? 2000 : noticeDelay;
    noticeTimer = w.at(w.t + delay, () => noticeTick(urgent), 'notice_timer');
  };
  scheduleNotice(true);

  // Scenario mutations.
  for (const at of cfg.progressEvents || []) {
    w.at(at, () => {
      progressCount += 1;
      read = true;
    }, 'token');
  }
  if (cfg.activeInitial) {
    // Terminal at the end of the window for background local-file scenario.
    if (cfg.localAuthorized) w.at(cfg.duration - 1500, () => { active = false; }, 'terminal');
  }
  let historyPage = 0;
  for (const at of cfg.readOldAt || []) {
    w.at(at, () => {
      const latency = w.record('history');
      w.at(w.t + latency, () => {
        historyPage += 1;
        w.observe('history', 'page:' + historyPage);
        const s = w.stats.get('history'); s.responseBytes += responseBytes('history');
      });
    }, 'read_old');
  }
  for (const at of cfg.reconnectAt || []) {
    w.at(at, () => {
      offline = false;
      // User retry calls _load(reconnect: true), which reconnects then fetches state + inbox.
      w.record('connect', {});
      startLoad({reconnect: true, refreshInbox: true});
    }, 'reconnect');
  }
  if (cfg.backgrounded) {
    // Already backgrounded from t=0; _trackInbox false, progress keeps running only for local grant.
  }

  w.run(cfg.duration);
  const stats = {};
  let totalRequests = 0, totalBytes = 0, totalFailed = 0;
  for (const [endpoint, s] of w.stats) {
    if (endpoint === 'connect') continue;
    totalRequests += s.requests;
    totalBytes += s.requestBytes + s.responseBytes;
    totalFailed += s.failed;
    stats[endpoint] = {
      requests: s.requests, failed: s.failed, changes: s.changes,
      responseBytes: s.responseBytes, requestBytes: s.requestBytes,
      latencyMs: {median: summarize(s.latency).median, p95: p95(s.latency), max: summarize(s.latency).max},
    };
  }
  return {
    scenario: name, policy, seed, simulatedMs: cfg.duration, wallMs: round(nowMs() - wallStart),
    totalRequests, totalFailed, totalBytes, stats, failures,
    final: {active, waiting, failed, offline, progressCount, localAuthorized, backgrounded, covered, inboxSeconds, confirmedIdle, taskCursor},
    latencySamples: Object.fromEntries([...w.stats].filter(([k]) => k !== 'connect').map(([k, s]) => [k, s.latency])),
  };
}

export function runSuite({runs = 5, scenarios = Object.keys(SCENARIOS)} = {}) {
  const out = {};
  for (const name of scenarios) {
    simulate(name, {seed: 0}); // warm-up, discarded
    const rows = Array.from({length: runs}, (_, i) => simulate(name, {seed: i + 1}));
    const endpoints = ['progress', 'state', 'inbox', 'task', 'notifications', 'history'];
    const summary = {runs, simulatedMs: rows[0].simulatedMs, endpoints: {}};
    for (const ep of endpoints) {
      const counts = rows.map(r => r.stats[ep]?.requests || 0);
      const failed = rows.map(r => r.stats[ep]?.failed || 0);
      const changed = rows.map(r => r.stats[ep]?.changes || 0);
      const bytesArr = rows.map(r => (r.stats[ep]?.responseBytes || 0) + (r.stats[ep]?.requestBytes || 0));
      const latencyRows = rows.map(r => r.stats[ep]).filter(Boolean);
      summary.endpoints[ep] = {
        requests: summarize(counts), failed: summarize(failed), changes: summarize(changed), totalBytes: summarize(bytesArr),
        latencyMedianMs: summarize(latencyRows.map(s => s.latencyMs.median)),
        latencyP95Ms: summarize(latencyRows.map(s => s.latencyMs.p95)),
      };
    }
    summary.totalRequests = summarize(rows.map(r => r.totalRequests));
    summary.totalBytes = summarize(rows.map(r => r.totalBytes));
    summary.totalFailed = summarize(rows.map(r => r.totalFailed));
    summary.final = rows[0].final;
    summary.perRunTotalRequests = rows.map(r => r.totalRequests);
    summary.wallMs = summarize(rows.map(r => r.wallMs));
    summary.primary = rows[0];
    out[name] = summary;
  }
  return out;
}

export {addResponse};
