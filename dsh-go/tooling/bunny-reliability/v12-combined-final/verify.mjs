// SPDX-License-Identifier: AGPL-3.0-only
// Independent acceptance evidence verifier. Read-only except evidence/verification.json.
import {readFileSync,writeFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import {join,dirname,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url));
const repo=join(here,'../../../..');
const ev=join(here,'evidence');
const results=[];
function check(name,ok,detail){results.push({name,ok:Boolean(ok),detail});if(!ok)console.error('FAIL',name,detail);}
const readJson=p=>JSON.parse(readFileSync(p,'utf8'));
const tests=readJson(join(ev,'test-summary.json'));
check('independent tests: files>=9',tests.total.files>=9,tests.total);
check('independent tests: all pass, no fail/skip',tests.total.fail===0&&tests.total.skipped===0&&tests.total.cancelled===0&&tests.total.tests>=25,tests.total);
check('independent tests: every exit code 0',tests.rows.every(r=>r.exitCode===0),tests.rows.filter(r=>r.exitCode!==0).map(r=>r.file));
const tap=readdirSync(join(ev,'tap')).filter(f=>f.endsWith('.tap'));
check('independent TAP archived per test',tap.length===tests.rows.length,{tap:tap.length,rows:tests.rows.length});
const reg=readJson(join(ev,'regression-summary.json'));
check('reference regression: all pass',reg.total.fail===0&&reg.rows.every(r=>r.exitCode===0),reg.total);
check('reference regression: >=169 tests',reg.total.tests>=169,reg.total.tests);
const soak=readJson(join(ev,'soak-summary.json'));
check('soak: real wall clock >= 3600s',soak.actualDurationSec>=3600,soak.actualDurationSec);
check('soak: zero errors',soak.errors===0&&soak.errorList.length===0,{errors:soak.errors,errorList:soak.errorList});
check('soak: fixture bounded and temp dir removed',soak.fixture?.bounded===true&&soak.fixture?.tempDirRemoved===true,soak.fixture);
check('soak: permission rows bounded <= 100',soak.finalRows.permissions<=100,soak.finalRows);
check('soak: plugin rows bounded <= 128',soak.finalRows.plugins<=128,soak.finalRows);
const analysis=existsSync(join(ev,'soak-analysis.json'))?readJson(join(ev,'soak-analysis.json')):null;
check('soak analysis present',Boolean(analysis),analysis?{samples:analysis.sampleCount}:null);
if(analysis){
  const growth=(analysis.heapUsedBytes.lastQuartileMean-analysis.heapUsedBytes.firstQuartileMean)/Math.max(1,analysis.heapUsedBytes.firstQuartileMean);
  check('soak: heap last quartile within +200% of first quartile',growth<2,{first:analysis.heapUsedBytes.firstQuartileMean,last:analysis.heapUsedBytes.lastQuartileMean,growth});
}
// Evidence/docs must not contain live-looking credentials or synthetic SECRET markers.
const scanRoots=[join(here,'evidence'),join(repo,'docs/research/v12-combined-final')];
const patterns=[/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}/,/(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._-]{12,}/,/SECRET_[A-Z_]+/];
const hits=[];
for(const root of scanRoots){
  if(!existsSync(root))continue;
  const walk=dir=>{for(const ent of readdirSync(dir,{withFileTypes:true})){const p=join(dir,ent.name);
    if(ent.isDirectory()){if(ent.name==='.soak-tmp')continue;walk(p);}
    else if(/\.(json|jsonl|md|tap|txt|log)$/.test(ent.name)){
      if(relative(root,p).replaceAll('\\','/').startsWith('tap/'))continue; // TAP includes synthetic redaction assertions only if any; scan separately below
      const text=readFileSync(p,'utf8');
      for(const re of patterns)if(re.test(text))hits.push({file:relative(repo,p),pattern:String(re)});
    }}};
  walk(root);
}
check('redaction scan: no credential/SECRET markers in evidence/docs',hits.length===0,hits);
// TAP scan: only synthetic fixture marker allowed inside t08 diagnostics-redaction.tap? It should not echo source. Scan all.
const tapHits=[];
for(const f of readdirSync(join(ev,'tap'))){const text=readFileSync(join(ev,'tap',f),'utf8');for(const re of patterns)if(re.test(text))tapHits.push({file:f,pattern:String(re)});}
check('redaction scan: TAP clean',tapHits.length===0,tapHits);
// Static parity: every server diagnostics code/tool/role/stage/mode is accepted by Dart projection.
const srv=readFileSync(join(repo,'dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs'),'utf8');
const dart=readFileSync(join(repo,'dsh-go/app/lib/bunny/bunny_diagnostics.dart'),'utf8');
const setOf=(src,varName)=>{const a=src.indexOf('const '+varName);if(a<0)return new Set();const start=src.indexOf('new Set((',a);if(start<0)return new Set();const end=src.indexOf(").split(' ')",start);if(end<0)return new Set();const body=src.slice(start+'new Set(('.length,end);const parts=[...body.matchAll(/'([^']*)'/g)].map(x=>x[1]).join(' ').split(/\s+/).filter(Boolean);return new Set(parts);};
const dartSet=name=>{const m=dart.match(new RegExp('static const '+name+' = \\{([\\s\\S]*?)\\};'));return new Set(m?(m[1].match(/'([^']+)'/g)||[]).map(x=>x.slice(1,-1)):[]);};
const codes=setOf(srv,'codes'), tools=setOf(srv,'tools');
const dartCodes=dartSet('_codes'), dartTools=dartSet('_known');
const missingCodes=[...codes].filter(c=>!dartCodes.has(c));
const missingTools=[...tools].filter(t=>!dartTools.has(t));
check('diagnostics vocabulary: server codes accepted by Dart',codes.size>=60&&missingCodes.length===0,{server:codes.size,dart:dartCodes.size,missing:missingCodes});
check('diagnostics vocabulary: server tools accepted by Dart',tools.size>=45&&missingTools.length===0,{server:tools.size,dart:dartTools.size,missing:missingTools});
for(const [name,set] of [['roles',['assistant','task']],['stages',['approval','executor','model','tool','turn']],['modes',['default','auto','bypassPermissions']]]){
  const ds=dartSet('_'+name);
  check('diagnostics vocabulary: '+name+' accepted by Dart',set.every(v=>ds.has(v)),{dart:[...ds]});
}
// Allowed directories check.
if(existsSync(join(repo,'.git'))||existsSync(join(repo,'.git'))){
  const status=execFileSync('git',['status','--porcelain','--untracked-files=all'],{cwd:repo,encoding:'utf8'});
  const paths=status.split('\n').filter(Boolean).map(l=>l.slice(3).replace(/^"|"$/g,''));
  const allowed=['docs/research/v12-combined-final/','dsh-go/tooling/bunny-reliability/v12-combined-final/'];
  const bad=paths.filter(p=>!allowed.some(a=>p.startsWith(a)));
  check('only the two allowed directories are changed',bad.length===0,{changed:paths.length,bad});
}
const failed=results.filter(r=>!r.ok);
const out={generatedAt:new Date().toISOString(),ok:failed.length===0,failed:failed.length,checks:results.length,results};
writeFileSync(join(ev,'verification.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({ok:out.ok,failed:out.failed,checks:out.checks,failedNames:failed.map(f=>f.name)}));
process.exitCode=out.ok?0:1;
