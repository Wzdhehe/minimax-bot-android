// SPDX-License-Identifier: AGPL-3.0-only
// Runs the V11 100-cycle enter/exit memory investigation (VM Service, explicit GC,
// heap snapshots, liveness/retaining paths) for N=0/10/100/1000 in one fresh
// flutter_tester per fixture, writing memory-<n>.json and memory-results.json.
import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const appDir = path.resolve(arg("app", path.resolve(here, "../../../app")));
const outDir = path.resolve(arg("out", path.join(here, "results")));
const flutter = arg("flutter", process.env.FLUTTER || (process.platform === "win32" ? "D:/toolchains/flutter/bin/flutter.bat" : "flutter"));
const testFile = path.resolve(here, "flutter/v11_memory_test.dart");
const fontDir = arg("fonts", process.env.DSH_TEST_FONT_DIR || "D:/toolchains/test-fonts");
const fixtures = (arg("fixtures", "0,10,100,1000")).split(",").map((s) => Number(s.trim()));
fs.mkdirSync(outDir, { recursive: true });

function sysLoad() {
  if (process.platform !== "win32") return undefined;
  try {
    return Number(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"], { encoding: "utf8", timeout: 15000 }).trim());
  } catch { return undefined; }
}

const KEY = ['_Market', 'BunnyMarketPage', 'ComposerPickerState', 'TextEditingController', '_TextFieldState', 'EditableTextState', 'ScrollController', 'ScrollableState', 'StatefulElement', 'StatelessElement', '_RenderObjectSemantics', 'MaterialPageRoute', '_RouteEntry', 'OverlayEntry', 'FocusNode', 'ImageStreamCompleter', 'MemoryImage', 'Timer', '_Timer', 'PluginInfo'];
const pick = (selected) => Object.fromEntries(KEY.map((k) => [k, selected?.[k]?.count ?? null]));
const slimPaths = (paths) => (paths || []).map((p) => ({
  className: p.className, count: p.count, gcRootType: p.gcRootType, pathLength: p.pathLength,
  elements: (p.elements || []).map((e) => ({ type: e.type, class: e.class, field: e.field })),
}));
function slimSnapshot(h) {
  if (!h) return null;
  return {
    objects: h.objects, classes: h.classes, shallowSize: h.shallowSize, externalSize: h.externalSize,
    snapshotMs: h.snapshotMs, rssAtStart: h.rssAtStart, rssAtBuild: h.rssAtBuild,
    selected: pick(h.selected),
    topByCount: (h.topByCount || []).slice(0, 12),
  };
}
function slimResult(j) {
  const e = j.enter_exit_100 || {};
  return {
    fixture: j.fixture,
    env: j.env,
    vmService: j.vmService,
    cycleSummary: e.cycleSummary,
    rssWarmup: e.rssWarmup,
    checkpoints: (e.checkpoints || []).map((c) => ({
      cycle: c.cycle,
      rssPreGc: c.rssPreGc,
      rssPostGc: c.rssPostGc,
      heapUsage: c.heapUsage,
      oneGcHeapUsage: c.oneGc?.heapUsage ?? null,
      gcRounds: c.gcRounds ?? null,
      rssAfterSnapGc: c.rssAfterSnapGc ?? null,
      oneGc: pick(c.oneGc?.selected),
      settled: pick(c.profile?.selected),
      retainingPaths: c.profile?.retainingPaths ? slimPaths(c.profile.retainingPaths) : undefined,
    })),
    heapSnapshotStart: slimSnapshot(e.heapSnapshotStart),
    heapSnapshotEnd: slimSnapshot(e.heapSnapshotEnd),
    endSettled: e.endProfile ? {
      heapUsage: e.endProfile.heapUsage,
      oneGcHeapUsage: e.endProfile.oneGc?.heapUsage ?? null,
      oneGc: pick(e.endProfile.oneGc?.selected),
      settled: pick(e.endProfile.selected),
      retainingPaths: slimPaths(e.endProfile.retainingPaths),
    } : null,
    rssAfterEndSnapGc: e.rssAfterEndSnapGc,
    hostOpsTotalDuringCycles: e.hostOpsTotalDuringCycles,
    postIdle10s: e.postIdle10s,
    osBefore: e.osBefore,
    osAfter: e.osAfter,
    endHeapError: j.endHeapError,
  };
}

const summary = { meta: { startedAt: new Date().toISOString(), variant: 'v11-memory-100-cycles', gitSha: process.env.V11_GIT_SHA || undefined, flutter, appDir, fontDir, testFile }, fixtures: {} };
const relTest = path.relative(appDir, testFile).replaceAll("\\", "/");
for (const n of fixtures) {
  const outFile = path.join(outDir, "memory-" + n + ".json");
  fs.rmSync(outFile, { force: true });
  const env = { ...process.env, DSH_TEST_FONT_DIR: fontDir, V11_N: String(n), V11_MEMORY_OUT: outFile };
  const noiseBefore = sysLoad();
  const started = Date.now();
  const cmdLine = '"' + flutter + '" test --no-pub --enable-vmservice --concurrency=1 -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true "' + relTest + '"';
  const r = process.platform === "win32"
    ? spawnSync(cmdLine, { cwd: appDir, env, encoding: "utf8", timeout: 900000, maxBuffer: 64 * 1024 * 1024, shell: true })
    : spawnSync(flutter, ["test", "--no-pub", "--enable-vmservice", "--concurrency=1", "-r", "expanded", "--dart-define=BUNNY_PREVIEW=true", "--dart-define=V10_WIRING=true", relTest], {
        cwd: appDir, env, encoding: "utf8", timeout: 900000, maxBuffer: 64 * 1024 * 1024,
      });
  const noiseAfter = sysLoad();
  const tail = (r.stdout || "").split(/\r?\n/).slice(-8).join("\n");
  const json = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : undefined;
  summary.fixtures[n] = {
    ok: r.status === 0 && !!json,
    exitCode: r.status,
    wallMs: Date.now() - started,
    noise: { before: noiseBefore, after: noiseAfter },
    stdoutTail: tail,
    stderrTail: r.status === 0 ? undefined : (r.stderr || "").split(/\r?\n/).slice(-12).join("\n"),
    error: r.error ? String(r.error.message || r.error) : undefined,
    summary: json ? slimResult(json) : null,
  };
  console.log("memory fixture", n, "exit", r.status, "ms", summary.fixtures[n].wallMs);
}
summary.meta.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outDir, "memory-results.json"), JSON.stringify(summary, null, 2));
