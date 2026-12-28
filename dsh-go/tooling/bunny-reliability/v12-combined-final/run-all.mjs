// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync,readdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const repo=join(here,'../../../..');
const tests=readdirSync(join(here,'tests')).filter(f=>f.endsWith('.mjs')).sort();
const args=Object.fromEntries(process.argv.slice(2).map(a=>{const i=a.indexOf('=');return i<0?[a.replace(/^--/,''),true]:[a.slice(2,i),a.slice(i+1)];}));
const concurrency=Math.max(1,Math.min(8,Number(args.concurrency??4)||4));
const outDir=join(here,'evidence','tap');
mkdirSync(outDir,{recursive:true});

// Bounded parallelism across independent test files (each file spawns its own process
// and uses only mkdtemp temp dirs / in-memory SQLite). Within a file tests stay serial
// via --test-concurrency=1 so the Node process stays bounded.
function runFile(file){
  return new Promise(resolve=>{
    const started=Date.now();
    const child=spawn(process.execPath,['--test','--test-concurrency=1',join(here,'tests',file)],{cwd:repo});
    let out='';
    child.stdout.on('data',d=>{out+=d;});
    child.stderr.on('data',d=>{out+=d;});
    child.on('close',code=>resolve({file,code,out,durationMs:Date.now()-started}));
    child.on('error',err=>resolve({file,code:1,out:out+String(err?.stack??err),durationMs:Date.now()-started}));
  });
}

const wallStart=Date.now();
const results=new Array(tests.length);
let next=0;
async function worker(){
  for(;;){
    const idx=next++;
    if(idx>=tests.length)return;
    const file=tests[idx];
    const r=await runFile(file);
    results[idx]=r;
    const tap=r.out;
    writeFileSync(join(outDir,file.replace(/\.mjs$/,'.tap')),tap);
    const num=(re)=>{const m=tap.match(re);return m?Number(m[1]):null;};
    const row={file,exitCode:r.code,durationMs:r.durationMs,tests:num(/^# tests (\d+)$/m),pass:num(/^# pass (\d+)$/m),fail:num(/^# fail (\d+)$/m),cancelled:num(/^# cancelled (\d+)$/m),skipped:num(/^# skipped (\d+)$/m),todo:num(/^# todo (\d+)$/m)};
    console.log(`${file}: exit=${row.exitCode} tests=${row.tests} pass=${row.pass} fail=${row.fail} ${row.durationMs}ms`);
  }
}
await Promise.all(Array.from({length:Math.min(concurrency,tests.length||1)},worker));
const rows=tests.map((file,i)=>{
  const r=results[i];
  const tap=r.out;
  const num=(re)=>{const m=tap.match(re);return m?Number(m[1]):null;};
  return {file,exitCode:r.code,durationMs:r.durationMs,tests:num(/^# tests (\d+)$/m),pass:num(/^# pass (\d+)$/m),fail:num(/^# fail (\d+)$/m),cancelled:num(/^# cancelled (\d+)$/m),skipped:num(/^# skipped (\d+)$/m),todo:num(/^# todo (\d+)$/m)};
});
const total={files:rows.length,tests:rows.reduce((s,r)=>s+(r.tests||0),0),pass:rows.reduce((s,r)=>s+(r.pass||0),0),fail:rows.reduce((s,r)=>s+(r.fail||0),0),cancelled:rows.reduce((s,r)=>s+(r.cancelled||0),0),skipped:rows.reduce((s,r)=>s+(r.skipped||0),0)};
const summary={generatedAt:new Date().toISOString(),node:process.version,platform:process.platform,arch:process.arch,concurrency,workers:Math.min(concurrency,tests.length),wallMs:Date.now()-wallStart,total,rows};
writeFileSync(join(here,'evidence','test-summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log('TOTAL',JSON.stringify(total),'wallMs='+summary.wallMs,'concurrency='+concurrency);
process.exitCode=rows.some(r=>r.exitCode!==0||r.fail>0)?1:0;
