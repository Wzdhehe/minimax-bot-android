#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype runner.
// Usage:
//   node run.mjs                     # run all node:test files
//   node run.mjs --verify-citations  # also validate path:line citations
// Optional: --official=<dir> or OFFICIAL_REF env for the official reference tree.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => !arg.includes('=')));
const options = Object.fromEntries(argv.filter((arg) => arg.startsWith('--') && arg.includes('='))
  .map((arg) => { const index = arg.indexOf('='); return [arg.slice(2, index), arg.slice(index + 1)]; }));

const tests = fs.readdirSync(path.join(HERE, 'tests'))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => path.join(HERE, 'tests', name));

if (tests.length === 0) {
  console.error('no test files found');
  process.exit(1);
}

const testRun = spawnSync(process.execPath, ['--test', '--test-reporter=spec', '--test-concurrency=1', ...tests], {
  cwd: HERE,
  stdio: 'inherit',
});
if (testRun.status !== 0) process.exit(testRun.status ?? 1);

if (flags.has('--verify-citations') || flags.has('--verify')) {
  const citationArgs = [path.join(HERE, 'tools', 'check-citations.mjs'), '--root=' + ROOT];
  if (options.official) citationArgs.push('--official=' + options.official);
  const citationRun = spawnSync(process.execPath, citationArgs, {
    cwd: HERE,
    stdio: 'inherit',
    env: process.env,
  });
  if (citationRun.status !== 0) process.exit(citationRun.status ?? 1);
}
