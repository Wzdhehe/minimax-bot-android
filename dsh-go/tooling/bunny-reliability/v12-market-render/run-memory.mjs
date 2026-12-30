// SPDX-License-Identifier: AGPL-3.0-only
// Runs the V12 100-cycle enter/exit memory investigation in one fresh
// flutter_tester process per fixture with VM Service enabled.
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
const testFile = path.resolve(here, "flutter/market_render_memory_test.dart");
const fontDir = arg("fonts", process.env.DSH_TEST_FONT_DIR || "D:/toolchains/test-fonts");
const fixtures = arg("fixtures", "normal,1000").split(",").map((s) => s.trim()).filter(Boolean);
const gitSha = arg("git-sha", process.env.V12_GIT_SHA || "");
fs.mkdirSync(outDir, { recursive: true });

function sysLoad() {
  if (process.platform !== "win32") return undefined;
  try {
    return Number(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"], { encoding: "utf8", timeout: 15000 }).trim());
  } catch { return undefined; }
}

const summary = {
  meta: {
    startedAt: new Date().toISOString(),
    variant: "v12-market-render-memory-100-cycles",
    gitSha: gitSha || undefined,
    flutter,
    appDir,
    fontDir,
    testFile,
  },
  fixtures: {},
};
const relTest = path.relative(appDir, testFile).replaceAll("\\", "/");
for (const fixture of fixtures) {
  const outFile = path.join(outDir, "memory-" + fixture + ".json");
  fs.rmSync(outFile, { force: true });
  const env = {
    ...process.env,
    DSH_TEST_FONT_DIR: fontDir,
    V12_FIXTURE: fixture,
    V12_MEMORY_OUT: outFile,
    V12_GIT_SHA: gitSha,
  };
  const noiseBefore = sysLoad();
  const started = Date.now();
  const cmdLine = '"' + flutter + '" test --no-pub --enable-vmservice --concurrency=1 -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true "' + relTest + '"';
  const r = process.platform === "win32"
    ? spawnSync(cmdLine, { cwd: appDir, env, encoding: "utf8", timeout: 1800000, maxBuffer: 128 * 1024 * 1024, shell: true })
    : spawnSync(flutter, ["test", "--no-pub", "--enable-vmservice", "--concurrency=1", "-r", "expanded", "--dart-define=BUNNY_PREVIEW=true", "--dart-define=V10_WIRING=true", relTest], {
      cwd: appDir, env, encoding: "utf8", timeout: 1800000, maxBuffer: 128 * 1024 * 1024,
    });
  const noiseAfter = sysLoad();
  const stdout = r.stdout || "";
  const stderr = r.stderr || "";
  const tail = stdout.split(/\r?\n/).slice(-12).join("\n");
  const json = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : undefined;
  summary.fixtures[fixture] = {
    ok: r.status === 0 && !!json,
    exitCode: r.status,
    wallMs: Date.now() - started,
    noise: { before: noiseBefore, after: noiseAfter },
    stdoutTail: tail,
    stderrTail: r.status === 0 ? undefined : stderr.split(/\r?\n/).slice(-30).join("\n"),
    error: r.error ? String(r.error.message || r.error) : undefined,
    result: json,
  };
  console.log("memory fixture", fixture, "exit", r.status, "ms", Date.now() - started);
}
summary.meta.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outDir, "memory-results.json"), JSON.stringify(summary, null, 2));
if (Object.values(summary.fixtures).some((f) => !f.ok)) process.exitCode = 1;
