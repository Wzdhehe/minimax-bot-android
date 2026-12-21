// SPDX-License-Identifier: AGPL-3.0-only
// Host bridge for the restricted run_code tool. Script execution feeds only
// authorized text inputs to the isolated executor and publishes staged outputs
// as new deliverables after a successful run. Main-assistant tool orchestration
// uses the same executor with kind 'tool_orchestration' and an optional host
// callTool bridge; results stay separated from user script execution.
import { cleanCodePath, codeByteLength } from './bunny-code-paths.mjs';
import { CODE_EXECUTOR_LIMITS } from './bunny-code-executor.mjs';

export const CODE_TOOL_LIMITS = Object.freeze({
  maxInputCount: CODE_EXECUTOR_LIMITS.maxInputCount,
  maxInputBytes: CODE_EXECUTOR_LIMITS.maxInputBytes,
  maxInputIdCount: 8,
  maxFolderLength: 512,
  maxToolCalls: 32,
});

const KINDS = new Set(['script_execution', 'tool_orchestration']);

const isPlainObject = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const zeroUsage = () => ({ steps: 0, memoryBytes: 0, logBytes: 0, outputBytes: 0 });

const FOLDER_SEGMENT = /^[^/\\\u0000-\u001f]{1,80}$/;

// Matches cleanFolder in tooling/android-node-probe/bunny-files.mjs (this host
// module stays independent of the preview tooling). The folder is normalized
// before a script runs so an invalid path is rejected even when no outputs are
// written; '/' and a single leading slash map to the same canonical folder.
function normalizeFolder(value) {
  if (typeof value !== 'string' || value.length > CODE_TOOL_LIMITS.maxFolderLength) return null;
  if (value === '' || value === '/') return '';
  if (value.includes('\\') || /[\u0000-\u001f]/.test(value)) return null;
  const parts = value.split('/').filter((part, index) => !(index === 0 && part === ''));
  if (parts.length > 8) return null;
  for (const part of parts) {
    if (!FOLDER_SEGMENT.test(part) || part === '.' || part === '..' || part.trim() !== part) return null;
  }
  return parts.join('/');
}

function result(kind, fields) {
  return JSON.stringify({
    kind, ok: false, runId: null, runtime: 'javascript', status: 'invalid',
    result: null, stdout: '', error: null, usage: zeroUsage(), inputs: [],
    outputs: [], published: [],
    ...(kind === 'tool_orchestration' ? { toolCalls: [] } : {}),
    ...fields,
  });
}

function requestError(kind, code, message) {
  return result(kind, { status: 'invalid', error: { code, name: 'Error', message } });
}

function publishErrorCode(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (['target_exists', 'name_conflict', 'invalid_output_path', 'invalid_content', 'duplicate_output', 'invalid_folder'].includes(message)) {
    return message === 'invalid_folder' ? 'invalid_output_path' : message;
  }
  return 'publish_failed';
}

function publishErrorMessage(code) {
  if (code === 'target_exists') return 'A deliverable with that name already exists; choose another folder or overwrite it with deliver_file after approval';
  if (code === 'name_conflict') return 'An output path conflicts with an existing deliverable or folder';
  if (code === 'invalid_output_path') return 'An output path cannot be mapped to a valid deliverable name or folder';
  if (code === 'invalid_content') return 'An output file is empty or too large for the deliverables library';
  if (code === 'duplicate_output') return 'Two outputs map to the same deliverable path';
  return 'Outputs could not be published';
}

function normalizeInputs(params, store, kind) {
  const inputs = Object.create(null);
  const meta = [];
  let count = 0;
  let bytes = 0;
  const add = (name, content, extra) => {
    if (name in inputs) return { error: requestError(kind, 'invalid_request', 'Duplicate input name: ' + name) };
    if (cleanCodePath(name) !== name || cleanCodePath(name) === null) {
      return { error: requestError(kind, 'invalid_request', 'Input name is not a valid logical path: ' + name) };
    }
    count += 1;
    if (count > CODE_TOOL_LIMITS.maxInputCount) return { error: requestError(kind, 'invalid_request', 'Too many inputs') };
    const size = codeByteLength(content);
    bytes += size;
    if (bytes > CODE_TOOL_LIMITS.maxInputBytes) return { error: requestError(kind, 'invalid_request', 'Inputs exceed the size limit') };
    inputs[name] = content;
    meta.push({ name, bytes: size, ...extra });
    return null;
  };
  if (params.inputs !== undefined) {
    if (!isPlainObject(params.inputs)) return { error: requestError(kind, 'invalid_request', 'inputs must be an object of strings') };
    for (const name of Object.keys(params.inputs)) {
      const content = params.inputs[name];
      if (typeof content !== 'string') return { error: requestError(kind, 'invalid_request', 'Input values must be strings') };
      const failed = add(name, content, { source: 'inline' });
      if (failed) return failed;
    }
  }
  if (params.inputIds !== undefined) {
    if (!Array.isArray(params.inputIds) || params.inputIds.length === 0 || params.inputIds.length > CODE_TOOL_LIMITS.maxInputIdCount) {
      return { error: requestError(kind, 'invalid_request', 'inputIds must be a short array of deliverable ids') };
    }
    if (!store || typeof store.read !== 'function') return { error: requestError(kind, 'deliverables_unavailable', 'Deliverables are unavailable') };
    const seenIds = new Set();
    for (const id of params.inputIds) {
      if (typeof id !== 'string' || !id || id.length > 128 || seenIds.has(id)) {
        return { error: requestError(kind, 'invalid_request', 'Invalid or duplicate deliverable id') };
      }
      seenIds.add(id);
      let row;
      try { row = store.read(id); } catch { return { error: requestError(kind, 'file_missing', 'Deliverable not found: ' + id) }; }
      if (!row || typeof row.text !== 'string') return { error: requestError(kind, 'invalid_request', 'Deliverable is not readable text') };
      const path = typeof row.path === 'string' ? row.path : '';
      const name = cleanCodePath(path) === path ? path : row.id;
      const failed = add(name, row.text, { source: 'deliverable', id: row.id });
      if (failed) return failed;
    }
  }
  return { inputs, meta };
}

export async function executeBunnyCodeTool(options = {}) {
  const { executor, store, signal, source } = options;
  let params=options.params;
  const kind = options.kind === undefined ? 'script_execution' : options.kind;
  if (!KINDS.has(kind)) return requestError('script_execution', 'invalid_request', 'Unknown run_code kind');
  if (!executor || typeof executor.execute !== 'function') return requestError(kind, 'bunny_code_unavailable', 'Code execution is unavailable');
  if (kind === 'tool_orchestration' && typeof options.callTool !== 'function') {
    return requestError(kind, 'bunny_code_unavailable', 'Code execution is unavailable');
  }
  if (!isPlainObject(params)) return requestError(kind, 'invalid_request', 'Arguments must be a JSON object');
  const ptc = kind === 'tool_orchestration' && options.callTool.ptc;
  const wallMs = params.timeout_ms ?? 120000;
  if (ptc && (!Number.isSafeInteger(wallMs) || wallMs < 1 || wallMs > 3600000))
    return requestError(kind,'invalid_request','timeout_ms must be 1..3600000');
  if (ptc && Object.hasOwn(params,'code')) {
    if (Object.hasOwn(params,'script')) return requestError(kind,'invalid_request','Use code or script');
    const {code,...rest}=params;
    params={...rest,script:code};
  }
  const allowed = new Set(['script', 'inputs', 'inputIds', 'folder', ...(ptc ? ['timeout_ms','description'] : [])]);
  if (Object.keys(params).some(key => !allowed.has(key))) return requestError(kind, 'invalid_request', 'Unknown run_code field');
  if (typeof params.script !== 'string') return requestError(kind, 'invalid_request', 'script must be a string');
  if (codeByteLength(params.script) > CODE_EXECUTOR_LIMITS.maxScriptBytes) {
    return requestError(kind, 'script_limit', 'Script is too large');
  }
  let folder = '';
  if (params.folder !== undefined) {
    if (typeof params.folder !== 'string' || params.folder.length > CODE_TOOL_LIMITS.maxFolderLength) {
      return requestError(kind, 'invalid_request', 'folder must be a string');
    }
    const normalized = normalizeFolder(params.folder);
    if (normalized === null) {
      return requestError(kind, 'invalid_output_path', 'folder must be an empty string or a slash-separated folder path');
    }
    folder = normalized;
  }
  const prepared = normalizeInputs(params, store, kind);
  if (prepared.error) return prepared.error;

  const toolCalls = [];
  let bridge, waiting=0, waitStart=0, waitMs=0, childBytes=0, peak=0;
  const staged=new Map();
  const cache=ptc?.cache && {
    get:key=>staged.get(key) ?? ptc.cache.get(key),
    put(key,value) {
      const entries=new Map([...ptc.cache,...staged,[key,value]]);
      if(entries.size>32 || [...entries.values()].reduce((n,v)=>n+codeByteLength(v),0)>262144)return false;
      staged.set(key,value);
      return true;
    },
  };
  if (kind === 'tool_orchestration') {
    const hostCall = options.callTool;
    bridge = async (name, toolParams, childSignal) => {
      if (toolCalls.length >= CODE_TOOL_LIMITS.maxToolCalls) {
        return JSON.stringify({ ok: false, error: 'tool_limit' });
      }
      const entry = { name: typeof name === 'string' ? name.slice(0,64) : '', ok:false };
      toolCalls.push(entry);
      const started=Date.now();
      if(!waiting++)waitStart=started;
      peak=Math.max(peak,waiting);
      let text;
      try {
        text = await hostCall(name, toolParams, childSignal);
      } catch (error) {
        const code = typeof error?.message === 'string' && /^[a-z0-9_]{1,64}$/.test(error.message) ? error.message : 'tool_failed';
        text = JSON.stringify({ ok: false, error: code });
      }
      if (!--waiting) waitMs+=Date.now()-waitStart;
      if (typeof text !== 'string') text = JSON.stringify({ ok: false, error: 'tool_failed' });
      let ok = false;
      let errorCode;
      try {
        const parsed = JSON.parse(text);
        ok = parsed?.ok === true;
        if (!ok) {
          if (typeof parsed?.error === 'string' && /^[a-z0-9_]{1,64}$/.test(parsed.error)) errorCode = parsed.error;
          else errorCode = 'tool_failed';
        }
      } catch {
        errorCode = 'tool_failed';
      }
      entry.ok=ok;
      childBytes+=codeByteLength(text);
      if (!ok) entry.error = errorCode;
      return text;
    };
    if(ptc) bridge.ptc={...ptc,wallMs,cache};
  }

  let record;
  try {
    record = await executor.execute({
      script: params.script,
      inputs: prepared.inputs,
      ...(signal ? { signal } : {}),
      ...(bridge ? { callTool: bridge } : {}),
    });
  } catch (error) {
    if (error?.code === 'bunny_code_busy') return requestError(kind, 'bunny_code_busy', 'Code executor is busy; try again later');
    if (error?.code === 'bunny_code_unavailable') return requestError(kind, 'bunny_code_unavailable', 'Code execution is unavailable');
    return requestError(kind, 'invalid_request', 'Code request is invalid or too large');
  }
  if (ptc && !ptc.enabled()) {
    executor.discard?.(record.runId);
    return requestError(kind,'ptc_disabled','PTC disabled during execution');
  }
  if(cache && !signal?.aborted && (record.ok || record.error?.code==='runtime_error')){
    for(const [key,value] of staged)ptc.cache.set(key,value);
  }
  const base = {
    runId: record.runId,
    runtime: record.runtime,
    status: record.status,
    result: record.result,
    stdout: record.stdout,
    usage: record.usage,
    ...(ptc ? {ptc:{calls:toolCalls.length,peak,elapsedMs:record.durationMs,
      waitMs:waiting ? waitMs+Date.now()-waitStart : waitMs,childBytes,
      estimatedBytesSaved:Math.max(0,childBytes-codeByteLength(JSON.stringify([record.result,record.stdout,toolCalls])))}} : {}),
    inputs: prepared.meta,
    ...(kind === 'tool_orchestration' ? { toolCalls: [...toolCalls] } : {}),
  };
  const outputsMeta = Array.isArray(record.outputs)
    ? record.outputs.map(item => ({ name: item.name, mime: item.mime, bytes: item.bytes, sha256: item.sha256 }))
    : [];
  if (!record.ok) {
    return result(kind, {
      ok: false, ...base, error: record.error || { code: 'runtime_error', name: 'Error', message: 'Script execution failed' },
      outputs: [], published: [],
    });
  }
  if (outputsMeta.length === 0) {
    return result(kind, { ok: true, ...base, error: null, outputs: [], published: [] });
  }
  let published = [];
  let failure = null;
  if (!store || typeof store.publishNew !== 'function') {
    failure = { code: 'deliverables_unavailable', name: 'Error', message: 'Deliverables are unavailable' };
  } else {
    const staged = [];
    for (const output of record.outputs) {
      let data = null;
      try { data = executor.readOutput(record.runId, output.name); } catch {}
      if (!data || typeof data.content !== 'string') {
        failure = { code: 'publish_failed', name: 'Error', message: publishErrorMessage('publish_failed') };
        break;
      }
      staged.push({ path: output.name, content: data.content });
    }
    if (!failure) {
      try {
        // Final cancellation barrier before the synchronous publication transaction.
        if (signal?.aborted) {
          try { executor.discard?.(record.runId); } catch {}
          return result(kind, { ...base, ok:false, status:'aborted', outputs:[], published:[],
            error:{code:'aborted',name:'AbortError',message:'Cancelled before publication'} });
        }
        const rows = store.publishNew({
          baseFolder: folder,
          outputs: staged,
          source: typeof source === 'string' && source ? source : 'code',
        });
        published = rows.map(row => ({ id: row.id, name: row.name, folder: row.folder, size: row.size, created: row.created === true }));
      } catch (error) {
        const code = publishErrorCode(error);
        failure = { code, name: 'Error', message: publishErrorMessage(code) };
      }
    }
  }
  if (typeof executor.discard === 'function') { try { executor.discard(record.runId); } catch {} }
  if (failure) {
    return result(kind, { ok: false, ...base, status: 'failed', error: failure, outputs: outputsMeta, published: [] });
  }
  return result(kind, { ok: true, ...base, error: null, outputs: outputsMeta, published });
}
