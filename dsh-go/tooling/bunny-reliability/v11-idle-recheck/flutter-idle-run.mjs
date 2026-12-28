// SPDX-License-Identifier: AGPL-3.0-only
// Runs the V11 recheck Flutter Preview plugin benchmark in one fresh flutter_tester
// process per fixture and aggregates the emitted JSON files (V10-compatible fixture names + localFirst scenarios).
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
const testFile = path.resolve(here, "flutter/plugin_idle_test.dart");
const fontDir = arg("fonts", process.env.DSH_TEST_FONT_DIR || "D:/toolchains/test-fonts");
fs.mkdirSync(outDir, { recursive: true });

function sysLoad() {
  if (process.platform !== "win32") return undefined;
  try {
    return Number(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"], { encoding: "utf8", timeout: 15000 }).trim());
  } catch { return undefined; }
}

const summary = { meta: { startedAt: new Date().toISOString(), variant: 'v11-recheck', gitSha: process.env.V11_GIT_SHA || undefined, flutter, appDir, fontDir, testFile }, fixtures: {} };
const relTest = path.relative(appDir, testFile).replaceAll("\\", "/");
for (const n of [0, 10, 100, 1000]) {
  const outFile = path.join(outDir, "flutter-" + n + ".json");
  fs.rmSync(outFile, { force: true });
  const env = {
    ...process.env,
    DSH_TEST_FONT_DIR: fontDir,
    V11_N: String(n),
    V11_IDLE_OUT: outFile,
    V11_REAL_IDLE: (n === 0 || n === 100) ? "1" : "0",
  };
  const noiseBefore = sysLoad();
  const started = Date.now();
  const cmdLine = '"' + flutter + '" test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true "' + relTest + '"';
  const r = process.platform === "win32"
    ? spawnSync(cmdLine, { cwd: appDir, env, encoding: "utf8", timeout: 600000, maxBuffer: 64 * 1024 * 1024, shell: true })
    : spawnSync(flutter, ["test", "--no-pub", "-r", "expanded", "--dart-define=BUNNY_PREVIEW=true", "--dart-define=V10_WIRING=true", relTest], {
        cwd: appDir, env, encoding: "utf8", timeout: 600000, maxBuffer: 64 * 1024 * 1024,
      });
  const noiseAfter = sysLoad();
  const tail = (r.stdout || "").split(/\r?\n/).slice(-6).join("\n");
  const passed = /(\d+) passed|All tests passed/.test(tail) && r.status === 0;
  const json = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : undefined;
  summary.fixtures[n] = {
    ok: r.status === 0 && !!json, exitCode: r.status, wallMs: Date.now() - started, error: r.error ? String(r.error.message || r.error) : undefined,
    realIdle: n === 0 || n === 100,
    noise: { before: noiseBefore, after: noiseAfter },
    stdoutTail: tail, stderrTail: r.status === 0 ? undefined : (r.stderr || "").split(/\r?\n/).slice(-10).join("\n"),
    result: json,
  };
  console.log("fixture", n, "exit", r.status, "ms", summary.fixtures[n].wallMs);
}
summary.meta.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outDir, "flutter-results.json"), JSON.stringify(summary, null, 2));
