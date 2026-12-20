// SPDX-License-Identifier: AGPL-3.0-only
// Offline only. Keep source IDs, never another copy of message contents.
import { createHash } from 'node:crypto';
const idle = 30 * 60_000;
import { preference, normalized as norm, matches, topic } from './bunny-preferences.mjs';
export { preference };
export function createMaintenance({ db, session, notes, briefs, now = Date.now, busy }) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_candidates(id TEXT PRIMARY KEY,digest TEXT);
    CREATE TABLE IF NOT EXISTS bunny_upkeep(singleton INTEGER PRIMARY KEY, cursor INTEGER,last INTEGER);
    INSERT OR IGNORE INTO bunny_upkeep VALUES(1,0,0)`);
  // Only the direct UI append path registers provenance. Task instructions,
  // scheduled inputs, approvals, model rework and peer messages never enter it.
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_user_followups(
    input_id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, digest TEXT NOT NULL, scanned INTEGER NOT NULL DEFAULT 0)`);
  const state = () => db.prepare('SELECT * FROM bunny_upkeep').get();
  const select = `SELECT m.id,m.msg_id,m.data_json,p.meta FROM local_runtime_message_rows m
    JOIN preview_messages p ON p.id=m.msg_id WHERE m.session_id=? AND m.role='user'`;
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  function extract(row) {
    if (!row) return;
    const info = JSON.parse(row.meta),
      message = JSON.parse(row.data_json);
    if (
      info.quote || info.taskReport || info.peer || info.permission || info.ask ||
      (info.dispatchProject && !/^(?:请记住|please remember )/iu.test(message.msg_content)) ||
      info.file ||
      info.failure ||
      (info.turn && info.turn !== 'completed') ||
      message.kind ||
      !message.bunnyTurn
    )
      return;
    return preference(message.msg_content);
  }
  const sourcePrefix='task.user.';
  function taskText(row) {
    if (!row || row.kind!=='append' || row.state!=='done' || hash(row.content)!==row.digest) return;
    return preference(row.content);
  }
  const taskSelect=`SELECT f.input_id,f.digest,i.content,i.kind,i.state FROM bunny_user_followups f
    JOIN bunny_task_inputs i ON i.input_id=f.input_id AND i.session_id=f.session_id`;
  function capture(input) {
    if (!notes.handle({op:'list'}).enabled || input.kind!=='append' || input.extras ||
        input.requestRef || !preference(input.content)) return;
    db.prepare('INSERT OR IGNORE INTO bunny_user_followups(input_id,session_id,digest) VALUES(?,?,?)')
      .run(input.inputId,input.sessionId,hash(input.content));
    touch();
  }
  function sourceText(id) {
    if (!id.startsWith(sourcePrefix)) return extract(db.prepare(select+' AND m.msg_id=?').get(session,id));
    const number=Number(id.slice(sourcePrefix.length));
    if (!Number.isSafeInteger(number) || number<1) return;
    return taskText(db.prepare(taskSelect+' WHERE f.input_id=?').get(number));
  }
  function scanTasks() {
    if (!db.prepare('SELECT 1 FROM bunny_user_followups WHERE scanned=0 LIMIT 1').get()) return false;
    const rows=db.prepare(taskSelect+" WHERE f.scanned=0 AND i.state IN ('done','failed','cancelled') ORDER BY f.input_id LIMIT 100").all();
    for (const row of rows) {
      const text=taskText(row);
      if(text) db.prepare('INSERT OR IGNORE INTO bunny_candidates VALUES(?,?)').run(sourcePrefix+row.input_id,hash(text));
      db.prepare('UPDATE bunny_user_followups SET scanned=1 WHERE input_id=?').run(row.input_id);
    }
    return rows.length===100;
  }
  function candidates(items) {
    const seen = new Set();
    const result = [];
    for (const { id, digest } of db.prepare('SELECT * FROM bunny_candidates ORDER BY rowid DESC').all()) {
      const text = sourceText(id);
      if (!text || notes.wasForgotten?.(text) || (items.some(i=>i.kind!=='memory' && norm(i.text)===norm(text)) && !matches(items,text).length) || hash(text) !== digest || seen.has(topic(text) ?? norm(text))) {
        db.prepare('DELETE FROM bunny_candidates WHERE id=?').run(id);
        continue;
      }
      seen.add(topic(text) ?? norm(text));
      const old = matches(items,text);
      if (old.length===1 && norm(old[0].text)===norm(text)) {
        db.prepare('DELETE FROM bunny_candidates WHERE id=?').run(id);
        continue;
      }
      const group=topic(text);
      const key=group && !items.some(i=>i.kind==='memory' && i.key===group && !old.includes(i))
        ? group : old[0]?.key ?? Array.from(text).slice(0, 15).join('');
      const preview=old.length ? '替换「'+old.map(i=>i.key+' · '+i.text).join('」「')+'」为「'+text+'」' : text;
      result.push({id,text:preview,key,value:text,merge:old.map(i=>i.key)});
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
    const moreTasks=scanTasks();
    const rows = db.prepare(select + ' AND m.id>? ORDER BY m.id ASC LIMIT 100').all(session, cursor);
    for (const row of rows) {
      const text = extract(row);
      if (text) db.prepare('INSERT OR IGNORE INTO bunny_candidates VALUES(?,?)').run(row.msg_id, hash(text));
    }
    if (rows.length) db.prepare('UPDATE bunny_upkeep SET cursor=?').run(rows.at(-1).id);
    db.exec(
      'DELETE FROM bunny_candidates WHERE rowid NOT IN (SELECT rowid FROM bunny_candidates ORDER BY rowid DESC LIMIT 12)',
    );
    candidates(saved.items);
    if (rows.length === 100 || moreTasks) touch(1000);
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
          if (!item.merge.length && current.items.some((i) => i.kind === 'memory' && i.key === item.key))
            throw Error('version_conflict');
          const draft = notes.propose(
            'remember',
            { op: 'save', text: item.value, key: item.key },
            { kind: 'main', userMessageId: item.id },
            current.version, item.merge,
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
        db.exec('DELETE FROM bunny_candidates; UPDATE bunny_user_followups SET scanned=1');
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
    return { ...saved, duplicates, candidates: saved.enabled ? candidates(saved.items).map(({id,text,key})=>({id,text,key})) : [] };
  }
  touch();
  return { handle, touch, sweep, capture, taskSource:id=>id.startsWith(sourcePrefix) ? sourceText(id) : undefined, close: () => clearTimeout(timer) };
}
