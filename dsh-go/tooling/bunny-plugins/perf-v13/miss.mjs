// SPDX-License-Identifier: AGPL-3.0-only
// Run after adapting the V11 QA directory. Use a private synthetic DB only.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareFixture} from '../../bunny-reliability/v11-idle/node-fixtures.mjs';
import {mobilePlugins} from '../mobile.generated.mjs';

const dir=mkdtempSync(join(tmpdir(),'projection-v13-'));
try{
  for(const n of [0,10,100,1000]){
    const file=join(dir,String(n));
    await prepareFixture(file,n);
    const db=new DatabaseSync(file);
    const stats=db.prepare('SELECT count(*) packages,sum(length(body)) bytes FROM bunny_projection_v13').get();
    db.exec('DELETE FROM bunny_projection_v13');
    const measure=async()=>{
      const start=performance.now();
      const m=await mobilePlugins(db,true,undefined,{binding:()=>({owner:'fixture',generation:'g1'})});
      await m.refresh();
      const ms=performance.now()-start;
      if((await m.request({op:'skills'})).items.length!==n+1)throw Error('wrong count');
      return ms;
    };
    console.log(JSON.stringify({n,...stats,miss:await measure(),hit:await measure()}));
    db.close();
  }
}finally{rmSync(dir,{recursive:true,force:true});}
