// SPDX-License-Identifier: AGPL-3.0-only
// Reproducible synthetic chat/task history built on the real runtime tables.
// Seeds message rows, preview metadata, task events and attachments; queries
// always run through the product bunny-history module.
import { createBunnyHistory } from '../../../runtime/minimax-bot-host/bunny-history.mjs';

export const DEFAULT_MODEL = {
  providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-responses',
  contextWindow: 128000, maxTokens: 2048,
};

export function createHistoryTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_runtime_message_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      msg_id TEXT NOT NULL,
      role TEXT,
      created_at_ms INTEGER NOT NULL,
      data_json TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS bunny_rel_message_rows_msg
      ON local_runtime_message_rows(session_id, msg_id);
    CREATE TABLE IF NOT EXISTS preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS preview_attachments (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, data BLOB NOT NULL DEFAULT x'', created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bunny_task_input_extras (
      input_id INTEGER PRIMARY KEY, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bunny_task_events (
      session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL,
      dedupe_key TEXT, payload_json TEXT NOT NULL, created_at_ms INTEGER,
      PRIMARY KEY(session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS bunny_rel_task_events_dedupe
      ON bunny_task_events(session_id, dedupe_key);
    CREATE TABLE IF NOT EXISTS bunny_mobile_segments (session TEXT, kind TEXT, body TEXT);
  `);
}

export function seedMainHistory(db, {
  sessionId = 'chat', turns, startAt = 1_700_000_000_000,
  earlyTurn = 7, recentOffset = 3, attachTurn = 100, guestTurn = 150, quoteTurn = 200, cardTurn = 250,
} = {}) {
  if (!Number.isInteger(turns) || turns < 300) throw Error('turns_required');
  const insertMessage = db.prepare(
    'INSERT INTO local_runtime_message_rows (session_id, msg_id, role, created_at_ms, data_json) VALUES (?,?,?,?,?)');
  const insertMeta = db.prepare('INSERT OR REPLACE INTO preview_messages (id, meta) VALUES (?,?)');
  const insertAttachment = db.prepare(
    'INSERT OR REPLACE INTO preview_attachments (id, name, mime, size, data, created_at) VALUES (?,?,?,?,?,?)');
  const recentTurn = turns - 1 - recentOffset;
  db.exec('BEGIN');
  try {
    for (let i = 0; i < turns; i++) {
      const turnId = 'turn-' + i;
      const at = startAt + i * 1000;
      const userText = i === earlyTurn ? 'Atlas 早期合同 编号 7319 请归档。'
        : i === recentTurn ? 'Atlas 近期交付 编号 9527 请核对。'
          : '请处理第 ' + i + ' 项任务，参考合同 C-' + i + ' 并继续整理。';
      const assistantText = '已完成第 ' + i + ' 项，记录编号 R-' + i + '。';
      const userId = 'u-' + i;
      const assistantId = 'a-' + i;
      insertMessage.run(sessionId, userId, 'user', at,
        JSON.stringify({ msg_id: userId, role: 'user', msg_content: userText, bunnyTurn: turnId, bunnySpace: null }));
      insertMessage.run(sessionId, assistantId, 'assistant', at + 1,
        JSON.stringify({ msg_id: assistantId, role: 'assistant', msg_content: assistantText, bunnyTurn: turnId, bunnySpace: null }));
      if (i === attachTurn) {
        insertMeta.run(userId, JSON.stringify({
          file: '季度报表.csv', fileMime: 'text/csv', fileSize: 2345, fileKind: 'local',
          fileId: 'att-' + attachTurn, filePath: '/attachments/att-' + attachTurn + '/季度报表.csv',
          caption: '季度销售数据表',
        }));
      }
      if (i === guestTurn) {
        insertAttachment.run('att-guest-' + guestTurn, '会议记录.txt', 'text/plain', 128,
          Buffer.from('会议记录'), startAt + i * 1000);
        insertMeta.run(userId, JSON.stringify({
          file: '会议记录.txt', fileMime: 'text/plain', fileSize: 128, fileKind: 'local',
          fileId: 'att-guest-' + guestTurn,
          filePath: '/attachments/att-guest-' + guestTurn + '/会议记录.txt',
          caption: '语音转写稿',
        }));
      }
      if (i === quoteTurn) {
        insertMeta.run(assistantId, JSON.stringify({
          quote: { role: 'user', text: '早期要求：报告用中文' },
        }));
      }
      if (i === cardTurn) {
        insertMeta.run(userId, JSON.stringify({
          ask: { question: '是否继续处理？', status: 'completed', options: ['继续', '停止'] },
        }));
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {
    sessionId, turns, messages: turns * 2,
    earlyMarker: 'Atlas 早期合同 编号 7319', earlyMessageId: 'u-' + earlyTurn,
    recentMarker: 'Atlas 近期交付 编号 9527', recentMessageId: 'u-' + recentTurn,
    attachmentMessageId: 'u-' + attachTurn, guestAttachmentMessageId: 'u-' + guestTurn,
    quoteMessageId: 'a-' + quoteTurn, cardMessageId: 'u-' + cardTurn,
    attachmentName: '季度报表.csv', guestAttachmentName: '会议记录.txt',
  };
}

export function seedTaskHistory(db, { sessionId = 'job-atlas', turns = 80, startAt = 1_700_500_000_000 } = {}) {
  const insertMessage = db.prepare(
    'INSERT INTO local_runtime_message_rows (session_id, msg_id, role, created_at_ms, data_json) VALUES (?,?,?,?,?)');
  const insertEvent = db.prepare(
    'INSERT INTO bunny_task_events (session_id, seq, type, dedupe_key, payload_json, created_at_ms) VALUES (?,?,?,?,?,?)');
  let seq = 0;
  db.exec('BEGIN');
  try {
    for (let i = 0; i < turns; i++) {
      const turnId = 'task-turn-' + i;
      const at = startAt + i * 1000;
      const userId = 'tu-' + i;
      const assistantId = 'ta-' + i;
      const userText = i === 0 ? '分析 季度报表.csv 并生成摘要报告。' : '请继续任务第 ' + i + ' 步，核对 Atlas 数据。';
      const assistantText = '任务第 ' + i + ' 步处理完成，继续下一步。';
      insertMessage.run(sessionId, userId, 'user', at,
        JSON.stringify({ msg_id: userId, role: 'user', msg_content: userText, bunnyTurn: turnId, bunnySpace: null }));
      insertMessage.run(sessionId, assistantId, 'assistant', at + 1,
        JSON.stringify({ msg_id: assistantId, role: 'assistant', msg_content: assistantText, bunnyTurn: turnId, bunnySpace: null }));
      insertEvent.run(sessionId, ++seq, 'message.user', 'message:' + userId,
        JSON.stringify({ messageId: userId, text: userText }), at);
      insertEvent.run(sessionId, ++seq, 'message.assistant', 'message:' + assistantId,
        JSON.stringify({ messageId: assistantId, text: assistantText }), at + 1);
      for (let tool = 1; tool <= 3; tool++) {
        const callId = 'round-' + i + ':tool-' + tool;
        insertEvent.run(sessionId, ++seq, 'tool.started', 'tool:' + callId + ':started',
          JSON.stringify({ toolCallId: callId, name: 'read_attachment', sequence: tool,
            args: { id: 'att-secret', marker: 'TOOL_ARGS_SECRET_XYZ' } }), at + 2);
        insertEvent.run(sessionId, ++seq, 'tool.finished', 'tool:' + callId + ':finished',
          JSON.stringify({ toolCallId: callId, name: 'read_attachment', sequence: tool,
            status: 'completed', result: JSON.stringify({ ok: true, text: 'TOOL_RESULT_SECRET_XYZ' }) }), at + 3);
      }
      insertEvent.run(sessionId, ++seq, 'thinking.summary', 'thinking:' + turnId + ':1',
        JSON.stringify({ step: 1, text: 'PRIVATE_THOUGHT_XYZ 分析中', truncated: false }), at + 4);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {
    sessionId, turns, messages: turns * 2,
    toolCalls: turns * 3, events: seq,
  };
}

export function createHistoryWorld({
  db, contextStore, main = 'chat', tasks = [], models, budget = () => 1_000_000,
  now = () => Date.now(), busy = () => false, invalidate = () => {}, filesMeta,
  listSpaces = async () => [],
} = {}) {
  const views = [...tasks];
  const resolvedModels = models ?? { assistant: DEFAULT_MODEL, task: DEFAULT_MODEL };
  const api = createBunnyHistory({
    db, main, tasks: async () => views, getModels: async () => resolvedModels,
    segmentWindow: undefined, listSpaces, contextStore, budget, busy, invalidate,
    filesMeta: filesMeta ?? (ids => ids.map(id => ({ name: '交付-' + id }))),
    now,
  });
  const list = body => api.handle({ op: 'list', ...body });
  const read = messageId => api.handle({ op: 'read', message_id: messageId });
  const searchAll = async (body = {}, maxPages = 80) => {
    let cursor;
    let pages = 0;
    const items = [];
    for (;;) {
      const page = await api.handle({ op: 'list', ...body, ...(cursor ? { cursor } : {}) });
      pages++;
      items.push(...page.items);
      cursor = page.next_cursor;
      if (!cursor || pages >= maxPages) return { items, pages, nextCursor: cursor ?? null };
    }
  };
  const preview = ids => api.handle({ op: 'preview', ids });
  const remove = token => api.handle({ op: 'delete', token });
  return { api, views, list, read, searchAll, preview, remove, invoke: api.invoke, taskPage: api.taskPage };
}
