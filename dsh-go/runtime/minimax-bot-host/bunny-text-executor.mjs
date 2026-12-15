// SPDX-License-Identifier: AGPL-3.0-only
// Text-only QueueTurnExecutor. No endpoint, credentials or process tools.
import { createHash } from 'node:crypto';
import { createNativeProbeClient } from './native-probe-client.mjs';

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

export function createBunnyTextExecutor({ binding, acceptance, messages, enabled, onDelta, coordinate, onReply, wake }) {
  const client = createNativeProbeClient(binding, 600_000);
  const pending = new Map();
  let active, closed = false;
  function allowed() {
    try { return !closed && enabled() === true; } catch { return false; }
  }
  // Never infer the model or Space from a later view. A cold process must
  // reconcile an abandoned item explicitly before it can send any data.
  function stage({ sessionId, requestId, text, model, space }) {
    if (!allowed() || !sessionId || !requestId || !text?.trim() || !model?.providerId || !model.modelId ||
        !['anthropic-messages','openai-completions','openai-responses','google-generative-ai'].includes(model.apiFormat) ||
        pending.size >= 32 || pending.has(requestId)) throw Error('bunny_submission_unavailable');
    const entry = { sessionId, text, model: { providerId: model.providerId, modelId: model.modelId,
      apiFormat: model.apiFormat }, space: space ? { id: space.id, name: space.name, goal: space.goal } : null };
    pending.set(requestId, entry);
    return () => { if (pending.get(requestId) === entry) pending.delete(requestId); };
  }
  async function run(entry, delivery, turnId, leaseId, controller) {
    const { sessionId, model, space } = entry;
    const { signal } = controller;
    let status = 'failed';
    try {
      const check = () => {
        if (!allowed() || signal.aborted) throw Error('bunny_turn_closed');
      };
      check();
      const previous = await messages.list(sessionId, { limit: 40 });
      check();
      const history = [];
      // Only completed exchanges owned by this adapter and this Space may
      // become context. A turn may save several assistant bubbles; collect
      // every one that belongs to the same user turn before moving on. Do not
      // replay rejected, interrupted, tool or system records.
      for (let i = 0; i < previous.messages.length;) {
        const user = previous.messages[i];
        const owned = user?.role === 'user' && !user.kind &&
          typeof user.bunnyTurn === 'string' && user.bunnySpace === (space?.id ?? null) &&
          typeof user.msg_content === 'string';
        if (!owned) { i++; continue; }
        const answers = [];
        let j = i + 1;
        while (j < previous.messages.length) {
          const answer = previous.messages[j];
          if (answer.role !== 'assistant' || answer.kind || answer.bunnyTurn !== user.bunnyTurn ||
              answer.bunnySpace !== user.bunnySpace || typeof answer.msg_content !== 'string') break;
          answers.push(answer.msg_content);
          j++;
        }
        if (answers.length) {
          history.push({ role: 'user', content: user.msg_content },
            { role: 'assistant', content: answers.join('\n') });
          i = j;
        } else i++;
      }
      const identity = { bunnyTurn: turnId, bunnySpace: space?.id ?? null };
      const committed = await messages.commitUserMessage({ sessionId, turnId, source: 'api',
        message: { ...identity, msg_id: delivery.userMessageId, role: 'user', msg_content: entry.text } });
      if (!committed.created) throw Error('bunny_duplicate_message');
      check();
      const input = [...history, { role: 'user', content: entry.text }];
      if (space) input.unshift({ role: 'system', content: 'Bunny Space context: ' +
        JSON.stringify({ name: space.name, goal: space.goal }) });
      let segments = [];
      if (coordinate) {
        const value = await coordinate({ client, input, signal, check, userId: delivery.userMessageId });
        segments = Array.isArray(value) ? value : [value];
      } else {
        let text = '';
        await client.stream({ providerId: model.providerId, modelId: model.modelId, messages: input, signal,
          async onEvent(event) {
            check();
            const value = delta(model.apiFormat, event);
            if (value === undefined || value === null || value === '') return;
            if (typeof value !== 'string' || text.length + value.length > 262144) throw Error('bunny_delta_invalid');
            text += value;
            await onDelta?.({ sessionId, turnId, text: value });
          },
        });
        segments = [text];
      }
      check();
      const visible = segments.map(part => typeof part === 'string' ? part.trim() : '').filter(Boolean);
      const total = visible.reduce((sum, part) => sum + part.length, 0);
      if (!visible.length || total > 262144) throw Error('bunny_empty_reply');
      const ids = [];
      for (let index = 0; index < visible.length; index++) {
        const msgId = 'assistant-' + turnId + '-' + index;
        await messages.upsert({ sessionId, turnId, message: { ...identity, msg_id: msgId,
          role: 'assistant', msg_content: visible[index] } }, { signal });
        ids.push(msgId);
      }
      onReply?.(ids);
      status = 'completed';
    } catch { status = signal.aborted ? 'aborted' : 'failed'; }
    const result = await acceptance.settle({ sessionId, turnId, leaseId, outcome: status });
    if (result.status !== 'settled') throw Error('bunny_settlement_unknown');
    return { status };
  }
  return Object.freeze({
    stage,
    async execute(delivery) {
      const { sessionId, ingress, requestedTurnId: turnId, candidateCreatedAtMs } = delivery;
      const entry = pending.get(ingress.clientRequestId);
      if (active || !allowed() || !entry) return { accepted: false, reason: 'active-turn', queueDisposition: 'defer' };
      if (entry.sessionId !== sessionId || entry.text !== delivery.input.text || !turnId ||
          ingress.provenance.source !== 'api' || delivery.input.attachments?.length) {
        return { accepted: false, reason: 'invalid-input' };
      }
      await delivery.beforeSubmit(turnId);
      if (!allowed() || pending.get(ingress.clientRequestId) !== entry) return { accepted: false, reason: 'invalid-input' };
      const result = await acceptance.admit({ sessionId, turnId, candidateCreatedAtMs, queueIngress: ingress,
        clientRequestId: ingress.clientRequestId, receiptAliases: ingress.receiptAliases, busyReason: 'turn',
        priority: { kind: 'fifo', queueClaimId: ingress.claimId, candidateCreatedAtMs },
        inputDigest: createHash('sha256').update(entry.text).digest('hex'),
        inputMetadata: { attachmentCount: 0, hasContent: true, source: 'api' } });
      if (result.status === 'rejected') return { accepted: false, reason: result.reason };
      if (result.status === 'duplicate') return { accepted: false, reason: 'duplicate', turnId: result.turnId };
      const controller = new AbortController();
      const gate = Promise.withResolvers();
      const accepted = { accepted: true, turnId, acceptedAtMs: result.acceptedAtMs, completion: gate.promise };
      active = { sessionId, turnId, controller, completion: gate.promise };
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
        active = undefined;
        throw Error('bunny_ack_unknown');
      }
      run(entry, delivery, turnId, result.leaseId, controller).then(result => {
        active = undefined;
        gate.resolve(result);
        if (allowed()) Promise.resolve().then(() => wake(sessionId)).catch(() => {});
      }, () => { active = undefined; gate.reject(Error('bunny_settlement_unknown')); });
      return accepted;
    },
    async abort({ sessionId, turnId }) {
      const current = active;
      if (!current) return { status: 'not-running' };
      if (current.sessionId !== sessionId || current.turnId !== turnId) return { status: 'turn-mismatch' };
      current.controller.abort();
      const result = await current.completion;
      return result.status === 'aborted' ? { status: 'aborted', turnId } : { status: 'not-running' };
    },
    async close() {
      closed = true;
      pending.clear();
      active?.controller.abort();
      await active?.completion;
    },
  });
}
