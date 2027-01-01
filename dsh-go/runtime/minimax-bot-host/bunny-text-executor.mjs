// SPDX-License-Identifier: AGPL-3.0-only
// Text-only QueueTurnExecutor. No endpoint, credentials or process tools.
import {turnMinute,clockFields} from './bunny-turn-facts.mjs';
import { createHash } from 'node:crypto';
import { createNativeProbeClient } from './native-probe-client.mjs';
import {
  computeContextBudget, estimateMessageTokens, estimateTokens, extractUsage, hashMessages,
  mergeUsage, resolveOutputLimit, trimOldestTurn,
} from './bunny-context-budget.mjs';

const HISTORY_PAGE_LIMIT = 100;
const HISTORY_MAX_PAGES = 100;
const HISTORY_MAX_MESSAGES = 10000;
// Mirrors NativeProvider.kt's native messages fallback max_tokens.
const FALLBACK_NATIVE_MAX_OUTPUT_TOKENS = 4096;

// Only completed exchanges owned by this adapter and this Space may become
// context. A turn may save several assistant bubbles; collect every one that
// belongs to the same user turn before moving on. Never replay rejected,
// interrupted, tool or system records. Each group keeps its display message
// IDs so compaction cutoffs can only fall after a complete turn.
export function extractTurns(rows, spaceId) {
  const turns = [];
  if (!Array.isArray(rows)) return turns;
  for (let i = 0; i < rows.length;) {
    const user = rows[i];
    // A scheduled public follow-up is a standalone host-authored assistant
    // turn. Never invent a user request or accept an arbitrary orphan reply.
    if (user?.role==='assistant' && !user.kind && user.bunnySpace===spaceId &&
        typeof user.msg_id==='string' && user.bunnyTurn===user.msg_id &&
        /^followup-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(user.msg_id) &&
        typeof user.msg_content==='string' && user.msg_content.trim()) {
      turns.push({turnId:user.bunnyTurn,spaceId,assistantMsgIds:[user.msg_id],
        assistantContent:user.msg_content,lastMsgId:user.msg_id,
        messages:[{role:'assistant',content:user.msg_content}]});
      i++;
      continue;
    }
    const owned = user?.role === 'user' && !user.kind &&
      typeof user.bunnyTurn === 'string' && user.bunnySpace === spaceId &&
      typeof user.msg_content === 'string';
    if (!owned) { i++; continue; }
    const answers = [];
    const answerIds = [];
    let j = i + 1;
    while (j < rows.length) {
      const answer = rows[j];
      if (answer.role !== 'assistant' || answer.kind || answer.bunnyTurn !== user.bunnyTurn ||
          answer.bunnySpace !== user.bunnySpace || typeof answer.msg_content !== 'string') break;
      answers.push(answer.msg_content);
      answerIds.push(typeof answer.msg_id === 'string' && answer.msg_id
        ? answer.msg_id : 'turn:' + user.bunnyTurn + ':assistant:' + (answerIds.length + 1));
      j++;
    }
    if (answers.length) {
      const userMsgId = typeof user.msg_id === 'string' && user.msg_id
        ? user.msg_id : 'turn:' + user.bunnyTurn + ':user';
      turns.push({
        turnId: user.bunnyTurn,
        spaceId,
        userMsgId,
        userContent: user.msg_content,
        assistantMsgIds: answerIds,
        assistantContent: answers.join('\n'),
        lastMsgId: answerIds.at(-1) ?? userMsgId,
        messages: [
          { role: 'user', content: user.msg_content, ...clockFields(user.bunnyMinute) },
          { role: 'assistant', content: answers.join('\n') },
        ],
      });
      i = j;
    } else i++;
  }
  return turns;
}

function historyTokenEstimate(history, space) {
  let tokens = estimateMessageTokens(history);
  if (space) tokens += estimateTokens('Bunny Space context: ' + JSON.stringify({ name: space.name, goal: space.goal }));
  return tokens;
}

export function delta(format, event) {
  if (!event || event.error || event.type === 'response.failed' || event.type === 'response.incomplete') throw Error('bunny_model_failed');
  switch (format) {
    case 'anthropic-messages':
      if (event.type === 'content_block_start' && event.content_block?.type === 'text') return event.content_block.text;
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') return event.delta.text;
      break;
    case 'openai-completions': return event.choices?.[0]?.delta?.content;
    case 'openai-responses': return event.type === 'response.output_text.delta' ? event.delta : undefined;
    case 'google-generative-ai': return event.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text ?? '').join('');
    default: throw Error('bunny_format_unsupported');
  }
}

export function createBunnyTextExecutor({
  binding, streamPool = client => client, acceptance, messages, enabled, onDelta, coordinate, onReply, onUserMessage, onFailure, wake, usage, context, segmentWindow, restoreSteering,
}) {
  const client = streamPool(createNativeProbeClient(binding, 600_000));
  const pending = new Map();
  const active = new Map();
  const admitting = new Set();
  let closed = false;
  function allowed() {
    try { return !closed && enabled() === true; } catch { return false; }
  }
  // Never infer the model or Space from a later view. A cold process must
  // reconcile an abandoned item explicitly before it can send any data.
  function stage({ sessionId, requestId, text, model, space }) {
    if (!allowed() || !sessionId || !requestId || !text?.trim() || !model?.providerId || !model.modelId ||
        !['anthropic-messages','openai-completions','openai-responses','google-generative-ai'].includes(model.apiFormat) ||
        pending.size >= 32 || pending.has(requestId)) throw Error('bunny_submission_unavailable');
    const modelSnapshot = { providerId: model.providerId, modelId: model.modelId, apiFormat: model.apiFormat };
    if (typeof model.effort === 'string' && model.effort.trim()) modelSnapshot.effort = model.effort.trim();
    if (Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0) modelSnapshot.contextWindow = model.contextWindow;
    if (Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0) modelSnapshot.maxTokens = model.maxTokens;
    const entry = { sessionId, text, model: modelSnapshot,
      space: space ? { id: space.id, name: space.name, goal: space.goal } : null };
    pending.set(requestId, entry);
    return () => { if (pending.get(requestId) === entry) pending.delete(requestId); };
  }
  async function run(entry, delivery, turnId, leaseId, controller) {
    const { sessionId, model, space } = entry;
    const { signal } = controller;
    let status = 'failed';
    let failure;
    try {
      const check = () => {
        if (!allowed() || signal.aborted) throw Error('bunny_turn_closed');
      };
      check();
      // Load history page by page instead of a fixed 40-message slice. Pages
      // are chronological newest-first from the query API and are prepended.
      // Without context management we may stop once the model window is
      // exceeded; with a summary layer we keep paging until the committed
      // cutoff turn is located (or every page up to the hard caps is read) so
      // an old summary and its early constraints are never dropped just
      // because the raw suffix alone exceeds the window.
      const windowTokens = resolveOutputLimit({ model, effort: model.effort }).windowTokens;
      const spaceId = space?.id ?? null;
      const windowRows=segmentWindow?.(sessionId,spaceId) ?? (rows=>rows);
      const pages = [];
      let rowsLoaded = 0;
      let before;
      let cutoff = null;
      if (context) {
        try { cutoff = typeof context.cutoffFor === 'function' ? context.cutoffFor(sessionId) : null; }
        catch { cutoff = null; }
      }
      const matchesCutoff = turn => cutoff && (
        turn.lastMsgId === cutoff.cutoffMsgId || turn.userMsgId === cutoff.cutoffMsgId ||
        (cutoff.cutoffTurnId && turn.turnId === cutoff.cutoffTurnId));
      let historyComplete = false;
      let pageIndex = 0;
      while (pageIndex < HISTORY_MAX_PAGES && rowsLoaded < HISTORY_MAX_MESSAGES) {
        pageIndex++;
        const page = await messages.list(sessionId, { limit: HISTORY_PAGE_LIMIT,
          ...(before !== undefined ? { before } : {}) });
        check();
        const batch = Array.isArray(page?.messages) ? page.messages : [];
        if (batch.length) {
          pages.unshift(batch);
          rowsLoaded += batch.length;
        }
        const loadedTurns = extractTurns(windowRows(pages.flat()), spaceId);
        if (context) {
          if (cutoff && loadedTurns.some(matchesCutoff)) { historyComplete = true; break; }
        } else {
          const loadedHistory = loadedTurns.flatMap(turn => turn.messages);
          if (historyTokenEstimate(loadedHistory, space) >= windowTokens) break;
        }
        const cursor = page?.nextCursor;
        if (page?.hasMore !== true || typeof cursor !== 'string' || !cursor ||
            cursor === before || !batch.length) { historyComplete = true; break; }
        before = cursor;
        if (pageIndex >= HISTORY_MAX_PAGES || rowsLoaded >= HISTORY_MAX_MESSAGES) break;
      }
      const turns = extractTurns(windowRows(pages.flat()), spaceId);
      restoreSteering?.(sessionId,turns);
      let history = turns.flatMap(turn => turn.messages);
      const identity = { bunnyTurn: turnId, bunnySpace: space?.id ?? null };
      const facts = coordinate ? clockFields(turnMinute()) : {};
      const committed = await messages.commitUserMessage({ sessionId, turnId, source: 'api',
        message: { ...identity, ...facts, msg_id: delivery.userMessageId, role: 'user', msg_content: entry.text } });
      if (!committed.created) throw Error('bunny_duplicate_message');
      check();
      try {
        const observed = onUserMessage?.({ sessionId, turnId, messageId: delivery.userMessageId, text: entry.text });
        if (observed && typeof observed.catch === 'function') observed.catch(() => {});
      } catch {}
      if (context) {
        try {
          const prepared = await context.prepareTurn({
            sessionId, spaceId, model, turns, latestUser: entry.text, signal, historyComplete,
          });
          check();
          if (prepared && Array.isArray(prepared.history)) history = prepared.history;
        } catch (error) {
          if (signal.aborted || error?.message === 'context_closed' || error?.message === 'bunny_turn_closed') {
            throw Error('bunny_turn_closed');
          }
          // Compaction or summary failure must not break the chat; fall back
          // to the raw complete-turn history and let D1 budget/trim run.
        }
      }
      const input = [...history, { role: 'user', content: entry.text }];
      if (space) input.unshift({ role: 'system', content: 'Bunny Space context: ' +
        JSON.stringify({ name: space.name, goal: space.goal }) });
      const replyId = index => 'assistant-' + turnId + '-' + index;
      // Persist a progress bubble before requesting the next model step.
      // Keep the IDs stable and skip the saved prefix at final settlement.
      const published=[];
      async function publish(parts) {
        for (const text of parts) {
          check();
          const msgId=replyId(published.length);
          await messages.upsert({sessionId,turnId,message:{...identity,msg_id:msgId,
            role:'assistant',msg_content:text}},{signal});
          published.push(text);
        }
      }
      let segments = [];
      if (coordinate) {
        // Only the completed, space-scoped prefix can be replanned. No raw
        // attachments, approvals or in-flight tool records enter the summary.
        const refitHistory=context && turns.length ? async (historyLimit,sharedPrefix)=>{
          check();
          const prepared=await context.prepareTurn({sessionId,spaceId,model,turns,latestUser:entry.text,
            signal,historyComplete,historyLimit,sharedPrefix});
          check();
          return prepared.history;
        } : undefined;
        const value = await coordinate({ client, input, refitHistory, turnFacts:facts, hasSpace:!!space, signal, check, turnId, replyId, publish, userId: delivery.userMessageId,
          sessionId, usage, model: entry.model });
        segments = Array.isArray(value) ? value : [value];
      } else {
        // Native messages fallback (probe/chat verification only) has a fixed
        // native Anthropic max_tokens of 4096 and sends no tool schemas, so it
        // trims with the same 4096 output reserve and conservative window cap.
        const fallbackModel = { ...model, maxTokens: FALLBACK_NATIVE_MAX_OUTPUT_TOKENS, effort: undefined };
        const lastUser = [...input].reverse().find(message => message?.role === 'user');
        const budget = computeContextBudget({ model: fallbackModel, effort: undefined, system: '',
          tools: [], attachments: null, latestUser: lastUser ? lastUser.content : undefined,
          contextLimit: fallbackModel.contextWindow });
        while (estimateMessageTokens(input) > budget.availableInputTokens) {
          if (!trimOldestTurn(input)) throw Error('context_window_too_small');
        }
        let text = '';
        let fallbackUsage = null;
        await client.stream({ providerId: model.providerId, modelId: model.modelId, messages: input, signal,
          async onEvent(event) {
            check();
            const part = extractUsage(model.apiFormat, event);
            if (part) fallbackUsage = mergeUsage(fallbackUsage, part);
            const value = delta(model.apiFormat, event);
            if (value === undefined || value === null || value === '') return;
            if (typeof value !== 'string' || text.length + value.length > 262144) throw Error('bunny_delta_invalid');
            text += value;
            await onDelta?.({ sessionId, turnId, text: value });
          },
        });
        if (usage && sessionId && fallbackUsage?.inputTokens > 0) {
          try {
            usage.record({ sessionId, model: fallbackModel, effort: undefined, system: '', tools: [],
              contextLimit: fallbackModel.contextWindow, inputTokens: fallbackUsage.inputTokens,
              outputTokens: fallbackUsage.outputTokens ?? 0, messageCount: input.length,
              messagesHash: hashMessages(input), fixedTokens: 0 });
          } catch {}
        }
        segments = [text];
      }
      check();
      const tail = segments.map(part => typeof part === 'string' ? part.trim() : '').filter(Boolean);
      const visible = [...published,...tail];
      const total = visible.reduce((sum, part) => sum + part.length, 0);
      if (!visible.length || total > 262144) throw Error('bunny_empty_reply');
      await publish(tail);
      const ids=visible.map((_,index)=>replyId(index));
      onReply?.(ids, { sessionId, turnId, texts: visible });
      status = 'completed';
    } catch (error) {
      status = signal.aborted ? 'aborted' : 'failed';
      if (status === 'failed') {
        failure = publicChatCode(error?.code) ?? publicChatCode(error?.message) ??
          (localCodes.has(error?.code) ? error.code : localCodes.has(error?.message) ? error.message : 'bunny_internal_error');
      }
    }
    if (failure) {
      try { onFailure?.({ sessionId, turnId, error: failure, userMessageId: delivery.userMessageId }); } catch {}
    }
    const result = await acceptance.settle({ sessionId, turnId, leaseId, outcome: status });
    if (result.status !== 'settled') throw Error('bunny_settlement_unknown');
    return { status };
  }
  return Object.freeze({
    stage,
    async execute(delivery) {
      const { sessionId, ingress, requestedTurnId: turnId, candidateCreatedAtMs } = delivery;
      const entry = pending.get(ingress.clientRequestId);
      if (active.has(sessionId) || admitting.has(sessionId) || !allowed() || !entry) return { accepted: false, reason: 'active-turn', queueDisposition: 'defer' };
      if (entry.sessionId !== sessionId || entry.text !== delivery.input.text || !turnId ||
          ingress.provenance.source !== 'api' || delivery.input.attachments?.length) {
        return { accepted: false, reason: 'invalid-input' };
      }
      admitting.add(sessionId);
      let result;
      try {
        await delivery.beforeSubmit(turnId);
        if (!allowed() || pending.get(ingress.clientRequestId) !== entry) return { accepted: false, reason: 'invalid-input' };
        result = await acceptance.admit({ sessionId, turnId, candidateCreatedAtMs, queueIngress: ingress,
          clientRequestId: ingress.clientRequestId, receiptAliases: ingress.receiptAliases, busyReason: 'turn',
          priority: { kind: 'fifo', queueClaimId: ingress.claimId, candidateCreatedAtMs },
          inputDigest: createHash('sha256').update(entry.text).digest('hex'),
          inputMetadata: { attachmentCount: 0, hasContent: true, source: 'api' } });
        if (result.status === 'rejected') return { accepted: false, reason: result.reason };
        if (result.status === 'duplicate') return { accepted: false, reason: 'duplicate', turnId: result.turnId };
      } finally {
        admitting.delete(sessionId);
      }
      if (!allowed()) {
        await acceptance.settle({ sessionId, turnId, leaseId: result.leaseId, outcome: 'failed' });
        return { accepted: false, reason: 'invalid-input' };
      }
      const controller = new AbortController();
      const gate = Promise.withResolvers();
      const accepted = { accepted: true, turnId, acceptedAtMs: result.acceptedAtMs, completion: gate.promise };
      active.set(sessionId, { sessionId, turnId, controller, completion: gate.promise });
      gate.promise.catch(() => {});
      try {
        delivery.onAccepted(accepted);
        await delivery.beforeStart(turnId);
      } catch {
        try {
          const settled = await acceptance.settle({ sessionId, turnId, leaseId: result.leaseId, outcome: 'failed' });
          if (settled.status !== 'settled') throw Error();
          gate.resolve({ status: 'failed' });
        } catch { gate.reject(Error('bunny_settlement_unknown')); }
        active.delete(sessionId);
        throw Error('bunny_ack_unknown');
      }
      run(entry, delivery, turnId, result.leaseId, controller).then(result => {
        active.delete(sessionId);
        gate.resolve(result);
        if (allowed()) Promise.resolve().then(() => wake(sessionId)).catch(() => {});
      }, () => { active.delete(sessionId); gate.reject(Error('bunny_settlement_unknown')); });
      return accepted;
    },
    async abort({ sessionId, turnId }) {
      const current = active.get(sessionId);
      if (!current) return { status: active.size ? 'turn-mismatch' : 'not-running' };
      if (current.sessionId !== sessionId || current.turnId !== turnId) return { status: 'turn-mismatch' };
      current.controller.abort();
      try { context?.abort?.(current.sessionId); } catch {}
      const result = await current.completion;
      return result.status === 'aborted' ? { status: 'aborted', turnId } : { status: 'not-running' };
    },
    async close() {
      closed = true;
      pending.clear();
      const running = [...active.values()];
      for (const turn of running) turn.controller.abort();
      await Promise.allSettled(running.map(turn => turn.completion));
      try { await context?.close?.(); } catch {}
    },
  });
}


const localCodes = new Set((
  'multiple_actions invalid_steps invalid_options invalid_field invalid_request invalid_action unexpected_action invalid_response '+
  'tool_not_allowed tool_failed tool_loop_limit reply_limit request_too_large stream_interrupted '+
  'stream_event_limit conflicting_stream_event bunny_model_failed bunny_empty_reply bunny_model_unavailable '+
  'bunny_settlement_unknown bunny_submission_unavailable bunny_task_busy bunny_task_invalid bunny_task_interrupted '+
  'bunny_space_invalid bunny_space_conflict bunny_space_outcome_unknown version_conflict permission_failed '+
  'permission_expired permission_denied permission_outcome_not_recorded stale_approval invalid_approval ask_state_changed '+
  'browser_stopped browser_unavailable browser_timeout page_network page_blocked page_timeout page_interrupted '+
  'protected_page stale_ref invalid_browser_action page_changed_or_protected user_control wait_timeout '+
  'web_unavailable search_unavailable code_failed context_closed bunny_turn_closed'
).split(' '));

// Only protocol identifiers cross the provider boundary. Never pass response text.
export function publicChatCode(value) {
  const code = typeof value === 'number' ? String(value) : value;
  if (typeof code !== 'string') return;
  if (code==='composer_reselect'||code==='composer_unavailable') return code;
  if (/^(?:provider_(?:network|timeout|rate_limit|quota|overloaded|rejected|request_failed|sensitive_response)|broker_(?:stream_failed|unavailable|rejected|invalid_response|cancelled|request_invalid)|invalid_provider|missing_key|invalid_endpoint|context_window_too_small|bunny_model_timeout)$/.test(code)) return code;
  if (['429','rate_limit_error','rate_limit_exceeded'].includes(code)) return 'provider_rate_limit';
  if (['402','insufficient_quota','quota_exceeded'].includes(code)) return 'provider_quota';
  if (['context_length_exceeded','context_window_exceeded'].includes(code)) return 'context_window_too_small';
  if (['408','504','ETIMEDOUT','network_timeout'].includes(code)) return 'provider_timeout';
  if (['ECONNRESET','EAI_AGAIN'].includes(code)) return 'provider_network';
  if (['502','503','overloaded_error'].includes(code)) return 'provider_overloaded';
}
