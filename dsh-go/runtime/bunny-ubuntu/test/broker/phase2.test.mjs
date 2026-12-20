// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {inputs,selectedFiles,staging,admission} from '../../../../tooling/android-node-probe/bunny-ubuntu-inputs.mjs';
import {normalize} from '../../tools.mjs';

test('temporary frames are task-private, ordered and promptly discarded',()=>{
  const pool=staging();
  const {id}=pool.command('a',{action:'start',size:3,name:'数.csv'});
  const frame={action:'chunk',offset:0,id,data:'YWJj'};
  assert.throws(()=>pool.command('b',frame));
  assert.throws(()=>pool.command('a',{...frame,offset:1}));
  assert.throws(()=>pool.item('a',id));
  pool.command('a',frame);
  assert.throws(()=>pool.command('a',frame));
  const item=pool.item('a',id);
  assert.equal(item.range(0,3).toString(),'abc');
  assert.throws(()=>pool.item('b',id));
  pool.drop('a');
  assert.throws(()=>item.range(0,3));
  assert.throws(()=>pool.command('a',{action:'start',name:'huge',size:67108865}));
});
test('multi-input names, totals and versions fail closed',()=>{
  const a={name:'预算.csv',id:'a',size:1};
  assert.deepEqual(inputs([a,{...a,id:'b'}]).map(x=>x.alias),['attachment.csv','2_attachment.csv']);
  assert.throws(()=>inputs([a,{...a,id:'b',size:192*1024*1024}]));
  assert.throws(()=>inputs(Array.from({length:17},(_,i)=>({...a,id:String(i)}))));
  assert.throws(()=>selectedFiles([{kind:'library',id:'a',version:'1'}],{get:()=>({...a,version:'2'})}),/source_changed/);
});
test('admission FIFO with canceled middle slot and timeout',async()=>{
  const enter=admission({waitMs:1000,pollMs:2});
  const controller=new AbortController();
  let free=false;
  const order=[];
  const run=name=>async()=>{
    if(!free)throw Error('busy');
    order.push(name);return name;
  };
  const a=enter(run('a'),[]);
  const b=enter(run('b'),[],controller.signal);
  const c=enter(run('c'),[]);
  controller.abort();
  await assert.rejects(b,/abort/i);
  free=true;
  await Promise.all([a,c]);
  assert.deepEqual(order,['a','c']);
  free=false;
  await assert.rejects(admission({waitMs:0})(run('d'),[]),/busy/);
});
test('skill cannot provide source or path, missing or updated script fails closed',()=>{
  const params={skill:'demo:report',script:'report.py',arguments:['literal']};
  assert.throws(()=>normalize('ubuntu_skill',params,()=>undefined));
  for(const invalid of [{source:'inline'},{arguments:[1]},{script:'../report.py'},{script:'report.js'}])
    assert.throws(()=>normalize('ubuntu_skill',{...params,...invalid},()=> 'pass'));
  const old=normalize('ubuntu_skill',params,()=> 'print(1)');
  const updated=normalize('ubuntu_skill',params,()=> 'print(2)');
  assert.notEqual(old.text,updated.text);
  assert.notEqual(old.args.sha256,updated.args.sha256);
});

test('picker block boundaries and versioned binary parts preserve the exact snapshot',async()=>{
  const {upload}=await import('../../../../tooling/android-node-probe/bunny-ubuntu-inputs.mjs');
  const {createHash}=await import('node:crypto');
  const sha=()=>createHash('sha256');
  const raw=Buffer.alloc(384*1024+17,42);
  raw[384*1024]=1;
  const pool=staging();
  const {id}=pool.command('test',{action:'start',name:'sample.zip',size:raw.length});
  for(let offset=0;offset<raw.length;offset+=384*1024)pool.command('test',{
    action:'chunk',id,offset,data:raw.subarray(offset,offset+384*1024).toString('base64'),
  });
  const meta={id:'copy',name:'copy.zip',size:raw.length,version:'v1',binary:true};
  const store={
    get:()=>({...meta}), read:()=>({...meta}),
    handle({op,id,version,offset}){
      assert.equal(op,'binaryPart');assert.equal(id,'copy');assert.equal(version,'v1');
      return {data:raw.subarray(offset,offset+49152).toString('base64')};
    }
  };
  const entries=inputs(selectedFiles([{id,kind:'picked'},{...meta,kind:'library'}],store,pool,'test'));
  const chunks=[];
  let sent=0;
  const send=async(op,{offset,data})=>{
    assert.equal(op,'append');assert.equal(offset,sent);
    const chunk=Buffer.from(data,'base64');
    assert(chunk.length<=49152);
    chunks.push(chunk);sent+=chunk.length;
    return {offset:sent};
  };
  assert.equal(await upload(send,'lease',entries,null,store,null,sha()),sha().update(raw).update(raw).digest('hex'));
  assert.deepEqual(Buffer.concat(chunks),Buffer.concat([raw,raw]));
  sent=0;
  await assert.rejects(upload(async(...args)=>{
    meta.version='v2';
    return send(...args);
  },'lease',entries.slice(1),null,store,null,sha()),/source_changed/);
});
