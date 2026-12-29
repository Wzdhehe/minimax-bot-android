// SPDX-License-Identifier: AGPL-3.0-only
// Controllable provider stream double at the native client seam. It exercises
// bunny-actions streamSafely/coordinate with real code; no network or paid model.
export function createFakeModel({now = () => 0} = {}) {
  const requests = [];
  let scripts = [];
  const abortError = () => Object.assign(new Error('broker_cancelled'), {code: 'broker_cancelled'});
  function textEvents(value) {
    return [
      {type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}},
      {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: value}},
      {type: 'content_block_stop', index: 0},
    ];
  }
  function toolEvents(name, args, id) {
    return [
      {type: 'content_block_start', index: 1, content_block: {type: 'tool_use', id, name, input: {}}},
      {type: 'content_block_delta', index: 1, delta: {type: 'input_json_delta', partial_json: JSON.stringify(args)}},
      {type: 'content_block_stop', index: 1},
    ];
  }
  async function stream({providerId, modelId, request, signal, onEvent, onAdmitted}) {
    const rec = {index: requests.length + 1, providerId, modelId, request, startedAt: now(),
      admitted: false, finished: false, failed: false, aborted: false, abortedAt: null,
      errorCode: null, events: 0};
    requests.push(rec);
    let onAbort;
    const abortPromise = new Promise((_, reject) => {
      onAbort = () => {
        rec.aborted = true;
        rec.abortedAt ??= now();
        rec.errorCode = 'broker_cancelled';
        reject(abortError());
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, {once: true});
    });
    abortPromise.catch(() => {});
    const emit = async event => {
      if (signal?.aborted) throw abortError();
      rec.events += 1;
      await onEvent(event);
    };
    try {
      onAdmitted?.();
      rec.admitted = true;
      const script = scripts.shift();
      if (!script) throw Object.assign(Error('missing_scripted_response'), {code: 'missing_scripted_response'});
      await Promise.race([
        Promise.resolve(script({emit, signal, request, rec, textEvents, toolEvents})),
        abortPromise,
      ]);
      if (!signal?.aborted) rec.finished = true;
    } catch (error) {
      if (signal?.aborted || error?.code === 'broker_cancelled') {
        rec.aborted = true;
        rec.abortedAt ??= now();
        rec.errorCode = 'broker_cancelled';
        throw abortError();
      }
      rec.failed = true;
      rec.errorCode = error?.code ?? error?.message ?? 'stream_failed';
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return {
    requests, textEvents, toolEvents, stream,
    setScript(script) { scripts = [script]; },
    pushScript(script) { scripts.push(script); },
    scripted() { return scripts.length; },
  };
}
