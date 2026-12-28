// SPDX-License-Identifier: AGPL-3.0-only
// One-click reproduction: bootstrap pinned official sources and locked deps on
// the D-drive cache, build the mobile/official bundles, run baseline tests and
// the synthetic v11 fixture comparison. No real plugin dirs/network services.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const BUNNY_PLUGINS = path.join(REPO_ROOT, "dsh-go/tooling/bunny-plugins");
const RUNTIME_BUNDLE = path.join(REPO_ROOT, "dsh-go/tooling/mobile-runtime-bundle");
const CACHE_ROOT = process.env.V11_FIXTURE_CACHE
  ? path.resolve(process.env.V11_FIXTURE_CACHE)
  : path.join(path.dirname(REPO_ROOT), "mbot-v11-fixtures-cache");
const WORK_ROOT = path.join(CACHE_ROOT, "work-v11");
const TMP_DIR = path.join(CACHE_ROOT, "tmp");
const NPM_CACHE = path.join(CACHE_ROOT, "npm-cache");

const args = process.argv.slice(2);
const skipBaseline = args.includes("--no-baseline");
const resultsDirIndex = args.indexOf("--results-dir");
const resultsDir = resultsDirIndex >= 0 ? path.resolve(args[resultsDirIndex + 1]) : null;

fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(WORK_ROOT, { recursive: true });

const baseEnv = {
  ...process.env,
  npm_config_cache: NPM_CACHE,
  TEMP: TMP_DIR,
  TMP: TMP_DIR,
  TMPDIR: TMP_DIR,
  GIT_TERMINAL_PROMPT: "0",
};
const sha = (value) => createHash("sha256").update(value).digest("hex");

function log(step, message) {
  console.log("[" + step + "] " + message);
}

function parsePins() {
  const source = fs.readFileSync(path.join(BUNNY_PLUGINS, "build.mjs"), "utf8");
  const officialPin = /git\("rev-parse", "HEAD"\) !== "([0-9a-f]{40})"/.exec(source)?.[1];
  const webuiPin = /webGit\("rev-parse", "HEAD"\) !== "([0-9a-f]{40})"/.exec(source)?.[1];
  if (!officialPin || !webuiPin) throw Error("cannot parse pinned commits from bunny-plugins/build.mjs");
  return { officialPin, webuiPin };
}

function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
    env: { ...baseEnv, ...(options.env ?? {}) },
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    throw Error(command + " " + argv.join(" ") + " failed (" + result.status + ")\n" +
      String(result.stdout ?? "").slice(-3000) + "\n" + String(result.stderr ?? "").slice(-3000));
  }
  return result;
}

function git(dir, argv, options = {}) {
  return run("git", ["-C", dir, ...argv], options);
}

function gitHead(dir) {
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  const result = run("git", ["-C", dir, "rev-parse", "HEAD"], { allowFailure: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

function ensureSparseFiles(dir, pin, sparsePaths, required, label) {
  const paths = Array.isArray(sparsePaths) ? sparsePaths : sparsePaths.split(" ");
  const head = gitHead(dir);
  if (head !== pin) {
    log("src", label + " fetch " + pin.slice(0, 12));
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        git(dir, ["fetch", "--depth", "1", "--filter=blob:none", "origin", pin]);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          log("src", label + " fetch retry " + (attempt + 1) + "/3");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000 * attempt);
        }
      }
    }
    if (lastError) throw lastError;
  }
  const sparse = git(dir, ["sparse-checkout", "list"], { allowFailure: true });
  if (sparse.status !== 0 || sparse.stdout.trim() !== paths.join("\n").trim()) {
    git(dir, ["sparse-checkout", "init", "--cone"]);
    git(dir, ["sparse-checkout", "set", ...paths]);
  }
  if (gitHead(dir) !== pin) git(dir, ["checkout", "-q", pin]);
  for (const rel of required) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) throw Error(label + " missing required file after checkout: " + rel);
  }
}

function ensureCacheRepo(dir, url, pin, sparsePaths, required, label) {
  if (!fs.existsSync(path.join(dir, ".git"))) {
    log("src", label + " init " + dir);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ["init"]);
    git(dir, ["remote", "add", "origin", url]);
    git(dir, ["config", "gc.auto", "0"]);
    git(dir, ["config", "core.longpaths", "true"]);
  }
  ensureSparseFiles(dir, pin, sparsePaths, required, label);
}

function bootstrapSources() {
  const { officialPin, webuiPin } = parsePins();
  log("src", "pins official=" + officialPin + " webui=" + webuiPin);
  const officialRequired = [
    "schemas/plugins/marketplace-v1.schema.json",
    "packages/local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts",
    "packages/local-runtime/assets/skills/code-review/SKILL.md",
    "packages/shared/src/local-runtime-managed-skills.ts",
  ];
  const webuiRequired = [
    "packages/webui/src/runtime/usage-quota.ts",
    "packages/webui/src/runtime/check-in.ts",
  ];
  let officialDir, webuiDir;
  if (process.env.OFFICIAL) {
    officialDir = path.resolve(process.env.OFFICIAL);
    if (gitHead(officialDir) !== officialPin) throw Error("OFFICIAL checkout is not at pinned commit " + officialPin);
    for (const rel of officialRequired) if (!fs.existsSync(path.join(officialDir, rel))) throw Error("OFFICIAL missing " + rel);
  } else {
    officialDir = path.join(CACHE_ROOT, "official");
    ensureCacheRepo(officialDir, "https://github.com/MiniMax-AI/minimax-code.git", officialPin, ["packages", "schemas"], officialRequired, "official");
  }
  if (process.env.WEBUI) {
    webuiDir = path.resolve(process.env.WEBUI);
    if (gitHead(webuiDir) !== webuiPin) throw Error("WEBUI checkout is not at pinned commit " + webuiPin);
    for (const rel of webuiRequired) if (!fs.existsSync(path.join(webuiDir, rel))) throw Error("WEBUI missing " + rel);
  } else {
    webuiDir = path.join(CACHE_ROOT, "webui");
    ensureCacheRepo(webuiDir, "https://github.com/mcode-webui/minimax-code.git", webuiPin, ["packages/webui/src/runtime"], webuiRequired, "webui");
  }
  return { officialDir, webuiDir, officialPin, webuiPin };
}

function ensureNpmCi(dir, label) {
  const lock = fs.readFileSync(path.join(dir, "package-lock.json"));
  const marker = path.join(dir, "node_modules", ".v11-fixture-lock");
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === sha(lock)) {
    log("deps", label + " locked deps already current");
    return;
  }
  log("deps", label + " npm ci --ignore-scripts");
  execSync("npm ci --ignore-scripts", { cwd: dir, stdio: "inherit", env: baseEnv });
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, sha(lock) + "\n");
}

function parseTap(output) {
  const grab = (name) => {
    const match = new RegExp("^# " + name + " (\\d+)\\s*$", "m").exec(output);
    return match ? Number(match[1]) : null;
  };
  return {
    tests: grab("tests"), pass: grab("pass"), fail: grab("fail"),
    cancelled: grab("cancelled") ?? 0, skipped: grab("skipped") ?? 0,
  };
}

const summary = {
  meta: {
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + " " + process.arch,
    cacheRoot: CACHE_ROOT,
    repoRoot: REPO_ROOT,
    shim: "test-only win32 POSIX path import shim for mobile.generated.mjs",
  },
  sources: null,
  build: null,
  baseline: null,
  fixtures: null,
};

let exitCode = 0;
async function main() {
  const sourceInfo = bootstrapSources();
  summary.sources = sourceInfo;
  log("src", "official=" + sourceInfo.officialDir + " webui=" + sourceInfo.webuiDir);

  ensureNpmCi(BUNNY_PLUGINS, "bunny-plugins");
  if (!skipBaseline) ensureNpmCi(RUNTIME_BUNDLE, "mobile-runtime-bundle");

  log("build", "node build.mjs");
  const buildStarted = Date.now();
  const build = run(process.execPath, ["build.mjs"], {
    cwd: BUNNY_PLUGINS,
    env: { OFFICIAL: sourceInfo.officialDir, WEBUI: sourceInfo.webuiDir },
  });
  if (build.stdout.trim()) console.log(build.stdout.trim());
  const generated = fs.readdirSync(BUNNY_PLUGINS).filter((f) => f.endsWith(".generated.mjs")).sort();
  summary.build = {
    ms: Date.now() - buildStarted,
    generated: Object.fromEntries(generated.map((f) => [f, fs.statSync(path.join(BUNNY_PLUGINS, f)).size])),
  };
  log("build", generated.map((f) => f + "=" + summary.build.generated[f]).join(" "));
  if (!generated.includes("mobile.generated.mjs") || !generated.includes("official.generated.mjs")) {
    throw Error("bunny plugin build did not produce mobile.generated.mjs/official.generated.mjs");
  }

  log("fixtures", "verify committed zips against source");
  const zipCheck = run(process.execPath, [path.join(HERE, "build-fixtures.mjs"), "--json"], { cwd: HERE });
  const zipManifest = JSON.parse(zipCheck.stdout);
  log("fixtures", zipManifest.length + " zips verified");

  const shimUrl = pathToFileURL(path.join(HERE, "register-posix-path.mjs")).href;
  if (!skipBaseline) {
    log("baseline", "V10 plugin baseline tests (per-file, POSIX path shim on win32)");
    const specs = [
      { label: "mobile.test.mjs", file: "mobile.test.mjs", env: {} },
      { label: "test.mjs", file: "test.mjs", env: {} },
      { label: "store-v10.test.mjs", file: "store-v10.test.mjs", env: {} },
      { label: "TEST_BUNDLE=1 test.mjs", file: "test.mjs", env: { TEST_BUNDLE: "1" } },
    ];
    const runs = [];
    let failed = false;
    for (const spec of specs) {
      const started = Date.now();
      const result = spawnSync(process.execPath, ["--import", shimUrl, "--test", "--test-reporter=tap", spec.file], {
        cwd: BUNNY_PLUGINS,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...baseEnv, ...spec.env },
      });
      const output = String(result.stdout ?? "") + String(result.stderr ?? "");
      const counts = parseTap(output);
      const ok = result.status === 0 && counts.fail === 0 && counts.tests > 0;
      if (!ok) {
        failed = true;
        console.error(output.slice(-4000));
      }
      runs.push({ label: spec.label, file: spec.file, env: { ...spec.env }, exitCode: result.status, ms: Date.now() - started, ...counts });
      log("baseline", spec.label + ": tests=" + counts.tests + " pass=" + counts.pass + " fail=" + counts.fail + " skipped=" + counts.skipped + " exit=" + result.status);
    }
    const uniqueTests = runs.slice(0, 3).reduce((n, r) => n + (r.tests ?? 0), 0);
    const totalTests = runs.reduce((n, r) => n + (r.tests ?? 0), 0);
    summary.baseline = {
      runs,
      summary: {
        runs: runs.length,
        totalTestsIncludingBundleRepeat: totalTests,
        uniqueTestsBeforeBundleRepeat: uniqueTests,
        pass: runs.reduce((n, r) => n + (r.pass ?? 0), 0),
        fail: runs.reduce((n, r) => n + (r.fail ?? 0), 0),
        skipped: runs.reduce((n, r) => n + (r.skipped ?? 0), 0),
      },
    };
    if (failed) exitCode = 1;
  } else {
    log("baseline", "skipped (--no-baseline)");
  }

  log("fixtures", "run official parser vs Bunny loader fixture cases");
  const runnerArgs = ["--import", shimUrl, path.join(HERE, "run-v11-fixtures.mjs")];
  const fixtureJson = resultsDir ? path.join(resultsDir, "fixture-results.json") : path.join(WORK_ROOT, "fixture-results.json");
  fs.mkdirSync(path.dirname(fixtureJson), { recursive: true });
  runnerArgs.push("--json", fixtureJson);
  const fixtureRun = spawnSync(process.execPath, runnerArgs, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...baseEnv, OFFICIAL: sourceInfo.officialDir, WEBUI: sourceInfo.webuiDir },
  });
  if (fixtureRun.stdout) process.stdout.write(fixtureRun.stdout);
  if (fixtureRun.stderr) process.stderr.write(fixtureRun.stderr);
  if (fixtureRun.status !== 0) exitCode = 1;
  const fixtureData = JSON.parse(fs.readFileSync(fixtureJson, "utf8"));
  summary.fixtures = { json: fixtureJson, summary: fixtureData.summary, exitCode: fixtureRun.status };

  if (resultsDir) {
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(path.join(resultsDir, "baseline-results.json"), JSON.stringify({
      meta: summary.meta,
      sources: summary.sources,
      build: summary.build,
      baseline: summary.baseline,
      command: "node dsh-go/tooling/bunny-reliability/v11-fixtures/reproduce.mjs" + (skipBaseline ? " --no-baseline" : ""),
    }, null, 2) + "\n");
    log("results", "wrote " + path.join(resultsDir, "baseline-results.json") + " and " + fixtureJson);
  }
  console.log("\nREPRODUCE " + (exitCode === 0 ? "PASS" : "FAIL") +
    " fixtureCases=" + fixtureData.summary.pass + "/" + fixtureData.summary.total +
    (summary.baseline ? " baselineTests=" + summary.baseline.summary.pass + "/" + summary.baseline.summary.totalTestsIncludingBundleRepeat : " baseline=skipped"));
}

main().catch((error) => {
  console.error("REPRODUCE ERROR: " + (error?.stack ?? error));
  process.exitCode = 1;
});
