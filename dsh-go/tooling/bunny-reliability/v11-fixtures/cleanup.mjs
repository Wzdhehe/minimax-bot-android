// SPDX-License-Identifier: AGPL-3.0-only
// Cleanup helper for artifacts created by reproduce.mjs/run-v11-fixtures.mjs.
// Never touches user plugin directories, D:/mbotapp, commits, or fixture sources.
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const BUNNY_PLUGINS = path.join(REPO_ROOT, "dsh-go/tooling/bunny-plugins");
const RUNTIME_BUNDLE = path.join(REPO_ROOT, "dsh-go/tooling/mobile-runtime-bundle");
const CACHE_ROOT = process.env.V11_FIXTURE_CACHE
  ? path.resolve(process.env.V11_FIXTURE_CACHE)
  : path.join(path.dirname(REPO_ROOT), "mbot-v11-fixtures-cache");
const WORK_ROOT = path.join(CACHE_ROOT, "work-v11");
const TMP_ROOT = path.join(CACHE_ROOT, "tmp");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const removeCache = args.includes("--all") || args.includes("--cache");

const generatedFiles = [
  "official.generated.mjs",
  "bunny-plugins.generated.mjs",
  "mobile.generated.mjs",
  "mobile-notices.generated.txt",
  "account-core.generated.mjs",
  "bunny-account.generated.mjs",
];

const targets = [
  ...generatedFiles.map((f) => path.join(BUNNY_PLUGINS, f)),
  path.join(BUNNY_PLUGINS, "node_modules"),
  path.join(RUNTIME_BUNDLE, "node_modules"),
  WORK_ROOT,
  TMP_ROOT,
];
if (removeCache) targets.push(CACHE_ROOT);

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

for (const target of targets) {
  // Safety: only known worktree/cache paths, never D:/mbotapp or user dirs.
  if (!inside(REPO_ROOT, target) && !inside(CACHE_ROOT, target)) {
    throw Error("refusing to clean outside worktree/cache: " + target);
  }
  if (target === path.join(REPO_ROOT, "dsh-go") || target === REPO_ROOT) throw Error("refusing broad delete");
  if (!fs.existsSync(target)) {
    console.log("absent  " + target);
    continue;
  }
  console.log((dryRun ? "would-remove " : "remove  ") + target);
  if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
}
if (removeCache && !dryRun && fs.existsSync(path.join(path.dirname(REPO_ROOT), "mbot-v11-fixtures-cache"))) {
  // CACHE_ROOT itself may be primary; nothing else to remove.
}
console.log(dryRun ? "dry-run complete" : "cleanup complete");
