// SPDX-License-Identifier: AGPL-3.0-only
// Spawns independent child processes for each fixture and aggregates results.
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const outDir = path.resolve(arg("out", path.join(here, "results")));
const tmpDir = path.resolve(arg("tmp", process.env.V11_TMP || (process.platform === "win32" ? "D:/tmp/v11-idle" : "/tmp/v11-idle")));
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

const hook = path.join(here, "posix-path-hook.mjs");
const child = path.join(here, "node-store-child.mjs");
const generated = path.resolve(here, "../../bunny-plugins/mobile.generated.mjs");
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const nodeOptions = process.platform === "win32" ? "--import " + pathToFileURL(hook).href : "";

function sysLoad() {
  if (process.platform !== "win32") return undefined;
  try {
    return Number(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"], { encoding: "utf8", timeout: 15000 }).trim());
  } catch { return undefined; }
}

function run(mode, fixture, dbPath, { gc = false, timeout = 180000, count } = {}) {
  const env = { ...process.env };
  if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
  const noiseBefore = sysLoad();
  const started = Date.now();
  const extra = count ? ["--count", String(count)] : [];
  const r = spawnSync(process.execPath, [...(gc ? ["--expose-gc"] : []), child, "--mode", mode, "--fixture", String(fixture), "--db", dbPath, ...extra], {
    env, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024,
  });
  const noiseAfter = sysLoad();
  const line = (r.stdout || "").split(/\r?\n/).reverse().find((l) => l.startsWith("V11NODE "));
  const parsed = line ? JSON.parse(line.slice(8)) : undefined;
  return {
    mode, fixture, ok: r.status === 0 && !!parsed,
    exitCode: r.status, signal: r.signal, wallMs: Date.now() - started,
    noise: { before: noiseBefore, after: noiseAfter },
    result: parsed,
    stderrTail: r.status === 0 ? undefined : (r.stderr || "").split(/\r?\n/).slice(-8).join("\n"),
  };
}

const meta = {
  startedAt: new Date().toISOString(),
  node: process.version, platform: process.platform, arch: process.arch,
  cpu: os.cpus()[0]?.model, cores: os.cpus().length, totalMem: os.totalmem(),
  generatedSha256: sha(generated), hookSha256: sha(hook),
  childSha256: sha(child), fixturesSha256: sha(path.join(here, "node-fixtures.mjs")),
  gitSha: process.env.V11_GIT_SHA || undefined,
  nodeOptions: nodeOptions || undefined,
  tmpDir,
};
const results = { meta, fixtures: {}, limit: undefined, warnings: [] };
const dbs = [];

for (const n of [0, 10, 100, 1000]) {
  const dbPath = path.join(tmpDir, "v11-idle-recheck-" + n + ".sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });
  dbs.push(dbPath);
  const prep = run("prepare", n, dbPath);
  if (!prep.ok) results.warnings.push("prepare failed for " + n + ": " + prep.stderrTail);
  const measure = run("measure", n, dbPath);
  const cycles = run("cycles", n, dbPath, { gc: true });
  const cycles100 = run("cycles", n, dbPath, { gc: true, count: 100 });
  const composer = run("composer", n, dbPath);
  const entry = { prepare: prep, measure, cycles, cycles100, composer };
  if (n === 0 || n === 100) entry.idle = run("idle", n, dbPath, { timeout: 120000 });
  results.fixtures[n] = entry;
  const m = measure.result;
  if (m) {
    const expectedPackages = { 0: 0, 10: 1, 100: 2, 1000: 20 }[n];
    const expectedSkills = { 0: 0, 10: 10, 100: 100, 1000: 1000 }[n];
    if (m.counts.list_items !== expectedPackages) results.warnings.push("list_items mismatch at " + n + ": " + m.counts.list_items);
    if (m.counts.skills_items !== expectedSkills + 1) results.warnings.push("skills_items mismatch at " + n + ": " + m.counts.skills_items);
    if (m.counts.versions_items !== n) results.warnings.push("versions_items mismatch at " + n + ": " + m.counts.versions_items);
  }
  process.stdout.write("fixture " + n + " done\n");
}
results.limit = run("limit", 0, path.join(tmpDir, "v11-idle-recheck-limit.sqlite"));
results.meta.finishedAt = new Date().toISOString();

fs.writeFileSync(path.join(outDir, "node-results.json"), JSON.stringify(results, null, 2));
for (const dbPath of dbs) for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(dbPath + suffix, { force: true });

const fmt = (x) => typeof x === "number" ? x.toFixed(2) : String(x);
console.log("=== Node plugin store summary (ms) ===");
for (const n of [0, 10, 100, 1000]) {
  const e = results.fixtures[n];
  const m = e.measure.result;
  if (!m) { console.log(n, "measure failed"); continue; }
  console.log(JSON.stringify({
    fixture: n,
    importMs: fmt(m.importMs),
    coldInitFirst: fmt(m.coldInit.first),
    coldInitMedian: fmt(m.coldInit.summary.median),
    first_list: fmt(m.first.first_list),
    first_skills: fmt(m.first.first_skills),
    first_versions: fmt(m.first.first_versions),
    first_prompt: fmt(m.first.first_prompt),
    steadySkillsMedian: fmt(m.steadySummary.skills?.median),
    steadySkillsMax: fmt(m.steadySummary.skills?.max),
    steadyListMedian: fmt(m.steadySummary.list?.median),
    steadyVersionsMedian: fmt(m.steadySummary.versions?.median),
    steadyPromptMedian: fmt(m.steadySummary.turn_prompt?.median),
    steadyMarketReadMedian: fmt(m.steadySummary.market_read?.median),
    steadyMarketWriteMedian: fmt(m.steadySummary.market_write?.median),
    steadyViewMedian: fmt(m.steadySummary.view?.median),
    idleCpuMs: e.idle?.result ? fmt(e.idle.result.cpu.totalMs) : undefined,
    idleRssDelta: e.idle?.result ? e.idle.result.rssDelta : undefined,
    idleHandlesDelta: e.idle?.result ? e.idle.result.handlesDelta : undefined,
    cyclesMedian: e.cycles.result ? fmt(e.cycles.result.cycleSummary.median) : undefined,
    cyclesRssDelta: e.cycles.result ? e.cycles.result.rssDelta : undefined,
    cycles100RssDelta: e.cycles100.result ? e.cycles100.result.rssDelta : undefined,
    composer500CatalogMedian: e.composer.result ? fmt(e.composer.result.catalog.summary.median) : undefined,
    composer500DbOps: e.composer.result ? JSON.stringify(e.composer.result.catalog.dbOps) + "/" + JSON.stringify(e.composer.result.resolve.dbOps) : undefined,
  }));
}
