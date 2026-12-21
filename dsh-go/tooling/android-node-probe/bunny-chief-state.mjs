// SPDX-License-Identifier: AGPL-3.0-only
// Provider requests are stateless. Replace the full block each step, never
// accumulate stale deltas or put titles, report text or permissions in it.
export function stateBlock(state) {
  const data=JSON.stringify(state).replaceAll('<','\\u003c').replaceAll('>','\\u003e');
  if(data.length>6000) return '';
  return '\n<mcode-state mode="full">\n'+data+'\n</mcode-state>';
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
