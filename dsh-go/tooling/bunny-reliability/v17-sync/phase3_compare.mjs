// SPDX-License-Identifier: AGPL-3.0-only
// Compares baseline/candidate phase3_probe JSON outputs and asserts the candidate
// keeps observable results identical while removing one same-scope aggregate read.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const [baselinePath, candidatePath, ...rest] = process.argv.slice(2);
if (!baselinePath || !candidatePath) throw new Error('usage: node phase3_compare.mjs <baseline.json> <candidate.json> [--out compare.json]');
const outIdx = rest.indexOf('--out');
const outPath = outIdx >= 0 ? rest[outIdx + 1] : null;
const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const cand = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));

const checks = [];
function check(name, condition, detail) {
  checks.push({ name, ok: Boolean(condition), ...(detail !== undefined ? { detail } : {}) });
}

for (const key of ['taskInboxIdleFirst', 'taskInboxIdleSteady', 'taskInboxWaiting']) {
  check('result_identical.' + key, isDeepStrictEqual(base.summary.single[key].result, cand.summary.single[key].result));
  check('bytes_identical.' + key, base.summary.single[key].bytes.median === cand.summary.single[key].bytes.median,
    { baseline: base.summary.single[key].bytes.median, candidate: cand.summary.single[key].bytes.median });
}
for (const key of ['taskInboxIdleFirst', 'taskInboxIdleSteady', 'taskInboxWaiting']) {
  check('statements_reduced.' + key, cand.summary.single[key].statements.median === base.summary.single[key].statements.median - 1,
    { baseline: base.summary.single[key].statements.median, candidate: cand.summary.single[key].statements.median });
}
check('state_unchanged', base.summary.single.stateActive.statements.median === cand.summary.single.stateActive.statements.median &&
  base.summary.single.stateActive.bytes.median === cand.summary.single.stateActive.bytes.median);
check('progress_unchanged', base.summary.single.progress.statements.median === cand.summary.single.progress.statements.median &&
  base.summary.single.progress.bytes.median === cand.summary.single.progress.bytes.median);

for (const name of ['idle60s', 'waitingApproval60s', 'continuousOutput60s']) {
  const b = base.summary.scenarios[name];
  const c = cand.summary.scenarios[name];
  check('scenario_calls_identical.' + name, b.calls === c.calls);
  check('scenario_bytes_identical.' + name, b.totals.bytes.median === c.totals.bytes.median);
  check('scenario_statements_reduced.' + name, c.totals.statements.median < b.totals.statements.median,
    { baseline: b.totals.statements.median, candidate: c.totals.statements.median });
  check('scenario_polls_saved.' + name,
    b.totals.statements.median - c.totals.statements.median === b.byRoute.taskInbox.calls,
    { taskInboxPolls: b.byRoute.taskInbox.calls });
}

const bRetry = base.runs[0].retry;
const cRetry = cand.runs[0].retry;
for (const key of ['statsBefore', 'statsAfterFirst', 'statsAfterSecond', 'postCalls', 'onDeliveredCalls', 'annotatedCalls', 'officialReportCalls', 'deliveredKeys']) {
  check('retry_preserved.' + key, isDeepStrictEqual(bRetry[key], cRetry[key]));
}
check('retry_stats_identical', isDeepStrictEqual(bRetry.firstInbox.result.reports, cRetry.firstInbox.result.reports) &&
  isDeepStrictEqual(bRetry.secondInbox.result.reports, cRetry.secondInbox.result.reports));
check('retry_statements_reduced', cRetry.secondInbox.statements === bRetry.secondInbox.statements - 1,
  { baseline: bRetry.secondInbox.statements, candidate: cRetry.secondInbox.statements });
check('retry_delivered_once', cRetry.onDeliveredCalls === 1 && cRetry.postCalls === 2 && cRetry.statsAfterSecond.pending === 0);

for (const key of ['expiry0First', 'expiry0Second', 'expiry7ExpiredFirst', 'expiry7ExpiredSecond', 'expiry7Fresh']) {
  const b = base.runs[0].sweeps[key];
  const c = cand.runs[0].sweeps[key];
  check('sweep_preserved.' + key, b.statements === c.statements && b.rows === c.rows && b.rowsAfter === c.rowsAfter,
    { baseline: { statements: b.statements, rows: b.rows, rowsAfter: b.rowsAfter }, candidate: { statements: c.statements, rows: c.rows, rowsAfter: c.rowsAfter } });
}
check('sweep_expired_deleted', base.runs[0].sweeps.expiry7ExpiredFirst.rowsBefore === 1 && base.runs[0].sweeps.expiry7ExpiredFirst.rowsAfter === 0);
check('sweep_fresh_kept', base.runs[0].sweeps.expiry7Fresh.rowsAfter === 1);

const result = {
  tool: 'v17-phase3-compare',
  baselineVariant: base.variant,
  candidateVariant: cand.variant,
  baselineRepeats: base.repeats,
  candidateRepeats: cand.repeats,
  ok: checks.every((c) => c.ok),
  failed: checks.filter((c) => !c.ok),
  checks,
  delta: {
    singleTaskInboxIdleSteadyStatements: { baseline: base.summary.single.taskInboxIdleSteady.statements.median, candidate: cand.summary.single.taskInboxIdleSteady.statements.median },
    singleTaskInboxWaitingStatements: { baseline: base.summary.single.taskInboxWaiting.statements.median, candidate: cand.summary.single.taskInboxWaiting.statements.median },
    scenarios: Object.fromEntries(['idle60s', 'waitingApproval60s', 'continuousOutput60s'].map((name) => [name, {
      baselineStatements: base.summary.scenarios[name].totals.statements.median,
      candidateStatements: cand.summary.scenarios[name].totals.statements.median,
      saved: base.summary.scenarios[name].totals.statements.median - cand.summary.scenarios[name].totals.statements.median,
      bytes: base.summary.scenarios[name].totals.bytes.median,
    }])),
  },
};
if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
}
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
