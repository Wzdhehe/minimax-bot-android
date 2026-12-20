// SPDX-License-Identifier: AGPL-3.0-only
// Reads only the temporary, validated plugin tree. Never execute or import it.
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const dirs=new Set(['scripts','assets','templates','resources','references']);
export async function skillResources(root, {readdir,readFile}) {
  const files=[];
  let bytes=0;
  async function walk(segments) {
    const items=await readdir(join(root,...segments),{withFileTypes:true});
    items.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for(const item of items){
      if(!segments.length&&!dirs.has(item.name)&&item.name!=='requirements.txt')continue;
      const path=[...segments,item.name].join('/');
      if(!/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,95}$/.test(item.name) ||
          segments.length>=8||path.length>200) return false;
      if(item.isDirectory()){
        if(!await walk([...segments,item.name]))return false;
        continue;
      }
      if(!item.isFile())return false;
      if(segments[0]==='scripts'&&!/\.(py|sh|txt|json|csv|toml|ya?ml|md)$/i.test(item.name))continue;
      const raw=await readFile(join(root,path));
      if(segments[0]==="scripts"&&/\.(py|sh)$/.test(item.name)&&raw.length>65536)continue;
      if(files.length>=49||(bytes+=raw.length)>122880)return false;
      files.push(Object.freeze({path,base64:raw.toString('base64'),
        sha256:createHash('sha256').update(raw).digest('hex')}));
    }
    return true;
  }
  return await walk([])?Object.freeze(files):null;
}
