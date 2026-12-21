// SPDX-License-Identifier: AGPL-3.0-only
// Restricted code execution coordinator. It owns the runtime registry, request
// validation, readonly input normalization, staged outputs and retention, but
// never touches host paths, credentials or database handles. Runtimes receive
// only the script, authorized text inputs, numeric limits and an abort signal;
// the host validates and publishes staged outputs after a successful run.
import { createHash, randomBytes } from 'node:crypto';
import { cleanCodePath, clipCodeText, codeArtifactMime, codeByteLength } from './bunny-code-paths.mjs';
import { JS_RUNTIME_ID, createJavaScriptRuntime } from './bunny-js-runtime.mjs';

const failure = (code) => Object.assign(new Error(code), { code });

const isPlainObject = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

export const CODE_EXECUTOR_LIMITS = Object.freeze({
  maxScriptBytes: 65536,
  maxInputCount: 16,
  maxInputBytes: 512 * 1024,
  maxConcurrent: 2,
  maxRetainedRuns: 32,
  timeoutMs: 2000,
  maxSteps: 200000,
  maxMemoryBytes: 8 * 1024 * 1024,
  maxOutputBytes: 256 * 1024,
  maxOutputFiles: 16,
  maxLogBytes: 32 * 1024,
  maxLogLines: 200,
  maxArrayLength: 100000,
  maxCallDepth: 64,
  maxObjectKeys: 10000,
  maxStringLength: 1000000,
  maxResultBytes: 16384,
  sliceMs: 8,
});

const REQUEST_LIMIT_KEYS = Object.freeze([
  'timeoutMs', 'maxSteps', 'maxMemoryBytes', 'maxOutputBytes', 'maxOutputFiles',
  'maxLogBytes', 'maxLogLines', 'maxArrayLength', 'maxCallDepth', 'maxObjectKeys',
  'maxStringLength', 'maxResultBytes', 'sliceMs',
]);
const REQUEST_LIMIT_SET = new Set(REQUEST_LIMIT_KEYS);
const REQUEST_KEYS = new Set(['runtime', 'script', 'inputs', 'limits', 'timeoutMs', 'signal', 'runId', 'callTool']);
const RUNTIME_ID = /^[a-z][a-z0-9-]{0,31}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

const ERROR_CODES = new Set([
  'syntax_error', 'script_limit', 'runtime_error', 'timeout', 'aborted',
  'step_limit', 'memory_limit', 'output_limit', 'runtime_invalid',
]);
const ERROR_DEFAULTS = Object.freeze({
  syntax_error: 'Syntax error',
  script_limit: 'Script is too large or too complex',
  runtime_error: 'Script execution failed',
  timeout: 'Script timed out',
  aborted: 'Script was stopped',
  step_limit: 'Script exceeded the step limit',
  memory_limit: 'Script exceeded the memory limit',
  output_limit: 'Script exceeded the output limit',
  runtime_invalid: 'Runtime returned an invalid result',
});

const errorDefaultName = (code) => (code === 'syntax_error' || code === 'script_limit' ? 'SyntaxError' : 'Error');

function cleanMessage(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flattened) return fallback;
  if (flattened.length <= 500) return flattened;
  let cut = flattened.slice(0, 499);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut + '…';
}

function sanitizeErrorName(value, fallback) {
  if (typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(value)) return value;
  return fallback;
}

function normalizeError(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const code = typeof source.code === 'string' && ERROR_CODES.has(source.code) ? source.code : 'runtime_error';
  const error = {
    code,
    name: sanitizeErrorName(source.name, errorDefaultName(code)),
    message: cleanMessage(source.message, ERROR_DEFAULTS[code] || ERROR_DEFAULTS.runtime_error),
  };
  if (Number.isSafeInteger(source.line) && source.line > 0 && source.line <= 1000000) error.line = source.line;
  if (Number.isSafeInteger(source.column) && source.column > 0 && source.column <= 1000000) error.column = source.column;
  return error;
}

function normalizeUsage(raw) {
  const usage = { steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 };
  if (!isPlainObject(raw)) return usage;
  for (const key of Object.keys(usage)) {
    const value = raw[key];
    if (Number.isSafeInteger(value) && value >= 0) usage[key] = value;
  }
  return usage;
}

function sanitizeExternalResult(value, maxBytes) {
  const budget = { bytes: maxBytes };
  const seen = new Set();
  function walk(item, depth) {
    if (budget.bytes <= 0) return null;
    if (item === undefined || item === null) return null;
    if (typeof item === 'boolean') { budget.bytes -= 4; return item; }
    if (typeof item === 'number') { budget.bytes -= 8; return Number.isFinite(item) ? item : null; }
    if (typeof item === 'string') {
      const bytes = codeByteLength(item);
      if (bytes > budget.bytes) {
        const room = Math.max(0, budget.bytes);
        budget.bytes = 0;
        if (room <= 0) return '';
        const suffix = room >= 3 ? '...' : '';
        return clipCodeText(item, room - codeByteLength(suffix)) + suffix;
      }
      budget.bytes -= bytes;
      return item;
    }
    if (typeof item !== 'object') { budget.bytes -= 12; return null; }
    if (depth >= 20) return null;
    if (seen.has(item)) { budget.bytes -= 10; return '[Circular]'; }
    seen.add(item);
    let out;
    if (Array.isArray(item)) {
      out = [];
      const max = Math.min(item.length, 1000);
      for (let i = 0; i < max && budget.bytes > 0; i++) out.push(walk(item[i], depth + 1));
    } else {
      out = {};
      const keys = Object.keys(item);
      const max = Math.min(keys.length, 1000);
      for (let i = 0; i < max && budget.bytes > 0; i++) {
        const key = keys[i];
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        budget.bytes -= codeByteLength(key) + 2;
        out[key] = walk(item[key], depth + 1);
      }
    }
    seen.delete(item);
    return out;
  }
  return walk(value, 0);
}

function resolveOptions(options) {
  const config = options === undefined || options === null ? {} : options;
  if (!isPlainObject(config)) throw failure('bunny_code_invalid');
  for (const key of Object.keys(config)) {
    if (key !== 'limits' && key !== 'runtimes') throw failure('bunny_code_invalid');
  }
  const caps = { ...CODE_EXECUTOR_LIMITS };
  if (config.limits !== undefined) {
    if (!isPlainObject(config.limits)) throw failure('bunny_code_invalid');
    for (const key of Object.keys(config.limits)) {
      if (!Object.prototype.hasOwnProperty.call(CODE_EXECUTOR_LIMITS, key)) throw failure('bunny_code_invalid');
      const value = config.limits[key];
      if (!positiveInt(value)) throw failure('bunny_code_invalid');
      caps[key] = value;
    }
  }
  if (caps.maxRetainedRuns < caps.maxConcurrent) throw failure('bunny_code_invalid');
  return caps;
}

function resolveRequestLimits(request, caps) {
  const limits = {};
  for (const key of REQUEST_LIMIT_KEYS) limits[key] = caps[key];
  if (request.limits !== undefined) {
    if (!isPlainObject(request.limits)) throw failure('bunny_code_invalid');
    for (const key of Object.keys(request.limits)) {
      if (!REQUEST_LIMIT_SET.has(key)) throw failure('bunny_code_invalid');
      const value = request.limits[key];
      if (!positiveInt(value)) throw failure('bunny_code_invalid');
      limits[key] = Math.min(limits[key], value);
    }
  }
  if (request.timeoutMs !== undefined) {
    if (!positiveInt(request.timeoutMs)) throw failure('bunny_code_invalid');
    limits.timeoutMs = Math.min(limits.timeoutMs, request.timeoutMs);
  }
  return limits;
}

function normalizeInputs(raw, caps) {
  const inputs = Object.create(null);
  const meta = [];
  if (raw === undefined) return { inputs: Object.freeze(inputs), meta };
  if (!isPlainObject(raw)) throw failure('bunny_code_invalid');
  const names = Object.keys(raw).sort();
  if (names.length > caps.maxInputCount) throw failure('bunny_code_invalid');
  let total = 0;
  for (const name of names) {
    const clean = cleanCodePath(name);
    if (!clean || clean !== name) throw failure('bunny_code_invalid');
    const value = raw[name];
    if (typeof value !== 'string') throw failure('bunny_code_invalid');
    const bytes = codeByteLength(value);
    total += bytes;
    if (total > caps.maxInputBytes) throw failure('bunny_code_invalid');
    inputs[name] = value;
    meta.push({ name, bytes, sha256: sha256(value) });
  }
  return { inputs: Object.freeze(inputs), meta };
}

function validateRequest(request, caps, runs) {
  if (!isPlainObject(request)) throw failure('bunny_code_invalid');
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) throw failure('bunny_code_invalid');
  }
  const runtime = request.runtime === undefined ? JS_RUNTIME_ID : request.runtime;
  if (typeof runtime !== 'string' || !RUNTIME_ID.test(runtime)) throw failure('bunny_code_invalid');
  if (typeof request.script !== 'string') throw failure('bunny_code_invalid');
  const scriptBytes = codeByteLength(request.script);
  if (scriptBytes > caps.maxScriptBytes) throw failure('bunny_code_invalid');
  const { inputs, meta } = normalizeInputs(request.inputs, caps);
  const limits = resolveRequestLimits(request, caps);
  const signal = request.signal === undefined ? null : request.signal;
  if (signal !== null) {
    if (typeof signal !== 'object' || typeof signal.aborted !== 'boolean' ||
        typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') {
      throw failure('bunny_code_invalid');
    }
  }
  let runId = request.runId;
  if (runId === undefined) runId = 'run_' + randomBytes(12).toString('hex');
  else if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw failure('bunny_code_invalid');
  if (runs.has(runId)) throw failure('bunny_code_invalid');
  if (request.callTool !== undefined && typeof request.callTool !== 'function') throw failure('bunny_code_invalid');
  return { runtime, script: request.script, scriptBytes, inputs, inputMeta: meta, limits, signal, runId, callTool: request.callTool };
}

function stdoutLineCount(value) {
  return value.length === 0 ? 0 : value.split('\n').length;
}

function clipStdout(value, caps) {
  let out = clipCodeText(value, caps.maxLogBytes);
  const lines = out.split('\n');
  if (lines.length > caps.maxLogLines) out = lines.slice(0, Math.max(0, caps.maxLogLines)).join('\n');
  return out;
}

function validateOutputs(raw, caps) {
  if (!Array.isArray(raw)) return { ok: false, code: 'runtime_invalid', message: 'Runtime returned invalid outputs' };
  if (raw.length > caps.maxOutputFiles) return { ok: false, code: 'output_limit', message: ERROR_DEFAULTS.output_limit };
  const seen = new Set();
  const outputs = [];
  let total = 0;
  for (let index = 0; index < raw.length; index++) {
    const item = raw[index];
    if (!isPlainObject(item)) return { ok: false, code: 'runtime_invalid', message: 'Runtime returned invalid outputs' };
    const rawName = item.name;
    const rawContent = item.content;
    if (typeof rawName !== 'string' || typeof rawContent !== 'string') {
      return { ok: false, code: 'runtime_invalid', message: 'Runtime returned invalid outputs' };
    }
    const name = cleanCodePath(rawName);
    if (!name || name !== rawName || seen.has(name)) {
      return { ok: false, code: 'runtime_invalid', message: 'Runtime returned invalid outputs' };
    }
    seen.add(name);
    const bytes = codeByteLength(rawContent);
    total += bytes;
    if (bytes > caps.maxOutputBytes || total > caps.maxOutputBytes) {
      return { ok: false, code: 'output_limit', message: ERROR_DEFAULTS.output_limit };
    }
    outputs.push({ name, content: rawContent, bytes, sha256: sha256(rawContent), mime: codeArtifactMime(name) });
  }
  return { ok: true, outputs };
}

function normalizeRaw(raw, caps, cancelled, timedOut) {
  if (cancelled) {
    let stdout = '';
    if (isPlainObject(raw) && typeof raw.stdout === 'string') stdout = clipStdout(raw.stdout, caps);
    return {
      status: 'cancelled', ok: false,
      error: { code: 'aborted', name: 'Error', message: ERROR_DEFAULTS.aborted },
      stdout, result: null, outputs: [],
    };
  }
  if (timedOut) {
    return {
      status: 'failed', ok: false,
      error: { code: 'timeout', name: 'Error', message: ERROR_DEFAULTS.timeout },
      stdout: '', result: null, outputs: [],
    };
  }
  if (!isPlainObject(raw)) {
    return {
      status: 'failed', ok: false,
      error: { code: 'runtime_invalid', name: 'Error', message: ERROR_DEFAULTS.runtime_invalid },
      stdout: '', result: null, outputs: [],
    };
  }
  if (raw.ok === false) {
    const error = normalizeError(raw.error);
    const rawStdout = raw.stdout;
    const stdout = typeof rawStdout === 'string' ? clipStdout(rawStdout, caps) : '';
    return {
      status: error.code === 'aborted' ? 'cancelled' : 'failed',
      ok: false, error, stdout, result: null, outputs: [],
    };
  }
  if (raw.ok !== true) {
    return {
      status: 'failed', ok: false,
      error: { code: 'runtime_invalid', name: 'Error', message: ERROR_DEFAULTS.runtime_invalid },
      stdout: '', result: null, outputs: [],
    };
  }
  const rawStdout = raw.stdout;
  if (typeof rawStdout !== 'string') {
    return {
      status: 'failed', ok: false,
      error: { code: 'runtime_invalid', name: 'Error', message: 'Runtime returned invalid stdout' },
      stdout: '', result: null, outputs: [],
    };
  }
  if (codeByteLength(rawStdout) > caps.maxLogBytes || stdoutLineCount(rawStdout) > caps.maxLogLines) {
    return {
      status: 'failed', ok: false,
      error: { code: 'output_limit', name: 'Error', message: ERROR_DEFAULTS.output_limit },
      stdout: clipStdout(rawStdout, caps), result: null, outputs: [],
    };
  }
  const checked = validateOutputs(raw.outputs, caps);
  if (!checked.ok) {
    return {
      status: 'failed', ok: false,
      error: { code: checked.code, name: 'Error', message: checked.message },
      stdout: rawStdout, result: null, outputs: [],
    };
  }
  const rawResult = raw.result;
  const result = sanitizeExternalResult(rawResult === undefined ? null : rawResult, caps.maxResultBytes);
  return { status: 'succeeded', ok: true, error: null, stdout: rawStdout, result, outputs: checked.outputs };
}

const cloneRecord = (record) => JSON.parse(JSON.stringify(record));

export function createBunnyCodeExecutor(options = {}) {
  const caps = resolveOptions(options);
  const runtimes = new Map();
  const runs = new Map();
  const active = new Set();
  let closed = false;

  function registerRuntime(id, runtime) {
    if (closed) throw failure('bunny_code_unavailable');
    if (typeof id !== 'string' || !RUNTIME_ID.test(id)) throw failure('bunny_code_invalid');
    if (!runtime || typeof runtime !== 'object' || typeof runtime.execute !== 'function') {
      throw failure('bunny_code_invalid');
    }
    if (runtimes.has(id)) throw failure('bunny_code_invalid');
    runtimes.set(id, runtime);
  }

  registerRuntime(JS_RUNTIME_ID, createJavaScriptRuntime());
  if (options.runtimes !== undefined) {
    if (!Array.isArray(options.runtimes)) throw failure('bunny_code_invalid');
    for (const runtime of options.runtimes) {
      if (!isPlainObject(runtime)) throw failure('bunny_code_invalid');
      registerRuntime(runtime.id, runtime);
    }
  }

  function pruneRuns() {
    while (runs.size > caps.maxRetainedRuns) {
      let victim = null;
      for (const [id, entry] of runs) {
        if (!entry.active) { victim = id; break; }
      }
      if (!victim) break;
      const entry = runs.get(victim);
      entry.outputs.clear();
      runs.delete(victim);
    }
  }

  function baseRecord(validated, startedAt) {
    return {
      runId: validated.runId,
      runtime: validated.runtime,
      durationMs: startedAt === null ? 0 : Math.max(0, Math.round(Date.now() - startedAt)),
      script: { bytes: validated.scriptBytes, sha256: sha256(validated.script) },
      inputs: validated.inputMeta.map((item) => ({ ...item })),
      discarded: false,
    };
  }

  async function execute(request) {
    if (closed) throw failure('bunny_code_unavailable');
    const validated = validateRequest(request, caps, runs);
    const runtime = runtimes.get(validated.runtime);
    if (!runtime) throw failure('bunny_code_runtime_unknown');

    if (validated.signal && validated.signal.aborted) {
      const record = {
        ...baseRecord(validated, null),
        status: 'cancelled', ok: false,
        result: null, stdout: '', outputs: [],
        usage: normalizeUsage(null),
        error: { code: 'aborted', name: 'Error', message: ERROR_DEFAULTS.aborted },
      };
      runs.set(validated.runId, { runId: validated.runId, active: false, outputs: new Map(), record });
      pruneRuns();
      return cloneRecord(record);
    }

    if (active.size >= caps.maxConcurrent) throw failure('bunny_code_busy');

    const startedAt = Date.now();
    const controller = new AbortController();
    let cancelRequested = false;
    let timedOut = false;
    const entry = {
      runId: validated.runId,
      active: true,
      cancelling: false,
      outputs: new Map(),
      record: null,
    };
    entry.abort = () => {
      if (cancelRequested) return;
      cancelRequested = true;
      entry.cancelling = true;
      controller.abort();
    };
    runs.set(validated.runId, entry);
    active.add(validated.runId);
    pruneRuns();

    try {
      const parentSignal = validated.signal;
      const onParentAbort = () => entry.abort();
      if (parentSignal) parentSignal.addEventListener('abort', onParentAbort, { once: true });

      let abortResolve;
      const abortPromise = new Promise((resolve) => { abortResolve = resolve; });
      const onControllerAbort = () => abortResolve({ kind: 'abort' });
      controller.signal.addEventListener('abort', onControllerAbort, { once: true });

      let timer = null;
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve({ kind: 'timeout' });
        }, validated.callTool?.ptc?.wallMs ?? validated.limits.timeoutMs);
      });

      let raw = null;
      let outcome = { kind: 'runtime' };
      try {
        const context = {
          script: validated.script,
          inputs: validated.inputs,
          limits: validated.limits,
          signal: controller.signal,
          maxScriptBytes: caps.maxScriptBytes,
          runtime: validated.runtime,
          ...(typeof validated.callTool === 'function' ? { callTool: validated.callTool } : {}),
        };
        const runtimePromise = Promise.resolve().then(() => runtime.execute(context));
        const settled = runtimePromise.then(
          (value) => ({ kind: 'runtime', value }),
          () => ({ kind: 'threw' }),
        );
        outcome = await Promise.race([settled, abortPromise, timeoutPromise]);
        if (outcome.kind === 'timeout' || timedOut) {
          entry.cancelling = true;
          controller.abort();
        }
        if (outcome.kind === 'runtime') raw = outcome.value;
      } finally {
        if (timer !== null) clearTimeout(timer);
        controller.signal.removeEventListener('abort', onControllerAbort);
        if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
      }

      const cancelled = cancelRequested || outcome.kind === 'abort';
      const didTimeout = !cancelled && (outcome.kind === 'timeout' || timedOut);
      let normalized;
      let usage = normalizeUsage(null);
      if (outcome.kind === 'threw') {
        normalized = {
          status: 'failed', ok: false,
          error: { code: 'runtime_error', name: 'Error', message: 'Runtime execution failed' },
          stdout: '', result: null, outputs: [],
        };
      } else {
        try {
          normalized = normalizeRaw(raw, caps, cancelled, didTimeout);
          if (raw !== null && raw !== undefined && normalized.status !== 'cancelled') {
            usage = normalizeUsage(raw.usage);
          }
        } catch {
          normalized = {
            status: 'failed', ok: false,
            error: { code: 'runtime_invalid', name: 'Error', message: ERROR_DEFAULTS.runtime_invalid },
            stdout: '', result: null, outputs: [],
          };
          usage = normalizeUsage(null);
        }
      }
      try {
        const candidate = {
          ...baseRecord(validated, startedAt),
          status: normalized.status,
          ok: normalized.status === 'succeeded',
          result: normalized.status === 'succeeded' ? normalized.result : null,
          stdout: normalized.stdout,
          outputs: normalized.status === 'succeeded'
            ? normalized.outputs.map((item) => ({ name: item.name, mime: item.mime, bytes: item.bytes, sha256: item.sha256 }))
            : [],
          usage,
          error: normalized.error,
        };
        const snapshot = cloneRecord(candidate);
        if (normalized.status === 'succeeded') {
          for (const output of normalized.outputs) entry.outputs.set(output.name, output);
        }
        entry.record = candidate;
        if (!closed) pruneRuns();
        return snapshot;
      } catch {
        entry.outputs.clear();
        const failed = {
          ...baseRecord(validated, startedAt),
          status: 'failed', ok: false, result: null, stdout: '', outputs: [],
          usage: normalizeUsage(null),
          error: { code: 'runtime_invalid', name: 'Error', message: ERROR_DEFAULTS.runtime_invalid },
        };
        const snapshot = cloneRecord(failed);
        entry.record = failed;
        if (!closed) pruneRuns();
        return snapshot;
      }
    } finally {
      entry.active = false;
      active.delete(validated.runId);
    }
  }

  function getRecord(runId) {
    if (typeof runId !== 'string') return null;
    const entry = runs.get(runId);
    if (!entry || !entry.record) return null;
    return cloneRecord(entry.record);
  }

  function readOutput(runId, name) {
    if (typeof runId !== 'string') return null;
    const entry = runs.get(runId);
    if (!entry || !entry.record || entry.record.status !== 'succeeded') return null;
    const clean = cleanCodePath(name);
    if (!clean) return null;
    const output = entry.outputs.get(clean);
    if (!output) return null;
    return {
      name: output.name, mime: output.mime, bytes: output.bytes,
      sha256: output.sha256, content: output.content,
    };
  }

  function discard(runId) {
    if (typeof runId !== 'string') return false;
    const entry = runs.get(runId);
    if (!entry || entry.active) return false;
    entry.outputs.clear();
    if (entry.record && entry.record.discarded !== true) {
      entry.record = { ...entry.record, discarded: true };
    }
    return true;
  }

  function cancel(runId) {
    if (typeof runId !== 'string') return false;
    const entry = runs.get(runId);
    if (!entry || !entry.active || entry.cancelling) return false;
    entry.abort();
    return true;
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const entry of [...runs.values()]) {
      if (entry.active) entry.abort();
      entry.outputs.clear();
    }
    runs.clear();
    active.clear();
  }

  function listRuntimes() {
    return [...runtimes.keys()];
  }

  return Object.freeze({
    execute, registerRuntime, listRuntimes, getRecord, readOutput, discard, cancel, close,
  });
}
