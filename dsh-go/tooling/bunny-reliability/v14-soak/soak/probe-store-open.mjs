// SPDX-License-Identifier: AGPL-3.0-only
// Reproduce V12 external/arrayBuffers growth when plugin stores are reopened
// (owner switch every 25 iterations). Host Node probe only; no device claim.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const generated = path.resolve(String(args.generated || path.join(root, 'dsh-go/tooling/bunny-plugins/mobile.generated.mjs')));
if (!fs.existsSync(generated)) { console.error('missing generated plugin bundle:', generated); process.exit(2); }
const outDir = path.resolve(String(args.out || path.join(here, '..', 'out', 'plugin-store-open')));
fs.mkdirSync(outDir, { recursive: true });
const worker = fileURLToPath(import.meta.url);
if (process.env.V14_STORE_OPEN_WORKER === '1') {
  const { DatabaseSync } = await import('node:sqlite');
  const { mobilePlugins } = await import(new URL('file://' + generated).href);
  const label = String(args.label || 'plugin');
  const opens = Number(args.opens || 30);
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
  const profile = { owner: 'owner-A', generation: 'g1' };
  if (label === 'plugin') {
    const fx = await import(new URL('file://' + path.join(root, 'dsh-go/tooling/bunny-plugins/v11-demo.fixture.mjs')).href);
    const seed = await mobilePlugins(db, true, undefined, { binding: () => ({ owner: 'owner-A', generation: 'g1' }) });
    await seed.request({ op: 'install', kind: 'local', bytes: fx.demoZip({ version: '1.0.0', body: 'SOAK_1' }).toString('base64') });
    await seed.request({ op: 'enable', id: 'plugin:v11-demo', enabled: true });
  }
  const snap = () => { const u = process.memoryUsage(); return { external: u.external, arrayBuffers: u.arrayBuffers, heapUsed: u.heapUsed, rss: u.rss }; };
  global.gc(); global.gc();
  const base = snap();
  const refs = [];
  for (let i = 1; i <= opens; i++) {
    const store = await mobilePlugins(db, true, undefined, { binding: () => ({ ...profile }) });
    await store.request({ op: 'list' });
    refs.push(new WeakRef(store));
    global.gc(); global.gc();
  }
  await new Promise(r => setTimeout(r, 100));
  global.gc(); global.gc();
  const end = snap();
  const result = {
    node: process.version, label, opens, base, end,
    deltaExternal: end.external - base.external, deltaArrayBuffers: end.arrayBuffers - base.arrayBuffers,
    deltaHeapUsed: end.heapUsed - base.heapUsed, deltaRss: end.rss - base.rss,
    bytesPerOpenExternal: Math.round((end.external - base.external) / opens),
    liveWrappers: refs.filter(r => r.deref()).length, totalWrappers: refs.length,
    perOpen: Array.from({ length: opens }, (_, i) => ({ at: i + 1, external: refs[i] ? null : null })),
  };
  delete result.perOpen;
  fs.writeFileSync(path.join(outDir, 'plugin-store-open-' + label + '.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  try { db.close(); } catch {}
  process.exit(0);
}
const runs = [];
for (const label of ['empty', 'plugin']) {
  const res = spawnSync(process.execPath, ['--expose-gc', worker, '--root=' + root, '--generated=' + generated,
    '--out=' + outDir, '--label=' + label, '--opens=30'], { encoding: 'utf8', timeout: 120000,
    env: { ...process.env, NODE_NO_WARNINGS: '1', V14_STORE_OPEN_WORKER: '1' } });
  const file = path.join(outDir, 'plugin-store-open-' + label + '.json');
  if (res.status !== 0 || !fs.existsSync(file)) {
    console.error('store-open worker failed', label, res.status, (res.stderr || '').slice(0, 300));
    process.exit(1);
  }
  runs.push(JSON.parse(fs.readFileSync(file, 'utf8')));
}
const summary = {
  root, node: process.version, generated, opens: 30,
  generatedSha: (await import('node:child_process')).execFileSync('sha256sum', [generated], { encoding: 'utf8' }).split(/\s+/)[0],
  runs, at: new Date().toISOString(),
  boundary: 'Host Node probe only; no Android device/FPS/battery claim. Each open creates a fresh mobilePlugins store on a shared SQLite handle, calls list, drops the wrapper, then forces two global.gc() calls.',
};
fs.writeFileSync(path.join(outDir, 'plugin-store-open-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
