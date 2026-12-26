// SPDX-License-Identifier: AGPL-3.0-only
// Offline, deterministic scenarios. No credentials or live provider connections.
import {run} from 'node:test';
import {fileURLToPath} from 'node:url';

const suites = ['harness','chief-v2','autonomy'];
const groups = {
  planning:/^V4 (incomplete plan|pending items|checklist|repeated observations)/,
  recovery:/^(V4 Linux SIGKILL|V4 interrupted|V4 retry|Linux SIGKILL|same transaction proof|V3 model window|V3 output limit)/,
  context:/^(two compactions|compact paired exchanges|V4 same-task|V4 actual deliverable)/,
  coordination:/^(steering during|parallel main helpers|stop a single main helper|failed dependency creation|V3 dependency hint)/,
  concurrency:/^V4 benchmark four tasks/,
};
const result={mode:'offline-scripted',passed:0,failed:0,skipped:0,groups:{}};
for(const group of Object.keys(groups)) result.groups[group]=[];
const tests=run({
  files:suites.map(name=>fileURLToPath(new URL('./test-bunny-'+name+'.mjs',import.meta.url))),
  concurrency:1,testNamePatterns:Object.values(groups)
});
for await(const {type,data} of tests) {
  if(type==='test:diagnostic' && data.message.startsWith('HARNESS_METRICS '))
    result.batch=JSON.parse(data.message.slice('HARNESS_METRICS '.length));
  if(type!=='test:pass' && type!=='test:fail') continue;
  const group=Object.keys(groups).find(key=>groups[key].test(data.name));
  if(!group) {
    if(type==='test:fail') result.failed++;
    continue;
  }
  const status=data.skip || data.todo ? 'skipped' : type==='test:pass' ? 'passed':'failed';
  result[status]++;
  result.groups[group].push({scenario:data.name,status,ms:Math.round(data.details.duration_ms)});
}
console.log(JSON.stringify(result,null,2));
if(result.failed || result.skipped || !result.batch || Object.values(result.groups).some(g=>!g.length))
  process.exitCode=1;
