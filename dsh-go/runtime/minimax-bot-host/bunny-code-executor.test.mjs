// SPDX-License-Identifier: AGPL-3.0-only
// Windows-runnable coverage for the restricted code executor: real CSV run,
// staged outputs, syntax diagnostics, timeout/cancel while the event loop stays
// responsive, mode limits, rerun isolation, readonly inputs and extension
// runtime output validation. No eval/Function/vm is used to run test scripts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createBunnyCodeExecutor, CODE_EXECUTOR_LIMITS } from './bunny-code-executor.mjs';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  });
}

const CSV_SCRIPT = [
  "const lines = inputs['sales.csv'].trim().split('\\n');",
  "const header = lines[0].split(',');",
  'let total = 0;',
  'let count = 0;',
  'for (const row of lines.slice(1)) {',
  "  const cells = row.split(',');",
  '  const qty = Number(cells[1]);',
  '  const price = Number(cells[2]);',
  '  total += qty * price;',
  '  count += 1;',
  '  print(cells[0], qty * price);',
  '}',
  "writeOutput('summary.txt', 'count=' + count + ' total=' + total + '\\n');",
  'return { rows: count, total: total };',
].join('\n');

test('CSV sum executes for real, records metadata and stages outputs until discard', async () => {
  const executor = createBunnyCodeExecutor();
  assert.deepEqual(executor.listRuntimes(), ['javascript']);
  assert.equal(Object.isFrozen(CODE_EXECUTOR_LIMITS), true);
  const csv = 'item,qty,price\napple,2,3.5\nbanana,3,1.25\n';
  const record = await executor.execute({
    script: CSV_SCRIPT,
    inputs: { 'sales.csv': csv },
    runId: 'run_csv_1',
  });
  assert.equal(record.runId, 'run_csv_1');
  assert.equal(record.runtime, 'javascript');
  assert.equal(record.status, 'succeeded');
  assert.equal(record.ok, true);
  assert.equal(record.error, null);
  assert.equal(record.discarded, false);
  assert.equal(typeof record.durationMs, 'number');
  assert.ok(record.durationMs >= 0);
  assert.deepEqual(record.script, { bytes: Buffer.byteLength(CSV_SCRIPT, 'utf8'), sha256: sha(CSV_SCRIPT) });
  assert.deepEqual(record.inputs, [{ name: 'sales.csv', bytes: Buffer.byteLength(csv, 'utf8'), sha256: sha(csv) }]);
  assert.deepEqual(record.result, { rows: 2, total: 10.75 });
  assert.equal(record.stdout, 'apple 7\nbanana 3.75');
  assert.equal(record.outputs.length, 1);
  assert.deepEqual(record.outputs[0], {
    name: 'summary.txt', mime: 'text/plain',
    bytes: Buffer.byteLength('count=2 total=10.75\n', 'utf8'),
    sha256: sha('count=2 total=10.75\n'),
  });
  assert.ok(record.usage.steps > 0);
  assert.ok(record.usage.memoryBytes > 0);
  assert.equal(record.usage.logBytes, 18);
  assert.equal(record.usage.outputBytes, 20);

  const output = executor.readOutput('run_csv_1', 'summary.txt');
  assert.deepEqual(output, {
    name: 'summary.txt', mime: 'text/plain', bytes: 20,
    sha256: sha('count=2 total=10.75\n'), content: 'count=2 total=10.75\n',
  });
  assert.equal(executor.readOutput('run_csv_1', '../summary.txt'), null);
  assert.equal(executor.readOutput('run_csv_1', 'missing.txt'), null);
  assert.equal(executor.readOutput('unknown', 'summary.txt'), null);
  assert.equal(executor.getRecord('unknown'), null);
  assert.equal(executor.cancel('unknown'), false);

  const snapshot = executor.getRecord('run_csv_1');
  assert.deepEqual(snapshot, record);
  snapshot.status = 'failed';
  snapshot.outputs.length = 0;
  assert.equal(executor.getRecord('run_csv_1').status, 'succeeded');
  assert.equal(executor.getRecord('run_csv_1').outputs.length, 1);

  assert.equal(executor.discard('run_csv_1'), true);
  assert.equal(executor.readOutput('run_csv_1', 'summary.txt'), null);
  const discarded = executor.getRecord('run_csv_1');
  assert.equal(discarded.discarded, true);
  assert.equal(discarded.outputs.length, 1);
  assert.equal(executor.discard('run_csv_1'), true);
  assert.equal(executor.discard('unknown'), false);
  assert.equal(executor.cancel('run_csv_1'), false);

  executor.close();
  executor.close();
  await rejectsCode(executor.execute({ script: 'return 1;' }), 'bunny_code_unavailable');
  assert.throws(() => executor.registerRuntime('extra', { execute: () => ({ ok: true }) }), (error) => error.code === 'bunny_code_unavailable');
  assert.equal(executor.getRecord('run_csv_1'), null);
  assert.equal(executor.readOutput('run_csv_1', 'summary.txt'), null);
  assert.equal(executor.discard('run_csv_1'), false);
});

test('monthly CSV aggregation writes staged CSV and JSON reports', async () => {
  const executor = createBunnyCodeExecutor();
  const csv = [
    'month,item,amount',
    '2026-01,a,10',
    '2026-01,b,2.5',
    '2026-02,c,7.5',
    '2026-03,d,1',
    '2026-03,e,4',
  ].join('\n') + '\n';
  const script = [
    "const rows = inputs['sales.csv'].trim().split('\\n').slice(1);",
    'const sums = {};',
    'for (const row of rows) {',
    "  const cells = row.split(',');",
    '  const month = cells[0];',
    '  const amount = Number(cells[2]);',
    '  if (sums[month] === undefined) sums[month] = 0;',
    '  sums[month] += amount;',
    '}',
    'const months = Object.keys(sums).sort();',
    "let lines = ['month,total'];",
    'let grand = 0;',
    'for (const month of months) {',
    "  lines.push(month + ',' + sums[month].toFixed(2));",
    '  grand += sums[month];',
    '}',
    "writeOutput('report/monthly.csv', lines.join('\\n') + '\\n');",
    "writeOutput('report/summary.json', JSON.stringify({ months: months.length, grand: grand }));",
    'return { months: months.length, grand: grand };',
  ].join('\n');
  const record = await executor.execute({ script, inputs: { 'sales.csv': csv }, runId: 'run_monthly' });
  assert.equal(record.ok, true, JSON.stringify(record.error));
  assert.deepEqual(record.result, { months: 3, grand: 25 });
  assert.deepEqual(record.outputs.map((item) => [item.name, item.mime]), [
    ['report/monthly.csv', 'text/csv'],
    ['report/summary.json', 'application/json'],
  ]);
  assert.equal(executor.readOutput('run_monthly', 'report/monthly.csv').content,
    'month,total\n2026-01,12.50\n2026-02,7.50\n2026-03,5.00\n');
  assert.deepEqual(JSON.parse(executor.readOutput('run_monthly', 'report/summary.json').content), { months: 3, grand: 25 });
  assert.equal(executor.readOutput('run_monthly', 'report/monthly.csv').sha256,
    sha('month,total\n2026-01,12.50\n2026-02,7.50\n2026-03,5.00\n'));
});

test('syntax errors expose line and column and publish nothing', async () => {
  const executor = createBunnyCodeExecutor();
  const record = await executor.execute({ script: 'const x = 1;\nconst y = ;\n', runId: 'run_syntax' });
  assert.equal(record.status, 'failed');
  assert.equal(record.ok, false);
  assert.equal(record.result, null);
  assert.equal(record.stdout, '');
  assert.deepEqual(record.outputs, []);
  assert.equal(record.error.code, 'syntax_error');
  assert.equal(record.error.name, 'SyntaxError');
  assert.equal(record.error.line, 2);
  assert.ok(record.error.column > 0);
  assert.equal(record.error.message, 'Unexpected token');
  assert.deepEqual(record.usage, { steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 });
  assert.equal(executor.readOutput('run_syntax', 'any.txt'), null);
  assert.equal(executor.getRecord('run_syntax').status, 'failed');
});

test('runtime throws and errors stay bounded, visible and unpublished', async () => {
  const executor = createBunnyCodeExecutor();
  const thrown = await executor.execute({ script: "throw { message: 'bad input' };", runId: 'run_throw' });
  assert.equal(thrown.status, 'failed');
  assert.equal(thrown.error.code, 'runtime_error');
  assert.equal(thrown.error.name, 'Error');
  assert.equal(thrown.error.message, 'bad input');
  assert.deepEqual(thrown.outputs, []);

  const missing = await executor.execute({ script: 'const n = missingName;', runId: 'run_missing' });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.error.code, 'runtime_error');
  assert.equal(missing.error.name, 'ReferenceError');
  assert.equal(missing.error.message, 'missingName is not defined');
  assert.equal(missing.error.line, 1);
  assert.ok(missing.error.column > 0);

  const partial = await executor.execute({
    script: "print('before'); writeOutput('partial.txt', 'keep?'); throw 'nope';",
    runId: 'run_partial',
  });
  assert.equal(partial.status, 'failed');
  assert.equal(partial.error.message, 'nope');
  assert.equal(partial.stdout, 'before');
  assert.deepEqual(partial.outputs, []);
  assert.equal(executor.readOutput('run_partial', 'partial.txt'), null);
  assert.equal(executor.getRecord('run_partial').outputs.length, 0);

  const control = await executor.execute({ script: "throw 'line one\\nline two';", runId: 'run_control' });
  assert.equal(control.status, 'failed');
  assert.equal(control.error.message, 'line one line two');
});

test('inputs are readonly and host capabilities are unavailable', async () => {
  const executor = createBunnyCodeExecutor();
  const csv = 'a,b\n1,2\n';
  const original = await executor.execute({
    script: "return inputs['data.csv'];",
    inputs: { 'data.csv': csv },
    runId: 'run_readonly_ok',
  });
  assert.equal(original.ok, true);
  assert.equal(original.result, csv);

  const assign = await executor.execute({
    script: "inputs['data.csv'] = 'changed'; return inputs['data.csv'];",
    inputs: { 'data.csv': csv },
    runId: 'run_readonly_assign',
  });
  assert.equal(assign.status, 'failed');
  assert.equal(assign.error.code, 'runtime_error');
  assert.equal(assign.error.name, 'TypeError');
  assert.match(assign.error.message, /read-only/);

  const merge = await executor.execute({
    script: "Object.assign(inputs, { extra: 'x' }); return 1;",
    inputs: { 'data.csv': csv },
    runId: 'run_readonly_merge',
  });
  assert.equal(merge.status, 'failed');
  assert.equal(merge.error.name, 'TypeError');

  const cases = [
    ["return eval('1 + 1');", 'runtime_error', /eval is not defined/],
    ["return Function('return 1')();", 'runtime_error', /Function is not defined/],
    ["return require('node:fs');", 'runtime_error', /require is not defined/],
    ['return process.env;', 'runtime_error', /process is not defined/],
    ['return globalThis;', 'runtime_error', /globalThis is not defined/],
    ['return this;', 'syntax_error', /./],
    ['return new Date();', 'syntax_error', /./],
    ['const o = {}; return o.constructor;', 'runtime_error', /not allowed/],
    ["const o = {}; return o['__proto__'];", 'runtime_error', /not allowed/],
    ['return 1; delete inputs;', 'syntax_error', /./],
    ['function* g() { yield 1; }', 'syntax_error', /./],
    ['switch (1) { default: return 2; }', 'syntax_error', /./],
  ];
  for (let index = 0; index < cases.length; index++) {
    const [script, code, pattern] = cases[index];
    const record = await executor.execute({ script, runId: 'run_denied_' + index });
    assert.equal(record.ok, false, script);
    assert.equal(record.status, 'failed', script);
    assert.equal(record.error.code, code, script);
    assert.match(record.error.message, pattern, script);
    assert.deepEqual(record.outputs, [], script);
    assert.equal(record.result, null, script);
  }
});

test('supported language subset covers arrays, JSON, destructuring, spread and templates', async () => {
  const executor = createBunnyCodeExecutor();
  const script = [
    "const raw = inputs['nums.txt'].trim().split(',').map((x) => Number(x.trim()));",
    'const doubled = raw.map((n) => n * 2);',
    'const sorted = doubled.slice().sort((a, b) => a - b);',
    'const total = raw.reduce((acc, n) => acc + n, 0);',
    'const [first, second = 0, ...rest] = sorted;',
    "const { sum, label = 'default' } = { sum: total };",
    "let summary = '';",
    'for (let i = 0; i < sorted.length; i += 1) {',
    "  if (i > 0) summary += '-';",
    '  summary += String(sorted[i]);',
    '}',
    'const parsed = JSON.parse(\'{"items":[{"name":"x"},{"name":"y"}]}\');',
    "const names = parsed.items.map((item) => item.name).join(',');",
    "const template = 'total=' + total;",
    "const maybe = parsed.missing?.value ?? 'fallback';",
    "writeOutput('out/report.json', JSON.stringify({ total, sorted, names }, null, 2));",
    'return { total, first, second, rest, sum, label, summary, names, template, maybe, max: Math.max(...sorted), keys: Object.keys(parsed.items[0]) };',
  ].join('\n');
  const record = await executor.execute({ script, inputs: { 'nums.txt': '3, 1, 2' }, runId: 'run_lang' });
  assert.equal(record.ok, true, JSON.stringify(record.error));
  assert.deepEqual(record.result, {
    total: 6, first: 2, second: 4, rest: [6], sum: 6, label: 'default',
    summary: '2-4-6', names: 'x,y', template: 'total=6', maybe: 'fallback',
    max: 6, keys: ['name'],
  });
  const report = executor.readOutput('run_lang', 'out/report.json');
  assert.equal(report.mime, 'application/json');
  assert.deepEqual(JSON.parse(report.content), { total: 6, sorted: [2, 4, 6], names: 'x,y' });
  assert.match(report.content, /\n  "total": 6,/);

  const tick = String.fromCharCode(96);
  const templateScript = 'const who = "world";\nconst n = 2;\nreturn ' + tick + 'hello ' + '$' + '{who} x' + '$' + '{n + 1}' + tick + ';';
  const templateRecord = await executor.execute({ script: templateScript, runId: 'run_template' });
  assert.equal(templateRecord.ok, true, JSON.stringify(templateRecord.error));
  assert.equal(templateRecord.result, 'hello world x3');
});

test('timeout stops an infinite loop while timers and the main loop stay responsive', async () => {
  const executor = createBunnyCodeExecutor();
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 5);
  const started = Date.now();
  let record;
  try {
    record = await executor.execute({
      script: 'while (true) {}',
      timeoutMs: 30,
      limits: { sliceMs: 4 },
      runId: 'run_timeout',
    });
  } finally {
    clearInterval(timer);
  }
  const elapsed = Date.now() - started;
  assert.equal(record.status, 'failed');
  assert.equal(record.ok, false);
  assert.equal(record.error.code, 'timeout');
  assert.equal(record.error.message, 'Script timed out');
  assert.deepEqual(record.outputs, []);
  assert.ok(elapsed >= 15 && elapsed < 2000, 'elapsed=' + elapsed);
  assert.ok(ticks >= 1, 'event loop timer should fire during cooperative yielding, ticks=' + ticks);
});

test('cancel and AbortSignal stop running scripts and suppress outputs', async () => {
  const executor = createBunnyCodeExecutor();
  const started = Date.now();
  const run = executor.execute({
    script: "writeOutput('ripped.txt', 'never'); while (true) {}",
    timeoutMs: 5000,
    limits: { sliceMs: 4 },
    runId: 'run_cancel',
  });
  await delay(15);
  assert.equal(executor.discard('run_cancel'), false);
  assert.equal(executor.cancel('run_cancel'), true);
  assert.equal(executor.cancel('run_cancel'), false);
  const record = await run;
  assert.ok(Date.now() - started < 2000);
  assert.equal(record.status, 'cancelled');
  assert.equal(record.ok, false);
  assert.equal(record.error.code, 'aborted');
  assert.equal(record.error.message, 'Script was stopped');
  assert.equal(record.result, null);
  assert.deepEqual(record.outputs, []);
  assert.equal(executor.readOutput('run_cancel', 'ripped.txt'), null);
  assert.equal(executor.cancel('run_cancel'), false);

  const controller = new AbortController();
  const abortRun = executor.execute({
    script: 'while (true) {}',
    timeoutMs: 5000,
    limits: { sliceMs: 4 },
    signal: controller.signal,
    runId: 'run_abort',
  });
  await delay(15);
  controller.abort();
  const aborted = await abortRun;
  assert.equal(aborted.status, 'cancelled');
  assert.equal(aborted.error.code, 'aborted');
  assert.deepEqual(aborted.outputs, []);

  const pre = new AbortController();
  pre.abort();
  const preRun = await executor.execute({
    script: 'while (true) {}',
    signal: pre.signal,
    runId: 'run_pre_aborted',
  });
  assert.equal(preRun.status, 'cancelled');
  assert.equal(preRun.error.code, 'aborted');
  assert.deepEqual(preRun.usage, { steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 });
  assert.equal(preRun.durationMs, 0);
  assert.equal(executor.cancel('run_pre_aborted'), false);
});

test('close aborts active runs and releases staged data', async () => {
  const executor = createBunnyCodeExecutor();
  const running = executor.execute({
    script: 'while (true) {}',
    timeoutMs: 5000,
    limits: { sliceMs: 4 },
    runId: 'run_close',
  });
  await delay(15);
  executor.close();
  const record = await running;
  assert.equal(record.status, 'cancelled');
  assert.equal(record.error.code, 'aborted');
  assert.equal(executor.getRecord('run_close'), null);
  await rejectsCode(executor.execute({ script: 'return 1;' }), 'bunny_code_unavailable');
});

test('step, memory, output, log and result limits report clear errors', async () => {
  const executor = createBunnyCodeExecutor();
  const step = await executor.execute({
    script: 'let i = 0; while (i < 10000) { i = i + 1; } return i;',
    limits: { maxSteps: 100 },
    runId: 'run_step_limit',
  });
  assert.equal(step.status, 'failed');
  assert.equal(step.error.code, 'step_limit');
  assert.equal(step.error.message, 'Script exceeded the step limit');
  assert.ok(step.usage.steps > 100);

  const memory = await executor.execute({
    script: "let s = 'x'; for (let i = 0; i < 20; i += 1) { s = s + s; } return s;",
    limits: { maxMemoryBytes: 4096, maxStringLength: 1000 },
    runId: 'run_memory_limit',
  });
  assert.equal(memory.status, 'failed');
  assert.equal(memory.error.code, 'memory_limit');
  assert.equal(memory.error.message, 'Script exceeded the memory limit');

  const files = await executor.execute({
    script: "writeOutput('a.txt', '1'); writeOutput('b.txt', '2'); return 1;",
    limits: { maxOutputFiles: 1 },
    runId: 'run_file_limit',
  });
  assert.equal(files.status, 'failed');
  assert.equal(files.error.code, 'output_limit');
  assert.deepEqual(files.outputs, []);
  assert.equal(executor.readOutput('run_file_limit', 'a.txt'), null);

  const bytes = await executor.execute({
    script: "writeOutput('a.txt', '12345'); writeOutput('b.txt', '67890'); return 1;",
    limits: { maxOutputBytes: 8 },
    runId: 'run_bytes_limit',
  });
  assert.equal(bytes.status, 'failed');
  assert.equal(bytes.error.code, 'output_limit');
  assert.equal(executor.readOutput('run_bytes_limit', 'a.txt'), null);

  const overwrite = await executor.execute({
    script: "writeOutput('a.txt', '12345'); writeOutput('a.txt', '67'); return 1;",
    limits: { maxOutputFiles: 1, maxOutputBytes: 10 },
    runId: 'run_overwrite',
  });
  assert.equal(overwrite.ok, true);
  assert.equal(overwrite.outputs.length, 1);
  assert.equal(overwrite.outputs[0].bytes, 2);
  assert.equal(executor.readOutput('run_overwrite', 'a.txt').content, '67');

  const logLines = await executor.execute({
    script: "print('a'); print('b'); print('c'); return 1;",
    limits: { maxLogLines: 2 },
    runId: 'run_log_lines',
  });
  assert.equal(logLines.status, 'failed');
  assert.equal(logLines.error.code, 'output_limit');
  assert.equal(logLines.stdout, 'a\nb');

  const logBytes = await executor.execute({
    script: "print('abcdef'); return 1;",
    limits: { maxLogBytes: 5 },
    runId: 'run_log_bytes',
  });
  assert.equal(logBytes.status, 'failed');
  assert.equal(logBytes.error.code, 'output_limit');
  assert.deepEqual(logBytes.outputs, []);

  const truncated = await executor.execute({
    script: "return 'x'.repeat(5000);",
    limits: { maxResultBytes: 100 },
    runId: 'run_result_limit',
  });
  assert.equal(truncated.ok, true);
  assert.equal(typeof truncated.result, 'string');
  assert.ok(truncated.result.length <= 103);
  assert.match(truncated.result, /\.\.\.$/);

  const multibyte = await executor.execute({
    script: "return '\u4f60'.repeat(100);",
    limits: { maxResultBytes: 50 },
    runId: 'run_multibyte_result',
  });
  assert.equal(multibyte.ok, true, JSON.stringify(multibyte.error));
  assert.equal(typeof multibyte.result, 'string');
  assert.ok(Buffer.byteLength(multibyte.result, 'utf8') <= 50);
  assert.match(multibyte.result, /\.\.\.$/);
});

test('request limits can only tighten executor caps', async () => {
  const executor = createBunnyCodeExecutor({ limits: { maxSteps: 80 } });
  const record = await executor.execute({
    script: 'let i = 0; while (i < 10000) { i = i + 1; } return i;',
    limits: { maxSteps: 99999999 },
    runId: 'run_clamped',
  });
  assert.equal(record.status, 'failed');
  assert.equal(record.error.code, 'step_limit');
  assert.ok(record.usage.steps > 80 && record.usage.steps <= 81);

  const small = createBunnyCodeExecutor({ limits: { maxScriptBytes: 32 } });
  await rejectsCode(small.execute({ script: 'return "' + 'x'.repeat(40) + '";' }), 'bunny_code_invalid');
  const huge = createBunnyCodeExecutor();
  await rejectsCode(huge.execute({ script: '//' + 'x'.repeat(65536) }), 'bunny_code_invalid');
});

test('reruns stay isolated and failed runs never publish staged outputs', async () => {
  const executor = createBunnyCodeExecutor();
  const first = await executor.execute({ script: "writeOutput('a.txt', 'first'); return 1;", runId: 'run_a' });
  const second = await executor.execute({ script: "writeOutput('a.txt', 'second'); return 2;", runId: 'run_b' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(executor.readOutput('run_a', 'a.txt').content, 'first');
  assert.equal(executor.readOutput('run_b', 'a.txt').content, 'second');
  assert.notEqual(executor.readOutput('run_a', 'a.txt').sha256, executor.readOutput('run_b', 'a.txt').sha256);

  const failed = await executor.execute({
    script: "writeOutput('a.txt', 'bad'); throw 'failed';",
    runId: 'run_c',
  });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.outputs, []);
  assert.equal(executor.readOutput('run_c', 'a.txt'), null);
  assert.equal(executor.readOutput('run_a', 'a.txt').content, 'first');
  assert.equal(executor.readOutput('run_b', 'a.txt').content, 'second');

  const retry = await executor.execute({ script: "writeOutput('a.txt', 'fixed'); return 'ok';", runId: 'run_d' });
  assert.equal(retry.status, 'succeeded');
  assert.equal(executor.readOutput('run_d', 'a.txt').content, 'fixed');
  assert.equal(executor.readOutput('run_b', 'a.txt').content, 'second');
});

test('invalid options, requests, inputs and duplicate run ids are rejected', async () => {
  assert.throws(() => createBunnyCodeExecutor('x'), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ extra: 1 }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ limits: { nope: 1 } }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ limits: { timeoutMs: 0 } }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ limits: { timeoutMs: 1.5 } }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ limits: { maxConcurrent: 2, maxRetainedRuns: 1 } }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => createBunnyCodeExecutor({ runtimes: 'nope' }), (error) => error.code === 'bunny_code_invalid');

  const executor = createBunnyCodeExecutor({
    limits: { maxScriptBytes: 64, maxInputCount: 2, maxInputBytes: 10, maxConcurrent: 1, maxRetainedRuns: 2 },
  });
  const invalidRequests = [
    null,
    [],
    'return 1;',
    {},
    { script: 1 },
    { script: 'return 1;', extra: true },
    { script: 'return 1;', callTool: 'nope' },
    { script: 'return 1;', runtime: 'Bad Id' },
    { script: 'return 1;', runtime: 'missing' },
    { script: 'x'.repeat(65) },
    { script: 'return 1;', inputs: null },
    { script: 'return 1;', inputs: [] },
    { script: 'return 1;', inputs: { 'a.txt': 1 } },
    { script: 'return 1;', inputs: { '../a.txt': 'x' } },
    { script: 'return 1;', inputs: { '/a.txt': 'x' } },
    { script: 'return 1;', inputs: { 'a\\b.txt': 'x' } },
    { script: 'return 1;', inputs: { 'a:b.txt': 'x' } },
    { script: 'return 1;', inputs: { ' a.txt': 'x' } },
    { script: 'return 1;', inputs: { 'a.txt': 'x', 'b.txt': 'y', 'c.txt': 'z' } },
    { script: 'return 1;', inputs: { 'a.txt': '12345678901' } },
    { script: 'return 1;', limits: 'small' },
    { script: 'return 1;', limits: { unknown: 10 } },
    { script: 'return 1;', limits: { maxScriptBytes: 10 } },
    { script: 'return 1;', limits: { timeoutMs: 0 } },
    { script: 'return 1;', timeoutMs: 0 },
    { script: 'return 1;', timeoutMs: 1.5 },
    { script: 'return 1;', signal: {} },
    { script: 'return 1;', runId: 'bad id' },
    { script: 'return 1;', runId: 'bad/id' },
    { script: 'return 1;', runId: 'x'.repeat(65) },
  ];
  for (const request of invalidRequests) {
    if (request && request.runtime === 'missing') {
      await rejectsCode(executor.execute(request), 'bunny_code_runtime_unknown');
    } else {
      await rejectsCode(executor.execute(request), 'bunny_code_invalid');
    }
  }
  const protoInputs = JSON.parse('{"__proto__":"x"}');
  await rejectsCode(executor.execute({ script: 'return inputs;', inputs: protoInputs }), 'bunny_code_invalid');

  const ok = await executor.execute({ script: 'return 1;', runId: 'dup' });
  assert.equal(ok.ok, true);
  await rejectsCode(executor.execute({ script: 'return 2;', runId: 'dup' }), 'bunny_code_invalid');
});

test('concurrency cap rejects overlapping runs and frees the slot after cancel', async () => {
  const executor = createBunnyCodeExecutor({ limits: { maxConcurrent: 1, maxRetainedRuns: 4 } });
  const long = executor.execute({
    script: 'while (true) {}',
    timeoutMs: 5000,
    limits: { sliceMs: 4 },
    runId: 'run_long',
  });
  await delay(10);
  await rejectsCode(executor.execute({ script: 'return 1;', runId: 'run_second' }), 'bunny_code_busy');
  assert.equal(executor.cancel('run_long'), true);
  const cancelled = await long;
  assert.equal(cancelled.status, 'cancelled');
  const next = await executor.execute({ script: 'return 2;', runId: 'run_second' });
  assert.equal(next.ok, true);
  assert.equal(next.result, 2);
});

test('retention cap evicts oldest completed runs while discard clears staged outputs', async () => {
  const executor = createBunnyCodeExecutor({ limits: { maxRetainedRuns: 2 } });
  for (const id of ['r1', 'r2', 'r3']) {
    const record = await executor.execute({
      script: "writeOutput('a.txt', '" + id + "'); return '" + id + "';",
      runId: id,
    });
    assert.equal(record.ok, true);
  }
  assert.equal(executor.getRecord('r1'), null);
  assert.equal(executor.readOutput('r1', 'a.txt'), null);
  assert.equal(executor.readOutput('r2', 'a.txt').content, 'r2');
  assert.equal(executor.readOutput('r3', 'a.txt').content, 'r3');
  assert.equal(executor.discard('r2'), true);
  assert.equal(executor.readOutput('r2', 'a.txt'), null);
  assert.equal(executor.getRecord('r2').discarded, true);
  assert.equal(executor.getRecord('r2').outputs.length, 1);
  assert.equal(executor.readOutput('r3', 'a.txt').content, 'r3');
});

test('retention cap skips active runs and keeps them cancellable', async () => {
  const executor = createBunnyCodeExecutor({
    limits: { maxRetainedRuns: 2 },
    runtimes: [{
      id: 'waiter',
      execute: (context) => (context.script === 'wait'
        ? new Promise(() => {})
        : { ok: true, result: 1, stdout: '', outputs: [] }),
    }],
  });
  const first = await executor.execute({ script: 'return 1;', runId: 'kept_done1' });
  assert.equal(first.ok, true);
  const pending = executor.execute({ runtime: 'waiter', script: 'wait', runId: 'kept_active' });
  await delay(5);
  const second = await executor.execute({ script: 'return 2;', runId: 'kept_done2' });
  assert.equal(second.ok, true);
  assert.equal(executor.getRecord('kept_done1'), null);
  assert.equal(executor.getRecord('kept_active'), null);
  assert.equal(executor.cancel('kept_active'), true);
  const cancelled = await pending;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error.code, 'aborted');
  assert.equal(executor.getRecord('kept_done2').ok, true);
  assert.equal(executor.getRecord('kept_active').status, 'cancelled');
});

test('extension runtime registry validates ids and runs host-provided runtimes', async () => {
  const executor = createBunnyCodeExecutor();
  assert.throws(() => executor.registerRuntime('Upper', { execute: () => ({ ok: true }) }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => executor.registerRuntime('x y', { execute: () => ({ ok: true }) }), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => executor.registerRuntime('upper', null), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => executor.registerRuntime('upper', {}), (error) => error.code === 'bunny_code_invalid');
  assert.throws(() => executor.registerRuntime('javascript', { execute: () => ({ ok: true }) }), (error) => error.code === 'bunny_code_invalid');

  let seen = null;
  executor.registerRuntime('upper', {
    execute: async (context) => {
      seen = context;
      return {
        ok: true,
        result: { text: context.inputs['a.txt'].toUpperCase() },
        stdout: 'ok',
        outputs: [{ name: 'out/upper.txt', content: 'HELLO' }],
        usage: { steps: 5, memoryBytes: 99, logBytes: 2, outputBytes: 5, ignored: 123 },
      };
    },
  });
  assert.throws(() => executor.registerRuntime('upper', { execute: () => ({ ok: true }) }), (error) => error.code === 'bunny_code_invalid');
  assert.deepEqual(executor.listRuntimes(), ['javascript', 'upper']);

  const record = await executor.execute({
    runtime: 'upper',
    script: 'return inputs.a;',
    inputs: { 'a.txt': 'hello' },
    timeoutMs: 500,
    runId: 'run_upper',
  });
  assert.equal(record.runtime, 'upper');
  assert.equal(record.status, 'succeeded');
  assert.equal(record.ok, true);
  assert.deepEqual(record.result, { text: 'HELLO' });
  assert.equal(record.stdout, 'ok');
  assert.deepEqual(record.outputs, [{
    name: 'out/upper.txt', mime: 'text/plain', bytes: 5, sha256: sha('HELLO'),
  }]);
  assert.deepEqual(record.usage, { steps: 5, memoryBytes: 99, logBytes: 2, outputBytes: 5 });
  assert.equal(executor.readOutput('run_upper', 'out/upper.txt').content, 'HELLO');
  assert.equal(seen.script, 'return inputs.a;');
  assert.equal(seen.inputs['a.txt'], 'hello');
  assert.equal(Object.isFrozen(seen.inputs), true);
  assert.equal(seen.limits.timeoutMs, 500);
  assert.ok(seen.limits.maxSteps > 0);
  assert.equal(seen.signal.aborted, false);
  assert.equal(seen.runtime, 'upper');

  const custom = createBunnyCodeExecutor({
    limits: { maxLogBytes: 10, maxLogLines: 2, maxResultBytes: 100, maxOutputBytes: 5, maxOutputFiles: 2 },
    runtimes: [{
      id: 'weird',
      execute: (context) => {
        if (context.script === 'bigout') return { ok: true, result: 1, stdout: '', outputs: [{ name: 'a.txt', content: '123456' }] };
        if (context.script === 'manyout') return { ok: true, result: 1, stdout: '', outputs: [{ name: 'a.txt', content: 'a' }, { name: 'b.txt', content: 'b' }, { name: 'c.txt', content: 'c' }] };
        if (context.script === 'badpath') return { ok: true, result: 1, stdout: '', outputs: [{ name: '../evil.txt', content: 'x' }] };
        if (context.script === 'dup') return { ok: true, result: 1, stdout: '', outputs: [{ name: 'a.txt', content: 'x' }, { name: 'a.txt', content: 'y' }] };
        if (context.script === 'nonstring') return { ok: true, result: 1, stdout: '', outputs: [{ name: 'a.txt', content: 123 }] };
        if (context.script === 'notarray') return { ok: true, result: 1, stdout: '', outputs: 'nope' };
        if (context.script === 'badstdout') return { ok: true, result: 1, stdout: 123, outputs: [] };
        if (context.script === 'null') return null;
        if (context.script === 'okstring') return { ok: 'yes', result: 1, stdout: '', outputs: [] };
        if (context.script === 'throws') throw new Error('secret host detail C:\\private');
        if (context.script === 'failed') return { ok: false, error: { code: 'weird', name: 'Bad Name!', message: 'bad  thing\u0000', line: -3, column: 'x' }, stdout: 'log', outputs: [{ name: 'x.txt', content: 'x' }], usage: { steps: 2 } };
        if (context.script === 'aborted') return { ok: false, error: { code: 'aborted', message: 'custom stop' }, stdout: 'partial', outputs: [] };
        if (context.script === 'huge') {
          return { ok: true, result: { big: 'x'.repeat(200) }, stdout: 'abcdefghij', outputs: [] };
        }
        if (context.script === 'longbytes') return { ok: true, result: 1, stdout: 'abcdefghijklmnop', outputs: [] };
        if (context.script === 'longlines') return { ok: true, result: 1, stdout: 'a\nb\nc', outputs: [] };
        if (context.script === 'sneaky') {
          const loop = { a: 1 };
          loop.self = loop;
          return { ok: true, resultSanitized: true, result: { big: 10n, fn: () => 1, loop, toJSON: () => { throw new Error('nope'); } }, stdout: '', outputs: [{ name: 'a.txt', content: 'ok' }] };
        }
        if (context.script === 'badusage') {
          const bad = { ok: true, result: 1, stdout: '', outputs: [{ name: 'a.txt', content: 'ok' }] };
          Object.defineProperty(bad, 'usage', { get() { throw new Error('secret usage'); } });
          return bad;
        }
        if (context.script === 'badresult') {
          const bad = { ok: true, stdout: '', outputs: [{ name: 'a.txt', content: 'ok' }] };
          Object.defineProperty(bad, 'result', { get() { throw new Error('secret result'); } });
          return bad;
        }
        if (context.script === 'badoutput') {
          const item = { content: 'x' };
          Object.defineProperty(item, 'name', { get() { throw new Error('secret output'); } });
          return { ok: true, result: 1, stdout: '', outputs: [item] };
        }
        if (context.script === 'weirdresult') {
          const loop = { a: 1 };
          loop.self = loop;
          return { ok: true, result: { fn: () => 1, list: [1, 2], loop, missing: undefined, num: NaN }, stdout: '', outputs: [] };
        }
        if (context.script === 'hang') return new Promise(() => {});
        if (context.script === 'spy') return { ok: true, result: 'ran', stdout: '', outputs: [] };
        return { ok: true, result: null, stdout: '', outputs: [] };
      },
    }],
  });

  const bigout = await custom.execute({ runtime: 'weird', script: 'bigout', runId: 'w_bigout' });
  assert.equal(bigout.status, 'failed');
  assert.equal(bigout.error.code, 'output_limit');
  assert.deepEqual(bigout.outputs, []);
  assert.equal(custom.readOutput('w_bigout', 'a.txt'), null);

  const manyout = await custom.execute({ runtime: 'weird', script: 'manyout', runId: 'w_manyout' });
  assert.equal(manyout.status, 'failed');
  assert.equal(manyout.error.code, 'output_limit');

  for (const script of ['badpath', 'dup', 'nonstring', 'notarray', 'badstdout', 'null', 'okstring']) {
    const result = await custom.execute({ runtime: 'weird', script, runId: 'w_' + script });
    assert.equal(result.status, 'failed', script);
    assert.equal(result.error.code, 'runtime_invalid', script);
    assert.deepEqual(result.outputs, [], script);
    assert.equal(custom.readOutput('w_' + script, 'a.txt'), null, script);
  }

  const throws = await custom.execute({ runtime: 'weird', script: 'throws', runId: 'w_throws' });
  assert.equal(throws.status, 'failed');
  assert.equal(throws.error.code, 'runtime_error');
  assert.equal(throws.error.message, 'Runtime execution failed');
  assert.equal(JSON.stringify(throws).includes('secret'), false);

  const failed = await custom.execute({ runtime: 'weird', script: 'failed', runId: 'w_failed' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'runtime_error');
  assert.equal(failed.error.name, 'Error');
  assert.equal(failed.error.message, 'bad thing');
  assert.equal('line' in failed.error, false);
  assert.equal('column' in failed.error, false);
  assert.equal(failed.stdout, 'log');
  assert.deepEqual(failed.outputs, []);
  assert.equal(custom.readOutput('w_failed', 'x.txt'), null);
  assert.deepEqual(failed.usage, { steps: 2, memoryBytes: 0, logBytes: 0, outputBytes: 0 });

  const aborted = await custom.execute({ runtime: 'weird', script: 'aborted', runId: 'w_aborted' });
  assert.equal(aborted.status, 'cancelled');
  assert.equal(aborted.error.code, 'aborted');
  assert.equal(aborted.error.message, 'custom stop');
  assert.equal(aborted.stdout, 'partial');

  const huge = await custom.execute({ runtime: 'weird', script: 'huge', runId: 'w_huge' });
  assert.equal(huge.ok, true);
  assert.equal(huge.stdout, 'abcdefghij');
  assert.equal(typeof huge.result.big, 'string');
  assert.ok(Buffer.byteLength(huge.result.big, 'utf8') <= 100);
  assert.match(huge.result.big, /\.\.\.$/);
  assert.doesNotThrow(() => JSON.stringify(huge.result));

  const longBytes = await custom.execute({ runtime: 'weird', script: 'longbytes', runId: 'w_longbytes' });
  assert.equal(longBytes.status, 'failed');
  assert.equal(longBytes.error.code, 'output_limit');
  assert.equal(longBytes.stdout, 'abcdefghij');
  assert.deepEqual(longBytes.outputs, []);
  const longLines = await custom.execute({ runtime: 'weird', script: 'longlines', runId: 'w_longlines' });
  assert.equal(longLines.status, 'failed');
  assert.equal(longLines.error.code, 'output_limit');
  assert.equal(longLines.stdout, 'a\nb');
  assert.deepEqual(longLines.outputs, []);

  const sneaky = await custom.execute({ runtime: 'weird', script: 'sneaky', runId: 'w_sneaky' });
  assert.equal(sneaky.ok, true, JSON.stringify(sneaky.error));
  assert.equal(sneaky.result.big, null);
  assert.equal(sneaky.result.fn, null);
  assert.equal(sneaky.result.loop.a, 1);
  assert.equal(sneaky.result.loop.self, '[Circular]');
  assert.equal(sneaky.result.toJSON, null);
  assert.doesNotThrow(() => JSON.stringify(sneaky.result));
  assert.equal(custom.readOutput('w_sneaky', 'a.txt').content, 'ok');

  for (const script of ['badusage', 'badresult', 'badoutput']) {
    const broken = await custom.execute({ runtime: 'weird', script, runId: 'w_' + script });
    assert.equal(broken.status, 'failed', script);
    assert.equal(broken.error.code, 'runtime_invalid', script);
    assert.equal(JSON.stringify(broken).includes('secret'), false, script);
    assert.deepEqual(broken.outputs, [], script);
    assert.equal(custom.readOutput('w_' + script, 'a.txt'), null, script);
    assert.equal(custom.getRecord('w_' + script).status, 'failed', script);
  }

  const weirdResult = await custom.execute({ runtime: 'weird', script: 'weirdresult', runId: 'w_weirdresult' });
  assert.equal(weirdResult.ok, true, JSON.stringify(weirdResult.error));
  assert.equal(weirdResult.result.fn, null);
  assert.deepEqual(weirdResult.result.list, [1, 2]);
  assert.equal(weirdResult.result.loop.a, 1);
  assert.equal(weirdResult.result.loop.self, '[Circular]');
  assert.equal(weirdResult.result.missing, null);
  assert.equal(weirdResult.result.num, null);
  assert.doesNotThrow(() => JSON.stringify(weirdResult.result));

  const timeout = await custom.execute({ runtime: 'weird', script: 'hang', timeoutMs: 20, runId: 'w_hang_timeout' });
  assert.equal(timeout.status, 'failed');
  assert.equal(timeout.error.code, 'timeout');
  const hangRun = custom.execute({ runtime: 'weird', script: 'hang', timeoutMs: 5000, runId: 'w_hang_cancel' });
  await delay(10);
  assert.equal(custom.cancel('w_hang_cancel'), true);
  const hangCancelled = await hangRun;
  assert.equal(hangCancelled.status, 'cancelled');
  assert.equal(hangCancelled.error.code, 'aborted');

  const spy = new AbortController();
  spy.abort();
  const pre = await custom.execute({ runtime: 'weird', script: 'spy', signal: spy.signal, runId: 'w_spy' });
  assert.equal(pre.status, 'cancelled');
  assert.equal(pre.error.code, 'aborted');
  assert.deepEqual(pre.usage, { steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 });
});


test('executor passes optional host callTool to the runtime without storing it', async () => {
  const executor = createBunnyCodeExecutor();
  const seen = [];
  const record = await executor.execute({
    script: "return JSON.parse(callTool('lookup', { q: 'x' })).value;",
    callTool: async (name, params) => { seen.push({ name, params }); return JSON.stringify({ ok: true, value: 'found' }); },
    runId: 'run_calltool',
  });
  assert.equal(record.ok, true, JSON.stringify(record.error));
  assert.equal(record.result, 'found');
  assert.deepEqual(seen, [{ name: 'lookup', params: { q: 'x' } }]);
  assert.equal(Object.prototype.hasOwnProperty.call(executor.getRecord('run_calltool'), 'callTool'), false);
  const noBridge = await executor.execute({ script: "return callTool('lookup', {});", runId: 'run_no_bridge' });
  assert.equal(noBridge.ok, false);
  assert.equal(noBridge.error.code, 'runtime_error');
  await executor.close();
});
