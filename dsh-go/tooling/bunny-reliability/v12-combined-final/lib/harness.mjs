// SPDX-License-Identifier: AGPL-3.0-only
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {mobilePlugins} from '../../../bunny-plugins/mobile.generated.mjs';
import {demoZip} from '../../../bunny-plugins/v11-demo.fixture.mjs';

export const here=dirname(fileURLToPath(import.meta.url));
export const tmpRoot=join(here,'..','tmp');
mkdirSync(tmpRoot,{recursive:true});
export function tempDir(t,prefix='v12-'){
  const dir=mkdtempSync(join(tmpRoot,prefix));
  t.after(()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}});
  return dir;
}
export const digest=v=>createHash('sha256').update(v).digest('hex');
export function installPayload(version='1.0.0',body='PRIVATE_FIXTURE_BODY',extra={}){
  return {op:'install',kind:'local',bytes:demoZip({version,body,...extra}).toString('base64')};
}
export function pluginWorld(t,{owner='profile-A',install=true}={}){
  const dir=tempDir(t,'plugins-');
  const dbPath=join(dir,'main.sqlite');
  let db=new DatabaseSync(dbPath);
  let generation=0;
  const state={owner,generation:'gen-1'};
  const binding=()=>state;
  const events=[];
  function login(nextOwner){state.owner=nextOwner;state.generation='gen-'+(++generation);}
  function restart(){db.close();db=new DatabaseSync(dbPath);state.generation='gen-'+(++generation);}
  function open(publish){return mobilePlugins(db,true,publish,{binding});}
  t.after(()=>{try{db.close();}catch{}});
  return {
    dir,get db(){return db;},state,binding,restart,login,open,events,
    async seed(s){
      if(!install)return;
      await s.request({op:'install',kind:'local',bytes:demoZip({version:'1.0.0',body:'PRIVATE_FIXTURE_BODY'}).toString('base64')});
      await s.request({op:'enable',id:'plugin:v11-demo',enabled:true});
    }
  };
}
export function selectSkill(catalog,name='v11-demo:outline'){
  return catalog.find(x=>x.kind==='skill'&&x.name===name);
}
export async function loadSkill(turn,name='v11-demo:outline'){
  return turn.load({name},read=>read({name}));
}
export function memoryDb(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  return db;
}
export function cardFor({requestId='perm_12345678-soak',action='delete_deliverable',params={id:'f1'},createdAt=1_800_000_000_000,ttl=60000,source={kind:'main',sessionId:'s1'},risk,digestValue,targetVersion=null}={}){
  const {permissionDigest}=globalThis.__v12Actions??{};
  if(!permissionDigest)throw Error('actions_not_loaded');
  return {schemaVersion:1,requestId,action,params,risk:risk??(action.startsWith('delete_')?'high':'normal'),digest:digestValue??permissionDigest(action,params),targetVersion,createdAt,expiresAt:createdAt+ttl,source};
}
