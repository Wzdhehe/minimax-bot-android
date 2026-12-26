// SPDX-License-Identifier: AGPL-3.0-only
// Small-scale synthetic history (below seedMainHistory's 300-turn floor) with
// the same message row shape and Atlas markers so the 100-message scale runs
// through the same product history APIs.
export function seedSmallHistory(db, { turns = 50, sessionId = 'chat', startAt = 1_700_000_000_000 } = {}) {
  const insertMessage = db.prepare(
    'INSERT INTO local_runtime_message_rows (session_id, msg_id, role, created_at_ms, data_json) VALUES (?,?,?,?,?)');
  const earlyTurn = 3;
  const recentTurn = turns - 1 - 3;
  db.exec('BEGIN');
  try {
    for (let i = 0; i < turns; i++) {
      const at = startAt + i * 1000;
      const userText = i === earlyTurn ? 'Atlas 早期合同 编号 7319 请归档。'
        : i === recentTurn ? 'Atlas 近期交付 编号 9527 请核对。'
          : '请处理第 ' + i + ' 项任务，参考合同 C-' + i + ' 并继续整理。';
      const assistantText = '已完成第 ' + i + ' 项，记录编号 R-' + i + '。';
      insertMessage.run(sessionId, 'u-' + i, 'user', at,
        JSON.stringify({ msg_id: 'u-' + i, role: 'user', msg_content: userText, bunnyTurn: 'turn-' + i, bunnySpace: null }));
      insertMessage.run(sessionId, 'a-' + i, 'assistant', at + 1,
        JSON.stringify({ msg_id: 'a-' + i, role: 'assistant', msg_content: assistantText, bunnyTurn: 'turn-' + i, bunnySpace: null }));
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {
    sessionId, turns, messages: turns * 2,
    earlyMarker: 'Atlas 早期合同 编号 7319', earlyMessageId: 'u-' + earlyTurn,
    recentMarker: 'Atlas 近期交付 编号 9527', recentMessageId: 'u-' + recentTurn,
  };
}
