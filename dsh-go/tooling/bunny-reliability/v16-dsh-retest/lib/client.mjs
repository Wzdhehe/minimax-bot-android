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

function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ak = Object.keys(a), bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    for (const k of ak) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!sameValue(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function reconcileBunnyWindow({ current, latest, currentCursor, latestCursor }) {
  const old = current.filter((row) => !isTemporary(row));
  const positions = new Map();
  for (let i = 0; i < old.length; i++) positions.set(old[i].id, i);
  const result = [];
  const seen = new Set();
  let cursor = 0;
  let keepCursor = false;
  for (const row of latest) {
    const id = row.id;
    if (isTemporary(row) || seen.has(id)) continue;
    seen.add(id);
    const index = positions.get(id);
    if (index !== undefined) {
      if (index < cursor) {
        const corrections = new Map();
        for (const m of latest) if (!isTemporary(m)) corrections.set(m.id, m);
        return { messages: old.map((m) => corrections.has(m.id) ? corrections.get(m.id) : m), nextCursor: currentCursor };
      }
      if (cursor === 0 && index > 0) keepCursor = true;
      for (let i = cursor; i < index; i++) result.push(old[i]);
      cursor = index + 1;
    }
    result.push(row);
  }
  if (result.length === 0 && old.length > 0) return { messages: old, nextCursor: currentCursor };
  if (cursor > 0) for (let i = cursor; i < old.length; i++) result.push(old[i]);
  return { messages: result, nextCursor: keepCursor ? currentCursor : latestCursor };
}

class HistoryIndex {
  constructor(client) {
    this.client = client;
    this.marks = new Map();
    this.committed = new Set();
    this.regular = [];
    this.approvals = [];
    this.positions = new Map();
    this.previousMs = null;
    this.rows = 0;
  }

  append(rows) {
    const c = this.client.metrics.client;
    for (const row of rows) {
      c.indexRowsVisited++;
      const id = '' + row.id;
      c.timelineRowsScanned++;
      const time = row.createdAtMs;
      if (typeof time === 'number' && Number.isInteger(time) && time > 0 && time <= MAX_TIME_MS) {
        let mark = false;
        if (this.previousMs === null) mark = true;
        else {
          const prevDate = new Date(this.previousMs);
          const date = new Date(time);
          if (!sameUtcDay(prevDate, date)) mark = true;
          else if (Math.abs(time - this.previousMs) >= TIMELINE_GAP_MS) mark = true;
        }
        if (mark) {
          this.marks.set(id, { id, createdAtMs: time, previousMs: this.previousMs });
          c.timelineMarks++;
        }
        this.previousMs = time;
      }
      if (row._pending !== true && (row._error === undefined || row._error === null) && !id.startsWith('local-')) this.committed.add(id);
      const ask = row.ask;
      if (ask && typeof ask === 'object' && ask.permission && typeof ask.permission === 'object' && ask.status === 'pending') {
        this.approvals.push(row);
      } else if (row.permissionDecision !== true) {
        this.positions.set(id, this.regular.length);
        this.regular.push(row);
      }
    }
    this.rows += rows.length;
  }

  tailOverlap(current, page) {
    if (!current.length || this.committed.size !== current.length || !page.length) return null;
    let count = 0;
    const seen = new Set();
    for (const row of page) {
      const id = row && row.id;
      if (typeof id !== 'string') return null;
      if (seen.has(id)) return null;
      seen.add(id);
      if (row._pending === true || (row._error !== undefined && row._error !== null) || id.startsWith('local-')) return null;
      if (this.committed.has(id)) {
        if (count !== seen.size - 1) return null;
        count++;
      }
    }
    if (count === 0) return null;
    for (let i = 0; i < count; i++) {
      if (!sameValue(current[current.length - count + i], page[i])) return null;
    }
    return count;
  }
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
    this._requestViews = [];
    this._handledTaskRequests = new Set();
    this._historyScope = null;
    this._historyEpoch = null;
    this._scopeEpoch = 0;
    this._pastCursors = new Set();
    this._pendingLoad = null;
    this.attachment = null;
    this._activeId = null;
    this._showJump = false;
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
      'staleDiscarded', 'ownerResets', 'draftOwnerClears', 'readRetries', 'indexAppends',
      'quietSkips', 'historyRejected',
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
    c.timelineCalls++;
    const index = new HistoryIndex(this);
    index.append(messages);
    return index;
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

  _rotated(page) {
    return this._historyEpoch != null && page && typeof page.historyEpoch === 'string' && page.historyEpoch !== this._historyEpoch;
  }

  _differentOwner(page) {
    if (!page) return false;
    const session = page.mainSessionId;
    const owner = page.historyScope;
    return (typeof session === 'string' && session.length > 0 && this._mainSession != null && session !== this._mainSession) ||
      (typeof owner === 'string' && owner.length > 0 && this._historyScope != null && owner !== this._historyScope);
  }

  _bindOwner(page) {
    const session = page ? page.mainSessionId : undefined;
    const owner = page ? page.historyScope : undefined;
    const ownerChanged = this._differentOwner(page);
    const changed = ownerChanged || this._rotated(page);
    const c = this.metrics.client;
    if (changed) {
      this._scopeEpoch++;
      c.ownerResets++;
      this.resetReferences({ sessionChanged: true });
      this._segment++;
      this._pastCursors.clear();
      this.messages = [];
      this.nextCursor = null;
      this.loadingOlder = false;
      this._paging = null;
      this._taskRequests = [];
      this._requestViews = [];
      this._handledTaskRequests.clear();
      this._taskReportBaseline = null;
      this._payloads.clear();
      this._lastPayload = null;
      this.selectedId = null;
      if (ownerChanged) {
        this.attachment = null;
        if (this.draftText !== '') {
          this.draftText = '';
          c.draftClears++;
          c.draftOwnerClears++;
        }
      }
      this._lastProjectTurn = null;
      this._historyEpoch = null;
      this.updateSteer(null);
      this._activeId = null;
      this._progressCount = 0;
      this.widgetDraft = null;
      this.activity = null;
      this._showJump = false;
      this._mainSession = null;
      this._historyScope = null;
    }
    if (page && typeof page.historyEpoch === 'string') this._historyEpoch = page.historyEpoch;
    const previousSession = this._mainSession;
    const previousScope = this._historyScope;
    if (typeof session === 'string' && session.length > 0) this._mainSession = session;
    if (typeof owner === 'string' && owner.length > 0) this._historyScope = owner;
    if (this._mainSession != null && (previousSession !== this._mainSession || previousScope !== this._historyScope)) {
      // Quote link storage is keyed by session/owner; no old unknown key is copied.
    }
    return changed;
  }

  _visibleRun(active) {
    if (active && typeof active === 'object' &&
        ((typeof active.historyEpoch === 'string' && this._historyEpoch != null && active.historyEpoch !== this._historyEpoch) ||
         (typeof active.sessionId === 'string' && this._mainSession != null && active.sessionId !== this._mainSession))) {
      return { id: active.id };
    }
    return active;
  }

  _sameSnapshot(previous, next) {
    if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object') return false;
    const pk = Object.keys(previous), nk = Object.keys(next);
    if (pk.length !== nk.length) return false;
    for (const key of pk) {
      if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
      if (key === 'messages') continue;
      const a = previous[key], b = next[key];
      if (key === 'active' && a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
        const ac = Object.assign({}, a), bc = Object.assign({}, b);
        delete ac.progress; delete bc.progress;
        if (!sameValue(ac, bc)) return false;
      } else if (!sameValue(a, b)) {
        return false;
      }
    }
    return true;
  }

  async _readPage(cursor, visited, valid) {
    const c = this.metrics.client;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) c.readRetries++;
      const page = await this.call('history', { before: cursor });
      if (!valid() || this._differentOwner(page) || this._rotated(page)) throw new Error('FormatException');
      const next = page.nextCursor;
      const ids = new Set();
      let ok = true;
      if (Object.prototype.hasOwnProperty.call(page, 'before') && page.before !== cursor) ok = false;
      if (next !== undefined && next !== null) {
        if (typeof next !== 'string' || next.trim().length === 0 || next.length > 256 ||
            next === cursor || visited.has(next)) ok = false;
      }
      if (!Array.isArray(page.messages)) ok = false;
      else {
        for (const row of page.messages) {
          if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id.length === 0 || ids.has(row.id)) {
            ok = false;
            break;
          }
          ids.add(row.id);
        }
      }
      if (ok) return page;
    }
    throw new Error('FormatException');
  }

  async settle() {
    for (let i = 0; i < 50; i++) {
      const pending = this._pendingLoad;
      this._pendingLoad = null;
      if (!pending) break;
      await pending;
    }
  }

  async loadState(options) {
    const opts = options || {};
    const reconnect = opts.reconnect === undefined ? true : opts.reconnect;
    const refreshInbox = opts.refreshInbox === undefined ? true : opts.refreshInbox;
    const progressOnly = opts.progressOnly === true;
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
    const quiet = progressOnly && this.waiting && this.ready() && !this.loadingOlder;
    if (!quiet) this.setState(() => { this.busy = true; this.failed = false; });
    try {
      if (reconnect) c.connects++;
      const state = await this.call('state');
      if (discardRead()) { c.loadDiscarded++; c.staleDiscarded++; return { discarded: true }; }
      if (state.preview !== true) throw new Error('FormatException');
      const changedScope = this._bindOwner(state);
      const incoming = (state.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
      c.copiedRows += incoming.length;
      const index = this.history || (this.history = this.buildHistoryIndex(this.messages));
      const currentIds = index.committed;
      const overlaps = (rows) => {
        for (const row of rows) {
          c.overlapChecks++;
          if (row._pending !== true && (row._error === undefined || row._error === null)) {
            const rid = '' + row.id;
            if (!rid.startsWith('local-') && currentIds.has(rid)) return true;
          }
        }
        return false;
      };
      let latest = incoming;
      let latestCursor = state.nextCursor === undefined ? null : state.nextCursor;
      if (currentIds.size > 0 && !overlaps(latest)) {
        const visited = new Set();
        let pages = 0;
        let cursor = latestCursor;
        while (cursor != null && pages < HISTORY_BRIDGE_MAX_PAGES && !overlaps(latest)) {
          c.bridgeCalls++;
          let page;
          try {
            page = await this._readPage(cursor, visited, () => !discardRead());
          } catch (e) {
            if (e && e.message === 'FormatException') {
              if (discardRead()) { c.loadDiscarded++; c.staleDiscarded++; return { discarded: true }; }
              break;
            }
            throw e;
          }
          if (discardRead()) { c.loadDiscarded++; c.staleDiscarded++; return { discarded: true }; }
          visited.add(cursor);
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
      const active = this._visibleRun(state.active);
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
      const followLatest = !this._seeking && this.data !== null && !this.scrolledAway;
      const overlap = index.tailOverlap(this.messages, latest);
      const unchanged = overlap !== null && overlap === latest.length;
      const added = overlap === null ? null : latest.slice(overlap);
      const merged = overlap === null
        ? reconcileBunnyWindow({ current: bridgedWithoutOverlap ? [] : this.messages, latest, currentCursor: this.nextCursor, latestCursor })
        : { messages: this.messages, nextCursor: overlap === this.messages.length ? latestCursor : this.nextCursor };
      if (quiet && !this.sending && unchanged && !changedScope && merged.nextCursor === this.nextCursor &&
          active && typeof active === 'object' && activeId != null && activeId === this._activeId &&
          this._sameSnapshot(this.data, state)) {
        this.data = state;
        this.busy = false;
        if (Number.isInteger(active.progress)) this.progressCount = active.progress;
        c.quietSkips++;
        this.progressPaceObserve(true);
        if (activeId != null && (!this._resumeDue || this.localTurnAuthorized)) this.schedulePoll(id, activeId);
        return { loaded: this.messages.length, nextCursor: this.nextCursor, quiet: true };
      }
      const nextIndex = overlap === null ? this.buildHistoryIndex(merged.messages) : index;
      if (merged.nextCursor !== this.nextCursor) this._pastCursors.clear();
      if (!changedScope && this.data !== null && !reconnect && !unchanged) {
        for (const row of incoming) {
          c.arrivalChecks++;
          if (row.role !== 'user' && !currentIds.has('' + row.id)) {
            this._arrivals.add('' + row.id);
            c.arrivalMarks++;
          }
        }
      }
      if (added !== null && !unchanged) {
        this.messages.push(...added);
        nextIndex.append(added);
        c.indexAppends++;
      }
      this.quoteReconcile(latest, activeId != null);
      if (followLatest) {
        this.unreadClear();
      } else if (!changedScope && !unchanged && this.data !== null) {
        let lastKnown = -1;
        for (let i = latest.length - 1; i >= 0; i--) {
          c.unreadRowsScanned++;
          if (currentIds.has('' + latest[i].id)) { lastKnown = i; break; }
        }
        const tailRows = added !== null ? added : latest.slice(lastKnown + 1);
        this.unreadReconcile(tailRows, added === null ? currentIds : new Set(), {
          reading: lastKnown >= 0 || bridgedWithoutOverlap,
          present: nextIndex.committed,
        });
        if (this.unreadCount > 0) this._showJump = true;
      }
      const anchor = followLatest || unchanged || changedScope ? null : this.captureAnchor();
      this.setState(() => {
        this.data = state;
        this.widgetDraft = active && typeof active === 'object' && typeof active.widgetDraft === 'string' ? active.widgetDraft : null;
        this._messages = merged.messages;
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
      if (refreshInbox || changedScope) {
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
      const active = this._visibleRun(progress.active);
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
        await this.loadState({ reconnect: false, refreshInbox: false, progressOnly: true });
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
      const page = await this._readPage(cursor, this._pastCursors, () => id === this.generation && cursor === this.nextCursor);
      if (id !== this.generation) { c.historyDiscarded++; c.staleDiscarded++; return { discarded: true }; }
      this._pastCursors.add(cursor);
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
    } catch (e) {
      if (id !== this.generation) { c.historyDiscarded++; c.staleDiscarded++; return { discarded: true, error: this._lastError || 'FormatException' }; }
      c.historyRejected++;
      this.setState(() => { this.loadingOlder = false; });
      return { failed: true, error: e && e.message ? e.message : String(e) };
    }
  }

  async refreshInbox() {
    const c = this.metrics.client;
    if (this.data === null || this.failed) return null;
    if (this._taskInboxFetching) { this._inboxTrailing = true; return null; }
    const epoch = this.visibilityEpoch;
    const ownerEpoch = this._scopeEpoch;
    this._taskInboxFetching = true;
    try {
      c.taskInboxCalls++;
      const response = await this.call('task/inbox');
      if (ownerEpoch !== this._scopeEpoch || epoch !== this.visibilityEpoch || this.data === null || this.failed) return null;
      if (this._bindOwner(response)) {
        this.generation++;
        this._pollScheduled = 0;
        this.setState(() => { this.waiting = false; this.busy = false; });
        if (!this.sending) this._pendingLoad = this.loadState({ reconnect: false, refreshInbox: false });
      }
      const inboxOwner = this._scopeEpoch;
      const reports = response.reports || {};
      const signature = String(reports.total) + ':' + String(reports.latestAtMs) + ':' + String(reports.replies);
      const baseline = this._taskReportBaseline;
      const changed = baseline != null && baseline !== signature;
      const requests = Array.isArray(response.requests) ? response.requests : [];
      const views = JSON.stringify(requests);
      const redraw = views !== JSON.stringify(this._requestViews);
      this._taskRequests = requests;
      this._requestViews = JSON.parse(views);
      if (redraw) this.setState(() => {});
      const idle = response.active === false && requests.length === 0 && !changed && !this.busy && !this.sending;
      this._confirmedIdle = idle && baseline != null && !this.waiting ? this._confirmedIdle + 1 : 0;
      this._taskInboxSeconds = this._confirmedIdle >= 5 ? 30 : this._confirmedIdle >= 2 ? 16 : this._confirmedIdle === 1 ? 8 : 4;
      if (baseline == null) {
        this._taskReportBaseline = signature;
      } else if (changed && !this.sending && !this.busy) {
        await this.loadState({ reconnect: false, refreshInbox: false });
        if (!this.failed && inboxOwner === this._scopeEpoch) this._taskReportBaseline = signature;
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
    const scopeEpoch = this._scopeEpoch;
    const valid = () => ticket === this._seek && scopeEpoch === this._scopeEpoch;
    this._seeking = true;
    c.locateWalks++;
    try {
      if (this._paging != null && !this.mountedRows.has(target)) {
        await this._paging;
        if (!valid()) return { cancelled: true };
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
          if (this._pastCursors.has(cursor)) throw new Error('FormatException');
          const page = await this._readPage(cursor, visited, valid);
          if (!valid()) return { cancelled: true };
          c.locatePages++;
          const rows = (page.messages || []).filter(row => row && typeof row === 'object').map(row => Object.assign({}, row));
          c.copiedRows += rows.length;
          const before = seen.size;
          for (const row of rows) { if (typeof row.id === 'string') seen.add(row.id); }
          if (rows.length > 0 && seen.size === before) break;
          pages.push(rows);
          cursor = page.nextCursor === undefined ? null : page.nextCursor;
          if (rows.some(row => row.id === target)) { found = true; break; }
        }
        if (!found || this.nextCursor !== start) throw new Error('FormatException');
        for (const value of visited) this._pastCursors.add(value);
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
      return { found: false, error: e && e.message ? e.message : String(e) };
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
