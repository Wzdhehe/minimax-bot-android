// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const ev=join(here,'..','evidence');
const summaryPath=join(ev,'soak-summary.json');
if(!existsSync(summaryPath)){console.error('soak-summary.json missing');process.exit(2);}
const summary=JSON.parse(readFileSync(summaryPath,'utf8'));
const samples=readFileSync(join(ev,'soak-samples.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
const n=samples.length;
const q=Math.max(1,Math.floor(n/4));
const mean=(rows,key)=>rows.reduce((s,r)=>s+r[key],0)/Math.max(1,rows.length);
const firstQ=samples.slice(0,q), lastQ=samples.slice(n-q);
const stats={
  generatedAt:new Date().toISOString(),
  requestedDurationSec:summary.durationSecRequested,
  actualDurationSec:summary.actualDurationSec,
  startedAtIso:summary.startedAtIso,
  endedAtIso:summary.endedAtIso,
  iterations:summary.iterations,
  errors:summary.errors,
  errorList:summary.errorList,
  iterationsPerSec:summary.iterations/Math.max(1,summary.actualDurationSec),
  sampleCount:n,
  sampleSpanSec:n>1?(samples.at(-1).at-samples[0].at)/1000:0,
  rssBytes:{first:samples[0]?.rss,final:samples.at(-1)?.rss,peak:Math.max(...samples.map(s=>s.rss)),
    firstQuartileMean:Math.round(mean(firstQ,'rss')),lastQuartileMean:Math.round(mean(lastQ,'rss'))},
  heapUsedBytes:{first:samples[0]?.heapUsed,final:samples.at(-1)?.heapUsed,peak:Math.max(...samples.map(s=>s.heapUsed)),
    firstQuartileMean:Math.round(mean(firstQ,'heapUsed')),lastQuartileMean:Math.round(mean(lastQ,'heapUsed'))},
  externalBytes:{first:samples[0]?.external,final:samples.at(-1)?.external,peak:Math.max(...samples.map(s=>s.external))},
  finalDbBytes:summary.finalDbBytes,
  finalRows:summary.finalRows,
  features:summary.features,
  cleanupCount:summary.cleanupCount,
  pluginSwitches:summary.pluginSwitches,
  publishCalls:summary.publishCalls,
  fixture:summary.fixture,
};
writeFileSync(join(ev,'soak-analysis.json'),JSON.stringify(stats,null,2)+'\n');
console.log(JSON.stringify(stats,null,2));
