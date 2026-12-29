#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V14 functional-equivalence probe for the synthetic 1000-skill plugin library.
// Synthetic SQLite data and packages only. No network, accounts, credentials,
// paid models or user files. Uses the real generated plugin store bundle.
//
// Metrics distinguish:
//   - verified index hits (no package re-parse, no skill recompression)
//   - invalid index rows (fallback parse + index rewrite/self-heal)
//   - damaged source records (reported broken, skills hidden)
//   - market cache hits and stale/malformed/evicted misses
import { DatabaseSync } from 'node:sqlite';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes('--' + name);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginsRoot = path.resolve(
  arg('plugins-root') || process.env.BUNNY_PLUGINS_ROOT || path.resolve(scriptDir, '../../../bunny-plugins'),
);
const outPath = arg('out');
const bundlePath = path.join(pluginsRoot, 'mobile.generated.mjs');
if (!fs.existsSync(bundlePath)) {
  console.error(
    'V14NODE_FATAL missing generated plugin bundle: ' +
      bundlePath +
      ' (build bunny-plugins with pinned upstream or pass --plugins-root)',
  );
  process.exit(2);
}
const requirePlugin = createRequire(path.join(pluginsRoot, 'package.json'));
let fflate;
try {
  fflate = requirePlugin('fflate');
} catch (error) {
  console.error('V14NODE_FATAL missing fflate in plugins root: ' + String(error?.message || error));
  process.exit(2);
}
const { zipSync, strToU8 } = fflate;
const { mobilePlugins } = await import(pathToFileURL(bundlePath).href);

const PACKAGES = 20;
const PER_PACKAGE = 50;
const SKILLS = PACKAGES * PER_PACKAGE; // 1000
const MARKET_PAGE_SIZE = 50;
const MARKET_PAGES = SKILLS / MARKET_PAGE_SIZE; // 20
const TAMPER_COUNT = 5;

const nowMs = () => Number(process.hrtime.bigint()) / 1e6;
const msSince = (t0) => Math.round((nowMs() - t0) * 100) / 100;

// Count skill snapshot compression/decompression without touching product code.
const counters = { deflateRawSync: 0, inflateRawSync: 0 };
const realDeflate = zlib.deflateRawSync;
const realInflate = zlib.inflateRawSync;
zlib.deflateRawSync = (...a) => {
  counters.deflateRawSync++;
  return realDeflate(...a);
};
zlib.inflateRawSync = (...a) => {
  counters.inflateRawSync++;
  return realInflate(...a);
};
syncBuiltinESMExports();
const resetCounters = () => {
  counters.deflateRawSync = 0;
  counters.inflateRawSync = 0;
};
const takeCounters = () => {
  const copy = { ...counters };
  resetCounters();
  return copy;
};

// Synthetic packages: 50 declarative skills each, no scripts/services/hooks.
function packPlugin(index, count) {
  const files = {};
  const skills = [];
  for (let i = 0; i < count; i++) {
    const root = 'skills/item' + i + '/';
    skills.push(root + 'SKILL.md');
    files[root + 'SKILL.md'] = strToU8(
      '---\nname: item' + i + '\ndescription: Synthetic skill ' + i + ' of package ' + index +
        '\n---\nSynthetic body for item' + i + ' package ' + index + '. ' + 'lorem ipsum '.repeat(24),
    );
    files[root + 'references/help.md'] = strToU8('synthetic reference ' + i + ' ' + 'x'.repeat(128));
  }
  files['.minimax-plugin/plugin.json'] = strToU8(
    JSON.stringify({
      schemaVersion: 1,
      name: 'sample' + index,
      version: '1.0.0',
      author: 'Synthetic Fixture',
      description: 'Synthetic package ' + index,
      icon: 'icon.png',
      category: 'Other',
      exampleQueries: [],
      apps: [],
      mcpServers: [],
      skills,
    }),
  );
  files['icon.png'] = strToU8('icon');
  return Buffer.from(zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) }));
}

function marketPage(start, count, hasMore, nextCursor) {
  return {
    plugins: Array.from({ length: count }, (_, i) => {
      const k = start + i;
      return {
        name: 'cat' + k,
        version: '1.0.0',
        display_name: 'Catalog ' + k,
        author: 'Synthetic Fixture',
        description: 'Synthetic catalogue entry ' + k,
        capabilities: { skill_count: 1 },
      };
    }),
    has_more: hasMore,
    next_cursor: nextCursor,
  };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v14-market-skills-'));
const dbPath = path.join(tmpDir, 'plugins.db');
let db;
let store;
const binding = () => ({ owner: 'synthetic-owner', generation: 'synthetic-session' });
async function openStore() {
  db = new DatabaseSync(dbPath);
  store = await mobilePlugins(db, true, undefined, { binding });
  return store;
}
function closeStore() {
  db.close();
}

const startedAt = Date.now();
const tAll = nowMs();
const metrics = {
  scenario: 'plugin_market_1000_skills_index',
  fixture: {
    packages: PACKAGES,
    skillsPerPackage: PER_PACKAGE,
    pluginSkills: SKILLS,
    builtinSkills: 1,
    marketPages: MARKET_PAGES,
    marketPageSize: MARKET_PAGE_SIZE,
    marketEntries: MARKET_PAGES * MARKET_PAGE_SIZE,
    data: 'synthetic only',
  },
  tools: {
    node: process.version,
    bundleSha256: createHash('sha256').update(fs.readFileSync(bundlePath)).digest('hex'),
  },
};

try {
  // 1) Seed 20 local packages = 1000 skills, all enabled, plus the builtin skill.
  let tPhase = nowMs();
  store = await openStore();
  const ids = [];
  for (let i = 0; i < PACKAGES; i++) {
    const bytes = packPlugin(i, PER_PACKAGE);
    const { id } = await store.request({ op: 'install', kind: 'local', bytes: bytes.toString('base64') });
    ids.push(id);
    await store.request({ op: 'enable', id, enabled: true });
  }
  const skillsSeed = await store.request({ op: 'skills' });
  const localSeed = skillsSeed.items.filter((s) => s.source === 'local');
  assert.equal(localSeed.length, SKILLS, 'seeded local skills');
  assert.equal(new Set(localSeed.map((s) => s.name)).size, SKILLS, 'unique skill names');
  assert.deepEqual(skillsSeed.broken, [], 'no broken seed packages');
  metrics.seed = {
    installMs: msSince(tPhase),
    packages: ids.length,
    localSkills: localSeed.length,
    builtinSkills: skillsSeed.items.length - localSeed.length,
    enabledPlugins: (await store.request({ op: 'list' })).items.filter((p) => p.enabled).length,
    counters: takeCounters(),
  };

  // Seed 20 public market pages = 1000 catalogue entries.
  tPhase = nowMs();
  let marketSeeded = 0;
  for (let p = 0; p < MARKET_PAGES; p++) {
    const cursor = p === 0 ? '' : 'p' + p;
    const start = p * MARKET_PAGE_SIZE;
    const hasMore = p + 1 < MARKET_PAGES;
    const page = marketPage(start, MARKET_PAGE_SIZE, hasMore, hasMore ? 'p' + (p + 1) : '');
    await store.request({ op: 'marketPage', cursor, page });
    marketSeeded++;
  }
  metrics.marketSeed = { pages: marketSeeded, entries: marketSeeded * MARKET_PAGE_SIZE, ms: msSince(tPhase) };
  closeStore();

  // 2) Clean reopen: every package must come from the verified index.
  tPhase = nowMs();
  resetCounters();
  store = await openStore();
  const cleanList = await store.request({ op: 'list' });
  const cleanSkills = await store.request({ op: 'skills' });
  const cleanOpenCounters = takeCounters();
  const cleanLocal = cleanSkills.items.filter((s) => s.source === 'local');
  assert.equal(cleanList.items.length, PACKAGES, 'clean list packages');
  assert.deepEqual(cleanList.broken, [], 'clean list broken');
  assert.equal(cleanLocal.length, SKILLS, 'clean local skills');
  assert.equal(cleanOpenCounters.deflateRawSync, 0, 'index hit must not re-compress skills');
  assert.equal(cleanOpenCounters.inflateRawSync, 0, 'index hit must not inflate skill bodies on list');
  // Reading a handful of bodies inflates only those entries (lazy index).
  resetCounters();
  const viewSamples = [];
  for (const k of [0, 7, 11, 19]) {
    const id = ids[k];
    const name = 'sample' + k + ':item0';
    const view = await store.request({ op: 'view', id, name });
    assert.match(view.content, new RegExp('Synthetic body for item0 package ' + k));
    viewSamples.push(name);
  }
  const viewCounters = takeCounters();
  assert.equal(viewCounters.inflateRawSync, viewSamples.length, 'one inflate per viewed skill only');
  const cleanRows = db.prepare('SELECT id,seal FROM bunny_projection_v13').all();
  assert.equal(cleanRows.length, PACKAGES, 'index row per package');
  metrics.cleanReopen = {
    ms: msSince(tPhase),
    indexHitPlugins: PACKAGES,
    indexMissPlugins: 0,
    indexHitSkills: cleanLocal.length,
    deflateRawSync: cleanOpenCounters.deflateRawSync,
    inflateRawSyncOnList: cleanOpenCounters.inflateRawSync,
    viewedSkills: viewSamples.length,
    inflateRawSyncOnView: viewCounters.inflateRawSync,
    listedPackages: cleanList.items.length,
    broken: cleanList.broken.length,
  };
  const originalSeals = new Map(cleanRows.map((r) => [r.id, r.seal]));
  closeStore();

  // 3) Invalidate 5/20 index rows (mixed seal/body/version corruption).
  //    Those must miss, fall back to archive parsing, and self-heal on reopen.
  tPhase = nowMs();
  const tamperIds = ids.slice(0, TAMPER_COUNT);
  const tamperKinds = ['seal', 'body', 'version', 'seal', 'body'];
  const tamperSql = {
    seal: "UPDATE bunny_projection_v13 SET seal='tampered-seal' WHERE id=?",
    body: "UPDATE bunny_projection_v13 SET body='{}' WHERE id=?",
    version: "UPDATE bunny_projection_v13 SET version='9.9.9' WHERE id=?",
  };
  const tampered = [];
  for (let i = 0; i < tamperIds.length; i++) {
    db = new DatabaseSync(dbPath);
    db.prepare(tamperSql[tamperKinds[i]]).run(tamperIds[i]);
    db.close();
    tampered.push({ id: tamperIds[i], kind: tamperKinds[i] });
  }
  resetCounters();
  store = await openStore();
  const healList = await store.request({ op: 'list' });
  const healSkills = await store.request({ op: 'skills' });
  const healCounters = takeCounters();
  const healLocal = healSkills.items.filter((s) => s.source === 'local');
  const healedRows = new Map(
    db.prepare('SELECT id,seal FROM bunny_projection_v13').all().map((r) => [r.id, r.seal]),
  );
  assert.equal(healList.items.length, PACKAGES, 'healed list packages');
  assert.equal(healList.broken.length, 0, 'index corruption is not a broken source');
  assert.equal(healLocal.length, SKILLS, 'healed local skills');
  // 5 missed packages × 50 skills were re-parsed and recompressed.
  assert.equal(healCounters.deflateRawSync, TAMPER_COUNT * PER_PACKAGE, '5 packages re-parsed');
  const unchangedHits = ids.slice(TAMPER_COUNT).filter((id) => healedRows.get(id) === originalSeals.get(id)).length;
  const tamperedRows = db
    .prepare('SELECT id,seal,version,body FROM bunny_projection_v13 WHERE id IN (' + tamperIds.map(() => '?').join(',') + ')')
    .all(...tamperIds);
  const stillInvalid = tamperedRows.filter(
    (r) => r.seal === 'tampered-seal' || r.version === '9.9.9' || r.body === '{}',
  ).length;
  const repairedMisses = healCounters.deflateRawSync / PER_PACKAGE;
  assert.equal(unchangedHits, PACKAGES - TAMPER_COUNT, '15 untouched index rows remain hits');
  assert.equal(stillInvalid, 0, 'tampered index rows are rewritten to a valid seal/body/version');
  assert.equal(repairedMisses, TAMPER_COUNT, '5 invalid index rows self-healed');
  metrics.indexInvalidation = {
    ms: msSince(tPhase),
    tampered: tampered.map((t) => ({ kind: t.kind })),
    indexHitPlugins: unchangedHits,
    indexMissPlugins: repairedMisses,
    indexRepairedPlugins: repairedMisses,
    recompressedSkills: healCounters.deflateRawSync,
    localSkillsAfterHeal: healLocal.length,
    broken: healList.broken.length,
  };
  closeStore();

  // 4) Damage one source record: it must be reported broken and never
  //    advertised through the (now mismatched) index row.
  tPhase = nowMs();
  db = new DatabaseSync(dbPath);
  db.prepare("UPDATE bunny_mobile_plugins_v12 SET body='{}' WHERE id=?").run(ids[PACKAGES - 1]);
  db.close();
  resetCounters();
  store = await openStore();
  const brokenList = await store.request({ op: 'list' });
  const brokenSkills = await store.request({ op: 'skills' });
  const brokenVersions = await store.request({
    op: 'versions',
    entries: [
      { name: 'sample0', version: '1.0.0' },
      { name: 'sample' + (PACKAGES - 1), version: '1.0.0' },
    ],
  });
  const brokenCounters = takeCounters();
  const brokenLocal = brokenSkills.items.filter((s) => s.source === 'local');
  assert.deepEqual(brokenList.broken, [ids[PACKAGES - 1]], 'damaged source reported broken');
  assert.equal(brokenList.items.length, PACKAGES - 1, 'broken package omitted from list');
  assert.equal(brokenLocal.length, SKILLS - PER_PACKAGE, 'broken package skills hidden');
  assert.equal(brokenSkills.broken.length, 1, 'skills reports broken');
  assert.equal(brokenVersions.items[0].action, 'local', 'healthy package still local');
  assert.equal(brokenVersions.items[1].action, 'unavailable', 'broken package unavailable');
  assert.equal(brokenVersions.items[1].reason, 'broken', 'broken reason preserved');
  let brokenViewError = null;
  try {
    await store.request({ op: 'view', id: ids[PACKAGES - 1], name: 'sample' + (PACKAGES - 1) + ':item0' });
  } catch (error) {
    brokenViewError = String(error?.message || error);
  }
  assert.equal(brokenViewError, 'SKILL_UNAVAILABLE', 'broken skill cannot be viewed');
  metrics.sourceBroken = {
    ms: msSince(tPhase),
    brokenPlugins: brokenList.broken.length,
    hiddenSkills: PER_PACKAGE,
    listedPackages: brokenList.items.length,
    visibleLocalSkills: brokenLocal.length,
    versionAction: brokenVersions.items[1].action,
    versionReason: brokenVersions.items[1].reason,
    viewError: brokenViewError,
    counters: brokenCounters,
  };

  // 5) Market cache: 20 pages / 1000 entries read back from cache; stale and
  //    malformed rows miss; a fresh head evicts old cursors.
  tPhase = nowMs();
  const marketRead = [];
  for (let p = 0; p < MARKET_PAGES; p++) {
    const cursor = p === 0 ? '' : 'p' + p;
    const reply = await store.request({ op: 'marketPage', cursor });
    const page = reply?.page;
    if (!page) throw new Error('market cache miss at cursor ' + JSON.stringify(cursor));
    marketRead.push({ cursor, count: page.plugins.length, next: page.next_cursor });
  }
  assert.equal(marketRead.length, MARKET_PAGES, 'market pages hit');
  assert.equal(marketRead.reduce((n, p) => n + p.count, 0), 1000, 'market entries hit');
  assert.equal(marketRead.at(-1).next, '', 'terminal cursor');
  db = new DatabaseSync(dbPath);
  db.prepare("UPDATE bunny_market_public_v1 SET updated=0 WHERE cursor='p19'").run();
  db.prepare("UPDATE bunny_market_public_v1 SET body='not-json' WHERE cursor='p5'").run();
  db.close();
  const staleMiss = await store.request({ op: 'marketPage', cursor: 'p19' });
  const malformedMiss = await store.request({ op: 'marketPage', cursor: 'p5' });
  assert.equal(staleMiss?.page, undefined, 'stale market page misses');
  assert.equal(malformedMiss?.page, undefined, 'malformed market page misses');
  // Fresh head refresh drops stale tails even if provider reuses cursors.
  const freshHead = marketPage(0, 2, true, 'p1');
  await store.request({ op: 'marketPage', cursor: '', page: freshHead });
  const oldTailAfterRefresh = await store.request({ op: 'marketPage', cursor: 'p3' });
  const freshHeadRead = await store.request({ op: 'marketPage', cursor: '' });
  assert.equal(oldTailAfterRefresh?.page, undefined, 'fresh head evicted old cursor');
  assert.equal(freshHeadRead.page.plugins.length, 2, 'fresh head readable');
  metrics.marketCache = {
    ms: msSince(tPhase),
    pagesHit: marketRead.length,
    entriesHit: marketRead.reduce((n, p) => n + p.count, 0),
    staleMiss: staleMiss?.page === undefined ? 1 : 0,
    malformedMiss: malformedMiss?.page === undefined ? 1 : 0,
    headRefreshEvictedOldCursor: oldTailAfterRefresh?.page === undefined ? 1 : 0,
    freshHeadEntries: freshHeadRead.page.plugins.length,
  };

  metrics.elapsedMs = msSince(tAll);
  metrics.startedAt = new Date(startedAt).toISOString();
  metrics.pass = true;
} catch (error) {
  metrics.pass = false;
  metrics.error = String(error?.stack || error?.message || error);
  metrics.elapsedMs = msSince(tAll);
  console.error('V14NODE_FAIL ' + metrics.error);
} finally {
  try {
    db?.close();
  } catch {}
  if (!has('keep-tmp')) fs.rmSync(tmpDir, { recursive: true, force: true });
}

const line = 'V14NODE ' + JSON.stringify(metrics);
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(metrics, null, 2) + '\n');
}
console.log(line);
process.exit(metrics.pass ? 0 : 1);
