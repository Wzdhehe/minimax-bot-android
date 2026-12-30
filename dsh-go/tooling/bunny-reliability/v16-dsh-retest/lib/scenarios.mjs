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
    initialScope: opts.initialScope,
    initialEpoch: opts.initialEpoch,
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

function displayRow(row) {
  return {
    id: row.id !== undefined ? row.id : row.msgId,
    role: row.role,
    text: row.text,
    raw: row.raw,
    thinking: row.thinking,
    createdAtMs: row.createdAtMs,
    ...(row.kind ? { kind: row.kind } : {}),
  };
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
    description: '纯进度递增 5 次（历史无变化）：progress 递增只触发 state（refreshInbox:false + progressOnly），不再附带 task/inbox；仅 progress 变化时复用主聊列表与索引。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
    },
    async action(w) {
      const beforeArray = w.client.messages;
      const before = w.client.messages.length;
      const base = cloneJson(w.metrics);
      for (let k = 1; k <= 5; k++) {
        w.server.progressValue = k;
        await w.client.pollOnce();
      }
      const d = diffMetrics(w.metrics, base);
      must(d.byEndpoint.progress.requests === 5, '5 progress polls');
      must(d.byEndpoint.state.requests === 5, '5 full state snapshots on pure progress');
      must(d.byEndpoint['task/inbox'].requests === 0, 'progress bumps do not add inbox reads');
      must(d.byEndpoint.history.requests === 0, 'no history page needed');
      must(w.client.messages.length === before, 'loaded rows unchanged');
      must(w.client.messages === beforeArray, 'messages list identity reused');
      must(d.client.indexBuilds === 0, 'history index not rebuilt on pure progress');
      must(d.client.indexRowsVisited === 0, 'index rows not visited');
      must(d.client.indexAppends === 0, 'no incremental rows appended');
      must(d.client.quietSkips === 5, 'all five progress snapshots took quiet fast path');
      must(d.client.builds === 0, 'no main-chat rebuild on pure progress');
      return {
        progressBumps: 5,
        progressPolls: d.byEndpoint.progress.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxReads: d.byEndpoint['task/inbox'].requests,
        loadedBefore: before,
        loadedAfter: w.client.messages.length,
        indexBuildsDuringAction: d.client.indexBuilds,
        indexRowsDuringAction: d.client.indexRowsVisited,
        indexAppendsDuringAction: d.client.indexAppends,
        mergeRowsDuringAction: d.client.mergeRowsScanned,
        quietSkips: d.client.quietSkips,
        buildsDuringAction: d.client.builds,
        listIdentityReused: w.client.messages === beforeArray,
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
    description: '已加载 90 条中修改/删除旧页消息，并删除最新窗口内消息：缺行被视为过滤/更正而非删除，客户端保留全部已知行（含两条已删幽灵行），旧页修改保持陈旧。',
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
      const ghost1195 = findById(w.client.messages, 'm1195');
      const prefixIds = Array.from({ length: 60 }, (_, i) => 'm' + String(1110 + i).padStart(4, '0'));
      const afterIds = new Set(idsOf(w.client.messages));
      const preservedPrefix = prefixIds.filter(id => afterIds.has(id)).length;
      must(row1120 && row1120.text === original1120 && row1120.text !== '[A] modified-stale',
        'old-row edit not seen: client keeps stale original text');
      must(Boolean(ghost1125), 'deleted old row remains as ghost');
      must(Boolean(ghost1195), 'window omission is not treated as deletion: deleted latest row remains known');
      must(!messageExists(w.db, 'acctA', 'm1125'), 'old row really deleted in DB');
      must(!messageExists(w.db, 'acctA', 'm1195'), 'latest row really deleted in DB');
      must(preservedPrefix === 60, 'all older prefix rows preserved despite absence from latest page');
      must(w.client.messages.length === 90, 'no known row falsely removed');
      must(d.byEndpoint.state.requests === 1, 'one state reload');
      must(d.byEndpoint.history.requests === 0, 'no bridge history on overlapping window');
      return {
        staleModifiedRows: 1,
        ghostDeletedRowsOld: 1,
        ghostDeletedRowsLatest: 1,
        latestDeletionRemoved: 0,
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
    description: '旧页返回倒序、边界不连续且漏 1 条（无重复 ID、回显和游标合法）：_readPage 只校验格式/回显/唯一 ID，不排序也不补洞，保留输入顺序并丢失漏行。',
    init: () => makeWorld(ctx, { count: 120 }),
    async setup(w) {
      w.client.scrolledAway = true;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      must(w.client.messages.length === 30, 'setup latest 30');
      const rows = w.sessions[0].rows;
      const subset = rows.slice(60, 89).slice().reverse(); // m0088..m0060, omits m0089
      const seq60Row = w.db.prepare('SELECT seq FROM messages WHERE session_id=? AND msg_id=?').get('acctA', 'm0060');
      const beforeCursor = w.client.nextCursor;
      const base = cloneJson(w.metrics);
      w.server.overrideNextHistoryPage = ({ before }) => ({
        messages: subset.map(displayRow),
        nextCursor: 'seq:' + String(seq60Row.seq),
      });
      const result = await w.client.loadOlder();
      const d = diffMetrics(w.metrics, base);
      const ids = idsOf(w.client.messages);
      const hasMissing = ids.includes('m0089');
      let nonMonotonic = false;
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] < ids[i - 1]) { nonMonotonic = true; break; }
      }
      must(result.loaded === 59, '30 latest + 29 unique older rows');
      must(!hasMissing, 'omitted row m0089 never loaded (no repair)');
      must(nonMonotonic, 'out-of-order page order preserved');
      must(w.client.nextCursor !== beforeCursor, 'cursor advanced by page order');
      must(d.byEndpoint.history.requests === 1, 'one history request');
      must(d.client.readRetries === 0, 'valid-looking page accepted without retry');
      return {
        pageRowsReturned: 29,
        uniqueRowsAccepted: 29,
        duplicatesDropped: 0,
        omittedRowNeverLoaded: 1,
        loadedBefore: 30,
        loadedAfter: w.client.messages.length,
        nonMonotonicOrder: true,
        orderRepaired: false,
        cursorAdvancedPastOmittedRow: true,
        historyRequests: d.byEndpoint.history.requests,
        readRetries: d.client.readRetries,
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
    description: '切号时两个账号消息 ID 相同（m0030..m0119）：新归属先清空旧消息/游标/草稿/选择/引用/未读/任务请求，再由 state 载入 B 的最新 30 条，不混入 A 前缀。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctA', idPrefix: 'm', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctB', idPrefix: 'm', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
    }),
    async setup(w) {
      w.server.inboxRequests = [{ request: { requestId: 'rA' }, task: { sessionId: 'acctA', title: 'A task' } }];
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
      must(w.client.messages.length === 90, 'setup loaded 90 A rows');
      w.client.draftText = 'A 临时草稿';
      w.client.attachment = { name: 'a.txt', localFileId: 'lf-a' };
      w.client.selectedId = 'm0119';
      w.client._quoteLinks.set('m0119', 'm0118');
      w.client._unreadIds.add('m0119');
      w.client.unreadCount = 1;
      w.client.unreadBoundary = 'm0119';
      must(w.client._taskRequests.length === 1, 'setup has one A task request');
    },
    async action(w) {
      const oldCursor = w.client.nextCursor;
      w.server.inboxRequests = [];
      w.server.switchSession('acctB');
      const base = cloneJson(w.metrics);
      await w.client.refreshInbox();
      await w.client.settle();
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const countA = rows.filter(row => typeof row.text === 'string' && row.text.startsWith('[A]')).length;
      const countB = rows.filter(row => typeof row.text === 'string' && row.text.startsWith('[B]')).length;
      must(rows.length === 30 && countB === 30 && countA === 0, 'only B latest 30 rows after owner switch');
      must(String(rows[rows.length - 1].id) === 'm0119' && rows[rows.length - 1].text.startsWith('[B]'), 'newest row from B');
      must(w.client.nextCursor !== oldCursor && w.client.nextCursor != null, 'cursor replaced from B state');
      must(d.client.ownerResets === 1, 'owner reset once');
      must(d.client.draftOwnerClears === 1, 'owner change cleared A draft');
      must(w.client.draftText === '', 'draft cleared for new account');
      must(w.client.attachment === null, 'attachment cleared for new account');
      must(w.client.selectedId === null, 'selection cleared');
      must(w.client._quoteLinks.size === 0, 'quote links cleared');
      must(w.client.unreadCount === 0 && w.client._unreadIds.size === 0, 'unread cleared');
      must(w.client._taskRequests.length === 0, 'old task requests cleared');
      must(d.byEndpoint.state.requests === 1, 'one state load after switch');
      must(d.byEndpoint['task/inbox'].requests === 1, 'one inbox read detects switch');
      must(d.byEndpoint.history.requests === 0, 'no bridge needed after scope reset');
      return {
        sessionResets: d.client.ownerResets,
        oldMessagesClearedBeforeLoad: true,
        mixedAccountPrefixRows: countA,
        newAccountRows: countB,
        loadedAfter: rows.length,
        crossAccountContamination: false,
        nextCursorPreservedFromOldAccount: false,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        historyRequests: d.byEndpoint.history.requests,
        draftCleared: w.client.draftText === '',
        dbTotalCurrent: w.server.dbTotal(),
      };
    },
  });
  scenarios.push({
    name: 'account_switch_distinct',
    description: '切号且两账号 ID 不同：新归属清空旧消息与游标，state 直接载入 B 最新 30 条，不再桥接 3 页混合旧前缀。',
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
      w.client.draftText = 'A 草稿';
    },
    async action(w) {
      const oldCursor = w.client.nextCursor;
      const base = cloneJson(w.metrics);
      w.server.switchSession('acctB');
      await w.client.refreshInbox();
      await w.client.settle();
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const allB = rows.every(row => String(row.id).startsWith('b') && String(row.text).startsWith('[B]'));
      must(rows.length === 30 && allB, 'B latest 30 rows only');
      must(w.client.nextCursor != null && w.client.nextCursor !== oldCursor, 'cursor comes from B state');
      must(w.client.draftText === '', 'A draft cleared');
      must(d.byEndpoint.history.requests === 0, 'no bridge pages after scope reset');
      must(d.byEndpoint.state.requests === 1, 'one state load');
      must(d.client.ownerResets === 1, 'one owner reset');
      return {
        sessionResets: d.client.ownerResets,
        oldMessagesClearedBeforeLoad: true,
        bridgeHistoryPages: d.byEndpoint.history.requests,
        oldRowsEvictedByReplacement: 90,
        loadedAfter: rows.length,
        allRowsFromNewAccount: allB,
        nextCursorReplaced: w.client.nextCursor != null && w.client.nextCursor !== oldCursor,
        draftCleared: true,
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

  scenarios.push({
    name: 'wrong_page_echo_retry',
    description: '旧页首次返回错误 before 回显：_readPage 用同一游标重试一次，首次坏页不提交，第二次合法页正常合并。',
    init: () => makeWorld(ctx, { count: 120 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      const beforeCursor = w.client.nextCursor;
      const rows = w.sessions[0].rows;
      const badRows = rows.slice(30, 60).map(displayRow);
      const base = cloneJson(w.metrics);
      w.server.overrideNextHistoryPage = () => ({
        before: 'wrong-echo',
        messages: badRows,
        nextCursor: 'seq:999999',
      });
      const result = await w.client.loadOlder();
      const d = diffMetrics(w.metrics, base);
      const ids = idsOf(w.client.messages);
      must(result.loaded === 60, 'accepted second page yields 30 latest + 30 older');
      must(ids.includes('m0090') && ids.includes('m0060'), 'latest boundary and older boundary loaded');
      must(!ids.includes('m0030') && !ids.includes('m0031'), 'rejected first page rows never committed');
      must(w.client.nextCursor !== beforeCursor && w.client.nextCursor != null, 'cursor advanced from accepted page');
      must(d.byEndpoint.history.requests === 2, 'same cursor requested twice');
      must(d.client.readRetries === 1, 'one retry on bad echo');
      let monotonic = true;
      for (let i = 1; i < ids.length; i++) if (ids[i] < ids[i - 1]) { monotonic = false; break; }
      must(monotonic, 'accepted page keeps monotonic order');
      return {
        attempts: d.byEndpoint.history.requests,
        retries: d.client.readRetries,
        badPageAccepted: false,
        loadedBefore: 30,
        loadedAfter: w.client.messages.length,
        cursorAdvanced: w.client.nextCursor !== beforeCursor,
        monotonic,
      };
    },
  });

  scenarios.push({
    name: 'wrong_page_persistent',
    description: '旧页持续返回错误回显：同游标两次尝试均拒绝，loadOlder 失败且不提交坏页、不推进游标。',
    init: () => makeWorld(ctx, { count: 120 }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
    },
    async action(w) {
      const beforeCursor = w.client.nextCursor;
      const beforeIds = idsOf(w.client.messages);
      const base = cloneJson(w.metrics);
      const bad = () => {
        w.server.overrideNextHistoryPage = bad;
        return {
          before: 'wrong-echo',
          messages: [{ id: 'evil1', role: 'assistant', text: 'bad page', createdAtMs: 1 }],
          nextCursor: 'seq:1',
        };
      };
      w.server.overrideNextHistoryPage = bad;
      const result = await w.client.loadOlder();
      w.server.overrideNextHistoryPage = null;
      const d = diffMetrics(w.metrics, base);
      const ids = idsOf(w.client.messages);
      must(result.failed === true, 'loadOlder failed on persistent bad page');
      must(result.error === 'FormatException', 'failure surfaced as FormatException');
      must(ids.length === 30 && !ids.includes('evil1'), 'bad page not committed');
      must(JSON.stringify(ids) === JSON.stringify(beforeIds), 'existing loaded rows unchanged');
      must(w.client.nextCursor === beforeCursor, 'cursor unchanged');
      must(d.byEndpoint.history.requests === 2, 'two attempts on same cursor');
      must(d.client.readRetries === 1, 'one retry');
      must(d.client.historyRejected === 1, 'rejected page counted');
      return {
        failed: true,
        error: result.error,
        attempts: d.byEndpoint.history.requests,
        retries: d.client.readRetries,
        loadedBefore: 30,
        loadedAfter: w.client.messages.length,
        cursorUnchanged: true,
        badPageCommitted: false,
      };
    },
  });

  scenarios.push({
    name: 'epoch_rotate_keeps_draft',
    description: '共享设备同一身份仅代次轮换：清理消息/游标/未读/任务请求但保留草稿；旧代次迟到的 history 页被拒绝，不提交。',
    init: () => makeWorld(ctx, {
      sessions: [{ sessionId: 'main', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'main', idPrefix: 'm', pad: 4, tag: 'M' }) }],
      initialSession: 'main',
      initialScope: 'owner-A',
      initialEpoch: 'epoch-a',
    }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      w.client.draftText = 'same-profile-draft';
      w.client.attachment = { name: 'same.txt', localFileId: 'lf-same' };
      w.client.selectedId = 'm0119';
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      w.server.switchOwner({ sessionId: 'main', scope: 'owner-A', epoch: 'epoch-b' });
      await w.client.refreshInbox();
      await w.client.settle();
      const afterRotate = diffMetrics(w.metrics, base);
      must(w.client.messages.length === 30, 'state window reloaded after epoch rotation');
      must(w.client.draftText === 'same-profile-draft', 'same-profile draft preserved on epoch rotation');
      must(w.client.attachment != null, 'same-profile attachment preserved');
      must(w.client.selectedId === null, 'selection cleared on rotation');
      must(afterRotate.client.ownerResets === 1, 'one rotation reset');
      must(afterRotate.client.draftOwnerClears === 0, 'no owner draft clear');
      must(afterRotate.byEndpoint.state.requests === 1, 'one state reload');
      must(afterRotate.byEndpoint['task/inbox'].requests === 1, 'one inbox read');
      must(afterRotate.byEndpoint.history.requests === 0, 'no bridge after rotation');
      const cursorBefore = w.client.nextCursor;
      const beforeIds = idsOf(w.client.messages);
      const base2 = cloneJson(w.metrics);
      w.server.overrideNextHistoryPage = () => ({
        historyEpoch: 'epoch-a',
        messages: [displayRow(w.sessions[0].rows[0])],
        nextCursor: 'seq:999',
      });
      const older = await w.client.loadOlder();
      const d2 = diffMetrics(w.metrics, base2);
      must(older.failed === true, 'old-epoch page rejected');
      must(w.client.nextCursor === cursorBefore, 'cursor not advanced by old-epoch page');
      must(JSON.stringify(idsOf(w.client.messages)) === JSON.stringify(beforeIds), 'loaded rows unchanged after old-epoch page');
      must(d2.client.historyRejected === 1, 'old-epoch page rejected once');
      must(d2.byEndpoint.history.requests === 1, 'epoch mismatch rejects without retry');
      return {
        scopeRotated: true,
        draftPreserved: true,
        attachmentPreserved: true,
        draftOwnerClears: afterRotate.client.draftOwnerClears,
        stateReloads: afterRotate.byEndpoint.state.requests,
        inboxReads: afterRotate.byEndpoint['task/inbox'].requests,
        historyBefore: afterRotate.byEndpoint.history.requests,
        oldEpochPageRejected: true,
        oldEpochPageRequests: d2.byEndpoint.history.requests,
        cursorUnchanged: true,
        loadedAfter: w.client.messages.length,
      };
    },
  });

  scenarios.push({
    name: 'shared_device_owner_isolation',
    description: '共享设备同一主聊历史与同一批消息 ID（mainSessionId、正文均不变），仅 owner/historyScope 与代次换成 B：清空 A 的临时草稿、选择、引用、未读、任务请求与旧消息前缀，重新载入 B 的最新 30 条。',
    init: () => makeWorld(ctx, {
      count: 120,
      sessions: [{ sessionId: 'shared-main', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'shared-main', idPrefix: 'm', pad: 4, tag: 'S' }) }],
      initialSession: 'shared-main',
      initialScope: 'owner-A',
      initialEpoch: 'epoch-a',
      viewportRows: 12,
    }),
    async setup(w) {
      w.server.inboxRequests = [{ request: { requestId: 'rA' }, task: { sessionId: 'shared-main', title: 'A task' } }];
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
      must(w.client.messages.length === 90, 'setup loaded 90 shared rows');
      w.client.scrolledAway = true;
      appendRows(w, 'shared-main', 120, 1, 'S+', 'assistant');
      await w.client.loadState({ reconnect: false, refreshInbox: false });
      w.client.draftText = 'A 临时草稿';
      w.client.attachment = { name: 'a-only.txt', localFileId: 'lf-a' };
      w.client.selectedId = 'm0119';
      w.client._quoteLinks.set('m0119', 'm0118');
      must(w.client.unreadCount === 1, 'setup has one unread');
      must(w.client._taskRequests.length === 1, 'setup has A task request');
    },
    async action(w) {
      const oldCursor = w.client.nextCursor;
      const oldMainSession = w.client._mainSession;
      const oldLast = w.client.messages[w.client.messages.length - 1];
      const beforeLoaded = w.client.messages.length;
      w.server.inboxRequests = [];
      w.server.switchOwner({ sessionId: 'shared-main', scope: 'owner-B', epoch: 'epoch-b' });
      const base = cloneJson(w.metrics);
      await w.client.refreshInbox();
      await w.client.settle();
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const ids = idsOf(rows);
      must(w.client._mainSession === oldMainSession, 'mainSessionId unchanged on shared device');
      must(w.client._historyScope === 'owner-B', 'owner scope switched to B');
      must(rows.length === 30, 'loaded only B latest window, old prefix dropped');
      must(!ids.includes('m0030') && !ids.includes('m0060'), 'A prefix rows removed');
      must(String(rows[rows.length - 1].id) === String(oldLast.id) && rows[rows.length - 1].text === oldLast.text, 'shared timeline tail body unchanged');
      must(w.client.draftText === '', 'A draft cleared on owner change');
      must(w.client.attachment === null, 'A attachment cleared');
      must(w.client.selectedId === null, 'selection cleared');
      must(w.client._quoteLinks.size === 0, 'quote links cleared');
      must(w.client.unreadCount === 0 && w.client._unreadIds.size === 0, 'unread cleared');
      must(w.client._taskRequests.length === 0, 'A task requests cleared');
      must(w.client.nextCursor !== oldCursor && w.client.nextCursor != null, 'cursor from B state');
      must(d.client.ownerResets === 1, 'owner reset once');
      must(d.client.draftOwnerClears === 1, 'A draft clear counted');
      must(d.byEndpoint.state.requests === 1, 'one state reload for B');
      must(d.byEndpoint['task/inbox'].requests === 1, 'one inbox read detects owner');
      must(d.byEndpoint.history.requests === 0, 'no bridge across owner reset');
      return {
        mainSessionPreserved: true,
        sharedTimelineBodyPreserved: true,
        loadedBefore: beforeLoaded,
        loadedAfter: rows.length,
        oldPrefixDropped: true,
        draftCleared: true,
        attachmentCleared: true,
        selectionCleared: true,
        quotesCleared: true,
        unreadCleared: true,
        taskRequestsCleared: true,
        cursorReplaced: true,
        ownerResets: d.client.ownerResets,
        draftOwnerClears: d.client.draftOwnerClears,
        stateReloads: d.byEndpoint.state.requests,
        inboxReads: d.byEndpoint['task/inbox'].requests,
        historyRequests: d.byEndpoint.history.requests,
      };
    },
  });

  scenarios.push({
    name: 'late_inbox_cannot_roll_owner',
    description: '旧账号 inbox 响应被闸门延迟到新账号 state 已生效后才返回：迟到 inbox 被 ownerEpoch 丢弃，不能回滚归属、消息或新草稿。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctA', idPrefix: 'm', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctB', idPrefix: 'm', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
    }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      w.client.draftText = 'A draft';
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      const gate = deferred();
      w.server.inboxRequests = [{ request: { requestId: 'rA' }, task: { sessionId: 'acctA', title: 'late A task' } }];
      w.server.gateNextInbox = gate;
      const beforeInbox = w.metrics.server.inboxCalls;
      const pending = w.client.refreshInbox();
      await until(() => w.metrics.server.inboxCalls > beforeInbox, 'gated inbox entered');
      w.server.inboxRequests = [];
      w.server.switchSession('acctB');
      await w.client.loadState({ reconnect: false, refreshInbox: false });
      const scopeB = w.client._historyScope;
      const epochB = w.client._historyEpoch;
      w.client.draftText = 'B draft';
      gate.resolve();
      const late = await pending;
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const allB = rows.every(row => String(row.text).startsWith('[B]'));
      must(late === null, 'late inbox discarded');
      must(rows.length === 30 && allB, 'B state rows retained');
      must(w.client.draftText === 'B draft', 'B draft retained');
      must(w.client._historyScope === scopeB && w.client._historyEpoch === epochB, 'owner/epoch not rolled back');
      must(w.client._taskRequests.length === 0, 'late A requests not applied');
      must(d.byEndpoint.state.requests === 1, 'B state read');
      must(d.byEndpoint['task/inbox'].requests === 1, 'one gated inbox read');
      must(d.client.ownerResets === 1, 'only state switch reset owner');
      return {
        lateInboxDiscarded: true,
        ownerRolledBack: false,
        draftAfter: w.client.draftText,
        loadedAfter: rows.length,
        allRowsFromOwnerB: allB,
        scopeRetained: true,
        lateRequestsApplied: 0,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        ownerResets: d.client.ownerResets,
      };
    },
  });

  scenarios.push({
    name: 'late_state_after_new_inbox_owner',
    description: '旧账号 state 快照被闸门延迟；期间 inbox 发现新账号并触发新 state 生效；旧 state 迟到后被 generation 丢弃，不覆盖新消息和草稿。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctA', idPrefix: 'm', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 120, sessionId: 'acctB', idPrefix: 'm', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
    }),
    async setup(w) {
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      w.client.draftText = 'A draft';
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      const gate = deferred();
      w.server.gateNextState = gate;
      const beforeBuilt = w.server.stateCompleted || 0;
      const pending = w.client.loadState({ reconnect: false, refreshInbox: false });
      await until(() => (w.server.stateCompleted || 0) > beforeBuilt, 'old state snapshot built');
      w.server.switchSession('acctB');
      await w.client.refreshInbox();
      await w.client.settle();
      const scopeB = w.client._historyScope;
      const epochB = w.client._historyEpoch;
      w.client.draftText = 'B draft';
      gate.resolve();
      const stale = await pending;
      const d = diffMetrics(w.metrics, base);
      const rows = w.client.messages;
      const allB = rows.every(row => String(row.text).startsWith('[B]'));
      must(stale && stale.discarded === true, 'late old state discarded');
      must(rows.length === 30 && allB, 'B rows retained');
      must(w.client.draftText === 'B draft', 'B draft retained');
      must(w.client._historyScope === scopeB && w.client._historyEpoch === epochB, 'owner/epoch retained');
      must(d.byEndpoint.state.requests === 2, 'old state and new state both parsed');
      must(d.byEndpoint['task/inbox'].requests === 1, 'inbox detected new owner');
      must(d.client.loadDiscarded === 1, 'old state discarded once');
      must(d.client.ownerResets === 1, 'owner reset once');
      return {
        staleStateDiscarded: true,
        ownerRolledBack: false,
        draftAfter: w.client.draftText,
        loadedAfter: rows.length,
        allRowsFromOwnerB: allB,
        stateResponsesParsed: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        loadDiscarded: d.client.loadDiscarded,
        ownerResets: d.client.ownerResets,
      };
    },
  });

  scenarios.push({
    name: 'late_steer_receipt_after_owner_switch',
    description: '旧账号引导回执被延迟到切号后返回：目标已失效，回执被标记 stale，不清空新账号草稿，也不触发旧回执重载。',
    init: () => makeWorld(ctx, {
      sessions: [
        { sessionId: 'acctA', rows: makeRows({ seed: ctx.seed, count: 300, sessionId: 'acctA', idPrefix: 'm', pad: 4, tag: 'A' }) },
        { sessionId: 'acctB', rows: makeRows({ seed: ctx.seed, count: 300, sessionId: 'acctB', idPrefix: 'm', pad: 4, tag: 'B' }) },
      ],
      initialSession: 'acctA',
    }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.canSteer = true;
      w.server.userId = 'u-1';
      w.server.stopRequested = false;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      must(w.client._steer && w.client._steer.turn === 'turn-1', 'steer target set');
      w.client.draftText = 'A guidance';
    },
    async action(w) {
      const base = cloneJson(w.metrics);
      const target = w.client._steer;
      const gate = deferred();
      w.server.gateNextSend = gate;
      const beforeSend = w.metrics.byEndpoint.send.requests;
      const pending = w.client.submitSteering(target);
      await until(() => w.metrics.byEndpoint.send.requests > beforeSend, 'steer send in flight');
      const oldEpoch = w.server.historyEpoch;
      w.server.switchSession('acctB', { activeEpoch: oldEpoch });
      await w.client.refreshInbox();
      await w.client.settle();
      w.client.draftText = 'B draft';
      gate.resolve();
      const result = await pending;
      const d = diffMetrics(w.metrics, base);
      must(result && result.stale === true, 'late steer receipt marked stale');
      must(w.client.draftText === 'B draft', 'B draft retained after late receipt');
      must(result.draft === 'B draft', 'stale result reports current draft');
      must(w.client._steer === null, 'old steer target disabled');
      must(w.client.waiting === true, 'old turn still draining in background-like state');
      must(d.byEndpoint.send.requests === 1, 'one send call');
      must(d.byEndpoint.state.requests === 1, 'only new-owner state reload');
      must(d.byEndpoint['task/inbox'].requests === 1, 'one inbox read detects owner');
      must(d.client.draftOwnerClears === 1, 'only A draft cleared on owner change');
      return {
        staleReceiptRejected: true,
        draftAfter: w.client.draftText,
        draftClearedByLateReceipt: false,
        steerTargetDisabled: true,
        stateReloads: d.byEndpoint.state.requests,
        inboxRequests: d.byEndpoint['task/inbox'].requests,
        sendCalls: d.byEndpoint.send.requests,
        draftOwnerClears: d.client.draftOwnerClears,
      };
    },
  });

  scenarios.push({
    name: 'progress_growth_incremental',
    description: '进度递增且历史每次追加 1 条：每次 progress 仍取 state、不附带 inbox；合并只追加新行并复用索引，主聊随新增行更新 5 次。',
    init: () => makeWorld(ctx, { count: 1200 }),
    async setup(w) {
      w.server.running = true;
      w.server.turnId = 'turn-1';
      w.server.progressValue = 0;
      await w.client.loadState({ reconnect: true, refreshInbox: true });
      await loadOlderPages(w.client, 2);
    },
    async action(w) {
      const beforeArray = w.client.messages;
      const before = w.client.messages.length;
      const base = cloneJson(w.metrics);
      for (let k = 1; k <= 5; k++) {
        appendRows(w, 'acctA', 1200 + (k - 1), 1, 'A+', 'assistant');
        w.server.progressValue = k;
        await w.client.pollOnce();
      }
      const d = diffMetrics(w.metrics, base);
      must(d.byEndpoint.progress.requests === 5, '5 progress polls');
      must(d.byEndpoint.state.requests === 5, '5 state snapshots');
      must(d.byEndpoint['task/inbox'].requests === 0, 'no inbox reads on progress growth');
      must(d.byEndpoint.history.requests === 0, 'no history page needed');
      must(w.client.messages.length === before + 5, 'five appended rows loaded');
      must(w.client.messages === beforeArray, 'messages list identity reused');
      must(String(w.client.messages[w.client.messages.length - 1].id) === 'm1204', 'last appended row m1204');
      must(d.client.indexBuilds === 0, 'index not fully rebuilt');
      must(d.client.indexAppends === 5, 'five incremental appends');
      must(d.client.indexRowsVisited === 5, 'index visited only appended rows');
      must(d.client.builds === 5, 'main chat rebuilt once per history growth');
      must(d.client.quietSkips === 0, 'growth does not take quiet fast path');
      return {
        progressBumps: 5,
        progressPolls: d.byEndpoint.progress.requests,
        stateReloads: d.byEndpoint.state.requests,
        inboxReads: d.byEndpoint['task/inbox'].requests,
        loadedBefore: before,
        loadedAfter: w.client.messages.length,
        indexBuildsDuringAction: d.client.indexBuilds,
        indexAppendsDuringAction: d.client.indexAppends,
        indexRowsDuringAction: d.client.indexRowsVisited,
        buildsDuringAction: d.client.builds,
        quietSkips: d.client.quietSkips,
        listIdentityReused: true,
        responseBytesAction: d.responseBytes,
      };
    },
  });
  return scenarios;
}
