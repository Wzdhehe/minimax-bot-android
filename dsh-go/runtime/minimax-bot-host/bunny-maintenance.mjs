// SPDX-License-Identifier: AGPL-3.0-only
// Offline only. Keep source IDs, never another copy of message contents.
import { createHash } from 'node:crypto';
const idle = 30 * 60_000;
const norm = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s。.!！]+$/u, '');
export function preference(text) {
  if (
    typeof text !== 'string' ||
    text.length > 160 ||
    /[\p{C}\p{Zl}\p{Zp}]|密码|口令|密钥|令牌|验证码|bearer|cookie|token|api.?key|secret|password|https?:|@|\d{6}|今天|本次|这次|暂时|today|this time|[?？]/iu.test(
      text,
    )
  )
    return;
  const match = text
    .trim()
    .match(
      /^(?:请记住[，：,: ]*|我(?:更)?(?:喜欢|偏好|习惯)|以后请|I prefer |I always use |please remember (?:that )?)(.{3,150})$/iu,
    );
  return match && text.trim();
}
export function createMaintenance({ db, session, notes, briefs, now = Date.now, busy }) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_candidates(id TEXT PRIMARY KEY,digest TEXT);
    CREATE TABLE IF NOT EXISTS bunny_upkeep(singleton INTEGER PRIMARY KEY, cursor INTEGER,last INTEGER);
    INSERT OR IGNORE INTO bunny_upkeep VALUES(1,0,0)`);
  const state = () => db.prepare('SELECT * FROM bunny_upkeep').get();
  const select = `SELECT m.id,m.msg_id,m.data_json,p.meta FROM local_runtime_message_rows m
    JOIN preview_messages p ON p.id=m.msg_id WHERE m.session_id=? AND m.role='user'`;
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  function extract(row) {
    if (!row) return;
    const info = JSON.parse(row.meta),
      message = JSON.parse(row.data_json);
    if (
      info.quote ||
      info.file ||
      info.failure ||
      (info.turn && info.turn !== 'completed') ||
      message.kind ||
      !message.bunnyTurn
    )
      return;
    return preference(message.msg_content);
  }
  function candidates(items) {
    const existing = new Set(items.map((i) => norm(i.text)));
    const result = [];
    for (const { id, digest } of db.prepare('SELECT * FROM bunny_candidates ORDER BY rowid DESC').all()) {
      const text = extract(db.prepare(select + ' AND m.msg_id=?').get(session, id));
      if (!text || hash(text) !== digest || existing.has(norm(text))) {
        db.prepare('DELETE FROM bunny_candidates WHERE id=?').run(id);
        continue;
      }
      existing.add(norm(text));
      result.push({ id, text, key: Array.from(text).slice(0, 15).join('') });
    }
    return result;
  }
  let timer;
  function touch(delay = idle) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        if (busy()) touch(60000);
        else sweep();
      } catch {
        /* An unavailable DB must never break the foreground chat. */
      }
    }, delay);
    timer.unref?.();
  }
  function sweep() {
    const { cursor, last } = state();
    if (now() - last >= 86400000) {
      briefs.tidy();
      db.prepare('UPDATE bunny_upkeep SET last=?').run(now());
    }
    const saved = notes.handle({ op: 'list' });
    if (!saved.enabled) return;
    const rows = db.prepare(select + ' AND m.id>? ORDER BY m.id DESC LIMIT 100').all(session, cursor);
    for (const row of rows.reverse()) {
      const text = extract(row);
      if (text) db.prepare('INSERT OR IGNORE INTO bunny_candidates VALUES(?,?)').run(row.msg_id, hash(text));
    }
    if (rows.length) db.prepare('UPDATE bunny_upkeep SET cursor=?').run(rows.at(-1).id);
    db.exec(
      'DELETE FROM bunny_candidates WHERE rowid NOT IN (SELECT rowid FROM bunny_candidates ORDER BY rowid DESC LIMIT 12)',
    );
    candidates(saved.items);
  }
  function handle(body) {
    const current = notes.handle({ op: 'list' });
    if (['adopt', 'dismiss', 'tidy'].includes(body?.op)) {
      if (body.version !== current.version || !current.enabled) throw Error('version_conflict');
      if (body.op === 'tidy') sweep();
      else {
        const item = candidates(current.items).find((c) => c.id === body.id);
        if (!item) throw Error('version_conflict');
        if (body.op === 'adopt') {
          if (current.items.some((i) => i.kind === 'memory' && i.key === item.key))
            throw Error('version_conflict');
          const draft = notes.propose(
            'remember',
            { op: 'save', text: item.text, key: item.key },
            { kind: 'main', userMessageId: item.id },
            current.version,
          );
          notes.commit({
            action: 'remember',
            params: draft.body,
            targetVersion: String(current.version),
            allow: true,
          });
        }
        db.prepare('DELETE FROM bunny_candidates WHERE id=?').run(body.id);
      }
    } else {
      notes.handle(body);
      if (body.op === 'toggle') {
        db.exec('DELETE FROM bunny_candidates');
        db.prepare(
          'UPDATE bunny_upkeep SET cursor=(SELECT coalesce(max(id),0) FROM local_runtime_message_rows WHERE session_id=?)',
        ).run(session);
        touch();
      }
    }
    const saved = notes.handle({ op: 'list' });
    const memories = saved.items.filter((i) => i.kind === 'memory');
    const duplicates = memories
      .filter((m, i) => memories.slice(0, i).some((v) => norm(v.text) === norm(m.text)))
      .map((i) => i.key);
    return { ...saved, duplicates, candidates: saved.enabled ? candidates(saved.items) : [] };
  }
  touch();
  return { handle, touch, sweep, close: () => clearTimeout(timer) };
}
