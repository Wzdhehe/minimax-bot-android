// SPDX-License-Identifier: AGPL-3.0-only
// The library row owns metadata and trash semantics. Raw bytes are never
// returned by text tools, search, history, mirror exports, or model calls.
import {randomUUID} from 'node:crypto';

const formats={
  zip:['application/zip','504b'],
  docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document','504b0304'],
  pptx:['application/vnd.openxmlformats-officedocument.presentationml.presentation','504b0304'],
  xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','504b0304'],
  pdf:['application/pdf','255044462d'], png:['image/png','89504e470d0a1a0a'],
  jpg:['image/jpeg','ffd8ff'],jpeg:['image/jpeg','ffd8ff'],
};
export function ubuntuFiles({db,insertFile,selectTarget,selectFile,selectFolders,rowMeta,cleanName,publishNew}){
  db.exec('CREATE TABLE IF NOT EXISTS ubuntu_binary(id TEXT PRIMARY KEY,data BLOB NOT NULL)');
  const find=db.prepare('SELECT 1 AS found FROM ubuntu_binary WHERE id=?');
  const slice=db.prepare('SELECT substr(data,?,49152) AS bytes FROM ubuntu_binary WHERE id=?');
  const insert=db.prepare('INSERT INTO ubuntu_binary(id,data) VALUES (?,?)');
  const binary=id=>Boolean(find.get(id));
  function publishUbuntu(path,raw,source){
    const name=cleanName(path);
    if(!Buffer.isBuffer(raw)||!raw.length||raw.length>32*1024*1024||name!==path||!source.startsWith('task:'))
      throw Error('invalid_output');
    const ext=name.split('.').pop().toLowerCase();
    if(!Object.hasOwn(formats,ext)){
      if(!['txt','md','py','csv','tsv','json'].includes(ext)||raw.length>262144||raw.includes(0))
        throw Error('invalid_content');
      const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
      return publishNew({outputs:[{path:name,content}],source})[0];
    }
    const [mime,magic]=formats[ext];
    if(raw.subarray(0,magic.length/2).toString('hex')!==magic)throw Error('invalid_format');
    return db.transaction(()=>{
      if(selectTarget.get('',name)||selectFolders.all().some(f=>f.path===name))throw Error('target_exists');
      const id='file_'+randomUUID(), now=Date.now();
      insertFile.run(id,name,'',mime,raw.length,now,now,source,'');
      insert.run(id,raw);
      return rowMeta(selectFile.get(id));
    })();
  }
  function binaryPart({id,version,offset}){
    const row=selectFile.get(id);
    if(!row||rowMeta(row).version!==version||!Number.isSafeInteger(offset)||offset<0||offset>=row.size)
      throw Error('version_conflict');
    const part=slice.get(offset+1,id);
    if(!part)throw Error('file_missing');
    return {data:Buffer.from(part.bytes).toString('base64')};
  }
  return {binary,binaryPart,publishUbuntu};
}
