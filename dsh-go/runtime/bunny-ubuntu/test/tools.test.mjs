// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createUbuntuAdapter,ubuntuTools} from '../tools.mjs';

const task={taskId:'t',depth:0,role:'task',approve:async()=>true,cancel(){},invoke:async()=>'{"ok":true,"exit_code":0}'};
const command={name:'bash',params:{command:'pwd'},callId:'i'};
const adapter=o=>createUbuntuAdapter({...task,...o});

test('isolated registry, no nested tasks or replacement of library/run_code',()=>{
  for(const n of ['read','write','edit','run_code','phone_flow'])assert(!ubuntuTools.some(d=>d.name===n));
  for(const x of [{depth:1},{role:'assistant'},{role:'worker'}])assert.throws(()=>adapter(x));
});
test('deny invalid or ungranted calls before dispatch',async()=>{
  let invoked=0;
  const a=adapter({approve:()=>false,invoke:()=>invoked++});
  for(const [name,params] of [['ubuntu_read',{path:'../db'}],['ubuntu_write',{path:'/work/input/a',content:''}],
    ['bash',{command:'pwd',timeout:1}],['bash',{command:'pwd',run_in_background:true}],
    ['python',{code:'x',timeout_ms:300001}],['pip_install',{packages:['--index-url']}],
    ['ubuntu_export',{path:'input/report.csv'}],['ubuntu_export',{path:'../db.zip'}],
    ['ubuntu_glob',{pattern:'*',path:'/data'}],['ubuntu_grep',{pattern:'.',limit:201}],
    ['python',{code:'a'.repeat(262144)}],['export',{}],['run_code',{code:'x'}]]){
    assert.equal((await a.call({name,params,callId:name})).error,'invalid_request');
  }
  assert.equal((await a.call(command)).error,'denied');
  assert.equal((await a.call(command)).error,'invalid_request');
  assert.equal(invoked,0);
});
test('every supported call keeps its own payload and bounded deadline',async()=>{
  const pairs={bash:{command:'pwd'},python:{code:'print(42)'},ubuntu_read:{path:'a',offset:1},
    ubuntu_write:{path:'a',content:''},ubuntu_edit:{file_path:'/work/a',old_string:'a',new_string:'b'},
    ubuntu_grep:{pattern:'hi',output_mode:'count'},ubuntu_glob:{pattern:'*'},
    ubuntu_export:{path:'report.csv'},
    pip_install:{packages:['numpy==2.2.6']},ubuntu_unzip:{path:'input/test.zip',destination:'unpacked'}};
  const fields={ubuntu_read:{content:'text',next_offset:2},ubuntu_write:{bytes_written:0,overwritten:false},
    ubuntu_grep:{content:'a:1',next_offset:null},ubuntu_glob:{content:'a',next_offset:null},
    ubuntu_export:{id:'file_export',name:'report.csv',size:2,created:true},
    ubuntu_edit:{bytes_written:1,overwritten:true},ubuntu_unzip:{entries:1,bytes:1}};
  const expected=name=>({ok:true,...(fields[name]??{exit_code:0,output:'',truncated:false})});
  let approved;
  const a=adapter({approve:r=>(approved=r,'grant'),invoke:(r,g)=>{
    assert.equal(r,approved);assert.equal(g,'grant');assert.equal(r.taskId,'t');
    assert.deepEqual(JSON.parse(r.text),{name:r.name.replace(/^ubuntu_/,''),args:pairs[r.name]});
    assert(Object.isFrozen(r.args));assert(r.timeoutMs<=300000);
    return JSON.stringify({...expected(r.name),permission:'forged'});
  }});
  for(const [name,params] of Object.entries(pairs)){
    assert.deepEqual(await a.call({name,params,callId:name}),expected(name));
    const malformed=adapter({invoke:()=>'{"ok":true}'});
    assert.equal((await malformed.call({name,params,callId:name})).error,'invalid_result');
  }
});
test('approval race cannot dispatch canceled or concurrent work',async()=>{
  const c=new AbortController();
  let resolve,invoked=0,stopped=0;
  const a=adapter({approve:()=>new Promise(r=>resolve=r),invoke:()=>invoked++,cancel:()=>stopped++});
  const p=a.call({...command,signal:c.signal});
  assert.equal((await a.call(command)).error,'busy');
  c.abort();resolve(true);
  assert.equal((await p).error,'cancelled');assert.equal(invoked,0);assert.equal(stopped,1);
  assert.equal((await a.call(command)).error,'closed');
});
test('nonzero exit, bad result and transport failure do not report success',async()=>{
  for(const [invoke,error] of [[()=>'{','invalid_result'],[()=>'{"ok":true,"exit_code":1,"output":"failed","truncated":false}','nonzero_exit'],
    [()=>{throw Error('timeout');},'timeout']])assert.equal((await adapter({invoke}).call(command)).error,error);
});
test('oversized tool output is rejected, including forged successful executions',async()=>{
  const invoke=()=>JSON.stringify({ok:true,exit_code:0,stdout:'z'.repeat(65537),stderr:'',truncated:false});
  assert.equal((await adapter({invoke}).call(command)).error,'invalid_result');
});
