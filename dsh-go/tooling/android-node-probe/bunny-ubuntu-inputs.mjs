// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';

function check(ok,code='input_budget'){if(!ok)throw Error(code);}

// Phone picker streams to a bounded temporary pool, never to chat history.
export function staging(){
  const slots=new Map();
  const drop=(task,keep=[])=>{
    for(const [id,row] of slots)if(row.task===task&&!keep.includes(id)){
      clearTimeout(row.timer);
      slots.delete(id);
    }
  };
  function renew(row){
    clearTimeout(row.timer);
    row.timer=setTimeout(()=>slots.delete(row.id),600000);
    row.timer.unref?.();
  }
  const block=384*1024;
  function command(task,{name,size,id,data,offset,action}){
    if(action==='start'){
      check(typeof name==='string'&&name.length>0&&name.length<=240&&!/[\\/\x00-\x1f]/.test(name));
      const rows=[...slots.values()];
      check(Number.isSafeInteger(size)&&size>0&&rows.length<32&&
        rows.reduce((total,r)=>total+r.size,0)+size<=64*1024*1024);
      const row={task,id:randomUUID(),size,name,received:0,blocks:[]};
      slots.set(row.id,row);renew(row);
      return {id:row.id};
    }
    const row=slots.get(id);
    check(row && row.task===task);
    if(action==='discard'){
      clearTimeout(row.timer);slots.delete(id);
      return {};
    }
    check(action==='chunk' && row.received===offset && typeof data==='string' && data.length<=block*4/3);
    const bytes=Buffer.from(data,'base64');
    check(bytes.length>0&&bytes.length===Math.min(block,row.size-row.received)&&bytes.toString('base64')===data);
    row.blocks.push(bytes);row.received+=bytes.length;
    renew(row);
    return {received:row.received};
  }
  function item(task,id){
    const row=slots.get(id);
    check(row&&row.task===task&&row.size===row.received);
    return {id,name:row.name,size:row.size,kind:'picked',range(offset,n){
      check(slots.get(id)===row && offset>=0 && offset+n<=row.size);
      renew(row);
      return row.blocks[Math.floor(offset/block)].subarray(offset%block,offset%block+n);
    }};
  }
  return {item,drop,command};
}

export function inputs(items){
  check(Array.isArray(items) && items.length<=16);
  const names=new Set(),ids=new Set();
  let total=0;
  return items.map(item=>{
    check(item && typeof item.name==='string' && item.name && typeof item.id==='string' &&
      !ids.has(item.id) && Number.isSafeInteger(item.size) && item.size>0 &&
      (total+=item.size)<=192*1024*1024);
    ids.add(item.id);
    const base=/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,180}$/.test(item.name) ? item.name :
      'attachment'+(item.name.match(/\.[A-Za-z0-9]{1,12}$/)?.[0]??'');
    let alias=base;
    for(let i=2;names.has(alias.toLowerCase());i++)alias=i+'_'+base;
    names.add(alias.toLowerCase());
    return {alias,title:item.name.slice(0,240),size:item.size,id:item.id,
      kind:item.kind,version:item.version,range:item.range};
  });
}
export function selectedFiles(selection,store,picked,task){
  check(Array.isArray(selection)&&selection.length<=16);
  return selection.map(({id,version,kind})=>{
    if(kind==='picked')return picked.item(task,id);
    check(kind==='library');
    const v=store.get(id);
    check(v && v.version===version,'source_changed');
    return {...v,kind};
  });
}
export async function upload(send,lease,entries,attachments,store,signal,hash) {
  const deadline=performance.now()+300000;
  let sent=0;
  for(const entry of entries){
    let text;
    if(entry.kind==='library'){
      const row=store.read(entry.id);
      check(row.version===entry.version,'source_changed');
      if(!row.binary)text=Buffer.from(row.text);
    }
    for(let offset=0;offset<entry.size;){
      signal?.throwIfAborted();
      check(performance.now()<deadline,'transfer_timeout');
      const n=Math.min(49152,entry.size-offset);
      let data;
      if(entry.kind==='picked')data=entry.range(offset,n);
      else if(entry.kind==='reference')data=await attachments.provider.read(entry.id,offset,n);
      else if(entry.kind==='library')data=text?text.subarray(offset,offset+n):
        Buffer.from(store.handle({op:'binaryPart',id:entry.id,version:entry.version,offset}).data,'base64');
      else data=attachments.store.range(entry.id,offset,n);
      check(data instanceof Uint8Array && data.length>0 && data.length<=n,'source_changed');
      const reply=await send('append',{lease,offset:sent,data:Buffer.from(data).toString('base64')});
      offset+=data.length;sent+=data.length;
      check(reply.offset===sent,'input_limit');
      hash.update(data);
    }
    if(entry.kind==='library')check(store.get(entry.id)?.version===entry.version,'source_changed');
  }
  return hash.digest('hex');
}

// Queue only guest admission. Never hold a model stream while sleeping.
export function admission({waitMs=60000,pollMs=500}={}){
  const queue=[];
  return async (send,entries,signal)=>{
    check(queue.length<8,'busy');
    const ticket={},deadline=performance.now()+waitMs;
    let reason='busy';
    queue.push(ticket);
    try{
      while(true){
        signal?.throwIfAborted();
        if(queue[0]===ticket){
          try{
            return await send('open',{inputs:entries.map(({alias,size,title})=>({alias,size,title}))});
          }catch(e){
            if(!['busy','memory_pressure'].includes(e.message))throw e;
            reason=e.message;
          }
        }
        check(performance.now()<deadline,reason);
        await new Promise(resolve=>setTimeout(resolve,pollMs));
      }
    }finally{queue.splice(queue.indexOf(ticket),1);}
  };
}
