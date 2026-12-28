// SPDX-License-Identifier: AGPL-3.0-only
// Shared fixture paths, deterministic ZIP builders and local Git fixture helper.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const FIXTURE_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(FIXTURE_ROOT, "../../../..");
export const BUNNY_PLUGINS = path.join(REPO_ROOT, "dsh-go/tooling/bunny-plugins");
export const PROBE_DIR = path.join(REPO_ROOT, "dsh-go/tooling/android-node-probe");
export const FIXTURES_DIR = path.join(FIXTURE_ROOT, "fixtures");
export const ZIPS_DIR = path.join(FIXTURE_ROOT, "zips");
export const DOCS_RESULTS_DIR = path.join(REPO_ROOT, "docs/research/v11-fixtures");
export const CACHE_ROOT = process.env.V11_FIXTURE_CACHE
  ? path.resolve(process.env.V11_FIXTURE_CACHE)
  : path.join(path.dirname(REPO_ROOT), "mbot-v11-fixtures-cache");
export const WORK_ROOT = path.join(CACHE_ROOT, "work-v11");

const requireBunny = createRequire(path.join(BUNNY_PLUGINS, "package.json"));
let fflateModule;
// Lazy so reproduce.mjs can import this module before npm ci installs deps.
export function loadFflate() {
  if (!fflateModule) fflateModule = requireBunny("fflate");
  return fflateModule;
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function collectFiles(dir, prefix = "") {
  const map = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of collectFiles(full, rel)) map.set(key, value);
    } else if (entry.isFile()) {
      map.set(rel, new Uint8Array(fs.readFileSync(full)));
    } else {
      throw Error("unexpected fixture file type: " + rel);
    }
  }
  return map;
}

export function deterministicZip(entries) {
  const ordered = Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return Buffer.from(loadFflate().zipSync(ordered, { level: 0, mtime: new Date(2000, 0, 1) }));
}

export function zipDirectory(dir, prefix = "") {
  return deterministicZip(collectFiles(dir, prefix));
}

export function unzipToDir(buffer, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const entries = loadFflate().unzipSync(new Uint8Array(buffer));
  for (const [name, bytes] of Object.entries(entries)) {
    if (name.endsWith("/")) continue;
    if (name.includes("\\") || name.split("/").some(x => !x || x === "." || x === "..")) throw Error("unsafe fixture zip entry: " + name);
    const dest = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(bytes));
  }
  return dir;
}

export const ZIP_DEFINITIONS = [
  { name: "v11-demo-pure-skill.zip", src: "plugins/v11-demo-pure-skill" },
  { name: "v11-demo-mcp-echo-1.0.0.zip", src: "plugins/v11-demo-mcp-echo/1.0.0" },
  { name: "v11-demo-mcp-echo-2.0.0.zip", src: "plugins/v11-demo-mcp-echo/2.0.0" },
  { name: "v11-demo-mixed.zip", src: "plugins/v11-demo-mixed" },
  { name: "v11-demo-hooks-only.zip", src: "plugins/v11-demo-hooks-only" },
  { name: "v11-demo-app-only.zip", src: "plugins/v11-demo-app-only" },
  { name: "v11-demo-agent-skill.zip", src: "plugins/v11-demo-agent-skill" },
  { name: "v11-demo-local-endpoint.zip", src: "plugins/v11-demo-local-endpoint" },
  { name: "v11-demo-missing-skill.zip", src: "plugins/failures/v11-demo-missing-skill" },
  { name: "v11-demo-missing-mcp.zip", src: "plugins/failures/v11-demo-missing-mcp" },
  { name: "v11-demo-host-binding-missing.zip", src: "plugins/failures/v11-demo-host-binding-missing" },
  {
    name: "v11-pure-standalone-repo.zip",
    custom: () => new Map([
      ["repo/v11-pure-standalone/SKILL.md", new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, "standalone/v11-pure-standalone/SKILL.md")))],
    ]),
  },
];

export function buildZipBytes(def) {
  if (def.src) return zipDirectory(path.join(FIXTURES_DIR, def.src));
  return deterministicZip(def.custom());
}

export function buildAllZips({ write = false } = {}) {
  if (write) fs.mkdirSync(ZIPS_DIR, { recursive: true });
  const manifest = [];
  for (const def of ZIP_DEFINITIONS) {
    const bytes = buildZipBytes(def);
    const digest = sha256(bytes);
    const file = path.join(ZIPS_DIR, def.name);
    let status = "verified";
    if (!fs.existsSync(file)) {
      if (!write) throw Error("missing committed fixture zip: " + def.name + " (run build-fixtures.mjs --write)");
      fs.writeFileSync(file, bytes);
      status = "written";
    } else if (!fs.readFileSync(file).equals(bytes)) {
      if (!write) throw Error("fixture zip drift: " + def.name + " (run build-fixtures.mjs --write)");
      fs.writeFileSync(file, bytes);
      status = "rewritten";
    }
    manifest.push({ name: def.name, bytes: bytes.length, sha256: digest, status });
  }
  if (write) {
    fs.writeFileSync(path.join(ZIPS_DIR, "SHA256SUMS.json"), JSON.stringify(manifest.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })), null, 2) + "\n");
  }
  return manifest;
}

export function zipPath(name) {
  return path.join(ZIPS_DIR, name);
}

export function readZipBase64(name) {
  return fs.readFileSync(zipPath(name)).toString("base64");
}

function gitConfigArgs(work) {
  const noHooks = path.join(work, "no-hooks");
  fs.mkdirSync(noHooks, { recursive: true });
  return [
    "-c", "user.name=V11 Fixture",
    "-c", "user.email=v11-fixture@example.invalid",
    "-c", "commit.gpgsign=false",
    "-c", "core.autocrlf=false",
    "-c", "core.hooksPath=" + noHooks,
  ];
}

function runGit(work, cwd, args, env = {}, encoding = "utf8") {
  return execFileSync("git", [...gitConfigArgs(work), ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function prepareGitFixture() {
  const work = path.join(WORK_ROOT, "git-fixture");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const repo = path.join(work, "repo");
  const template = path.join(FIXTURES_DIR, "git-template");
  fs.cpSync(path.join(template, "v1"), repo, { recursive: true });
  const date1 = "2000-01-01T00:00:00Z";
  const date2 = "2000-01-02T00:00:00Z";
  runGit(work, repo, ["init", "-b", "main"]);
  runGit(work, repo, ["add", "-A"]);
  runGit(work, repo, ["commit", "-m", "v11-demo-git 1.0.0"], { GIT_AUTHOR_DATE: date1, GIT_COMMITTER_DATE: date1 });
  const commit1 = runGit(work, repo, ["rev-parse", "HEAD"]).trim();
  fs.cpSync(path.join(template, "v2"), repo, { recursive: true, force: true });
  runGit(work, repo, ["add", "-A"]);
  runGit(work, repo, ["commit", "-m", "v11-demo-git 2.0.0"], { GIT_AUTHOR_DATE: date2, GIT_COMMITTER_DATE: date2 });
  const commit2 = runGit(work, repo, ["rev-parse", "HEAD"]).trim();
  const gitEnv = { GIT_AUTHOR_DATE: date1, GIT_COMMITTER_DATE: date1 };
  const zip1 = runGit(work, repo, ["archive", "--format=zip", "--prefix=repo/", commit1], gitEnv, "buffer");
  const zip2 = runGit(work, repo, ["archive", "--format=zip", "--prefix=repo/", commit2], { GIT_AUTHOR_DATE: date2, GIT_COMMITTER_DATE: date2 }, "buffer");
  return {
    repoPath: repo,
    commits: [commit1, commit2],
    zips: [zip1, zip2],
    zipSha256: [sha256(zip1), sha256(zip2)],
  };
}

export function cleanWork() {
  fs.rmSync(WORK_ROOT, { recursive: true, force: true });
  fs.mkdirSync(WORK_ROOT, { recursive: true });
}

export function workDir(name) {
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  const dir = path.join(WORK_ROOT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
