// SPDX-License-Identifier: AGPL-3.0-only
// Read-only product/tooling metadata helpers for the V15 reports acceptance suite.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, statSync} from 'node:fs';
import {join, resolve, basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const BASELINE_SHA = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
export const OFFICIAL_SHA = '83d6ef829e74471eef2ab0adfac9fad361c71967';
export const TOOL_VERSION = 'v15-reports/1.0.0';

export const MODULE_PATHS = Object.freeze({
  chiefWake: 'dsh-go/tooling/android-node-probe/bunny-chief-wake.mjs',
  wakeRuntime: 'dsh-go/tooling/android-node-probe/bunny-wake-runtime.mjs',
  chiefDelivery: 'dsh-go/tooling/android-node-probe/bunny-chief-delivery.mjs',
  chiefEvidence: 'dsh-go/tooling/android-node-probe/bunny-chief-evidence.mjs',
  chiefPolicy: 'dsh-go/tooling/android-node-probe/bunny-chief-policy.mjs',
  reports: 'dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs',
  workbench: 'dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs',
  schedules: 'dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs',
  scheduler: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs',
  preview: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
});

export function resolveRoot(input) {
  const root = resolve(input || '.');
  if (!existsSync(join(root, 'dsh-go', 'AGENTS.md'))) {
    throw new Error('product_root_missing: ' + root);
  }
  return root;
}

export function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch {
    return null;
  }
}

export function productMeta(root) {
  const head = git(root, ['rev-parse', 'HEAD']);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const tree = git(root, ['rev-parse', 'HEAD^{tree}']);
  const status = git(root, ['status', '--porcelain']);
  const dirty = status === null ? null : status.split('\n').filter(Boolean);
  return {
    basename: basename(root), head, branch, tree,
    baseline: BASELINE_SHA,
    baselineMatches: head === BASELINE_SHA,
    dirtyFileCount: dirty === null ? null : dirty.length,
    dirtySample: (dirty || []).slice(0, 8),
    gitVersion: git(root, ['--version']),
  };
}

export const IMPORT_KEYS = Object.freeze([
  'chiefWake', 'wakeRuntime', 'chiefPolicy', 'reports', 'workbench', 'schedules',
]);

export async function loadProduct(root, keys = IMPORT_KEYS) {
  const out = {};
  for (const key of keys) {
    const rel = MODULE_PATHS[key];
    if (!rel) throw new Error('unknown_product_module: ' + key);
    const path = join(root, rel);
    if (!existsSync(path)) throw new Error('missing_product_module: ' + rel);
    out[key] = await import(pathToFileURL(path).href);
  }
  return out;
}

export function readRel(root, rel) {
  return readFileSync(join(root, rel), 'utf8');
}

export function lineOf(text, needle, startLine = 1) {
  const lines = text.split('\n');
  const index = lines.findIndex((line, i) => i + 1 >= startLine && line.includes(needle));
  return index < 0 ? null : index + 1;
}

export function linesContaining(text, regex, limit = 20) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    if (regex.test(lines[i])) out.push({line: i + 1, text: lines[i].trim().slice(0, 300)});
  }
  return out;
}

export function fileStats(root, rel) {
  const path = join(root, rel);
  if (!existsSync(path)) return {exists: false};
  const text = readFileSync(path);
  return {
    exists: true, bytes: text.length,
    sha256: createHash('sha256').update(text).digest('hex'),
    lines: text.toString('utf8').split('\n').length,
    mtimeMs: Math.trunc(statSync(path).mtimeMs),
  };
}

export function officialMeta(officialRoot) {
  if (!officialRoot || !existsSync(officialRoot)) return {available: false};
  const head = git(officialRoot, ['rev-parse', 'HEAD']);
  return {available: true, root: officialRoot, head, expected: OFFICIAL_SHA, headMatches: head === OFFICIAL_SHA};
}
