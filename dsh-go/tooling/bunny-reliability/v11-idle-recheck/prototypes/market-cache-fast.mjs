// SPDX-License-Identifier: AGPL-3.0-only
// Independent prototype of the V11 market cache write path.
// Semantics kept identical to dsh-go/tooling/bunny-plugins/market-cache.mjs:
//  - publicPage validation, cursor rules, 256000 byte cap
//  - fresh head invalidates every other cached cursor page
//  - at most 19 non-head pages retained (plus the head row)
//  - failed writes roll back through a SQLite savepoint
// Only prepared-statement reuse and avoiding redundant deletes/trims on a fresh
// head are changed. No authorization, entitlement or integrity check is touched.
import { publicPage } from "../../../bunny-plugins/market-cache.mjs";

const maxAge = 7 * 24 * 60 * 60 * 1000;

export function fastMarketCache(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS bunny_market_public_v1(cursor TEXT PRIMARY KEY,body TEXT NOT NULL,updated INTEGER NOT NULL)",
  );
  const select = db.prepare("SELECT body,updated FROM bunny_market_public_v1 WHERE cursor=?");
  const insert = db.prepare("INSERT OR REPLACE INTO bunny_market_public_v1 VALUES(?,?,?)");
  // Equivalent to baseline's DELETE-all on a fresh head for the post-state:
  // the head row is replaced by the INSERT OR REPLACE below and every old
  // non-head page must disappear so stale cursors cannot resolve.
  const deleteOtherPages = db.prepare("DELETE FROM bunny_market_public_v1 WHERE cursor<>?");
  const trim = db.prepare(
    "DELETE FROM bunny_market_public_v1 WHERE cursor IN (SELECT cursor FROM bunny_market_public_v1 WHERE cursor<>'' ORDER BY rowid DESC LIMIT -1 OFFSET 19)",
  );
  return ({ cursor, page }) => {
    if (typeof cursor !== "string" || cursor.length > 2048) throw Error("invalid_cursor");
    if (page === undefined) {
      const row = select.get(cursor);
      const now = Date.now();
      if (!row || !Number.isSafeInteger(row.updated) || row.updated > now ||
          now - row.updated >= maxAge || Buffer.byteLength(row.body) > 256000) return {};
      try {
        return { page: publicPage(JSON.parse(row.body)), updated: row.updated };
      } catch {
        return {};
      }
    }
    const safe = publicPage(page);
    if (safe.has_more && safe.next_cursor === cursor) throw Error("invalid_page");
    const body = JSON.stringify(safe);
    if (Buffer.byteLength(body) > 256000) throw Error("LIMIT");
    db.exec("SAVEPOINT bunny_market_write");
    try {
      if (!cursor) {
        // Fresh head: drop stale non-head pages, replace head, skip trim (no non-head rows remain).
        deleteOtherPages.run("");
        insert.run("", body, Date.now());
      } else {
        insert.run(cursor, body, Date.now());
        trim.run();
      }
      db.exec("RELEASE bunny_market_write");
    } catch (error) {
      db.exec("ROLLBACK TO bunny_market_write; RELEASE bunny_market_write");
      throw error;
    }
    return {};
  };
}
