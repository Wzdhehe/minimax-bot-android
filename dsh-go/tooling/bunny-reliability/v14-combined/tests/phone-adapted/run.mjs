#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V14-phone evidence runner. Read-only against the product tree; writes sanitized evidence JSON only.
//
//   node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <repo-root> --expect baseline
//
// --expect baseline : exit 0 only when must-fix negatives are RED and guards are GREEN (V13 baseline)
// --expect fixed    : exit 0 only when every must-fix and guard case is GREEN (post-fix verification)
// --expect none     : exit 0 for any result (just write evidence)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs, resolveProductRoot, nowIso } from './lib/source.mjs';
import { scanProduct } from './lib/static-scan.mjs';
import { modelReport, MODEL_VERSION } from './lib/tick-model.mjs';
import { evaluateNegatives } from './lib/negatives.mjs';

export const TOOL_VERSION = 'v14-phone/1.0.0';

function sha256Of(text) {
  return createHash('sha256').update(text).digest('hex');
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function runAll({ product, out, expect = 'none', label = '' }) {
  const root = resolve(product);
  const facts = scanProduct(root);
  const model = modelReport(facts, [60, 3600]);
  const negatives = evaluateNegatives(facts);
  const sanitizedFacts = JSON.parse(JSON.stringify(facts));
  sanitizedFacts.meta.productRoot = '<product>';
  sanitizedFacts.meta.productBasename = basename(root);

  const env = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuCount: os.cpus().length,
    git: git(['--version'], root),
  };
  const head = sanitizedFacts.meta.head;
  const summary = {
    generatedAt: nowIso(),
    tool: TOOL_VERSION,
    modelVersion: MODEL_VERSION,
    label: label || null,
    expectation: expect,
    environment: env,
    product: {
      basename: basename(root),
      head,
      baseline: sanitizedFacts.meta.baseline,
      baselineMatches: sanitizedFacts.meta.baselineMatches,
    },
    signatures: negatives.summary,
    entry: {
      mainDartEntryLine: facts.entry.mainDartEntryLine,
      phonePluginAddLine: facts.entry.phonePluginAddLine,
      phoneControlGetLine: facts.entry.phoneControlGetLine,
      scheduleWithFixedDelayLine: facts.entry.scheduleWithFixedDelayLine,
      tickLine: facts.entry.tickLine,
      entryGate: facts.behavior.entryGate,
    },
    statusCostPerCompute: facts.behavior.statusCallsPerCompute,
    constants: facts.behavior.constants,
    hostModelNote: 'All counts are source-derived virtual-clock operations or static call-site counts. They are NOT Android runtime measurements, battery use, wakeups or FPS.',
    expectations: {
      baseline: 'must-fix=FAIL, guards=PASS',
      fixed: 'must-fix=PASS, guards=PASS',
      none: 'no exit-code enforcement',
    },
    checks: [],
  };

  if (expect !== 'none') {
    const sig = negatives.summary;
    const ok = expect === 'baseline'
      ? sig.baselineSignature === 'EXPECTED_RED_GREEN'
      : expect === 'fixed'
        ? sig.fixedSignature === 'ALL_GREEN'
        : true;
    summary.checks.push({ name: 'expect:' + expect, ok, detail: expect === 'baseline' ? sig.baselineSignature : sig.fixedSignature });
    summary.exitCode = ok ? 0 : 2;
  } else {
    summary.exitCode = 0;
  }

  if (out) {
    mkdirSync(out, { recursive: true });
    const files = {
      'static-scan.json': JSON.stringify(sanitizedFacts, null, 1) + '\n',
      'tick-model.json': JSON.stringify(model, null, 1) + '\n',
      'negatives.json': JSON.stringify(negatives, null, 1) + '\n',
    };
    files['run-summary.json'] = JSON.stringify(summary, null, 1) + '\n';
    for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text);
    // Include any sibling evidence files already present (e.g. host-measure.json from bench.mjs).
    const names = readdirSync(out).filter((n) => n !== 'SHA256SUMS' && /\.json$/.test(n)).sort();
    const sums = names.map((n) => sha256Of(readFileSync(join(out, n))) + '  ' + n).join('\n') + '\n';
    writeFileSync(join(out, 'SHA256SUMS'), sums);
    summary.evidenceFiles = names.concat(['SHA256SUMS']);
    writeFileSync(join(out, 'run-summary.json'), JSON.stringify(summary, null, 1) + '\n');
  }
  return { facts: sanitizedFacts, model, negatives, summary };
}

function printHuman(result) {
  const { summary, negatives } = result;
  const s = negatives.summary;
  console.log('V14-phone evidence  product=' + summary.product.basename + ' head=' + summary.product.head +
    ' baseline=' + summary.product.baseline + ' baselineMatches=' + summary.product.baselineMatches);
  console.log('must-fix: ' + s.mustFix.passed + ' PASS / ' + s.mustFix.failed + ' FAIL of ' + s.mustFix.total +
    '   guards: ' + s.guards.passed + ' PASS / ' + s.guards.failed + ' FAIL of ' + s.guards.total +
    '   signature=' + s.baselineSignature + ' / ' + s.fixedSignature);
  for (const c of negatives.cases) {
    console.log('  ' + c.id + ' [' + c.kind + '] ' + c.status + '  ' + c.title);
  }
  const h = result.model.scenarios;
  const p = h.preview_off_no_sink.horizons['3600s'];
  const ps = h.preview_off_sink_sdk35.horizons['3600s'];
  console.log('model 3600s: preview_off_no_sink ticks=' + p.ticks + ' status=' + p.statusComputes + ' threadsResidue=' + p.tickerThreadsResidue +
    ' | preview_off_sink_sdk35 ticks=' + ps.ticks + ' status=' + ps.statusComputes + ' globalReads=' + ps.settingsGlobalReads +
    ' pingBinder=' + ps.shizukuPingBinder + ' installSource=' + ps.installSourceInfoReads);
  console.log('expectation=' + summary.expectation + ' exitCode=' + summary.exitCode);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith('run.mjs');
if (isMain) {
  const args = parseArgs();
  const product = resolveProductRoot(args.product);
  const out = args.out ? resolve(args.out) : join(product, 'docs/research/v14-phone/evidence');
  const expect = args.expect || 'none';
  const result = runAll({ product, out, expect, label: args.label || '' });
  printHuman(result);
  process.exit(result.summary.exitCode || 0);
}
