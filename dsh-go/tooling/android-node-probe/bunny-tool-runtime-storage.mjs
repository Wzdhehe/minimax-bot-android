// SPDX-License-Identifier: AGPL-3.0-only
// Credentials and OAuth attempts are deliberately excluded. The database is
// owned by the host. Service endpoints must not carry secrets.
import { keyOf } from './bunny-mcp-common.mjs';
export function serviceStore(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS bunny_mcp_services_v2(owner TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(owner,id))',
  );
  const rows = db.prepare('SELECT id,body FROM bunny_mcp_services_v2 WHERE owner=?');
  const write = db.prepare('INSERT OR REPLACE INTO bunny_mcp_services_v2 VALUES(?,?,?)');
  const remove = db.prepare('DELETE FROM bunny_mcp_services_v2 WHERE owner=? AND id=?');
  return {
    load(user) {
      return rows.all(keyOf(user)).flatMap(r=>{
        try {
          const row=JSON.parse(r.body);
          if(row?.id===r.id)return [row];
        } catch {}
        return [];
      });
    },
    save({ owner, id, url, enabled, transport, oauth, declared, plugin, revision }) {
      write.run(
        keyOf(owner),
        id,
        JSON.stringify({ id, url, enabled, transport, oauth, declared, plugin, revision }),
      );
    },
    remove(user, id) {
      remove.run(keyOf(user), id);
    },
  };
}
