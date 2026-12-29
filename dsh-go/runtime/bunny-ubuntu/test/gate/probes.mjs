// SPDX-License-Identifier: AGPL-3.0-only
// Pass the same fixture a baseline or candidate runtime path. No Binder/VM.
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {createUbuntuSessions}=await import(pathToFileURL(resolve(process.argv[2])));
for(const mode of ['enabled','disabled','not_bundled']){
  const calls=[],times=[];
  for(let sample=0;sample<6;sample++){
    const sessions=createUbuntuSessions();
    let n=0;
    const client={async stream({web,onEvent}){
      assert.equal(web.ubuntu,'status');
      n++;
      onEvent({web:mode==='not_bundled'?{ubuntu:true,ok:false,error:mode}:
        {ubuntu:true,ok:true,available:mode==='enabled',lease:''}});
    }};
    const start=performance.now();
    for(let i=0;i<1000;i++){
      const guest=await sessions.connect({client,model:{},session:String(i),attachments:{items:[]}});
      assert.equal(Boolean(guest),mode==='enabled');
    }
    if(sample){calls.push(n);times.push(+(performance.now()-start).toFixed(3));}
  }
  console.log(mode,calls,times.sort((a,b)=>a-b));
}
