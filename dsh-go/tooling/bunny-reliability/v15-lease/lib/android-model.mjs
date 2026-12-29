// SPDX-License-Identifier: AGPL-3.0-only
// Local deterministic model of Android BunnyBrowser/BrowserLease/BrowserPage.
// No Java/Kotlin or Android toolchain exists in this sandbox; this is a source-derived
// state machine, with anchors checked separately against the tested worktree.

export class VirtualClock {
  constructor() {
    this.now = 0;
    this.seq = 0;
    this.items = [];
    this.errors = [];
  }
  schedule(delay, fn, tag = null) {
    const item = { at: this.now + Math.max(0, delay), seq: ++this.seq, fn, tag, cancelled: false };
    this.items.push(item);
    this.items.sort((a, b) => a.at - b.at || a.seq - b.seq);
    return item;
  }
  post(fn, tag = null) { return this.schedule(0, fn, tag); }
  cancel(item) { if (item) item.cancelled = true; }
  cancelTag(tag) { for (const item of this.items) if (item.tag === tag) item.cancelled = true; }
  to(target) {
    let guard = 0;
    while (true) {
      const item = this.items.find((x) => !x.cancelled && x.at <= target);
      if (!item) break;
      this.items.splice(this.items.indexOf(item), 1);
      this.now = item.at;
      try { item.fn(); } catch (error) { this.errors.push(error); }
      if (++guard > 200000) throw Error('clock_loop');
    }
    this.now = Math.max(this.now, target);
  }
  advance(ms) { this.to(this.now + ms); }
}

export function makeDeferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  const d = { promise, done: false, value: undefined };
  d.complete = (value) => {
    if (d.done) return false;
    d.done = true;
    d.value = value;
    resolve(value);
    return true;
  };
  return d;
}

export class BrowserRetirement {
  constructor() {
    this.generation = 0;
    this.settled = 0;
  }
  get active() { return this.generation === this.settled; }
  ticket() { return this.settled; }
  accepts(ticket) { return ticket === this.generation && ticket === this.settled; }
  invalidate(post, close) {
    const next = ++this.generation;
    post(() => {
      if (this.generation === next) {
        close();
        this.settled = next;
      }
    });
  }
}

const TASK_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ID_RE = /^perm_[a-zA-Z0-9-]{8,64}$/;
const REF_RE = /^e[0-9]{1,10}_[0-9]{1,4}$/;
const UUID_RE = /^[0-9a-f-]{36}$/;

export function publicUrl(url) {
  if (typeof url !== 'string' || url.length > 320 || !/^https:\/\/[a-zA-Z0-9.-]+(?:[/?][!-~]*)?$/.test(url)) throw Error('url');
  const host = new URL(url).hostname;
  if (!host.includes('.') || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || host === '::1') throw Error('url');
  if (/[?&](?:token|access_token|auth|key|code|session|password|signature)=/i.test(url)) throw Error('url');
  return host;
}

export function questionFor(action, input, session = 'a') {
  if (action === 'navigate') {
    const url = input.url;
    publicUrl(url);
    return 'Browser · ' + url + '\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
  }
  if (action === 'locate') {
    const model = input.vision;
    if (typeof model !== 'string' || !/^[a-zA-Z0-9_.:-]{1,80} \/ [a-zA-Z0-9_./:-]{1,120}$/.test(model)) throw Error('vision');
    return 'Browser · 图标定位\n允许发送当前公开网页的图标截图给 ' + model + ' 识别一次？';
  }
  if (action === 'play' || action === 'pause') {
    if (!REF_RE.test(String(input.ref))) throw Error('ref');
    return 'Browser · ' + (action === 'play' ? '播放视频' : '暂停视频') + ' ' + input.ref;
  }
  if (action === 'click') {
    if (!REF_RE.test(String(input.ref))) throw Error('ref');
    return 'Browser · 点击同站链接 ' + input.ref;
  }
  if (action === 'fill') {
    if (!REF_RE.test(String(input.ref))) throw Error('ref');
    return 'Browser · 填写搜索框 ' + input.ref + '「' + input.text + '」';
  }
  if (action === 'select' || action === 'select_option') {
    if (!REF_RE.test(String(input.ref))) throw Error('ref');
    const values = input.values || [];
    if (!Array.isArray(values) || values.length !== 1) throw Error('values');
    return 'Browser · 选择选项 ' + input.ref + '「' + values[0] + '」';
  }
  if (action === 'back' || action === 'forward' || action === 'reload') {
    const name = action === 'back' ? '后退' : action === 'forward' ? '前进' : '重新加载';
    return 'Browser · ' + name + '\n仅限当前网站的公开页面';
  }
  if (['inspect', 'scroll', 'query', 'wait', 'flow'].includes(action)) return null;
  throw Error('unknown_browser_action');
}

export class BrowserCommand {
  constructor(session, action, input = {}) {
    if (!TASK_RE.test(String(session))) throw Error('session');
    this.session = session;
    this.action = action;
    this.input = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const keys = Object.keys(this.input).sort().join(',');
    if (action === 'navigate') {
      if (keys !== 'url') throw Error('input');
      publicUrl(this.input.url);
      this.question = questionFor(action, this.input, session);
    } else if (action === 'inspect') {
      if (keys) throw Error('input');
      this.question = null;
    } else if (action === 'scroll') {
      if (keys !== 'direction' || !['up', 'down'].includes(this.input.direction)) throw Error('input');
      this.question = null;
    } else if (action === 'query') {
      if (!['text', 'rows', 'semantic'].includes(this.input.kind)) throw Error('input');
      this.question = null;
    } else if (action === 'wait') {
      this.question = null;
    } else if (action === 'flow') {
      if (!Array.isArray(this.input.steps) || this.input.steps.length < 1 || this.input.steps.length > 6) throw Error('steps');
      this.question = null;
    } else {
      this.question = questionFor(action, this.input, session);
      if (action === 'click' || action === 'play' || action === 'pause') {
        if (keys !== 'ref') throw Error('input');
      } else if (action === 'back' || action === 'forward' || action === 'reload') {
        if (keys) throw Error('input');
      }
    }
    this.ref = this.input.ref || '';
  }
}

export class BrowserLease {
  constructor(clock) {
    this.clock = clock;
    this.grant = null;
    this.needsInspect = false;
    this.used = new Set();
    this.owner = null;
    this.manual = false;
    this.generation = 0;
    this.token = null;
  }
  occupied(task) {
    return (this.owner != null && this.owner !== task) || ((this.grant?.until ?? -1) > this.clock.now);
  }
  approve(task, id, question) {
    if (this.needsInspect || this.manual || !(this.owner == null || this.owner === task)) throw Error('lease_owner');
    if (!TASK_RE.test(task)) throw Error('task');
    if (!ID_RE.test(id)) throw Error('id');
    if (typeof question !== 'string' || !question.startsWith('Browser · ') || question.length > 490 || this.used.has(id)) throw Error('question');
    if ((this.grant?.until ?? -1) > this.clock.now) throw Error('grant_active');
    this.grant = { task, id, question, until: this.clock.now + 30000 };
  }
  revoke(id) { if (this.grant?.id === id) this.grant = null; }
  matches(task, lease) { return this.owner === task && this.token === lease; }
  release(task, lease, terminal = false) {
    if (!this.matches(task, lease) || (this.manual && !terminal)) return false;
    this.clear();
    return true;
  }
  claim(cmd, id, lease = null) {
    if (this.manual || !(cmd.session === this.owner || (this.owner == null && cmd.action === 'navigate'))) throw Error('claim_session');
    if (!(this.owner == null || this.token === lease)) throw Error('claim_token');
    if (this.needsInspect && cmd.action !== 'inspect') throw Error('inspect_required');
    if (cmd.question != null) {
      const g = this.grant;
      if (!g || g.task !== cmd.session || g.id !== id || g.question !== cmd.question || !(this.clock.now < g.until)) throw Error('grant');
      this.grant = null;
      this.used.add(g.id);
    } else if (id != null) throw Error('unexpected_approval');
    this.token = lease;
    this.owner = cmd.session;
    return ++this.generation;
  }
  controls(ticket) { return !this.manual && this.owner != null && this.generation === ticket; }
  inspected(ticket) {
    if (!this.controls(ticket)) throw Error('controls');
    this.needsInspect = false;
  }
  handoff(toUser) {
    if (!(this.owner != null && this.manual !== toUser)) throw Error('handoff');
    this.needsInspect = true;
    this.manual = toUser;
    this.invalidate();
  }
  invalidate() { this.generation++; this.grant = null; }
  clear() { this.invalidate(); this.owner = null; this.token = null; this.manual = false; this.needsInspect = false; }
}

class ModelPage {
  constructor(owner, origin, onStatus) {
    this.owner = owner;
    this.origin = origin;
    this.onStatus = onStatus;
    this.id = ++owner.pagesCreated;
    this.webId = ++owner.webViewsCreated;
    this.closed = false;
    this.failed = false;
    this.ready = false;
    this.manual = false;
    this.touched = false;
    this.paused = false;
    this.progress = 0;
    this.document = 0;
    this.committedUrl = null;
    this.currentUrl = null;
    this.attached = false;
    this.width = 0;
    this.height = 0;
    this.parent = null;
    this.mediaPaused = 0;
    this.networkCancel = 0;
    this.deadline = null;
  }
  get pendingUrl() { return !this.ready ? (this.currentUrl || null) : null; }
  get canShareIcons() { return !this.closed && !this.touched && !this.manual && this.ready && this.attached; }
  get isShown() { return this.attached && this.owner.activity != null; }
  setManual(value) {
    this.manual = value;
    if (value) this.touched = true;
  }
  changed(status) { if (!this.closed) this.onStatus(status); }
  pauseMedia() { if (!this.closed) this.mediaPaused++; }
  pause() {
    this.pauseMedia();
    this.paused = true;
    this.networkCancel++;
  }
  resume() { this.paused = false; }
  clearDeadline() {
    if (this.deadline) this.owner.clock.cancel(this.deadline);
    this.deadline = null;
  }
  fail(reason) {
    if (this.closed || this.failed) return;
    this.clearDeadline();
    this.failed = true;
    this.ready = false;
    this.networkCancel++;
    this.changed(reason);
  }
  interrupt() {
    if (!this.failed && !this.ready) this.fail('interrupted');
  }
  open(url) {
    if (this.closed) throw Error('closed');
    this.clearDeadline();
    this.networkCancel++;
    this.currentUrl = url;
    this.committedUrl = null;
    const serial = ++this.document;
    this.ready = false;
    this.failed = false;
    this.progress = 0;
    if (serial > 1) {
      this.owner.webViewsDestroyed++;
      this.webId = ++this.owner.webViewsCreated;
    }
    this.changed('loading');
    this.deadline = this.owner.clock.schedule(10000, () => {
      if (this.document === serial && !this.ready) this.fail('timeout');
    });
    const delay = this.owner.loadDelayMs;
    this.owner.clock.schedule(delay, () => {
      if (this.closed || this.document !== serial || this.failed) return;
      this.committedUrl = url;
      this.progress = 100;
      this.ready = true;
      this.changed('ready');
    });
  }
  retry() {
    if (!this.failed) throw Error('not_failed');
    const url = this.currentUrl;
    this.failed = false;
    this.open(url);
  }
  destroy() {
    if (this.closed) return;
    this.pauseMedia();
    this.closed = true;
    this.clearDeadline();
    this.networkCancel++;
    this.owner.webViewsDestroyed++;
    if (this.parent) { this.parent.child = null; this.parent = null; }
    this.attached = false;
    this.width = 0;
    this.height = 0;
  }
  rendererGone() {
    if (this.closed) return true;
    this.failed = true;
    this.ready = false;
    this.changed('gone');
    return true;
  }
}

export class NativeBrowser {
  constructor(clock, options = {}) {
    this.clock = clock;
    this.settings = { enabled: options.enabled !== false, vision: options.vision !== false, containsEnabled: options.containsEnabled !== false };
    this.retirement = new BrowserRetirement();
    this.lease = new BrowserLease(clock);
    this.activity = null;
    this.page = null;
    this.events = null;
    this.running = null;
    this.step = null;
    this.action = null;
    this.phase = 'loading';
    this.epoch = 0;
    this.revision = 0;
    this.slots = [];
    this.seenRefs = new Map();
    this.handback = false;
    this.approvedPage = null;
    this.instance = 0;
    this.stateLog = [];
    this.pagesCreated = 0;
    this.webViewsCreated = 0;
    this.webViewsDestroyed = 0;
    this.expireTimer = null;
    this.mediaPaused = 0;
    this.loadDelayMs = options.loadDelayMs ?? 60;
    this.evalDelayMs = options.evalDelayMs ?? 30;
    this._evalDelayOnce = null;
    this.onState = options.onState || null;
    this.listeners = [];
  }
  get enabled() { return this.retirement.active && this.settings.enabled === true; }
  get vision() { return this.settings.vision === true; }
  get interactive() { return true; }
  preferences() {
    return { enabled: this.enabled, vision: this.vision, publicAuto: this.enabled && this.settings.containsEnabled === true };
  }
  failure(code) { return { browser: true, ok: false, error: code }; }
  state() {
    const page = this.page;
    return {
      task: this.lease.owner,
      host: page?.origin ?? null,
      instance: this.instance,
      pendingUrl: page?.pendingUrl ?? null,
      committedUrl: page?.committedUrl ? page.committedUrl.split('?')[0].split('#')[0].slice(0, 320) : null,
      manual: this.lease.manual,
      handback: this.handback,
      phase: this.activity == null ? 'paused' : this.phase,
      revision: this.revision,
      step: this.step,
      progress: page?.progress ?? 0,
      action: this.action,
      failed: page?.failed ?? null,
      back: false,
      forward: false,
      interactive: true,
    };
  }
  publish() {
    this.revision++;
    const s = this.state();
    this.stateLog.push({ at: this.clock.now, revision: this.revision, state: s });
    if (this.onState) this.onState(s);
    for (const fn of this.listeners) fn(s);
    return s;
  }
  registerEventSink(fn) { this.listeners.push(fn); }
  attach(host) {
    if (this.expireTimer) { this.clock.cancel(this.expireTimer); this.expireTimer = null; }
    this.activity = host;
    this.page?.resume();
    this.publish();
  }
  detach(host) {
    if (this.activity !== host) return;
    this.activity = null;
    if (host.isFinishing || host.isChangingConfigurations) {
      this.close();
    } else {
      this.lease.invalidate();
      this.interrupt('browser_paused');
      this.page?.pause();
      if (this.page) {
        this.expireTimer = this.clock.schedule(120000, () => {
          if (this.activity == null && this.page != null) this.close();
        });
      }
      this.publish();
    }
  }
  retire() {
    this.retirement.invalidate(
      (work) => this.clock.post(work, 'retire-main'),
      () => this.close()
    );
  }
  close() {
    if (this.expireTimer) { this.clock.cancel(this.expireTimer); this.expireTimer = null; }
    this.interrupt('browser_stopped');
    this.handback = false;
    this.lease.clear();
    this.seenRefs.clear();
    const old = this.page;
    this.page = null;
    if (old) old.destroy();
    this.publish();
  }
  interrupt(code) {
    this.approvedPage = null;
    if (this.running) this.clock.cancelTag(this.running);
    const running = this.running;
    this.running = null;
    this.step = null;
    this.action = null;
    this.seenRefs.clear();
    if (running) running.complete(this.failure(code));
    this.page?.interrupt();
  }
  mount() {
    const view = this.page;
    if (!view) return;
    const target = [...this.slots].reverse().find((s) => s.task === this.lease.owner)?.box ?? null;
    if (target == null && view.parent != null) {
      view.pauseMedia();
      this.mediaPaused++;
    }
    if (view.parent === target) return;
    if (view.parent) view.parent.child = null;
    view.parent = target;
    if (target) {
      target.child = view;
      view.attached = true;
      view.width = 360;
      view.height = 640;
    } else {
      view.attached = false;
      view.width = 0;
      view.height = 0;
    }
  }
  createSlot(task) {
    return { task, attached: false, box: { child: null } };
  }
  attachSlot(slot) {
    this.slots = this.slots.filter((s) => s !== slot);
    this.slots.push(slot);
    slot.attached = true;
    this.mount();
  }
  detachSlot(slot) {
    this.slots = this.slots.filter((s) => s !== slot);
    slot.attached = false;
    this.mount();
  }
  navigate(host, url) {
    const origin = publicUrl(url);
    const previous = this.page;
    let view = previous && previous.origin === origin ? previous : null;
    if (!view) {
      const ref = { page: null };
      let lastDocument = -1;
      const created = new ModelPage(this, origin, (status) => {
        if (ref.page != null && this.page === ref.page) {
          if (status === 'gone') {
            this.close();
          } else {
            if (status !== 'progress') this.phase = status;
            if (status === 'loading') {
              const serial = ref.page.document;
              if (lastDocument !== serial) {
                lastDocument = serial;
                this.instance++;
                this.seenRefs.clear();
              }
            }
            this.publish();
          }
        }
      });
      ref.page = created;
      view = created;
    }
    if (view !== previous) {
      this.page = view;
      if (previous) previous.destroy();
      this.mount();
    }
    view.setManual(this.lease.manual);
    view.open(url);
  }
  ui(method, args = {}) {
    const task = args.task;
    switch (method) {
      case 'browserSettings': return this.preferences();
      case 'browserConfigure': {
        if (!this.activity) throw Error('no_activity');
        const key = args.key;
        if (key !== 'enabled' && key !== 'vision') throw Error('key');
        const value = args.value === true;
        this.settings[key] = value;
        if (!value) this.close();
        return this.preferences();
      }
      case 'browserClear': {
        if (!this.activity) throw Error('no_activity');
        this.close();
        return this.preferences();
      }
      case 'browserState': return this.state();
      case 'browserClose': {
        if (this.lease.owner == null) return true;
        if (!(task === this.lease.owner && (args.instance == null || args.instance === this.instance))) throw Error('close_owner');
        this.close();
        return true;
      }
      case 'browserTarget': {
        if (!(this.enabled && this.lease.owner === task && !this.lease.manual)) throw Error('target');
        if (!this.seenRefs.has(args.ref)) throw Error('target');
        return this.seenRefs.get(args.ref);
      }
      case 'browserApprove': {
        if (!this.enabled) throw Error('disabled');
        if (!this.activity) throw Error('no_activity');
        if (args.automatic === true && this.lease.occupied(task)) return 'occupied';
        const question = args.question;
        if (question.startsWith('Browser · 图标定位')) {
          if (!(this.vision && task === this.lease.owner && this.page?.canShareIcons === true && (this.running == null || this.running.done))) throw Error('locate');
        }
        if (!question.includes('\n')) {
          const ref = question.split('「')[0].split(' ').pop();
          if (!(this.lease.owner === task && this.seenRefs.has(ref))) throw Error('approve_ref');
        }
        if (question.endsWith('\n仅限当前网站的公开页面')) {
          if (!(this.lease.owner === task && this.page?.ready === true)) throw Error('approve_page');
        }
        this.lease.approve(task, args.id, question);
        this.approvedPage = question.startsWith('Browser · 图标定位') ? { generation: this.lease.generation, document: this.page.document } : null;
        return true;
      }
      case 'browserRevoke': this.lease.revoke(args.id); return true;
      default: {
        if (task == null || task !== this.lease.owner || !this.activity) throw Error('owner_activity');
        if (args.instance != null && args.instance !== this.instance) throw Error('instance');
        const view = this.page;
        if (!view) throw Error('page');
        if (method === 'browserTake' || method === 'browserReturn') {
          const manual = method === 'browserTake';
          if (!this.enabled) throw Error('disabled');
          if (!manual) {
            if (!(args.instance != null && args.host === view.origin)) throw Error('return_host');
            if (!(view.ready && !view.failed && view.manual)) throw Error('return_page');
            const committed = (view.committedUrl || '').split('#')[0];
            if (!(view.currentUrl?.split('#')[0] === committed && publicUrl(committed) === view.origin)) throw Error('return_url');
            if (this.phase === 'user_gesture_required' || this.phase === 'protected_page') this.phase = 'ready';
          } else {
            view.pauseMedia();
          }
          this.lease.handoff(manual);
          this.interrupt(manual ? 'user_control' : 'browser_stopped');
          this.handback = !manual;
          view.setManual(manual);
          this.publish();
        } else if (method === 'browserNavigate' || method === 'browserStopLoading') {
          if (!(this.enabled && this.lease.manual && args.instance != null)) throw Error('manual');
          if (method === 'browserNavigate') {
            publicUrl(args.url);
            this.lease.invalidate();
            this.interrupt('user_control');
            this.navigate(this.activity, args.url);
          } else {
            if (!(view.ready === false && view.failed === false)) throw Error('stop');
            this.lease.invalidate();
            this.interrupt('user_control');
          }
        } else if (method === 'browserBack' || method === 'browserForward' || method === 'browserReload') {
          if (!this.lease.manual) throw Error('manual');
          view.retry?.();
        } else if (method === 'browserRetry') {
          if (!view.failed) throw Error('retry');
          this.lease.invalidate();
          this.interrupt('browser_stopped');
          view.retry();
        } else {
          throw Error('unknown_method');
        }
        return true;
      }
    }
  }
  command(web, cancelled = () => false) {
    const stamp = this.retirement.ticket();
    const d = makeDeferred();
    this.clock.post(() => this._handleCommand(web, cancelled, stamp, d), 'command-main');
    this.clock.schedule(12000, () => {
      if (d.done) return;
      this.clock.post(() => { if (this.running === d) this.interrupt('browser_timeout'); }, 'command-timeout-interrupt');
      d.complete(this.failure('browser_timeout'));
    });
    return d.promise;
  }
  _completeReply(d, value) {
    const wasRunning = this.running === d;
    const completed = d.complete(value);
    if (completed && wasRunning) {
      this.clock.post(() => {
        if (this.running === d) {
          this.running = null;
          this.step = null;
          this.action = null;
          this.publish();
        }
      }, 'reply-cleanup');
    }
    return completed;
  }
  _handleCommand(web, cancelled, stamp, d) {
    try {
      if (!this.retirement.accepts(stamp)) { d.complete(this.failure('browser_stopped')); return; }
      if (Object.keys(web).length === 1 && web.browser === 'status') {
        d.complete({ ...this.preferences(), browser: true });
        return;
      }
      if (web.browser === 'close') {
        if (Object.keys(web).length !== 4 || Object.keys(web.input || {}).length !== 0) throw Error('close_shape');
        const task = web.session;
        const token = web.lease;
        let response;
        if (cancelled() || d.done) response = this.failure('browser_stopped');
        else if (this.lease.owner == null) response = { ok: true, alreadyClosed: true };
        else if (!this.lease.matches(task, token)) response = this.failure('not_owner');
        else if (this.lease.manual) response = this.failure('user_control');
        else { this.close(); response = { ok: true }; }
        response.browser = true;
        response.closed = response.ok === true;
        d.complete(response);
        return;
      }
      if (web.browser === 'release') {
        if (Object.keys(web).length !== 3) throw Error('release_shape');
        if (this.lease.release(web.session, web.lease, true)) this.close();
        d.complete({ browser: true, ok: true });
        return;
      }
      if (!this.enabled) throw Error('disabled');
      const cmd = new BrowserCommand(web.session, web.browser, web.input);
      const id = Object.prototype.hasOwnProperty.call(web, 'approval') ? web.approval : null;
      const token = web.lease;
      if (typeof token !== 'string' || !UUID_RE.test(token)) throw Error('token');
      if (Object.keys(web).length !== (id == null ? 4 : 5)) throw Error('shape');
      const host = this.activity;
      if (!host) throw Error('no_activity');
      if (cancelled() || d.done) { d.complete(this.failure('browser_stopped')); return; }
      if (this.lease.manual) { d.complete(this.failure('user_control')); return; }
      if (this.running && !this.running.done) { d.complete(this.failure('browser_busy')); return; }
      if (cmd.action === 'locate') {
        if (!this.vision) throw Error('vision');
        if (!(this.page?.canShareIcons === true && this.approvedPage && this.approvedPage.generation === this.lease.generation && this.approvedPage.document === this.page.document)) throw Error('locate');
      }
      const ticket = this.lease.claim(cmd, id, token);
      this.approvedPage = null;
      this.running = d;
      this.action = cmd.action;
      if (cmd.action === 'navigate') this.navigate(host, cmd.input.url);
      this.publish();
      const op = new ModelOperation(this, cmd, ticket, this.page, d, cancelled);
      op.start();
    } catch (error) {
      if (this.page == null && this.lease.owner != null) this.close();
      if (!d.done) this._completeReply(d, this.failure('browser_unavailable'));
    }
  }
  _nextEvalDelay() {
    if (this._evalDelayOnce != null) {
      const v = this._evalDelayOnce;
      this._evalDelayOnce = null;
      return v;
    }
    return this.evalDelayMs;
  }
  _simulateEval(action, view, params) {
    if (action === 'inspect' || action === 'query') {
      const ref = 'e' + params.epoch + '_1';
      return {
        text: 'Example Domain',
        title: 'Example',
        elements: [{ ref, kind: 'link', label: 'More information' }],
        rows: [],
        probe: [],
      };
    }
    if (action === 'scroll') return { x: 0.5, y: 0.7, edge: false };
    if (action === 'locate') return { icons: [], elements: [], title: '', text: '', aspect: 0.5 };
    return { requested: action };
  }
}

class ModelOperation {
  constructor(native, cmd, ticket, view, reply, cancelled) {
    this.native = native;
    this.cmd = cmd;
    this.ticket = ticket;
    this.view = view;
    this.reply = reply;
    this.cancelled = cancelled;
    this.excerpts = [];
    this.planDeadline = native.clock.now + 9600;
  }
  live() {
    if (this.reply.done) return false;
    const n = this.native;
    if (!n.enabled || !n.lease.controls(this.ticket) || this.cancelled() || n.page !== this.view || n.activity == null) {
      const code = n.lease.manual ? 'user_control' : 'browser_stopped';
      this.kill(code);
      return false;
    }
    return true;
  }
  kill(code) {
    if (this.native.running === this.reply) this.native.interrupt(code);
    if (!this.reply.done) this.reply.complete(this.native.failure(code));
  }
  later(ms, block) {
    this.native.clock.schedule(ms, () => {
      if (this.live()) {
        try { block(); } catch (error) {
          if (!this.reply.done) this.native._completeReply(this.reply, this.native.failure('browser_unavailable'));
        }
      }
    }, this.reply);
  }
  whenReady(block) {
    if (this.view.failed) {
      if (!this.reply.done) this.native._completeReply(this.reply, this.native.failure('page_' + this.native.phase));
      return;
    }
    if (!this.view.ready || !this.view.attached || this.view.width <= 0 || this.view.height <= 0) {
      this.later(100, () => this.whenReady(block));
    } else {
      block();
    }
  }
  eval(action, commit, input, hints, next) {
    if (!this.live()) return;
    const n = this.native;
    const v = this.view;
    if (!(v.attached && v.isShown && v.ready)) throw Error('not_attached');
    const current = (v.currentUrl || '').split('#')[0];
    if (publicUrl(current) !== v.origin) throw Error('origin');
    const committed = (v.committedUrl || '').split('#')[0];
    if (current !== committed) throw Error('committed');
    const doc = v.document;
    const params = { action, input, commit, epoch: ++n.epoch, committed };
    if (n.handback) {
      if (action !== 'inspect') throw Error('handback');
      params.handback = true;
    }
    if (hints != null) params.hints = hints;
    const delay = n._nextEvalDelay();
    n.clock.schedule(delay, () => {
      if (!this.live()) return;
      try {
        if (doc !== v.document || !v.ready || (v.currentUrl || '').split('#')[0] !== committed) throw Error('changed');
        const data = n._simulateEval(action, v, params);
        next(data);
      } catch (error) {
        if (!this.reply.done) this.native._completeReply(this.reply, n.failure('page_changed_or_protected'));
      }
    }, this.reply);
  }
  inspect() {
    this.whenReady(() => this.eval('inspect', false, this.cmd.input, null, (data) => this.finish(data)));
  }
  finish(data) {
    const n = this.native;
    this.view = this.view;
    n.seenRefs.clear();
    for (const el of data.elements || []) n.seenRefs.set(el.ref, el.label);
    if (this.cmd.action === 'inspect' || this.cmd.action === 'query') {
      try { n.lease.inspected(this.ticket); } catch (error) {
        if (!this.reply.done) n._completeReply(this.reply, n.failure('browser_unavailable'));
        return;
      }
      n.handback = false;
    }
    const output = {
      browser: true, ok: true, host: this.view.origin,
      text: data.text ?? '', title: data.title ?? '',
      canGoBack: false, canGoForward: false, elements: data.elements || [],
    };
    n._completeReply(this.reply, output);
  }
  start() {
    this.whenReady(() => {
      const a = this.cmd.action;
      if (a === 'navigate' || a === 'inspect' || a === 'query' || a === 'wait' || a === 'flow') {
        this.inspect();
      } else if (a === 'scroll') {
        this.eval('scroll', false, this.cmd.input, null, (point) => {
          this.native.clock.schedule(0, () => {
            if (this.live()) this.inspect();
          }, this.reply);
        });
      } else if (a === 'locate') {
        this.eval('locate', false, this.cmd.input, null, (data) => this.finish(data));
      } else {
        this.inspect();
      }
    });
  }
}

export const UUIDS = {
  main: '11111111-1111-4111-8111-111111111111',
  t1: '22222222-2222-4222-8222-222222222222',
  t2: '33333333-3333-4333-8333-333333333333',
  t3: '44444444-4444-4444-8444-444444444444',
  t4: '55555555-5555-4555-8555-555555555555',
};
