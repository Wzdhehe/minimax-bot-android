// SPDX-License-Identifier: AGPL-3.0-only
// Sandboxed JavaScript subset interpreter for Bunny code execution. It does not
// evaluate host code: the parser produces plain AST nodes, and this module walks
// them with explicit world objects, readonly inputs, staged outputs and
// cooperative step, time, memory, log and output limits. No eval, Function,
// require, process, timers, filesystem or network capability is exposed.
import { parseJavaScript, JsSyntaxError } from './bunny-js-parser.mjs';
import { cleanCodePath, clipCodeText, codeByteLength } from './bunny-code-paths.mjs';

export const JS_RUNTIME_ID = 'javascript';

export const JS_RUNTIME_LIMITS = Object.freeze({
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

const BLOCKED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const OPTIONAL = Symbol('optional-chain');
const TOOL_PARAM_MAX_BYTES = 65536;
const TOOL_PARAM_MAX_NODES = 8192;

class LimitError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'LimitError';
    this.code = code;
    this.limit = true;
  }
}

class ScriptRuntimeError extends Error {
  constructor(errorName, message, loc) {
    super(message);
    this.name = 'ScriptRuntimeError';
    this.errorName = errorName || 'Error';
    this.code = 'runtime_error';
    this.loc = loc || null;
  }
}

class ReturnSignal {
  constructor(value) { this.value = value; }
}
class BreakSignal {}
class ContinueSignal {}
class ThrowSignal {
  constructor(value, loc) { this.value = value; this.loc = loc || null; }
}

class JsFunction {
  constructor(options) {
    this.kind = 'function';
    this.name = options.name || 'anonymous';
    this.params = options.params || null;
    this.body = options.body || null;
    this.expression = options.expression === true;
    this.env = options.env || null;
    this.native = options.native || null;
    this.properties = options.properties || new Map();
    this.selfName = options.selfName || null;
  }
}

class Env {
  constructor(parent = null, functionScope = false) {
    this.parent = parent;
    this.functionScope = functionScope;
    this.vars = new Map();
  }

  root() {
    let env = this;
    while (env.parent) env = env.parent;
    return env;
  }

  hasOwn(name) {
    return this.vars.has(name);
  }

  lookup(name) {
    let env = this;
    while (env) {
      if (env.vars.has(name)) return env;
      env = env.parent;
    }
    return null;
  }

  get(name, loc) {
    const env = this.lookup(name);
    if (!env) throw new ScriptRuntimeError('ReferenceError', name + ' is not defined', loc);
    return env.vars.get(name).value;
  }

  declare(name, value, kind, loc) {
    if (BLOCKED_NAMES.has(name)) throw new ScriptRuntimeError('SyntaxError', 'Invalid binding name', loc);
    if (this.vars.has(name)) {
      const existing = this.vars.get(name);
      if (kind === 'var' && existing.kind === 'var') {
        existing.value = value;
        return;
      }
      throw new ScriptRuntimeError('SyntaxError', name + ' has already been declared', loc);
    }
    this.vars.set(name, { value, kind: kind || 'let' });
  }

  set(name, value, loc) {
    const env = this.lookup(name);
    if (!env) {
      this.root().vars.set(name, { value, kind: 'var' });
      return value;
    }
    const binding = env.vars.get(name);
    if (binding.kind === 'const') {
      throw new ScriptRuntimeError('TypeError', 'Assignment to constant variable ' + name, loc);
    }
    binding.value = value;
    return value;
  }
}

function defaultSchedule() {
  return new Promise((resolve) => {
    if (typeof setImmediate === 'function') setImmediate(resolve);
    else setTimeout(resolve, 0);
  });
}

function isArrayIndex(key) {
  return typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key) && Number(key) <= 4294967294;
}

function propertyKey(value, runtime, loc) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object' || value instanceof JsFunction) return runtime.toStringValue(value, loc);
  return String(value);
}

class Runtime {
  constructor({ inputs, limits, signal, clock, schedule, callTool }) {
    this.limits = { ...JS_RUNTIME_LIMITS, ...(limits || {}) };
    this.signal = signal || null;
    this.clock = clock || (() => Date.now());
    this.schedule = schedule || defaultSchedule;
    this.callTool = typeof callTool === 'function' ? callTool : null;
    this.steps = 0;
    this.memoryBytes = 0;
    this.logs = [];
    this.logBytes = 0;
    this.logLines = 0;
    this.outputs = new Map();
    this.outputBytes = 0;
    this.callDepth = 0;
    this.startedAt = this.clock();
    this.sliceStart = this.startedAt;
    this.maxStringChars = Math.max(16, Math.min(this.limits.maxStringLength, Math.floor(this.limits.maxMemoryBytes / 2)));
    this.frozen = new WeakSet();
    this.globalEnv = new Env(null, true);
    this.currentLoc = { line: 1, column: 1 };
    this.installGlobals(inputs);
  }

  tick() {
    this.steps += 1;
    if (this.steps > this.limits.maxSteps) throw new LimitError('step_limit');
    if (this.signal && this.signal.aborted) throw new LimitError('aborted');
    if ((this.steps & 63) !== 0) return null;
    return this.checkpoint();
  }

  async checkpoint() {
    if (this.signal && this.signal.aborted) throw new LimitError('aborted');
    const now = this.clock();
    if (now - this.startedAt > this.limits.timeoutMs) throw new LimitError('timeout');
    if (now - this.sliceStart >= this.limits.sliceMs) {
      await this.schedule();
      this.sliceStart = this.clock();
      if (this.signal && this.signal.aborted) throw new LimitError('aborted');
      if (this.sliceStart - this.startedAt > this.limits.timeoutMs) throw new LimitError('timeout');
    }
  }

  fail(errorName, message, loc) {
    throw new ScriptRuntimeError(errorName, message, loc || this.currentLoc);
  }

  charge(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.memoryBytes += bytes;
    if (this.memoryBytes > this.limits.maxMemoryBytes) throw new LimitError('memory_limit');
  }

  guardString(length) {
    if (length > this.maxStringChars) throw new LimitError('memory_limit');
  }

  chargeString(value) {
    this.guardString(value.length);
    this.charge(value.length * 2);
    return value;
  }

  createFormatBudget(maxNodes = 5000, maxChars = this.maxStringChars) {
    return { nodes: 0, chars: 0, maxNodes, maxChars };
  }

  spendFormat(budget, chars = 0) {
    budget.nodes += 1;
    budget.chars += chars;
    if (budget.nodes > budget.maxNodes || budget.chars > budget.maxChars) throw new LimitError('memory_limit');
  }

  toStringValue(value, loc, budget) {
    const active = budget || this.createFormatBudget();
    return this.formatConversion(value, 0, new Set(), loc, active);
  }

  formatConversion(value, depth, seen, loc, budget) {
    this.spendFormat(budget, 0);
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') {
      budget.chars += value.length;
      if (budget.chars > budget.maxChars) throw new LimitError('memory_limit');
      return value;
    }
    if (typeof value === 'number') return String(value);
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (value === OPTIONAL) return 'undefined';
    if (value instanceof JsFunction) return 'function ' + value.name + '() { [restricted code] }';
    if (depth > 24) return '[Object]';
    if (Array.isArray(value)) {
      if (seen.has(value)) return '';
      seen.add(value);
      let out = '';
      for (let i = 0; i < value.length; i++) {
        if (i > 0) {
          budget.chars += 1;
          if (budget.chars > budget.maxChars) throw new LimitError('memory_limit');
        }
        const item = value[i];
        if (item !== null && item !== undefined) out += this.formatConversion(item, depth + 1, seen, loc, budget);
      }
      seen.delete(value);
      return out;
    }
    if (typeof value === 'object') return '[object Object]';
    return String(value);
  }

  formatPrintValue(value, depth, seen, budget) {
    this.spendFormat(budget, 0);
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') {
      const out = depth === 0 ? value : JSON.stringify(value);
      budget.chars += out.length;
      if (budget.chars > budget.maxChars) throw new LimitError('memory_limit');
      return out;
    }
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (value === OPTIONAL) return 'undefined';
    if (value instanceof JsFunction) return '[Function ' + value.name + ']';
    if (depth > 4) return Array.isArray(value) ? '[Array]' : '[Object]';
    if (Array.isArray(value)) {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
      const parts = [];
      const max = Math.min(value.length, 100);
      for (let i = 0; i < max; i++) parts.push(this.formatPrintValue(value[i], depth + 1, seen, budget));
      if (value.length > max) parts.push('...');
      seen.delete(value);
      const out = '[' + parts.join(', ') + ']';
      budget.chars += 2 + Math.max(0, parts.length - 1) * 2;
      if (budget.chars > budget.maxChars) throw new LimitError('memory_limit');
      return out;
    }
    if (typeof value === 'object') {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
      const keys = Object.keys(value);
      const max = Math.min(keys.length, 100);
      const parts = [];
      for (let i = 0; i < max; i++) {
        const key = keys[i];
        budget.chars += key.length + 2;
        if (budget.chars > budget.maxChars) throw new LimitError('memory_limit');
        let item;
        try { item = value[key]; } catch { item = undefined; }
        parts.push(key + ': ' + this.formatPrintValue(item, depth + 1, seen, budget));
      }
      if (keys.length > max) parts.push('...');
      seen.delete(value);
      return '{' + parts.join(', ') + '}';
    }
    return String(value);
  }

  toNumber(value, loc) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return 0;
      return Number(trimmed);
    }
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value === null) return 0;
    if (value === undefined) return NaN;
    if (value === OPTIONAL) return NaN;
    if (Array.isArray(value)) return Number(this.toStringValue(value, loc));
    if (value instanceof JsFunction) return NaN;
    return NaN;
  }

  toInteger(value, loc) {
    const number = this.toNumber(value, loc);
    if (Number.isNaN(number)) return 0;
    if (!Number.isFinite(number)) return number;
    return number < 0 ? Math.ceil(number) : Math.floor(number);
  }

  truthy(value) {
    if (value === undefined || value === null || value === false || value === OPTIONAL) return false;
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'string') return value.length > 0;
    return true;
  }

  strictEqual(a, b) {
    if (a === OPTIONAL) a = undefined;
    if (b === OPTIONAL) b = undefined;
    if (typeof a === 'number' && typeof b === 'number') return !Number.isNaN(a) && !Number.isNaN(b) && a === b;
    return a === b;
  }

  sameValueZero(a, b) {
    if (a === OPTIONAL) a = undefined;
    if (b === OPTIONAL) b = undefined;
    if (typeof a === 'number' && typeof b === 'number') return a === b || (Number.isNaN(a) && Number.isNaN(b));
    return a === b;
  }

  looseEqual(a, b) {
    if (a === OPTIONAL) a = undefined;
    if (b === OPTIONAL) b = undefined;
    if (a === null && b === undefined || a === undefined && b === null) return true;
    if (typeof a === typeof b) return this.strictEqual(a, b);
    if (a === null || a === undefined || b === null || b === undefined) return false;
    if (typeof a === 'boolean' || typeof b === 'boolean') return this.looseEqual(this.toNumber(a), b);
    if (typeof a === 'number' && typeof b === 'string') return this.strictEqual(a, this.toNumber(b));
    if (typeof a === 'string' && typeof b === 'number') return this.strictEqual(this.toNumber(a), b);
    return false;
  }

  toInt32(value) {
    const number = this.toNumber(value);
    if (!Number.isFinite(number) || number === 0) return 0;
    return (Math.trunc(number) | 0);
  }

  toUint32(value) {
    return this.toInt32(value) >>> 0;
  }

  createArray(elements) {
    const arr = elements || [];
    if (arr.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
    this.charge(24 + arr.length * 8);
    return arr;
  }

  createObject() {
    const obj = Object.create(null);
    this.charge(24);
    return obj;
  }

  defineProperty(object, key, value, loc) {
    if (BLOCKED_NAMES.has(key)) this.fail('TypeError', 'Property ' + key + ' is not allowed', loc);
    if (this.frozen.has(object)) this.fail('TypeError', 'Cannot modify a frozen object', loc);
    if (!Object.prototype.hasOwnProperty.call(object, key)) {
      if (Object.keys(object).length >= this.limits.maxObjectKeys) throw new LimitError('memory_limit');
      this.charge(24 + key.length * 2);
    }
    object[key] = value;
    return value;
  }

  installGlobals(inputs) {
    const global = this.globalEnv;
    const frozenObject = (obj) => { this.frozen.add(obj); return obj; };

    const inputObject = Object.create(null);
    this.charge(24);
    const entries = inputs && typeof inputs === 'object' ? Object.keys(inputs) : [];
    for (const name of entries) {
      const text = inputs[name];
      inputObject[name] = text;
      this.charge(40 + name.length * 2);
    }
    frozenObject(inputObject);
    global.declare('inputs', inputObject, 'const');

    const define = (name, value) => global.declare(name, value, 'const');
    const native = (name, fn) => new JsFunction({ name, native: fn });

    define('undefined', undefined);
    define('NaN', NaN);
    define('Infinity', Infinity);

    define('print', native('print', async (args, loc) => {
      const budget = this.createFormatBudget(5000, 4096);
      const parts = [];
      for (const arg of args) {
        parts.push(this.formatPrintValue(arg, 0, new Set(), budget));
        const wait = this.tick();
        if (wait) await wait;
      }
      const line = parts.join(' ');
      if (line.length > 4000) this.fail('RangeError', 'Log line is too long', loc);
      const bytes = codeByteLength(line);
      const lines = line.length === 0 ? 0 : line.split('\n').length;
      if (this.logs.length >= this.limits.maxLogLines || this.logLines + lines > this.limits.maxLogLines ||
          this.logBytes + bytes > this.limits.maxLogBytes) {
        throw new LimitError('output_limit');
      }
      this.charge(bytes);
      this.logs.push(line);
      this.logBytes += bytes;
      this.logLines += lines;
      return undefined;
    }));

    if (!this.callTool?.ptc?.leaf) define('writeOutput', native('writeOutput', async (args, loc) => {
      const rawName = args[0];
      const rawContent = args[1];
      const name = cleanCodePath(rawName);
      if (!name) this.fail('TypeError', 'Invalid output name', loc);
      if (typeof rawContent !== 'string') this.fail('TypeError', 'Output content must be a string', loc);
      const existing = this.outputs.get(name);
      const previousSize = existing ? existing.size : 0;
      const bytes = codeByteLength(rawContent);
      if (bytes > this.limits.maxOutputBytes || this.outputBytes - previousSize + bytes > this.limits.maxOutputBytes) {
        throw new LimitError('output_limit');
      }
      if (!existing && this.outputs.size >= this.limits.maxOutputFiles) throw new LimitError('output_limit');
      this.guardString(rawContent.length);
      this.charge(rawContent.length * 2);
      const size = bytes;
      this.outputs.set(name, { name, content: rawContent, size });
      this.outputBytes = this.outputBytes - previousSize + bytes;
      return undefined;
    }));

    if (this.callTool) {
      const prepare = (args, loc) => {
        const name = args[0];
        if (typeof name !== 'string' || !name || name.length > 64) {
          this.fail('TypeError', 'Tool name must be a non-empty string', loc);
        }
        let rawParams = args[1];
        if (rawParams === undefined || rawParams === null) rawParams = Object.create(null);
        if (rawParams === OPTIONAL || typeof rawParams !== 'object' || Array.isArray(rawParams) || rawParams instanceof JsFunction) {
          this.fail('TypeError', 'Tool parameters must be an object', loc);
        }
        let params;
        try {
          const normalized = this.runtimeToToolValue(rawParams, new Set(), loc, 0, { bytes: 0, nodes: 0 });
          if (normalized === null || typeof normalized !== 'object' || Array.isArray(normalized)) {
            this.fail('TypeError', 'Tool parameters must be an object', loc);
          }
          const encoded = JSON.stringify(normalized);
          if (typeof encoded !== 'string') this.fail('TypeError', 'Tool parameters must be JSON values', loc);
          if (codeByteLength(encoded) > TOOL_PARAM_MAX_BYTES) this.fail('RangeError', 'Tool parameters are too large', loc);
          this.charge(encoded.length * 2);
          params = JSON.parse(encoded);
        } catch (error) {
          if (error instanceof LimitError || error instanceof ScriptRuntimeError) throw error;
          throw new ScriptRuntimeError('TypeError', 'Tool parameters must be JSON values', loc);
        }
        return { name, params };
      };
      const waitFor = async (operation) => {
        await this.checkpoint();
        const start = this.clock();
        try { return await operation(); }
        finally {
          const end = this.clock();
          this.startedAt += Math.max(0, end - start);
          this.sliceStart = end;
          if (this.signal?.aborted) throw new LimitError('aborted');
        }
      };
      const invoke = async ({name, params}, loc) => {
        if (this.signal?.aborted) throw new LimitError('aborted');
        let text;
        try { text = await this.callTool(name, params, this.signal); }
        catch (error) {
          if (error instanceof LimitError) throw error;
          text = '{"ok":false,"error":"tool_failed"}';
        }
        if (typeof text !== 'string') this.fail('TypeError', 'Tool returned an invalid result', loc);
        if (codeByteLength(text) > 262144) this.fail('RangeError', 'Tool result is too large', loc);
        return this.chargeString(text);
      };
      define('callTool', native('callTool', async (args, loc) => {
        const call = prepare(args, loc);
        return waitFor(() => invoke(call, loc));
      }));
      const ptc = this.callTool.ptc;
      if (ptc) {
        const project = (text, loc) => {
          const data = JSON.parse(text);
          const output = [data?.output,data?.text,data?.content].find(v=>typeof v==='string') ?? text;
          return this.jsonToRuntime({ok:data?.ok !== false,isError:data?.ok === false,output,data,error:data?.error ?? null},loc);
        };
        const tools = Object.create(null);
        for (const name of ptc.names) {
          if (BLOCKED_NAMES.has(name)) continue;
          tools[name] = native('tools.'+name,async(args,loc)=>{
            const call = prepare([name,...args],loc);
            return project(await waitFor(()=>invoke(call,loc)),loc);
          });
        }
        define('tools',freezeObjectFn(this,tools));
        // Evaluate arguments serially. Only normalized host reads overlap, never AST evaluation.
        this.parallel = async (node, env, loc) => {
          const list=node.arguments[0];
          if (node.arguments.length!==1 || list?.type!=='ArrayExpression' || list.elements.length>32)
            this.fail('TypeError','Promise.all requires an array of up to 32 direct tool reads',loc);
          for (const item of list.elements) {
            const m=item?.callee;
            if (item?.type!=='CallExpression' || m?.type!=='MemberExpression' || m.computed ||
                m.object.type!=='Identifier' || m.object.name!=='tools' || !ptc.parallel.includes(m.property) ||
                item.arguments.length>1 || item.arguments[0]?.type==='SpreadElement')
              this.fail('TypeError','Only authorized read tools may run in parallel',loc);
          }
          const calls=[];
          for (const item of list.elements) {
            const params=item.arguments.length ? await this.evalExpr(item.arguments[0],env) : undefined;
            calls.push(prepare([item.callee.property,params],loc));
          }
          const texts=[];
          let next=0;
          const worker=async()=>{
            while(next<calls.length){
              const index=next++;
              texts[index]=await invoke(calls[index],loc);
            }
          };
          await waitFor(async()=>{
            const completed=await Promise.allSettled(Array.from({length:Math.min(3,calls.length)},worker));
            const failure=completed.find(r=>r.status==='rejected');
            if(failure)throw failure.reason;
          });
          return this.createArray(texts.map(text=>project(text,loc)));
        };
        if(ptc.cache){
          const key = (k,loc)=>{
            if(typeof k!=='string'||!k.length||k.length>128)this.fail('TypeError','Invalid cache key',loc);
            return k;
          };
          define('store',native('store',async([k,value,desc],loc)=>{
            if(desc!==undefined && (typeof desc!=='string'||desc.length>256))this.fail('TypeError','Invalid description',loc);
            if (!ptc.enabled())this.fail('Error','PTC disabled',loc);
            const json=JSON.stringify(this.runtimeToToolValue(value,new Set(),loc,0,{bytes:0,nodes:0}));
            if(typeof json!=='string'||!ptc.cache.put(key(k,loc),json))this.fail('RangeError','Session store limit',loc);
          }));
          define('load',native('load',async([k],loc)=>{
            if(!ptc.enabled())this.fail('Error','PTC disabled',loc);
            const json=ptc.cache.get(key(k,loc));
            if(json===undefined)return undefined;
            this.charge(json.length*2);
            return this.jsonToRuntime(JSON.parse(json),loc);
          }));
        }
      }
    }

    const parseIntFn = native('parseInt', async (args, loc) => {
      const text = args[0] === undefined ? 'undefined' : this.toStringValue(args[0], loc);
      if (args[1] === undefined || args[1] === null) return Number.parseInt(text, 10);
      const radix = this.toInt32(args[1]);
      if (radix === 0) return Number.parseInt(text, 10);
      if (radix < 2 || radix > 36) return NaN;
      return Number.parseInt(text, radix);
    });
    const parseFloatFn = native('parseFloat', async (args, loc) => {
      return Number.parseFloat(args[0] === undefined ? 'undefined' : this.toStringValue(args[0], loc));
    });
    define('parseInt', parseIntFn);
    define('parseFloat', parseFloatFn);
    define('isNaN', native('isNaN', async (args, loc) => Number.isNaN(this.toNumber(args[0], loc))));
    define('isFinite', native('isFinite', async (args, loc) => Number.isFinite(this.toNumber(args[0], loc))));

    const booleanFn = native('Boolean', async (args) => this.truthy(args[0]));
    define('Boolean', booleanFn);

    const stringFn = native('String', async (args, loc) => {
      if (!args.length) return '';
      const value = this.toStringValue(args[0], loc);
      return this.chargeString(value);
    });
    stringFn.properties.set('fromCharCode', native('fromCharCode', async (args) => {
      let out = '';
      for (const arg of args) {
        const code = this.toUint32(arg) & 0xffff;
        out += String.fromCharCode(code);
      }
      return this.chargeString(out);
    }));
    define('String', stringFn);

    const numberFn = native('Number', async (args, loc) => this.toNumber(args[0], loc));
    numberFn.properties.set('isFinite', native('isFinite', async (args) => typeof args[0] === 'number' && Number.isFinite(args[0])));
    numberFn.properties.set('isInteger', native('isInteger', async (args) => typeof args[0] === 'number' && Number.isInteger(args[0])));
    numberFn.properties.set('isNaN', native('isNaN', async (args) => typeof args[0] === 'number' && Number.isNaN(args[0])));
    numberFn.properties.set('isSafeInteger', native('isSafeInteger', async (args) => typeof args[0] === 'number' && Number.isSafeInteger(args[0])));
    numberFn.properties.set('parseInt', parseIntFn);
    numberFn.properties.set('parseFloat', parseFloatFn);
    numberFn.properties.set('MAX_SAFE_INTEGER', Number.MAX_SAFE_INTEGER);
    numberFn.properties.set('MIN_SAFE_INTEGER', Number.MIN_SAFE_INTEGER);
    numberFn.properties.set('MAX_VALUE', Number.MAX_VALUE);
    numberFn.properties.set('MIN_VALUE', Number.MIN_VALUE);
    numberFn.properties.set('EPSILON', Number.EPSILON);
    numberFn.properties.set('NaN', NaN);
    numberFn.properties.set('POSITIVE_INFINITY', Infinity);
    numberFn.properties.set('NEGATIVE_INFINITY', -Infinity);
    define('Number', numberFn);

    const arrayFn = native('Array', async (args) => {
      if (args.length === 1 && typeof args[0] === 'number') {
        const length = args[0];
        if (!Number.isInteger(length) || length < 0 || length > this.limits.maxArrayLength) {
          this.fail('RangeError', 'Invalid array length', null);
        }
        const arr = new Array(length).fill(undefined);
        this.charge(24 + length * 8);
        return arr;
      }
      return this.createArray(args.slice());
    });
    arrayFn.properties.set('isArray', native('isArray', async (args) => Array.isArray(args[0])));
    arrayFn.properties.set('from', native('from', async (args, loc) => {
      const source = args[0];
      const mapper = args[1];
      if (mapper !== undefined && mapper !== null && !(mapper instanceof JsFunction)) {
        this.fail('TypeError', 'Array.from mapper must be a function', loc);
      }
      if (!Array.isArray(source) && typeof source !== 'string') {
        this.fail('TypeError', 'Array.from only supports arrays and strings', loc);
      }
      const length = source.length;
      if (length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
      const out = [];
      this.charge(24 + length * 8);
      for (let i = 0; i < length; i++) {
        const wait = this.tick(); if (wait) await wait;
        const item = source[i];
        const value = mapper ? await this.callValue(mapper, [item, i], loc) : item;
        if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
        out.push(value);
      }
      return out;
    }));
    define('Array', arrayFn);

    const math = Object.create(null);
    this.charge(24);
    const mathConst = { PI: Math.PI, E: Math.E, LN2: Math.LN2, LN10: Math.LN10, SQRT2: Math.SQRT2, SQRT1_2: Math.SQRT1_2 };
    for (const key of Object.keys(mathConst)) math[key] = mathConst[key];
    const mathUnary = {
      abs: Math.abs, ceil: Math.ceil, floor: Math.floor, round: Math.round, trunc: Math.trunc,
      sqrt: Math.sqrt, cbrt: Math.cbrt, log: Math.log, log2: Math.log2, log10: Math.log10,
      exp: Math.exp, sign: Math.sign, sin: Math.sin, cos: Math.cos, tan: Math.tan,
    };
    for (const key of Object.keys(mathUnary)) {
      math[key] = native('Math.' + key, async (args, loc) => mathUnary[key](this.toNumber(args[0], loc)));
    }
    math.max = native('Math.max', async (args, loc) => {
      let result = -Infinity;
      for (const arg of args) {
        const number = this.toNumber(arg, loc);
        if (Number.isNaN(number)) return NaN;
        if (number > result) result = number;
      }
      return result;
    });
    math.min = native('Math.min', async (args, loc) => {
      let result = Infinity;
      for (const arg of args) {
        const number = this.toNumber(arg, loc);
        if (Number.isNaN(number)) return NaN;
        if (number < result) result = number;
      }
      return result;
    });
    math.pow = native('Math.pow', async (args, loc) => Math.pow(this.toNumber(args[0], loc), this.toNumber(args[1], loc)));
    freezeObjectFn(this, math);
    define('Math', math);

    const json = Object.create(null);
    this.charge(24);
    json.parse = native('JSON.parse', async (args, loc) => {
      if (typeof args[0] !== 'string') this.fail('SyntaxError', 'JSON.parse expects a string', loc);
      const text = args[0];
      this.guardString(text.length);
      this.charge(text.length * 2);
      let parsed;
      try { parsed = JSON.parse(text); } catch { this.fail('SyntaxError', 'Invalid JSON', loc); }
      return this.jsonToRuntime(parsed, loc);
    });
    json.stringify = native('JSON.stringify', async (args, loc) => {
      const value = args[0];
      let space = 0;
      if (args.length >= 3) {
        const raw = args[2];
        if (typeof raw === 'number') space = Math.min(10, Math.max(0, Math.trunc(raw)));
        else if (typeof raw === 'string') space = raw.slice(0, 10);
      } else if (args.length === 2 && args[1] !== null && args[1] !== undefined) {
        const raw = args[1];
        if (typeof raw === 'number') space = Math.min(10, Math.max(0, Math.trunc(raw)));
        else if (typeof raw === 'string') space = raw.slice(0, 10);
        else this.fail('TypeError', 'JSON.stringify replacer is not supported', loc);
      }
      if (space === 0) space = '';
      let sanitized;
      try { sanitized = this.runtimeToJson(value, new Set(), loc); } catch (error) { if (error instanceof ScriptRuntimeError) throw error; throw error; }
      if (sanitized === undefined) return undefined;
      const text = JSON.stringify(sanitized, null, space);
      return this.chargeString(text);
    });
    freezeObjectFn(this, json);
    define('JSON', json);

    const objectFn = native('Object', async (args, loc) => {
      const value = args[0];
      if (value === null || value === undefined) this.fail('TypeError', 'Cannot convert undefined or null to object', loc);
      return value;
    });
    objectFn.properties.set('keys', native('Object.keys', async (args, loc) => {
      const keys = this.ownKeys(args[0], loc);
      return this.createArray(keys);
    }));
    objectFn.properties.set('values', native('Object.values', async (args, loc) => {
      const value = args[0];
      this.ownKeys(value, loc);
      const result = [];
      this.charge(24);
      for (const key of this.ownKeys(value, loc)) result.push(this.getMember(value, key, loc));
      return this.createArray(result);
    }));
    objectFn.properties.set('entries', native('Object.entries', async (args, loc) => {
      const value = args[0];
      const keys = this.ownKeys(value, loc);
      const rows = [];
      this.charge(24);
      for (const key of keys) {
        const pair = [key, this.getMember(value, key, loc)];
        this.charge(24);
        rows.push(pair);
      }
      return this.createArray(rows);
    }));
    objectFn.properties.set('fromEntries', native('Object.fromEntries', async (args, loc) => {
      const source = args[0];
      if (!Array.isArray(source)) this.fail('TypeError', 'Object.fromEntries expects an array', loc);
      const out = this.createObject();
      for (const entry of source) {
        if (!Array.isArray(entry) || entry.length < 2) this.fail('TypeError', 'Each entry must be a pair', loc);
        const key = propertyKey(entry[0], this, loc);
        this.defineProperty(out, key, entry[1], loc);
      }
      return out;
    }));
    objectFn.properties.set('assign', native('Object.assign', async (args, loc) => {
      const target = args[0];
      if (!this.isMutableObject(target)) this.fail('TypeError', 'Object.assign target must be an object', loc);
      for (let i = 1; i < args.length; i++) {
        const source = args[i];
        if (source === null || source === undefined) continue;
        const keys = this.ownKeys(source, loc);
        for (const key of keys) {
          this.setMember(target, key, this.getMember(source, key, loc), loc);
        }
      }
      return target;
    }));
    objectFn.properties.set('hasOwn', native('Object.hasOwn', async (args, loc) => {
      const obj = args[0];
      if (obj === null || obj === undefined) this.fail('TypeError', 'Cannot convert undefined or null to object', loc);
      const key = propertyKey(args[1], this, loc);
      if (Array.isArray(obj)) return isArrayIndex(key) ? Number(key) < obj.length : false;
      if (typeof obj === 'object' || obj instanceof JsFunction) return Object.prototype.hasOwnProperty.call(obj, key);
      return false;
    }));
    objectFn.properties.set('freeze', native('Object.freeze', async (args) => {
      const target = args[0];
      if (target && (typeof target === 'object' || target instanceof JsFunction)) freezeObjectFn(this, target);
      return target;
    }));
    define('Object', objectFn);
  }

  isMutableObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  ownKeys(value, loc) {
    if (value === null || value === undefined) this.fail('TypeError', 'Cannot convert undefined or null to object', loc);
    if (Array.isArray(value)) {
      const keys = [];
      for (let i = 0; i < value.length; i++) keys.push(String(i));
      return keys;
    }
    if (typeof value === 'string') {
      if (value.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
      const keys = [];
      for (let i = 0; i < value.length; i++) keys.push(String(i));
      return keys;
    }
    if (value instanceof JsFunction) return [...value.properties.keys()];
    if (typeof value === 'object') return Object.keys(value);
    return [];
  }

  jsonToRuntime(value, loc, depth = 0, state = null) {
    const context = state || { nodes: 0 };
    context.nodes += 1;
    if (context.nodes > 50000) throw new LimitError('memory_limit');
    if (depth > 48) this.fail('RangeError', 'JSON is nested too deeply', loc);
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      this.charge(16);
      const out = [];
      for (const item of value) out.push(this.jsonToRuntime(item, loc, depth + 1, context));
      this.charge(out.length * 8);
      if (out.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
      return out;
    }
    if (typeof value === 'object') {
      const out = Object.create(null);
      this.charge(24);
      const keys = Object.keys(value);
      if (keys.length > this.limits.maxObjectKeys) throw new LimitError('memory_limit');
      for (const key of keys) {
        if (BLOCKED_NAMES.has(key)) this.fail('SyntaxError', 'Invalid JSON key', loc);
        this.charge(24 + key.length * 2);
        out[key] = this.jsonToRuntime(value[key], loc, depth + 1, context);
      }
      return out;
    }
    return undefined;
  }

  runtimeToJson(value, seen, loc, depth = 0) {
    if (value === undefined || value === null) return null;
    if (value === OPTIONAL) return null;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      if (typeof value === 'number' && !Number.isFinite(value)) return null;
      return value;
    }
    if (value instanceof JsFunction) return undefined;
    if (depth > 64) this.fail('RangeError', 'Value is nested too deeply', loc);
    if (typeof value === 'object') {
      if (seen.has(value)) this.fail('TypeError', 'Converting circular structure to JSON', loc);
      seen.add(value);
      let result;
      if (Array.isArray(value)) {
        result = [];
        for (let i = 0; i < value.length; i++) {
          const item = this.runtimeToJson(value[i], seen, loc, depth + 1);
          result.push(item === undefined ? null : item);
        }
      } else {
        result = Object.create(null);
        for (const key of Object.keys(value)) {
          const item = this.runtimeToJson(value[key], seen, loc, depth + 1);
          if (item !== undefined) result[key] = item;
        }
      }
      seen.delete(value);
      return result;
    }
    return null;
  }

  spendToolParam(budget, bytes, loc) {
    budget.bytes += bytes;
    if (budget.bytes > TOOL_PARAM_MAX_BYTES) {
      this.fail('RangeError', 'Tool parameters are too large', loc);
    }
  }

  // Normalizes runtime values into JSON-safe host values while enforcing the
  // same 64 KiB cap during traversal, before JSON.stringify can allocate a huge
  // host string from repeated references or many array elements.
  runtimeToToolValue(value, seen, loc, depth = 0, budget = { bytes: 0, nodes: 0 }) {
    budget.nodes += 1;
    if (budget.nodes > TOOL_PARAM_MAX_NODES) {
      this.fail('RangeError', 'Tool parameters are too large', loc);
    }
    if (value === undefined || value === OPTIONAL) return undefined;
    if (value === null) { this.spendToolParam(budget, 4, loc); return null; }
    if (typeof value === 'string') { this.spendToolParam(budget, codeByteLength(value) + 2, loc); return value; }
    if (typeof value === 'boolean') { this.spendToolParam(budget, 5, loc); return value; }
    if (typeof value === 'number') { this.spendToolParam(budget, 8, loc); return Number.isFinite(value) ? value : null; }
    if (value instanceof JsFunction) return undefined;
    if (depth > 32) this.fail('RangeError', 'Tool parameters are nested too deeply', loc);
    if (typeof value === 'object') {
      this.spendToolParam(budget, 2, loc);
      if (seen.has(value)) this.fail('TypeError', 'Tool parameters must not contain cycles', loc);
      seen.add(value);
      let out;
      if (Array.isArray(value)) {
        out = [];
        for (let i = 0; i < value.length; i++) {
          const item = this.runtimeToToolValue(value[i], seen, loc, depth + 1, budget);
          out.push(item === undefined ? null : item);
        }
      } else {
        out = Object.create(null);
        for (const key of Object.keys(value)) {
          if (BLOCKED_NAMES.has(key)) continue;
          this.spendToolParam(budget, codeByteLength(key) + 4, loc);
          const item = this.runtimeToToolValue(value[key], seen, loc, depth + 1, budget);
          if (item !== undefined) out[key] = item;
        }
      }
      seen.delete(value);
      return out;
    }
    return undefined;
  }

  sanitizeResult(value) {
    const budget = { bytes: this.limits.maxResultBytes, truncated: false };
    return this.sanitizeValue(value, 0, new Set(), budget);
  }

  sanitizeValue(value, depth, seen, budget) {
    if (budget.bytes <= 0) { budget.truncated = true; return null; }
    if (value === undefined || value === null || value === OPTIONAL) return null;
    if (typeof value === 'boolean') { budget.bytes -= 4; return value; }
    if (typeof value === 'number') { budget.bytes -= 8; return Number.isFinite(value) ? value : null; }
    if (typeof value === 'string') {
      const bytes = codeByteLength(value);
      if (bytes > budget.bytes) {
        budget.truncated = true;
        const room = Math.max(0, budget.bytes);
        budget.bytes = 0;
        if (room <= 0) return '';
        const suffix = room >= 3 ? '...' : '';
        return clipCodeText(value, room - codeByteLength(suffix)) + suffix;
      }
      budget.bytes -= bytes;
      return value;
    }
    if (value instanceof JsFunction) { budget.bytes -= 12; return '[Function]'; }
    if (depth >= 20) { budget.truncated = true; return null; }
    if (Array.isArray(value)) {
      if (seen.has(value)) { budget.bytes -= 10; return '[Circular]'; }
      seen.add(value);
      const out = [];
      const max = Math.min(value.length, 1000);
      for (let i = 0; i < max && budget.bytes > 0; i++) out.push(this.sanitizeValue(value[i], depth + 1, seen, budget));
      if (value.length > max) budget.truncated = true;
      seen.delete(value);
      return out;
    }
    if (typeof value === 'object') {
      if (seen.has(value)) { budget.bytes -= 10; return '[Circular]'; }
      seen.add(value);
      const out = Object.create(null);
      const keys = Object.keys(value);
      const max = Math.min(keys.length, 1000);
      for (let i = 0; i < max && budget.bytes > 0; i++) {
        const key = keys[i];
        budget.bytes -= codeByteLength(key) + 2;
        out[key] = this.sanitizeValue(value[key], depth + 1, seen, budget);
      }
      if (keys.length > max) budget.truncated = true;
      seen.delete(value);
      return out;
    }
    return null;
  }

  getMember(object, key, loc) {
    if (object === OPTIONAL) return OPTIONAL;
    if (object === null || object === undefined) {
      this.fail('TypeError', 'Cannot read properties of ' + String(object), loc);
    }
    const name = propertyKey(key, this, loc);
    if (BLOCKED_NAMES.has(name)) this.fail('TypeError', 'Access to property ' + name + ' is not allowed', loc);
    if (typeof object === 'string') {
      if (name === 'length') return object.length;
      if (isArrayIndex(name) && Number(name) < object.length) return object[Number(name)];
      if (STRING_METHODS.has(name)) return this.boundMethod(object, name);
      return undefined;
    }
    if (typeof object === 'number') {
      if (NUMBER_METHODS.has(name)) return this.boundMethod(object, name);
      return undefined;
    }
    if (typeof object === 'boolean') {
      if (BOOLEAN_METHODS.has(name)) return this.boundMethod(object, name);
      return undefined;
    }
    if (Array.isArray(object)) {
      if (name === 'length') return object.length;
      if (isArrayIndex(name)) {
        const index = Number(name);
        if (index < object.length) return object[index];
        return undefined;
      }
      if (ARRAY_METHODS.has(name)) return this.boundMethod(object, name);
      return undefined;
    }
    if (object instanceof JsFunction) {
      if (name === 'name') return object.name;
      if (name === 'length') {
        if (!object.params) return 0;
        let count = 0;
        for (const param of object.params) { if (param.rest) break; count += 1; }
        return count;
      }
      if (object.properties.has(name)) return object.properties.get(name);
      return undefined;
    }
    if (typeof object === 'object') {
      if (Object.prototype.hasOwnProperty.call(object, name)) return object[name];
      if (OBJECT_METHODS.has(name)) return this.boundMethod(object, name);
      return undefined;
    }
    return undefined;
  }

  setMember(object, key, value, loc) {
    if (object === null || object === undefined) {
      this.fail('TypeError', 'Cannot set properties of ' + String(object), loc);
    }
    const name = propertyKey(key, this, loc);
    if (BLOCKED_NAMES.has(name)) this.fail('TypeError', 'Property ' + name + ' is not allowed', loc);
    if (this.frozen.has(object)) this.fail('TypeError', 'Cannot modify a read-only object', loc);
    if (Array.isArray(object)) {
      if (name === 'length') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > this.limits.maxArrayLength) {
          this.fail('RangeError', 'Invalid array length', loc);
        }
        if (value > object.length) this.charge((value - object.length) * 8);
        object.length = value;
        return value;
      }
      if (!isArrayIndex(name)) this.fail('TypeError', 'Cannot set property ' + name + ' on an array', loc);
      const index = Number(name);
      if (index >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
      if (index >= object.length) {
        this.charge((index + 1 - object.length) * 8);
        object.length = index + 1;
      }
      object[index] = value;
      return value;
    }
    if (object instanceof JsFunction) this.fail('TypeError', 'Cannot set properties on a function', loc);
    if (typeof object === 'object') {
      this.defineProperty(object, name, value, loc);
      return value;
    }
    this.fail('TypeError', 'Cannot set property on a primitive', loc);
  }

  boundMethod(receiver, name) {
    return new JsFunction({
      name,
      native: async (args, loc) => this.callBuiltinMethod(receiver, name, args, loc),
    });
  }

  async callValue(fn, args, loc) {
    if (!(fn instanceof JsFunction)) this.fail('TypeError', 'Value is not a function', loc);
    if (fn.native) {
      try {
        return await fn.native(args, loc);
      } catch (error) {
        if (error instanceof LimitError || error instanceof ScriptRuntimeError || error instanceof ThrowSignal || error instanceof ReturnSignal) throw error;
        this.fail('Error', 'Operation failed', loc);
      }
    }
    if (this.callDepth >= this.limits.maxCallDepth) this.fail('RangeError', 'Maximum call depth exceeded', loc);
    const wait = this.tick();
    if (wait) await wait;
    this.callDepth += 1;
    const callEnv = new Env(fn.env, true);
    try {
      if (fn.selfName) callEnv.declare(fn.selfName, fn, 'const', loc);
      const params = fn.params || [];
      let argIndex = 0;
      for (const param of params) {
        let value;
        if (param.rest) {
          value = this.createArray(args.slice(argIndex));
          argIndex = args.length;
        } else {
          value = argIndex < args.length ? args[argIndex] : undefined;
          argIndex += 1;
          if (value === undefined && param.default) value = await this.evalExpr(param.default, callEnv);
        }
        await this.bindPattern(param.pattern, value, callEnv, 'let', loc);
      }
      if (fn.expression) {
        return await this.evalExpr(fn.body, callEnv);
      }
      this.hoistScope(fn.body.body, callEnv);
      try {
        for (const stmt of fn.body.body) await this.evalStmt(stmt, callEnv);
      } catch (error) {
        if (error instanceof ReturnSignal) return error.value;
        throw error;
      }
      return undefined;
    } finally {
      this.callDepth -= 1;
    }
  }

  async bindPattern(pattern, value, env, kind, loc) {
    if (pattern.type === 'Identifier') {
      if (kind === 'assign') env.set(pattern.name, value, loc);
      else env.declare(pattern.name, value, kind, loc);
      return;
    }
    if (pattern.type === 'AssignmentPattern') {
      const actual = value === undefined ? await this.evalExpr(pattern.right, env) : value;
      await this.bindPattern(pattern.left, actual, env, kind, loc);
      return;
    }
    if (pattern.type === 'ArrayPattern') {
      const source = this.toIterableArray(value, loc);
      const out = [];
      let sourceIndex = 0;
      for (let i = 0; i < pattern.elements.length; i++) {
        const element = pattern.elements[i];
        if (element === null) { sourceIndex += 1; continue; }
        if (element.type === 'RestPattern') {
          const rest = source.slice(sourceIndex);
          await this.bindPattern(element.argument, this.createArray(rest), env, kind, loc);
          sourceIndex = source.length;
          continue;
        }
        const item = sourceIndex < source.length ? source[sourceIndex] : undefined;
        await this.bindPattern(element, item, env, kind, loc);
        sourceIndex += 1;
      }
      return;
    }
    if (pattern.type === 'ObjectPattern') {
      if (value === null || value === undefined || (typeof value !== 'object' && typeof value !== 'string')) {
        this.fail('TypeError', 'Cannot destructure a non-object value', loc);
      }
      const used = new Set();
      for (const prop of pattern.properties) {
        if (prop.type === 'RestPattern') {
          const rest = this.createObject();
          if (this.isMutableObject(value) || Array.isArray(value)) {
            for (const key of this.ownKeys(value, loc)) {
              if (!used.has(key)) this.defineProperty(rest, key, this.getMember(value, key, loc), loc);
            }
          }
          await this.bindPattern(prop.argument, rest, env, kind, loc);
          continue;
        }
        used.add(prop.key);
        const item = this.getMember(value, prop.key, loc);
        await this.bindPattern(prop.pattern, item, env, kind, loc);
      }
      return;
    }
    this.fail('SyntaxError', 'Unsupported binding pattern', loc);
  }

  toIterableArray(value, loc) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      if (value.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
      const items = Array.from(value);
      this.charge(24 + items.length * 8);
      return items;
    }
    this.fail('TypeError', 'Value is not iterable', loc);
  }

  varScope(env) {
    let current = env;
    while (current.parent && !current.functionScope) current = current.parent;
    return current;
  }

  hoistScope(statements, env) {
    for (const stmt of statements) {
      if (stmt.type === 'FunctionDeclaration') {
        const fn = new JsFunction({
          name: stmt.name, params: stmt.params, body: stmt.body, expression: false, env,
        });
        this.charge(64);
        if (env.vars.has(stmt.name) && env.vars.get(stmt.name).kind === 'const') {
          this.fail('SyntaxError', stmt.name + ' has already been declared', stmt);
        }
        env.declare(stmt.name, fn, 'var', stmt);
      }
    }
    this.hoistVarDeclarations(statements, this.varScope(env));
  }

  hoistVarDeclarations(statements, target) {
    const stack = [];
    for (let i = statements.length - 1; i >= 0; i--) stack.push(statements[i]);
    while (stack.length) {
      const stmt = stack.pop();
      if (!stmt || typeof stmt !== 'object') continue;
      switch (stmt.type) {
        case 'VariableDeclaration':
          if (stmt.kind === 'var') {
            for (const decl of stmt.declarations) this.declarePatternNames(decl.pattern, target, 'var', stmt);
          }
          break;
        case 'BlockStatement':
          for (let i = stmt.body.length - 1; i >= 0; i--) stack.push(stmt.body[i]);
          break;
        case 'IfStatement':
          if (stmt.alternate) stack.push(stmt.alternate);
          stack.push(stmt.consequent);
          break;
        case 'ForStatement':
          if (stmt.init && stmt.init.type === 'VariableDeclaration' && stmt.init.kind === 'var') stack.push(stmt.init);
          if (stmt.body) stack.push(stmt.body);
          break;
        case 'ForOfStatement':
        case 'ForInStatement':
          if (stmt.left && stmt.left.type === 'VariableDeclaration' && stmt.left.kind === 'var') stack.push(stmt.left);
          if (stmt.body) stack.push(stmt.body);
          break;
        case 'WhileStatement':
        case 'DoWhileStatement':
          if (stmt.body) stack.push(stmt.body);
          break;
        case 'TryStatement':
          if (stmt.finalizer) stack.push(stmt.finalizer);
          if (stmt.handler && stmt.handler.body) stack.push(stmt.handler.body);
          if (stmt.block) stack.push(stmt.block);
          break;
        default:
          break;
      }
    }
  }

  exportBlockFunctions(statements, blockEnv, outerEnv) {
    const target = this.varScope(outerEnv);
    if (target === blockEnv) return;
    for (const stmt of statements) {
      if (stmt.type !== 'FunctionDeclaration') continue;
      const binding = blockEnv.vars.get(stmt.name);
      if (!binding) continue;
      const existing = target.vars.get(stmt.name);
      if (existing) {
        if (existing.kind === 'const' || existing.kind === 'let') {
          this.fail('SyntaxError', stmt.name + ' has already been declared', stmt);
        }
        existing.value = binding.value;
      } else {
        target.vars.set(stmt.name, { value: binding.value, kind: 'var' });
      }
    }
  }

  declarePatternNames(pattern, env, kind, loc) {
    if (pattern.type === 'Identifier') {
      if (!env.vars.has(pattern.name)) env.declare(pattern.name, undefined, kind, loc);
      return;
    }
    if (pattern.type === 'AssignmentPattern') {
      this.declarePatternNames(pattern.left, env, kind, loc);
      return;
    }
    if (pattern.type === 'ArrayPattern') {
      for (const element of pattern.elements) {
        if (!element) continue;
        if (element.type === 'RestPattern') this.declarePatternNames(element.argument, env, kind, loc);
        else this.declarePatternNames(element, env, kind, loc);
      }
      return;
    }
    if (pattern.type === 'ObjectPattern') {
      for (const prop of pattern.properties) {
        if (prop.type === 'RestPattern') this.declarePatternNames(prop.argument, env, kind, loc);
        else this.declarePatternNames(prop.pattern, env, kind, loc);
      }
    }
  }

  async evalStmt(node, env) {
    const wait = this.tick();
    if (wait) await wait;
    this.currentLoc = { line: node.line, column: node.column };
    switch (node.type) {
      case 'EmptyStatement':
        return undefined;
      case 'BlockStatement': {
        const blockEnv = new Env(env);
        this.hoistScope(node.body, blockEnv);
        this.exportBlockFunctions(node.body, blockEnv, env);
        let last;
        for (const stmt of node.body) last = await this.evalStmt(stmt, blockEnv);
        return undefined;
      }
      case 'VariableDeclaration': {
        for (const decl of node.declarations) {
          const value = decl.init ? await this.evalExpr(decl.init, env) : undefined;
          if (node.kind === 'var') {
            if (decl.pattern.type === 'Identifier') this.varScope(env).set(decl.pattern.name, value, node);
            else await this.bindPattern(decl.pattern, value, env, 'assign', node);
          } else {
            await this.bindPattern(decl.pattern, value, env, node.kind, node);
          }
        }
        return undefined;
      }
      case 'FunctionDeclaration':
        return undefined;
      case 'ExpressionStatement':
        return await this.evalExpr(node.expression, env);
      case 'IfStatement':
        if (this.truthy(await this.evalExpr(node.test, env))) return await this.evalStmt(node.consequent, env);
        if (node.alternate) return await this.evalStmt(node.alternate, env);
        return undefined;
      case 'WhileStatement':
        for (;;) {
          const loopWait = this.tick();
          if (loopWait) await loopWait;
          if (!this.truthy(await this.evalExpr(node.test, env))) break;
          try {
            await this.evalStmt(node.body, env);
          } catch (error) {
            if (error instanceof BreakSignal) break;
            if (!(error instanceof ContinueSignal)) throw error;
          }
        }
        return undefined;
      case 'DoWhileStatement':
        for (;;) {
          const loopWait = this.tick();
          if (loopWait) await loopWait;
          try {
            await this.evalStmt(node.body, env);
          } catch (error) {
            if (error instanceof BreakSignal) break;
            if (!(error instanceof ContinueSignal)) throw error;
          }
          if (!this.truthy(await this.evalExpr(node.test, env))) break;
        }
        return undefined;
      case 'ForStatement':
        return await this.evalFor(node, env);
      case 'ForOfStatement':
      case 'ForInStatement':
        return await this.evalForEach(node, env);
      case 'ReturnStatement':
        throw new ReturnSignal(node.argument ? await this.evalExpr(node.argument, env) : undefined);
      case 'BreakStatement':
        throw new BreakSignal();
      case 'ContinueStatement':
        throw new ContinueSignal();
      case 'ThrowStatement': {
        const value = await this.evalExpr(node.argument, env);
        throw new ThrowSignal(value, this.currentLoc);
      }
      case 'TryStatement':
        return await this.evalTry(node, env);
      default:
        this.fail('Error', 'Unsupported statement ' + node.type, this.currentLoc);
    }
  }

  async evalFor(node, env) {
    const loopEnv = new Env(env);
    if (node.init) {
      if (node.init.type === 'VariableDeclaration') await this.evalStmt(node.init, loopEnv);
      else await this.evalExpr(node.init, loopEnv);
    }
    for (;;) {
      const wait = this.tick();
      if (wait) await wait;
      if (node.test && !this.truthy(await this.evalExpr(node.test, loopEnv))) break;
      try {
        await this.evalStmt(node.body, loopEnv);
      } catch (error) {
        if (error instanceof BreakSignal) break;
        if (!(error instanceof ContinueSignal)) throw error;
      }
      if (node.update) await this.evalExpr(node.update, loopEnv);
    }
    return undefined;
  }

  async evalForEach(node, env) {
    const right = await this.evalExpr(node.right, env);
    let iterable;
    if (node.type === 'ForOfStatement') {
      iterable = this.toIterableArray(right, node);
    } else {
      if (right === null || right === undefined) iterable = [];
      else if (typeof right === 'string') {
        if (right.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
        const keys = [];
        for (let i = 0; i < right.length; i++) keys.push(String(i));
        iterable = this.createArray(keys);
      } else if (Array.isArray(right)) {
        const keys = [];
        for (let i = 0; i < right.length; i++) keys.push(String(i));
        iterable = this.createArray(keys);
      } else if (typeof right === 'object') {
        iterable = this.createArray(this.ownKeys(right, node));
      } else iterable = [];
    }
    const isDeclaration = node.left.type === 'VariableDeclaration';
    const varTarget = this.varScope(env);
    for (let index = 0; index < iterable.length; index++) {
      const wait = this.tick();
      if (wait) await wait;
      const item = iterable[index];
      const iterEnv = new Env(env);
      if (isDeclaration) {
        const kind = node.left.kind;
        const pattern = node.left.declarations[0].pattern;
        if (kind === 'var') await this.bindPattern(pattern, item, varTarget, 'var', node);
        else await this.bindPattern(pattern, item, iterEnv, kind, node);
      } else {
        await this.assignTarget(node.left, item, env);
      }
      try {
        await this.evalStmt(node.body, iterEnv);
      } catch (error) {
        if (error instanceof BreakSignal) break;
        if (!(error instanceof ContinueSignal)) throw error;
      }
    }
    return undefined;
  }

  async evalTry(node, env) {
    let outcome = null;
    try {
      await this.evalStmt(node.block, env);
    } catch (error) {
      outcome = error;
    }
    if (outcome instanceof LimitError) throw outcome;
    if (outcome && node.handler && !(outcome instanceof ReturnSignal) && !(outcome instanceof BreakSignal) && !(outcome instanceof ContinueSignal)) {
      const value = outcome instanceof ThrowSignal
        ? outcome.value
        : this.errorObjectFor(outcome);
      outcome = null;
      const catchEnv = new Env(env);
      if (node.handler.param) await this.bindPattern(node.handler.param, value, catchEnv, 'let', node);
      try {
        await this.evalStmt(node.handler.body, catchEnv);
      } catch (error) {
        outcome = error;
      }
    }
    if (node.finalizer) {
      try {
        await this.evalStmt(node.finalizer, env);
      } catch (error) {
        outcome = error;
      }
    }
    if (outcome) throw outcome;
    return undefined;
  }

  errorObjectFor(error) {
    const obj = this.createObject();
    obj.name = error instanceof ScriptRuntimeError ? (error.errorName || 'Error') : 'Error';
    obj.message = error instanceof Error ? String(error.message || 'Error') : 'Error';
    return obj;
  }

  async evalExpr(node, env) {
    const value = await this.evalExprRaw(node, env);
    return value === OPTIONAL ? undefined : value;
  }

  async evalExprRaw(node, env) {
    const wait = this.tick();
    if (wait) await wait;
    this.currentLoc = { line: node.line, column: node.column };
    const loc = this.currentLoc;
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Identifier':
        return env.get(node.name, loc);
      case 'TemplateLiteral': {
        let out = node.quasis[0] || '';
        for (let i = 0; i < node.expressions.length; i++) {
          const value = await this.evalExpr(node.expressions[i], env);
          const text = typeof value === 'string' ? value : this.toStringValue(value, loc);
          this.guardString(out.length + text.length + (node.quasis[i + 1] || '').length);
          this.charge((text.length + (node.quasis[i + 1] || '').length) * 2);
          out = out + text + (node.quasis[i + 1] || '');
        }
        this.guardString(out.length);
        return out;
      }
      case 'ArrayExpression': {
        const out = [];
        this.charge(24);
        for (const element of node.elements) {
          if (element === null) {
            out.push(undefined);
            continue;
          }
          if (element.type === 'SpreadElement') {
            const spread = await this.evalExpr(element.argument, env);
            const items = this.toIterableArray(spread, loc);
            for (const item of items) {
              if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
              out.push(item);
            }
            this.charge(items.length * 8);
            continue;
          }
          const value = await this.evalExpr(element, env);
          if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
          out.push(value);
          this.charge(8);
        }
        return out;
      }
      case 'ObjectExpression': {
        const out = this.createObject();
        for (const prop of node.properties) {
          if (prop.type === 'SpreadProperty') {
            const spread = await this.evalExpr(prop.argument, env);
            if (spread === null || spread === undefined) continue;
            if (typeof spread !== 'object' && typeof spread !== 'string' && !(spread instanceof JsFunction)) continue;
            for (const key of this.ownKeys(spread, loc)) {
              this.defineProperty(out, key, this.getMember(spread, key, loc), loc);
            }
            continue;
          }
          let key;
          if (prop.computed) key = propertyKey(await this.evalExpr(prop.keyExpr, env), this, loc);
          else key = prop.key;
          this.defineProperty(out, key, await this.evalExpr(prop.value, env), loc);
        }
        return out;
      }
      case 'FunctionExpression': {
        this.charge(64);
        return new JsFunction({
          name: node.name || 'anonymous', params: node.params, body: node.body,
          expression: false, env, selfName: node.name || null,
        });
      }
      case 'ArrowFunction': {
        this.charge(64);
        return new JsFunction({
          name: 'anonymous', params: node.params, body: node.body,
          expression: node.expression, env,
        });
      }
      case 'MemberExpression': {
        const object = await this.evalExprRaw(node.object, env);
        if (object === OPTIONAL) return OPTIONAL;
        if (node.optional && (object === null || object === undefined)) return OPTIONAL;
        const key = node.computed ? await this.evalExpr(node.property, env) : node.property;
        return this.getMember(object, key, loc);
      }
      case 'CallExpression': {
        if (this.parallel && node.callee.type==='MemberExpression' && !node.callee.computed &&
            node.callee.object.type==='Identifier' && node.callee.object.name==='Promise' && node.callee.property==='all')
          return this.parallel(node,env,loc);
        const callee = await this.evalExprRaw(node.callee, env);
        if (callee === OPTIONAL) return OPTIONAL;
        if (node.optional && (callee === null || callee === undefined)) return OPTIONAL;
        const args = [];
        this.charge(16);
        for (const argNode of node.arguments) {
          if (argNode.type === 'SpreadElement') {
            const spread = await this.evalExpr(argNode.argument, env);
            const items = this.toIterableArray(spread, loc);
            for (const item of items) {
              if (args.length >= 10000) throw new LimitError('memory_limit');
              args.push(item);
            }
            this.charge(items.length * 8);
          } else {
            if (args.length >= 10000) throw new LimitError('memory_limit');
            args.push(await this.evalExpr(argNode, env));
            this.charge(8);
          }
        }
        return await this.callValue(callee, args, loc);
      }
      case 'UnaryExpression': {
        if (node.operator === 'typeof' && node.argument.type === 'Identifier') {
          const binding = env.lookup(node.argument.name);
          if (!binding) return 'undefined';
          const value = env.get(node.argument.name, loc);
          return this.typeofValue(value);
        }
        const value = await this.evalExpr(node.argument, env);
        if (node.operator === 'await') return value;
        if (node.operator === 'typeof') return this.typeofValue(value);
        if (node.operator === '!') return !this.truthy(value);
        if (node.operator === 'void') return undefined;
        if (node.operator === '-') return -this.toNumber(value, loc);
        if (node.operator === '+') return this.toNumber(value, loc);
        if (node.operator === '~') return ~this.toInt32(value);
        this.fail('SyntaxError', 'Unsupported unary operator ' + node.operator, loc);
        break;
      }
      case 'UpdateExpression': {
        const ref = await this.resolveReference(node.argument, env, loc);
        const old = this.toNumber(await ref.get(), loc);
        const next = node.operator === '++' ? old + 1 : old - 1;
        await ref.set(next);
        return node.prefix ? next : old;
      }
      case 'BinaryExpression': {
        const left = await this.evalExpr(node.left, env);
        const right = await this.evalExpr(node.right, env);
        return this.applyBinary(node.operator, left, right, loc);
      }
      case 'LogicalExpression': {
        const left = await this.evalExpr(node.left, env);
        if (node.operator === '&&') {
          if (!this.truthy(left)) return left;
          return await this.evalExpr(node.right, env);
        }
        if (node.operator === '||') {
          if (this.truthy(left)) return left;
          return await this.evalExpr(node.right, env);
        }
        if (node.operator === '??') {
          if (left !== null && left !== undefined) return left;
          return await this.evalExpr(node.right, env);
        }
        this.fail('SyntaxError', 'Unsupported logical operator', loc);
        break;
      }
      case 'ConditionalExpression':
        if (this.truthy(await this.evalExpr(node.test, env))) return await this.evalExpr(node.consequent, env);
        return await this.evalExpr(node.alternate, env);
      case 'AssignmentExpression':
        return await this.evalAssignment(node, env, loc);
      case 'SequenceExpression': {
        let value;
        for (const expr of node.expressions) value = await this.evalExpr(expr, env);
        return value;
      }
      default:
        this.fail('Error', 'Unsupported expression ' + node.type, loc);
    }
  }

  typeofValue(value) {
    if (value === undefined || value === OPTIONAL) return 'undefined';
    if (value === null) return 'object';
    if (typeof value === 'boolean') return 'boolean';
    if (typeof value === 'number') return 'number';
    if (typeof value === 'string') return 'string';
    if (value instanceof JsFunction) return 'function';
    return 'object';
  }

  async resolveReference(node, env, loc) {
    if (node.type === 'Identifier') {
      return { get: async () => env.get(node.name, loc), set: async (value) => env.set(node.name, value, loc) };
    }
    if (node.type === 'MemberExpression') {
      if (node.optional) this.fail('SyntaxError', 'Invalid assignment target', loc);
      const object = await this.evalExpr(node.object, env);
      const key = node.computed ? await this.evalExpr(node.property, env) : node.property;
      return {
        get: async () => this.getMember(object, key, loc),
        set: async (value) => { this.setMember(object, key, value, loc); return value; },
      };
    }
    this.fail('SyntaxError', 'Invalid assignment target', loc);
  }

  async assignTarget(node, value, env) {
    if (node.type === 'Identifier') {
      env.set(node.name, value, node);
      return;
    }
    if (node.type === 'MemberExpression') {
      const object = await this.evalExpr(node.object, env);
      const key = node.computed ? await this.evalExpr(node.property, env) : node.property;
      this.setMember(object, key, value, node);
      return;
    }
    this.fail('SyntaxError', 'Invalid assignment target', node);
  }

  async evalAssignment(node, env, loc) {
    const ref = await this.resolveReference(node.left, env, loc);
    if (node.operator === '=') {
      const value = await this.evalExpr(node.right, env);
      return await ref.set(value);
    }
    if (node.operator === '&&=') {
      const old = await ref.get();
      if (!this.truthy(old)) return old;
      return await ref.set(await this.evalExpr(node.right, env));
    }
    if (node.operator === '||=') {
      const old = await ref.get();
      if (this.truthy(old)) return old;
      return await ref.set(await this.evalExpr(node.right, env));
    }
    if (node.operator === '??=') {
      const old = await ref.get();
      if (old !== null && old !== undefined) return old;
      return await ref.set(await this.evalExpr(node.right, env));
    }
    const old = await ref.get();
    const right = await this.evalExpr(node.right, env);
    const result = this.applyBinary(node.operator.slice(0, -1), old, right, loc);
    return await ref.set(result);
  }

  applyBinary(operator, left, right, loc) {
    if (operator === 'in') {
      if (right === null || right === undefined || (typeof right !== 'object' && !(right instanceof JsFunction))) {
        this.fail('TypeError', 'Cannot use in operator on this value', loc);
      }
      const key = propertyKey(left, this, loc);
      if (Array.isArray(right)) return isArrayIndex(key) ? Number(key) < right.length : Object.prototype.hasOwnProperty.call(right, key);
      if (right instanceof JsFunction) return right.properties.has(key) || key === 'name' || key === 'length';
      return Object.prototype.hasOwnProperty.call(right, key);
    }
    if (operator === '===') return this.strictEqual(left, right);
    if (operator === '!==') return !this.strictEqual(left, right);
    if (operator === '==') return this.looseEqual(left, right);
    if (operator === '!=') return !this.looseEqual(left, right);
    if (operator === '+') {
      if (typeof left === 'string' || typeof right === 'string') {
        const leftText = typeof left === 'string' ? left : this.toStringValue(left, loc);
        const rightText = typeof right === 'string' ? right : this.toStringValue(right, loc);
        this.guardString(leftText.length + rightText.length);
        const added = rightText.length + (typeof right === 'string' ? 0 : 0);
        this.charge(Math.max(0, added) * 2 + (typeof right === 'string' ? rightText.length * 2 : 0));
        return leftText + rightText;
      }
      return this.toNumber(left, loc) + this.toNumber(right, loc);
    }
    if (operator === '-') return this.toNumber(left, loc) - this.toNumber(right, loc);
    if (operator === '*') return this.toNumber(left, loc) * this.toNumber(right, loc);
    if (operator === '/') return this.toNumber(left, loc) / this.toNumber(right, loc);
    if (operator === '%') return this.toNumber(left, loc) % this.toNumber(right, loc);
    if (operator === '**') return this.toNumber(left, loc) ** this.toNumber(right, loc);
    if (operator === '<' || operator === '<=' || operator === '>' || operator === '>=') {
      if (typeof left === 'string' && typeof right === 'string') {
        if (operator === '<') return left < right;
        if (operator === '<=') return left <= right;
        if (operator === '>') return left > right;
        return left >= right;
      }
      const a = this.toNumber(left, loc);
      const b = this.toNumber(right, loc);
      if (operator === '<') return a < b;
      if (operator === '<=') return a <= b;
      if (operator === '>') return a > b;
      return a >= b;
    }
    if (operator === '&') return this.toInt32(left) & this.toInt32(right);
    if (operator === '|') return this.toInt32(left) | this.toInt32(right);
    if (operator === '^') return this.toInt32(left) ^ this.toInt32(right);
    if (operator === '<<') return this.toInt32(left) << (this.toUint32(right) & 31);
    if (operator === '>>') return this.toInt32(left) >> (this.toUint32(right) & 31);
    if (operator === '>>>') return this.toUint32(left) >>> (this.toUint32(right) & 31);
    this.fail('SyntaxError', 'Unsupported binary operator ' + operator, loc);
  }

  async callBuiltinMethod(receiver, name, args, loc) {
    if (typeof receiver === 'string') return await this.stringMethod(receiver, name, args, loc);
    if (Array.isArray(receiver)) return await this.arrayMethod(receiver, name, args, loc);
    if (typeof receiver === 'number') return await this.numberMethod(receiver, name, args, loc);
    if (typeof receiver === 'boolean') return await this.booleanMethod(receiver, name, args, loc);
    if (receiver && typeof receiver === 'object') return await this.objectMethod(receiver, name, args, loc);
    this.fail('TypeError', 'Method ' + name + ' is not supported', loc);
  }

  requireCallback(fn, name, loc) {
    if (!(fn instanceof JsFunction)) this.fail('TypeError', name + ' callback must be a function', loc);
    return fn;
  }

  async arrayMethod(array, name, args, loc) {
    if (MUTATING_ARRAY_METHODS.has(name) && this.frozen.has(array)) {
      this.fail('TypeError', 'Cannot modify a read-only array', loc);
    }
    switch (name) {
      case 'join':
      case 'toString': {
        if (name === 'toString') return await this.arrayMethod(array, 'join', [], loc);
        const separator = args[0] === undefined ? ',' : (args[0] === null ? ',' : this.toStringValue(args[0], loc));
        const budget = this.createFormatBudget();
        const parts = [];
        let total = 0;
        for (let i = 0; i < array.length; i++) {
          const wait = this.tick(); if (wait) await wait;
          const item = array[i];
          const piece = item !== null && item !== undefined ? this.toStringValue(item, loc, budget) : '';
          total += piece.length + (i > 0 ? separator.length : 0);
          if (total > this.maxStringChars) throw new LimitError('memory_limit');
          parts.push(piece);
        }
        const out = parts.join(separator);
        this.guardString(out.length);
        return this.chargeString(out);
      }
      case 'push': {
        for (const item of args) {
          if (array.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
          array.push(item);
          this.charge(8);
        }
        return array.length;
      }
      case 'pop': return array.length ? array.pop() : undefined;
      case 'shift': return array.length ? array.shift() : undefined;
      case 'unshift': {
        if (array.length + args.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
        for (let i = args.length - 1; i >= 0; i--) array.unshift(args[i]);
        this.charge(args.length * 8);
        return array.length;
      }
      case 'slice': {
        const start = this.normalizeIndex(this.toInteger(args[0], loc), array.length);
        const end = args.length > 1 && args[1] !== undefined ? this.normalizeIndex(this.toInteger(args[1], loc), array.length) : array.length;
        return this.createArray(array.slice(start, Math.max(start, end)));
      }
      case 'splice': {
        const start = this.normalizeIndex(this.toInteger(args[0], loc), array.length);
        const deleteCount = args.length < 2 ? array.length - start : Math.min(array.length - start, Math.max(0, this.toInteger(args[1], loc)));
        const inserted = args.slice(2);
        if (array.length - deleteCount + inserted.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
        const removed = array.splice(start, deleteCount, ...inserted);
        this.charge((inserted.length + removed.length) * 8);
        return this.createArray(removed);
      }
      case 'concat': {
        const out = array.slice();
        if (out.length > this.limits.maxArrayLength) throw new LimitError('memory_limit');
        this.charge(24 + out.length * 8);
        for (const item of args) {
          if (Array.isArray(item)) {
            for (const nested of item) {
              if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
              out.push(nested);
              this.charge(8);
            }
          } else {
            if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
            out.push(item);
            this.charge(8);
          }
        }
        return out;
      }
      case 'reverse': array.reverse(); return array;
      case 'indexOf':
      case 'includes': {
        const needle = args[0];
        let from = args.length > 1 ? this.toInteger(args[1], loc) : 0;
        if (from < 0) from = Math.max(0, array.length + from);
        for (let i = from; i < array.length; i++) {
          const wait = this.tick(); if (wait) await wait;
          if (name === 'includes' ? this.sameValueZero(array[i], needle) : this.strictEqual(array[i], needle)) return name === 'includes' ? true : i;
        }
        return name === 'includes' ? false : -1;
      }
      case 'lastIndexOf': {
        const needle = args[0];
        let from = args.length > 1 ? this.toInteger(args[1], loc) : array.length - 1;
        if (from < 0) from = array.length + from;
        if (from >= array.length) from = array.length - 1;
        for (let i = from; i >= 0; i--) {
          const wait = this.tick(); if (wait) await wait;
          if (this.strictEqual(array[i], needle)) return i;
        }
        return -1;
      }
      case 'map':
      case 'filter':
      case 'forEach':
      case 'some':
      case 'every':
      case 'find':
      case 'findIndex': {
        const fn = this.requireCallback(args[0], name, loc);
        const out = name === 'map' || name === 'filter' ? [] : null;
        if (out) this.charge(24);
        const length = array.length;
        for (let i = 0; i < length; i++) {
          const wait = this.tick(); if (wait) await wait;
          const value = array[i];
          const result = await this.callValue(fn, [value, i, array], loc);
          if (name === 'map') { out.push(result); this.charge(8); }
          else if (name === 'filter') { if (this.truthy(result)) { out.push(value); this.charge(8); } }
          else if (name === 'some' && this.truthy(result)) return true;
          else if (name === 'every' && !this.truthy(result)) return false;
          else if (name === 'find' && this.truthy(result)) return value;
          else if (name === 'findIndex' && this.truthy(result)) return i;
        }
        if (name === 'map' || name === 'filter') return out;
        if (name === 'some') return false;
        if (name === 'every') return true;
        if (name === 'find') return undefined;
        if (name === 'findIndex') return -1;
        return undefined;
      }
      case 'reduce':
      case 'reduceRight': {
        const fn = this.requireCallback(args[0], name, loc);
        const right = name === 'reduceRight';
        const hasInitial = args.length > 1;
        if (!array.length && !hasInitial) this.fail('TypeError', 'Reduce of empty array with no initial value', loc);
        let acc;
        let index = right ? array.length - 1 : 0;
        const step = right ? -1 : 1;
        if (hasInitial) {
          acc = args[1];
        } else {
          acc = array[index];
          index += step;
        }
        for (; index >= 0 && index < array.length; index += step) {
          const wait = this.tick(); if (wait) await wait;
          acc = await this.callValue(fn, [acc, array[index], index, array], loc);
        }
        return acc;
      }
      case 'sort': {
        const compare = args[0] === undefined ? null : this.requireCallback(args[0], 'sort', loc);
        const items = array.slice();
        this.charge(24 + items.length * 8);
        const runCompare = async (a, b) => {
          if (compare) {
            const result = this.toNumber(await this.callValue(compare, [a, b], loc), loc);
            return Number.isNaN(result) ? 0 : result;
          }
          const budget = this.createFormatBudget();
          const sa = this.toStringValue(a, loc, budget);
          const sb = this.toStringValue(b, loc, budget);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        };
        const mergesort = async (list) => {
          if (list.length < 2) return list;
          const mid = Math.floor(list.length / 2);
          const leftSlice = list.slice(0, mid);
          const rightSlice = list.slice(mid);
          this.charge(24 + leftSlice.length * 8 + 24 + rightSlice.length * 8);
          const left = await mergesort(leftSlice);
          const right = await mergesort(rightSlice);
          const out = [];
          this.charge(24);
          let i = 0;
          let j = 0;
          while (i < left.length && j < right.length) {
            const wait = this.tick(); if (wait) await wait;
            if ((await runCompare(left[i], right[j])) <= 0) { out.push(left[i++]); this.charge(8); }
            else { out.push(right[j++]); this.charge(8); }
          }
          while (i < left.length) { out.push(left[i++]); this.charge(8); }
          while (j < right.length) { out.push(right[j++]); this.charge(8); }
          return out;
        };
        const sorted = await mergesort(items);
        array.length = 0;
        for (const item of sorted) array.push(item);
        return array;
      }
      case 'flat': {
        const depth = args[0] === undefined ? 1 : Math.max(0, this.toInteger(args[0], loc));
        const out = [];
        const flatten = async (list, level) => {
          for (const item of list) {
            const wait = this.tick(); if (wait) await wait;
            if (Array.isArray(item) && level > 0) await flatten(item, level - 1);
            else {
              if (out.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
              out.push(item);
              this.charge(8);
            }
          }
        };
        this.charge(24);
        await flatten(array, depth);
        return out;
      }
      default:
        this.fail('TypeError', 'Array method ' + name + ' is not supported', loc);
    }
  }

  normalizeIndex(index, length) {
    if (index === undefined || index === null) return 0;
    if (Number.isNaN(index)) return 0;
    if (index === -Infinity) return 0;
    if (index === Infinity) return length;
    if (index < 0) return Math.max(0, length + index);
    return Math.min(length, index);
  }

  async stringMethod(value, name, args, loc) {
    switch (name) {
      case 'slice': {
        const start = this.normalizeStringIndex(this.toInteger(args[0], loc), value.length);
        const end = args.length > 1 && args[1] !== undefined ? this.normalizeStringIndex(this.toInteger(args[1], loc), value.length) : value.length;
        return this.chargeString(value.slice(start, Math.max(start, end)));
      }
      case 'substring': {
        let start = args[0] === undefined ? 0 : this.toInteger(args[0], loc);
        let end = args.length > 1 && args[1] !== undefined ? this.toInteger(args[1], loc) : value.length;
        start = Math.min(value.length, Math.max(0, start));
        end = Math.min(value.length, Math.max(0, end));
        if (start > end) { const temp = start; start = end; end = temp; }
        return this.chargeString(value.substring(start, end));
      }
      case 'substr': {
        let start = args[0] === undefined ? 0 : this.toInteger(args[0], loc);
        if (start < 0) start = Math.max(0, value.length + start);
        start = Math.min(value.length, start);
        const length = args.length > 1 && args[1] !== undefined ? Math.max(0, this.toInteger(args[1], loc)) : value.length - start;
        return this.chargeString(value.substr(start, length));
      }
      case 'trim': return this.chargeString(value.trim());
      case 'trimStart': return this.chargeString(value.trimStart());
      case 'trimEnd': return this.chargeString(value.trimEnd());
      case 'toLowerCase': return this.chargeString(value.toLowerCase());
      case 'toUpperCase': return this.chargeString(value.toUpperCase());
      case 'includes': return value.includes(this.toStringValue(args[0], loc), this.toInteger(args[1], loc));
      case 'startsWith': return value.startsWith(this.toStringValue(args[0], loc), this.toInteger(args[1], loc));
      case 'endsWith': return value.endsWith(this.toStringValue(args[0], loc), args.length > 1 && args[1] !== undefined ? this.toInteger(args[1], loc) : value.length);
      case 'indexOf': return value.indexOf(this.toStringValue(args[0], loc), this.toInteger(args[1], loc));
      case 'lastIndexOf': return value.lastIndexOf(this.toStringValue(args[0], loc), args.length > 1 && args[1] !== undefined ? this.toInteger(args[1], loc) : Infinity);
      case 'charAt': {
        const index = this.toInteger(args[0], loc);
        return index >= 0 && index < value.length ? value[index] : '';
      }
      case 'charCodeAt': {
        const index = this.toInteger(args[0], loc);
        return index >= 0 && index < value.length ? value.charCodeAt(index) : NaN;
      }
      case 'split': {
        const limit = args.length > 1 && args[1] !== undefined ? this.toUint32(args[1]) : 0xffffffff;
        let parts;
        if (args[0] === undefined) parts = limit === 0 ? [] : [value];
        else {
          const separator = this.toStringValue(args[0], loc);
          if (separator === '') {
            parts = [];
            const max = Math.min(value.length, limit, this.limits.maxArrayLength);
            for (let i = 0; i < max; i++) parts.push(value[i]);
          } else {
            parts = [];
            let index = 0;
            while (parts.length < limit) {
              const found = value.indexOf(separator, index);
              if (found < 0) {
                parts.push(value.slice(index));
                break;
              }
              parts.push(value.slice(index, found));
              index = found + separator.length;
              const wait = this.tick(); if (wait) await wait;
              if (parts.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
            }
          }
        }
        this.charge(24);
        return this.createArray(parts);
      }
      case 'replace': {
        const search = this.toStringValue(args[0], loc);
        const replacement = this.toStringValue(args[1], loc);
        const index = value.indexOf(search);
        if (index < 0) return value;
        const newLength = value.length - search.length + replacement.length;
        if (newLength > this.maxStringChars) throw new LimitError('memory_limit');
        const out = value.slice(0, index) + replacement + value.slice(index + search.length);
        this.guardString(out.length);
        return this.chargeString(out);
      }
      case 'replaceAll': {
        const search = this.toStringValue(args[0], loc);
        const replacement = this.toStringValue(args[1], loc);
        if (!search) this.fail('TypeError', 'replaceAll search must not be empty', loc);
        const parts = [];
        let index = 0;
        let total = 0;
        for (;;) {
          const found = value.indexOf(search, index);
          if (found < 0) {
            const tail = value.slice(index);
            total += tail.length;
            if (total > this.maxStringChars) throw new LimitError('memory_limit');
            parts.push(tail);
            break;
          }
          const chunk = value.slice(index, found);
          total += chunk.length + replacement.length;
          if (total > this.maxStringChars) throw new LimitError('memory_limit');
          if (parts.length >= this.limits.maxArrayLength) throw new LimitError('memory_limit');
          parts.push(chunk);
          if (replacement) parts.push(replacement);
          index = found + search.length;
          const wait = this.tick();
          if (wait) await wait;
        }
        const out = parts.join('');
        this.guardString(out.length);
        return this.chargeString(out);
      }
      case 'repeat': {
        const count = this.toInteger(args[0], loc);
        if (count < 0 || !Number.isFinite(count)) this.fail('RangeError', 'Invalid repeat count', loc);
        if (value.length * count > this.maxStringChars) throw new LimitError('memory_limit');
        return this.chargeString(value.repeat(count));
      }
      case 'padStart':
      case 'padEnd': {
        const targetLength = this.toInteger(args[0], loc);
        if (targetLength > this.maxStringChars) throw new LimitError('memory_limit');
        const pad = args[1] === undefined ? ' ' : this.toStringValue(args[1], loc);
        if (!pad || targetLength <= value.length) return value;
        const out = name === 'padStart' ? value.padStart(targetLength, pad) : value.padEnd(targetLength, pad);
        return this.chargeString(out);
      }
      case 'concat': {
        const budget = this.createFormatBudget();
        const parts = [value];
        let total = value.length;
        for (const arg of args) {
          const piece = this.toStringValue(arg, loc, budget);
          total += piece.length;
          if (total > this.maxStringChars) throw new LimitError('memory_limit');
          parts.push(piece);
          const wait = this.tick();
          if (wait) await wait;
        }
        const out = parts.join('');
        this.guardString(out.length);
        return this.chargeString(out);
      }
      case 'localeCompare': {
        const other = this.toStringValue(args[0], loc);
        return value < other ? -1 : value > other ? 1 : 0;
      }
      case 'toString':
      case 'valueOf':
        return value;
      default:
        this.fail('TypeError', 'String method ' + name + ' is not supported', loc);
    }
  }

  normalizeStringIndex(index, length) {
    if (index === undefined || index === null) return 0;
    if (Number.isNaN(index)) return 0;
    if (index === -Infinity) return 0;
    if (index === Infinity) return length;
    if (index < 0) return Math.max(0, length + index);
    return Math.min(length, index);
  }

  async numberMethod(value, name, args, loc) {
    if (name === 'toString' || name === 'toFixed' || name === 'toExponential' || name === 'toPrecision') {
      let out;
      if (name === 'toString') {
        const radix = args[0] === undefined ? 10 : this.toInteger(args[0], loc);
        if (radix < 2 || radix > 36) this.fail('RangeError', 'Invalid radix', loc);
        out = value.toString(radix);
      } else if (name === 'toFixed') {
        const digits = args[0] === undefined ? 0 : this.toInteger(args[0], loc);
        if (digits < 0 || digits > 100) this.fail('RangeError', 'Invalid digits', loc);
        out = value.toFixed(digits);
      } else if (name === 'toExponential') {
        const digits = args[0] === undefined ? undefined : this.toInteger(args[0], loc);
        if (digits !== undefined && (digits < 0 || digits > 100)) this.fail('RangeError', 'Invalid digits', loc);
        out = digits === undefined ? value.toExponential() : value.toExponential(digits);
      } else {
        const digits = args[0] === undefined ? undefined : this.toInteger(args[0], loc);
        if (digits !== undefined && (digits < 1 || digits > 100)) this.fail('RangeError', 'Invalid precision', loc);
        out = digits === undefined ? value.toPrecision() : value.toPrecision(digits);
      }
      return this.chargeString(out);
    }
    if (name === 'valueOf') return value;
    this.fail('TypeError', 'Number method ' + name + ' is not supported', loc);
  }

  async booleanMethod(value, name, args, loc) {
    if (name === 'toString') return value ? 'true' : 'false';
    if (name === 'valueOf') return value;
    this.fail('TypeError', 'Boolean method ' + name + ' is not supported', loc);
  }

  async objectMethod(value, name, args, loc) {
    if (name === 'hasOwnProperty') {
      const key = propertyKey(args[0], this, loc);
      return Object.prototype.hasOwnProperty.call(value, key);
    }
    if (name === 'toString') return '[object Object]';
    if (name === 'valueOf') return value;
    this.fail('TypeError', 'Object method ' + name + ' is not supported', loc);
  }

  async run(program) {
    try {
      if (this.signal && this.signal.aborted) throw new LimitError('aborted');
      this.hoistScope(program.body, this.globalEnv);
      let completion;
      let returned = false;
      try {
        for (const stmt of program.body) {
          const value = await this.evalStmt(stmt, this.globalEnv);
          if (stmt.type === 'ExpressionStatement') completion = value;
        }
      } catch (error) {
        if (error instanceof ReturnSignal) {
          completion = error.value;
          returned = true;
        } else throw error;
      }
      if (this.callTool?.ptc) await this.checkpoint();
      let result = completion;
      if (!returned) {
        const binding = this.globalEnv.vars.get('result');
        if (binding && binding.value !== undefined) result = binding.value;
      }
      return {
        ok: true,
        result: this.sanitizeResult(result),
        stdout: this.logs.join('\n'),
        outputs: [...this.outputs.values()].map((item) => ({ name: item.name, content: item.content })),
        usage: { steps: this.steps, memoryBytes: this.memoryBytes, logBytes: this.logBytes, outputBytes: this.outputBytes },
      };
    } catch (error) {
      const usage = { steps: this.steps, memoryBytes: this.memoryBytes, logBytes: this.logBytes, outputBytes: this.outputBytes };
      const stdout = this.logs.join('\n');
      if (error instanceof LimitError) {
        return { ok: false, error: { code: error.code, message: limitMessage(error.code) }, stdout, outputs: [], usage };
      }
      if (error instanceof ScriptRuntimeError) {
        return {
          ok: false,
          error: {
            code: 'runtime_error', name: error.errorName || 'Error', message: error.message,
            ...(error.loc ? { line: error.loc.line, column: error.loc.column } : {}),
          },
          stdout, outputs: [], usage,
        };
      }
      if (error instanceof ThrowSignal) {
        const message = this.safeThrownMessage(error.value);
        return {
          ok: false,
          error: {
            code: 'runtime_error', name: 'Error', message,
            ...(error.loc ? { line: error.loc.line, column: error.loc.column } : {}),
          },
          stdout, outputs: [], usage,
        };
      }
      return { ok: false, error: { code: 'runtime_error', name: 'Error', message: 'Script execution failed' }, stdout, outputs: [], usage };
    }
  }

  safeThrownMessage(value) {
    try {
      if (value && typeof value === 'object' && typeof value.message === 'string') {
        return value.message.slice(0, 500);
      }
      const budget = this.createFormatBudget(2000, 500);
      const text = this.toStringValue(value, null, budget);
      return (typeof text === 'string' && text ? text : 'Script threw an error').slice(0, 500);
    } catch {
      return 'Script threw an error';
    }
  }
}

const STRING_METHODS = new Set([
  'slice', 'substring', 'substr', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase',
  'includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'charAt', 'charCodeAt',
  'split', 'replace', 'replaceAll', 'repeat', 'padStart', 'padEnd', 'concat', 'localeCompare',
  'toString', 'valueOf',
]);
const ARRAY_METHODS = new Set([
  'join', 'toString', 'push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'concat', 'reverse',
  'indexOf', 'lastIndexOf', 'includes', 'map', 'filter', 'forEach', 'some', 'every', 'find',
  'findIndex', 'reduce', 'reduceRight', 'sort', 'flat',
]);
const MUTATING_ARRAY_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'sort']);
const NUMBER_METHODS = new Set(['toString', 'toFixed', 'toExponential', 'toPrecision', 'valueOf']);
const BOOLEAN_METHODS = new Set(['toString', 'valueOf']);
const OBJECT_METHODS = new Set(['hasOwnProperty', 'toString', 'valueOf']);

function limitMessage(code) {
  if (code === 'timeout') return 'Script timed out';
  if (code === 'aborted') return 'Script was stopped';
  if (code === 'step_limit') return 'Script exceeded the step limit';
  if (code === 'memory_limit') return 'Script exceeded the memory limit';
  if (code === 'output_limit') return 'Script exceeded the output limit';
  return 'Script limit exceeded';
}

function freezeObjectFn(runtime, object) {
  runtime.frozen.add(object);
  return object;
}

export async function executeJavaScript(context) {
  const parsed = (() => {
    try {
      return parseJavaScript(context.code, { ptc:!!context.callTool?.ptc, maxBytes: context.maxScriptBytes ?? 65536 });
    } catch (error) {
      if (error instanceof JsSyntaxError) {
        return { syntaxError: error };
      }
      throw error;
    }
  })();
  if (parsed && parsed.syntaxError) {
    const error = parsed.syntaxError;
    return {
      ok: false,
      error: {
        code: error.code === 'script_limit' ? 'script_limit' : 'syntax_error',
        name: 'SyntaxError', message: error.message, line: error.line, column: error.column,
      },
      stdout: '', outputs: [], usage: { steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 },
    };
  }
  const runtime = new Runtime({
    inputs: context.inputs || {}, limits: context.limits || {},
    signal: context.signal || null, clock: context.clock, schedule: context.schedule,
    callTool: context.callTool,
  });
  return await runtime.run(parsed);
}

export function createJavaScriptRuntime(options = {}) {
  const clock = options.clock ?? (() => Date.now());
  const schedule = options.schedule ?? defaultSchedule;
  return Object.freeze({
    id: JS_RUNTIME_ID,
    execute: (context) => executeJavaScript({
      code: context.script,
      inputs: context.inputs,
      limits: context.limits,
      signal: context.signal,
      maxScriptBytes: context.maxScriptBytes,
      clock,
      schedule,
      callTool: typeof context.callTool === 'function' ? context.callTool : options.callTool,
    }),
  });
}
