// SPDX-License-Identifier: AGPL-3.0-only
// Only public listing metadata. Never persist a download ticket or an install decision.
const counts = ["skill_count", "mcp_server_count", "app_count", "hook_count", "agent_count", "miniapp_count"];
export function publicPage(raw) {
  if (!Array.isArray(raw?.plugins) || raw.plugins.length > 50) throw Error("invalid_page");
  const next = raw.has_more === true ? raw.next_cursor : "";
  if (typeof next !== "string" || next.length > 2048 || (raw.has_more && !next)) throw Error("invalid_page");
  const plugins = raw.plugins.map((p) => {
    if (
      typeof p?.name !== "string" ||
      !p.name ||
      p.name.length > 160 ||
      typeof p.version !== "string" ||
      p.version.length > 128
    )
      throw Error("invalid_page");
    const entry = { name: p.name, version: p.version, capabilities: {} };
    for (const k of ["display_name", "author", "description"])
      if (typeof p[k] === "string") entry[k] = p[k].slice(0, k === "description" ? 1024 : 160);
    for (const k of counts) {
      const n = p.capabilities?.[k];
      if (Number.isSafeInteger(n) && n > 0) entry.capabilities[k] = n;
    }
    return entry;
  });
  return { plugins, has_more: !!next, next_cursor: next };
}
export function marketCache(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS bunny_market_public_v1(cursor TEXT PRIMARY KEY,body TEXT NOT NULL,updated INTEGER NOT NULL)",
  );
  return ({ cursor, page }) => {
    if (typeof cursor !== "string" || cursor.length > 2048) throw Error("invalid_cursor");
    if (page === undefined) {
      const row = db.prepare("SELECT body,updated FROM bunny_market_public_v1 WHERE cursor=?").get(cursor);
      if (!row) return {};
      try {
        return { page: publicPage(JSON.parse(row.body)), updated: row.updated };
      } catch {
        return {};
      }
    }
    const body = JSON.stringify(publicPage(page));
    if (Buffer.byteLength(body) > 256000) throw Error("LIMIT");
    db.prepare("INSERT OR REPLACE INTO bunny_market_public_v1 VALUES(?,?,?)").run(cursor, body, Date.now());
    db.prepare(
      "DELETE FROM bunny_market_public_v1 WHERE cursor IN (SELECT cursor FROM bunny_market_public_v1 WHERE cursor<>'' ORDER BY rowid DESC LIMIT -1 OFFSET 19)",
    ).run();
    return {};
  };
}
