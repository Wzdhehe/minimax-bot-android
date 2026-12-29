// SPDX-License-Identifier: AGPL-3.0-only
// Run the V12 independent acceptance tools from an independent directory
// against a chosen product root. The reference tool copy never enters the
// product tree; product files are exposed read-only through a temporary overlay.
import {spawnSync} from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {statSync} from 'node:fs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[arg.slice(2)] = next;
        i++;
      } else {
        out[arg.slice(2)] = true;
      }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args['product-root']) {
  console.error('usage: run_v12_reference.mjs --product-root <dir> --reference <v12-combined-final dir> --out <dir> [--work-dir <dir>] [--node <node24>] [--repeat 5] [--keep-work]');
  process.exit(2);
}
const product = resolve(args['product-root']);
const referenceArg = args.reference ? resolve(args.reference) : null;
const out = resolve(args.out || 'v12-reference-evidence');
const node = args.node ? resolve(args.node) : process.execPath;
const repeat = Math.max(1, Number(args.repeat || 1) || 1);
const keepWork = Boolean(args['keep-work']);

if (!referenceArg) {
  console.error('missing --reference (path to independent v12-combined-final tool directory)');
  process.exit(2);
}
const reference = existsSync(join(referenceArg, 'tests', 't01-plugin-isolation.mjs'))
  ? referenceArg
  : join(referenceArg, 'dsh-go/tooling/bunny-reliability/v12-combined-final');
if (!existsSync(join(reference, 'tests', 't01-plugin-isolation.mjs'))) {
  console.error('reference tools not found at ' + reference);
  process.exit(2);
}
for (const rel of ['dsh-go/app', 'dsh-go/runtime', 'dsh-go/tooling/android-node-probe',
  'dsh-go/tooling/bunny-plugins', 'dsh-go/tooling/mobile-runtime-bundle']) {
  if (!existsSync(join(product, rel))) {
    console.error('product prerequisite missing: ' + rel);
    process.exit(2);
  }
}
const generated = ['mobile.generated.mjs', 'official.generated.mjs', 'bunny-plugins.generated.mjs'];
const missingGenerated = generated.filter((f) => !existsSync(join(product, 'dsh-go/tooling/bunny-plugins', f)));
const missingModules = ['bunny-plugins', 'mobile-runtime-bundle'].filter(
  (d) => !existsSync(join(product, 'dsh-go/tooling', d, 'node_modules')));
if (missingGenerated.length || missingModules.length) {
  const blocked = {
    schema: 1, kind: 'v14-v12-reference-run', blocked: true,
    reason: 'missing plugin prerequisites; prepare pinned upstream build outputs and npm ci outside the committed tree',
    missingGenerated, missingModules, node: process.version,
  };
  mkdirSync(out, {recursive: true});
  writeFileSync(join(out, 'v12-reference-summary.json'), JSON.stringify(blocked, null, 2) + '\n');
  console.error(JSON.stringify(blocked));
  process.exit(2);
}

function gitStatus() {
  const r = spawnSync('git', ['-C', product, 'status', '--porcelain', '--untracked-files=no'], {encoding: 'utf8'});
  return r.status === 0 ? r.stdout : null;
}
function gitUntracked() {
  const r = spawnSync('git', ['-C', product, 'status', '--porcelain'], {encoding: 'utf8'});
  return r.status === 0 ? r.stdout : null;
}
const trackedBefore = gitStatus();
const untrackedBefore = gitUntracked();

const workBase = args['work-dir'] ? resolve(args['work-dir']) : tmpdir();
mkdirSync(workBase, {recursive: true});
const work = mkdtempSync(join(workBase, 'v14-v12-overlay-'));
const overlayTooling = join(work, 'dsh-go', 'tooling');
mkdirSync(overlayTooling, {recursive: true});
for (const name of readdirSync(join(product, 'dsh-go'))) {
  if (name === 'tooling') continue;
  symlinkSync(join(product, 'dsh-go', name), join(work, 'dsh-go', name));
}
for (const name of readdirSync(join(product, 'dsh-go', 'tooling'))) {
  if (name === 'bunny-reliability') continue;
  symlinkSync(join(product, 'dsh-go', 'tooling', name), join(overlayTooling, name));
}
const overlayReliability = join(overlayTooling, 'bunny-reliability');
mkdirSync(overlayReliability, {recursive: true});
const overlayTools = join(overlayReliability, 'v12-combined-final');
cpSync(reference, overlayTools, {recursive: true});
for (const stale of ['evidence', 'tmp']) rmSync(join(overlayTools, stale), {recursive: true, force: true});

const nodeVersion = spawnSync(node, ['--version'], {encoding: 'utf8'}).stdout.trim();
const started = Date.now();
const rows = [];
let allPass = true;
for (let i = 0; i < repeat; i++) {
  for (const [name, script, timeoutMs] of [
    ['independent', 'run-all.mjs', 300000],
    ['regression', 'run-regression.mjs', 360000],
  ]) {
    const start = Date.now();
    const child = spawnSync(node, [join(overlayTools, script), ...(script === 'run-all.mjs' ? ['--concurrency=4'] : [])],
      {cwd: work, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024,
       env: {...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --test-reporter=tap').trim()}});
    const elapsed = Date.now() - start;
    const summaryPath = join(overlayTools, 'evidence', name === 'independent' ? 'test-summary.json' : 'regression-summary.json');
    let summary = null;
    try { summary = JSON.parse(readFileSync(summaryPath, 'utf8')); } catch { /* missing on failure */ }
    const ok = child.status === 0 && Boolean(summary) && (summary.total?.fail || 0) === 0 && (summary.total?.cancelled || 0) === 0;
    if (!ok) allPass = false;
    rows.push({
      iteration: i + 1, suite: name, exitCode: child.status, signal: child.signal || null,
      timeout: child.error?.code === 'ETIMEDOUT', wallMs: elapsed, ok,
      summary: summary ? summary.total : null,
      stdoutTail: (child.stdout || '').slice(-1000),
      stderrTail: (child.stderr || '').slice(-1000),
    });
    if (i === 0) {
      mkdirSync(join(out, 'logs'), {recursive: true});
      writeFileSync(join(out, 'logs', name + '.log'), (child.stdout || '') + (child.stderr || ''));
    }
  }
}
const trackedAfter = gitStatus();
const untrackedAfter = gitUntracked();
const productTouched = trackedBefore !== trackedAfter;
const newUntracked = untrackedBefore !== untrackedAfter;
if (productTouched) allPass = false;
const wallTimes = {
  independent: rows.filter((r) => r.suite === 'independent').map((r) => r.wallMs).sort((a, b) => a - b),
  regression: rows.filter((r) => r.suite === 'regression').map((r) => r.wallMs).sort((a, b) => a - b),
};
function stats(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return {runs: values.length, wallMs: values, medianMs: median, minMs: sorted[0], maxMs: sorted[sorted.length - 1]};
}
const result = {
  schema: 1, kind: 'v14-v12-reference-run', blocked: false,
  productRoot: product,
  referenceTools: reference,
  referenceIndependent: true,
  node, nodeVersion,
  repeat,
  totalWallMs: Date.now() - started,
  allPass,
  productTrackedChanged: productTouched,
  productNewUntracked: newUntracked,
  timing: {independent: stats(wallTimes.independent), regression: stats(wallTimes.regression)},
  rows,
  note: repeat > 1 ? 'Iteration 1 includes initial plugin/JIT noise; report median and range; host timing only.' : 'single run',
};
mkdirSync(out, {recursive: true});
writeFileSync(join(out, 'v12-reference-summary.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({allPass, repeat, totalWallMs: result.totalWallMs,
  independent: rows.filter((r) => r.suite === 'independent' && r.ok).length,
  regression: rows.filter((r) => r.suite === 'regression' && r.ok).length,
  timing: result.timing, productTrackedChanged: productTouched}));
if (!keepWork) rmSync(work, {recursive: true, force: true});
process.exitCode = allPass ? 0 : 1;
