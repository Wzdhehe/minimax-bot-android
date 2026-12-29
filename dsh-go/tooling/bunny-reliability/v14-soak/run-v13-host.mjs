// SPDX-License-Identifier: AGPL-3.0-only
// Re-run the V13 host Node regression set from docs/qa/v13-permission-runtime.md
// unchanged for any product root. Optional --generated-dir links prebuilt
// plugin bundles into the root tooling dir for the run and removes them after.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from './lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(here, 'out', 'v13-host')));
fs.mkdirSync(outDir, { recursive: true });
const probe = path.join(root, 'dsh-go/tooling/android-node-probe');
const host = path.join(root, 'dsh-go/runtime/minimax-bot-host');
const probeNames = ['workbench-v12','local-files','v11-composer','mcp-android','tool-runtime-v2','tool-runtime-wiring',
  'search-v8','autonomy','attachments','authorized-files','model-media','phone','overwrite','run-code','timeline',
  'v8-context','context','context-safety','context-usage','model-budget','continuity','coordinator','harness',
  'subscription','web-v7','v7-delivery','permission','permission-decisions','dispatch-browser','tools','chief',
  'chief-mobile','chief-runtime','chief-v2','preview-ask','browser','browser-v4','runtime-diagnostics'];
const files = [];
for (const name of probeNames) {
  const f = path.join(probe, 'test-bunny-' + name + '.mjs');
  if (fs.existsSync(f)) files.push(f); else console.error('missing', f);
}
for (const name of ['assignments','schedules','notes','workbench','brief-rank','task-reports','task-scheduler',
  'task-events','text-executor','history']) {
  const f = path.join(host, 'bunny-' + name + '.test.mjs');
  if (fs.existsSync(f)) files.push(f); else console.error('missing', f);
}
for (const name of fs.readdirSync(host).filter(n => /^bunny-context-.*\.test\.mjs$/.test(n)).sort()) {
  files.push(path.join(host, name));
}
const links = [];
const generatedDir = args['generated-dir'] ? path.resolve(String(args['generated-dir'])) : null;
if (generatedDir) {
  const destDir = path.join(root, 'dsh-go/tooling/bunny-plugins');
  for (const name of ['mobile.generated.mjs', 'official.generated.mjs']) {
    const src = path.join(generatedDir, name);
    const dst = path.join(destDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.symlinkSync(src, dst);
      links.push(dst);
    }
  }
}
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const started = Date.now();
try {
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=2', ...files], {
    cwd: root, env: { ...process.env, NODE_NO_WARNINGS: '1' }, encoding: 'utf8', timeout: 600000, maxBuffer: 128 * 1024 * 1024,
  });
  const tap = (res.stdout || '') + (res.stderr ? '\n# stderr\n' + res.stderr : '');
  fs.writeFileSync(path.join(outDir, 'v13-host.tap'), tap);
  const grab = re => { const m = tap.match(re); return m ? Number(m[1]) : null; };
  const summary = {
    root, head, node: process.version, files: files.length,
    generatedDir, generatedLinked: links.length, exitCode: res.status,
    tests: grab(/^# tests (\d+)/m), pass: grab(/^# pass (\d+)/m), fail: grab(/^# fail (\d+)/m),
    skipped: grab(/^# skipped (\d+)/m), cancelled: grab(/^# cancelled (\d+)/m),
    durationMs: Date.now() - started,
  };
  fs.writeFileSync(path.join(outDir, 'v13-host-summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
  process.exitCode = (res.status === 0 && summary.fail === 0) ? 0 : 1;
} finally {
  for (const link of links) { try { fs.unlinkSync(link); } catch {} }
}
