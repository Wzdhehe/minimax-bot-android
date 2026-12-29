// SPDX-License-Identifier: AGPL-3.0-only
// ISOLATED EXPERIMENT ONLY. Not imported by product code and not a claim about V13 behavior.
// Compares current full-payload polling with channel-scoped revision gates and
// optional long-poll for visible chat/inbox/task. Approvals stay authoritative,
// downgrade is checked at execution time, cancel clears waiters, reconnect uses afterSeq.
import {bytes} from '../lib/measure.mjs';

export function createKernel({mode = 'current', waitMs = 8000, now = () => Date.now()} = {}) {
  const state = {
    revisions: {progress: 1, inbox: 1, notifications: 1, task: 1},
    active: true, progress: 0, permission: 'bypassPermissions',
    approvals: new Map(), resolved: [], notices: new Map(),
    task: {sessionId: 'task-a', state: 'running', events: []}, seq: 0,
    wake: {active: true, at: 0, nextAtMs: 0, networkAtMs: 0},
  };
  const waiters = new Set();
  const stats = {full: 0, unchanged: 0, timeout: 0, cancelled: 0, waitersMax: 0};
  function finish(waiter, reason) {
    if (waiter.done) return;
    waiter.done = true;
    waiters.delete(waiter);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener('abort', waiter.onAbort);
    if (reason === 'full') waiter.resolve({status: 200, outcome: 'full', body: waiter.build()});
    else if (reason === 'cancelled') {
      stats.cancelled += 1;
      waiter.resolve({status: 499, outcome: 'cancelled', body: {revision: state.revisions[waiter.channel], cancelled: true}});
    } else {
      stats.timeout += 1;
      waiter.resolve(Unchanged(waiter.channel));
    }
  }
  function wakeWaiters() {
    for (const waiter of [...waiters]) {
      if (waiter.kind === 'task') {
        if (state.seq > waiter.afterSeq) finish(waiter, 'full');
      } else if (state.revisions[waiter.channel] > waiter.knownRevision) finish(waiter, 'full');
    }
  }
  function bump(...channels) {
    for (const channel of channels) state.revisions[channel] += 1;
    wakeWaiters();
  }
  function pendingApprovals() {
    const t = now();
    return [...state.approvals.values()].filter(a => a.expiresAtMs > t).map(a => ({
      sessionId: a.sessionId, kind: 'permission', id: a.id, requestId: a.id,
      action: a.action, expiresAtMs: a.expiresAtMs, status: a.status,
    }));
  }
  function progressFull() {
    return {revision: state.revisions.progress, active: state.active ? {id: 'turn-1', progress: state.progress, read: false, widgetDraft: null} : null, terminal: state.active ? 'running' : 'completed'};
  }
  function inboxFull() {
    const pending = pendingApprovals();
    return {revision: state.revisions.inbox, mainSessionId: 'main', active: state.wake.active, requests: pending,
      reports: {total: state.resolved.length, latestAtMs: 0, pending: 0, replies: 0}};
  }
  function notificationsFull() {
    return {revision: state.revisions.notifications, events: [...state.notices.values()], pending: pendingApprovals(), wake: {...state.wake}};
  }
  function taskFull(afterSeq = 0) {
    const events = state.task.events.filter(e => e.seq > afterSeq);
    return {revision: state.revisions.task, mainSessionId: 'main', task: {...state.task, events: undefined, latestSeq: state.seq},
      events, nextCursor: events.length ? events.at(-1).seq : afterSeq, hasMore: false};
  }
  function Unchanged(channel) {
    return {status: 200, outcome: 'unchanged', body: {revision: state.revisions[channel], unchanged: true}};
  }
  function registerWaiter(kind, channel, knownRevision, afterSeq, signal, build) {
    const waiter = {kind, channel, knownRevision, afterSeq, signal, build, done: false, resolve: null, timer: null, onAbort: null};
    const promise = new Promise(resolve => { waiter.resolve = resolve; });
    waiters.add(waiter);
    stats.waitersMax = Math.max(stats.waitersMax, waiters.size);
    waiter.timer = setTimeout(() => finish(waiter, 'timeout'), Math.max(1, waitMs));
    if (signal) {
      waiter.onAbort = () => finish(waiter, 'cancelled');
      if (signal.aborted) waiter.onAbort();
      else signal.addEventListener('abort', waiter.onAbort, {once: true});
    }
    return promise;
  }
  function requestMode(path, wait) {
    if (mode === 'current') return 'current';
    if (mode === 'longpoll' && wait > 0 && path !== '/bunny/notifications') return 'longpoll';
    return 'revision';
  }
  async function handle({path, query = {}, body = {}, signal} = {}) {
    const hasKnown = query.knownRevision !== undefined || body.knownRevision !== undefined;
    const knownRaw = query.knownRevision !== undefined ? query.knownRevision : body.knownRevision;
    const known = hasKnown && Number.isFinite(Number(knownRaw)) ? Number(knownRaw) : null;
    const wait = Number(query.waitMs ?? body.waitMs ?? 0);
    const effective = requestMode(path, wait);
    if (path === '/bunny/progress') {
      if (effective === 'current') { stats.full += 1; return {status: 200, outcome: 'full', body: progressFull()}; }
      if (known === state.revisions.progress) {
        if (effective === 'revision') { stats.unchanged += 1; return Unchanged('progress'); }
        return registerWaiter('generic', 'progress', known, 0, signal, progressFull);
      }
      stats.full += 1; return {status: 200, outcome: 'full', body: progressFull()};
    }
    if (path === '/bunny/task/inbox') {
      if (effective === 'current') { stats.full += 1; return {status: 200, outcome: 'full', body: inboxFull()}; }
      if (known === state.revisions.inbox) {
        if (effective === 'revision') { stats.unchanged += 1; return Unchanged('inbox'); }
        return registerWaiter('generic', 'inbox', known, 0, signal, inboxFull);
      }
      stats.full += 1; return {status: 200, outcome: 'full', body: inboxFull()};
    }
    if (path === '/bunny/notifications') {
      if (mode === 'current' || known !== state.revisions.notifications) { stats.full += 1; return {status: 200, outcome: 'full', body: notificationsFull()}; }
      stats.unchanged += 1;
      return {status: 200, outcome: 'unchanged', body: {revision: state.revisions.notifications, unchanged: true, wake: {...state.wake}}};
    }
    if (path === '/bunny/task') {
      const afterSeq = Number(query.afterSeq || 0);
      if (mode === 'current') { stats.full += 1; return {status: 200, outcome: 'full', body: taskFull(afterSeq)}; }
      if (state.seq > afterSeq) { stats.full += 1; return {status: 200, outcome: 'full', body: taskFull(afterSeq)}; }
      if (effective === 'revision') { stats.unchanged += 1; return Unchanged('task'); }
      return registerWaiter('task', 'task', known ?? 0, afterSeq, signal, () => taskFull(afterSeq));
    }
    return {status: 404, outcome: 'missing', body: {error: 'not_found'}};
  }
  return {
    state, stats, handle,
    get waiters() { return waiters.size; },
    addProgress(n = 1) { state.progress += n; bump('progress'); },
    addApproval({id, sessionId = 'task-a', action = 'deliver_file', expiresAtMs = now() + 60000}) {
      state.approvals.set(id, {id, sessionId, action, expiresAtMs, status: 'pending'});
      state.wake.active = true;
      bump('inbox', 'notifications', 'task');
    },
    resolveApproval(id, decision = 'allow') {
      const a = state.approvals.get(id);
      if (!a) throw Error('approval_missing');
      a.status = decision === 'allow' ? 'claimed' : 'denied';
      state.approvals.delete(id);
      state.resolved.push({id, decision});
      bump('inbox', 'notifications', 'task');
      return a;
    },
    cancelApproval(id) {
      const a = state.approvals.get(id);
      if (!a) throw Error('approval_missing');
      a.status = 'cancelled';
      state.approvals.delete(id);
      bump('inbox', 'notifications', 'task');
      return a;
    },
    expireApprovals() {
      const t = now(); let n = 0;
      for (const [id, a] of state.approvals) if (a.expiresAtMs <= t) { state.approvals.delete(id); n += 1; }
      if (n) bump('inbox', 'notifications', 'task');
      return n;
    },
    downgradeMode(next = 'default') { state.permission = next; bump('inbox'); },
    appendTaskEvent(text) {
      state.seq += 1;
      const e = {eventId: 'task-a:' + state.seq, sessionId: 'task-a', seq: state.seq, type: 'message.assistant', payload: {text}};
      state.task.events.push(e);
      bump('task');
      return e;
    },
    addNotice(n = 1) {
      for (let i = 0; i < n; i++) state.notices.set('notice_' + state.notices.size, {id: 'notice_' + state.notices.size, kind: 'completed', sessionId: 'task-a'});
      bump('notifications');
    },
    terminate() { state.active = false; state.wake.active = false; bump('progress', 'inbox', 'notifications', 'task'); },
  };
}

/** Execution-time auto-grant check. A downgrade never deletes the pending card;
 *  it only makes it manual. */
export function autoGrantAllowed(state, approval) {
  if (!approval || approval.status !== 'pending') return false;
  if (state.permission === 'default') return false;
  if (state.permission === 'auto') return approval.action === 'public_web_navigation';
  return state.permission === 'bypassPermissions' && ['public_web_navigation', 'deliver_file', 'write'].includes(approval.action);
}

// Deterministic design comparison over synthetic streams. Not device data.
// Channel scoping matters: progress bumps progressRevision only, so inbox waiters
// do not wake on every token.
export function comparePolicy({name, durationMs = 60000, tokens = 0, approvals = 0, taskEvents = 0, activeTasks = 0,
  visible = true, locked = false, localFile = false, policy = 'current', waitMs = 8000, latencyMs = 10}) {
  const progressEvents = Array.from({length: tokens}, (_, i) => 1000 + i * Math.floor((durationMs - 2000) / Math.max(1, tokens)));
  const approvalEvents = Array.from({length: approvals}, (_, i) => 5000 + i * 10000);
  const taskEventTimes = Array.from({length: taskEvents}, (_, i) => 2000 + i * 3000);
  let count = 0, bytesTotal = 0;
  const add = (n = 1, b = 0) => { count += n; bytesTotal += n * b; };
  const longPollSchedule = (events, payloadBytes) => {
    let t = 0, idx = 0;
    while (t < durationMs) {
      add(1, payloadBytes);
      while (idx < events.length && events[idx] <= t) idx++;
      if (idx < events.length) { t = Math.min(durationMs, events[idx] + latencyMs); idx++; }
      else t = Math.min(durationMs, t + waitMs + latencyMs);
    }
  };
  // progress endpoint
  if (visible && !locked && policy === 'longpoll_delta') {
    longPollSchedule([...progressEvents, ...approvalEvents, ...taskEventTimes].sort((a, b) => a - b), 94);
  } else if (visible || localFile) {
    const base = locked ? 350 : visible && tokens > 0 ? 350 : 700;
    let t = 0, quiet = 0, pi = 0;
    while (t < durationMs) {
      add(1, 94);
      while (pi < progressEvents.length && progressEvents[pi] <= t) pi++;
      if (!locked && pi < progressEvents.length && progressEvents[pi] <= t + base + latencyMs) {
        quiet = 0; t = progressEvents[pi] + base + latencyMs; pi++;
      } else {
        quiet = Math.min(8, quiet + 1);
        t += (locked ? 350 : quiet >= 8 ? 700 : quiet >= 4 ? 525 : 350) + latencyMs;
      }
    }
  }
  add(1, 10796); // initial full state
  if (policy === 'current' || policy === 'revision_shortpoll' || policy === 'client_fix') {
    for (const at of progressEvents) if (at <= durationMs) add(1, 10796);
  } else if (policy === 'longpoll_delta') {
    for (const at of progressEvents) if (at <= durationMs) add(1, 420);
  }
  // inbox endpoint
  if (visible && !locked && policy === 'longpoll_delta') {
    longPollSchedule(approvalEvents, 52);
  } else if (visible) {
    const n = tokens > 0 && policy === 'current' ? tokens : Math.floor(durationMs / 4000);
    add(n, policy === 'current' || policy === 'client_fix' ? 113 : 52);
  }
  // notifications: native short poll, revision-gated for inbox/notification only.
  const noticeCount = Math.floor(durationMs / 5000);
  add(noticeCount, policy === 'current' ? 85 : 68);
  // task detail: visible only, current fades 650->1000ms.
  if (activeTasks > 0) {
    if (policy === 'longpoll_delta') longPollSchedule(taskEventTimes, 878);
    else {
      let t = 0, quiet = 0;
      while (t < durationMs) {
        add(1, 878); quiet = Math.min(8, quiet + 1);
        t += (quiet >= 8 ? 1000 : quiet >= 4 ? 825 : 650) + latencyMs;
      }
    }
  }
  return {name, policy, durationMs, requests: count, bytes: bytesTotal, visible, locked};
}
