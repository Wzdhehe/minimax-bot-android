// SPDX-License-Identifier: AGPL-3.0-only
// Direct coverage for the restricted JavaScript parser/interpreter and shared
// code path policy. These tests run without Flutter/Dart and never evaluate
// host JavaScript.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJavaScript, JsSyntaxError, JS_PARSER_LIMITS } from './bunny-js-parser.mjs';
import {
  executeJavaScript, createJavaScriptRuntime, JS_RUNTIME_ID, JS_RUNTIME_LIMITS,
} from './bunny-js-runtime.mjs';
import { cleanCodePath, codeArtifactMime, codeByteLength, CODE_PATH_LIMITS } from './bunny-code-paths.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const run = (code, options = {}) => executeJavaScript({ code, inputs: options.inputs, limits: options.limits, signal: options.signal });

test('code path policy accepts logical names and rejects traversal, drive and control characters', () => {
  assert.equal(cleanCodePath('summary.txt'), 'summary.txt');
  assert.equal(cleanCodePath('out/report.json'), 'out/report.json');
  assert.equal(cleanCodePath('报告/汇总.csv'), '报告/汇总.csv');
  assert.equal(cleanCodePath('a.b.c'), 'a.b.c');
  assert.equal(CODE_PATH_LIMITS.maxDepth, 8);
  for (const invalid of [
    null, undefined, '', '/abs.txt', 'trail/', 'a//b', '.', '..', 'a/./b', 'a/../b',
    ' lead.txt', 'trail.txt ', 'a\\b.txt', 'a:b.txt', 'C:/x.txt', 'a\u0000b.txt',
    '__proto__', 'constructor', 'prototype', 'x/__proto__/y', 'x/constructor',
  ]) {
    assert.equal(cleanCodePath(invalid), null, JSON.stringify(invalid));
  }
  assert.equal(cleanCodePath('a'.repeat(200)), 'a'.repeat(200));
  assert.equal(cleanCodePath('a'.repeat(201)), null);
  assert.equal(cleanCodePath(Array.from({ length: 8 }, () => 'a').join('/')), Array.from({ length: 8 }, () => 'a').join('/'));
  assert.equal(cleanCodePath(Array.from({ length: 9 }, () => 'a').join('/')), null);
  assert.equal(cleanCodePath('a/'.repeat(300) + 'x'), null);
  assert.equal(codeByteLength('你好'), 6);
  assert.equal(codeByteLength(123), 0);
});

test('artifact MIME mapping is extension based and defaults to text/plain', () => {
  assert.equal(codeArtifactMime('report.csv'), 'text/csv');
  assert.equal(codeArtifactMime('DIR/REPORT.JSON'), 'application/json');
  assert.equal(codeArtifactMime('notes.md'), 'text/markdown');
  assert.equal(codeArtifactMime('sheet.tsv'), 'text/tab-separated-values');
  assert.equal(codeArtifactMime('image.svg'), 'image/svg+xml');
  assert.equal(codeArtifactMime('noext'), 'text/plain');
  assert.equal(codeArtifactMime('archive.bin'), 'text/plain');
  assert.equal(codeArtifactMime(null), 'text/plain');
});

test('parser reports line and column and rejects unsupported syntax cleanly', () => {
  assert.equal(JS_PARSER_LIMITS.maxTokens > 0, true);
  assert.throws(() => parseJavaScript('const x = ;'), (error) => {
    assert.ok(error instanceof JsSyntaxError);
    assert.equal(error.code, 'syntax_error');
    assert.equal(error.line, 1);
    assert.ok(error.column > 0);
    assert.match(error.message, /Unexpected token/);
    return true;
  });
  assert.throws(() => parseJavaScript('const x = 1;\nconst y = ;\n'), (error) => {
    assert.equal(error.line, 2);
    assert.ok(error.column > 0);
    return true;
  });
  const unsupported = [
    'new Date();', 'class A {}', "import x from 'y';", 'export const x = 1;',
    'return this;', 'async function f() {}', 'function* g() {}', 'return /a/g;',
    'debugger;', 'switch (1) { default: return 2; }', 'delete inputs.a;',
    'with (inputs) {}', 'return await 1;', 'function f() { yield 1; }',
    'let x = 1; x =', 'const x;', 'break;', 'continue;',
  ];
  for (const script of unsupported) {
    assert.throws(() => parseJavaScript(script), (error) => {
      assert.ok(error instanceof JsSyntaxError, script);
      assert.equal(error.code, 'syntax_error', script);
      assert.ok(error.line >= 1 && error.column >= 1, script);
      return true;
    }, script);
  }
  assert.throws(() => parseJavaScript('('.repeat(200) + '1' + ')'.repeat(200)), (error) => {
    assert.ok(error instanceof JsSyntaxError);
    assert.equal(error.code, 'script_limit');
    return true;
  });
  assert.throws(() => parseJavaScript('return 1; //' + 'x'.repeat(100), { maxBytes: 32 }), (error) => {
    assert.equal(error.code, 'script_limit');
    return true;
  });
});

test('completion picks top-level return, then global result, then last expression', async () => {
  assert.equal((await run('')).result, null);
  assert.equal((await run('1 + 2;')).result, 3);
  assert.deepEqual(plain((await run('result = { a: 1 };')).result), { a: 1 });
  assert.equal((await run('result = 1; return 2;')).result, 2);
  assert.equal((await run('return 2; result = 1;')).result, 2);
  assert.equal((await run('result = null;')).result, null);
  assert.deepEqual(plain((await run('const x = 4; x * 2;')).result), 8);
});

test('functions, recursion, closures, defaults, rest and destructuring work', async () => {
  const result = await run([
    'function fact(n) { if (n <= 1) return 1; return n * fact(n - 1); }',
    'const make = (base) => (n) => base + n;',
    'const add5 = make(5);',
    'function defaults(a, b = a * 2) { return a + b; }',
    'const [a, b = 5, ...rest] = [1, undefined, 3, 4];',
    "const { x, y: z = 2, w = 7 } = { x: 10 };",
    'const { a: firstKey, ...others } = { a: 1, b: 2, c: 3 };',
    'function sum(first, ...more) { let t = first; for (const m of more) t += m; return t; }',
    'const destructure = ([p, q], { r = 3 }) => p + q + r;',
    'const named = function inner(n) { return n <= 0 ? 0 : n + inner(n - 1); };',
    'return { fact: fact(6), add5: add5(3), defaults: defaults(3), a, b, rest, x, z, w, firstKey, others, total: sum(1, 2, 3, 4), arrow: destructure([1, 2], {}), named: named(4) };',
  ].join('\n'));
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.deepEqual(plain(result.result), {
    fact: 720, add5: 8, defaults: 9, a: 1, b: 5, rest: [3, 4], x: 10, z: 2, w: 7,
    firstKey: 1, others: { b: 2, c: 3 }, total: 10, arrow: 6, named: 10,
  });
});

test('loops, break/continue, try/catch/finally and object features work', async () => {
  const script = [
    'let out = [];',
    'for (let i = 0; i < 5; i++) { if (i === 2) continue; if (i === 4) break; out.push(i); }',
    'let keys = [];',
    'for (const k in { a: 1, b: 2 }) keys.push(k);',
    'let sum = 0;',
    'for (const n of [1, 2, 3]) sum += n;',
    'let w = 0; while (w < 3) w += 1;',
    'let d = 0; do { d += 1; } while (d < 2);',
    "let log = '';",
    "try { throw { message: 'oops' }; } catch (err) { log += 'caught:' + err.message; } finally { log += ':fin'; }",
    "const key = 'k';",
    'const object = { [key]: 1, shorthand: 2, ...{ b: 3 } };',
    'return { out, keys, sum, w, d, log, object };',
  ].join('\n');
  const result = await run(script);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.deepEqual(plain(result.result), {
    out: [0, 1, 3], keys: ['a', 'b'], sum: 6, w: 3, d: 2, log: 'caught:oops:fin',
    object: { k: 1, shorthand: 2, b: 3 },
  });
});

test('operators, builtins, JSON, Math and methods are bounded and deterministic', async () => {
  const script = [
    'const arr = [3, 1, 2];',
    'arr.push(4); const popped = arr.pop();',
    'const mapped = arr.map((x) => x * 2);',
    'const filtered = arr.filter((x) => x > 1);',
    'const total = arr.reduce((sum, x) => sum + x, 0);',
    "const joined = ['a', 'b', 'c'].reduceRight((acc, x) => acc + x, '');",
    'const sorted = arr.slice().sort((a, b) => a - b);',
    'const flat = [[1, 2], [3]].flat();',
    'const found = arr.find((x) => x > 2);',
    'const foundIndex = arr.findIndex((x) => x > 2);',
    'const some = arr.some((x) => x === 2);',
    'const every = arr.every((x) => x > 0);',
    'let each = []; arr.forEach((x, i) => each.push(x + i));',
    'const spliced = [1, 2, 3, 4].slice(); spliced.splice(1, 2, 9, 8);',
    "const text = '  Hi  '.trim().toLowerCase().padStart(5, '*');",
    "const replaced = 'a-b-a'.replaceAll('a', 'x');",
    "const parsed = JSON.parse('{\"a\":[1,2],\"b\":\"x\"}');",
    "const entries = Object.fromEntries(Object.entries({ p: 1, q: 2 }));",
    'const merged = Object.assign({}, { a: 1 }, { b: 2 });',
    'return {',
    '  math: 1 + 2 * 3 - 7 % 4 + 2 ** 4,',
    '  bits: (5 & 3) | (8 >> 1), shift: 1 << 3, unsigned: -1 >>> 24,',
    '  eq: 1 == "1", strict: 1 === "1", cmp: 2 <= 2 && 3 > 2,',
    '  nullish: null ?? "fallback", or: 0 || "y", and: 1 && "z", ternary: true ? "a" : "b",',
    '  inOp: "a" in { a: 1 }, typeofOp: typeof 1 + ":" + typeof "x", voidOp: void 0,',
    '  popped, mapped, filtered, total, joined, sorted, flat, found, foundIndex, some, every, each, spliced,',
    '  text, replaced, names: parsed.a.map(String).join(","), json: JSON.stringify(parsed),',
    '  entries, merged, hasA: Object.hasOwn(merged, "a"), keys: Object.keys(merged), values: Object.values(merged),',
    '  max: Math.max(1, 5, 3), min: Math.min(1, 5, 3), round: Math.round(2.6), sqrt: Math.sqrt(16),',
    '  parse: parseInt("ff", 16), num: Number("42"), fromChar: String.fromCharCode(65, 66),',
    '  isArr: Array.isArray(arr), from: Array.from("abc").join("-"), bool: Boolean(0),',
    '};',
  ].join('\n');
  const result = await run(script);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.deepEqual(plain(result.result), {
    math: 20, bits: 5, shift: 8, unsigned: 255,
    eq: true, strict: false, cmp: true,
    nullish: 'fallback', or: 'y', and: 'z', ternary: 'a',
    inOp: true, typeofOp: 'number:string', voidOp: null,
    popped: 4, mapped: [6, 2, 4], filtered: [3, 2], total: 6, joined: 'cba',
    sorted: [1, 2, 3], flat: [1, 2, 3], found: 3, foundIndex: 0, some: true, every: true,
    each: [3, 2, 4], spliced: [1, 9, 8, 4],
    text: '***hi', replaced: 'x-b-x', names: '1,2', json: '{"a":[1,2],"b":"x"}',
    entries: { p: 1, q: 2 }, merged: { a: 1, b: 2 }, hasA: true,
    keys: ['a', 'b'], values: [1, 2],
    max: 5, min: 1, round: 3, sqrt: 4,
    parse: 255, num: 42, fromChar: 'AB', isArr: true, from: 'a-b-c', bool: false,
  });
});

test('template literals interpolate expressions and escape newlines', async () => {
  const tick = String.fromCharCode(96);
  const script = [
    'const name = "world";',
    'const n = 2;',
    'return ' + tick + 'hello ' + '$' + '{name} x' + '$' + '{n + 3}\\nline2' + tick + ';',
  ].join('\n');
  const result = await run(script);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.result, 'hello world x5\nline2');
});

test('inputs are read-only and print logs stay bounded', async () => {
  const inputs = { 'a.txt': 'hello' };
  const read = await run("return inputs['a.txt'];", { inputs });
  assert.equal(read.ok, true);
  assert.equal(read.result, 'hello');
  const keys = await run('return Object.keys(inputs);', { inputs });
  assert.deepEqual(plain(keys.result), ['a.txt']);
  const write = await run("inputs['a.txt'] = 'x'; return 1;", { inputs });
  assert.equal(write.ok, false);
  assert.equal(write.error.code, 'runtime_error');
  assert.equal(write.error.name, 'TypeError');
  assert.match(write.error.message, /read-only/);

  const printed = await run("print('x', 1, true, null, undefined, [1, 2], { a: 1 });");
  assert.equal(printed.ok, true);
  assert.equal(printed.stdout, 'x 1 true null undefined [1, 2] {a: 1}');

  const circular = await run("const o = { a: 1 }; o.self = o; print(o); return 1;");
  assert.equal(circular.ok, true);
  assert.equal(circular.stdout, '{a: 1, self: [Circular]}');
});

test('prototype pollution and constructor chains are blocked', async () => {
  const cases = [
    ["const o = { ['__proto__']: { polluted: 1 } }; return 1;", 'runtime_error', 'TypeError', /not allowed/],
    ["const o = JSON.parse('{\"__proto__\":{\"polluted\":1}}'); return 1;", 'runtime_error', 'SyntaxError', /Invalid JSON key/],
    ["const o = {}; return o.constructor.constructor('return 1')();", 'runtime_error', 'TypeError', /not allowed/],
    ["return [].filter.constructor('return 1')();", 'runtime_error', 'TypeError', /not allowed/],
    ["return (function () {}).constructor('return 1')();", 'runtime_error', 'TypeError', /not allowed/],
    ["return inputs.__proto__;", 'runtime_error', 'TypeError', /not allowed/],
    ["return JSON.constructor;", 'runtime_error', 'TypeError', /not allowed/],
  ];
  for (const [script, code, name, pattern] of cases) {
    const result = await run(script, { inputs: { 'a.txt': 'x' } });
    assert.equal(result.ok, false, script);
    assert.equal(result.error.code, code, script);
    assert.equal(result.error.name, name, script);
    assert.match(result.error.message, pattern, script);
  }
});

test('writeOutput validates names, content and counters directly', async () => {
  const nested = await run("writeOutput('out/a.txt', 'one'); writeOutput('out/a.txt', 'two'); return 0;");
  assert.equal(nested.ok, true);
  assert.deepEqual(nested.outputs, [{ name: 'out/a.txt', content: 'two' }]);
  const badName = await run("writeOutput('../a.txt', 'x');");
  assert.equal(badName.ok, false);
  assert.equal(badName.error.name, 'TypeError');
  assert.match(badName.error.message, /Invalid output name/);
  const badContent = await run('writeOutput(\'a.txt\', 123);');
  assert.equal(badContent.ok, false);
  assert.equal(badContent.error.name, 'TypeError');
  assert.match(badContent.error.message, /must be a string/);
  const tooMany = await run("writeOutput('a.txt', '1'); writeOutput('b.txt', '2');", { limits: { maxOutputFiles: 1 } });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.error.code, 'output_limit');
  assert.deepEqual(tooMany.outputs, []);
  const tooBig = await run("writeOutput('a.txt', '12345'); writeOutput('a.txt', '123456789');", { limits: { maxOutputBytes: 8 } });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.error.code, 'output_limit');
});

test('runtime errors carry location and duplicate or const bindings fail clearly', async () => {
  const runtime = await run('const a = 1;\nconst b = a.missing();\n');
  assert.equal(runtime.ok, false);
  assert.equal(runtime.error.code, 'runtime_error');
  assert.equal(runtime.error.line, 2);
  assert.ok(runtime.error.column > 0);
  const constant = await run('const x = 1; x = 2;');
  assert.equal(constant.ok, false);
  assert.equal(constant.error.name, 'TypeError');
  assert.match(constant.error.message, /Assignment to constant variable x/);
  const duplicate = await run('let x = 1; let x = 2;');
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error.name, 'SyntaxError');
  assert.match(duplicate.error.message, /already been declared/);
  const undeclared = await run('return missing;');
  assert.equal(undeclared.ok, false);
  assert.equal(undeclared.error.name, 'ReferenceError');
  assert.equal(undeclared.error.message, 'missing is not defined');
});

test('result sanitization bounds strings, drops functions and marks cycles', async () => {
  const result = await run([
    'const o = { a: 1 }; o.self = o;',
    'return {',
    '  fn: function named() { return 1; },',
    '  arr: [1, undefined, NaN, Infinity],',
    '  nested: { deep: "x" },',
    '  cycle: o,',
    '};',
  ].join('\n'));
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const value = plain(result.result);
  assert.equal(value.fn, '[Function]');
  assert.deepEqual(value.arr, [1, null, null, null]);
  assert.deepEqual(value.nested, { deep: 'x' });
  assert.deepEqual(value.cycle, { a: 1, self: '[Circular]' });
  const truncated = await run("return { a: 'x'.repeat(100), b: 2 };", { limits: { maxResultBytes: 20 } });
  assert.equal(truncated.ok, true);
  assert.equal(typeof truncated.result.a, 'string');
  assert.ok(truncated.result.a.length <= 23);
  assert.match(truncated.result.a, /\.\.\.$/);
});

test('a running script gives the real event loop a turn before timing out', async () => {
  // Advance interpreter time at checkpoints. CPU contention can consume a
  // short wall deadline before the first slice, which tests no yield at all.
  let now = 0;
  let ran = false;
  const runtime = createJavaScriptRuntime({ clock: () => ++now });
  const turn = setImmediate(() => { ran = true; });
  try {
    const record = await runtime.execute({
      script: 'while (true) {}',
      limits: { timeoutMs: 30, sliceMs: 4 },
    });
    assert.equal(record.error.code, 'timeout');
    assert.ok(record.usage.steps > 0);
    assert.ok(ran, 'the default scheduler must yield to the host event loop');
  } finally {
    clearImmediate(turn);
  }
});

test('abort signal, fake clock timeout and array length limits are enforced', async () => {
  const controller = new AbortController();
  controller.abort();
  const runtime = createJavaScriptRuntime();
  assert.equal(runtime.id, JS_RUNTIME_ID);
  assert.equal(JS_RUNTIME_LIMITS.timeoutMs > 0, true);
  const aborted = await runtime.execute({ script: 'return 1;', signal: controller.signal });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.error.code, 'aborted');

  let now = 0;
  let schedules = 0;
  const fake = createJavaScriptRuntime({
    clock: () => { now += 10; return now; },
    schedule: async () => { schedules += 1; },
  });
  const timed = await fake.execute({
    script: 'while (true) {}',
    limits: { timeoutMs: 25, sliceMs: 5 },
  });
  assert.equal(timed.ok, false);
  assert.equal(timed.error.code, 'timeout');
  assert.ok(timed.usage.steps > 0);
  assert.ok(schedules >= 1);

  const tooLong = await run('const a = []; for (let i = 0; i < 20; i += 1) a.push(i); return a.length;', { limits: { maxArrayLength: 10 } });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.error.code, 'memory_limit');
});

test('DAG-shaped values fail fast across formatting, throwing and concat', async () => {
  const build = 'let a = [1]; for (let i = 0; i < 18; i += 1) a = [a, a]; ';
  const timed = async (script) => {
    const started = Date.now();
    const result = await run(script);
    return { result, elapsed: Date.now() - started };
  };
  const str = await timed(build + "return '' + a;");
  assert.equal(str.result.ok, false);
  assert.equal(str.result.error.code, 'memory_limit');
  assert.ok(str.elapsed < 1000, 'string conversion took ' + str.elapsed);

  const thrown = await timed(build + 'throw a;');
  assert.equal(thrown.result.ok, false);
  assert.equal(thrown.result.error.code, 'runtime_error');
  assert.equal(thrown.result.error.message, 'Script threw an error');
  assert.ok(thrown.elapsed < 1000, 'throw took ' + thrown.elapsed);

  const concat = await timed(build + "const args = []; for (let i = 0; i < 200; i += 1) args.push(a); return ''.concat(...args);");
  assert.equal(concat.result.ok, false);
  assert.equal(concat.result.error.code, 'memory_limit');
  assert.ok(concat.elapsed < 1000, 'concat took ' + concat.elapsed);

  const printed = await timed(build + 'print(a); return 1;');
  assert.equal(printed.result.ok, true, JSON.stringify(printed.result.error));
  assert.ok(printed.result.stdout.length < 4096);
  assert.ok(printed.elapsed < 1000, 'print took ' + printed.elapsed);
});

test('array copies and long string iteration are charged and bounded', async () => {
  const concat = await run("const big = Array(100000); const store = []; for (let i = 0; i < 100; i += 1) store.push(big.concat()); return store.length;", { limits: { maxMemoryBytes: 2 * 1024 * 1024 } });
  assert.equal(concat.ok, false);
  assert.equal(concat.error.code, 'memory_limit');

  const forOf = await run("const s = 'x'.repeat(200); let n = 0; for (const c of s) n += 1; return n;", { limits: { maxArrayLength: 100 } });
  assert.equal(forOf.ok, false);
  assert.equal(forOf.error.code, 'memory_limit');
  const smallForOf = await run("let out = ''; for (const c of 'abc') out += c; return out;");
  assert.equal(smallForOf.ok, true, JSON.stringify(smallForOf.error));
  assert.equal(smallForOf.result, 'abc');

  const from = await run("return Array.from('x'.repeat(200)).length;", { limits: { maxArrayLength: 100 } });
  assert.equal(from.ok, false);
  assert.equal(from.error.code, 'memory_limit');

  const keys = await run("return Object.keys('x'.repeat(200)).length;", { limits: { maxArrayLength: 100 } });
  assert.equal(keys.ok, false);
  assert.equal(keys.error.code, 'memory_limit');
});

test('optional chains skip computed properties and calls without side effects', async () => {
  const member = await run('let n = 0; const v = null?.[(n = 1)]; return { v, n };');
  assert.equal(member.ok, true, JSON.stringify(member.error));
  assert.deepEqual(plain(member.result), { v: null, n: 0 });
  const call = await run('let m = 0; const f = null; const x = f?.((m = 1)); return { x, m };');
  assert.equal(call.ok, true, JSON.stringify(call.error));
  assert.deepEqual(plain(call.result), { x: null, m: 0 });
  const normal = await run('let n = 0; const o = { 1: 5 }; const v = o?.[(n = 1)]; return { v, n };');
  assert.equal(normal.ok, true, JSON.stringify(normal.error));
  assert.deepEqual(plain(normal.result), { v: 5, n: 1 });
});

test('nested template literals keep every closing brace', async () => {
  const tick = String.fromCharCode(96);
  const open = '$' + '{';
  const close = '}';
  const script = 'return ' + tick + 'a' + open + tick + 'b' + open + '1 + 2' + close + tick + close + tick + ';';
  const result = await run(script);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.result, 'ab3');
  const triple = 'return ' + tick + '1' + open + tick + '2' + open + tick + '3' + open + '4' + close + tick + close + tick + close + tick + ';';
  const three = await run(triple);
  assert.equal(three.ok, true, JSON.stringify(three.error));
  assert.equal(three.result, '1234');
});

test('block var declarations and block functions bind to the right scope', async () => {
  const hoisted = await run('{ var x = 1; } return x;');
  assert.equal(hoisted.ok, true, JSON.stringify(hoisted.error));
  assert.equal(hoisted.result, 1);
  const blockFn = await run('if (true) { function f() { return 3; } } return f();');
  assert.equal(blockFn.ok, true, JSON.stringify(blockFn.error));
  assert.equal(blockFn.result, 3);
  const loopVar = await run('for (var i = 0; i < 2; i += 1) {} return i;');
  assert.equal(loopVar.ok, true, JSON.stringify(loopVar.error));
  assert.equal(loopVar.result, 2);
  const forOfVar = await run('for (var item of [1, 2, 3]) {} return item;');
  assert.equal(forOfVar.ok, true, JSON.stringify(forOfVar.error));
  assert.equal(forOfVar.result, 3);
  const forOfLet = await run('for (let item of [1, 2]) {} return typeof item;');
  assert.equal(forOfLet.ok, true, JSON.stringify(forOfLet.error));
  assert.equal(forOfLet.result, 'undefined');
});

test('ASI requires line breaks, postfix updates stay on their line and numeric member access works', async () => {
  assert.throws(() => parseJavaScript('let a = 1 let b = 2;'), (error) => {
    assert.ok(error instanceof JsSyntaxError);
    assert.equal(error.code, 'syntax_error');
    return true;
  });
  const newline = await run('let a = 1;\nlet b = 1;\na\n++b;\nreturn [a, b];');
  assert.equal(newline.ok, true, JSON.stringify(newline.error));
  assert.deepEqual(plain(newline.result), [1, 2]);
  const asi = await run('const x = 1\nconst y = 2\nreturn x + y');
  assert.equal(asi.ok, true, JSON.stringify(asi.error));
  assert.equal(asi.result, 3);
  const fraction = await run('return 1.5.toString();');
  assert.equal(fraction.ok, true, JSON.stringify(fraction.error));
  assert.equal(fraction.result, '1.5');
  const dotted = await run('return 1..toString();');
  assert.equal(dotted.ok, true, JSON.stringify(dotted.error));
  assert.equal(dotted.result, '1');
});

test('frozen arrays reject mutating methods', async () => {
  for (const method of ['push(2)', 'pop()', 'shift()', 'unshift(0)', 'splice(0, 1)', 'reverse()', 'sort()']) {
    const script = 'const a = [1]; Object.freeze(a); a.' + method + '; return a.length;';
    const result = await run(script);
    assert.equal(result.ok, false, method);
    assert.equal(result.error.code, 'runtime_error', method);
    assert.equal(result.error.name, 'TypeError', method);
    assert.match(result.error.message, /read-only/, method);
  }
});

test('deep unary, power, binary and member chains fail with script_limit instead of RangeError', async () => {
  const scripts = [
    'return ' + '!'.repeat(500) + 'true;',
    'return ' + '2**'.repeat(300) + '2;',
    'return ' + Array.from({ length: 300 }, () => '1').join('+') + ';',
    'const a = { b: 1 }; return a' + '.b'.repeat(300) + ';',
  ];
  for (const script of scripts) {
    assert.throws(() => parseJavaScript(script), (error) => {
      assert.ok(error instanceof JsSyntaxError, script.slice(0, 40));
      assert.equal(error.code, 'script_limit', script.slice(0, 40));
      assert.ok(error.line >= 1 && error.column >= 1);
      return true;
    });
  }
  const hugeUnary = await run('return ' + '!'.repeat(5000) + 'true;');
  assert.equal(hugeUnary.ok, false);
  assert.equal(hugeUnary.error.code, 'script_limit');
});

test('result byte budget counts UTF-8 bytes for multibyte text', async () => {
  const result = await run("return '\u4f60'.repeat(100);", { limits: { maxResultBytes: 50 } });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(typeof result.result, 'string');
  assert.ok(Buffer.byteLength(result.result, 'utf8') <= 50);
  assert.match(result.result, /\.\.\.$/);
  const lines = await run("print('a\\nb\\nc'); return 1;", { limits: { maxLogLines: 2 } });
  assert.equal(lines.ok, false);
  assert.equal(lines.error.code, 'output_limit');
});


test('optional host callTool bridge is opt-in, validated and bounded', async () => {
  const isolated = await run("return callTool('list_deliverables', {});");
  assert.equal(isolated.ok, false);
  assert.equal(isolated.error.code, 'runtime_error');
  assert.equal(isolated.error.name, 'ReferenceError');
  assert.match(isolated.error.message, /callTool is not defined/);

  const calls = [];
  const callTool = async (name, params) => {
    calls.push({ name, params });
    if (name === 'echo') return JSON.stringify({ ok: true, params });
    if (name === 'throw') throw new Error('boom');
    if (name === 'number') return 42;
    if (name === 'huge') return 'x'.repeat(300000);
    if (name === 'fail') return JSON.stringify({ ok: false, error: 'approval_required' });
    return JSON.stringify({ ok: false, error: 'unknown' });
  };
  const exec = (code, extraOptions = {}) => executeJavaScript({ code, inputs: {}, limits: {}, callTool, ...extraOptions });
  const echo = await exec("const r = JSON.parse(callTool('echo', { a: 1, nested: [true, 'x'], skip: undefined })); return r.params;");
  assert.equal(echo.ok, true, JSON.stringify(echo.error));
  assert.deepEqual(plain(echo.result), { a: 1, nested: [true, 'x'] });
  assert.deepEqual(calls[0], { name: 'echo', params: { a: 1, nested: [true, 'x'] } });

  const failedJson = await exec("return JSON.parse(callTool('fail', { id: 'f1' })).error;");
  assert.equal(failedJson.ok, true, JSON.stringify(failedJson.error));
  assert.equal(failedJson.result, 'approval_required');
  assert.deepEqual(calls[1], { name: 'fail', params: { id: 'f1' } });

  const thrown = await exec("return JSON.parse(callTool('throw', {})).error;");
  assert.equal(thrown.ok, true, JSON.stringify(thrown.error));
  assert.equal(thrown.result, 'tool_failed');

  for (const [code, pattern] of [
    ["return callTool('echo', 5);", /parameters must be an object/],
    ["return callTool('echo', { x: 'a'.repeat(70000) });", /too large/],
    ["return callTool('number', {});", /invalid result/],
    ["return callTool('huge', {});", /result is too large/],
    ["return callTool('', {});", /name must be a non-empty string/],
  ]) {
    const rejected = await exec(code);
    assert.equal(rejected.ok, false, code);
    assert.equal(rejected.error.code, 'runtime_error', code);
    assert.match(rejected.error.message, pattern, code);
  }

  // Shared large strings and oversized arrays are rejected during traversal,
  // before JSON.stringify can allocate a huge host string or reach the host.
  const callsBeforeBudget = calls.length;
  // Build the same flat inputs in logarithmic interpreter iterations so
  // a busy host tests the argument budget rather than the wall deadline.
  const sharedLarge = await exec(`
    let a = ['x'.repeat(60000)];
    while (a.length < 4000) a = a.concat(a);
    return callTool('echo', { a: a.slice(0, 4000) });
  `);
  assert.equal(sharedLarge.ok, false);
  assert.equal(sharedLarge.error.code, 'runtime_error');
  assert.equal(sharedLarge.error.name, 'RangeError');
  assert.match(sharedLarge.error.message, /too large/);
  assert.equal(calls.length, callsBeforeBudget, 'oversized shared strings never reach the host');
  const tooManyNodes = await exec(`
    let a = [null];
    while (a.length < 9000) a = a.concat(a);
    return callTool('echo', { a: a.slice(0, 9000) });
  `);
  assert.equal(tooManyNodes.ok, false);
  assert.equal(tooManyNodes.error.name, 'RangeError');
  assert.match(tooManyNodes.error.message, /too large/);
  assert.equal(calls.length, callsBeforeBudget, 'oversized node lists never reach the host');

  const controller = new AbortController();
  const aborted = await executeJavaScript({
    code: "return callTool('echo', {});", inputs: {}, limits: {}, signal: controller.signal,
    callTool: async () => { controller.abort(); return JSON.stringify({ ok: true }); },
  });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.error.code, 'aborted');
});
