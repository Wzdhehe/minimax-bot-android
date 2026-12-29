// SPDX-License-Identifier: AGPL-3.0-only
// Offline client model mirroring the relevant parts of BunnyHomeState
// (dsh-go/app/lib/bunny/bunny_home.dart) and bunny_timeline.dart for
// deterministic V16 measurements. This is JavaScript mirroring; it is NOT
// executed Flutter/Dart and does not report device frames or power.

const HISTORY_BRIDGE_MAX_PAGES = 20;
const HISTORY_BRIDGE_MAX_ROWS = 600;
const TIMELINE_GAP_MS = 5 * 60 * 1000;
const MAX_TIME_MS = 8640000000000000;

function sameUtcDay(a, b) {
  return a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate();
}

function isTemporary(row) {
  const id = row && row.id;
  return Boolean(row && (row._pending === true || (row._error !== undefined && row._error !== null) ||
    (typeof id === 'string' && id.startsWith('local-'))));
}

export class BunnyHomeModel {
  constructor({ server, metrics, viewportRows = 12 }) {
    this.server = server;
    this.metrics = metrics;
    this.viewportRows = viewportRows;
    this._messages = [];
    this.history = null;
    this.nextCursor = null;
    this.data = null;
    this.busy = false;
    this.failed = false;
    this.sending = false;
    this.waiting = false;
    this.activeRead = false;
    this.loadingOlder = false;
    this.activeId = null;
    this.progressCount = 0;
    this.generation = 0;
    this._paging = null;
    this.draftText = '';
    this.scrolledAway = false;
    this.mountedRows = new Set();
    this.lastRender = { visible: 0, rowCount: 0, itemCount: 0, loaded: 0, regular: 0, tail: 0, approvals: 0 };
    this._quiet = 0;
    this._taskInboxSeconds = 4;
    this._confirmedIdle = 0;
    this._taskInboxFetching = false;
    this._inboxTrailing = false;
    this._taskReportBaseline = null;
    this._mainSession = null;
    this._segment = 0;
    this._unreadIds = new Set();
    this.unreadCount = 0;
    this.unreadBoundary = null;
    this._quotePending = null;
    this._quoteLinks = new Map();
    this._steer = null;
    this._steerRetry = null;
    this._steerBusy = false;
    this._localSeq = 0;
    this._seek = 0;
    this._seeking = false;
    this._pivot = null;
    this._pivotRevision = 0;
    this.selectedId = null;
    this.selectedProject = null;
    this._dispatchProject = null;
    this._references = {};
    this._titles = {};
    this._expandedFiles = new Set();
    this._expandedReplies = new Set();
    this._expandedOutgoing = new Set();
    this._taskRequests = [];
    this._lastPayload = null;
    this._payloads = new Map();
    this._arrivals = new Set();
    this._pollScheduled = 0;
    this._pollTurn = null;
    this._lastPollDelayMs = 0;
    this._lastProjectTurn = null;
    this._lastRequest = null;
    this._lastPayload2 = null;
    this.visibilityEpoch = 0;
    this.covered = false;
    this.localTurnAuthorized = false;
    this.backgrounded = false;
    this._readingState = null;
    this._resumeDue = false;
    this._progressInFlight = false;
    this._progressDue = null;
    this._lastError = null;
    this.metrics.client.viewportRows = viewportRows;
    this.resetMetricsFields();
  }

  get messages() { return this._messages; }
  set messages(value) { this._messages = value; this.history = null; }

  ready() {
    return this.data !== null && !this.busy && !this.failed;
  }

  resetMetricsFields() {
    // ensure optional slots exist in metrics.client
    const c = this.metrics.client;
    for (const key of [
      'loads', 'connects', 'loadDiscarded', 'overlapChecks', 'fetchOlderCalls', 'historyDiscarded',
      'mergeLatestCalls', 'mergeOlderCalls', 'mergeRowsScanned', 'indexBuilds', 'indexRowsVisited',
      'timelineCalls', 'timelineRowsScanned', 'timelineMarks', 'unreadCalls', 'unreadRowsScanned',
      'unreadClears', 'anchorScans', 'anchorRowsScanned', 'quoteReconciles', 'quoteRowsScanned',
      'copiedRows', 'arrivalChecks', 'arrivalMarks', 'setStateCalls', 'builds', 'renderedVisibleRows',
      'renderedCumulative', 'renderCandidates', 'bridgeCalls', 'bridgePages', 'bridgeRowsFetched',
      'bridgeRowsDiscarded', 'bridgeRowsScanned', 'bridgeKnownBuilds', 'progressPolls',
      'sidebarReloads', 'taskInboxCalls', 'sessionResets', 'pickerClears', 'resetRefsCalls',
      'rowCacheClears', 'steeringSubmits', 'draftClears', 'locateWalks', 'locatePages',
      'pollSchedules', 'lastPollDelayMs', 'progressPaceResets', 'endTurns', 'viewportRows',
      'staleDiscarded',
    ]) {
      if (typeof c[key] !== 'number') c[key] = 0;
    }
  }

  async call(action, body) {
    const c = this.metrics;
    let reqBody = body;
    if (action === 'send' && body && typeof body === 'object' && body.timezone === undefined) {
      reqBody = Object.assign({}, body, { timezone: 'UTC' });
    }
    const hasBody = reqBody !== undefined && reqBody !== null;
    const reqText = hasBody ? JSON.stringify(reqBody) : null;
    const reqBytes = reqText ? Buffer.byteLength(reqText, 'utf8') : 0;
    c.requests++;
    c.requestBytes += reqBytes;
    if (!c.byEndpoint[action]) c.byEndpoint[action] = { requests: 0, requestBytes: 0, responseBytes: 0 };
    const ep = c.byEndpoint[action];
    ep.requests++;
    ep.requestBytes += reqBytes;
    let response;
    if (action === 'state' && this.server.gateNextState && this._gateStatePreview) {
      // Optional late-response simulation: headers/body arrive later, but the
      // response snapshot was produced by the server before the gate.
      response = await this.server.respond(action, reqBody);
    } else {
      response = await this.server.respond(action, reqBody);
    }
    const text = response && typeof response.text === 'string' ? response.text : 'null';
    const bytes = Buffer.byteLength(text, 'utf8');
    c.responseBytes += bytes;
    ep.responseBytes += bytes;
    const status = response && typeof response.status === 'number' ? response.status : 200;
    if (status !== 200) {
      if (status === 409) {
        c.parses++;
        c.parseBytes += bytes;
        let err = null;
        try { err = JSON.parse(text); } catch (_) {}
        this._lastError = err && err.error ? err.error : 'conflict';
      } else {
        this._lastError = 'http_' + String(status);
      }
      throw new Error(this._lastError || 'http_error');
    }
    c.parses++;
    c.parseBytes += bytes;
    return JSON.parse(text);
  }

  timelineMarks(messages) {
    const c = this.metrics.client;
    c.timelineCalls++;
    const marks = new Map();
    let previousMs = null;
    for (const row of messages) {
      c.timelineRowsScanned++;
      const value = row ? row.createdAtMs : undefined;
      if (!(typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_TIME_MS)) continue;
      const id = '' + row.id;
      let mark = false;
      if (previousMs === null) mark = true;
      else {
        const prevDate = new Date(previousMs);
        const date = new Date(value);
        if (!sameUtcDay(prevDate, date)) mark = true;
        else if (Math.abs(value - previousMs) >= TIMELINE_GAP_MS) mark = true;
      }
      if (mark) {
        marks.set(id, { id, createdAtMs: value, previousMs });
        c.timelineMarks++;
      }
      previousMs = value;
    }
    return marks;
  }

  buildHistoryIndex(messages) {
    const c = this.metrics.client;
    c.indexBuilds++;
    const marks = this.timelineMarks(messages);
    const committed = new Set();
    const regular = [];
    const approvals = [];
    const positions = new Map();
    for (const row of messages) {
      c.indexRowsVisited++;
      const id = '' + row.id;
      if (row._pending !== true && (row._error === undefined || row._error === null) && !id.startsWith('local-')) committed.add(id);
      const ask = row.ask;
      if (ask && typeof ask === 'object' && ask.permission && typeof ask.permission === 'object' && ask.status === 'pending') {
        approvals.push(row);
      } else if (row.permissionDecision !== true) {
        positions.set(id, regular.length);
        regular.push(row);
      }
    }
    return { marks, committed, regular, approvals, positions, rows: messages.length };
  }

  mergeBunnyLatest(current, latest, currentCursor, latestCursor) {
    const c = this.metrics.client;
    c.mergeLatestCalls++;
    const count = (n) => { c.mergeRowsScanned += n; };
    const currentRows = [];
    for (const row of current) {
      count(1);
      if (!isTemporary(row)) currentRows.push(row);
    }
    const latestRows = [];
    const latestIds = new Set();
    for (const row of latest) {
      count(1);
      if (isTemporary(row)) continue;
      const id = '' + row.id;
      if (!latestIds.has(id)) { latestIds.add(id); latestRows.push(row); }
    }
    if (!latestRows.length) return { messages: [], nextCursor: latestCursor === undefined ? null : latestCursor };
    let anchor = -1;
    for (let i = 0; i < currentRows.length; i++) {
      count(1);
      if (latestIds.has('' + currentRows[i].id)) { anchor = i; break; }
    }
    if (anchor < 0) return { messages: latestRows, nextCursor: latestCursor === undefined ? null : latestCursor };
    const older = currentRows.slice(0, anchor);
    const prefix = [];
    const prefixIds = new Set();
    for (const row of older) {
      count(1);
      const id = '' + row.id;
      if (!latestIds.has(id) && !prefixIds.has(id)) { prefixIds.add(id); prefix.push(row); }
    }
    return {
      messages: [...prefix, ...latestRows],
      nextCursor: prefix.length ? (currentCursor === undefined ? null : currentCursor) : (latestCursor === undefined ? null : latestCursor),
    };
  }

  mergeBunnyOlder(current, older, nextCursor) {
    const c = this.metrics.client;
    c.mergeOlderCalls++;
    const seen = new Set();
    for (const row of current) {
      c.mergeRowsScanned++;
      seen.add('' + row.id);
    }
    const fresh = [];
    for (const row of older) {
      c.mergeRowsScanned++;
      const id = '' + row.id;
      if (!seen.has(id)) { seen.add(id); fresh.push(row); }
    }
    return { messages: [...fresh, ...current], nextCursor: nextCursor === undefined ? null : nextCursor };
  }

  unreadClear() {
    this._unreadIds.clear();
    this.unreadCount = 0;
    this.unreadBoundary = null;
    this.metrics.client.unreadClears++;
  }

  unreadReconcile(latest, previous, options) {
    const c = this.metrics.client;
    c.unreadCalls++;
    for (const id of Array.from(this._unreadIds)) {
      c.unreadRowsScanned++;
      if (!options.present.has(id)) this._unreadIds.delete(id);
    }
    if (!options.reading) { this.unreadClear(); return; }
    let appended = false;
    for (const row of latest) {
      c.unreadRowsScanned++;
      const id = row && row.id;
      if (typeof id !== 'string' || !id) continue;
      if (previous.has(id)) continue;
      if (!options.present.has(id)) continue;
      if (row.role !== 'assistant') continue;
      if (row._stream === true || row._pending === true) continue;
      if (row.reportReply !== undefined && row.reportReply !== null) continue;
      if (row.permissionDecision === true) continue;
      if (row.ask !== undefined && row.ask !== null) continue;
      if (row.failure !== undefined && row.failure !== null) continue;
      const textEmpty = !(typeof row.text === 'string' && row.text.trim().length > 0);
      if (textEmpty && (row.files === undefined || row.files === null) && (row.taskReport === undefined || row.taskReport === null)) continue;
      if (!this._unreadIds.has(id)) { this._unreadIds.add(id); appended = true; }
    }
    this.unreadBoundary = this._unreadIds.size ? this._unreadIds.values().next().value : null;
    if (appended || this.unreadCount !== 0) this.unreadCount = this._unreadIds.size;
  }

  quoteReconcile(latest, active) {
    if (!this._quotePending) return;
    const c = this.metrics.client;
    c.quoteReconciles++;
    let tail = -1;
    for (let i = latest.length - 1; i >= 0; i--) {
      c.quoteRowsScanned++;
      if (latest[i].id === this._quotePending.tail) { tail = i; break; }
    }
    const added = [];
    for (let i = tail + 1; i < latest.length; i++) {
      c.quoteRowsScanned++;
      const row = latest[i];
      if (row.role === 'user' && row.permissionDecision !== true) added.push(row);
    }
    if (!active || added.length) this._quotePending = null;
    if (tail < 0 || added.length !== 1 || !added[0].quote || typeof added[0].quote !== 'object' || added[0].quoteDeleted === true) return;
    const target = added[0].id;
    if (typeof target !== 'string' || !target || added[0].quote.messageId !== undefined && added[0].quote.messageId !== null) return;
    this._quoteLinks.set(target, this._quotePending.source);
  }

  captureAnchor() {
    const c = this.metrics.client;
    c.anchorScans++;
    let best = null;
    for (const id of this.mountedRows) {
      c.anchorRowsScanned++;
      if (best === null) best = id;
    }
    return best === null ? null : { id: best };
  }

  renderBuild() {
    const c = this.metrics.client;
    c.builds++;
    if (!this.history) this.history = this.buildHistoryIndex(this.messages);
    const approvals = this.history.approvals;
    const tail = [];
    if (this.waiting && this.widgetDraft) tail.push({ id: '__draft__' + String(this.activeId), role: 'assistant', _stream: true });
    if (this.waiting) tail.push({ id: '__thinking__', role: 'assistant', _thinking: true });
    for (const row of approvals) tail.push(row);
    const rowCount = this.history.regular.length + tail.length;
    const itemCount = rowCount + (this.nextCursor != null ? 1 : 0);
    const visible = Math.min(this.viewportRows, itemCount);
    this.lastRender = {
      visible,
      rowCount,
      itemCount,
      loaded: this.messages.length,
      regular: this.history.regular.length,
      tail: tail.length,
      approvals: approvals.length,
      marks: this.history.marks.size,
    };
    c.renderedVisibleRows = visible;
    c.renderedCumulative += visible;
    c.renderCandidates = rowCount;
    this.mountedRows = new Set();
    for (let i = 0; i < visible; i++) {
      let row;
      if (i < tail.length) row = tail[tail.length - 1 - i];
      else row = this.history.regular[rowCount - 1 - i];
      if (row) this.mountedRows.add('' + row.id);
    }
  }

  setState(fn) {
    this.metrics.client.setStateCalls++;
    if (typeof fn === 'function') fn();
    this.renderBuild();
  }

  updateSteer(active) {
    let target = null;
    if (active && typeof active === 'object' && active.canSteer === true &&
        typeof active.id === 'string' && active.id.length > 0 &&
        typeof active.sessionId === 'string' && active.sessionId.length > 0) {
      target = { session: active.sessionId, turn: active.id };
    }
    const same = (a, b) => a && b && a.session === b.session && a.turn === b.turn;
    if (!same(this._steerRetry && this._steerRetry.target, target)) this._steerRetry = null;
    this._steer = target;
  }

  sameTarget(a, b) {
    return Boolean(a && b && a.session === b.session && a.turn === b.turn);
  }

  progressPaceObserve(changed) {
    const c = this.metrics.client;
    if (changed) { this._quiet = 0; c.progressPaceResets++; }
    else if (this._quiet < 8) this._quiet++;
  }

  progressPaceDelay(normalMs, ceilingMs) {
    if (this._quiet >= 8) return ceilingMs;
    if (this._quiet >= 4) return Math.floor((normalMs + ceilingMs) / 2);
    return normalMs;
  }

  schedulePoll(id, turnId) {
    const c = this.metrics.client;
    c.pollSchedules++;
    this._pollScheduled++;
    this._pollTurn = { id, turnId };
    const delay = this.covered && !this.localTurnAuthorized ? 3000
      : this.localTurnAuthorized ? 350
      : this.progressPaceDelay(350, 700);
    this._lastPollDelayMs = delay;
    c.lastPollDelayMs = delay;
  }

  async loadState(options) {
    const opts = options || {};
    const reconnect = opts.reconnect === undefined ? true : opts.reconnect;
    const refreshInbox = opts.refreshInbox === undefined ? true : opts.refreshInbox;
    const c = this.metrics.client;
    if (this.sending) return { skipped: true };
    this._pollScheduled = 0;
    const id = ++this.generation;
    this.metrics.client.loads++;
    this._readingState = id;
    this._resumeDue = false;
    const epoch = this.visibilityEpoch;
    const discardRead = () => {
      if (id !== this.generation) return true;
      if (!this.localTurnAuthorized && (this._resumeDue || (!refreshInbox && epoch !== this.visibilityEpoch))) {
        this._resumeDue = true;
        this.busy = false;
        return true;
      }
      return false;
    };
    this.setState(() => { this.busy = true; this.failed = false; });
    try {
      if (reconnect) c.connects++;
      const state = await this.call('state');
      if (discardRead()) { c.loadDiscarded++; c.staleDiscarded++; return { discarded: true }; }
      if (state.preview !== true) throw new Error('FormatException');
      const incoming = (state.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
      c.copiedRows += incoming.length;
      if (!this.history) this.history = this.buildHistoryIndex(this.messages);
      const currentIds = this.history.committed;
      const overlaps = (rows) => {
        for (const row of rows) {
          c.overlapChecks++;
          if (row._pending === undefined || row._pending !== true) {
            if (row._error === undefined || row._error === null) {
              const rid = '' + row.id;
              if (!rid.startsWith('local-') && currentIds.has(rid)) return true;
            }
          }
        }
        return false;
      };
      let latest = incoming;
      let latestCursor = state.nextCursor === undefined ? null : state.nextCursor;
      if (currentIds.size > 0 && incoming.length > 0 && !overlaps(latest)) {
        let pages = 0;
        let cursor = latestCursor;
        while (cursor != null && pages < HISTORY_BRIDGE_MAX_PAGES && !overlaps(latest)) {
          c.bridgeCalls++;
          const page = await this.call('history', { before: cursor });
          if (discardRead()) { c.loadDiscarded++; c.staleDiscarded++; return { discarded: true }; }
          const older = (page.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
          c.copiedRows += older.length;
          pages++;
          c.bridgePages++;
          c.bridgeRowsFetched += older.length;
          const next = page.nextCursor === undefined ? null : page.nextCursor;
          if (older.length === 0) { cursor = next; continue; }
          const known = new Set();
          for (const row of latest) { c.bridgeRowsScanned++; known.add('' + row.id); }
          c.bridgeKnownBuilds++;
          const fresh = [];
          for (const row of older) {
            c.bridgeRowsScanned++;
            const rid = '' + row.id;
            if (!known.has(rid)) { known.add(rid); fresh.push(row); }
          }
          if (fresh.length === 0) { cursor = next; continue; }
          if (latest.length + fresh.length > HISTORY_BRIDGE_MAX_ROWS) {
            c.bridgeRowsDiscarded += fresh.length;
            break;
          }
          latest = [...fresh, ...latest];
          cursor = next;
        }
        latestCursor = cursor;
      }
      const bridgedWithoutOverlap = latest !== incoming && !overlaps(latest);
      let merged;
      if (bridgedWithoutOverlap) {
        merged = this.mergeBunnyLatest([], latest, null, latestCursor);
      } else {
        merged = this.mergeBunnyLatest(this.messages, latest, this.nextCursor, latestCursor);
      }
      const active = state.active;
      const activeId = active && typeof active === 'object' && typeof active.id === 'string' ? active.id : null;
      const terminal = state.terminal;
      if (terminal === 'completed' || terminal === 'aborted') {
        this._lastPayload = null;
        if (this._payloads) this._payloads.clear();
      }
      if (this.localTurnAuthorized && activeId == null) {
        this.localTurnAuthorized = false;
        c.endTurns++;
      }
      const hasScroll = this.data !== null;
      const followLatest = !this._seeking && hasScroll && !this.scrolledAway;
      const nextIndex = this.buildHistoryIndex(merged.messages);
      this.quoteReconcile(latest, activeId != null);
      if (followLatest) {
        this.unreadClear();
      } else if (this.data !== null && hasScroll) {
        let lastKnown = -1;
        for (let i = latest.length - 1; i >= 0; i--) {
          c.unreadRowsScanned++;
          if (currentIds.has('' + latest[i].id)) { lastKnown = i; break; }
        }
        const tailRows = latest.slice(lastKnown + 1);
        this.unreadReconcile(tailRows, currentIds, {
          reading: lastKnown >= 0 || bridgedWithoutOverlap,
          present: nextIndex.committed,
        });
        if (this.unreadCount > 0) this._showJump = true;
      }
      const anchor = followLatest ? null : this.captureAnchor();
      if (this.data !== null && !reconnect) {
        for (const row of incoming) {
          c.arrivalChecks++;
          if (row.role !== 'user' && !currentIds.has('' + row.id)) {
            this._arrivals.add('' + row.id);
            c.arrivalMarks++;
          }
        }
      }
      this.setState(() => {
        this.data = state;
        this.widgetDraft = active && typeof active === 'object' && typeof active.widgetDraft === 'string' ? active.widgetDraft : null;
        this.messages = merged.messages;
        this.history = nextIndex;
        this.nextCursor = merged.nextCursor === undefined ? null : merged.nextCursor;
        this.waiting = activeId != null;
        this.activeRead = Boolean(active && typeof active === 'object' && active.read === true);
        this._activeId = activeId;
        this.activeId = activeId;
        this.updateSteer(active);
        this.activity = activeId != null && active && typeof active === 'object' && active.activity ? active.activity : null;
        this.progressCount = active && typeof active === 'object' && Number.isInteger(active.progress) ? active.progress : 0;
        this.sending = false;
        this.busy = false;
        this.loadingOlder = false;
        if (activeId == null) this.selectedId = null;
      });
      this._lastPayload2 = null;
      this.progressPaceObserve(true);
      if (activeId != null && (!this._resumeDue || this.localTurnAuthorized)) this.schedulePoll(id, activeId);
      if (refreshInbox) {
        this._confirmedIdle = 0;
        this._taskInboxSeconds = 4;
        await this.refreshInbox();
      }
      return { loaded: this.messages.length, nextCursor: this.nextCursor };
    } catch (e) {
      this._lastError = e && e.message ? e.message : String(e);
      if (id === this.generation) {
        this.setState(() => {
          this.busy = false;
          this.failed = true;
          this.waiting = false;
          this.loadingOlder = false;
          this.activeId = null;
          this._activeId = null;
        });
      }
      return { failed: true, error: this._lastError };
    } finally {
      if (this._readingState === id) this._readingState = null;
    }
  }

  async pollOnce() {
    const c = this.metrics.client;
    if (this._pollScheduled <= 0) return { skipped: 'no_poll' };
    const turn = this._pollTurn;
    this._pollScheduled = 0;
    if (!turn || turn.id !== this.generation) return { skipped: 'stale' };
    const id = turn.id;
    const capturedTurnId = turn.turnId;
    const epoch = this.visibilityEpoch;
    if (!this.mounted()) return { skipped: 'covered' };
    if (this._progressInFlight) {
      this._progressDue = { id, turnId: capturedTurnId };
      return { skipped: 'inflight' };
    }
    this._progressInFlight = true;
    try {
      c.progressPolls++;
      const progress = await this.call('progress');
      if (id !== this.generation || (!this.localTurnAuthorized && epoch !== this.visibilityEpoch)) return { stale: true };
      const active = progress.active;
      if (active && typeof active === 'object' && active.projectCreated === true &&
          typeof active.id === 'string' && active.id !== this._lastProjectTurn) {
        this._lastProjectTurn = active.id;
        c.sidebarReloads++;
      }
      if (active === null || active === undefined) {
        c.sidebarReloads++;
        await this.loadState({ reconnect: false });
        return { reload: 'idle' };
      }
      if (capturedTurnId != null && active.id !== capturedTurnId) {
        await this.loadState({ reconnect: false });
        return { reload: 'turn' };
      }
      if (Number.isInteger(active.progress) && active.progress > this.progressCount) {
        await this.loadState({ reconnect: false });
        return { reload: 'progress' };
      }
      this.updateSteer(active);
      this.activity = active.activity || null;
      const preview = typeof active.widgetDraft === 'string' ? active.widgetDraft : null;
      const hadPreview = this.widgetDraft != null && this.widgetDraft.length > 0;
      this.widgetDraft = preview;
      if (hadPreview !== (preview != null && preview.length > 0)) {
        this.setState(() => {});
      }
      const read = active.read === true;
      this.progressPaceObserve(read !== this.activeRead);
      if (read !== this.activeRead) this.setState(() => { this.activeRead = read; });
      this.schedulePoll(id, capturedTurnId);
      return { reload: null };
    } catch (_) {
      if (id === this.generation && (this.localTurnAuthorized || epoch === this.visibilityEpoch)) {
        this.setState(() => {
          this.failed = true;
          this.waiting = false;
          this.activeId = null;
          this._activeId = null;
        });
      }
      return { failed: true };
    } finally {
      this._progressInFlight = false;
      const due = this._progressDue;
      this._progressDue = null;
      if (due && due.id === this.generation && this.mounted() && this.waiting && !this.failed) {
        this.schedulePoll(due.id, due.turnId);
      }
    }
  }

  mounted() {
    return !this.backgrounded && !this.covered;
  }

  async loadOlder() {
    if (this._seeking || this._paging != null || this.nextCursor == null || this.busy) return { skipped: true };
    this._paging = this.fetchOlder();
    try { return await this._paging; } finally { this._paging = null; }
  }

  async fetchOlder() {
    const c = this.metrics.client;
    const cursor = this.nextCursor;
    if (cursor == null || this.loadingOlder || this.busy) return { skipped: true };
    const id = this.generation;
    c.fetchOlderCalls++;
    this.setState(() => { this.loadingOlder = true; });
    try {
      const page = await this.call('history', { before: cursor });
      if (id !== this.generation) { c.historyDiscarded++; c.staleDiscarded++; return { discarded: true }; }
      const older = (page.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
      c.copiedRows += older.length;
      const merged = this.mergeBunnyOlder(this.messages, older, page.nextCursor);
      this.setState(() => {
        this.messages = merged.messages;
        this.history = null;
        this.nextCursor = merged.nextCursor === undefined ? null : merged.nextCursor;
        this.loadingOlder = false;
      });
      return { loaded: this.messages.length, fetched: older.length };
    } catch (_) {
      if (id === this.generation) this.setState(() => { this.loadingOlder = false; });
      return { failed: true };
    }
  }

  async refreshInbox() {
    const c = this.metrics.client;
    if (this.data === null || this.failed) return null;
    if (this._taskInboxFetching) { this._inboxTrailing = true; return null; }
    const epoch = this.visibilityEpoch;
    this._taskInboxFetching = true;
    try {
      c.taskInboxCalls++;
      const response = await this.call('task/inbox');
      if (epoch !== this.visibilityEpoch || this.data === null || this.failed) return null;
      const session = response.mainSessionId;
      if (typeof session === 'string' && session.length > 0) {
        if (this._mainSession != null && this._mainSession !== session) {
          this.resetReferences({ sessionChanged: true });
          this.setState(() => { this._segment++; });
          c.sessionResets++;
          c.pickerClears++;
        }
        if (this._mainSession !== session) {
          this._mainSession = session;
        }
      }
      const reports = response.reports || {};
      const signature = String(reports.total) + ':' + String(reports.latestAtMs) + ':' + String(reports.replies);
      const baseline = this._taskReportBaseline;
      const changed = baseline != null && baseline !== signature;
      const requests = Array.isArray(response.requests) ? response.requests : [];
      const idle = response.active === false && requests.length === 0 && !changed && !this.busy && !this.sending;
      this._confirmedIdle = idle && baseline != null && !this.waiting ? this._confirmedIdle + 1 : 0;
      this._taskInboxSeconds = this._confirmedIdle >= 5 ? 30 : this._confirmedIdle >= 2 ? 16 : this._confirmedIdle === 1 ? 8 : 4;
      if (requests.length || this._taskRequests.length) {
        this.setState(() => { this._taskRequests = requests; });
      }
      if (baseline == null) {
        this._taskReportBaseline = signature;
      } else if (changed && !this.sending && !this.busy) {
        await this.loadState({ reconnect: false, refreshInbox: false });
        if (!this.failed) this._taskReportBaseline = signature;
      }
      return { sessionChanged: false, signature, inboxSeconds: this._taskInboxSeconds };
    } catch (_) {
      this._confirmedIdle = 0;
      this._taskInboxSeconds = 4;
      return null;
    } finally {
      this._taskInboxFetching = false;
      c.taskInboxBackoff = this._taskInboxSeconds;
      if (this._inboxTrailing) {
        this._inboxTrailing = false;
        if (this.data !== null && !this.failed) {
          // trailing read is scheduled asynchronously in product; fixture
          // leaves it to the next explicit scenario step for determinism.
        }
      }
    }
  }

  resetReferences(options) {
    const opts = options || {};
    this.metrics.client.resetRefsCalls++;
    this._seek++;
    this._seeking = false;
    this._pivot = null;
    this._titles = {};
    this._references = {};
    this.unreadClear();
    this._quoteLinks.clear();
    this._quotePending = null;
    this.selectedId = null;
    this.metrics.client.rowCacheClears++;
    if (opts.sessionChanged) this._quoteKey = '';
  }

  async submitSteering(target, options) {
    const opts = options || {};
    const withdraw = opts.withdraw === undefined ? null : opts.withdraw;
    const c = this.metrics.client;
    if (this._steerBusy || !this.ready() || !this.waiting || !this.sameTarget(target, this._steer) ||
        (this._steer && target.turn !== this.activeId)) {
      return { skipped: true };
    }
    const original = this.draftText;
    const text = original.trim();
    if (withdraw == null && text.length === 0) return { skipped: 'empty' };
    const previous = this._steerRetry;
    const reuse = previous && this.sameTarget(previous.target, target) && previous.text === text;
    const request = withdraw != null ? withdraw : (reuse ? previous.request : 'guide-' + String(++this._localSeq) + '-' + String(100000 + this._localSeq));
    if (withdraw == null) this._steerRetry = { target, request, text };
    this._steerBusy = true;
    c.steeringSubmits++;
    let outcome;
    try {
      const body = {};
      if (withdraw == null) body.text = text;
      body.steer = { id: target.turn, sessionId: target.session, requestId: request };
      if (withdraw != null) body.steer.withdraw = true;
      const result = await this.call('send', body);
      if (!this.sameTarget(this._steer, target)) {
        outcome = { stale: true, requestId: request, draft: this.draftText };
      } else if (result.accepted !== true || result.requestId !== request || result.id !== target.turn ||
                 result.sessionId !== target.session || (withdraw != null && result.status !== 'withdrawn')) {
        throw new Error('FormatException');
      } else {
        if (withdraw == null) {
          this._steerRetry = null;
          if (this.draftText === original) { this.draftText = ''; c.draftClears++; }
        }
        outcome = { ok: true, requestId: request, receipt: result, draft: this.draftText };
      }
    } catch (e) {
      outcome = { ok: false, error: e.message, requestId: request, draft: this.draftText, reusedRequestId: reuse };
    } finally {
      this._steerBusy = false;
      if (this.sameTarget(this._steer, target) && !this.busy && !this.sending && this.mounted()) {
        await this.loadState({ reconnect: false, refreshInbox: false });
      }
    }
    return outcome;
  }

  async locate(target) {
    const c = this.metrics.client;
    this._seek++;
    const ticket = this._seek;
    this._seeking = true;
    c.locateWalks++;
    try {
      if (this._paging != null && !this.mountedRows.has(target)) {
        await this._paging;
        if (ticket !== this._seek) return { cancelled: true };
      }
      if (!this.history) this.history = this.buildHistoryIndex(this.messages);
      if (!this.history.positions.has(target) && !this.mountedRows.has(target)) {
        const start = this.nextCursor;
        let cursor = start;
        const visited = new Set();
        const pages = [];
        let found = false;
        const seen = new Set();
        while (cursor != null && visited.size < 400 && !visited.has(cursor) && seen.size < 12000) {
          visited.add(cursor);
          const page = await this.call('history', { before: cursor });
          if (ticket !== this._seek) return { cancelled: true };
          c.locatePages++;
          const rows = (page.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
          c.copiedRows += rows.length;
          const before = seen.size;
          for (const row of rows) { if (typeof row.id === 'string') seen.add(row.id); }
          if (seen.size === before) break;
          pages.push(rows);
          cursor = page.nextCursor === undefined ? null : page.nextCursor;
          if (rows.some(row => row.id === target)) { found = true; break; }
        }
        if (!found || this.nextCursor !== start) throw new Error('FormatException');
        const older = pages.slice().reverse().flat();
        const merged = this.mergeBunnyOlder(this.messages, older, cursor);
        this.setState(() => {
          this.messages = merged.messages;
          this.history = null;
          this.nextCursor = merged.nextCursor === undefined ? null : merged.nextCursor;
        });
      }
      if (!this.mountedRows.has(target)) {
        this.setState(() => {
          this._pivot = target;
          this._pivotRevision++;
        });
        this.mountedRows.add(target);
      }
      if (this.unreadBoundary === target) {
        this._unreadIds.delete(target);
        this.unreadCount = this._unreadIds.size;
        if (!this.unreadCount) this.unreadBoundary = null;
      }
      return { found: true, pages: c.locatePages, loaded: this.messages.length };
    } catch (e) {
      return { found: false, error: e.message };
    } finally {
      if (ticket === this._seek) this._seeking = false;
    }
  }
}

export const CLIENT_LIMITS = Object.freeze({
  HISTORY_BRIDGE_MAX_PAGES,
  HISTORY_BRIDGE_MAX_ROWS,
  TIMELINE_GAP_MS,
  MAX_TIME_MS,
});
