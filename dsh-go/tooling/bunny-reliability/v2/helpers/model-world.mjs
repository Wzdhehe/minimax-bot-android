// SPDX-License-Identifier: AGPL-3.0-only
// V2 test-only world around the real action loop (coordinate) and the real
// model broker client. Only the provider transport is replaced by a loopback
// fake broker. No product algorithm is re-implemented here.
import { DatabaseSync } from 'node:sqlite';
import { coordinate } from '../../../android-node-probe/bunny-actions.mjs';
import { createDeliverableStore } from '../../../android-node-probe/bunny-files.mjs';
import { createModelBrokerClient } from '../../../../runtime/minimax-bot-host/model-broker.mjs';
import { attachTransactions } from '../../helpers/common.mjs';

export const BASE_MODEL = Object.freeze({
  providerId: 'test-provider', modelId: 'test-model', apiFormat: 'openai-responses',
  contextWindow: 128000, maxTokens: 2048,
});

export function createModelWorld(broker, { model = BASE_MODEL, sessionId = 'A' } = {}) {
  const db = attachTransactions(new DatabaseSync(':memory:'));
  const store = createDeliverableStore({ db });
  const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
  const turns = [];
  let lastUsage = null;
  async function runTurn({
    input = 'Do the work', signal, model: modelOverrides = {}, run: runOverrides = {},
    options: optionOverrides = {},
  } = {}) {
    const events = [];
    const controller = new AbortController();
    const activeSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const runBody = {
      role: 'task', model: { ...model, ...modelOverrides },
      source: { kind: 'task', sessionId }, permissionMode: 'default', ...runOverrides,
    };
    const options = {
      client,
      input: [{ role: 'user', content: input }],
      files: { store, taskSource: 'task:' + sessionId },
      signal: activeSignal,
      check() { activeSignal.throwIfAborted(); },
      onToolCall(event) { events.push(event); },
      onUsage(usage, cached, retries) { lastUsage = { usage, cached, retries }; },
      ...optionOverrides,
    };
    let value, error;
    try {
      value = await coordinate(runBody, options, () => {});
    } catch (caught) {
      error = caught;
    }
    const record = { value, error, events, run: runBody, usage: lastUsage };
    turns.push(record);
    return record;
  }
  return {
    db, store, client, turns, runTurn,
    get lastUsage() { return lastUsage; },
    files() { return store.list({}).files; },
    close() { try { db.close(); } catch {} },
  };
}
