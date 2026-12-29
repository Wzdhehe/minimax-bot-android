// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { safeText } from './bunny-task-events.mjs';

// Children have no assignment, queue, persistent chat or dispatch capability.
// They borrow only a pooled model stream, never the parent session's history,
// file grants, permission state or API credentials.
export function createSubagents({ db, execute }) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_children(
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    status TEXT NOT NULL, detail TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bunny_children_session ON bunny_children(session_id,turn_id);
    UPDATE bunny_children SET status='interrupted' WHERE status IN ('queued','running')`);
  const insert = db.prepare("INSERT INTO bunny_children VALUES(?,?,?,'queued',?)");
  const update = db.prepare('UPDATE bunny_children SET status=?,detail=? WHERE id=?');
  const rows = db.prepare('SELECT * FROM bunny_children WHERE session_id=? ORDER BY rowid DESC LIMIT 8');
  // Slots belong to a parent session. Completed and interrupted rows are
  // diagnostic records only and cannot consume future concurrency.
  const count = db.prepare("SELECT COUNT(*) AS n FROM bunny_children WHERE session_id=? AND status IN ('queued','running')");
  const active = new Map();
  const list = sessionId => rows.all(sessionId).reverse().map(row => ({
    ...JSON.parse(row.detail), id:row.id, turnId:row.turn_id, status:row.status,
  }));
  function stop({sessionId, id}) {
    const child = active.get(id);
    if (!child || child.sessionId !== sessionId) throw Error('version_conflict');
    child.controller.abort();
  }
  async function run(ctx, prompt, model, grant, sessions, continuation) {
    const { sessionId, turnId } = ctx;
    if(continuation?.criterion) prompt+='\nCompletion criterion: '+continuation.criterion;
    const signal=continuation?.signal ? AbortSignal.any([ctx.signal,continuation.signal]) : ctx.signal;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const id = randomUUID();
    const detail = {role:grant?.role??'worker',prompt:grant?.ephemeral ? '' : safeText(prompt, 800), model:model.modelId,
      effort:model.effort, contextWindow:model.contextWindow, tools:[], summaries:[]};
    insert.run(id, sessionId, turnId, JSON.stringify(detail));
    signal.addEventListener('abort', cancel, {once:true});
    active.set(id, {controller, sessionId});
    let status = 'queued';
    let output;
    const save = () => update.run(status, JSON.stringify(detail), id);
    const check = () => {
      signal.throwIfAborted();
      controller.signal.throwIfAborted();
      ctx.check();
    };
    try {
      check();
      continuation?.admit?.();
      const text = await execute({
        inheritedMode:ctx.inheritedMode,checkAccount:ctx.checkAccount,
        steering:continuation,
        model, prompt, grant, history:continuation?.history, signal:controller.signal, check,
        onUsage(usage,cached,retries) {
          check();
          const totals=detail.usage??={calls:0,input:0,output:0,cached:0,retries:0};
          totals.calls++;
          totals.input+=usage?.inputTokens??0;
          totals.output+=usage?.outputTokens??0;
          totals.cached+=Math.min(cached??0,usage?.inputTokens??0);
          totals.retries+=retries;
          save();
        },
        client:{stream(input) {
          return ctx.client.stream({...input, onAdmitted() {
            check();
            status = 'running';
            save();
          }});
        }},
        onThinking({text}) {
          if (!grant?.ephemeral && !controller.signal.aborted && detail.summaries.length < 4) {
            detail.summaries.push(safeText(text, 600));
            save();
          }
        },
        onToolCall(event) {
          if (controller.signal.aborted || event.sequence > 32) return;
          const item = detail.tools[event.sequence - 1] ??= {name:event.name};
          item.status = event.status ?? 'running';
          if (!grant?.ephemeral && event.args?.script) item.script = safeText(event.args.script, 360);
          if (!grant?.ephemeral && event.result && event.name!=='read_evidence') item.result = safeText(event.result, 480);
          save();
        },
      });
      check();
      if (typeof text !== 'string' || !text.trim()) throw Error('empty_child');
      // Persist only the UI preview. Give the parent a bounded, sanitized
      // turn-local result, never the raw transcript or the child's grant.
      const cleaned = safeText(text, Number.MAX_SAFE_INTEGER);
      if (!grant?.ephemeral) detail.result = safeText(cleaned, 4000);
      detail.truncated = cleaned.length > 4000;
      const limit = 32768;
      output = {...sessions?.record({role:detail.role,prompt,text:cleaned,previous:continuation?.previous}),
        result:cleaned.length <= limit ? cleaned :
        cleaned.slice(0,limit-4096).replace(/[\uD800-\uDBFF]$/u,'')+'\n[… omitted …]\n'+cleaned.slice(-4000).replace(/^[\uDC00-\uDFFF]/u,''),
        truncated:cleaned.length > limit};
      status = 'completed';
    } catch (error) {
      status = controller.signal.aborted || signal.aborted ? 'stopped' : 'failed';
      if (status === 'failed') detail.error = ['unexpected_action','context_window_too_small',
        'request_too_large','reply_limit','bunny_model_unavailable'].includes(error?.message)
        ? error.message : 'model_failed';
    } finally {
      signal.removeEventListener('abort', cancel);
      active.delete(id);
      save();
    }
    return {id, status, ...output, error:detail.error};
  }
  function forTurn(ctx, limit, model, currentLimit=()=>limit,sessions) {
    if (!limit) return null;
    const budget = () => Math.max(0,Math.min(limit,currentLimit())-count.get(ctx.sessionId).n);
    if (!budget()) return null;
    return {sessions,limit:budget(), async delegate(prompts,grant,continuation) {
      ctx.check();
      if (!model) return {ok:false,error:'bunny_model_unavailable'};
      if (grant?.ephemeral) {
        if (continuation || grant.web || !ctx.model || model.providerId!==ctx.model.providerId ||
            model.modelId!==ctx.model.modelId) return {ok:false,error:'evidence_model_mismatch'};
      }
      if (!Array.isArray(prompts) || !prompts.length || prompts.length > limit ||
          prompts.some(p=>typeof p !== 'string' || !p.trim() || p.length > 8000)) {
        return {ok:false,error:'invalid_prompts',limit};
      }
      const remaining = budget();
      if (prompts.length > remaining) return {ok:false,error:'child_limit',remaining};
      // Reserve the entire batch synchronously before yielding the event loop.
      const results = await Promise.all(prompts.map(p=>run(ctx,p.trim(),model,grant,grant?.ephemeral ? undefined : sessions,continuation)));
      ctx.check();
      return {ok:results.every(r=>r.status==='completed'),results};
    }};
  }
  return {list,stop,forTurn};
}
