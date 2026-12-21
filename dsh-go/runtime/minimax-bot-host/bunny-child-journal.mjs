// SPDX-License-Identifier: AGPL-3.0-only
// One writer, initialized once by the preview host. No text, tool grants,
// credentials or executable requests belong in this journal.
export function childJournal(db, recover) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_child_rounds(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, project TEXT NOT NULL,
    epoch INTEGER NOT NULL, role TEXT NOT NULL, lineage TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running', announced INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS bunny_round_owner ON bunny_child_rounds(owner,project,epoch);
    CREATE TRIGGER IF NOT EXISTS bunny_round_commit AFTER INSERT ON bunny_child_context
    BEGIN
      UPDATE bunny_child_rounds SET status='succeeded' WHERE id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS bunny_round_evict AFTER DELETE ON bunny_child_context
    BEGIN
      DELETE FROM bunny_child_rounds WHERE id=OLD.id;
    END;`);
  // The insert trigger commits the receipt together with its output. Only
  // work without a committed result is lost. Never replay an ambiguous call.
  if(recover) db.exec("UPDATE bunny_child_rounds SET status='lost' WHERE status='running'");
  return (key,valid)=> {
    const where='owner=? AND project=? AND epoch=?';
    function lookup(id) {
      if(!valid() || typeof id!=='string') return;
      return db.prepare(`SELECT id AS task_id,role,status,lineage FROM bunny_child_rounds
        WHERE ${where} AND id=?`).get(...key,id);
    }
    function latest(id) {
      const row=lookup(id);
      if(!row && (!valid() || typeof id!=='string' ||
          !db.prepare(`SELECT 1 FROM bunny_child_context WHERE ${where} AND id=?`).get(...key,id))) return id;
      return db.prepare(`SELECT id FROM bunny_child_rounds WHERE ${where}
        AND lineage=? AND status IN ('running','succeeded') ORDER BY rowid DESC LIMIT 1`)
        .get(...key,row?.lineage??id)?.id??id;
    }
    function start(id,role,previous) {
      if(!valid()) throw Error('child_unavailable');
      db.prepare(`INSERT INTO bunny_child_rounds(id,owner,project,epoch,role,lineage)
        VALUES(?,?,?,?,?,?)`).run(id,...key,role,lookup(previous)?.lineage??previous??id);
      db.prepare(`DELETE FROM bunny_child_rounds WHERE rowid IN
        (SELECT rowid FROM bunny_child_rounds WHERE owner=? AND status NOT IN ('running','succeeded')
        ORDER BY rowid DESC LIMIT -1 OFFSET 32)`).run(key[0]);
    }
    function finish(id,status) {
      db.prepare(`UPDATE bunny_child_rounds SET status=? WHERE ${where} AND id=? AND status='running'`)
        .run(status==='succeeded'?'lost':status,...key,id);
    }
    function list(unannounced=false) {
      if(!valid()) return [];
      const filter=unannounced?"announced=0 AND status!='running'":"status!='succeeded'";
      return db.prepare(`SELECT id AS task_id,role,status FROM bunny_child_rounds
        WHERE ${where} AND ${filter} ORDER BY rowid DESC LIMIT 64`).all(...key);
    }
    function acknowledge(ids) {
      if(!valid()) return;
      const mark=db.prepare(`UPDATE bunny_child_rounds SET announced=1
        WHERE ${where} AND id=? AND status!='running'`);
      for(const id of ids) mark.run(...key,id);
    }
    return {start,finish,list,lookup,latest,acknowledge};
  };
}
