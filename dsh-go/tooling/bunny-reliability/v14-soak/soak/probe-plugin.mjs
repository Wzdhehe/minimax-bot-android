// SPDX-License-Identifier: AGPL-3.0-only
// V12 plugin-store workload probe: distinguishes delayed GC garbage from
// retained memory in external/arrayBuffers with the same synthetic ZIP fixture.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { parseArgs, resolveProductRoot } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.env.V14_PLUGIN_WORKER === '1') {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(String(args.root));
  const generated = path.resolve(String(args.generated));
  const dbPath = path.resolve(String(args.db));
  const durationSec = Number(args.duration ?? 8);
  const intervalMs = Number(args.interval ?? 2) * 1000;
  const noGc = args['no-gc'] === '1';
  const maxRate = Number(args['max-rate'] ?? 9);
  const dir = path.dirname(dbPath);
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(dbPath + '-wal', { force: true });
  fs.rmSync(dbPath + '-shm', { force: true });
  const { mobilePlugins } = await import(pathToFileURL(generated).href);
  const { demoZip, demoInstall } = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-plugins/v11-demo.fixture.mjs')).href);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
  const install = v => ({ ...demoInstall({ version: v, body: 'SOAK_' + v }), name: 'v11-demo', previous: v === '1.0.0' ? undefined : '1.0.0' });
  const PKG = 'plugin:v11-demo';
  let profile = { owner: 'owner-A', generation: 'gen-1' }, gen = 1;
  const store = await mobilePlugins(db, true, undefined, { binding: () => profile });
  await store.request({ op: 'install', kind: 'local', bytes: demoZip({ version: '1.0.0', body: 'SOAK_1' }).toString('base64') });
  await store.request({ op: 'enable', id: PKG, enabled: true });
  const started = Date.now();
  const deadline = started + durationSec * 1000;
  const samples = [];
  let nextSample = started + (noGc ? 1000 : intervalMs);
  let iterations = 0, errors = 0;
  function snap(reason, gc) {
    const before = process.memoryUsage();
    let gcMs = null;
    if (gc && typeof global.gc === 'function') {
      const t = Date.now(); global.gc(); global.gc(); gcMs = Date.now() - t;
    }
    const after = process.memoryUsage();
    const row = { at: Date.now(), elapsedMs: Date.now() - started, reason, iterations, gcMs,
      rssBefore: before.rss, heapUsedBefore: before.heapUsed, externalBefore: before.external,
      arrayBuffersBefore: before.arrayBuffers, rssAfter: after.rss, heapUsedAfter: after.heapUsed,
      externalAfter: after.external, arrayBuffersAfter: after.arrayBuffers,
      walBytes: (() => { try { return fs.statSync(dbPath + '-wal').size; } catch { return 0; } })() };
    samples.push(row);
    return row;
  }
  async function iteration(i) {
    if (i % 25 === 0) {
      gen++;
      const owners = ['owner-A', 'owner-B'];
      profile = { owner: owners[Math.floor(i / 25) % owners.length], generation: 'gen-' + gen };
    }
    let list = await store.request({ op: 'list' });
    if (list.items.length === 0) {
      await store.request({ op: 'install', kind: 'local', bytes: demoZip({ version: '1.0.0', body: 'SOAK_1' }).toString('base64') });
      await store.request({ op: 'enable', id: PKG, enabled: true });
      list = await store.request({ op: 'list' });
    }
    if (!(list.items.length === 1 && list.items[0].name === 'v11-demo')) throw Error('plugin_list');
    await store.request({ op: 'enable', id: PKG, enabled: true });
    const turns = store.turn('soak-sess');
    if (turns === null) throw Error('plugin_turn');
    if (turns.loaded('v11-demo:outline') !== false) throw Error('plugin_receipt');
    const catalog = store.composerCatalog('assistant');
    if (!Array.isArray(catalog)) throw Error('plugin_catalog');
    if (store.runtimeSnapshot().length !== 1) throw Error('plugin_snapshot');
    if (iterations % 2 === 0) {
      await store.request({ op: 'enable', id: PKG, name: 'v11-demo:outline', enabled: false });
      if (store.turn('soak-sess2') !== null) throw Error('plugin_skill_off');
      await store.request({ op: 'enable', id: PKG, name: 'v11-demo:outline', enabled: true });
    }
  }
  const minIterMs = 1000 / maxRate;
  snap('start', !noGc);
  while (Date.now() < deadline) {
    const t0 = Date.now();
    try { await iteration(iterations); iterations++; } catch (error) { errors++; if (errors < 5) console.error('iter_error', String(error.message).slice(0, 80)); }
    if (Date.now() >= nextSample) {
      snap('periodic', !noGc);
      nextSample += noGc ? 1000 : intervalMs;
      if (nextSample <= Date.now()) nextSample = Date.now() + (noGc ? 1000 : intervalMs);
    }
    const wait = minIterMs - (Date.now() - t0);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }
  const final = snap('end', !noGc);
  const finalGc = snap('end_gc', true);
  try { db.close(); } catch {}
  const out = path.join(dir, 'result.json');
  fs.writeFileSync(out, JSON.stringify({ mode: process.env.V14_PLUGIN_MODE, noGc, durationSec, iterations, errors,
    pluginRows: 0, samples, final, finalGc, startedAt: started, endedAt: Date.now() }, null, 2));
  process.stdout.write(JSON.stringify({ iterations, errors, finalGc }) + '\n');
  process.exit(errors ? 1 : 0);
}

// Parent: warmup + 5 gc reps and warmup + 3 no-gc reps, sequential.
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const generated = path.resolve(String(args.generated || path.join(root, 'dsh-go/tooling/bunny-plugins/mobile.generated.mjs')));
if (!fs.existsSync(generated)) { console.error('missing generated plugin bundle:', generated); process.exit(2); }
const outDir = path.resolve(String(args.out || path.join(here, '..', 'out', 'plugin-probe')));
fs.mkdirSync(outDir, { recursive: true });
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const worker = fileURLToPath(import.meta.url);
function run(mode, label, durationSec, noGc) {
  const dir = path.join(outDir, 'rep-' + mode + '-' + label);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const res = spawnSync(process.execPath, ['--expose-gc', worker,
    '--root=' + root, '--generated=' + generated, '--db=' + path.join(dir, 'plugin.sqlite'),
    '--duration=' + durationSec, '--interval=2', '--max-rate=9', '--no-gc=' + (noGc ? '1' : '0'),
  ], { encoding: 'utf8', timeout: (durationSec + 60) * 1000, env: { ...process.env, NODE_NO_WARNINGS: '1',
    V14_PLUGIN_WORKER: '1', V14_PLUGIN_MODE: mode } });
  if (res.status !== 0) throw Error('plugin probe failed ' + mode + ': ' + (res.stderr || res.stdout).slice(0, 500));
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  fs.rmSync(path.join(dir, 'plugin.sqlite'), { force: true });
  fs.rmSync(path.join(dir, 'plugin.sqlite-wal'), { force: true });
  fs.rmSync(path.join(dir, 'plugin.sqlite-shm'), { force: true });
  return data;
}
function summarizeGC(rows) {
  const pick = (r, k) => r.finalGc[k + 'After'];
  const vals = k => rows.map(r => pick(r, k));
  const med = arr => { const s = [...arr].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  const out = {};
  for (const k of ['rss', 'heapUsed', 'external', 'arrayBuffers']) {
    const v = vals(k);
    out[k] = { median: med(v), min: Math.min(...v), max: Math.max(...v),
      medianMiB: +(med(v) / 1048576).toFixed(3), minMiB: +(Math.min(...v) / 1048576).toFixed(3), maxMiB: +(Math.max(...v) / 1048576).toFixed(3) };
  }
  out.iterations = { median: med(rows.map(r => r.iterations)), min: Math.min(...rows.map(r => r.iterations)), max: Math.max(...rows.map(r => r.iterations)) };
  return out;
}
function summarizeNoGc(rows) {
  return rows.map(r => {
    const ex = r.samples.map(s => s.externalBefore);
    const ab = r.samples.map(s => s.arrayBuffersBefore);
    return {
      iterations: r.iterations, errors: r.errors, samples: r.samples.length,
      extBeforeFirstMiB: +(ex[0] / 1048576).toFixed(3), extBeforeLastMiB: +(ex[ex.length - 1] / 1048576).toFixed(3),
      extBeforeMaxMiB: +(Math.max(...ex) / 1048576).toFixed(3),
      abBeforeFirstMiB: +(ab[0] / 1048576).toFixed(3), abBeforeLastMiB: +(ab[ab.length - 1] / 1048576).toFixed(3),
      abBeforeMaxMiB: +(Math.max(...ab) / 1048576).toFixed(3),
      extAfterGcMiB: +(r.finalGc.externalAfter / 1048576).toFixed(3),
      abAfterGcMiB: +(r.finalGc.arrayBuffersAfter / 1048576).toFixed(3),
      heapAfterGcMiB: +(r.finalGc.heapUsedAfter / 1048576).toFixed(3),
      rssAfterGcMiB: +(r.finalGc.rssAfter / 1048576).toFixed(3),
    };
  });
}
function regress(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slopePerMin: 0, r2: 0 };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
  }
  const slope = sxx ? sxy / sxx : 0;
  const r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
  return { slopePerMin: +(slope * 60 / 1048576).toFixed(4), r2: +r2.toFixed(4) };
}
const longDurationSec = Number(args['long-duration'] ?? 0);
if (longDurationSec > 0 && (args['long-only'] === true || args['long-only'] === '1')) {
  const data = run('no-gc-long', 'long', longDurationSec, true);
  const samples = data.samples;
  const t = samples.map(s => (s.at - samples[0].at) / 1000);
  const ext = samples.map(s => s.externalBefore);
  const ab = samples.map(s => s.arrayBuffersBefore);
  const regExt = regress(t, ext);
  const regAb = regress(t, ab);
  const deltas = [];
  for (let i = 1; i < ext.length; i++) deltas.push((ext[i] - ext[i - 1]) / 1024);
  const summary = {
    root, head, node: process.version, generated, generatedSha: execFileSync('sha256sum', [generated], { encoding: 'utf8' }).split(' ')[0],
    startedAt: new Date(samples[0].at).toISOString(), endedAt: new Date(samples[samples.length - 1].at).toISOString(),
    durationSec: longDurationSec, iterations: data.iterations, errors: data.errors, sampleCount: samples.length,
    spanSec: +((samples[samples.length - 1].at - samples[0].at) / 1000).toFixed(3),
    externalFirstMiB: +(ext[0] / 1048576).toFixed(3), externalLastMiB: +(ext[ext.length - 1] / 1048576).toFixed(3),
    externalMaxMiB: +(Math.max(...ext) / 1048576).toFixed(3), externalSlopeMiBPerMin: regExt.slopePerMin, externalR2: regExt.r2,
    arrayBuffersFirstMiB: +(ab[0] / 1048576).toFixed(3), arrayBuffersLastMiB: +(ab[ab.length - 1] / 1048576).toFixed(3),
    arrayBuffersMaxMiB: +(Math.max(...ab) / 1048576).toFixed(3), arrayBuffersSlopeMiBPerMin: regAb.slopePerMin, arrayBuffersR2: regAb.r2,
    negativeDeltaCount: deltas.filter(d => d < -1).length, minDeltaKiB: +Math.min(...deltas).toFixed(1), medianDeltaKiB: +[...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)].toFixed(1),
    walFirstMiB: +(samples[0].walBytes / 1048576).toFixed(3), walMaxMiB: +(Math.max(...samples.map(s => s.walBytes)) / 1048576).toFixed(3),
    walFinalMiB: +(samples[samples.length - 1].walBytes / 1048576).toFixed(3),
    afterGc: { externalMiB: +(data.finalGc.externalAfter / 1048576).toFixed(3), arrayBuffersMiB: +(data.finalGc.arrayBuffersAfter / 1048576).toFixed(3), heapUsedMiB: +(data.finalGc.heapUsedAfter / 1048576).toFixed(3), rssMiB: +(data.finalGc.rssAfter / 1048576).toFixed(3) },
    externalReclaimedAtEndMiB: +((ext[ext.length - 1] - data.finalGc.externalAfter) / 1048576).toFixed(3),
    arrayBuffersReclaimedAtEndMiB: +((ab[ab.length - 1] - data.finalGc.arrayBuffersAfter) / 1048576).toFixed(3),
    boundary: 'Host Node fixture only; no Android device/FPS/battery claim. Long no-GC run ends with two global.gc() calls to separate delayed GC from retained external memory.',
  };
  const target = path.join(outDir, 'plugin-probe-long-summary.json');
  fs.writeFileSync(target, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.errors ? 1 : 0);
}
run('gc', 'warmup', 8, false);
const gcRows = [];
for (let i = 0; i < 5; i++) gcRows.push({ ...run('gc', 'r' + i, 8, false), iterations: 0 });
for (const r of gcRows) {
  const seg = r.samples[r.samples.length - 1];
  r.iterations = seg.iterations;
}
run('no-gc', 'warmup', 15, true);
const noGcRows = [];
for (let i = 0; i < 3; i++) noGcRows.push(run('no-gc', 'r' + i, 15, true));
const summary = {
  root, head, node: process.version, generated, generatedSha: execFileSync('sha256sum', [generated], { encoding: 'utf8' }).split(' ')[0],
  startedAt: new Date().toISOString(),
  workload: 'V12 plugin store block: owner switch every 25, install/enable, turn receipt, composerCatalog, runtimeSnapshot, skill toggle',
  gc: { reps: 5, durationSec: 8, summary: summarizeGC(gcRows), rows: gcRows.map(r => ({ iterations: r.iterations, errors: r.errors })) },
  noGc: { reps: 3, durationSec: 15, runs: summarizeNoGc(noGcRows) },
  boundary: 'Host Node fixture only; not Android device memory/FPS/battery. Generated bundle was built in an independent copy from pinned official 83d6ef82 (webui account section omitted; mobile bundle does not include account entry).',
};
fs.writeFileSync(path.join(outDir, 'plugin-probe-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
