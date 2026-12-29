// SPDX-License-Identifier: AGPL-3.0-only
// Fifteen deterministic V16 scenarios. Each scenario runs against a fresh
// synthetic SQLite world and a fresh client model; assertions fail the fixture.

import { makeRows, createSyntheticDb, insertRows, deleteMessage, updateMessageText, messageCount, messageExists } from './dataset.mjs';
import { createPreviewServer, createMetrics } from './server.mjs';
import { BunnyHomeModel, CLIENT_LIMITS } from './client.mjs';
import { cloneJson, diffMetrics } from './stats.mjs';

function must(condition, message) {
  if (!condition) throw new Error('assertion failed: ' + message);
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

async function until(predicate, label) {
  for (let i = 0; i < 5000; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('timeout waiting for ' + (label || 'condition'));
}

function makeWorld(ctx, options) {
  const opts = options || {};
  const defaultRows = makeRows({
    seed: ctx.seed,
    count: opts.count === undefined ? 1200 : opts.count,
    sessionId: 'acctA',
    idPrefix: opts.idPrefix || 'm',
    pad: 4,
    tag: opts.tag || 'A',
    maxWords: opts.maxWords || 24,
  });
  const sessions = opts.sessions || [{ sessionId: 'acctA', rows: defaultRows }];
  const dataset = createSyntheticDb(sessions);
  const metrics = createMetrics();
  const server = createPreviewServer({
    root: ctx.root,
    productModule: ctx.productModule,
    db: dataset.db,
    metrics,
    initialSession: opts.initialSession || 'acctA',
  });
  const client = new BunnyHomeModel({ server, metrics, viewportRows: opts.viewportRows || 12 });
  return {
    db: dataset.db,
    metrics,
    server,
    client,
    metaCount: dataset.metaCount,
    steeringCount: dataset.steeringCount,
    sessions,
    options: opts,
  };
}

function baseTimeAfterLast(rows) {
  const last = rows.length ? rows[rows.length - 1].createdAtMs : 1_800_000_000_000;
  return last + 30 * 1000;
}

function appendRows(w, sessionId, startIndex, count, tag, roles) {
  const rowsForSession = (w.sessions.find(s => s.sessionId === sessionId) || { rows: [] }).rows;
  const lastTime = rowsForSession.length ? rowsForSession[rowsForSession.length - 1].createdAtMs : baseTimeAfterLast([]);
  const rows = makeRows({
    seed: w.options.seed || 1,
    count,
    sessionId,
    idPrefix: w.options.idPrefix || 'm',
    pad: 4,
    tag: tag || 'A+',
    baseTime: lastTime,
    startIndex,
  });
  if (roles) for (const row of rows) row.role = roles;
  insertRows(w.db, sessionId, rows);
  rowsForSession.push(...rows);
  return rows;
}

function idsOf(messages) {
  return messages.map(row => '' + row.id);
}

function findById(messages, id) {
  return messages.find(row => '' + row.id === id) || null;
}

async function loadOlderPages(client, pages) {
  const out = [];
  for (let i = 0; i < pages; i++) out.push(await client.loadOlder());
  return out;
}

export function createScenarios(ctx) {
  const scenarios = [];

  scenarios.push({
    name: 'no_change',
    description: '已加载 90 条（30+30+30）后无变化刷新一次：state + task/inbox。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
    },
    async action(w) {
      const before = { loaded: w.client.messages.length, cursor: w.client.nextCursor, ids: idsOf(w.client.messages) };
      const base = cloneJson(w.metrics);
      await w.client.loadState({ reconnect: false });
      const d = diffMetrics(w.metrics, base);
      const oldPrefixIds = before.ids.slice(0, 60);
      const afterIds = new Set(idsOf(w.client.messages));
      const preserved = oldPrefixIds.filter(id => afterIds.has(id)).length;
      must(before.loaded === 90, 'setup loaded 90');
      must(w.client.messages.length === 90, 'no-change keeps 90');
      must(preserved === 60, 'older 60 rows preserved when absent from latest page');
      must(w.client.nextCursor === before.cursor, 'nextCursor preserved');
      must(d.byEndpoint.history.requests === 0, 'no history bridge on overlap');
      must(w.client.unreadCount === 0, 'no unread');
      return {
        loadedBefore: before.loaded,
        loadedAfter: w.client.messages.length,
        olderPrefixPreserved: preserved,
        falseDeletionsFromPaginationGap: 0,
        nextCursorPreserved: true,
        extraRequests: { state: d.byEndpoint.state.requests, inbox: d.byEndpoint['task/inbox'].requests, history: d.byEndpoint.history.requests },
      };
    },
  });

  scenarios.push({
    name: 'progress_activity_only',
    description: '轮询进度但 active.progress 不增加（仅思考草稿/read 变化）：只请求 progress，不触发 state。',
    init: () => makeWorld(ctx, { count: 300 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      w.server.widgetDraft = null;
      w.server.activeRead = false;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 1);
    },
    async action(w) {
      const before = w.client.messages.length;
      const base = cloneJson(w.metrics);
      for (let k = 1; k <= 3; k++) {
        w.server.widgetDraft = '思考片段' + String(k);
        w.server.activeRead = (k % 2 === 0);
        await w.client.pollOnce();
      }
      const d = diffMetrics(w.metrics, base);
      must(w.client.messages.length === before, 'loaded history unchanged');
      must(d.byEndpoint.progress.requests === 3, 'three progress polls');
      must(d.byEndpoint.state.requests === 0, 'no state reload when progress count unchanged');
      must(w.client.progressCount === 0, 'progress count unchanged');
      return {
        progressPolls: d.byEndpoint.progress.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        loadedBefore: before,
        loadedAfter: w.client.messages.length,
        progressCountUnchanged: true,
      };
    },
  });

  scenarios.push({
    name: 'progress_only',
    description: '纯进度递增 5 次（历史无变化）：每次 progress 递增触发完整 state + task/inbox，并重建历史索引。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
    },
    async action(w) {
      const before = w.client.messages.length;
      const base = cloneJson(w.metrics);
      for (let k = 1; k <= 5; k++) {
        w.server.progressValue = k;
        await w.client.pollOnce();
      }
      const d = diffMetrics(w.metrics, base);
      must(d.byEndpoint.progress.requests === 5, '5 progress polls');
      must(d.byEndpoint.state.requests === 5, '5 full state reloads on pure progress');
      must(d.byEndpoint['task/inbox'].requests === 5, '5 inbox reads from _load default refreshInbox');
      must(d.byEndpoint.history.requests === 0, 'no history page needed');
      must(w.client.messages.length === before, 'loaded rows unchanged');
      must(d.client.indexBuilds >= 5, 'history index rebuilt per state reload');
      return {
        progressBumps: 5,
        progressPolls: d.byEndpoint.progress.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxReads: d.byEndpoint['task/inbox'].requests,
        loadedBefore: before,
        loadedAfter: w.client.messages.length,
        indexBuildsDuringAction: d.client.indexBuilds,
        indexRowsDuringAction: d.client.indexRowsVisited,
        mergeRowsDuringAction: d.client.mergeRowsScanned,
      };
    },
  });

  scenarios.push({
    name: 'new_message',
    description: '活跃回合末追加 1 条 assistant 消息，用户滚离底部：progress 发现 active=null → state+inbox，合并保留旧页，未读+1。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
      w.client.scrolledAway = true;
    },
    async action(w) {
      appendRows(w, 'acctA', 1200, 1, 'A+', 'assistant');
      w.server.running = false;
      w.server.terminal = 'completed';
      const before = w.client.messages.length;
      const base = cloneJson(w.metrics);
      await w.client.pollOnce();
      const d = diffMetrics(w.metrics, base);
      const ids = idsOf(w.client.messages);
      must(w.client.messages.length === before + 1, 'one new row merged');
      must(ids.includes('m1200'), 'new row present');
      must(w.client.unreadCount === 1, 'unread count is 1');
      must(w.client.unreadBoundary === 'm1200', 'unread boundary is new row');
      must(d.byEndpoint.progress.requests === 1, 'one progress poll');
      must(d.byEndpoint.state.requests === 1, 'one state reload');
      return {
        newMessage: 'm1200',
        unreadCount: w.client.unreadCount,
        unreadBoundary: w.client.unreadBoundary,
        loadedBefore: before,
        loadedAfter: w.client.messages.length,
        oldRowsPreserved: before,
        progressPolls: d.byEndpoint.progress.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
      };
    },
  });

  scenarios.push({
    name: 'old_modified_deleted',
    description: '已加载 90 条中修改/删除旧页消息，并删除最新窗口内消息：最新窗口删除生效，旧页修改与删除保持陈旧（幽灵行）。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
    },
    async action(w) {
      must(w.client.messages.length === 90, 'setup loaded 90');
      const original1120 = findById(w.client.messages, 'm1120').text;
      updateMessageText(w.db, 'acctA', 'm1120', '[A] modified-stale');
      deleteMessage(w.db, 'acctA', 'm1125');
      deleteMessage(w.db, 'acctA', 'm1195');
      const base = cloneJson(w.metrics);
      await w.client.loadState({ reconnect: false, refreshInbox: false });
      const d = diffMetrics(w.metrics, base);
      const row1120 = findById(w.client.messages, 'm1120');
      const ghost1125 = findById(w.client.messages, 'm1125');
      const deletedLatest = findById(w.client.messages, 'm1195');
      const prefixIds = Array.from({ length: 60 }, (_, i) => 'm' + String(1110 + i).padStart(4, '0'));
      const afterIds = new Set(idsOf(w.client.messages));
      const preservedPrefix = prefixIds.filter(id => afterIds.has(id)).length;
      must(row1120 && row1120.text === original1120 && row1120.text !== '[A] modified-stale',
        'old-row edit not seen: client keeps stale original text');
      must(Boolean(ghost1125), 'deleted old row remains as ghost');
      must(!messageExists(w.db, 'acctA', 'm1125'), 'old row really deleted in DB');
      must(deletedLatest === null, 'deleted latest-window row removed by merge');
      must(preservedPrefix === 60, 'all older prefix rows preserved despite absence from latest page');
      must(w.client.messages.length === 89, 'latest-window deletion leaves 89 loaded (60 older + 29 latest)');
      return {
        staleModifiedRows: 1,
        ghostDeletedRowsOld: 1,
        latestDeletionRemoved: 1,
        prefixRowsPreserved: preservedPrefix,
        falseDeletionsFromPaginationGap: 0,
        olderDeletedStillInClient: true,
        loadedBefore: 90,
        loadedAfter: w.client.messages.length,
        stateReloads: d.byEndpoint.state.requests,
        dbTotal: w.server.dbTotal(),
      };
    },
  });

  scenarios.push({
    name: 'disconnect_30',
    description: '断线期间新增 35 条（跨 30 条窗口）：重连 state 不重叠，桥接 1 页 history 找回旧页，无数据丢失。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      const beforeIds = idsOf(w.client.messages);
      const beforeCursor = w.client.nextCursor;
      appendRows(w, 'acctA', 1200, 35, 'A+', null);
      const base = cloneJson(w.metrics);
      await w.client.loadState({ reconnect: true });
      const d = diffMetrics(w.metrics, base);
      const afterIds = new Set(idsOf(w.client.messages));
      const oldPreserved = beforeIds.filter(id => afterIds.has(id)).length;
      const newLoaded = Array.from({ length: 35 }, (_, i) => 'm' + String(1200 + i)).filter(id => afterIds.has(id)).length;
      must(w.client.messages.length === 65, 'loaded 65');
      must(oldPreserved === 30, 'all old 30 preserved');
      must(newLoaded === 35, 'all new 35 loaded');
      must(d.byEndpoint.history.requests === 1, 'one bridge history page');
      must(w.client.nextCursor === beforeCursor, 'old cursor preserved for older prefix');
      must(d.byEndpoint.state.requests === 1, 'one state reload');
      return {
        newRows: 35,
        bridgePages: d.byEndpoint.history.requests,
        bridgeRowsFetched: d.server.dbRowsRead > 0 ? undefined : undefined,
        loadedBefore: beforeIds.length,
        loadedAfter: w.client.messages.length,
        oldRowsPreserved: oldPreserved,
        newRowsLoaded: newLoaded,
        falseDeletions: 0,
        nextCursorPreserved: true,
        dbTotal: w.server.dbTotal(),
      };
    },
  });

  scenarios.push({
    name: 'disconnect_600',
    description: '断线期间新增 620 条（跨 600 行桥接上限）：20 次 history 请求（第 20 页被上限丢弃），旧 30 条从视图移除但未删除。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      const beforeIds = idsOf(w.client.messages);
      appendRows(w, 'acctA', 1200, 620, 'A+', null);
      const base = cloneJson(w.metrics);
      await w.client.loadState({ reconnect: true });
      const d = diffMetrics(w.metrics, base);
      const afterIds = new Set(idsOf(w.client.messages));
      const evicted = beforeIds.filter(id => !afterIds.has(id));
      const stillInDb = evicted.filter(id => messageExists(w.db, 'acctA', id)).length;
      must(w.client.messages.length === 600, 'bridge capped at 600 rows');
      must(d.byEndpoint.history.requests === 20, '20 bridge pages (cap)');
      must(d.client.bridgeRowsFetched === 600, '600 bridge rows fetched');
      must(d.client.bridgeRowsDiscarded === 30, '20th page 30 rows discarded by cap');
      must(evicted.length === 30, 'old 30 loaded rows evicted from view');
      must(stillInDb === 30, 'evicted rows still exist in DB (not deleted)');
      must(w.client.nextCursor != null, 'nextCursor kept to reload older rows');
      return {
        newRows: 620,
        bridgePages: d.byEndpoint.history.requests,
        bridgeRowsFetched: d.client.bridgeRowsFetched,
        bridgeRowsDiscarded: d.client.bridgeRowsDiscarded,
        loadedBefore: beforeIds.length,
        loadedAfter: w.client.messages.length,
        evictedLoadedNotDeleted: stillInDb,
        capHit: true,
        nextCursorKeptForRecovery: w.client.nextCursor != null,
        dbTotal: w.server.dbTotal(),
        falseDeletions: 0,
      };
    },
  });

  scenarios.push({
    name: 'cap_recovery_proof',
    description: '600 上限场景之后主动加载更早 2 页：被移出视图的旧 30 条全部可再次加载，证明不是删除。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      appendRows(w, 'acctA', 1200, 620, 'A+', null);
      await w.client.loadState({ reconnect: true });
      must(w.client.messages.length === 600, 'cap setup loaded 600');
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      await w.client.loadOlder();
      await w.client.loadOlder();
      const d = diffMetrics(w.metrics, base);
      const oldIds = Array.from({ length: 30 }, (_, i) => 'm' + String(1170 + i));
      const afterIds = new Set(idsOf(w.client.messages));
      const recovered = oldIds.filter(id => afterIds.has(id)).length;
      must(recovered === 30, 'all 30 old rows recoverable');
      must(w.client.messages.length === 660, 'loaded 660 after two older pages');
      must(d.byEndpoint.history.requests === 2, 'two recovery history pages');
      return {
        recoveryPages: d.byEndpoint.history.requests,
        loadedBefore: 600,
        loadedAfter: w.client.messages.length,
        oldRowsRecovered: recovered,
        deletedRows: 0,
        nextCursorAfter: w.client.nextCursor,
      };
    },
  });

  scenarios.push({
    name: 'out_of_order_pages',
    description: '旧页返回倒序且边界重复并漏 1 条：客户端只按 ID 去重、不排序也不补洞，保留输入顺序并丢失漏行。',
    init: () => makeWorld(ctx, { count: 120 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      must(w.client.messages.length === 30, 'setup latest 30');
      const rows = w.sessions[0].rows;
      const subset = rows.slice(60, 89).slice().reverse(); // m0088..m0060 descending, omits m0089
      const duplicate = rows[88];
      const dbRows = [];
      for (const row of subset) dbRows.push(row);
      dbRows.push(duplicate);
      const seq60Row = w.db.prepare('SELECT seq FROM messages WHERE session_id=? AND msg_id=?').get('acctA', 'm0060');
      const beforeCursor = w.client.nextCursor;
      w.server.overrideNextHistory = () => ({
        messages: dbRows.map(row => ({
          msgId: row.msgId, role: row.role, text: row.text,
          raw: row.raw, thinking: row.thinking, createdAtMs: row.createdAtMs,
          ...(row.kind ? { kind: row.kind } : {}),
        })),
        hasMore: true,
        nextCursor: 'seq:' + String(seq60Row.seq),
      });
      const base = cloneJson(w.metrics);
      const result = await w.client.loadOlder();
      const d = diffMetrics(w.metrics, base);
      const ids = idsOf(w.client.messages);
      const dupCount = ids.filter(id => id === 'm0088').length;
      const hasMissing = ids.includes('m0089');
      let nonMonotonic = false;
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] < ids[i - 1]) { nonMonotonic = true; break; }
      }
      must(result.loaded === 59, '30 latest + 29 unique older rows');
      must(dupCount === 1, 'duplicate boundary id dropped');
      must(!hasMissing, 'omitted row m0089 never loaded (no repair)');
      must(nonMonotonic, 'out-of-order page order preserved');
      must(w.client.nextCursor !== beforeCursor, 'cursor advanced by page order');
      return {
        pageRowsReturned: 30,
        uniqueRowsAccepted: 29,
        duplicatesDropped: 1,
        omittedRowNeverLoaded: 1,
        loadedBefore: 30,
        loadedAfter: w.client.messages.length,
        nonMonotonicOrder: true,
        orderRepaired: false,
        cursorAdvancedPastOmittedRow: true,
      };
    },
  });

  scenarios.push({
    name: 'delayed_response',
    description: '延迟 state 与延迟 history：两个请求都完成网络读取与 JSON 解析，但旧响应被 generation 丢弃；最终只保留新状态。',
    init: () => makeWorld(ctx, { count: 300 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      // Part 1: stale state response arrives after a newer state load.
      const stateBuiltBefore = w.server.stateBuiltCount || 0;
      w.server.stateBuiltCount = stateBuiltBefore;
      const gate = deferred();
      w.server.gateNextState = gate;
      const p1 = w.client.loadState({ reconnect: false, refreshInbox: false });
      await until(() => w.server.stateBuiltCount > stateBuiltBefore, 'first state snapshot built');
      appendRows(w, 'acctA', 300, 1, 'A+', 'assistant');
      const p2 = await w.client.loadState({ reconnect: false, refreshInbox: false });
      must(!p2.failed, 'newer state succeeded');
      gate.resolve();
      const r1 = await p1;
      must(r1 && r1.discarded === true, 'old state response discarded after parse');
      must(idsOf(w.client.messages).includes('m0300'), 'newer state applied');
      must(w.client.messages.length === 31, 'newer latest window merges 30 rows with one retained old-prefix row');
      must(idsOf(w.client.messages)[0] === 'm0270', 'old prefix row m0270 retained');

      // Part 2: stale older history response arrives after a newer state load.
      const started = { value: false };
      const gate2 = deferred();
      w.server.overrideNextHistory = async () => {
        started.value = true;
        await gate2.promise;
        const rows = w.sessions[0].rows.slice(240, 270).map(row => ({
          msgId: row.msgId, role: row.role, text: row.text,
          raw: row.raw, thinking: row.thinking, createdAtMs: row.createdAtMs,
        }));
        const seq240 = w.db.prepare('SELECT seq FROM messages WHERE session_id=? AND msg_id=?').get('acctA', 'm0240').seq;
        return { messages: rows, hasMore: true, nextCursor: 'seq:' + String(seq240) };
      };
      const pOlder = w.client.loadOlder();
      await until(() => started.value, 'delayed older history request started');
      await w.client.loadState({ reconnect: false, refreshInbox: false });
      gate2.resolve();
      const olderResult = await pOlder;
      must(olderResult && olderResult.discarded === true, 'old history response discarded');
      const d = diffMetrics(w.metrics, base);
      must(d.byEndpoint.state.requests === 3, 'three state responses parsed');
      must(d.byEndpoint.history.requests === 1, 'one history response parsed');
      must(d.client.loadDiscarded === 1, 'one state load discarded');
      must(d.client.historyDiscarded === 1, 'one history fetch discarded');
      must(d.client.staleDiscarded === 2, 'two stale responses discarded');
      must(d.parses === 4, 'four JSON responses parsed');
      return {
        staleStateDiscarded: 1,
        staleHistoryDiscarded: 1,
        stateResponsesParsed: d.byEndpoint.state.requests,
        historyResponsesParsed: d.byEndpoint.history.requests,
        parsesTotal: d.parses,
        finalNewest: idsOf(w.client.messages).at(-1),
        loadedAfter: w.client.messages.length,
      };
    },
  });

  scenarios.push({
    name: 'account_switch_same_id',
    description: '切号时两个账号消息 ID 相同（m0030..m0119）：refreshInbox 只重置引用不清理 messages，合并把 A 的旧前缀接到 B 的新窗口，跨账号混入 60 条。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctA', idPrefix: 'm', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctB', idPrefix: 'm', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
    }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
      must(w.client.messages.length === 90, 'setup loaded 90 A rows');
    },
    async action(w) {
      const oldCursor = w.client.nextCursor;
      const base = cloneJson(w.metrics);
      w.server.switchSession('acctB');
      await w.client.refreshInbox();
      const afterInboxMessages = w.client.messages.length;
      await w.client.loadState({ reconnect: false });
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const countA = rows.filter(row => typeof row.text === 'string' && row.text.startsWith('[A]')).length;
      const countB = rows.filter(row => typeof row.text === 'string' && row.text.startsWith('[B]')).length;
      const first = rows[0];
      const last = rows[rows.length - 1];
      must(afterInboxMessages === 90, 'session switch alone does not clear messages');
      must(countA === 60 && countB === 30, 'merged view mixes 60 A prefix rows with 30 B rows');
      must(String(first.id) === 'm0030' && first.text.startsWith('[A]'), 'oldest loaded row still from account A');
      must(String(last.id) === 'm0119' && last.text.startsWith('[B]'), 'newest row from account B');
      must(w.client.nextCursor === oldCursor, 'old account cursor retained');
      must(d.client.sessionResets === 1, 'session change detected once');
      must(d.byEndpoint.state.requests === 1, 'one state load after switch');
      return {
        sessionResets: d.client.sessionResets,
        oldMessagesClearedBeforeLoad: false,
        mixedAccountPrefixRows: countA,
        newAccountRows: countB,
        loadedAfter: rows.length,
        crossAccountContamination: true,
        nextCursorPreservedFromOldAccount: true,
        dbTotalCurrent: w.server.dbTotal(),
      };
    },
  });

  scenarios.push({
    name: 'account_switch_distinct',
    description: '切号时两个账号消息 ID 不同：refreshInbox 同样不清理 messages，随后 state 不重叠，桥接 3 页才把旧 90 条替换为 B 的 120 条。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctA', idPrefix: 'a', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctB', idPrefix: 'b', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
      idPrefix: 'b',
    }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
      must(w.client.messages.length === 90, 'setup loaded 90 A rows');
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      w.server.switchSession('acctB');
      await w.client.refreshInbox();
      const afterInboxMessages = w.client.messages.length;
      await w.client.loadState({ reconnect: false });
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const allB = rows.every(row => String(row.id).startsWith('b'));
      must(afterInboxMessages === 90, 'session switch alone does not clear old messages');
      must(rows.length === 120 && allB, 'replaced by 120 B rows after bridge');
      must(d.byEndpoint.history.requests === 3, 'bridged 3 history pages to exhaust B');
      must(w.client.nextCursor == null, 'cursor cleared after exhausting B');
      return {
        sessionResets: d.client.sessionResets,
        oldMessagesClearedBeforeLoad: false,
        bridgeHistoryPages: d.byEndpoint.history.requests,
        oldRowsEvictedByReplacement: 90,
        loadedAfter: rows.length,
        allRowsFromNewAccount: allB,
        nextCursorCleared: w.client.nextCursor == null,
        dbTotalCurrent: w.server.dbTotal(),
      };
    },
  });

  scenarios.push({
    name: 'draft',
    description: '草稿存在时，进度递增触发 state、加载旧页、报告变化触发 state 都不清除或覆盖输入框草稿。',
    init: () => makeWorld(ctx, { count: 300 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 1);
      w.client.draftText = '我的草稿（不要清空）';
    },
    async action(w) {
      const draft = w.client.draftText;
      const base = cloneJson(w.metrics);
      w.server.progressValue = 2;
      await w.client.pollOnce();
      await w.client.loadOlder();
      w.server.reportTotal = 1;
      w.server.reportLatestAtMs = 1_799_999_999_000;
      await w.client.refreshInbox();
      const d = diffMetrics(w.metrics, base);
      must(w.client.draftText === draft, 'draft preserved across all reloads');
      must(d.client.draftClears === 0, 'no draft clear');
      must(d.byEndpoint.state.requests >= 2, 'progress and report-change each caused state reload');
      must(d.byEndpoint.history.requests === 1, 'older page fetched');
      return {
        draftPreserved: true,
        draftText: w.client.draftText,
        progressReload: true,
        olderFetch: 1,
        reportChangedReload: true,
        stateReloads: d.byEndpoint.state.requests,
        draftClears: d.client.draftClears,
      };
    },
  });

  scenarios.push({
    name: 'guidance_receipt',
    description: '引导回执失败后保留草稿并以同一 requestId 重试成功，接收回执后仅在草稿未变时清空；撤回返回 withdrawn，全程 _load(refreshInbox:false)。',
    init: () => makeWorld(ctx, { count: 300 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.canSteer = true;
      w.server.userId = 'u-1';
      w.server.stopRequested = false;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      must(w.client._steer && w.client._steer.turn === 'turn-1', 'steer target set');
      w.client.draftText = '补充：先做A';
    },
    async action(w) {
      const target = w.client._steer;
      const base = cloneJson(w.metrics);
      w.server.failNextSend = true;
      const first = await w.client.submitSteering(target);
      const req1 = first.requestId;
      const draftAfterFailure = w.client.draftText;
      w.server.failNextSend = false;
      const retry = await w.client.submitSteering(target);
      const req2 = retry.requestId;
      const draftAfterAccept = w.client.draftText;
      const withdraw = await w.client.submitSteering(target, { withdraw: req2 });
      const d = diffMetrics(w.metrics, base);
      must(first.ok === false, 'first send failed');
      must(first.error === 'steering_changed', 'failure surfaced as steering_changed');
      must(draftAfterFailure === '补充：先做A', 'draft kept after failure');
      must(req1 === req2, 'retry reuses requestId');
      must(retry.ok === true && retry.receipt && retry.receipt.accepted === true, 'retry accepted');
      must(draftAfterAccept === '', 'draft cleared after accepted receipt');
      must(withdraw.ok === true && withdraw.receipt && withdraw.receipt.status === 'withdrawn', 'withdraw receipt validated');
      must(d.byEndpoint.send.requests === 3, 'three send calls');
      must(d.byEndpoint.state.requests === 3, 'three state reloads after steering');
      must(d.byEndpoint['task/inbox'].requests === 0, 'steering reload skips refreshInbox');
      return {
        sendCalls: d.byEndpoint.send.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        firstError: first.error,
        requestId: req1,
        requestIdReusedOnRetry: req1 === req2,
        receiptValidated: true,
        draftClearedOnAccepted: true,
        withdrawStatus: withdraw.receipt.status,
        draftAfter: w.client.draftText,
      };
    },
  });

  scenarios.push({
    name: 'guidance_draft_edit',
    description: '引导回执返回期间用户改写了草稿：回执仍被校验并触发 state 刷新，但不覆盖/清空新草稿。',
    init: () => makeWorld(ctx, { count: 300 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.canSteer = true;
      w.server.userId = 'u-1';
      w.server.stopRequested = false;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      w.client.draftText = '原始引导';
    },
    async action(w) {
      const target = w.client._steer;
      const base = cloneJson(w.metrics);
      const gate = deferred();
      w.server.gateNextSend = gate;
      const beforeSendCount = w.metrics.byEndpoint.send.requests;
      const pending = w.client.submitSteering(target);
      await until(() => w.metrics.byEndpoint.send.requests > beforeSendCount, 'steer send in flight');
      w.client.draftText = '用户继续编辑的新草稿';
      gate.resolve();
      const result = await pending;
      const d = diffMetrics(w.metrics, base);
      must(result.ok === true, 'steer accepted');
      must(w.client.draftText === '用户继续编辑的新草稿', 'edited draft kept');
      must(d.client.draftClears === 0, 'no draft clear');
      must(d.byEndpoint.state.requests === 1, 'state reload after receipt');
      must(d.byEndpoint['task/inbox'].requests === 0, 'no inbox refresh for guidance');
      return {
        draftEditedDuringFlight: true,
        draftKeptAfterReceipt: true,
        draft: w.client.draftText,
        sendCalls: d.byEndpoint.send.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        draftClears: d.client.draftClears,
      };
    },
  });

  scenarios.push({
    name: 'unread_locate',
    description: '滚离底部时新增 2 条 assistant → 未读 2；随后定位加载窗口外的 m0050，逐页回取直到命中并合并。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      w.client.scrolledAway = true;
    },
    async action(w) {
      appendRows(w, 'acctA', 1200, 2, 'A+', 'assistant');
      const baseLoad = cloneJson(w.metrics);
      await w.client.loadState({ reconnect: false, refreshInbox: false });
      const dLoad = diffMetrics(w.metrics, baseLoad);
      must(w.client.messages.length === 32, 'loaded 30 + 2 new messages (prefix 2 kept)');
      must(w.client.unreadCount === 2, 'two unread assistant rows');
      must(w.client.unreadBoundary === 'm1200', 'unread boundary first new row');
      const loadedBeforeLocate = w.client.messages.length;
      const baseLocate = cloneJson(w.metrics);
      const located = await w.client.locate('m0050');
      const dLoc = diffMetrics(w.metrics, baseLocate);
      must(located.found === true, 'm0050 located');
      must(w.client.messages.length > 1100, 'locate loaded intermediate pages');
      must(idsOf(w.client.messages).includes('m0050'), 'target present');
      must(w.client.mountedRows.has('m0050'), 'target mounted via pivot');
      must(dLoc.client.locatePages > 30, 'locate walked more than 30 pages');
      return {
        unreadCount: w.client.unreadCount,
        unreadBoundary: w.client.unreadBoundary,
        unreadReconcileRowsScanned: dLoad.client.unreadRowsScanned,
        locateTarget: 'm0050',
        locateFound: true,
        locatePages: dLoc.client.locatePages,
        locateHistoryRequests: dLoc.byEndpoint.history.requests,
        loadedBeforeLocate,
        loadedAfterLocate: w.client.messages.length,
        dbTotal: w.server.dbTotal(),
        locateMountedTarget: true,
      };
    },
  });

  return scenarios;
}
