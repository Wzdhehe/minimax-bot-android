// SPDX-License-Identifier: AGPL-3.0-only
// Shared receipt journal. Source tables own the payload. SQLite transactions
// commit the receipt and the source transition together, never across await.
export function deliveryJournal(db, owner) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_chief_delivery(
    owner TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL,
    target TEXT NOT NULL, proof TEXT NOT NULL,
    PRIMARY KEY(owner,kind,item))`);
  const put=db.prepare(`INSERT INTO bunny_chief_delivery VALUES(?,?,?,?,?)
    ON CONFLICT(owner,kind,item) DO UPDATE SET target=excluded.target,proof=excluded.proof`);
  const entries=db.prepare('SELECT item,target,proof FROM bunny_chief_delivery WHERE owner=? AND kind=?');
  const remove=db.prepare('DELETE FROM bunny_chief_delivery WHERE owner=? AND kind=? AND item=? AND proof=?');
  return {
    begin:(kind,item,target,proof)=>put.run(owner,kind,item,target,proof),
    entries:kind=>entries.all(owner,kind),
    finish:(kind,item,proof)=>remove.run(owner,kind,item,proof).changes===1,
    atomic(fn) {
      db.exec('SAVEPOINT chief_delivery');
      try {
        const result=fn();
        db.exec('RELEASE chief_delivery');
        return result;
      } catch(error) {
        db.exec('ROLLBACK TO chief_delivery; RELEASE chief_delivery');
        throw error;
      }
    },
  };
}
