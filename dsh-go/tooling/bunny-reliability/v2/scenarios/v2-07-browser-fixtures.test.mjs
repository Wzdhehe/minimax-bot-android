// SPDX-License-Identifier: AGPL-3.0-only
// V2.3 browser fixtures: drives the production APK-owned bunny-browser.js asset
// in local headless Chromium over self-built fixture pages only. Host-only
// evidence; it does not replace Android WebView device acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../helpers/common.mjs';

const REQUIRED_CASES = [
  'dynamic_dom_invalidation',
  'async_loading_wait',
  'form_submit_boundaries',
  'select_dropdown',
  'iframe_isolation',
  'shadow_dom_isolation',
  'infinite_scroll',
  'link_navigation_guard',
  'download_guard',
  'chinese_input',
  'dialog_and_modal',
  'stale_element_relocation',
  'multi_step_flow',
  'protected_page_handback',
];

test('V2-07 local Chromium browser fixtures cover 14 interaction and isolation cases', { timeout: 240000 }, () => {
  const script = join(REPO_ROOT, 'dsh-go/tooling/bunny-reliability/v2/scenarios/browser/v2-browser-fixtures.py');
  const run = spawnSync('python3', [script], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 200000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env },
  });
  assert.equal(run.error, undefined, 'python3 fixture runner failed to start: ' + (run.error && run.error.message));
  assert.equal(run.signal, null, 'fixture runner was killed by ' + run.signal);
  assert.equal(run.status, 0, 'fixture runner exited with ' + run.status + '\nstdout tail:\n' +
    (run.stdout || '').slice(-2000) + '\nstderr tail:\n' + (run.stderr || '').slice(-2000));
  let report;
  try {
    report = JSON.parse(run.stdout.trim());
  } catch (error) {
    assert.fail('fixture runner stdout was not JSON: ' + error.message + '\n' + (run.stdout || '').slice(0, 500));
  }
  const resultDir = process.env.V2_RESULT_DIR;
  if (resultDir) {
    mkdirSync(resultDir, { recursive: true });
    writeFileSync(join(resultDir, 'browser-fixtures.json'), JSON.stringify(report, null, 2) + '\n');
  }
  const failed = report.cases.filter(item => !item.ok);
  assert.equal(report.ok, true, 'browser fixture failures: ' + failed.map(item => item.name + ': ' + item.error).join('\n'));
  assert.equal(report.totals.failed, 0);
  assert.equal(report.totals.cases, REQUIRED_CASES.length);
  const names = new Set(report.cases.map(item => item.name));
  for (const name of REQUIRED_CASES) assert.ok(names.has(name), 'missing browser fixture case: ' + name);
  assert.match(report.asset, /bunny-browser\.js$/);
  assert.ok(report.assetBytes > 10000, 'production asset was loaded, not a stub');
  assert.equal(report.chromium.includes('.'), true, 'Chromium version recorded');
  console.log('V2BENCH ' + JSON.stringify({
    kind: 'browser-fixtures', chromium: report.chromium, asset: report.asset, assetBytes: report.assetBytes,
    cases: report.totals.cases, pass: report.totals.passed, fail: report.totals.failed, wallMs: report.wallMs,
  }));
});
