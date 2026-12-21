// SPDX-License-Identifier: AGPL-3.0-only
// Provider requests are stateless. Replace the full block each step, never
// accumulate stale deltas or put titles, report text or permissions in it.
export function stateBlock(state) {
  const data=JSON.stringify(state).replaceAll('<','\\u003c').replaceAll('>','\\u003e');
  if(data.length>6000) return '';
  const notices=(state.recent??[]).filter(r=>!r.claimed && !r.closed &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(r.id) && /^[0-9a-f]{64}$/.test(r.revision) &&
    ['pass','revise','uncertain','partial'].includes(r.verdict)).map(r=>
      '<verdict-notice task="'+r.id+'" revision="'+r.revision+'" source="mobile-review">\n'+
      r.verdict+' · Read the conclusion with assignment_claim_verdict before acceptance. '+
      'A claim is not user approval.\n</verdict-notice>');
  return ['','<mcode-state mode="full">',data,'</mcode-state>',...notices].join('\n');
}

export function verdictGate(db,owner) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_verdict_claims(
    owner TEXT, target TEXT, version TEXT NOT NULL, PRIMARY KEY(owner,target))`);
  const get=db.prepare('SELECT version FROM bunny_verdict_claims WHERE owner=? AND target=?');
  const put=db.prepare('INSERT OR REPLACE INTO bunny_verdict_claims VALUES(?,?,?)');
  return {
    claimed:(id,revision)=>Boolean(revision && get.get(owner,id)?.version===revision),
    claim(id,snapshot) {
      if (!snapshot?.revision || !snapshot.current() ||
          !['pass','revise','uncertain','partial'].includes(snapshot.verdict)) throw Error('version_conflict');
      put.run(owner,id,snapshot.revision);
      return {ok:true,session_id:id,verdict:snapshot.verdict,reason:snapshot.reason,
        report_key:snapshot.reportKey,claimed:true,closed:false};
    },
  };
}

// Attach accepted corrections only to their own input. The existing history
// adapter still filters by space, compaction cutoff and completed exchanges.
export function steeringWindow(db,sessionId) {
  const rows=db.prepare(`SELECT payload_json FROM bunny_task_events
    WHERE session_id=? AND type='message.user' AND dedupe_key LIKE 'message:steer-%'
    ORDER BY seq DESC LIMIT 64`).all(sessionId);
  const edits=new Map();
  for(const row of rows.reverse()){
    const {kind,turnId,text}=JSON.parse(row.payload_json);
    if(kind!=='steer'||!turnId||typeof text!=='string') continue;
    edits.set(turnId,((edits.get(turnId)??'')+'\n'+text).slice(-16000));
  }
  return messages=>messages.map(m=>{
    const suffix=edits.get(m.bunnyTurn);
    return m.role==='user' && !m.kind && suffix ? {...m,msg_content:m.msg_content+suffix}:m;
  });
}
