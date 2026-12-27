// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {sensitive} from './bunny-preferences.mjs';

// Rank only machine-owned progress bullets. Instructions, constraints and
// open questions keep their chronological order. Never store a second copy.
function candidates(sections,state) {
  const rows=[];
  for (const key of ['最新进展','进展']) {
    const item=state[key];
    if (item?.locked || !item?.suffix || !sections[key]?.endsWith(item.suffix)) continue;
    const lines=item.suffix.trim().split('\n');
    if (lines.length<2 || lines.length!==item.sources?.length) continue;
    for (const line of lines) {
      if (!line.startsWith('- ') || line.length>240 || sensitive(line) ||
          /[<>@/\\]|https?:|www\.|\p{C}|\b(?:access|auth|key|token)\b/iu.test(line)) continue;
      rows.push({key,line});
    }
  }
  return rows;
}
const hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');

export function createBriefRank(db,now,read,tracking) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_brief_priorities(
    space TEXT PRIMARY KEY, rev INTEGER NOT NULL, digest TEXT NOT NULL, indexes TEXT NOT NULL, claimed INTEGER NOT NULL)`);
  const get=db.prepare('SELECT * FROM bunny_brief_priorities WHERE space=?');
  const clear=()=>db.exec('DELETE FROM bunny_brief_priorities');
  async function rank(classify,signal,valid) {
    if(!valid()) return;
    const due=db.prepare(`SELECT b.space FROM bunny_mobile_briefs b LEFT JOIN bunny_brief_priorities r
      ON b.space=r.space WHERE r.rev IS NULL OR (r.rev<>b.rev AND r.claimed<=?)
      ORDER BY b.updated DESC LIMIT 32`).all(now()-20*3600000);
    for(const {space} of due) {
      if (!valid()) return;
      const {sections,revision,summary}=read(space);
      if (summary.length<=3200) continue;
      const rows=candidates(sections,tracking(space,revision));
      if(rows.length<2) continue;
      const digest=hash(rows), old=get.get(space);
      // Only a manual prefix changed. Reuse the same selection.
      if(old?.digest===digest){
        db.prepare('UPDATE bunny_brief_priorities SET rev=? WHERE space=?').run(revision,space);
        continue;
      }
      // Claim before charging. Never automatically replay an ambiguous call.
      db.prepare('INSERT OR REPLACE INTO bunny_brief_priorities VALUES(?,?,?,?,?)')
        .run(space,revision,digest,'[]',now());
      const selected=JSON.parse(await classify({rows,signal,onAdmitted() {
        if (!valid() || signal.aborted) throw Error('memory_unavailable');
        const latest=read(space);
        if (latest.revision!==revision || hash(candidates(latest.sections,tracking(space,revision)))!==digest)
          throw Error('memory_unavailable');
      }}));
      if (!valid() || signal.aborted || !Array.isArray(selected) || !selected.length ||
          selected.length>rows.length || new Set(selected).size!==selected.length ||
          selected.some(i=>!Number.isSafeInteger(i)||!rows[i])) return;
      const fresh=read(space);
      if (fresh.revision!==revision || hash(candidates(fresh.sections,tracking(space,revision)))!==digest) return;
      db.prepare('UPDATE bunny_brief_priorities SET indexes=? WHERE space=? AND rev=? AND digest=?')
        .run(JSON.stringify(selected),space,revision,digest);
      return;
    }
  }
  function project(space,revision,sections,state) {
    const saved=get.get(space);
    if(!saved || saved.rev!==revision || saved.indexes==='[]') return {sections,state};
    const rows=candidates(sections,state);
    if(hash(rows)!==saved.digest) return {sections,state};
    const indexes=JSON.parse(saved.indexes);
    const next={...sections},meta={...state};
    for(const key of ['最新进展','进展']){
      const lines=indexes.map(i=>rows[i]).filter(row=>row?.key===key).map(row=>row.line);
      if(!lines.length) continue;
      const old=state[key].suffix;
      const suffix=(old.startsWith('\n')?'\n':'')+lines.join('\n');
      next[key]=sections[key].slice(0,-old.length)+suffix;
      meta[key]={...state[key],suffix};
    }
    return {sections:next,state:meta};
  }
  return {rank,project,clear};
}
