// SPDX-License-Identifier: AGPL-3.0-only
// Re-run only existing baseline/reference suites as regression evidence. Never modifies them.
import {spawnSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const repo=join(here,'../../../..');
const files=[
  'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs',
  'dsh-go/runtime/minimax-bot-host/bunny-history.test.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-workbench-v12.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-permission-decisions.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-v11-composer.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-search-v8.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-web-v7.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-mcp-android.mjs',
  'dsh-go/tooling/android-node-probe/test-bunny-runtime-diagnostics.mjs',
  'dsh-go/runtime/bunny-ubuntu/test/tools.test.mjs',
  'dsh-go/tooling/bunny-plugins/store-owner.test.mjs',
  'dsh-go/tooling/bunny-plugins/store-v10.test.mjs',
  'dsh-go/tooling/bunny-plugins/store-v11.test.mjs',
];
const outDir=join(here,'evidence','regression');
mkdirSync(outDir,{recursive:true});
const rows=[];
for(const rel of files){
  const started=Date.now();
  const r=spawnSync(process.execPath,['--test','--test-concurrency=1',join(repo,rel)],{cwd:repo,encoding:'utf8',maxBuffer:64*1024*1024});
  const tap=(r.stdout||'')+(r.stderr||'');
  writeFileSync(join(outDir,rel.replace(/\//g,'__').replace(/\.mjs$/,'.tap')),tap);
  const num=re=>{const m=tap.match(re);return m?Number(m[1]):null};
  const row={file:rel,exitCode:r.status,durationMs:Date.now()-started,
    tests:num(/^# tests (\d+)$/m),pass:num(/^# pass (\d+)$/m),fail:num(/^# fail (\d+)$/m),
    cancelled:num(/^# cancelled (\d+)$/m),skipped:num(/^# skipped (\d+)$/m)};
  rows.push(row);
  console.log(`${basename(rel)}: exit=${row.exitCode} pass=${row.pass}/${row.tests} fail=${row.fail} ${row.durationMs}ms`);
}
const total={files:rows.length,tests:rows.reduce((s,r)=>s+(r.tests||0),0),pass:rows.reduce((s,r)=>s+(r.pass||0),0),fail:rows.reduce((s,r)=>s+(r.fail||0),0),skipped:rows.reduce((s,r)=>s+(r.skipped||0),0)};
writeFileSync(join(here,'evidence','regression-summary.json'),JSON.stringify({generatedAt:new Date().toISOString(),node:process.version,total,rows},null,2)+'\n');
console.log('TOTAL',JSON.stringify(total));
process.exitCode=rows.some(r=>r.exitCode!==0||r.fail>0)?1:0;
