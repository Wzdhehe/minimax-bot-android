// SPDX-License-Identifier: AGPL-3.0-only
// P1 registry checks: one tool definition source drives role/condition lists,
// settings catalog and all four provider request serializations.
import assert from 'node:assert/strict';
import { TOOL_REGISTRY, toolCatalog, toolsForRequest, payload, coordinate } from './bunny-actions.mjs';

const ALL_NAMES = [
  'ask_user', 'background_task', 'deliver_file', 'list_deliverables',
  'search_files', 'read_deliverable', 'edit_deliverable',
  'rename_deliverable', 'move_deliverable', 'rename_folder', 'move_folder',
  'delete_deliverable', 'delete_folder', 'list_attachments', 'read_attachment',
];
const DELIVERABLE_NAMES = [
  'deliver_file', 'list_deliverables', 'search_files', 'read_deliverable', 'edit_deliverable',
  'rename_deliverable', 'move_deliverable', 'rename_folder', 'move_folder',
  'delete_deliverable', 'delete_folder',
];
const ATTACHMENT_NAMES = ['list_attachments', 'read_attachment'];

assert.deepEqual(TOOL_REGISTRY.map(tool => tool.name), ALL_NAMES);
for (const tool of TOOL_REGISTRY) {
  assert.ok(tool.description.length > 0, tool.name);
  assert.equal(tool.parameters.type, 'object', tool.name);
  assert.ok(Array.isArray(tool.roles) && tool.roles.length > 0, tool.name);
  assert.ok(['none', 'write', 'sensitive', 'destructive'].includes(tool.risk), tool.name);
  assert.ok(tool.resultFormat.length > 0, tool.name);
  assert.ok(Array.isArray(tool.errors) && tool.errors.length > 0, tool.name);
  for (const role of tool.roles) {
    assert.ok(Array.isArray(tool.requires[role]), `${tool.name}:${role}`);
  }
}
const plainAssistant = toolsForRequest({ role: 'assistant' });
assert.ok(plainAssistant.every(tool => JSON.stringify(Object.keys(tool).sort()) === JSON.stringify(['description', 'name', 'parameters'])));

const names = list => list.map(tool => tool.name);
const assistantBase = ['ask_user', ...DELIVERABLE_NAMES];
assert.deepEqual(names(toolsForRequest({ role: 'assistant' })), assistantBase);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasWorker: true })), ['ask_user', 'background_task', ...DELIVERABLE_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasWorker: true, hasAttachments: true })), ['ask_user', 'background_task', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', greeting: true, hasWorker: true, hasAttachments: true })), ['ask_user', 'background_task']);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasAttachments: true })), [...assistantBase, ...ATTACHMENT_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'worker' })), DELIVERABLE_NAMES);
assert.deepEqual(names(toolsForRequest({ role: 'worker', hasAttachments: true })), [...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES]);
assert.ok(!names(toolsForRequest({ role: 'worker', hasAttachments: true })).includes('background_task'));
assert.ok(!names(toolsForRequest({ role: 'worker' })).includes('ask_user'));

{
  const empty = toolCatalog({});
  assert.equal(empty.items.length, 15);
  const byName = Object.fromEntries(empty.items.map(item => [item.name, item]));
  assert.equal(byName.ask_user.availability.assistant.reason, 'assistant-model-required');
  assert.equal(byName.background_task.availability.assistant.reason, 'assistant-model-required');
  assert.equal(byName.deliver_file.availability.assistant.reason, 'assistant-model-required');
  const assistantOnly = toolCatalog({ assistantSelected: true });
  const partial = Object.fromEntries(assistantOnly.items.map(item => [item.name, item]));
  assert.equal(partial.ask_user.availability.assistant.exposed, true);
  assert.equal(partial.background_task.availability.assistant.exposed, false);
  assert.equal(partial.background_task.availability.assistant.reason, 'worker-model-required');
  assert.equal(partial.deliver_file.availability.assistant.exposed, true);
  assert.deepEqual(partial.deliver_file.requires.assistant, ['model', 'not-greeting']);
  assert.equal(partial.deliver_file.availability.worker.reason, 'worker-model-required');
  assert.equal(partial.list_attachments.availability.assistant.exposed, false);
  assert.equal(partial.list_attachments.availability.assistant.reason, 'current-attachment-required');
  assert.equal(partial.search_files.availability.assistant.exposed, true);
  assert.equal(partial.search_files.risk, 'none');
  assert.equal(partial.read_deliverable.risk, 'none');
  assert.equal(partial.edit_deliverable.risk, 'sensitive');
  assert.equal(partial.edit_deliverable.availability.worker.reason, 'worker-model-required');
  const full = toolCatalog({ assistantSelected: true, workerSelected: true, hasAttachments: true });
  for (const item of full.items) {
    for (const role of item.roles) assert.equal(item.availability[role].exposed, true, `${item.name}:${role}`);
  }
  const greeting = toolCatalog({ assistantSelected: true, workerSelected: true, hasAttachments: true, greeting: true });
  const greetingDeliver = Object.fromEntries(greeting.items.map(item => [item.name, item]));
  assert.equal(greetingDeliver.deliver_file.availability.assistant.reason, 'greeting-hidden');
  assert.equal(greetingDeliver.deliver_file.availability.worker.exposed, true);
}

const formats = ['anthropic-messages', 'openai-completions', 'openai-responses', 'google-generative-ai'];
const modelFor = apiFormat => ({ providerId: 'p', modelId: 'm', apiFormat, efforts: [], contextWindow: 200000, maxTokens: 1000 });

function requestToolNames(request, apiFormat) {
  const tools = request.tools ?? [];
  if (apiFormat === 'anthropic-messages') return tools.map(tool => tool.name);
  if (apiFormat === 'openai-completions') return tools.map(tool => tool.function.name);
  if (apiFormat === 'openai-responses') return tools.map(tool => tool.name);
  return (tools[0]?.functionDeclarations ?? []).map(tool => tool.name);
}

function assertPlainTools(request, apiFormat) {
  const tools = request.tools ?? [];
  if (apiFormat === 'anthropic-messages') {
    for (const tool of tools) assert.deepEqual(Object.keys(tool).sort(), ['description', 'input_schema', 'name']);
  } else if (apiFormat === 'openai-completions') {
    for (const tool of tools) {
      assert.deepEqual(Object.keys(tool).sort(), ['function', 'type']);
      assert.deepEqual(Object.keys(tool.function).sort(), ['description', 'name', 'parameters']);
    }
  } else if (apiFormat === 'openai-responses') {
    for (const tool of tools) assert.deepEqual(Object.keys(tool).sort(), ['description', 'name', 'parameters', 'type']);
  } else {
    for (const tool of tools[0].functionDeclarations) assert.deepEqual(Object.keys(tool).sort(), ['description', 'name', 'parameters']);
  }
  const serialized = JSON.stringify(tools);
  assert.ok(!serialized.includes('"roles"'));
  assert.ok(!serialized.includes('"requires"'));
  assert.ok(!serialized.includes('"availability"'));
  assert.ok(!serialized.includes('"resultFormat"'));
}

for (const apiFormat of formats) {
  const model = modelFor(apiFormat);
  const msgs = [{ role: 'user', content: 'hello' }];
  const base = payload(model, msgs, toolsForRequest({ role: 'assistant' }), null, 'assistant');
  assert.deepEqual(requestToolNames(base, apiFormat), assistantBase, apiFormat);
  assertPlainTools(base, apiFormat);

  const delegated = payload(model, msgs, toolsForRequest({ role: 'assistant', hasWorker: true, hasAttachments: true }), null, 'assistant');
  assert.deepEqual(requestToolNames(delegated, apiFormat), ['ask_user', 'background_task', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(delegated, apiFormat);

  const greeting = payload(model, msgs, toolsForRequest({ role: 'assistant', greeting: true, hasWorker: true, hasAttachments: true }), null, 'assistant');
  assert.deepEqual(requestToolNames(greeting, apiFormat), ['ask_user', 'background_task'], apiFormat);
  assertPlainTools(greeting, apiFormat);

  const worker = payload(model, msgs, toolsForRequest({ role: 'worker', hasAttachments: true }), null, 'worker');
  assert.deepEqual(requestToolNames(worker, apiFormat), [...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(worker, apiFormat);
}

{
  const spaceContext = 'SPACE_CONTEXT_SENT_ONCE';
  const input = [
    { role: 'system', content: spaceContext },
    { role: 'user', content: 'hello' },
  ];
  for (const apiFormat of formats) {
    const request = payload(modelFor(apiFormat), input, toolsForRequest({ role: 'assistant' }), null, 'assistant');
    const serialized = JSON.stringify(request);
    assert.equal(serialized.split(spaceContext).length - 1, 1, apiFormat + ' keeps Space context exactly once');
    if (apiFormat === 'google-generative-ai') {
      assert.ok(request.systemInstruction.parts.some(part => part.text === spaceContext), 'Google maps Space context into systemInstruction');
      assert.equal(JSON.stringify(request.contents).includes(spaceContext), false, 'Google does not duplicate Space context in contents');
    }
  }
}

function textEvents(apiFormat, text) {
  if (apiFormat === 'anthropic-messages') {
    return [{ type: 'content_block_delta', delta: { type: 'text_delta', text } }];
  }
  if (apiFormat === 'openai-completions') return [{ choices: [{ delta: { content: text } }] }];
  if (apiFormat === 'openai-responses') return [{ type: 'response.output_text.delta', delta: text }];
  return [{ candidates: [{ content: { parts: [{ text }] } }] }];
}

function toolEvents(apiFormat, name, args, id = 'tool_1') {
  if (apiFormat === 'anthropic-messages') {
    return [
      { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
      { type: 'content_block_stop' },
    ];
  }
  if (apiFormat === 'openai-completions') {
    return [
      { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] },
    ];
  }
  if (apiFormat === 'openai-responses') {
    return [{ type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) } }];
  }
  return [{ candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] }];
}

function scriptedClient(steps) {
  return {
    requests: [],
    async stream({ request, onEvent }) {
      this.requests.push(request);
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
}

for (const apiFormat of formats) {
  const model = modelFor(apiFormat);
  const client = scriptedClient([textEvents(apiFormat, 'ok')]);
  const run = { id: 'r-' + apiFormat, model, read: false, worker: null };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: 'check status' }], check() {} }, () => {});
  assert.deepEqual(segments, ['ok']);
  assert.deepEqual(requestToolNames(client.requests[0], apiFormat), assistantBase, apiFormat);
  assertPlainTools(client.requests[0], apiFormat);

  const greetingClient = scriptedClient([textEvents(apiFormat, 'hi')]);
  const greetingRun = { id: 'rg-' + apiFormat, model, read: false, worker: null };
  await coordinate(greetingRun, { client: greetingClient, input: [{ role: 'user', content: 'hello' }], check() {} }, () => {});
  assert.deepEqual(requestToolNames(greetingClient.requests[0], apiFormat), ['ask_user'], apiFormat);
}

{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([toolEvents('anthropic-messages', 'delete_everything', {})]);
  const run = { id: 'r-bad', model, read: false, worker: null };
  await assert.rejects(
    () => coordinate(run, { client, input: [{ role: 'user', content: 'do it' }], check() {} }, () => {}),
    /unexpected_action/,
  );
  assert.equal(client.requests.length, 1);
}

{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([
    toolEvents('anthropic-messages', 'read_attachment', { id: 'old-attachment' }),
    textEvents('anthropic-messages', 'done'),
  ]);
  let readCalls = 0;
  const run = { id: 'r-old', model, read: false, worker: null };
  const files = {
    attachments: {
      items: [{ id: 'new-attachment', name: 'a.txt', mime: 'text/plain', size: 2, path: '/attachments/new-attachment/a.txt' }],
      store: { read() { readCalls++; throw Error('should not read old attachment'); } },
    },
  };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: 'read' }], check() {}, files }, () => {});
  assert.deepEqual(segments, ['done']);
  assert.equal(readCalls, 0);
  const toolResult = client.requests[1].messages.at(-1);
  assert.match(JSON.stringify(toolResult), /attachment_not_found/);
}

console.log('PASS: P1 tool registry, role/condition lists, tool catalog, four protocols and tool result validation');
