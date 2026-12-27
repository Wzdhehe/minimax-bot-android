// SPDX-License-Identifier: AGPL-3.0-only
import {BrokerError} from '../../runtime/minimax-bot-host/model-broker.mjs';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const transient = new Set(['provider_rate_limit','provider_overloaded','provider_timeout',
  'provider_network','408','429','502','503','504','rate_limit_error',
  'rate_limit_exceeded','overloaded_error','server_error','ECONNRESET',
  'EAI_AGAIN','ETIMEDOUT','network_timeout','bunny_model_timeout','broker_stream_failed']);
// A generic broker failure may be a rejected consumer callback. Only a
// classified provider transport break may reset an uncommitted partial step.
const resumable = new Set(['provider_network','provider_timeout','bunny_model_timeout']);
const codeOf = e => String(e?.code ?? e?.status ?? e?.type ?? e?.message);
function pause(error, attempt) {
  const retry = error?.retryAfterMs ?? error?.retry_after_ms;
  const header = typeof error?.headers?.get==='function' ? error.headers.get('retry-after') : error?.headers?.['retry-after'];
  const ms = retry ?? (header == null ? 0 : /^\d+$/.test(header)
    ? Number(header)*1000 : Date.parse(header)-Date.now());
  // Don't silently shorten a server-mandated wait.
  if (ms > 30000) return null;
  return Math.max(400 * 2 ** attempt, Number.isFinite(ms) ? ms : 0);
}

// Chat chunk ids and tool indexes identify a whole response/block, not a delta.
// Accept only protocol sequence numbers or explicit per-event identifiers.
function replayFilter() {
  const seen = new Map();
  return event => {
    const seq=event?.sequence_number;
    const eventId=event?.[Symbol.for('bunny.sse.id')] ?? event?.event_id;
    const key=Number.isSafeInteger(seq) && seq>=0 ? 's'+seq :
      typeof eventId==='string' && eventId.length && eventId.length<=256
        ? 'e'+eventId : null;
    if (!key) return false;
    const digest=createHash('sha256').update(JSON.stringify(event)).digest('hex');
    if (seen.has(key)) {
      if (seen.get(key)!==digest) throw Error('conflicting_stream_event');
      return true;
    }
    if (seen.size>=65536) throw Error('stream_event_limit');
    seen.set(key,digest);
    return false;
  };
}

export async function streamSafely(client, options, enabled, check, sleep=delay, idleMs=120000) {
  try {
    return await streamAttempts(client, options, enabled, check, sleep, idleMs);
  } catch (error) {
    // Caller cancellation can win the stream race or interrupt retry backoff.
    // Never expose a caller-supplied reason. The idle timer uses a separate signal.
    if (options.signal?.aborted) throw new BrokerError('broker_cancelled');
    throw error;
  }
}

async function streamAttempts(client, options, enabled, check, sleep, idleMs) {
  // Only a transactional consumer can discard an incomplete attempt. A callback
  // must never reach the transport, which also serves ordinary non-replayable streams.
  const {discardAttempt, onDiagnosticRetry, beforeSend, previousRetries=0, ...transport} = options;
  for(let retries=previousRetries;;retries++) {
    check();
    options.signal?.throwIfAborted();
    const controller=new AbortController();
    const signal=options.signal ? AbortSignal.any([options.signal,controller.signal]) : controller.signal;
    const replay=replayFilter();
    let seen=false, open=true, timer, onAbort, failure, providerFailure;
    const arm=()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>controller.abort(Object.assign(Error('bunny_model_timeout'),
        {code:'bunny_model_timeout'})),idleMs);
    };
    try {
      const stopped=new Promise((_,reject)=>{
        onAbort=()=>reject(signal.reason);
        signal.addEventListener('abort',onAbort,{once:true});
      });
      if (!client.queuesStreams) {
        beforeSend?.(retries);
        arm();
      }
      const result=client.stream({...transport,signal,onAdmitted(){
        if (client.queuesStreams) beforeSend?.(retries);
        options.onAdmitted?.();
        arm();
      },onEvent(event){
        if (!open || signal.aborted) return;
        check();
        if (replay(event)) return;
        arm();
        if (event?.type==='ping') return;
        // Error frames may arrive over a successful HTTP transport.
        if (!seen && enabled && retries<2 && transient.has(codeOf(event?.error)) &&
            pause(event.error,retries)!=null) {
          providerFailure=Object.assign(Error('bunny_model_failed'),{code:codeOf(event.error),
            retryAfterMs:pause(event.error,retries)});
          throw providerFailure;
        }
        seen=true;
        return options.onEvent(event);
      }});
      await Promise.race([result,stopped]);
      signal.throwIfAborted();
      return retries;
    } catch(error) {
      // Native FD adapters deliberately discard arbitrary callback properties.
      // Only restore the classified transient code, never the provider body.
      failure=error?.code==='broker_cancelled' ? error : providerFailure ?? error;
    } finally {
      open=false;
      clearTimeout(timer);
      signal.removeEventListener('abort',onAbort);
    }
    if (failure?.code==='broker_cancelled') throw failure;
    options.signal?.throwIfAborted();
    check();
    if (!enabled || retries>=2 || !transient.has(codeOf(failure))) throw failure;
    if (seen && (!discardAttempt || !resumable.has(codeOf(failure)))) throw failure;
    const ms=pause(failure,retries);
    if (ms===null) throw failure;
    if (seen) discardAttempt();
    onDiagnosticRetry?.(failure);
    await sleep(ms,undefined,{signal:options.signal});
  }
}
