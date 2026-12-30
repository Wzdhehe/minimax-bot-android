// SPDX-License-Identifier: AGPL-3.0-only
// Summarize V12 market-render before/after raw results into results/summary.json.
// Read-only over raw JSON; no product code, device, network or credentials involved.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const res = path.join(here, "results");
const read = (rel) => JSON.parse(fs.readFileSync(path.join(res, rel), "utf8"));
const fixtures = ["normal", "1000"];
const BASE_COMMIT = "165bf1b2aa9be35ca5f83339a570745ded50fc7a";

const stat = (summary) => ({
  n: summary?.ms?.n,
  msMedian: summary?.ms?.median,
  msP95: summary?.ms?.p95,
  msMin: summary?.ms?.min,
  msMax: summary?.ms?.max,
  framesMedian: summary?.frames?.median,
  buildsMedian: summary?.builds?.median,
  paintsMedian: summary?.paints?.median,
});
const unique = (arr) => (Array.isArray(arr) ? [...new Set(arr)] : arr);

const bench = {};
for (const fx of fixtures) {
  const before = read("bench-before/bench-" + fx + ".json");
  const after = read("bench-after/bench-" + fx + ".json");
  const pickBench = (j) => ({
    env: { platform: j.env.platform, osVersion: j.env.osVersion, dartVersion: j.env.dartVersion, realIdle: j.env.realIdle, requestedViewport: j.env.requestedViewport },
    open_cached_live_back: {
      open: stat(j.open_cached_live_back.openSummary),
      live: stat(j.open_cached_live_back.liveSummary),
      back: stat(j.open_cached_live_back.backSummary),
      hostOpen: j.open_cached_live_back.hostDeltaSamples[0].open,
      hostLive: j.open_cached_live_back.hostDeltaSamples[0].live,
      hostBack: j.open_cached_live_back.hostDeltaSamples[0].back,
      cardsOpen: unique(j.open_cached_live_back.cardsOpen),
      cardsLive: unique(j.open_cached_live_back.cardsLive),
      cacheHint: unique(j.open_cached_live_back.cacheHint),
      liveButton: unique(j.open_cached_live_back.liveButton),
      atChatAfterBack: unique(j.open_cached_live_back.atChatAfterBack),
    },
    open_cold_live_back: {
      miss: stat(j.open_cold_live_back.missSummary),
      live: stat(j.open_cold_live_back.liveSummary),
      back: stat(j.open_cold_live_back.backSummary),
      hostMiss: j.open_cold_live_back.hostDeltaSamples[0].miss,
      hostLive: j.open_cold_live_back.hostDeltaSamples[0].live,
      cardsMiss: unique(j.open_cold_live_back.cardsMiss),
      cardsLive: unique(j.open_cold_live_back.cardsLive),
    },
    direct_open_batch: {
      summary: stat(j.direct_open_batch.summary),
      host: j.direct_open_batch.hostDeltaSamples[0],
      cards: unique(j.direct_open_batch.cards),
      hasCatalog0: unique(j.direct_open_batch.hasCatalog0),
    },
    full_workflow: {
      installedPlugins: j.full_workflow.installedPlugins,
      skillsPerInstalled: j.full_workflow.skillsPerInstalled,
      catalogItems: j.full_workflow.catalogItems,
      catalogPages: j.full_workflow.catalogPages,
      runs: j.full_workflow.runs,
      open: stat(j.full_workflow.openSummary),
      live: stat(j.full_workflow.liveSummary),
      pageLoadsTotal: j.full_workflow.pageLoadsTotal,
      page: stat(j.full_workflow.pageSummary),
      pageHostDeltaTotal: j.full_workflow.pageHostDeltaTotal,
      filter: stat(j.full_workflow.filterSummary),
      filterClear: stat(j.full_workflow.filterClearSummary),
      tag: stat(j.full_workflow.tagSummary),
      resetTag: stat(j.full_workflow.resetTagSummary),
      tabs: Object.fromEntries(Object.entries(j.full_workflow.tabsSummary).map(([k, v]) => [k, { ...stat(v), cards: unique(v.cards), listTiles: unique(v.listTiles) }])),
      tabsHostDeltaTotals: j.full_workflow.tabsHostDeltaTotals,
      back: stat(j.full_workflow.backSummary),
      checks: j.full_workflow.checks,
    },
    skills_fallback: {
      summary: stat(j.skills_fallback.summary),
      listTiles: unique(j.skills_fallback.listTiles),
      hasLast: unique(j.skills_fallback.hasLast),
      host: j.skills_fallback.rounds[0].hostDelta,
    },
    idle_60s: {
      loadedCards: j.idle_60s.loadedCards,
      virtual: {
        ms: j.idle_60s.virtual.ms,
        frames: j.idle_60s.virtual.frames,
        builds: j.idle_60s.virtual.builds,
        paints: j.idle_60s.virtual.paints,
        hostDelta: j.idle_60s.virtual.hostDelta,
        hasScheduledFrame: j.idle_60s.virtual.hasScheduledFrame,
        timers: j.idle_60s.virtual.timers,
      },
      real: {
        wallMs: j.idle_60s.real.wallMs,
        cpuDeltaSec: j.idle_60s.real.cpuDeltaSec,
        rssDelta: j.idle_60s.real.rssDelta,
        handlesDelta: j.idle_60s.real.handlesDelta,
        hostDelta: j.idle_60s.real.hostDelta,
        sysLoadBefore: j.idle_60s.real.before.sysLoad,
        sysLoadAfter: j.idle_60s.real.after.sysLoad,
      },
    },
    projection_probe: {
      totalRows: j.projection_probe.totalRows,
      catalogCalls: j.projection_probe.catalogCalls,
      listCalls: j.projection_probe.listCalls,
      initialCards: j.projection_probe.initialCards,
      initialRowReads: j.projection_probe.initialRowReads,
      initialRowReadsByKey: j.projection_probe.initialRowReadsByKey,
      tabs: Object.fromEntries(Object.entries(j.projection_probe.tabs).map(([k, v]) => [k, { ms: v.ms, frames: v.frames, builds: v.builds, paints: v.paints, rowReads: v.rowReads, cards: v.cards }])),
      filter1: { ms: j.projection_probe.filter1.ms, frames: j.projection_probe.filter1.frames, builds: j.projection_probe.filter1.builds, paints: j.projection_probe.filter1.paints, rowReads: j.projection_probe.filter1.rowReads, cards: j.projection_probe.filter1.cards },
      filter2: { ms: j.projection_probe.filter2.ms, frames: j.projection_probe.filter2.frames, builds: j.projection_probe.filter2.builds, paints: j.projection_probe.filter2.paints, rowReads: j.projection_probe.filter2.rowReads, cards: j.projection_probe.filter2.cards },
      tabsCachedWithFilter: { ms: j.projection_probe.tabsCachedWithFilter.ms, frames: j.projection_probe.tabsCachedWithFilter.frames, builds: j.projection_probe.tabsCachedWithFilter.builds, paints: j.projection_probe.tabsCachedWithFilter.paints, rowReads: j.projection_probe.tabsCachedWithFilter.rowReads, cards: j.projection_probe.tabsCachedWithFilter.cards },
    },
  });
  bench[fx] = { before: pickBench(before), after: pickBench(after) };
}

const memory = {};
const keyClasses = ["_Market", "BunnyMarketPage", "MarketPluginList", "MarketProjection", "_Skills", "MarketSkillList"];
for (const fx of fixtures) {
  const loadMem = (name) => {
    const j = read("memory-" + name + "/memory-" + fx + ".json");
    const e = j.enter_exit_100;
    const residual = [];
    const scan = (where, selected) => {
      if (!selected) return;
      for (const k of keyClasses) {
        const v = selected[k];
        if (typeof v === "number" && v > 0) residual.push({ where, class: k, count: v });
      }
    };
    e.checkpoints.forEach((c) => scan("checkpoint-" + c.cycle, c.selected));
    scan("snapshot-start", e.heapSnapshotStart.selected);
    scan("snapshot-end", e.heapSnapshotEnd.selected);
    scan("end-profile", e.endProfile.selected);
    scan("end-profile-one-gc", e.endProfile.oneGc?.selected);
    const nonNullEnd = Object.fromEntries(Object.entries(e.endProfile.selected || {}).filter(([, v]) => v !== null));
    return {
      vmService: j.vmService,
      env: { platform: j.env.platform, dartVersion: j.env.dartVersion },
      cycleSummary: { n: e.cycleSummary.n, min: e.cycleSummary.min, median: e.cycleSummary.median, p95: e.cycleSummary.p95, max: e.cycleSummary.max },
      rssWarmup: e.rssWarmup,
      rssAfter: e.rssAfter,
      rssDelta: e.rssDelta,
      rssAfterEndSnapGc: e.rssAfterEndSnapGc,
      heapUsageEnd: e.endProfile.heapUsage,
      heapCapacityEnd: e.endProfile.heapCapacity,
      heapUsageEndOneGc: e.endProfile.oneGc?.heapUsage,
      checkpoints: e.checkpoints.map((c) => ({ cycle: c.cycle, rssPreGc: c.rssPreGc, rssPostGc: c.rssPostGc, heapUsage: c.heapUsage, oneGcHeapUsage: c.oneGcHeapUsage })),
      marketClassResiduals: residual,
      endProfileNonNull: nonNullEnd,
      hostOpsTotalDuringCycles: e.hostOpsTotalDuringCycles,
      postIdle10s: e.postIdle10s,
      osBefore: e.osBefore,
      osAfter: e.osAfter,
    };
  };
  memory[fx] = { before: loadMem("before"), after: loadMem("after") };
}

const runner = (dir, file) => {
  const j = read(dir + "/" + file);
  return {
    meta: { startedAt: j.meta.startedAt, finishedAt: j.meta.finishedAt, realIdle: j.meta.realIdle, flutter: j.meta.flutter },
    fixtures: Object.fromEntries(Object.entries(j.fixtures).map(([k, v]) => [k, { ok: v.ok, exitCode: v.exitCode, wallMs: v.wallMs, noise: v.noise }])),
  };
};

const summary = {
  variant: "v12-market-render-summary",
  baseCommit: BASE_COMMIT,
  generatedAt: new Date().toISOString(),
  scope: "Windows flutter_tester debug Preview widget metrics only; not Android FPS/jank/power",
  fixtures: "normal = 127 installed plugins x 2 skills + 127 catalog items / 3 pages (product limit); 1000 = 20 installed x 50 skills + 1000 catalog items / 20 pages",
  bench,
  memory,
  runner: {
    benchBefore: runner("bench-before", "bench-results.json"),
    benchAfter: runner("bench-after", "bench-results.json"),
    memoryBefore: runner("memory-before", "memory-results.json"),
    memoryAfter: runner("memory-after", "memory-results.json"),
  },
};
fs.writeFileSync(path.join(res, "summary.json"), JSON.stringify(summary, null, 2));

// Compact comparison print for drafting reports.
const line = (label, b, a) => console.log(label.padEnd(42), String(b).padStart(10), "->", String(a).padStart(10));
for (const fx of fixtures) {
  const b = bench[fx].before, a = bench[fx].after;
  console.log("=== fixture", fx);
  line("direct plugins.list", b.direct_open_batch.host["plugins.list"], a.direct_open_batch.host["plugins.list"]);
  line("direct list.rows", b.direct_open_batch.host["list.rows"], a.direct_open_batch.host["list.rows"]);
  line("direct builds", b.direct_open_batch.summary.buildsMedian, a.direct_open_batch.summary.buildsMedian);
  line("direct paints", b.direct_open_batch.summary.paintsMedian, a.direct_open_batch.summary.paintsMedian);
  line("open cached builds", b.open_cached_live_back.open.buildsMedian, a.open_cached_live_back.open.buildsMedian);
  line("open cached paints", b.open_cached_live_back.open.paintsMedian, a.open_cached_live_back.open.paintsMedian);
  line("open cached ms median", b.open_cached_live_back.open.msMedian, a.open_cached_live_back.open.msMedian);
  line("live ms median", b.open_cached_live_back.live.msMedian, a.open_cached_live_back.live.msMedian);
  line("back builds", b.open_cached_live_back.back.buildsMedian, a.open_cached_live_back.back.buildsMedian);
  for (const phase of ["page", "filter", "filterClear", "tag", "resetTag", "back"]) {
    line("full " + phase + " ms median", b.full_workflow[phase].msMedian, a.full_workflow[phase].msMedian);
    line("full " + phase + " builds", b.full_workflow[phase].buildsMedian, a.full_workflow[phase].buildsMedian);
    line("full " + phase + " paints", b.full_workflow[phase].paintsMedian, a.full_workflow[phase].paintsMedian);
  }
  const pageTotal = (m, k) => (m && k in m ? m[k] : "n/a");
  line("full page plugins.list", pageTotal(b.full_workflow.pageHostDeltaTotal, "plugins.list"), pageTotal(a.full_workflow.pageHostDeltaTotal, "plugins.list"));
  line("full page list.rows", pageTotal(b.full_workflow.pageHostDeltaTotal, "list.rows"), pageTotal(a.full_workflow.pageHostDeltaTotal, "list.rows"));
  for (const tab of ["Skills", "连接器", "已安装", "发现"]) {
    line("tab " + tab + " ms median", b.full_workflow.tabs[tab].msMedian, a.full_workflow.tabs[tab].msMedian);
    line("tab " + tab + " builds", b.full_workflow.tabs[tab].buildsMedian, a.full_workflow.tabs[tab].buildsMedian);
    line("tab " + tab + " paints", b.full_workflow.tabs[tab].paintsMedian, a.full_workflow.tabs[tab].paintsMedian);
  }
  line("probe initialRowReads", b.projection_probe.initialRowReads, a.projection_probe.initialRowReads);
  for (const k of ["Skills", "连接器", "已安装", "发现"]) line("probe tab " + k + " rowReads", b.projection_probe.tabs[k].rowReads, a.projection_probe.tabs[k].rowReads);
  line("probe filter1 rowReads", b.projection_probe.filter1.rowReads, a.projection_probe.filter1.rowReads);
  line("probe filter2 rowReads", b.projection_probe.filter2.rowReads, a.projection_probe.filter2.rowReads);
  line("probe tabsWithFilter rowReads", b.projection_probe.tabsCachedWithFilter.rowReads, a.projection_probe.tabsCachedWithFilter.rowReads);
  line("probe initial builds", b.projection_probe.tabs["发现"].builds, a.projection_probe.tabs["发现"].builds);
  line("skills_fallback ms median", b.skills_fallback.summary.msMedian, a.skills_fallback.summary.msMedian);
  line("skills_fallback builds", b.skills_fallback.summary.buildsMedian, a.skills_fallback.summary.buildsMedian);
  line("skill_fallback paints", b.skills_fallback.summary.paintsMedian, a.skills_fallback.summary.paintsMedian);
  line("idle real wallMs", b.idle_60s.real.wallMs, a.idle_60s.real.wallMs);
  line("idle real cpuDeltaSec", b.idle_60s.real.cpuDeltaSec, a.idle_60s.real.cpuDeltaSec);
  line("idle real rssDelta", b.idle_60s.real.rssDelta, a.idle_60s.real.rssDelta);
  console.log("  idle virtual", JSON.stringify(b.idle_60s.virtual), "->", JSON.stringify(a.idle_60s.virtual));
  console.log("  memory cycles", JSON.stringify(memory[fx].before.cycleSummary), "->", JSON.stringify(memory[fx].after.cycleSummary));
  line("memory rssDelta", memory[fx].before.rssDelta, memory[fx].after.rssDelta);
  line("memory heapUsageEnd", memory[fx].before.heapUsageEnd, memory[fx].after.heapUsageEnd);
  console.log("  residuals", memory[fx].before.marketClassResiduals.length, "->", memory[fx].after.marketClassResiduals.length);
  console.log("  endNonNil", JSON.stringify(memory[fx].before.endProfileNonNull), "->", JSON.stringify(memory[fx].after.endProfileNonNull));
  console.log("  hostOps", JSON.stringify(memory[fx].before.hostOpsTotalDuringCycles), "->", JSON.stringify(memory[fx].after.hostOpsTotalDuringCycles));
}
console.log("runner meta", JSON.stringify(summary.runner, null, 1));
