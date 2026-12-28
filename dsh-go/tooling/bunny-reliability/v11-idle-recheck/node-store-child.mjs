// SPDX-License-Identifier: AGPL-3.0-only
// Independent child-process measurement of the bundled mobile plugin store.
// Synthetic SQLite data only. No network, credentials, models or user files.
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { FIXTURES, catalogPage, prepareFixture } from "./node-fixtures.mjs";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const mode = arg("mode");
const n = Number(arg("fixture"));
const dbPath = arg("db");
const cycleCount = Number(arg("count") || 30);

const modUrl = new URL("../../bunny-plugins/mobile.generated.mjs", import.meta.url).href;
const OUT = (value) => process.stdout.write("V11NODE " + JSON.stringify(value) + "\n");
const ms = (start) => Number(process.hrtime.bigint() - start) / 1e6;

// ---- network attempts are counted and blocked; nothing is sent ----
const counters = {
  fetch: 0, httpRequest: 0, httpsRequest: 0, netConnect: 0,
  inflateRawSync: 0, deflateRawSync: 0, createHash: 0, jsonParse: 0, jsonStringify: 0,
};
const blocked = (name) => (..._a) => { counters[name]++; throw Error("V11_NETWORK_BLOCKED:" + name); };
globalThis.fetch = blocked("fetch");
const realHttpRequest = http.request, realHttpsRequest = https.request, realNetConnect = net.connect;
http.request = blocked("httpRequest");
https.request = blocked("httpsRequest");
net.connect = blocked("netConnect");
const realInflate = zlib.inflateRawSync, realDeflate = zlib.deflateRawSync;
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

function wrapDb(db) {
  const ops = { prepare: 0, exec: 0, get: 0, all: 0, run: 0 };
  const wrapStmt = (stmt) => new Proxy(stmt, {
    get(t, p) {
      if (p === "get" || p === "all" || p === "run") {
        return (...a) => { ops[p]++; return t[p](...a); };
      }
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
  return {
    proxy,
    ops,
    reset() { for (const k of Object.keys(ops)) ops[k] = 0; },
    snapshot() { return { ...ops }; },
  };
}

function osSnapshot() {
  const cmd = "$p=Get-Process -Id " + process.pid + "; $l=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; [pscustomobject]@{cpu=$p.CPU;rss=$p.WorkingSet64;priv=$p.PrivateMemorySize64;handles=$p.HandleCount;sysLoad=$l}|ConvertTo-Json -Compress";
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", timeout: 20000 }).trim();
    return JSON.parse(out);
  } catch (e) {
    return { error: String(e.message || e) };
  }
}
function procStats() {
  const mem = process.memoryUsage();
  return { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, arrayBuffers: mem.arrayBuffers };
}
function cpuNow() { return process.cpuUsage(); }
function cpuDelta(a, b) {
  const d = process.cpuUsage(a);
  return { userUs: d.user, systemUs: d.system, totalMs: Number(d.user + d.system) / 1000 };
}

async function load() {
  const t = process.hrtime.bigint();
  const mod = await import(modUrl);
  return { mod, importMs: ms(t) };
}

async function openStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  const t = process.hrtime.bigint();
  const m = await mod.mobilePlugins(db);
  return { db, m, initMs: ms(t) };
}

let mod;
const entries = (k) => Array.from({ length: k }, (_, j) => ({ name: "cat" + j, version: "1.0.0" }));

function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q) => s[Math.min(s.length - 1, Math.round(q * (s.length - 1)))];
  return { n: s.length, median: pick(0.5), p95: pick(0.95), max: s[s.length - 1], min: s[0], total: s.reduce((a, b) => a + b, 0) };
}

if (mode === "prepare") {
  const { importMs } = await load();
  const started = process.hrtime.bigint();
  const info = await prepareFixture(dbPath, n);
  OUT({ mode, fixture: n, importMs, prepareMs: ms(started), ...info });
  process.exit(0);
}

if (mode === "composer") {
  const loaded = await load();
  mod = loaded.mod;
  const spec = FIXTURES[n];
  const db = new DatabaseSync(dbPath);
  const wrapped = wrapDb(db);
  const initStart = process.hrtime.bigint();
  const m = await mod.mobilePlugins(wrapped.proxy);
  const initMs = ms(initStart);
  const initDbOps = wrapped.snapshot();
  wrapped.reset();
  takeCounters();

  const catalog0 = m.composerCatalog("assistant");
  const skillRows = catalog0.filter((x) => x.kind === "skill");
  const pluginRows = catalog0.filter((x) => x.kind === "plugin");
  const selection = skillRows.length ? [{
    kind: skillRows[0].kind, id: skillRows[0].id, name: skillRows[0].name, revision: skillRows[0].revision,
  }] : [];
  if (selection.length) m.resolveSelections("assistant", selection);
  const warmup = { catalogItems: catalog0.length, skillRows: skillRows.length, pluginRows: pluginRows.length };
  wrapped.reset();
  const warmupCounters = takeCounters();

  // 500 directory projections (the picker validates/catalog-reads per open/send).
  const catalogSamples = [];
  for (let i = 0; i < 500; i++) {
    const t = process.hrtime.bigint();
    const rows = m.composerCatalog("assistant");
    catalogSamples.push(ms(t));
    if (i === 0) warmup.returnedItems = rows.length;
  }
  const catalogCounters = takeCounters();
  const catalogDbOps = wrapped.snapshot();
  wrapped.reset();

  // 500 selection resolutions. resolveSelections re-projects composerCatalog internally.
  const resolveSamples = [];
  if (selection.length) {
    for (let i = 0; i < 500; i++) {
      const t = process.hrtime.bigint();
      const resolved = m.resolveSelections("assistant", selection);
      resolveSamples.push(ms(t));
      if (i === 0) warmup.resolved = resolved.length;
    }
  }
  const resolveCounters = takeCounters();
  const resolveDbOps = wrapped.snapshot();
  wrapped.reset();

  // Correctness guards preserved in the store: stale revision and malformed shape.
  let staleError, invalidSelectionError, emptySelection;
  if (selection.length) {
    try { m.resolveSelections("assistant", [{ ...selection[0], revision: "stale-revision" }]); } catch (e) { staleError = String(e.message || e); }
    try { m.resolveSelections("assistant", [{ kind: "skill", id: selection[0].id, revision: selection[0].revision }]); } catch (e) { invalidSelectionError = String(e.message || e); }
  }
  emptySelection = m.resolveSelections("assistant", []);
  const dbRowCount = db.prepare("SELECT count(*) AS c FROM bunny_mobile_plugins_v1").get().c;
  const result = {
    mode, fixture: n, packages: spec.packages, skills: spec.packages * spec.perPackage,
    importMs: loaded.importMs, initMs, initDbOps,
    warmup, warmupCounters,
    dbRowCount,
    catalog: {
      iterations: 500,
      summary: summarize(catalogSamples),
      samples: catalogSamples,
      counters: catalogCounters,
      dbOps: catalogDbOps,
    },
    resolve: {
      iterations: resolveSamples.length,
      summary: summarize(resolveSamples),
      samples: resolveSamples,
      counters: resolveCounters,
      dbOps: resolveDbOps,
    },
    staleError, invalidSelectionError, emptySelection,
  };
  db.close();
  OUT(result);
  process.exit(0);
}

const loaded = await load();
mod = loaded.mod;
const spec = FIXTURES[n];

if (mode === "measure") {
  const samples = {};
  const counts = {};
  const opCounters = {};
  const timed = async (label, fn, keep = true) => {
    const t = process.hrtime.bigint();
    const r = await fn();
    const d = ms(t);
    if (keep) (samples[label] ??= []).push(d);
    opCounters[label] = takeCounters();
    return r;
  };
  const first = await openStore(dbPath);
  const firstInitMs = first.initMs;
  const repeatInitMs = [];
  for (let i = 0; i < 5; i++) {
    const o = await openStore(dbPath);
    repeatInitMs.push(o.initMs);
    o.db.close();
  }
  const m = first.m;
  const req = (a) => m.request(a);

  const promptOf = (session) => { const turn = m.turn(session); return turn ? turn.prompt : ""; };
  let r = await timed("first_list", () => req({ op: "list" }));
  counts.list_items = r.items.length;
  r = await timed("first_skills", () => req({ op: "skills" }));
  counts.skills_items = r.items.length;
  r = await timed("first_versions", () => req({ op: "versions", entries: entries(n) }));
  counts.versions_items = r.items.length;
  r = await timed("first_prompt", async () => promptOf("first"));
  counts.prompt_chars = r.length;

  // warmup
  for (let i = 0; i < 2; i++) {
    await req({ op: "list" });
    await req({ op: "skills" });
    await req({ op: "versions", entries: entries(n) });
    promptOf("warm" + i);
    await req({ op: "marketPage", cursor: "" });
  }
  takeCounters();
  for (let i = 0; i < 7; i++) await timed("list", () => req({ op: "list" }));
  for (let i = 0; i < 7; i++) await timed("skills", () => req({ op: "skills" }));
  for (let i = 0; i < 7; i++) await timed("versions", async () => (await req({ op: "versions", entries: entries(n) })).items.length);
  for (let i = 0; i < 7; i++) await timed("turn_prompt", async () => promptOf("steady" + i));
  for (let i = 0; i < 7; i++) await timed("market_read", async () => (await req({ op: "marketPage", cursor: "" })).page ? "hit" : "miss");
  if (n > 0) {
    await timed("first_view", () => req({ op: "view", id: "plugin:sample0", name: "sample0:item0" }));
    for (let i = 0; i < 7; i++) await timed("view", () => req({ op: "view", id: "plugin:sample0", name: "sample0:item0" }));
  }
  for (let i = 0; i < 5; i++) {
    await timed("market_write", () => req({ op: "marketPage", cursor: "", page: catalogPage(0, Math.max(1, Math.min(50, n)), false, "") }));
  }
  const result = {
    mode, fixture: n, packages: spec.packages, skills: spec.packages * spec.perPackage,
    importMs: loaded.importMs,
    coldInit: { first: firstInitMs, repeats: repeatInitMs, summary: summarize([firstInitMs, ...repeatInitMs]) },
    first: Object.fromEntries(Object.entries(samples).filter(([k]) => k.startsWith("first_")).map(([k, v]) => [k, v[0]])),
    steady: Object.fromEntries(Object.entries(samples).filter(([k]) => !k.startsWith("first_")).map(([k, v]) => [k, v])),
    steadySummary: Object.fromEntries(Object.entries(samples).filter(([k]) => !k.startsWith("first_")).map(([k, v]) => [k, summarize(v)])),
    counts, opCounters,
    end: { ...procStats(), activeResources: process.getActiveResourcesInfo(), os: osSnapshot() },
  };
  first.db.close();
  OUT(result);
  process.exit(0);
}

if (mode === "idle") {
  const rawDb = new DatabaseSync(dbPath);
  const wrapped = wrapDb(rawDb);
  const m = await mod.mobilePlugins(wrapped.proxy);
  const req = (a) => m.request(a);
  await req({ op: "list" });
  await req({ op: "skills" });
  await req({ op: "versions", entries: entries(n) });
  { const turn = m.turn("idle"); if (turn) turn.prompt; }
  m.composerCatalog("assistant");
  wrapped.reset();

  let requests = 0; const ops = {};
  const origRequest = m.request.bind(m);
  m.request = (a, ...rest) => { requests++; ops[a.op] = (ops[a.op] || 0) + 1; return origRequest(a, ...rest); };
  takeCounters();

  // product timers created while idle are counted; harness uses saved originals
  const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval;
  const realSetImmediate = globalThis.setImmediate, realClearImmediate = globalThis.clearImmediate;
  const timers = { created: 0, cleared: 0, active: 0, intervals: 0, immediates: 0 };
  const activeIds = new Set(); let tid = 0;
  const wrap = (kind) => (...a) => {
    timers.created++; if (kind === "interval") timers.intervals++;
    const id = ++tid; activeIds.add(id); timers.active = activeIds.size;
    const cb = a[0];
    const wrappedCb = typeof cb === "function" ? (...x) => { if (kind !== "interval") { activeIds.delete(id); timers.active = activeIds.size; } cb(...x); } : cb;
    a[0] = wrappedCb;
    return kind === "interval" ? realSetInterval(...a) : realSetTimeout(...a);
  };
  globalThis.setTimeout = wrap("timeout");
  globalThis.setInterval = wrap("interval");
  globalThis.setImmediate = (...a) => { timers.created++; timers.immediates++; return realSetImmediate(...a); };

  // OS/process snapshots happen outside the CPU and counter window so that
  // harness work (PowerShell, JSON.parse) is not attributed to the store.
  const startOs = osSnapshot();
  takeCounters();
  const c0 = cpuNow();
  const start = { ...procStats(), cpu: c0, activeResources: process.getActiveResourcesInfo(), os: startOs, at: Date.now() };
  let mid;
  await new Promise((resolve) => realSetTimeout(() => {
    mid = { ...procStats(), cpu: cpuNow(), activeResources: process.getActiveResourcesInfo(), at: Date.now() };
    realSetTimeout(resolve, 30000);
  }, 30000));
  const elapsedMs = Date.now() - start.at;
  const cEnd = cpuNow();
  const cpu = cpuDelta(c0, cEnd);
  const countersDuringIdle = takeCounters();
  const dbOpsDuringIdle = wrapped.snapshot();
  const endMem = { ...procStats(), activeResources: process.getActiveResourcesInfo(), at: Date.now() };
  const endOs = osSnapshot();
  globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout;
  globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval;
  globalThis.setImmediate = realSetImmediate; globalThis.clearImmediate = realClearImmediate;

  OUT({
    mode, fixture: n, elapsedMs,
    cpu, start, mid, end: { ...endMem, os: endOs },
    rssDelta: endMem.rss - start.rss,
    handlesDelta: (endOs.handles ?? 0) - (startOs.handles ?? 0),
    requestsDuringIdle: requests, ops,
    dbOpsDuringIdle,
    countersDuringIdle,
    timers,
    harnessNote: "countersDuringIdle.jsonParse and jsonStringify may include harness osSnapshot serialization; product requests/ops/timers are tracked separately",
  });
  rawDb.close();
  process.exit(0);
}

if (mode === "cycles") {
  const first = await openStore(dbPath);
  const m = first.m;
  const req = (a) => m.request(a);
  await req({ op: "list" }); await req({ op: "skills" }); await req({ op: "versions", entries: entries(n) });
  { const turn = m.turn("warm"); if (turn) turn.prompt; }
  if (globalThis.gc) globalThis.gc();
  const base = { ...procStats(), activeResources: process.getActiveResourcesInfo(), os: osSnapshot() };
  takeCounters();
  const cycleMs = []; const checkpoints = []; const segments = [];
  const c0 = cpuNow();
  const segmentEvery = cycleCount >= 100 ? 20 : 10;
  for (let i = 0; i < cycleCount; i++) {
    const t = process.hrtime.bigint();
    await req({ op: "list" });
    await req({ op: "skills" });
    await req({ op: "versions", entries: entries(n) });
    const turn = m.turn("cycle" + i);
    const prompt = turn ? turn.prompt : "";
    m.clearSession("cycle" + i);
    cycleMs.push(ms(t));
    if (i === 0 || (i + 1) % segmentEvery === 0 || i === cycleCount - 1) {
      const mem = process.memoryUsage();
      checkpoints.push({ cycle: i + 1, rss: mem.rss, handles: osSnapshot().handles, promptChars: prompt.length });
      segments.push({ after: i + 1, rss: mem.rss, heapUsed: mem.heapUsed, handles: osSnapshot().handles });
    }
  }
  const cpu = cpuDelta(c0, cpuNow());
  if (globalThis.gc) globalThis.gc();
  const after = { ...procStats(), activeResources: process.getActiveResourcesInfo(), os: osSnapshot() };
  OUT({
    mode, fixture: n, cycles: cycleCount,
    cycleSummary: summarize(cycleMs), cycleMs,
    cpu, counters: takeCounters(), checkpoints, segments,
    start: base, end: after,
    rssDelta: after.rss - base.rss,
    handlesDelta: (after.os.handles ?? 0) - (base.os.handles ?? 0),
    gcRan: typeof globalThis.gc === "function",
  });
  first.db.close();
  process.exit(0);
}

if (mode === "limit") {
  const db = new DatabaseSync(":memory:");
  const m = await mod.mobilePlugins(db);
  const { packPlugin } = await import("./node-fixtures.mjs");
  let installed = 0, error;
  for (let i = 0; i < 132; i++) {
    try {
      await m.request({ op: "install", kind: "local", bytes: packPlugin(i, 1).toString("base64") });
      installed++;
    } catch (e) { error = String(e.message || e); break; }
  }
  let pageError;
  try {
    await m.request({ op: "marketPage", cursor: "", page: catalogPage(0, 51, false, "") });
  } catch (e) { pageError = String(e.message || e); }
  OUT({ mode, installedPluginsBeforeLimit: installed, error, page51Error: pageError });
  db.close();
  process.exit(0);
}

throw Error("unknown mode " + mode);
