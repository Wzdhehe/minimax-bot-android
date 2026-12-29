// SPDX-License-Identifier: AGPL-3.0-only
// V14 combined MCode-8 store attribution probe (host Node only, no device claim).
// Separates fresh wrapper opens, same-instance list, real owner-switch wrapper path,
// and db.close()+GC. Reports external/arrayBuffers/heap/RSS/live refs separately.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const generated = path.resolve(String(args.generated || path.join(root, 'dsh-go/tooling/bunny-plugins/mobile.generated.mjs')));
const outDir = path.resolve(String(args.out || path.join(here, '..', 'evidence')));
fs.mkdirSync(outDir, { recursive: true });
const worker = fileURLToPath(import.meta.url);
const scenarios = [
  { mode: 'fresh-empty', opens: 30 }, { mode: 'fresh-plugin', opens: 30 },
  { mode: 'fresh-empty', opens: 120 }, { mode: 'fresh-plugin', opens: 120 },
  { mode: 'same-instance-list', opens: 300 }, { mode: 'owner-switch', opens: 30 },
];

if (process.env.V14C_STORE_WORKER === '1') {
  const { DatabaseSync } = await import('node:sqlite');
  const { mobilePlugins } = await import(new URL('file://' + generated).href);
  const fx = await import(new URL('file://' + path.join(root, 'dsh-go/tooling/bunny-plugins/v11-demo.fixture.mjs')).href);
  const mode = String(args.mode);
  const opens = Number(args.opens || 30);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const gc = async () => { await sleep(30); global.gc(); global.gc(); await sleep(10); global.gc(); global.gc(); };
  const snap = () => { const u = process.memoryUsage(); return { external: u.external, arrayBuffers: u.arrayBuffers, heapUsed: u.heapUsed, rss: u.rss, activeResources: process.getActiveResourcesInfo().length }; };
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
  const profile = { owner: 'owner-A', generation: 'g1' };
  const binding = () => ({ ...profile });
  const seed = await mobilePlugins(db, true, undefined, { binding });
  if (mode !== 'fresh-empty') {
    await seed.request({ op: 'install', kind: 'local', bytes: fx.demoZip({ version: '1.0.0', body: 'SOAK_1' }).toString('base64') });
    await seed.request({ op: 'enable', id: 'plugin:v11-demo', enabled: true });
  }
  await gc();
  const base = snap();
  let refs = [];
  if (mode === 'fresh-empty' || mode === 'fresh-plugin') {
    for (let i = 0; i < opens; i++) {
      const store = await mobilePlugins(db, true, undefined, { binding });
      await store.request({ op: 'list' });
      refs.push(new WeakRef(store));
    }
  } else if (mode === 'same-instance-list') {
    for (let i = 0; i < opens; i++) await seed.request({ op: 'list' });
    refs.push(new WeakRef(seed));
  } else if (mode === 'owner-switch') {
    for (let i = 0; i < opens; i++) {
      profile.owner = i % 2 ? 'owner-B' : 'owner-A';
      profile.generation = 'g' + (i + 2);
      await seed.request({ op: 'list' }); // real ownedPlugins re-opens store on binding ticket change
    }
    refs.push(new WeakRef(seed));
  }
  await gc();
  const afterOpen = snap();
  const liveBeforeClose = refs.filter(r => r.deref()).length;
  let closeError = null;
  try { db.close(); } catch (e) { closeError = String(e?.message || e); }
  await gc();
  const afterClose = snap();
  const liveAfterClose = refs.filter(r => r.deref()).length;
  const result = {
    node: process.version, mode, opens, base, afterOpen, afterClose,
    deltaOpenExternal: afterOpen.external - base.external,
    deltaOpenArrayBuffers: afterOpen.arrayBuffers - base.arrayBuffers,
    deltaOpenHeapUsed: afterOpen.heapUsed - base.heapUsed,
    deltaOpenRss: afterOpen.rss - base.rss,
    deltaCloseExternal: afterClose.external - base.external,
    deltaCloseArrayBuffers: afterClose.arrayBuffers - base.arrayBuffers,
    deltaCloseHeapUsed: afterClose.heapUsed - base.heapUsed,
    deltaCloseRss: afterClose.rss - base.rss,
    liveWeakRefsBeforeClose: liveBeforeClose, liveWeakRefsAfterClose: liveAfterClose,
    trackedWeakRefs: refs.length, closeError,
    perOpenExternalOpen: Math.round((afterOpen.external - base.external) / opens),
    perOpenExternalClose: Math.round((afterClose.external - base.external) / opens),
  };
  fs.writeFileSync(path.join(outDir, 'store-' + mode + '-' + opens + '.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  process.exit(0);
}

const runs = [];
for (const s of scenarios) {
  const res = spawnSync(process.execPath, ['--expose-gc', worker, '--root=' + root, '--generated=' + generated,
    '--out=' + outDir, '--mode=' + s.mode, '--opens=' + s.opens], {
    encoding: 'utf8', timeout: 240000, env: { ...process.env, NODE_NO_WARNINGS: '1', V14C_STORE_WORKER: '1' },
  });
  const file = path.join(outDir, 'store-' + s.mode + '-' + s.opens + '.json');
  if (res.status !== 0 || !fs.existsSync(file)) {
    console.error('store worker failed', s, res.status, (res.stderr || '').slice(0, 400));
    process.exit(1);
  }
  runs.push(JSON.parse(fs.readFileSync(file, 'utf8')));
}
const summary = {
  root, node: process.version, at: new Date().toISOString(),
  generated, generatedSha256: crypto.createHash('sha256').update(fs.readFileSync(generated)).digest('hex'),
  runs,
  boundary: 'Host Node probe only; no Android device/FPS/battery claim. No product source changes; generated bundle built from V14 product sources.',
};
fs.writeFileSync(path.join(outDir, 'store-attribution-summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
