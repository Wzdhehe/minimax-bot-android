// SPDX-License-Identifier: AGPL-3.0-only
// Android projection of the Bunny context.md contract. No external file paths.
import {createBriefRank} from './bunny-brief-rank.mjs';
import {digestEvents} from './bunny-event-digest.mjs';
export const headings = ['最新进展', '推进建议', '约定', '已定事项', '进展', '待定问题', '下一步'];
const editable = new Set(['已定事项', '进展', '下一步']);
function check(ok) {
  if (!ok) throw Error('bunny_space_invalid');
}

export function sectionsFor(previous, { summary, sections }) {
  check((summary === undefined) !== (sections === undefined));
  const result = { ...previous };
  if (summary !== undefined) {
    check(typeof summary === 'string' && summary.length <= 16000);
    const blocks = summary.trim().split(/^## /m);
    check(!blocks.shift() && blocks.length === 7);
    sections = blocks.map((block) => {
      const [heading, ...lines] = block.split('\n');
      return { heading: heading.trim(), content: lines.join('\n').trim() };
    });
  }
  check(Array.isArray(sections) && sections.length > 0 && sections.length <= 7);
  const seen = new Set();
  for (const item of sections) {
    const key = item?.heading?.replace(/^## /, '');
    check(
      headings.includes(key) &&
        !seen.has(key) &&
        typeof item.content === 'string' &&
        !/\0|^##\s/m.test(item.content) &&
        item.content.length <= 4000,
    );
    seen.add(key);
    result[key] = item.content;
  }
  check(Object.values(result).join('').length <= 15000);
  return result;
}

export function tidySections(sections) {
  const changes = [];
  for (const heading of editable) {
    const lines = sections[heading].split('\n');
    // Only remove identical standalone bullets, never collapse indented notes or code.
    if (lines.some((line) => line && !/^[-*] \S/.test(line))) continue;
    const content = lines.filter((line, i) => !line || lines.lastIndexOf(line) === i).join('\n');
    if (content !== sections[heading]) changes.push({ heading, content });
  }
  return changes;
}

// The full editable document stays intact. Reserve room for every populated
// heading, then distribute unused space so decisions and open issues survive.
export function briefExcerpt(sections, tracking={}) {
  const active=headings.filter(h=>sections[h]?.trim());
  const fragments=new Map();
  let left=3100;
  for(const [index,h] of [...active].sort((a,b)=>sections[a].length-sections[b].length).entries()){
    const budget=Math.floor(left/(active.length-index));
    const text=sections[h].trim();
    const front=Math.floor(budget*0.65);
    const suffix=tracking[h]?.suffix;
    // The generated suffix is newest-first. With a long manual prefix,
    // naive head/tail truncation shows only the oldest generated events.
    const generated=suffix && !tracking[h]?.locked && sections[h].endsWith(suffix)
      ? suffix.trim() : '';
    const manual=generated ? sections[h].slice(0,-suffix.length).trim() : '';
    if (text.length>budget && manual && generated && manual.length>front) {
      const prefix=manual.slice(0,front).replace(/[\uD800-\uDBFF]$/u,'');
      const room=budget-prefix.length-3;
      const lines=[];
      for (const line of generated.split('\n')) {
        if (lines.join('\n').length+line.length+Number(lines.length>0)>room) break;
        lines.push(line);
      }
      if (lines.length) {
        const excerpt=prefix+'…\n'+lines.join('\n')+(lines.join('\n')===generated?'':'…');
        fragments.set(h,excerpt);
        left-=excerpt.length;
        continue;
      }
    }
    const clipped=text.length<=budget ? text : text.slice(0,front).replace(/[\uD800-\uDBFF]$/u,'')+
      '…'+text.slice(front+1-budget).replace(/^[\uDC00-\uDFFF]/u,'');
    fragments.set(h,clipped);
    left-=clipped.length;
  }
  return active.map(h=>'## '+h+'\n'+fragments.get(h)).join('\n\n');
}

export function createBriefs(db, now = Date.now, scope) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_mobile_briefs(
    space TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bunny_mobile_segments(
    session TEXT NOT NULL, space TEXT NOT NULL, boundary INTEGER NOT NULL, PRIMARY KEY(session,space));`);
  const get = db.prepare('SELECT rev,body,updated FROM bunny_mobile_briefs WHERE space=?');
  const put = db.prepare(`INSERT INTO bunny_mobile_briefs VALUES(?,1,?,?)
    ON CONFLICT(space) DO UPDATE SET rev=rev+1,body=excluded.body,updated=excluded.updated
    WHERE rev=?`);
  db.exec('CREATE TABLE IF NOT EXISTS bunny_brief_auto(space TEXT PRIMARY KEY, rev INTEGER, data TEXT)');
  const auto=db.prepare('SELECT rev,data FROM bunny_brief_auto WHERE space=?');
  function store(id,rev,sections,state) {
    db.exec('SAVEPOINT bunny_digest');
    try {
      if(!put.run(id,JSON.stringify(sections),now(),rev).changes) throw Error('version_conflict');
      db.prepare('INSERT OR REPLACE INTO bunny_brief_auto VALUES(?,?,?)').run(id,rev+1,JSON.stringify(state));
      db.exec('RELEASE bunny_digest');
    } catch(error) {
      db.exec('ROLLBACK TO bunny_digest; RELEASE bunny_digest');
      throw error;
    }
  }
  function tracking(id,rev) {
    const saved=auto.get(id);
    return saved?.rev===rev?JSON.parse(saved.data):{};
  }
  function read(id,refresh=true) {
    const row = get.get(id);
    const sections = row ? JSON.parse(row.body) : Object.fromEntries(headings.map((h) => [h, '']));
    const revision=row?.rev??0;
    const state=tracking(id,revision);
    if(scope && id && refresh){
      const bins=digestEvents(db,id,scope);
      // Sparse manual edits and legacy rows omit untouched headings. Compare
      // equivalent empty tracking records without writing them back on read.
      for(const key of Object.keys(bins)) state[key]??={suffix:'',sources:[]};
      const priorState=JSON.stringify(state);
      const next={...sections};
      // Replace only our exact suffix. Explicit edits to a generated section
      // freeze it instead of resurrecting deleted or corrected text.
      for(const key of Object.keys(bins)){
        if(state[key]?.locked) continue;
        const suffix=state[key]?.suffix??'';
        if(suffix && next[key].endsWith(suffix)) next[key]=next[key].slice(0,-suffix.length);
        state[key]={suffix:'',sources:[]};
      }
      let left=15000-Object.values(next).join('').length;
      for(const [key,items] of Object.entries(bins)){
        if(state[key].locked) continue;
        let budget=Math.min(980,left,4000-next[key].length);
        for(const {line,task,seq,report} of items){
          const entry=(next[key]?'\n':'')+line;
          if(entry.length>budget) continue;
          next[key]+=entry;
          left-=entry.length;
          budget-=entry.length;
          state[key].suffix+=entry;
          state[key].sources.push(report?{task,report}:{task,seq});
        }
      }
      if(headings.some(k=>next[k]!==sections[k]) || (row && priorState!==JSON.stringify(state))){
        store(id,revision,next,state);
        return read(id,false);
      }
    }
    return {
      ...(scope?{sources:Object.fromEntries(Object.entries(state).filter(([,v])=>v.sources?.length).map(([k,v])=>[k,v.sources]))}:{}),
      space_id: id,
      revision: row?.rev ?? 0,
      updated: row?.updated ?? 0,
      sections,
      summary: headings.map((h) => '## ' + h + '\n' + sections[h]).join('\n\n'),
    };
  }
  function write(id, patch) {
    const current = read(id);
    if (current.revision !== patch.revision) throw Error('version_conflict');
    const next = sectionsFor(current.sections, patch);
    const state=tracking(id,current.revision);
    for(const key of headings) if(current.sections[key]!==next[key]){
      const prior=state[key];
      // Preserve user prefixes while retaining ownership of an unchanged
      // generated suffix. Never re-add a suffix the editor deleted.
      if(prior?.suffix && next[key].endsWith(prior.suffix)) continue;
      state[key]=prior?.locked || prior?.suffix ? {locked:true} : {suffix:'',sources:[]};
    }
    store(id,current.revision,next,state);
    return read(id,false);
  }
  function tidy() {
    for (const { space } of db.prepare('SELECT space FROM bunny_mobile_briefs').all()) {
      const { revision, sections } = read(space);
      const state=tracking(space,revision);
      const changes = tidySections(sections).filter(({heading})=>!scope || !state[heading]);
      if (changes.length) write(space, { revision, sections: changes });
    }
  }
  function reset(session, space) {
    const { last } = db
      .prepare('SELECT coalesce(max(id),0) last FROM local_runtime_message_rows WHERE session_id=?')
      .get(session);
    db.prepare('INSERT OR REPLACE INTO bunny_mobile_segments VALUES(?,?,?)').run(session, space ?? '', last);
    return { boundary: last };
  }
  function window(session, space) {
    const cutoff = db
      .prepare('SELECT boundary FROM bunny_mobile_segments WHERE session=? AND space=?')
      .get(session, space ?? '')?.boundary;
    if (!cutoff) return (rows) => rows;
    const ids = new Set(
      db
        .prepare(
          'SELECT msg_id FROM local_runtime_message_rows WHERE session_id=? AND id>? ORDER BY id DESC LIMIT 10000',
        )
        .all(session, cutoff)
        .map((r) => r.msg_id),
    );
    return (rows) => rows.filter((row) => ids.has(row.msg_id));
  }
  function firstAfterReset(session, space, id) {
    const cutoff = db
      .prepare('SELECT boundary FROM bunny_mobile_segments WHERE session=? AND space=?')
      .get(session, space ?? '');
    if (!cutoff) return false;
    const next = db
      .prepare(
        `SELECT msg_id FROM local_runtime_message_rows WHERE session_id=? AND id>?
      AND role='user' AND json_valid(data_json) AND json_extract(data_json,'$.bunnySpace') IS ?
      ORDER BY id LIMIT 1`,
      )
      .get(session, cutoff.boundary, space ?? null);
    return next?.msg_id === id;
  }
  const ranking=createBriefRank(db,now,read,tracking);
  function excerpt(sections,space,revision) {
    if(!space || get.get(space)?.rev!==revision) return briefExcerpt(sections);
    const view=ranking.project(space,revision,sections,tracking(space,revision));
    return briefExcerpt(view.sections,view.state);
  }
  return { read, write, tidy, reset, window, firstAfterReset, excerpt, ranking };
}
