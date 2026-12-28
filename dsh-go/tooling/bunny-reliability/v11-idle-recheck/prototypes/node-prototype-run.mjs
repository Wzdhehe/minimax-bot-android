// SPDX-License-Identifier: AGPL-3.0-only
// Independent prototype runner for the confirmed V11 hot paths:
//  1) startup scanning/compaction -> metadata cache with lazy skill unpack
//  2) repeated composer directory projection -> invalidation-safe cache wrapper
//  3) market cache writes -> prepared statements / equivalent fresh-head deletes
// Synthetic fixture data only; no network, accounts, models or user data.
import { registerHooks, createRequire, syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, "..");
const pluginsDir = path.resolve(toolRoot, "../../bunny-plugins");
const outFile = path.resolve(toolRoot, "results", "prototype-node-results.json");
const tmpDir = path.resolve("D:/tmp/v11-idle");
fs.mkdirSync(tmpDir, { recursive: true });
fs.mkdirSync(path.dirname(outFile), { recursive: true });

// Block and count network attempts; prototypes are local-only.
const netAttempts = { fetch: 0 };
globalThis.fetch = () => { netAttempts.fetch++; throw Error("V11_NETWORK_BLOCKED:fetch"); };

// Counters for decompression/compaction/hash/parse work.
const counters = {
  inflateRawSync: 0, deflateRawSync: 0, createHash: 0, jsonParse: 0, jsonStringify: 0,
};
const realInflate = zlib.inflateRawSync;
const realDeflate = zlib.deflateRawSync;
zlib.inflateRawSync = (...a) => { counters.inflateRawSync++; return realInflate(...a); };
zlib.deflateRawSync = (...a) => { counters.deflateRawSync++; return realDeflate(...a); };
const realCreateHash = crypto.createHash;
crypto.createHash = (...a) => { counters.createHash++; return realCreateHash(...a); };
const realJsonParse = JSON.parse;
JSON.parse = (...a) => { counters.jsonParse++; return realJsonParse(...a); };
const realJsonStringify = JSON.stringify;
JSON.stringify = (...a) => { counters.jsonStringify++; return realJsonStringify(...a); };
syncBuiltinESMExports();
const takeCounters = () => { const c = { ...counters }; for (const k of Object.keys(counters)) counters[k] = 0; return c; };

// Mirror mobile.generated.mjs build aliases so direct archive.mjs/official.generated.mjs
// parsing uses the same memfs scratch volume + POSIX paths as the bundled product.
const mobileFsUrl = pathToFileURL(path.join(pluginsDir, "mobile-fs.mjs")).href;
const posixShim = "data:text/javascript," + encodeURIComponent(
  'import real from "node:path"; const p = real.posix; export default p; export const { sep, delimiter, resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, toNamespacedPath, win32, posix } = p;'
);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = typeof context.parentURL === "string" ? context.parentURL : "";
    const isEsmImport = Array.isArray(context.conditions) && context.conditions.includes("import");
    if (isEsmImport && /\/(archive|official\.generated)\.mjs$/.test(parent)) {
      if (specifier === "node:fs" || specifier === "node:fs/promises") return { url: mobileFsUrl, shortCircuit: true };
      if (specifier === "node:path") return { url: posixShim, shortCircuit: true };
    }
    if (isEsmImport && specifier === "node:path" && parent.endsWith("/mobile.generated.mjs")) {
      return { url: posixShim, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const mfs = await import(mobileFsUrl);
await mfs.mkdir("/scratch", { recursive: true });
const { parsePackage } = await import(pathToFileURL(path.join(pluginsDir, "archive.mjs")).href);
const { compactSkill } = await import(pathToFileURL(path.join(pluginsDir, "skill-snapshot.mjs")).href);
const { mobilePlugins } = await import(pathToFileURL(path.join(pluginsDir, "mobile.generated.mjs")).href);
const { prepareFixture, packPlugin, catalogPage } = await import(pathToFileURL(path.join(toolRoot, "node-fixtures.mjs")).href);
const { marketCache, publicPage } = await import(pathToFileURL(path.join(pluginsDir, "market-cache.mjs")).href);
const { fastMarketCache } = await import(pathToFileURL(path.join(here, "market-cache-fast.mjs")).href);
const requirePlugin = createRequire(path.join(pluginsDir, "package.json"));
const semver = requirePlugin("semver");

const sha = (b) => createHash("sha256").update(b).digest("hex");
const validName = (s) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(s);
const check = (cond, code = "INVALID_PACKAGE") => { if (!cond) throw Error(code); };
const decode = (s) => {
  check(typeof s === "string" && s.length <= 11184812, "SIZE");
  const b = Buffer.from(s, "base64");
  check(b.length && b.length <= 8388608 && b.toString("base64") === s, "BAD_BYTES");
  return b;
};
function idFor(kind, pkg, scope) {
  const name = pkg.info.name;
  if (kind === "user") {
    if (scope != null) {
      check(["assistant", "task"].includes(scope), "INVALID_SKILL");
      return "agent:" + scope + ":" + name;
    }
  } else check(scope == null, "INVALID_SKILL");
  return (["local", "market"].includes(kind) ? "plugin:" : "skill:") + name;
}
function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q) => s[Math.min(s.length - 1, Math.round(q * (s.length - 1)))];
  return {
    n: s.length, min: s[0], median: pick(0.5), p95: pick(0.95), max: s[s.length - 1],
    total: s.reduce((a, b) => a + b, 0),
  };
}
const ms = (start) => Number(process.hrtime.bigint() - start) / 1e6;
function sysLoad() {
  if (process.platform !== "win32") return undefined;
  try {
    return Number(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"],
      { encoding: "utf8", timeout: 15000 }).trim());
  } catch { return undefined; }
}

// ---------------- 1) Startup compression/scan prototype ----------------
function parseRow(row, state, metaCollector) {
  const bytes = decode(state.bytes);
  check(state.kind === "local" || state.kind === "market", "INVALID_PACKAGE");
  return parsePackage(bytes, "/scratch", state.digest).then((pkgRaw) => {
    check(validName(pkgRaw.info.name) && semver.valid(pkgRaw.info.version), "INCOMPATIBLE");
    check(
      pkgRaw.skills.every((s) => s.name.split(":").length === 2 && s.name.split(":").every(validName)),
    );
    check(
      new Set(pkgRaw.skills.map((s) => s.name)).size === pkgRaw.skills.length && pkgRaw.skills.length <= 64,
      "SKILL_CONFLICT",
    );
    if (metaCollector) {
      const metaSkills = pkgRaw.skills.map((s) => {
        const payload = {
          body: s.read(), scripts: [...s.scripts.keys()], resources: s.resources,
          fallback: s.resources == null ? s.documents : undefined,
        };
        const raw = Buffer.from(realJsonStringify(payload));
        check(raw.length <= 4 * 1024 * 1024, "LIMIT");
        const packed = realDeflate(raw, { level: 1 });
        return {
          name: s.name, description: s.description, files: [...s.scripts.keys()],
          runnable: s.resources != null, packed: packed.toString("base64"),
        };
      });
      const metaObj = {
        v: 1, bytes_sha256: sha(bytes), hasServers: pkgRaw.servers.length > 0,
        info: pkgRaw.info, skills: metaSkills, skillCount: pkgRaw.skills.length,
      };
      metaCollector.set(row.id, { row_checksum: row.checksum, meta_json: realJsonStringify(metaObj) });
    }
    pkgRaw.skills = pkgRaw.skills.map(compactSkill);
    check(idFor(state.kind, pkgRaw, state.scope) === row.id, "INCONSISTENT");
    return pkgRaw;
  });
}

function materializeSkill(msMeta) {
  const bytes = Buffer.from(msMeta.packed, "base64");
  let cached;
  const unpack = () => {
    if (!cached) cached = JSON.parse(realInflate(bytes, { maxOutputLength: 4 * 1024 * 1024 }).toString());
    return cached;
  };
  const name = msMeta.name;
  return {
    name,
    description: msMeta.description,
    files: [...msMeta.files],
    runnable: msMeta.runnable,
    read: () => unpack().body,
    expand() {
      const data = unpack();
      return {
        name, read: () => data.body, scripts: new Map(data.scripts),
        resources: data.resources, documents: data.resources ?? data.fallback,
      };
    },
  };
}

function materializePkg(meta) {
  return {
    info: meta.info,
    skills: meta.skills.map(materializeSkill),
    servers: [],
    hooks: [],
  };
}

async function scanFull(db) {
  const rows = db.prepare("SELECT * FROM bunny_mobile_plugins_v1").all();
  const records = new Map();
  const broken = [];
  for (const row of rows) {
    try {
      check(sha(row.body) === row.checksum);
      const state = realJsonParse(row.body);
      check(typeof state.enabled === "boolean" && Array.isArray(state.disabled));
      const pkg = await parseRow(row, state, null);
      records.set(row.id, { state, pkg });
    } catch (e) {
      broken.push(row.id);
    }
  }
  return { records, broken };
}

async function buildMetaTable(db) {
  const rows = db.prepare("SELECT * FROM bunny_mobile_plugins_v1").all();
  const meta = new Map();
  for (const row of rows) {
    const state = realJsonParse(row.body);
    await parseRow(row, state, meta);
  }
  db.exec("CREATE TABLE IF NOT EXISTS proto_plugin_meta_v1(id TEXT PRIMARY KEY,row_checksum TEXT NOT NULL,meta_checksum TEXT NOT NULL,meta_json TEXT NOT NULL)");
  const insert = db.prepare("INSERT OR REPLACE INTO proto_plugin_meta_v1 VALUES(?,?,?,?)");
  for (const [id, m] of meta) insert.run(id, m.row_checksum, sha(m.meta_json), m.meta_json);
  return meta.size;
}

async function scanFast(db) {
  const rows = db.prepare("SELECT * FROM bunny_mobile_plugins_v1").all();
  let metaStmt;
  try { metaStmt = db.prepare("SELECT row_checksum,meta_checksum,meta_json FROM proto_plugin_meta_v1 WHERE id=?"); } catch { metaStmt = null; }
  const records = new Map();
  const broken = [];
  const fallbacks = [];
  for (const row of rows) {
    try {
      // Full row integrity check is preserved (same as product startup).
      check(sha(row.body) === row.checksum);
      const state = realJsonParse(row.body);
      check(typeof state.enabled === "boolean" && Array.isArray(state.disabled));
      let pkg = null;
      const metaRow = metaStmt?.get(row.id);
      if (metaRow && metaRow.row_checksum === row.checksum && (state.kind === "local" || state.kind === "market")) {
        try {
          // Cached metadata integrity check; anything suspicious falls back to full parse.
          check(sha(metaRow.meta_json) === metaRow.meta_checksum, "META_CHECKSUM");
          const meta = realJsonParse(metaRow.meta_json);
          const bytes = decode(state.bytes); // retain base64/size validation
          check(meta.v === 1 && !meta.hasServers && meta.skillCount === meta.skills.length, "META_SHAPE");
          check(meta.bytes_sha256 === sha(bytes), "META_BYTES");
          check(validName(meta.info.name) && semver.valid(meta.info.version), "INCOMPATIBLE");
          check(meta.skills.every((s) => s.name.split(":").length === 2 && s.name.split(":").every(validName)), "INVALID_SKILL");
          check(new Set(meta.skills.map((s) => s.name)).size === meta.skills.length && meta.skills.length <= 64, "SKILL_CONFLICT");
          pkg = materializePkg(meta);
          check(idFor(state.kind, pkg, state.scope) === row.id, "INCONSISTENT");
        } catch {
          pkg = null;
        }
      }
      if (!pkg) {
        // Fallback uses the unchanged full validation path (and can refresh metadata later).
        pkg = await parseRow(row, state, null);
        fallbacks.push(row.id);
      }
      records.set(row.id, { state, pkg });
    } catch (e) {
      broken.push(row.id);
    }
  }
  return { records, broken, fallbacks };
}

function serializeRecords(result) {
  return realJsonStringify(
    [...result.records.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, { pkg }]) => ({
      id,
      info: pkg.info,
      skills: pkg.skills.map((s) => ({
        name: s.name, description: s.description, files: [...s.files], runnable: s.runnable, body: s.read(),
      })),
    })),
  );
}

async function runStartupPrototype(n) {
  const dbPath = path.join(tmpDir, "proto-startup-" + n + ".sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  const prepStart = process.hrtime.bigint();
  await prepareFixture(dbPath, n);
  const prepareMs = ms(prepStart);
  let db = new DatabaseSync(dbPath);
  let metaBuildMs;
  let metaCount;
  {
    const t = process.hrtime.bigint();
    metaCount = await buildMetaTable(db);
    metaBuildMs = ms(t);
  }
  db.close();

  const baselineRuns = [];
  const fastRuns = [];
  // warm-up each path once then 5 measured runs (mirrors product coldInit first+5)
  {
    const warmDb = new DatabaseSync(dbPath);
    await scanFull(warmDb);
    warmDb.close();
  }
  for (let i = 0; i < 5; i++) {
    db = new DatabaseSync(dbPath);
    takeCounters();
    const t = process.hrtime.bigint();
    const out = await scanFull(db);
    baselineRuns.push({ ms: ms(t), counters: takeCounters(), records: out.records.size, broken: out.broken.length });
    db.close();
  }
  {
    const warmDb = new DatabaseSync(dbPath);
    await scanFast(warmDb);
    warmDb.close();
  }
  for (let i = 0; i < 5; i++) {
    db = new DatabaseSync(dbPath);
    takeCounters();
    const t = process.hrtime.bigint();
    const out = await scanFast(db);
    fastRuns.push({
      ms: ms(t), counters: takeCounters(), records: out.records.size,
      broken: out.broken.length, fallbacks: out.fallbacks.length,
    });
    db.close();
  }
  // Equivalence check (full body read included).
  db = new DatabaseSync(dbPath);
  const full = await scanFull(db);
  const fast = await scanFast(db);
  const equivalent = serializeRecords(full) === serializeRecords(fast);
  const itemSample = far(fast);
  function far(r) {
    const first = [...r.records.values()][0];
    const s = first?.pkg.skills?.[0];
    return {
      packageNames: [...r.records.values()].map((v) => v.pkg.info.name).sort(),
      firstSkillReadLength: s ? s.read().length : 0,
      firstSkillExpandDocuments: s?.expand?.()?.documents == null ? null : 'present',
    };
  }
  db.close();

  // Integrity checks: corrupt row checksum must be reported broken by fast path;
  // corrupt metadata checksum/bytes hash must fall back to full validation and stay correct.
  const integrity = {};
  const copy = path.join(tmpDir, "proto-integrity-" + n + ".sqlite");
  fs.copyFileSync(dbPath, copy);
  let idb = new DatabaseSync(copy);
  const one = idb.prepare("SELECT id, body FROM bunny_mobile_plugins_v1 WHERE id='plugin:sample0'").get();
  if (one) {
    const tampered = one.body.replace('"enabled":true', '"enabled":false').replace('"enabled":false', '"enabled":true');
    // Force a byte change without updating checksum:
    const bodyObj = JSON.parse(one.body);
    bodyObj.enabled = !bodyObj.enabled;
    idb.prepare("UPDATE bunny_mobile_plugins_v1 SET body=? WHERE id=?").run(JSON.stringify(bodyObj), one.id);
  }
  const tamperedScan = await scanFast(idb);
  integrity.rowChecksumTamperBroken = tamperedScan.broken.includes("plugin:sample0");
  integrity.rowChecksumTamperDidNotLoad = !tamperedScan.records.has("plugin:sample0");
  idb.close();

  fs.copyFileSync(dbPath, copy);
  idb = new DatabaseSync(copy);
  const meta0 = idb.prepare("SELECT meta_json FROM proto_plugin_meta_v1 WHERE id='plugin:sample0'").get();
  if (meta0) {
    const m = JSON.parse(meta0.meta_json);
    m.skills[0].name = "tampered:name";
    idb.prepare("UPDATE proto_plugin_meta_v1 SET meta_json=? WHERE id='plugin:sample0'").run(JSON.stringify(m));
  }
  const fallbackScan = await scanFast(idb);
  integrity.metaChecksumTamperFallback = fallbackScan.fallbacks.includes("plugin:sample0");
  integrity.metaTamperStillValid = fallbackScan.records.has("plugin:sample0") && fallbackScan.broken.length === 0;
  idb.close();

  fs.copyFileSync(dbPath, copy);
  idb = new DatabaseSync(copy);
  const meta1 = idb.prepare("SELECT meta_json FROM proto_plugin_meta_v1 WHERE id='plugin:sample0'").get();
  if (meta1) {
    const m = JSON.parse(meta1.meta_json);
    m.bytes_sha256 = "0".repeat(64);
    const txt = JSON.stringify(m);
    idb.prepare("UPDATE proto_plugin_meta_v1 SET meta_json=?, meta_checksum=? WHERE id='plugin:sample0'").run(txt, sha(txt));
  }
  const staleMetaScan = await scanFast(idb);
  integrity.staleBytesHashFallback = staleMetaScan.fallbacks.includes("plugin:sample0");
  integrity.staleMetaStillValid = staleMetaScan.records.has("plugin:sample0") && staleMetaScan.broken.length === 0;
  idb.close();

  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    fs.rmSync(dbPath + suffix, { force: true });
    fs.rmSync(copy + suffix, { force: true });
  }
  const avg = (runs, key) => runs.reduce((a, r) => a + (r.counters[key] || 0), 0) / runs.length;
  return {
    fixture: n, prepareMs, metaBuildMs, metaCount,
    baseline: {
      runs: baselineRuns, summary: summarize(baselineRuns.map((r) => r.ms)),
      avgCountersPerOpen: Object.fromEntries(Object.keys(counters).map((k) => [k, avg(baselineRuns, k)])),
      records: baselineRuns[0].records, broken: baselineRuns[0].broken,
    },
    fast: {
      runs: fastRuns, summary: summarize(fastRuns.map((r) => r.ms)),
      avgCountersPerOpen: Object.fromEntries(Object.keys(counters).map((k) => [k, avg(fastRuns, k)])),
      records: fastRuns[0].records, broken: fastRuns[0].broken, fallbacks: fastRuns[0].fallbacks,
    },
    equivalent, itemSample,
    speedupMedian: summarize(baselineRuns.map((r) => r.ms)).median / summarize(fastRuns.map((r) => r.ms)).median,
    integrity,
  };
}

// ---------------- 2) Repeated directory projection prototype ----------------
function cachedStore(m) {
  const catalogCache = new Map();
  const resolveCache = new Map();
  let invalidations = 0;
  const invalidate = () => { invalidations++; catalogCache.clear(); resolveCache.clear(); };
  return new Proxy(m, {
    get(t, p) {
      if (p === "__invalidations") return invalidations;
      if (p === "request") {
        return (a, opts) => {
          const op = a?.op;
          const mutating = !["list", "skills", "versions", "view", "marketPage"].includes(op);
          const pr = t.request(a, opts);
          if (mutating) pr.then(invalidate, () => invalidate());
          return pr;
        };
      }
      if (p === "composerCatalog") {
        return (role, binding = "") => {
          const key = role + "\u0000" + binding;
          let rows = catalogCache.get(key);
          if (!rows) {
            rows = t.composerCatalog(role, binding);
            catalogCache.set(key, rows);
          }
          return rows.map((x) => ({ ...x }));
        };
      }
      if (p === "resolveSelections") {
        return (role, selections = [], binding = "") => {
          const key = role + "\u0000" + binding + "\u0000" + realJsonStringify(selections);
          let rows = resolveCache.get(key);
          if (!rows) {
            rows = t.resolveSelections(role, selections, binding);
            resolveCache.set(key, rows);
          }
          return rows.map((x) => ({ ...x }));
        };
      }
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

async function runCatalogPrototype() {
  const dbPath = path.join(tmpDir, "proto-catalog-1000.sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  await prepareFixture(dbPath, 1000);
  const db = new DatabaseSync(dbPath);
  const m = await mobilePlugins(db);
  const baselineFirst = m.composerCatalog("assistant");
  const baselineSel = baselineFirst.find((x) => x.kind === "skill");
  const selection = baselineSel ? [{ kind: baselineSel.kind, id: baselineSel.id, name: baselineSel.name, revision: baselineSel.revision }] : [];
  // warmups
  m.composerCatalog("assistant");
  if (selection.length) m.resolveSelections("assistant", selection);

  takeCounters();
  const baseCat = [];
  for (let i = 0; i < 500; i++) {
    const t = process.hrtime.bigint();
    m.composerCatalog("assistant");
    baseCat.push(ms(t));
  }
  const baseCatCounters = takeCounters();
  takeCounters();
  const baseRes = [];
  for (let i = 0; i < 500; i++) {
    const t = process.hrtime.bigint();
    m.resolveSelections("assistant", selection);
    baseRes.push(ms(t));
  }
  const baseResCounters = takeCounters();

  const wrapped = cachedStore(m);
  // warmup cached path
  wrapped.composerCatalog("assistant");
  if (selection.length) wrapped.resolveSelections("assistant", selection);
  takeCounters();
  const cachedCat = [];
  for (let i = 0; i < 500; i++) {
    const t = process.hrtime.bigint();
    wrapped.composerCatalog("assistant");
    cachedCat.push(ms(t));
  }
  const cachedCatCounters = takeCounters();
  takeCounters();
  const cachedRes = [];
  for (let i = 0; i < 500; i++) {
    const t = process.hrtime.bigint();
    wrapped.resolveSelections("assistant", selection);
    cachedRes.push(ms(t));
  }
  const cachedResCounters = takeCounters();

  // Output equivalence and invalidation on a real mutation.
  const eqCat = realJsonStringify(wrapped.composerCatalog("assistant")) === realJsonStringify(m.composerCatalog("assistant"));
  const eqSel = selection.length === 0 ||
    realJsonStringify(wrapped.resolveSelections("assistant", selection)) === realJsonStringify(m.resolveSelections("assistant", selection));
  let invalidation = {};
  if (selection.length) {
    const id = selection[0].id;
    await wrapped.request({ op: "enable", id, name: selection[0].name, enabled: false });
    const afterDisableCached = wrapped.composerCatalog("assistant");
    const afterDisableBase = m.composerCatalog("assistant");
    invalidation.cachedMatchesAfterDisable = realJsonStringify(afterDisableCached) === realJsonStringify(afterDisableBase);
    invalidation.selectionRemovedAfterDisable = !afterDisableBase.some((x) => x.kind === "skill" && x.name === selection[0].name);
    try {
      wrapped.resolveSelections("assistant", selection);
      invalidation.staleSelectionError = null;
    } catch (e) {
      invalidation.staleSelectionError = String(e.message || e);
    }
    await wrapped.request({ op: "enable", id, name: selection[0].name, enabled: true });
    invalidation.cachedMatchesAfterReenable = realJsonStringify(wrapped.composerCatalog("assistant")) === realJsonStringify(m.composerCatalog("assistant"));
  }
  let invalidFormat;
  try { wrapped.resolveSelections("assistant", [{ kind: "skill", id: "x", revision: "r" }]); } catch (e) { invalidFormat = String(e.message || e); }
  const result = {
    fixture: 1000,
    catalogItems: baselineFirst.length,
    baseline: {
      composer500: { summary: summarize(baseCat), counters: baseCatCounters },
      resolve500: { summary: summarize(baseRes), counters: baseResCounters },
    },
    cachedPrototype: {
      composer500: { summary: summarize(cachedCat), counters: cachedCatCounters },
      resolve500: { summary: summarize(cachedRes), counters: cachedResCounters },
      invalidations: wrapped.__invalidations,
    },
    equivalence: { catalog: eqCat, resolve: eqSel },
    invalidation,
    invalidFormatError: invalidFormat,
    speedupCatalogMedian: summarize(baseCat).median / Math.max(summarize(cachedCat).median, 0.000001),
  };
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  return result;
}

// ---------------- 3) Market cache write prototype ----------------
function instrumentDb(db) {
  const ops = { prepare: 0, exec: 0, get: 0, all: 0, run: 0 };
  const wrapStmt = (stmt) => new Proxy(stmt, {
    get(t, p) {
      if (p === "get" || p === "all" || p === "run") return (...a) => { ops[p]++; return t[p](...a); };
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const proxy = new Proxy(db, {
    get(t, p) {
      if (p === "prepare") return (...a) => { ops.prepare++; return wrapStmt(t.prepare(...a)); };
      if (p === "exec") return (...a) => { ops.exec++; return t.exec(...a); };
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { proxy, ops, reset() { for (const k of Object.keys(ops)) ops[k] = 0; } };
}

function pageFor(seed, hasMore = true, next = "p1") {
  const start = (seed * 17) % 1000;
  return {
    plugins: Array.from({ length: 50 }, (_, i) => {
      const k = start + i;
      return {
        name: "proto" + k, version: "1.0.0", display_name: "Proto " + k,
        author: "Test", description: "Synthetic cache entry " + k, capabilities: { skill_count: 1 },
      };
    }),
    has_more: hasMore,
    next_cursor: hasMore ? next : "",
  };
}

function rowsOf(db) {
  return db.prepare("SELECT cursor,body,updated FROM bunny_market_public_v1 ORDER BY cursor").all();
}

function prepareSeed(dbPath) {
  const db = new DatabaseSync(dbPath);
  const cache = marketCache(db);
  cache({ cursor: "", page: pageFor(0, true, "p1") });
  for (let i = 1; i < 20; i++) {
    cache({ cursor: "p" + i, page: pageFor(i, i < 19, i < 19 ? "p" + (i + 1) : "") });
  }
  const rows = rowsOf(db);
  db.close();
  return rows.length;
}

function runCacheWrite(implName, makeCache, seedPath, scenario) {
  const dbPath = path.join(tmpDir, "proto-cache-" + implName + "-" + scenario + ".sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  fs.copyFileSync(seedPath, dbPath);
  const raw = new DatabaseSync(dbPath);
  const inst = instrumentDb(raw);
  const cache = makeCache(inst.proxy);
  const initOps = { ...inst.ops };
  inst.reset();
  const samples = [];
  const errors = [];
  const errorChecks = {};
  const beforeErrors = rowsOf(raw);
  try { cache({ cursor: "x".repeat(2049), page: pageFor(0) }); } catch (e) { errorChecks.invalidCursor = String(e.message || e); }
  try { cache({ cursor: "", page: { plugins: Array.from({ length: 51 }, (_, i) => ({ name: "x" + i, version: "1.0.0" })), has_more: false, next_cursor: "" } }); } catch (e) { errorChecks.page51 = String(e.message || e); }
  try { cache({ cursor: "p1", page: pageFor(1, true, "p1") }); } catch (e) { errorChecks.selfCursor = String(e.message || e); }
  errorChecks.rowsUnchangedAfterErrors = realJsonStringify(beforeErrors) === realJsonStringify(rowsOf(raw));
  inst.reset();
  const now = Date.now();
  const startedAt = process.hrtime.bigint();
  let extra;
  if (scenario === "freshHead") {
    for (let i = 0; i < 200; i++) {
      const t = process.hrtime.bigint();
      cache({ cursor: "", page: pageFor(i, true, "p1") });
      samples.push(ms(t));
    }
    extra = {
      rows: rowsOf(raw).length,
      oldCursorRead: realJsonStringify(cache({ cursor: "p1" })) === "{}",
    };
  } else {
    for (let i = 0; i < 200; i++) {
      const c = (i % 19) + 1;
      const t = process.hrtime.bigint();
      cache({ cursor: "p" + c, page: pageFor(i, true, "p" + ((c % 19) + 1)) });
      samples.push(ms(t));
    }
    const rows = rowsOf(raw);
    extra = {
      rows: rows.length,
      nonHead: rows.filter((r) => r.cursor !== "").length,
      readHit: cache({ cursor: "p1" })?.page?.plugins?.length ?? 0,
    };
  }
  const totalMs = ms(startedAt);
  const finalRows = rowsOf(raw);
  const ops = { ...inst.ops };
  // Restore clock if scenario temporarily needed deterministic time; rows carry Date.now values only.
  raw.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  return {
    impl: implName, scenario,
    summary: summarize(samples), totalMs,
    ops, initOps, errorChecks, extra,
    finalRowsDigest: sha(realJsonStringify(finalRows.map((r) => [r.cursor, r.body]))),
    finalRowCount: finalRows.length,
    finalNonHead: finalRows.filter((r) => r.cursor !== "").length,
    sampleFirstRead: finalRows.find((r) => r.cursor === "") ? realJsonStringify(JSON.parse(finalRows.find((r) => r.cursor === "").body).plugins.slice(0, 1)) : null,
  };
}

async function runMarketCachePrototype() {
  const seedPath = path.join(tmpDir, "proto-cache-seed.sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(seedPath + suffix, { force: true });
  const seedCount = prepareSeed(seedPath);
  const out = { seedCount, scenarios: {} };
  const realNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    for (const scenario of ["freshHead", "pageChain"]) {
      const baseline = runCacheWrite("baseline", marketCache, seedPath, scenario);
      const fast = runCacheWrite("fast", fastMarketCache, seedPath, scenario);
      out.scenarios[scenario] = {
        baseline, fast,
        equivalentFinalState: baseline.finalRowsDigest === fast.finalRowsDigest &&
          baseline.finalRowCount === fast.finalRowCount && baseline.finalNonHead === fast.finalNonHead,
        speedupMedian: baseline.summary.median / Math.max(fast.summary.median, 0.000001),
      };
    }
  } finally {
    Date.now = realNow;
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(seedPath + suffix, { force: true });
  return out;
}

// ---------------- run all ----------------
const startedAt = new Date().toISOString();
const result = {
  meta: {
    variant: "v11-prototype-node",
    startedAt,
    node: process.version, platform: process.platform, arch: process.arch,
    cpu: os.cpus()[0]?.model, cores: os.cpus().length,
    generatedSha256: sha(fs.readFileSync(path.join(pluginsDir, "mobile.generated.mjs"))),
    networkAttempts: netAttempts,
    noiseBefore: sysLoad(),
  },
  startup: {},
  catalogProjection: undefined,
  marketCacheWrite: undefined,
  errors: [],
};
for (const n of [10, 100, 1000]) {
  try {
    result.startup[n] = await runStartupPrototype(n);
    process.stdout.write("startup prototype " + n + " done\n");
  } catch (e) {
    result.errors.push("startup " + n + ": " + (e.stack || e));
  }
}
try {
  result.catalogProjection = await runCatalogPrototype();
  process.stdout.write("catalog prototype done\n");
} catch (e) {
  result.errors.push("catalog: " + (e.stack || e));
}
try {
  result.marketCacheWrite = await runMarketCachePrototype();
  process.stdout.write("market cache prototype done\n");
} catch (e) {
  result.errors.push("marketCache: " + (e.stack || e));
}
result.meta.finishedAt = new Date().toISOString();
result.meta.noiseAfter = sysLoad();
result.meta.networkAttempts = netAttempts;
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  outFile,
  errors: result.errors,
  startup: Object.fromEntries(Object.entries(result.startup).map(([n, s]) => [n, {
    baseMedian: s.baseline.summary.median, fastMedian: s.fast.summary.median, speedup: s.speedupMedian,
    equivalent: s.equivalent, integrity: s.integrity,
  }])),
  catalog: result.catalogProjection && {
    baseMedian: result.catalogProjection.baseline.composer500.summary.median,
    cachedMedian: result.catalogProjection.cachedPrototype.composer500.summary.median,
    baseResolveMedian: result.catalogProjection.baseline.resolve500.summary.median,
    cachedResolveMedian: result.catalogProjection.cachedPrototype.resolve500.summary.median,
    equivalence: result.catalogProjection.equivalence,
    invalidation: result.catalogProjection.invalidation,
  },
  marketCache: result.marketCacheWrite && Object.fromEntries(Object.entries(result.marketCacheWrite.scenarios).map(([k, v]) => [k, {
    baseMedian: v.baseline.summary.median, fastMedian: v.fast.summary.median,
    speedup: v.speedupMedian, equivalent: v.equivalentFinalState,
    baseOps: v.baseline.ops, fastOps: v.fast.ops,
  }])),
}, null, 2));
process.exit(result.errors.length ? 1 : 0);
