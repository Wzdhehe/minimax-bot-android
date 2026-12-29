// SPDX-License-Identifier: AGPL-3.0-only
// Real-module harness for the V15 main-chat steering matrix. No product code is
// modified: bunny-text-executor, bunny-actions coordinate and the message port
// are imported from the --root worktree. Gates are explicit promises so every
// phase transition is deterministic; timestamps use a logical clock.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createMessageHub } from './messages.mjs';
import { createFakeModel } from './model.mjs';

export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

export function createLogicalClock(start = 1_700_000_000_000) {
  let value = start;
  return {
    now() { value += 1; return value; },
    peek() { return value; },
  };
}

export async function loadProduct(root) {
  const imp = rel => import(pathToFileURL(path.join(root, rel)).href);
  const [actions, executor, reports, preview] = await Promise.all([
    imp('dsh-go/tooling/android-node-probe/bunny-actions.mjs'),
    imp('dsh-go/runtime/minimax-bot-host/bunny-text-executor.mjs'),
    imp('dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs'),
    imp('dsh-go/tooling/android-node-probe/bunny-preview.mjs'),
  ]);
  return {actions, executor, reports, preview};
}

export function extractRequestUserTexts(request) {
  const texts = [];
  const messages = Array.isArray(request?.messages) ? request.messages
    : Array.isArray(request?.input) ? request.input : [];
  for (const message of messages) {
    if (message?.role !== 'user' && message?.role !== 'model') continue;
    if (message.role === 'model') continue;
    if (typeof message.content === 'string') { texts.push(message.content); continue; }
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        if (block?.type === 'input_text' && typeof block.text === 'string') texts.push(block.text);
      }
    }
  }
  return texts;
}

export function extractSystemText(request) {
  if (typeof request?.system === 'string') return request.system;
  if (typeof request?.instructions === 'string') return request.instructions;
  if (Array.isArray(request?.systemInstruction?.parts)) {
    return request.systemInstruction.parts.map(p => p?.text ?? '').join('\n');
  }
  const first = Array.isArray(request?.messages) ? request.messages.find(m => m?.role === 'system') : undefined;
  return typeof first?.content === 'string' ? first.content : '';
}

export function createMainHost({product, sessionIds = ['main-1'], mainSessionId = sessionIds[0], clock = createLogicalClock(), hooks = {}, runFactory} = {}) {
  const now = clock.now.bind(clock);
  const hub = createMessageHub({sessionIds, now});
  const model = createFakeModel({now});
  const events = [];
  const waiters = [];
  const sideEffects = {chief: {}, publishCalls: 0, publishParts: 0, messagePublishRows: 0};
  const runs = new Map();
  const receipts = new Map();
  const statuses = new Map();
  let enabled = true;
  let hostStart = Date.now();

  function snapshotEvents() {
    return events.map(entry => ({...entry, data: entry.data ? {...entry.data} : undefined}));
  }
  function log(type, data) {
    const entry = {seq: events.length + 1, type, atSim: clock.peek(), atHostMs: Date.now() - hostStart,
      ...(data ? {data} : {})};
    events.push(entry);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      let matched = false;
      try { matched = waiter.predicate(entry); } catch { matched = false; }
      if (matched) {
        clearTimeout(waiter.timer);
        waiters.splice(i, 1);
        waiter.resolve(entry);
      }
    }
    return entry;
  }
  function waitFor(predicate, timeoutMs = 6000) {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = {predicate, resolve};
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(Error('wait_timeout'));
      }, timeoutMs);
      waiter.timer.unref?.();
      waiters.push(waiter);
    });
  }

  const client = {
    async stream(options) {
      const before = model.requests.length;
      log('model.start', {requestIndex: before + 1});
      const promise = model.stream(options);
      const rec = model.requests[before];
      try {
        const value = await promise;
        log('model.end', {requestIndex: rec?.index ?? before + 1});
        return value;
      } catch (error) {
        log('model.error', {requestIndex: rec?.index ?? before + 1,
          aborted: rec?.aborted === true, code: error?.code ?? error?.message ?? 'error'});
        throw error;
      }
    },
  };

  const acceptance = {
    async admit(input) {
      log('acceptance.admit', {turnId: input.turnId, sessionId: input.sessionId});
      if (hooks.onAdmit) await hooks.onAdmit(input, {host});
      return {status: 'accepted', leaseId: 'lease-' + input.turnId, acceptedAtMs: now()};
    },
    async settle(input) {
      log('acceptance.settle', {turnId: input.turnId, sessionId: input.sessionId, outcome: input.outcome});
      if (hooks.onSettle) await hooks.onSettle(input, {host});
      return {status: 'settled'};
    },
  };

  let executor;
  const host = {
    clock, now, hub, model, client, events, sideEffects, runs, receipts, statuses,
    get sessionId() { return mainSessionId; },
    get enabled() { return enabled; },
    setEnabled(value) { enabled = value === true; log('host.enabled', {enabled}); },
    log, mark(type, data) { return log(type, data); },
    waitFor,
    snapshotEvents,
    messages(sessionId = mainSessionId) { return hub.store(sessionId); },
    rows(sessionId = mainSessionId) { return hub.store(sessionId).rows(); },
    currentRun(turnId) { return runs.get(turnId); },
    async send({sessionId = mainSessionId, text, requestId, turnId, userMessageId,
      beforeSubmit, beforeStart} = {}) {
      const requestIdValue = requestId ?? ('req-' + (events.length + 1));
      const turnIdValue = turnId ?? ('turn-' + (events.length + 1));
      const userMessageIdValue = userMessageId ?? ('u-' + (events.length + 1));
      log('send.request', {sessionId, requestId: requestIdValue, turnId: turnIdValue,
        userMessageId: userMessageIdValue, textLength: typeof text === 'string' ? text.length : 0});
      let release;
      try {
        release = executor.stage({sessionId, space: null, text, requestId: requestIdValue,
          model: {providerId: 'fake', modelId: 'qa-model', apiFormat: 'anthropic-messages'}});
      } catch (error) {
        const result = {accepted: false, stageError: error?.message ?? 'stage_error',
          code: error?.code ?? error?.message ?? null};
        log('send.stage_rejected', {sessionId, requestId: requestIdValue, reason: result.stageError});
        return result;
      }
      let receipt;
      try {
        receipt = await executor.execute({
          sessionId, requestedTurnId: turnIdValue, userMessageId: userMessageIdValue,
          candidateCreatedAtMs: clock.peek(),
          input: {text},
          ingress: {clientRequestId: requestIdValue, provenance: {source: 'api'}},
          async beforeSubmit(id) { log('send.beforeSubmit', {turnId: id}); await beforeSubmit?.(id); },
          onAccepted(accepted) { log('send.onAccepted', {turnId: accepted.turnId}); },
          async beforeStart(id) { log('send.beforeStart', {turnId: id}); await beforeStart?.(id); },
        });
      } catch (error) {
        release?.();
        log('send.rejected', {sessionId, requestId: requestIdValue, reason: error?.message ?? 'error'});
        return {accepted: false, thrown: error?.message ?? 'error'};
      }
      if (!receipt?.accepted) {
        release?.();
        const result = {accepted: false, reason: receipt?.reason ?? null,
          queueDisposition: receipt?.queueDisposition ?? null};
        log('send.rejected', {sessionId, requestId: requestIdValue, ...result});
        return result;
      }
      receipts.set(receipt.turnId, receipt);
      log('send.accepted', {sessionId, requestId: requestIdValue, turnId: receipt.turnId,
        acceptedAtMs: receipt.acceptedAtMs});
      Promise.resolve(receipt.completion).then(result => {
        statuses.set(receipt.turnId, result?.status ?? 'unknown');
        log('turn.completion', {turnId: receipt.turnId, status: result?.status ?? 'unknown'});
      }, error => {
        statuses.set(receipt.turnId, 'rejected');
        log('turn.completion', {turnId: receipt.turnId, status: 'rejected', error: error?.message ?? 'error'});
      }).finally(() => release?.());
      return {accepted: true, receipt, turnId: receipt.turnId};
    },
    async waitTurn(turnId, timeoutMs = 8000) {
      const receipt = receipts.get(turnId);
      if (!receipt) throw Error('turn_missing:' + turnId);
      let timer;
      try {
        return await Promise.race([
          receipt.completion,
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error('turn_timeout')), timeoutMs); timer.unref?.(); }),
        ]);
      } finally { clearTimeout(timer); }
    },
    async abort({sessionId = mainSessionId, turnId} = {}) {
      log('stop.request', {sessionId, turnId});
      const result = await executor.abort({sessionId, turnId});
      log('stop.result', {sessionId, turnId, status: result?.status ?? null});
      return result;
    },
    abortNoWait({sessionId = mainSessionId, turnId} = {}) {
      log('stop.request', {sessionId, turnId});
      const promise = executor.abort({sessionId, turnId}).then(result => {
        log('stop.result', {sessionId, turnId, status: result?.status ?? null});
        return result;
      });
      return promise;
    },
    async close() {
      log('host.close', {});
      await executor.close();
    },
  };

  executor = product.executor.createBunnyTextExecutor({
    binding: {open() { throw Error('unused'); }, cancel() {}},
    streamPool: () => client,
    acceptance,
    messages: hub,
    enabled: () => enabled,
    wake(sessionId) { log('wake', {sessionId}); },
    onUserMessage(input) { log('userMessage.committed', {sessionId: input.sessionId, turnId: input.turnId,
      messageId: input.messageId}); },
    onReply(ids, info) { log('turn.reply', {sessionId: info.sessionId, turnId: info.turnId,
      ids: [...ids], texts: info.texts ? [...info.texts] : []}); },
    onFailure(input) { log('turn.failure', {sessionId: input.sessionId, turnId: input.turnId,
      error: input.error, userMessageId: input.userMessageId}); },
    async coordinate(ctx) {
      const run = {
        id: ctx.turnId,
        model: ctx.model,
        source: {kind: 'main', sessionId: ctx.sessionId, runId: ctx.turnId, userMessageId: ctx.userId},
        replyThroughSend: true,
        permissionMode: 'default',
        read: false,
        userId: ctx.userId,
        ...(runFactory ? await runFactory({ctx, host, product}) : {}),
      };
      runs.set(ctx.turnId, run);
      log('coordinate.start', {turnId: ctx.turnId, sessionId: ctx.sessionId,
        inputMessages: ctx.input.length});
      const publish = async parts => {
        const values = [...parts];
        sideEffects.publishCalls += 1;
        sideEffects.publishParts += values.length;
        log('publish.call', {turnId: ctx.turnId, parts: values});
        await ctx.publish(values);
        sideEffects.messagePublishRows += values.length;
        log('publish.written', {turnId: ctx.turnId, parts: values});
        if (hooks.onPublish) await hooks.onPublish(values, {ctx, run, host});
      };
      const chief = {
        async invoke(name, params, permission) {
          sideEffects.chief[name] = (sideEffects.chief[name] ?? 0) + 1;
          log('tool.invoke', {turnId: ctx.turnId, name});
          if (hooks.onToolInvoke) {
            const value = await hooks.onToolInvoke(name, params, {ctx, run, host});
            if (value !== undefined) {
              log('tool.result', {turnId: ctx.turnId, name, supplied: true});
              return value;
            }
          }
          const value = {ok: true, sessions: []};
          log('tool.result', {turnId: ctx.turnId, name, supplied: false});
          return value;
        },
      };
      const options = {
        input: [...ctx.input],
        client: host.client,
        check: ctx.check,
        signal: ctx.signal,
        sessionId: ctx.sessionId,
        chief,
        publish,
      };
      if (hooks.coordinateOptions) Object.assign(options, await hooks.coordinateOptions({ctx, run, host, product}));
      try {
        const result = await product.actions.coordinate(run, options, () => { run.read = true; });
        log('coordinate.end', {turnId: ctx.turnId, segmentCount: Array.isArray(result) ? result.length : 1});
        return result;
      } catch (error) {
        log('coordinate.error', {turnId: ctx.turnId, error: error?.message ?? 'error',
          aborted: ctx.signal?.aborted === true});
        throw error;
      }
    },
  });

  host.executor = executor;
  host.executorRef = () => executor;
  return host;
}

export function requestContainsSteering(request, text) {
  const userTexts = extractRequestUserTexts(request);
  const matches = userTexts.filter(value => typeof value === 'string' && value.includes(text));
  return {present: matches.length > 0, count: matches.length, userTexts};
}

export function collectMetrics(host, sessionId = host.sessionId) {
  const store = host.messages(sessionId);
  const rows = store.rows();
  const userRows = rows.filter(row => row.role === 'user').map(row => ({
    msgId: row.msgId, turnId: row.turnId, text: row.text, source: row.source}));
  const assistantRows = rows.filter(row => row.role === 'assistant').map(row => ({
    msgId: row.msgId, turnId: row.turnId, text: row.text}));
  const textCounts = new Map();
  const pairCounts = new Map();
  for (const row of assistantRows) {
    const key = row.turnId + '\0' + row.text;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    textCounts.set(row.text, (textCounts.get(row.text) ?? 0) + 1);
  }
  const duplicateRows = [...pairCounts.entries()].filter(([, count]) => count > 1)
    .map(([key, count]) => ({key: key.replace('\0', ' | '), count}));
  const duplicatePublications = store.events.filter(event => event.type === 'upsert_same').length;
  const requests = host.model.requests.map(rec => ({
    index: rec.index, startedAt: rec.startedAt, finished: rec.finished, failed: rec.failed,
    aborted: rec.aborted, abortedAt: rec.abortedAt, errorCode: rec.errorCode, events: rec.events,
    userTexts: extractRequestUserTexts(rec.request),
    userMessageCount: (Array.isArray(rec.request?.messages) ? rec.request.messages : [])
      .filter(message => message?.role === 'user').length,
    systemText: extractSystemText(rec.request),
  }));
  const abortedRequests = requests.filter(r => r.aborted).length;
  const failedRequests = requests.filter(r => r.failed && !r.aborted).length;
  let transportRetries = 0;
  for (let i = 1; i < requests.length; i++) {
    if (requests[i - 1].failed && !requests[i - 1].aborted) transportRetries += 1;
  }
  const bubbles = assistantRows.map(row => row.text);
  return {
    sessionId,
    userRows,
    assistantRows,
    bubbleTexts: bubbles,
    bubbleCount: bubbles.length,
    duplicateBubbles: assistantRows.length - new Set(assistantRows.map(r => r.turnId + '\0' + r.text)).size,
    duplicateRows,
    duplicatePublications,
    upserts: store.upserts,
    requests,
    requestCount: requests.length,
    abortedRequests,
    failedRequests,
    transportRetries,
    resendRequests: Math.max(0, requests.length - 1),
    sideEffects: JSON.parse(JSON.stringify(host.sideEffects)),
    statuses: Object.fromEntries(host.statuses),
    events: host.snapshotEvents(),
  };
}
