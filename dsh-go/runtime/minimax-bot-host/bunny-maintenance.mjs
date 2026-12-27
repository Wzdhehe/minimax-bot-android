// SPDX-License-Identifier: AGPL-3.0-only
// Off by default. Keep source IDs, never another copy of message contents.
import { createHash } from 'node:crypto';
const idle = 30 * 60_000;
import { memoryStatement, sensitive, normalized as norm } from './bunny-preferences.mjs';
export function createMaintenance({ db, session, notes, briefs, now = Date.now, busy, classify, rankBriefs }) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_candidates(id TEXT PRIMARY KEY,digest TEXT);
    CREATE TABLE IF NOT EXISTS bunny_upkeep(singleton INTEGER PRIMARY KEY, cursor INTEGER,last INTEGER);
    INSERT OR IGNORE INTO bunny_upkeep VALUES(1,0,0)`);
  // Only the direct UI append path registers provenance. Task instructions,
  // scheduled inputs, approvals, model rework and peer messages never enter it.
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_user_followups(
    input_id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, digest TEXT NOT NULL, scanned INTEGER NOT NULL DEFAULT 0)`);
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_memory_review(
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, version INTEGER NOT NULL, merge_json TEXT)`);
  const state = () => db.prepare('SELECT * FROM bunny_upkeep').get();
  const select = `SELECT m.id,m.msg_id,m.data_json,p.meta FROM local_runtime_message_rows m
    JOIN preview_messages p ON p.id=m.msg_id WHERE m.session_id=? AND m.role='user'`;
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  const fingerprint = item => hash(JSON.stringify([item.key,item.text]));
  function extract(row,semantic=false) {
    if (!row) return;
    const info = JSON.parse(row.meta),
      message = JSON.parse(row.data_json);
    if (
      info.quote || info.taskReport || info.peer || info.permission || info.ask ||
      info.dispatchProject ||
      info.file ||
      info.failure ||
      (info.turn && info.turn !== 'completed') ||
      message.kind ||
      !message.bunnyTurn
    )
      return;
    return semantic ? memoryStatement(message.msg_content) : undefined;
  }
  const sourcePrefix='task.user.';
  function taskText(row,semantic=false) {
    if (!row || row.kind!=='append' || row.state!=='done' || hash(row.content)!==row.digest) return;
    return semantic ? memoryStatement(row.content) : undefined;
  }
  const taskSelect=`SELECT f.input_id,f.digest,i.content,i.kind,i.state FROM bunny_user_followups f
    JOIN bunny_task_inputs i ON i.input_id=f.input_id AND i.session_id=f.session_id`;
  function capture(input) {
    const saved=notes.handle({op:'list'});
    if (!saved.enabled || input.kind!=='append' || input.extras ||
        input.requestRef || !saved.semantic || !memoryStatement(input.content)) return;
    db.prepare('INSERT OR IGNORE INTO bunny_user_followups(input_id,session_id,digest) VALUES(?,?,?)')
      .run(input.inputId,input.sessionId,hash(input.content));
    touch();
  }
  function sourceText(id,semantic=true) {
    if (!id.startsWith(sourcePrefix)) return extract(db.prepare(select+' AND m.msg_id=?').get(session,id),semantic);
    const number=Number(id.slice(sourcePrefix.length));
    if (!Number.isSafeInteger(number) || number<1) return;
    return taskText(db.prepare(taskSelect+' WHERE f.input_id=?').get(number),semantic);
  }
  function stage(id,text,saved) {
    if (!text || notes.wasForgotten?.(text)) return;
    const digest=hash(text);
    if (saved.semantic && classify) db.prepare('INSERT OR IGNORE INTO bunny_memory_review VALUES(?,?,?,NULL)').run(id,digest,saved.version);
  }
  function scanTasks(saved) {
    if (!db.prepare('SELECT 1 FROM bunny_user_followups WHERE scanned=0 LIMIT 1').get()) return false;
    const rows=db.prepare(taskSelect+" WHERE f.scanned=0 AND i.state IN ('done','failed','cancelled') ORDER BY f.input_id LIMIT 100").all();
    for (const row of rows) {
      stage(sourcePrefix+row.input_id,taskText(row,saved.semantic),saved);
      db.prepare('UPDATE bunny_user_followups SET scanned=1 WHERE input_id=?').run(row.input_id);
    }
    return rows.length===100;
  }
  // Only the host can choose the source text. A model may identify a row
  // and prior records to compare, never supply new text or issue writes.
  let active,closed=false;
  async function review() {
    const saved=notes.handle({op:'list'});
    if (!classify || !saved.enabled || !saved.semantic || closed || busy() || active) return;
    const pending=db.prepare('SELECT * FROM bunny_memory_review WHERE merge_json IS NULL ORDER BY rowid LIMIT 12').all();
    const batch=pending.map(row=>({...row,text:sourceText(row.id)})).filter(row=>
      row.text && hash(row.text)===row.digest && memoryStatement(row.text) && !notes.wasForgotten(row.text));
    for (const row of pending) db.prepare('DELETE FROM bunny_memory_review WHERE id=?').run(row.id);
    if (!batch.length) {
      if (pending.length===12) touch(1000);
      return;
    }
    const prior=saved.items.filter(item=>item.kind==='memory' && !sensitive(item.key+' '+item.text));
    const controller=active=new AbortController();
    try {
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
      const result=JSON.parse(await classify({statements:batch.map(row=>row.text),
        previous:prior.map(item=>item.text),signal,
        // The shared stream pool can admit us much later than model selection.
        // Do not send deleted source rows or a superseded memory snapshot.
        onAdmitted() {
          if (closed || signal.aborted || busy() || notes.handle({op:'list'}).version!==saved.version ||
              batch.some(row=>sourceText(row.id)!==row.text)) throw Error('memory_unavailable');
        }}));
      if (closed || signal.aborted || busy() || notes.handle({op:'list'}).version!==saved.version ||
          !Array.isArray(result) || result.length>batch.length) return;
      // Candidate row order determines which correction wins. A classifier
      // can return indexes in any order, so restore source order first.
      // Ambiguous duplicate picks or competing replacements have no winner.
      const conflicts=new Set();
      const claims=new Map();
      for(const pick of result) {
        if(!Number.isInteger(pick?.index) || !Array.isArray(pick.replace)) continue;
        for(const key of ['source:'+pick.index,...pick.replace.filter(Number.isInteger).map(i=>'prior:'+i)]) {
          if(claims.has(key)) {
            conflicts.add(pick.index);
            conflicts.add(claims.get(key));
          }
          claims.set(key,pick.index);
        }
      }
      for (const pick of result.filter(p=>Number.isInteger(p?.index)).sort((a,b)=>a.index-b.index)) {
        if (!pick || !Number.isInteger(pick.index) || !batch[pick.index] || conflicts.has(pick.index) ||
            Object.keys(pick).some(key=>!['index','replace'].includes(key)) || !Array.isArray(pick.replace) ||
            pick.replace.length>prior.length || pick.replace.some(i=>!Number.isInteger(i)||!prior[i])) continue;
        const row=batch[pick.index];
        if (sourceText(row.id)!==row.text || notes.wasForgotten(row.text)) continue;
        const merge=[...new Set(pick.replace.map(i=>fingerprint(prior[i])))];
        db.prepare('INSERT OR REPLACE INTO bunny_memory_review VALUES(?,?,?,?)')
          .run(row.id,row.digest,saved.version,JSON.stringify(merge));
        db.prepare('INSERT OR IGNORE INTO bunny_candidates VALUES(?,?)').run(row.id,row.digest);
      }
      trim();
    } catch {
      // The batch was claimed before the call. Do not rebill an uncertain request.
    } finally {
      active=undefined;
      // Arming before the network call can lose the next batch if that
      // timer fires while this request is still active. A user touch aborts
      // this controller and owns the new idle deadline.
      if (!closed && !controller.signal.aborted && pending.length===12 &&
          db.prepare('SELECT 1 FROM bunny_memory_review WHERE merge_json IS NULL LIMIT 1').get()) touch(1000);
    }

  }
  function trim() {
    db.exec(`DELETE FROM bunny_candidates WHERE rowid NOT IN (SELECT rowid FROM bunny_candidates ORDER BY rowid DESC LIMIT 12);
      DELETE FROM bunny_memory_review WHERE merge_json IS NOT NULL AND id NOT IN (SELECT id FROM bunny_candidates)`);
  }
  function candidates(items) {
    const seen = new Set();
    const result = [];
    for (const { id, digest } of db.prepare('SELECT * FROM bunny_candidates ORDER BY rowid DESC').all()) {
      const semantic=db.prepare('SELECT * FROM bunny_memory_review WHERE id=?').get(id);
      const text = semantic?.digest===digest && semantic.merge_json ? sourceText(id) : undefined;
      const discard=()=>db.prepare('DELETE FROM bunny_candidates WHERE id=?').run(id);
      if (!text || notes.wasForgotten?.(text) || hash(text)!==digest ||
          seen.has(norm(text)) || items.some(i=>norm(i.text)===norm(text))) {
        discard();
        continue;
      }
      const keys=JSON.parse(semantic.merge_json);
      const old=items.filter(item=>item.kind==='memory' && keys.includes(fingerprint(item)));
      if (old.length!==keys.length) {
        discard();
        continue;
      }
      seen.add(norm(text));
      const key=old[0]?.key ?? 'Memory-'+digest.slice(0,10).replace(/\d/g,n=>String.fromCharCode(103+Number(n)));
      const preview=old.length ? '替换「'+old.map(i=>i.key+' · '+i.text).join('」「')+'」为「'+text+'」' : text;
      result.push({id,text:preview,key,value:text,merge:old.map(i=>i.key)});
    }
    return result;
  }
  async function prioritize() {
    if(!rankBriefs || !briefs.ranking || closed || active || busy()) return;
    const saved=notes.handle({op:'list'});
    if(!saved.enabled || !saved.rankBriefs) return;
    const controller=active=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
    const valid=()=>!closed && !signal.aborted && !busy() && saved.version===notes.handle({op:'list'}).version;
    try {await briefs.ranking.rank(rankBriefs,signal,valid);}
    catch { /* Preserve the local projection on timeout or invalid output. */ }
    finally {active=undefined;}
  }
  let timer;
  function touch(delay = idle) {
    if (delay===idle) active?.abort();
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        if (busy()) touch(60000);
        else { sweep(); void review().then(prioritize).catch(()=>{}); }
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
    const moreTasks=scanTasks(saved);
    const rows = db.prepare(select + ' AND m.id>? ORDER BY m.id ASC LIMIT 100').all(session, cursor);
    for (const row of rows) {
      stage(row.msg_id,extract(row,saved.semantic),saved);
    }
    if (rows.length) db.prepare('UPDATE bunny_upkeep SET cursor=?').run(rows.at(-1).id);
    trim();
    candidates(saved.items);
    if (rows.length === 100 || moreTasks) touch(1000);
  }
  function handle(body) {
    const current = notes.handle({ op: 'list' });
    if (['adopt', 'dismiss', 'tidy'].includes(body?.op)) {
      if (body.version !== current.version || !current.enabled || (body.op==='adopt' && !current.semantic)) throw Error('version_conflict');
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
        trim();
      }
    } else {
      if (body.op==='rankBriefs' && !rankBriefs) throw Error('invalid_note');
      notes.handle(body);
      if (body.op==='rankBriefs' || body.op==='toggle') {
        active?.abort();
        briefs.ranking?.clear();
        touch();
      }
      if (body.op === 'toggle' || body.op==='semantic') {
        active?.abort();
        db.exec('DELETE FROM bunny_memory_review');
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
    return { ...saved, ...(rankBriefs?{canRankBriefs:true}:{}), duplicates, candidates: saved.enabled && saved.semantic ? candidates(saved.items).map(({id,text,key})=>({id,text,key})) : [] };
  }
  touch();
  return { handle, touch, sweep, review, prioritize, capture, taskSource:id=>id.startsWith(sourcePrefix) ? sourceText(id) : undefined, close: () => {closed=true;active?.abort();clearTimeout(timer);} };
}
