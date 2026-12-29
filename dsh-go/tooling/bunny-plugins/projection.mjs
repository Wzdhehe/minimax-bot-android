// SPDX-License-Identifier: AGPL-3.0-only
import {packedSkill, restoreSkill} from './skill-snapshot.mjs';

// Private derivative, never imported from an archive. As with the install
// checksum, this detects corruption, not a hostile writer to the private DB.
// No tickets, approvals, handlers, MCP definitions or script bodies.
const limit=512000;
export function projections(db,owner,sha){
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_projection_v13(
    owner TEXT,id TEXT,version TEXT,body TEXT,seal TEXT,PRIMARY KEY(owner,id))`);
  const read=db.prepare(`SELECT version,body,seal FROM bunny_projection_v13
    WHERE owner=? AND id=? AND length(CAST(body AS BLOB))<=?`);
  const put=db.prepare('INSERT OR REPLACE INTO bunny_projection_v13 VALUES(?,?,?,?,?)');
  const drop=db.prepare('DELETE FROM bunny_projection_v13 WHERE owner=? AND id=?');
  const seal=(id,revision,checksum,version,body)=>
    sha(JSON.stringify([1,BUNNY_READER,owner,id,revision,checksum,version])+body);
  return {
    remove(id){drop.run(owner,id);},
    get(id,revision,checksum){
      try{
        const row=read.get(owner,id,limit);
        if(!row || row.seal!==seal(id,revision,checksum,row.version,row.body))return;
        const {info,skills}=JSON.parse(row.body);
        if(info.version!==row.version || id!=='plugin:'+info.name || info.servers.length ||
           skills.length>64 || skills.length!==info.skills.length ||
           skills.some((s,i)=>s.name!==info.skills[i]))return;
        return {info,skills:skills.map(restoreSkill),servers:[],hooks:[]};
      }catch{return;}
    },
    save(id,revision,checksum,pkg){
      const {info,skills}=pkg;
      if(pkg.servers.length || pkg.hooks.length || !skills.length || skills.some(s=>s.files.length)){
        drop.run(owner,id);
        return;
      }
      const entries=skills.map(packedSkill);
      if(entries.reduce((n,s)=>n+s.bytes.length,0)>limit*0.75){
        drop.run(owner,id);
        return;
      }
      const body=JSON.stringify({info,skills:entries.map(s=>({...s,bytes:s.bytes.toString('base64')}))});
      if(Buffer.byteLength(body)>limit){drop.run(owner,id);return;}
      put.run(owner,id,info.version,body,seal(id,revision,checksum,info.version,body));
    }
  };
}
