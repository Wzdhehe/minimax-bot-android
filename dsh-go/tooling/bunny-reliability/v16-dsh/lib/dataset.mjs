// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic synthetic dataset for V16 offline fixture. No real accounts,
// secrets, network or user data. SQLite via node:sqlite (in-memory).

import { DatabaseSync } from 'node:sqlite';

export const BASE_TIME = 1_800_000_000_000;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomPick(next, arr) {
  return arr[Math.floor(next() * arr.length) % arr.length];
}

const WORDS = [
  '同步', '进度', '草稿', '历史', '分页', '桥接', '索引', '渲染', '回执', '未读',
  '定位', '断线', '重连', '会话', '窗口', '消息', '审批', '任务', '截断', '流式',
  'sync', 'delta', 'history', 'cursor', 'window', 'render', 'merge', 'draft', 'unread', 'locate'
];

export function syntheticText(next, index, maxWords) {
  const count = 8 + Math.floor(next() * maxWords);
  const parts = [];
  for (let i = 0; i < count; i++) parts.push(randomPick(next, WORDS));
  return 'm' + String(index).padStart(4, '0') + ' ' + parts.join(' ');
}

export function makeRows(options) {
  const {
    seed = 20261230,
    count = 1200,
    sessionId = 'acctA',
    idPrefix = 'm',
    pad = 4,
    tag = 'A',
    baseTime = BASE_TIME,
    maxWords = 24,
    startIndex = 0,
  } = options || {};
  const next = mulberry32(seed + sessionId.length * 97 + count);
  const rows = [];
  let time = baseTime;
  for (let i = 0; i < count; i++) {
    const index = startIndex + i;
    const gap = i % 11 === 0 ? 7 * 60 * 1000 : 20 * 1000 + Math.floor(next() * 100 * 1000);
    time += gap;
    const role = index % 2 === 0 ? 'user' : 'assistant';
    const text = '[' + tag + '] ' + syntheticText(next, index, maxWords);
    const msgId = idPrefix + String(index).padStart(pad, '0');
    rows.push({
      index,
      msgId,
      role,
      text,
      createdAtMs: time,
      // Keep all rows projection-visible so window/bridge assertions measure
      // pagination behavior. The product kind filter is documented separately
      // in the report; a dedicated option can inject kind rows when needed.
      kind: null,
      // Private fields exist only inside the synthetic query row; the real
      // bunny-store-session projection drops them before the HTTP response.
      raw: { private: 'synthetic-private', timestamp: time },
      thinking: 'synthetic-hidden-reasoning',
    });
  }
  return rows;
}

export function createSyntheticDb(sessions) {
  // sessions: array of {sessionId, rows}
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode = MEMORY');
  db.exec(
    'CREATE TABLE messages (' +
    'seq INTEGER PRIMARY KEY AUTOINCREMENT, ' +
    'session_id TEXT NOT NULL, ' +
    'msg_id TEXT NOT NULL, ' +
    'role TEXT NOT NULL, ' +
    'text TEXT NOT NULL, ' +
    'created_at_ms INTEGER, ' +
    'kind TEXT, ' +
    'UNIQUE(session_id, msg_id)' +
    ')'
  );
  db.exec('CREATE INDEX messages_session_seq ON messages(session_id, seq)');
  db.exec('CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  db.exec('CREATE TABLE steering (session_id TEXT NOT NULL, message TEXT NOT NULL, request TEXT NOT NULL, run TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL)');
  const insertMessage = db.prepare('INSERT INTO messages(session_id, msg_id, role, text, created_at_ms, kind) VALUES (?,?,?,?,?,?)');
  const insertMeta = db.prepare('INSERT OR IGNORE INTO preview_messages(id, meta) VALUES (?,?)');
  const insertSteering = db.prepare('INSERT INTO steering(session_id, message, request, run, body, status) VALUES (?,?,?,?,?,?)');
  db.exec('BEGIN');
  let metaCount = 0;
  let steeringCount = 0;
  for (const session of sessions || []) {
    const sid = session.sessionId;
    const rows = session.rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      insertMessage.run(sid, row.msgId, row.role, row.text, row.createdAtMs, row.kind || null);
      if (i % 17 === 0) {
        const meta = {
          files: [{ id: 'f-' + sid + '-' + i, name: 'note-' + i + '.md', size: 256 + (i % 2048), mime: 'text/markdown' }]
        };
        insertMeta.run(row.msgId, JSON.stringify(meta));
        metaCount++;
      }
      if (row.role === 'user' && i % 23 === 0) {
        insertSteering.run(sid, row.msgId, 'steer-' + i, 'run-' + i, '用户补充说明 ' + i, 'consumed');
        steeringCount++;
      }
    }
  }
  db.exec('COMMIT');
  return { db, metaCount, steeringCount };
}

export function insertRows(db, sessionId, rows) {
  const insertMessage = db.prepare('INSERT INTO messages(session_id, msg_id, role, text, created_at_ms, kind) VALUES (?,?,?,?,?,?)');
  db.exec('BEGIN');
  for (const row of rows) {
    insertMessage.run(sessionId, row.msgId, row.role, row.text, row.createdAtMs, row.kind || null);
  }
  db.exec('COMMIT');
}

export function deleteMessage(db, sessionId, msgId) {
  const info = db.prepare('DELETE FROM messages WHERE session_id=? AND msg_id=?').run(sessionId, msgId);
  return Number(info.changes || 0);
}

export function updateMessageText(db, sessionId, msgId, text) {
  const info = db.prepare('UPDATE messages SET text=? WHERE session_id=? AND msg_id=?').run(text, sessionId, msgId);
  return Number(info.changes || 0);
}

export function messageCount(db, sessionId) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE session_id=?').get(sessionId);
  return row ? Number(row.c) : 0;
}

export function messageExists(db, sessionId, msgId) {
  return Boolean(db.prepare('SELECT 1 AS ok FROM messages WHERE session_id=? AND msg_id=?').get(sessionId, msgId));
}
