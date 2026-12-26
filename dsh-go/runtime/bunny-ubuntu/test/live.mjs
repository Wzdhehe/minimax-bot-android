// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {createUbuntuAdapter} from '../tools.mjs';

const [dir,exe]=process.argv.slice(2);
const child=spawn('java',['-cp',dir+'/classes','bunny.ubuntu.Transport',dir,exe],{stdio:['pipe','pipe','inherit']});
const finished=once(child,'exit');
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
let id=0;
const adapter=createUbuntuAdapter({
  taskId:'fixed-test-fixture',role:'task',depth:0,
  approve:request=>request.callId, // Test fixture only.
  async invoke(r,grant){
    assert.equal(grant,r.callId);
    child.stdin.write(r.timeoutMs+' '+r.text+'\n');
    return (await lines.next()).value;
  },
  cancel:()=>child.stdin.end(),
});
const call=(name,params)=>adapter.call({name,params,callId:String(++id)});
try {
  assert.equal((await call('ubuntu_write',{path:'probe.txt',content:'你好\n7\n'})).bytes_written,9);
  assert.equal((await call('ubuntu_edit',{file_path:'/work/probe.txt',old_string:'7',new_string:'42'})).ok,true);
  const read=await call('ubuntu_read',{path:'probe.txt',offset:2,limit:1});
  assert.equal(read.content,'2\t42\n');
  const run=await call('python',{code:"print(int(open('probe.txt').readlines()[1])*2)"});
  assert.equal(run.output,'84\n');
  const env=await call('bash',{command:`set -e
test -n "$BASH_VERSION"
python -m pip --version
node -e 'console.log(process.arch, process.versions.node, 6*7)'`});
  assert.equal(env.exit_code,0,JSON.stringify(env));
  assert.match(env.stdout,/pip .+python 3\.12/);
  assert.match(env.stdout,/arm64 24\.24\.0 42/);
  console.log(env.stdout);
  const command=await call('bash',{command:'uname -m;exit 5'});
  assert.equal(command.output,'aarch64\n');
  assert.equal(command.error,'nonzero_exit');
} finally {adapter.close();}
assert.equal((await finished)[0],0);
console.log('PASS Node adapter -> Java -> ARM64 guest -> Node');
