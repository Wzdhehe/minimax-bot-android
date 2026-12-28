// SPDX-License-Identifier: AGPL-3.0-only
// Reads the raw result JSON files produced by the V11 recheck tools and writes
// results/summary.json (compact, report-ready numbers) and prints markdown tables.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.join(here, "results");
const v10Dir = path.join(here, "v10-baseline", "results");
const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null);
const r3 = (v) => (typeof v === "number" ? Number(v.toFixed(3)) : v);

function nodeSummary(doc) {
  if (!doc) return null;
  const out = { meta: doc.meta, fixtures: {}, limit: doc.limit, warnings: doc.warnings };
  for (const n of [0, 10, 100, 1000]) {
    const f = doc.fixtures?.[n];
    if (!f) continue;
    const m = f.measure?.result || {};
    const s = {
      prepareWallMs: f.prepare?.wallMs,
      measureWallMs: f.measure?.wallMs,
      measureNoise: f.measure?.noise,
      importMs: r3(m.importMs),
      coldInit: m.coldInit,
      first: m.first,
      steadySummary: m.steadySummary,
      counts: m.counts,
      opCounters: {
        first_list: m.opCounters?.first_list,
        first_skills: m.opCounters?.first_skills,
        first_versions: m.opCounters?.first_versions,
        first_prompt: m.opCounters?.first_prompt,
        list: m.opCounters?.list,
        skills: m.opCounters?.skills,
        market_read: m.opCounters?.market_read,
        market_write: m.opCounters?.market_write,
        view: m.opCounters?.view,
      },
      end: m.end,
    };
    if (f.cycles?.result) {
      const r = f.cycles.result;
      s.cycles30 = {
        cycles: r.cycles, cycleSummary: r.cycleSummary, cpu: r.cpu, counters: r.counters,
        segments: r.segments, checkpoints: r.checkpoints, rssDelta: r.rssDelta, handlesDelta: r.handlesDelta,
        gcRan: r.gcRan, start: r.start, end: r.end, wallMs: f.cycles.wallMs, noise: f.cycles.noise,
      };
    }
    if (f.cycles100?.result) {
      const r = f.cycles100.result;
      s.cycles100 = {
        cycles: r.cycles, cycleSummary: r.cycleSummary, cpu: r.cpu, counters: r.counters,
        segments: r.segments, checkpoints: r.checkpoints, rssDelta: r.rssDelta, handlesDelta: r.handlesDelta,
        gcRan: r.gcRan, start: r.start, end: r.end, wallMs: f.cycles100.wallMs, noise: f.cycles100.noise,
      };
    }
    if (f.composer?.result) {
      const r = f.composer.result;
      s.composer = {
        initMs: r.initMs, initDbOps: r.initDbOps, warmup: r.warmup, dbRowCount: r.dbRowCount,
        catalog: { iterations: r.catalog?.iterations, summary: r.catalog?.summary, counters: r.catalog?.counters, dbOps: r.catalog?.dbOps },
        resolve: { iterations: r.resolve?.iterations, summary: r.resolve?.summary, counters: r.resolve?.counters, dbOps: r.resolve?.dbOps },
        staleError: r.staleError, invalidSelectionError: r.invalidSelectionError,
        emptySelection: r.emptySelection, wallMs: f.composer.wallMs, noise: f.composer.noise,
      };
    }
    if (f.idle?.result) {
      const r = f.idle.result;
      s.idle = {
        elapsedMs: r.elapsedMs, cpuMs: r.cpu?.totalMs,
        startRss: r.start?.rss, endRss: r.end?.rss, rssDelta: r.rssDelta, handlesDelta: r.handlesDelta,
        requests: r.requestsDuringIdle, ops: r.ops, dbOps: r.dbOpsDuringIdle, counters: r.countersDuringIdle,
        timers: r.timers,
        startCpu: r.start?.cpu, endCpu: r.end?.cpu,
        startOs: r.start?.os, endOs: r.end?.os,
        wallMs: f.idle.wallMs, noise: f.idle.noise, harnessNote: r.harnessNote,
      };
    }
    out.fixtures[n] = s;
  }
  return out;
}

function slimFlutterResult(r) {
  if (!r) return null;
  const out = { env: r.env };
  const s = r.startup_first_open;
  if (s) {
    out.startupCache = {
      variant: s.variant, cold: s.cold,
      startupMs: s.startupSummary?.ms, firstOpenMs: s.firstOpenSummary?.ms,
      startupFrames: s.startupSummary?.frames, firstOpenFrames: s.firstOpenSummary?.frames,
      cards: s.cards, hostDeltaSamples: s.hostDeltaSamples,
      liveButtonVisible: s.liveButtonVisible, cacheHintVisible: s.cacheHintVisible,
    };
  }
  const l = r.startup_live_first_open;
  if (l) {
    out.startupLive = {
      variant: l.variant, cold: l.cold,
      startupMs: l.startupSummary?.ms, cacheMissMs: l.cacheMissOpenSummary?.ms,
      liveLoadMs: l.liveLoadSummary?.ms, totalMs: l.totalSummary?.ms,
      totalFrames: l.totalSummary?.frames, cards: l.cards,
      hostDeltaSamples: l.hostDeltaSamples, tappedLive: l.tappedLive,
    };
  }
  if (r.scroll) {
    out.scroll = {
      ms: r.scroll.summary?.ms, frames: r.scroll.summary?.frames,
      builds: r.scroll.summary?.builds, paints: r.scroll.summary?.paints,
      hostDeltaSamples: r.scroll.hostDeltaSamples, offsets: r.scroll.offsets,
    };
  }
  if (r.tabs) {
    out.tabs = {};
    for (const k of Object.keys(r.tabs)) {
      if (k === 'rounds') { out.tabs.rounds = r.tabs.rounds; continue; }
      const t = r.tabs[k];
      out.tabs[k] = { ms: t.ms, frames: t.frames, builds: t.builds, paints: t.paints, hostDeltas: t.hostDeltas };
    }
  }
  if (r.back_to_chat) {
    out.back = {
      enterMs: r.back_to_chat.enterSummary?.ms, exitMs: r.back_to_chat.exitSummary?.ms,
      postFrames: r.back_to_chat.postFrames, atChat: r.back_to_chat.atChat,
      hostDeltaSamples: r.back_to_chat.hostDeltaSamples,
    };
  }
  if (r.background_destroy) out.background = r.background_destroy;
  if (r.idle_60s_virtual) {
    const v = r.idle_60s_virtual;
    out.idleVirtual = {
      ms: v.ms, frames: v.frames, builds: v.builds, paints: v.paints,
      hostDelta: v.hostDelta, hasScheduledFrame: v.hasScheduledFrame,
      transientCallbacksBefore: v.transientCallbacksBefore, transientCallbacksAfter: v.transientCallbacksAfter,
      timers: v.timers, framesTotal: v.framesTotal, osBefore: v.osBefore, osAfter: v.osAfter,
    };
  }
  if (r.idle_60s_real) out.idleReal = r.idle_60s_real;
  if (r.idle_60s_destroy) out.idleDestroy = r.idle_60s_destroy;
  if (r.real_entry) out.realEntry = r.real_entry;
  if (r.enter_exit_30) {
    const e = r.enter_exit_30;
    out.enterExit30 = {
      variant: e.variant, localFirst: e.localFirst, liveReloadEachCycle: e.liveReloadEachCycle,
      cycleSummary: e.cycleSummary, rssStart: e.rssStart, rssCheckpoints: e.rssCheckpoints,
      rssAfter: e.rssAfter, rssDelta: e.rssDelta, osBefore: e.osBefore, osAfter: e.osAfter,
      cpuDeltaSec: e.cpuDeltaSec, handlesDelta: e.handlesDelta, idleAfterExit: e.idleAfterExit,
      totalHostOpsSample: e.perCycleOps?.[0], perCycleOpsCount: e.perCycleOps?.length,
      totalHostOps: e.totalHostOps,
    };
  }
  return out;
}

function flutterSummary(doc) {
  if (!doc) return null;
  const out = { meta: doc.meta, fixtures: {} };
  for (const key of Object.keys(doc.fixtures || {})) {
    const f = doc.fixtures[key];
    out.fixtures[key] = {
      ok: f.ok, exitCode: f.exitCode, wallMs: f.wallMs, realIdle: f.realIdle,
      noise: f.noise, note: f.note, rerunOf: f.rerunOf, stdoutTail: f.stdoutTail,
      result: slimFlutterResult(f.result),
    };
  }
  return out;
}

function composerSummary(doc) {
  if (!doc) return null;
  const r500 = doc.composer_500_reads || {};
  return {
    variant: doc.variant, env: doc.env, finishedAt: doc.finishedAt,
    composer_500_reads: {
      reads: r500.reads, summary: r500.summary, hostCalls: r500.hostCalls, guestOps: r500.guestOps,
      timers: r500.timers, frames: r500.frames, listItemsVisibleAtEnd: r500.listItemsVisibleAtEnd,
    },
    composer_30_cycles_and_background: doc.composer_30_cycles_and_background,
    bunnyhome_composer_flow: doc.bunnyhome_composer_flow,
    bunnyhome_background_restore: doc.bunnyhome_background_restore,
  };
}

const summary = {
  generatedAt: new Date().toISOString(),
  node: nodeSummary(readJson(path.join(resultsDir, "node-results.json"))),
  nodeV10: nodeSummary(readJson(path.join(v10Dir, "node-results.json"))),
  flutter: flutterSummary(readJson(path.join(resultsDir, "flutter-results.json"))),
  flutterV10: flutterSummary(readJson(path.join(v10Dir, "flutter-results.json"))),
  memory: readJson(path.join(resultsDir, "memory-results.json")),
  composer: composerSummary(readJson(path.join(resultsDir, "composer-results.json"))),
  prototypeNode: readJson(path.join(resultsDir, "prototype-node-results.json")),
  prototypeFlutter: readJson(path.join(resultsDir, "prototype-flutter-results.json")),
  rawFiles: fs.readdirSync(resultsDir).filter((f) => f.endsWith(".json")).sort(),
};
fs.writeFileSync(path.join(resultsDir, "summary.json"), JSON.stringify(summary, null, 2));
console.log("wrote summary.json; raw files:", summary.rawFiles.join(", "));

// --- compact tables for report drafting ---
const fmt = (v) => (v == null ? "-" : String(v));
const fnum = (v, d = 2) => (typeof v === "number" ? v.toFixed(d) : "-");
console.log("\nNODE V10 vs V11");
for (const n of [0, 10, 100, 1000]) {
  const a = summary.nodeV10?.fixtures[n], b = summary.node?.fixtures[n];
  if (!a && !b) continue;
  const row = (tag, x) => console.log(tag, n,
    "coldInit first/med", fnum(x.coldInit?.first), fnum(x.coldInit?.summary?.median),
    "import", fnum(x.importMs),
    "first_list", fnum(x.first?.first_list),
    "list med", fnum(x.steadySummary?.list?.median),
    "market_read med", fnum(x.steadySummary?.market_read?.median),
    "market_write med", fnum(x.steadySummary?.market_write?.median),
    "idle cpuMs", fmt(x.idle?.cpuMs), "rssD", fmt(x.idle?.rssDelta), "timer", fmt(x.idle?.timers?.created),
    "cyc30 med", fnum(x.cycles30?.cycleSummary?.median), "rssD30", fmt(x.cycles30?.rssDelta),
    "cyc100 med", fnum(x.cycles100?.cycleSummary?.median), "rssD100", fmt(x.cycles100?.rssDelta),
    "composer cat med", fnum(x.composer?.catalog?.summary?.median), "res med", fnum(x.composer?.resolve?.summary?.median));
  if (a) row("V10", a);
  if (b) row("V11", b);
}
