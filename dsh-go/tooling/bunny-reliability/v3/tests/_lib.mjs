// SPDX-License-Identifier: AGPL-3.0-only
// Shared test utilities for the V3 Stage-4 behavior tests.
// These helpers build synthetic data and local doubles only. They do not
// re-implement official algorithms; every behavior under test is imported from
// the real mobile/product module named in each test file.
import { createHash } from 'node:crypto';

export const RUNTIME = new URL('../../../../runtime/minimax-bot-host/', import.meta.url);
export const TOOLING = new URL('../../../../tooling/android-node-probe/', import.meta.url);
export const product = (rel) => new URL(rel, RUNTIME).href;
export const tooling = (rel) => new URL(rel, TOOLING).href;

export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export async function waitUntil(predicate, { timeoutMs = 3000, stepMs = 5, label = 'condition' } = {}) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw Error('wait_until_timeout: ' + label);
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

export const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Promise.resolve(); };

export const sha256 = text => createHash('sha256').update(text).digest('hex');

// Synthetic five-section summary accepted by the mobile strict parser. The
// official headings are imported by callers from the product module; callers
// pass them in so this helper never duplicates production constants silently.
export function summaryOutput(headings, { first = '和用户沟通用的语言：中文\n目标：完成合成任务', tail = '', ledger = [] } = {}) {
  return [
    '## ' + headings[0], first + tail, '',
    '## ' + headings[1], '任务照常进行，不要从头开始，不要重新确认已经定下的事。继续合成步骤。', '',
    '## ' + headings[2], '已完成合成步骤。', '',
    '## ' + headings[3], '（无）', '',
    '## ' + headings[4], '主题：合成 测试 语料', '',
    '<ledger_delta>',
    ...ledger.map(line => JSON.stringify(line)),
    '</ledger_delta>',
  ].join('\n');
}

export function makeTurn(i, { user, assistant, extraMessages } = {}) {
  const userContent = user ?? ('合成问题'.repeat(6) + ' ' + i);
  const assistantContent = assistant ?? ('合成回答'.repeat(6) + ' ' + i);
  const messages = extraMessages ?? [
    { role: 'user', content: userContent },
    { role: 'assistant', content: assistantContent },
  ];
  const assistantMsgIds = extraMessages
    ? messages.filter(m => m.role === 'assistant').map((_, index) => 'a' + i + '-' + index)
    : ['a' + i];
  return {
    turnId: 't' + i, spaceId: null,
    userMsgId: 'u' + i, userContent,
    assistantMsgIds, assistantContent,
    lastMsgId: assistantMsgIds.at(-1) ?? 'u' + i,
    messages,
  };
}

export function makeTurns(count, start = 0, options = {}) {
  return Array.from({ length: count }, (_, index) => makeTurn(start + index, options));
}

export const budget = Object.freeze({
  availableInputTokens: 6000,
  triggerTokens: 4500,
  retainedTargetTokens: 3500,
});

// A synthetic model descriptor used only as test input. Windows are synthetic
// parameters, not claims about any shipped model.
export const model = Object.freeze({
  providerId: 'synthetic', modelId: 'synthetic-main', apiFormat: 'openai-completions',
  contextWindow: 100000, maxTokens: 1000, effort: 'none',
});
