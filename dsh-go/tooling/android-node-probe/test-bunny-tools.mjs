// SPDX-License-Identifier: AGPL-3.0-only
// P1 registry checks: one tool definition source drives role/condition lists,
// settings catalog and all four provider request serializations.
import assert from 'node:assert/strict';
import { createBunnyNotes } from '../../runtime/minimax-bot-host/bunny-notes.mjs';
import { DatabaseSync } from "node:sqlite";
import { webInput, webResult } from './bunny-web-tools.mjs';
import { createSchedules } from "../../runtime/minimax-bot-host/bunny-schedules.mjs";
import { prepareCron, commitCron } from "./bunny-cron-tools.mjs";
import { TOOL_REGISTRY, systemPromptFor, toolCatalog, toolsForRequest, payload, coordinate } from './bunny-actions.mjs';

const CRON_NAMES = ['cron_read','cron_create','cron_update','cron_delete','self_reminder'];
const FILE_NAMES = ['read','write','edit','grep','glob','web_search','web_fetch','mmx'];
const ALL_NAMES = [
  ...CRON_NAMES, 'remember', 'work_ledger', 'conversation_search', 'conversation_read',
  'bunny_task_space_list','bunny_task_space_get','bunny_task_space_create','bunny_task_space_update',
  'bunny_task_space_context_read','bunny_task_space_context_write','bunny_task_model_list','bunny_task_model_set',
  'send_to_user','media_description_search','assignment_replan','session_send','session_list','session_get','session_messages',
  'assignment_send','assignment_stop','assignment_cancel','assignment_claim_verdict','assignment_summary',
  'ask_user', 'assignment_create', 'run_code', ...FILE_NAMES, 'deliver_file', 'list_deliverables',
  'search_files', 'read_deliverable', 'edit_deliverable',
  'rename_deliverable', 'move_deliverable', 'rename_folder', 'move_folder',
  'delete_deliverable', 'delete_folder', 'list_attachments', 'read_attachment',
];
const DELIVERABLE_NAMES = [
  ...FILE_NAMES,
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
const assistantBase = [...CRON_NAMES, 'ask_user', 'run_code', ...DELIVERABLE_NAMES];
assert.deepEqual(names(toolsForRequest({ role: 'assistant' })), assistantBase);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasWorker: true })), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasWorker: true, hasAttachments: true })), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', greeting: true, hasWorker: true, hasAttachments: true })), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'assistant', hasAttachments: true })), [...assistantBase, ...ATTACHMENT_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'worker' })), ['run_code', ...DELIVERABLE_NAMES]);
assert.deepEqual(names(toolsForRequest({ role: 'worker', hasAttachments: true })), ['run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES]);
assert.ok(!names(toolsForRequest({ role: 'worker', hasAttachments: true })).includes('assignment_create'));
assert.ok(!names(toolsForRequest({ role: 'worker' })).includes('ask_user'));
const taskBase = ['ask_user', 'run_code', ...DELIVERABLE_NAMES];
assert.deepEqual(names(toolsForRequest({ role: 'task' })), taskBase);
assert.deepEqual(names(toolsForRequest({ role: 'task', hasAttachments: true })), [...taskBase, ...ATTACHMENT_NAMES]);
assert.ok(!names(toolsForRequest({ role: 'task', hasAttachments: true })).includes('assignment_create'));

// A dispatch must come from a real assignment_create result, never from prose.
{
  const backgroundTask = TOOL_REGISTRY.find(tool => tool.name === 'assignment_create');
  assert.match(backgroundTask.description,/sessionId/);
  assert.doesNotMatch(systemPromptFor('assistant'), /assignment_create/);
  assert.doesNotMatch(systemPromptFor('assistant'), /background_task/);
  assert.equal(TOOL_REGISTRY.filter(t=>t.name==='assignment_create').length,1);
  assert.ok(!systemPromptFor('task').includes('assignment_create'));
  assert.ok(!systemPromptFor('worker').includes('assignment_create'));
}

{
  const empty = toolCatalog({});
  assert.equal(empty.items.length, 29);
  const byName = Object.fromEntries(empty.items.map(item => [item.name, item]));
  assert.equal(byName.ask_user.availability.assistant.reason, 'assistant-model-required');
  assert.equal(byName.assignment_create.availability.assistant.reason, 'assistant-model-required');
  assert.equal(byName.deliver_file.availability.assistant.reason, 'assistant-model-required');
  const assistantOnly = toolCatalog({ assistantSelected: true });
  const partial = Object.fromEntries(assistantOnly.items.map(item => [item.name, item]));
  assert.equal(partial.ask_user.availability.assistant.exposed, true);
  assert.equal(partial.assignment_create.availability.assistant.exposed, false);
  assert.equal(partial.assignment_create.availability.assistant.reason, 'worker-model-required');
  assert.equal(partial.deliver_file.availability.assistant.exposed, true);
  assert.deepEqual(partial.deliver_file.requires.assistant, ['model']);
  assert.equal(partial.run_code.availability.assistant.exposed, true);
  assert.equal(partial.run_code.availability.worker.exposed, false);
  assert.equal(partial.run_code.availability.worker.reason, 'worker-model-required');
  assert.deepEqual(partial.run_code.roles, ['assistant', 'worker', 'task']);
  assert.deepEqual(partial.run_code.requires.assistant, ['model']);
  for (const code of ['reply_limit', 'tool_failed', 'unexpected_action', 'approval_required', 'tool_not_allowed', 'tool_limit']) {
    assert.ok(partial.run_code.errors.includes(code), 'run_code errors include ' + code);
  }
  assert.equal(partial.deliver_file.availability.worker.reason, 'worker-model-required');
  assert.equal(partial.list_attachments.availability.assistant.exposed, false);
  assert.equal(partial.list_attachments.availability.assistant.reason, 'current-attachment-required');
  assert.equal(partial.ask_user.availability.task.reason, 'worker-model-required');
  assert.deepEqual(partial.ask_user.requires.task, ['model']);
  assert.deepEqual(partial.deliver_file.requires.task, ['model', 'worker-model']);
  assert.equal(partial.search_files.availability.assistant.exposed, true);
  assert.equal(partial.search_files.risk, 'none');
  assert.equal(partial.read_deliverable.risk, 'none');
  assert.equal(partial.edit_deliverable.risk, 'sensitive');
  assert.equal(partial.edit_deliverable.availability.worker.reason, 'worker-model-required');
  const full = toolCatalog({ assistantSelected: true, workerSelected: true, hasAttachments: true });
  assert.equal(full.items.find(item => item.name === 'ask_user').availability.task.exposed, true);
  assert.equal(full.items.find(item => item.name === 'assignment_create').roles.includes('task'), false);
  for (const item of full.items) {
    for (const role of item.roles) assert.equal(item.availability[role].exposed, true, `${item.name}:${role}`);
  }
  const greeting = toolCatalog({ assistantSelected: true, workerSelected: true, hasAttachments: true, greeting: true });
  const greetingDeliver = Object.fromEntries(greeting.items.map(item => [item.name, item]));
  assert.equal(greetingDeliver.deliver_file.availability.assistant.reason, null);
  assert.equal(greetingDeliver.deliver_file.availability.worker.exposed, true);
  assert.equal(greetingDeliver.run_code.availability.assistant.reason, null);
  assert.equal(greetingDeliver.run_code.availability.worker.exposed, true);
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
  const unsupported = [];
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'additionalProperties') unsupported.push(key);
      walk(child);
    }
  };
  walk(tools);
  assert.deepEqual(unsupported, [], apiFormat + ' function schemas avoid unsupported keywords');
}

for (const apiFormat of formats) {
  const model = modelFor(apiFormat);
  const msgs = [{ role: 'user', content: 'hello' }];
  const base = payload(model, msgs, toolsForRequest({ role: 'assistant' }), null, 'assistant');
  assert.deepEqual(requestToolNames(base, apiFormat), assistantBase, apiFormat);
  assertPlainTools(base, apiFormat);

  const delegated = payload(model, msgs, toolsForRequest({ role: 'assistant', hasWorker: true, hasAttachments: true }), null, 'assistant');
  assert.deepEqual(requestToolNames(delegated, apiFormat), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(delegated, apiFormat);

  const greeting = payload(model, msgs, toolsForRequest({ role: 'assistant', greeting: true, hasWorker: true, hasAttachments: true }), null, 'assistant');
  assert.deepEqual(requestToolNames(greeting, apiFormat), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(greeting, apiFormat);

  const worker = payload(model, msgs, toolsForRequest({ role: 'worker', hasAttachments: true }), null, 'worker');
  assert.deepEqual(requestToolNames(worker, apiFormat), ['run_code', ...DELIVERABLE_NAMES, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(worker, apiFormat);

  const task = payload(model, msgs, toolsForRequest({ role: 'task', hasAttachments: true }), null, 'task', { system: 'TASK_SYSTEM_REMINDER' });
  assert.deepEqual(requestToolNames(task, apiFormat), [...taskBase, ...ATTACHMENT_NAMES], apiFormat);
  assertPlainTools(task, apiFormat);
  if (apiFormat === 'anthropic-messages') assert.equal(task.system, 'TASK_SYSTEM_REMINDER');
  else if (apiFormat === 'openai-completions') assert.equal(task.messages[0].content, 'TASK_SYSTEM_REMINDER');
  else if (apiFormat === 'openai-responses') assert.equal(task.instructions, 'TASK_SYSTEM_REMINDER');
  else assert.equal(task.systemInstruction.parts[0].text, 'TASK_SYSTEM_REMINDER');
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

function thinkingAndTextEvents(apiFormat, thinking, text) {
  if (apiFormat === 'anthropic-messages') {
    return [
      { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking } },
      { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'SECRET_SIGNATURE' } },
      ...textEvents(apiFormat, text),
    ];
  }
  if (apiFormat === 'openai-completions') {
    return [
      { choices: [{ delta: { reasoning_content: thinking } }] },
      ...textEvents(apiFormat, text),
    ];
  }
  if (apiFormat === 'openai-responses') {
    return [
      { type: 'response.reasoning_summary_text.delta', delta: thinking },
      { type: 'response.reasoning_text.delta', delta: 'RAW_HIDDEN_REASONING' },
      ...textEvents(apiFormat, text),
    ];
  }
  return [{ candidates: [{ content: { parts: [{ thought: true, text: thinking }, { text }] } }] }];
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
  assert.deepEqual(requestToolNames(greetingClient.requests[0], apiFormat), assistantBase, apiFormat);
}

for (const apiFormat of formats) {
  const model = modelFor(apiFormat);
  const client = scriptedClient([thinkingAndTextEvents(apiFormat, '先分析附件，再给出结果。', '结果如下')]);
  const seen = [];
  const run = { id: 'r-think-' + apiFormat, model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: '分析一下' }], check() {},
    onThinking(event) { seen.push(event); },
  }, () => {});
  assert.deepEqual(segments, ['结果如下'], apiFormat);
  assert.equal(seen.length, 1, apiFormat);
  assert.equal(seen[0].index, 1, apiFormat);
  assert.equal(seen[0].text, '先分析附件，再给出结果。', apiFormat);
  assert.equal(seen[0].truncated, false, apiFormat);
  const serialized = JSON.stringify(segments);
  assert.ok(!serialized.includes('RAW_HIDDEN_REASONING'));
  assert.ok(!serialized.includes('SECRET_SIGNATURE'));
  assert.ok(!serialized.includes('先分析附件'));
}

{
  const model = modelFor('openai-completions');
  const long = '思'.repeat(4100);
  const client = scriptedClient([thinkingAndTextEvents('openai-completions', long, '好')]);
  const seen = [];
  const run = { id: 'r-think-long', model, read: false, worker: null };
  await coordinate(run, {
    client, input: [{ role: 'user', content: '长思考' }], check() {},
    onThinking(event) { seen.push(event); },
  }, () => {});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].text.length, 4000);
  assert.equal(seen[0].truncated, true);
}

{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([
    [
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '第一步思考' } },
      ...toolEvents('anthropic-messages', 'read_attachment', { id: 'missing' }),
    ],
    [
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '第二步思考' } },
      ...textEvents('anthropic-messages', '完成'),
    ],
  ]);
  const seen = [];
  const run = { id: 'r-think-steps', model, read: false, worker: null };
  const files = { attachments: { items: [{ id: 'missing', name: 'a.txt', mime: 'text/plain', size: 1, path: '/attachments/missing/a.txt' }], store: { read() { throw Error('no'); } } } };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: '分两步' }], check() {}, files,
    onThinking(event) { seen.push(event); },
  }, () => {});
  assert.deepEqual(segments, ['完成']);
  assert.deepEqual(seen, [
    { index: 1, text: '第一步思考', truncated: false },
    { index: 2, text: '第二步思考', truncated: false },
  ]);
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

{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([
    toolEvents('anthropic-messages', 'assignment_create', { prompt: 'Write a report' }),
    textEvents('anthropic-messages', 'Started the task.'),
  ]);
  const calls = [];
  const run = { id: 'r-task-dispatch', model, read: false, worker: { providerId: 'p', modelId: 'w', apiFormat: 'anthropic-messages' } };
  const segments = await coordinate(run, {
    client,
    input: [{ role: 'user', content: 'Please write a report' }],
    check() {},
    async createTask(args) {
      calls.push(args);
      return { status: 'accepted', sessionId: 'mvs_task1', title: 'Write a report' };
    },
  }, () => {});
  assert.deepEqual(segments, ['后台任务已登记：[查看任务](#bunny/task/mvs_task1)']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, 'Write a report');
  assert.equal(calls[0].callId, 'tool_1');
  assert.equal(calls[0].latestUserText, 'Please write a report');
  assert.equal(calls[0].run, run);
  assert.equal(calls[0].run.worker.providerId, 'p');
  assert.equal(client.requests.length, 2);
  assert.deepEqual(requestToolNames(client.requests[0], 'anthropic-messages'), [...CRON_NAMES, 'ask_user', 'assignment_create', 'run_code', ...DELIVERABLE_NAMES]);
  const dispatched = JSON.parse(client.requests[1].messages.at(-1).content[0].content);
  assert.deepEqual(dispatched, { ok: true, taskId: 'mvs_task1', sessionId:'mvs_task1', url:'#bunny/task/mvs_task1', title: 'Write a report', status: 'queued' });
}
{
  const model = modelFor('openai-completions');
  const client = scriptedClient([
    toolEvents('openai-completions', 'assignment_create', { prompt: 'Do work' }),
    textEvents('openai-completions', 'Task could not start.'),
  ]);
  const run = { id: 'r-task-fail', model, read: false, worker: { providerId: 'p', modelId: 'w', apiFormat: 'openai-completions' } };
  const segments = await coordinate(run, {
    client,
    input: [{ role: 'user', content: 'Do work' }],
    check() {},
    async createTask() { throw Error('bunny_model_unavailable'); },
  }, () => {});
  assert.equal(segments[0], 'Task could not start.'); assert.match(segments[1], /未取得/);
  const failed = JSON.parse(client.requests[1].messages.at(-1).content);
  assert.deepEqual(failed, { ok: false, error: 'bunny_model_unavailable' });
}
{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([textEvents('anthropic-messages', 'task done')]);
  const run = { id: 'r-task-role', model, read: false, worker: null, role: 'task', system: 'TASK_REMINDER_SYSTEM' };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: 'task brief' }], check() {} }, () => {});
  assert.deepEqual(segments, ['task done']);
  const request = client.requests[0];
  assert.ok(request.system.startsWith('TASK_REMINDER_SYSTEM'));
  assert.deepEqual(requestToolNames(request, 'anthropic-messages'), ['ask_user', 'run_code', ...DELIVERABLE_NAMES, 'todowrite']);
}
{
  const model = modelFor('anthropic-messages');
  const worker = { providerId: 'p', modelId: 'w', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000, maxTokens: 1000 };
  const client = scriptedClient([
    toolEvents('anthropic-messages', 'background_task', { prompt: 'Legacy work' }),
    textEvents('anthropic-messages', 'Worker result'),
  ]);
  const run = { id: 'r-legacy', model, read: false, worker };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: 'work' }], check() {} }, () => {});
  assert.deepEqual(segments, ['Worker result']);
  assert.deepEqual(requestToolNames(client.requests[1], 'anthropic-messages'), ['run_code', ...DELIVERABLE_NAMES]);
}

{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([textEvents('anthropic-messages', 'continued')]);
  const outcomes = [];
  const run = { id: 'r-perm-failed', model, read: false, worker: null, permissionMode: 'default',
    permission: { requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', action: 'delete_deliverable',
      params: { id: 'missing' }, digest: 'a'.repeat(64), targetVersion: null, allow: true } };
  const segments = await coordinate(run, { client, input: [{ role: 'user', content: 'continue' }], check() {},
    onPermissionOutcome(requestId, outcome, result) { outcomes.push({ requestId, outcome, result }); },
  }, () => {});
  assert.deepEqual(segments, ['continued']);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, 'failed');
  assert.equal(run.permissionResultOutcome, 'failed');
  assert.equal(run.permissionOutcome.outcome, 'failed');
}

{
  const model = modelFor('anthropic-messages');
  let fileSeq = 0;
  const store = {
    deliver({ name, content, folder }) {
      fileSeq += 1;
      return { id: 'file-' + fileSeq, name, folder: folder ?? '', size: Buffer.byteLength(content), created: true };
    },
  };
  const client = scriptedClient([
    [...textEvents('anthropic-messages', 'First file'), ...toolEvents('anthropic-messages', 'deliver_file', { name: 'a.txt', content: 'one', description: 'Save the first file' }, 'same-provider-id')],
    toolEvents('anthropic-messages', 'deliver_file', { name: 'b.txt', content: 'two' }, 'same-provider-id'),
    textEvents('anthropic-messages', 'done'),
  ]);
  const observed = [];
  const ordered = [];
  assert.ok(toolsForRequest({ role: 'task' }).every(t => t.parameters.properties.description.type === 'string'));
  assert.ok(!toolsForRequest({ role: 'assistant' }).find(t => t.name === 'deliver_file').parameters.properties.description);
  const run = { id: 'r-task-tools', model, read: false, worker: null, role: 'task', system: 'TASK' };
  const segments = await coordinate(run, {
    client,
    input: [{ role: 'user', content: 'write two files' }],
    check() {},
    files: { store },
    onStepText: (text, index) => ordered.push([text, index]),
    onToolCall: event => { ordered.push(event.phase); observed.push(event); },
  }, () => {});
  assert.deepEqual(segments, ['First file', 'done']);
  assert.deepEqual(ordered.slice(0, 2), [['First file', 0], 'started']);
  assert.equal(observed[0].description, 'Save the first file');
  assert.deepEqual(observed[0].args, { name: 'a.txt', content: 'one' });
  assert.equal(observed[2].description, undefined);
  assert.deepEqual(observed.map(event => [event.phase, event.sequence, event.name, event.status]), [
    ['started', 1, 'deliver_file', undefined],
    ['finished', 1, 'deliver_file', 'completed'],
    ['started', 2, 'deliver_file', undefined],
    ['finished', 2, 'deliver_file', 'completed'],
  ]);
  assert.equal(observed[0].args.name, 'a.txt');
  assert.equal(observed[2].args.name, 'b.txt');
  assert.equal(JSON.parse(observed[1].result).id, 'file-1');
  assert.equal(JSON.parse(observed[3].result).id, 'file-2');
  assert.notEqual(observed[0].sequence, observed[2].sequence);
}
{
  const model = modelFor('anthropic-messages');
  const askClient = scriptedClient([toolEvents('anthropic-messages', 'ask_user', {
    steps: [{ question: '选哪个？', selectionMode: 'single', options: [{ label: '甲' }] }],
  })]);
  const askEvents = [];
  const askRun = { id: 'r-task-ask', model, read: false, worker: null, role: 'task' };
  await coordinate(askRun, {
    client: askClient,
    input: [{ role: 'user', content: 'choose' }],
    check() {},
    files: { store: {} },
    onToolCall: event => askEvents.push(event),
  }, () => {});
  assert.ok(askRun.ask?.steps?.length);
  assert.deepEqual(askEvents.map(event => [event.phase, event.status]), [
    ['started', undefined],
    ['finished', 'awaiting_user'],
  ]);

  const gateClient = scriptedClient([toolEvents('anthropic-messages', 'deliver_file', { name: 'report.md', content: 'new' })]);
  const gateEvents = [];
  const gateRun = {
    id: 'r-task-gate', model, read: false, worker: null, role: 'task', permissionMode: 'default',
    source: { kind: 'task', sessionId: 'task-a' },
  };
  const gateFiles = {
    store: {
      targetState: ({ name, folder }) => ({
        name, folder: folder ?? '', exists: true, id: 'file-old', version: 'b'.repeat(64), target: name,
      }),
      deliver() { throw Error('should_not_execute'); },
    },
  };
  await coordinate(gateRun, {
    client: gateClient,
    input: [{ role: 'user', content: 'overwrite' }],
    check() {},
    files: gateFiles,
    onToolCall: event => gateEvents.push(event),
  }, () => {});
  assert.ok(gateRun.ask?.permission?.requestId);
  assert.deepEqual(gateEvents.map(event => [event.phase, event.status]), [
    ['started', undefined],
    ['finished', 'awaiting_approval'],
  ]);
  assert.equal(gateEvents[1].permissionRequestId, gateRun.ask.permission.requestId);

  const denyClient = scriptedClient([textEvents('anthropic-messages', 'denied')]);
  const denyEvents = [];
  const denyRun = {
    id: 'r-task-deny', model, read: false, worker: null, role: 'task', permissionMode: 'default',
    permission: {
      requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      action: 'delete_deliverable', params: { id: 'file-1' },
      digest: 'a'.repeat(64), targetVersion: null, allow: false,
    },
    source: { kind: 'task', sessionId: 'task-a' },
  };
  const deniedSegments = await coordinate(denyRun, {
    client: denyClient,
    input: [{ role: 'user', content: '拒绝该操作，请不要再执行它。' }],
    check() {},
    files: { store: {} },
    onToolCall: event => denyEvents.push(event),
  }, () => {});
  assert.deepEqual(deniedSegments, ['denied']);
  assert.deepEqual(denyEvents.map(event => [event.phase, event.status, event.permissionRequestId]), [
    ['started', undefined, 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'],
    ['finished', 'denied', 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'],
  ]);

  const failClient = scriptedClient([
    toolEvents('anthropic-messages', 'deliver_file', { name: 'x.txt', content: 'x' }),
    textEvents('anthropic-messages', 'failed'),
  ]);
  const failEvents = [];
  await coordinate({ id: 'r-task-fail', model, read: false, worker: null, role: 'task' }, {
    client: failClient,
    input: [{ role: 'user', content: 'x' }],
    check() {},
    files: {},
    onToolCall: event => failEvents.push(event),
  }, () => {});
  assert.equal(failEvents[1].status, 'failed');
  assert.match(failEvents[1].result, /deliverables_unavailable/);
}

{
  // Parallel tool_use blocks in one Anthropic step (indexed argument deltas)
  // run in order; every call gets its own assistant tool_use and tool_result.
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([
    [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Checking both.' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' One moment.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'a1', name: 'list_deliverables', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"sal' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'es"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'a2', name: 'list_deliverables', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":"report"}' } },
      { type: 'content_block_stop', index: 2 },
    ],
    textEvents('anthropic-messages', 'all done'),
  ]);
  const queries = [];
  const store = { list({ query }) { queries.push(query); return { folders: [], files: [] }; } };
  const run = { id: 'r-parallel-anthropic', model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: 'check both' }], check() {}, files: { store },
  }, () => {});
  assert.deepEqual(segments, ['Checking both. One moment.', 'all done']);
  assert.deepEqual(queries, ['sales', 'report']);
  const req = client.requests[1].messages;
  assert.deepEqual(req.map(message => [message.role, Array.isArray(message.content)
    ? message.content.map(block => block.type) : 'text']), [
    ['user', 'text'],
    ['assistant', ['text', 'tool_use']],
    ['user', ['tool_result']],
    ['assistant', ['tool_use']],
    ['user', ['tool_result']],
  ]);
  assert.deepEqual(req[1].content[0], { type: 'text', text: 'Checking both. One moment.' });
  assert.deepEqual(req[1].content[1], { type: 'tool_use', id: 'a1', name: 'list_deliverables', input: { query: 'sales' } });
  assert.equal(req[2].content[0].tool_use_id, 'a1');
  assert.deepEqual(req[3].content[0], { type: 'tool_use', id: 'a2', name: 'list_deliverables', input: { query: 'report' } });
  assert.equal(req[4].content[0].tool_use_id, 'a2');
}

{
  // OpenAI-compatible streams interleave partial arguments by tool_calls index.
  const model = modelFor('openai-completions');
  const client = scriptedClient([
    [
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'c1', function: { name: 'list_deliverables', arguments: '{"query":' } },
        { index: 1, id: 'c2', function: { name: 'list_deliverables', arguments: '{"query":' } },
      ] } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 0, function: { arguments: '"sales"}' } },
        { index: 1, function: { arguments: '"report"}' } },
      ] } }] },
    ],
    textEvents('openai-completions', 'ok'),
  ]);
  const queries = [];
  const store = { list({ query }) { queries.push(query); return { folders: [], files: [] }; } };
  const run = { id: 'r-parallel-openai', model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: 'check both' }], check() {}, files: { store },
  }, () => {});
  assert.deepEqual(segments, ['ok']);
  assert.deepEqual(queries, ['sales', 'report']);
  const messages = client.requests[1].messages;
  const firstCall = messages.find(message => message.tool_calls);
  assert.deepEqual(firstCall.tool_calls.map(call => [call.id, call.function.name, JSON.parse(call.function.arguments).query]),
    [['c1', 'list_deliverables', 'sales']]);
  const toolMessages = messages.filter(message => message.role === 'tool');
  assert.deepEqual(toolMessages.map(message => [message.tool_call_id, JSON.parse(message.content).ok]),
    [['c1', true], ['c2', true]]);
}

{
  // A parallel ask_user pauses at that call: earlier calls ran, later calls never run.
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([
    [
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'q1', name: 'list_deliverables', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"before"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'q2', name: 'ask_user', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({
        steps: [{ question: 'Choose', selectionMode: 'single', options: [{ label: 'A' }] }],
      }) } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'q3', name: 'list_deliverables', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":"after"}' } },
      { type: 'content_block_stop', index: 2 },
    ],
  ]);
  const queries = [];
  const store = { list({ query }) { queries.push(query); return { folders: [], files: [] }; } };
  const run = { id: 'r-parallel-ask', model, read: false, worker: null };
  const segments = await coordinate(run, {
    client, input: [{ role: 'user', content: 'choose and check' }], check() {}, files: { store },
  }, () => {});
  assert.deepEqual(queries, ['before']);
  assert.equal(run.ask.steps[0].question, 'Choose');
  assert.deepEqual(segments, ['Choose']);
  assert.equal(client.requests.length, 1);
}


{
  const model = modelFor('anthropic-messages');
  const client = scriptedClient([textEvents(model.apiFormat, 'read')]);
  const run = { id: 'task-media', role: 'task', model,
    quote: { role: 'assistant', text: 'earlier answer' },
    file: { kind: 'image', name: 'test.png', mime: 'image/png', data: 'YWJj' } };
  await coordinate(run, {
    client, input: [{ role: 'user', content: 'inspect this' }], check() {},
  }, () => {});
  const blocks = client.requests[0].messages.at(-1).content;
  assert.ok(blocks.some(item => item.type === 'image' && item.source.data === 'YWJj'));
  assert.ok(blocks.some(item => item.type === 'text' && item.text.includes('earlier answer')));
}

// Proposals use normalized, frozen times. No tool call alone can publish a job.
{
  const now = Date.UTC(2026,0,1);
  const db = new DatabaseSync(':memory:');
  const schedules = createSchedules({db,now:()=>now});
  const {createLocalMavisCronAdapter,parseOnceRunAtMs}=await import('../bunny-plugins/mobile.generated.mjs');
  Object.assign(schedules,{createLocalMavisCronAdapter,parseOnceRunAtMs});
  const proposal = (name, params, hasWorker = false) =>
    prepareCron(schedules,name,params,{timezone:'Asia/Shanghai',now,hasWorker});
  const base = {kind:'reminder',cron_name:'Mail',prompt:'Check mail',after:'10m'};
  const {body,question} = proposal('cron_create',base);
  assert.equal(body.runAtMs,now+600000);
  assert.match(question,/08:10/);
  assert.equal(proposal('cron_create',{...base,kind:'task'},true).question.includes('费用'),true);
  assert.throws(()=>proposal('cron_create',{...base,kind:'task'}),/bunny_model_unavailable/);
  for (const patch of [{after:'0m'},{schedule:'0 8 * * *'},{timezone:'??'},{session:{mode:'sessionId'}},
      {enabled:true},{requestId:'external'},{op:'delete'}]) {
    assert.throws(()=>proposal('cron_create',{...base,...patch}),/invalid_schedule/);
  }
  const {after,...once} = base;
  assert.throws(()=>proposal('cron_create',{...once,at:'2026-02-30T10:00+08:00'}),/invalid_schedule/);
  assert.throws(()=>proposal('cron_create',{...once,schedule:'*/5 * * * *'}),/invalid_schedule/);
  assert.equal(proposal('cron_create',{...once,at:'2026-01-01T10:00+08:00'}).body.runAtMs,now+7200000);
  assert.deepEqual((await proposal('cron_read',{view:'list'}).result).response.tasks,[]);
  const decision = {action:'cron_create',params:body,requestId:'perm_once',targetVersion:null,allow:true};
  const created = await commitCron(schedules,decision);
  const {cron_id} = created;
  assert.equal(created.command,'cron once');
  assert.equal(created.response.runAtMs,now+600000);
  assert.equal(created.response.cronName,'Mail');
  assert.equal(created.response.agentName,'bunny');
  assert.deepEqual(created.response.task,(await proposal('cron_read',{view:'detail',cron_id}).result).response.task);
  assert.equal((await commitCron(schedules,decision)).cron_id,cron_id);
  const broken={...schedules,createLocalMavisCronAdapter(){throw Error('offline')}};
  assert.deepEqual(await commitCron(broken,decision),{ok:true,cron_id,status:'ready'});
  assert.equal((await proposal('cron_read',{view:'detail',cron_id}).result).response.task.prompt,base.prompt);
  const modify = enabled => {
    const {body} = proposal('cron_update',{cron_id,enabled});
    return commitCron(schedules,{action:'cron_update',params:body,allow:true,
      targetVersion:String(body.version),requestId:'perm_update'});
  };
  const paused=await modify(false);
  assert.equal(paused.command,'cron update');
  assert.equal(paused.response.task.enabled,false);
  assert.equal(paused.status,'paused');
  assert.equal((await modify(true)).status,'ready');
  const model = modelFor('anthropic-messages');
  for (const permissionMode of ['default','auto','bypassPermissions']) {
    const run = {model,permissionMode,timezone:'Asia/Shanghai',source:{kind:'main',sessionId:'root'}};
    const ctx = {schedules,check(){},input:[{role:'user',content:'Delete this schedule'}]};
    await coordinate(run,{...ctx,client:scriptedClient([toolEvents(model.apiFormat,'cron_delete',{cron_id})])},()=>{});
    assert.equal(run.ask.permission.targetVersion,'3');
    assert.equal(run.ask.permission.risk,'high');
    await coordinate({...run,permission:{...run.ask.permission,allow:false}},
      {...ctx,client:scriptedClient([textEvents(model.apiFormat,'Cancelled')])},()=>{});
    assert.equal(schedules.handle({op:'list'}).items.length,1);
  }
  const deletion=proposal('cron_delete',{cron_id});
  const deleted=await commitCron(schedules,{action:'cron_delete',params:deletion.body,
    requestId:'delete',targetVersion:String(deletion.body.version),allow:true});
  assert.equal(deleted.command,'cron delete');
  assert.deepEqual(deleted.response,{success:true});
  const daily=proposal('cron_create',{...once,schedule:'0 8 * * *',enabled:false});
  const recurring=await commitCron(schedules,{...decision,params:daily.body,requestId:'daily'});
  assert.equal(recurring.command,'cron create');
  assert.equal(recurring.response.task.status,'paused');
  await schedules.close();
  db.close();
}
console.log('PASS: tool registry, four protocols, cron proposals, time validation and refusal in all modes');

for (const params of [{url:'http://example.org'}, {url:'https://user@example.org'},
  {url:'https://example.org',headers:{}}, {url:'https://example.org',method:'POST'},
  {url:'https://127.0.0.1'}, {url:'https://example.org/'+'a'.repeat(451)}]) {
  assert.equal(webInput('web_fetch',params),null);
}
for (const params of [{query:'x',count:11},{query:'x',freshness:'day'},{query:'x',search_type:'news'},
    {query:'x',apiKey:'ignored'},{query:'  '}]) assert.equal(webInput('web_search',params),null);
for (const role of ['assistant','task']) {
  const model = modelFor('anthropic-messages');
  for (const [name,params] of [['web_search',{query:'public search'}],['web_fetch',{url:'https://example.org/page'}]]) {
    const run = {role,model,permissionMode:'auto',source:{kind:role==='task'?'task':'main',sessionId:'s'}};
    const ctx = {check(){},input:[{role:'user',content:'Look it up'}]};
    await coordinate(run,{...ctx,client:scriptedClient([toolEvents(model.apiFormat,name,params)])},()=>{});
    assert.equal(run.ask.permission.risk,'high');
    assert.ok(run.ask.steps[0].question.includes(params.url ?? params.query));
    const denied = scriptedClient([textEvents(model.apiFormat,'Denied')]);
    await coordinate({...run,permission:{...run.ask.permission,allow:false}},{...ctx,client:denied},()=>{});
    assert.equal(denied.requests.length,1);
    assert.ok(denied.requests[0].messages);
  }
  const client = {async stream({onEvent,web}) {
    assert.deepEqual(web,{query:'public search'});
    onEvent({web:{untrusted:true,source:'https://example.org/',organic:[{title:'First'},{title:'Second'}]}});
  }};
  const output = JSON.parse(await webResult(client,model,null,'web_search',{query:'public search',count:1}));
  assert.deepEqual(output.organic,[{title:'First'}]);
  assert.equal(output.untrusted,true);
  const failure = await webResult({stream(){throw Error('private diagnostic');}},model,null,'web_fetch',{url:'https://example.org'});
  assert.deepEqual(JSON.parse(failure),{ok:false,error:'web_unavailable'});
}

import { mmxValue, mmxQuestion, runMmx } from './bunny-mmx.mjs';
for (const params of [{command:'vision describe',path:'/secret'}, {command:'speech transcribe',url:'https://example.org'},
    {command:'image generate',prompt:'a'.repeat(401)}, {command:'auth login'}, {command:'speech synthesize',text:''}]) {
  assert.equal(mmxValue(params),null);
}
for (const role of ['assistant','task']) {
  const model = modelFor('anthropic-messages');
  for (const params of [{command:'vision describe'}, {command:'speech transcribe'},
      {command:'image generate',prompt:'red tree'}, {command:'video generate',prompt:'snow'},
      {command:'speech synthesize',text:'Hello'}]) {
    const run = {role,model,permissionMode:'bypassPermissions',source:{kind:role==='task'?'task':'main',sessionId:'s'}};
    await coordinate(run,{check(){},input:[{role:'user',content:'Use MMX'}],
      client:scriptedClient([toolEvents(model.apiFormat,'mmx',params)])},()=>{});
    assert.equal(run.ask.permission.risk,'high');
    assert.equal(run.ask.steps[0].question,mmxQuestion(params));
    let calls = 0;
    const client = {stream({web,onEvent}) {
      calls++;
      assert.deepEqual(web,{mmx:params.command,value:mmxValue(params),approval:run.ask.permission.requestId});
      onEvent({web:{command:params.command,text:'hello',status:'submitted',task_id:'123',
        file:'mmx-00000000-0000-0000-0000-000000000000.png',private:'not for model'}});
    }};
    const permission = {...run.ask.permission,params};
    await runMmx(client,model,null,{...permission,allow:false});
    assert.equal(calls,0);
    const result = JSON.parse(await runMmx(client,model,null,{...permission,allow:true}));
    assert.equal(calls,1);
    assert.equal(result.ok,true);
    assert.equal(result.private,undefined);
    if (result.text) assert.equal(result.untrusted,true);
  }
}

for (const apiFormat of formats) {
  const db = new DatabaseSync(':memory:');
  const notes = createBunnyNotes({db});
  const model = modelFor(apiFormat);
  const source = {kind:'main',sessionId:'root',userMessageId:'original'};
  const run = {source,model,permissionMode:'bypassPermissions'};
  async function turn(current, events) {
    const client = scriptedClient([events]);
    await coordinate(current,{notes,client,input:[{role:'user',content:'Remember the preference'}],check(){}},()=>{});
    return client.requests[0];
  }
  const text = textEvents(apiFormat,'ok');
  const initial = requestToolNames(await turn(run,text),apiFormat);
  assert.ok(initial.includes('work_ledger') && !initial.includes('remember'));
  notes.handle({op:'toggle',version:0,enabled:true});
  const args = {op:'save',key:'format',text:'uniquePreference123'};
  await turn(run,toolEvents(apiFormat,'remember',args));
  assert.equal(run.ask.permission.risk,'high');
  assert.match(run.ask.steps[0].question,/uniquePreference123/);
  assert.equal(notes.handle({op:'list'}).items.length,0);
  const request = await turn({...run,permission:{...run.ask.permission,allow:true}},textEvents(apiFormat,'ok'));
  assert.match(JSON.stringify(request),/uniquePreference123/);
  // Enabling B4 must not hide MMX, bypass its approval or leak notes into its arguments.
  const media = {source,model,permissionMode:'bypassPermissions'};
  const mediaArgs = {command:'vision describe',prompt:'Identify this flower'};
  const combined = requestToolNames(await turn(media,toolEvents(apiFormat,'mmx',mediaArgs)),apiFormat);
  for (const name of ['mmx','remember','work_ledger']) assert.ok(combined.includes(name));
  assert.equal(media.ask.permission.risk,'high');
  assert.equal(media.ask.steps[0].question,mmxQuestion(mediaArgs));
  assert.deepEqual(media.ask.permission.params,mediaArgs);
  const task = await turn({model,role:'task'},textEvents(apiFormat,'ok'));
  assert.doesNotMatch(JSON.stringify(task),/uniquePreference123|work_ledger|remember"/);
  notes.handle({op:'toggle',version:2,enabled:false});
  const off = await turn({source,model},textEvents(apiFormat,'ok'));
  assert.doesNotMatch(JSON.stringify(off),/uniquePreference123/);
  const ledger = {source,model,permissionMode:'auto'};
  await turn(ledger,toolEvents(apiFormat,'work_ledger',{...args,kind:'question'}));
  await turn({...ledger,permission:{...ledger.ask.permission,allow:false}},textEvents(apiFormat,'ok'));
  assert.equal(notes.context().system,'');
  db.close();
}
console.log('PASS: opt-in preference, approved main-only context and declined ledger across four protocols');

for (const apiFormat of formats) {
  const model=modelFor(apiFormat);
  const input=[{role:'user',content:'What was the earlier agreement?'}];
  const calls=[];
  const recall={async invoke(name,args,zone,id) {
    calls.push([name,args,zone,id]);
    return name==='conversation_search' ? {items:[{message_id:'hit'}]} : {item:{message_id:'hit',text:'prior agreement'}};
  }};
  const client=scriptedClient([
    toolEvents(apiFormat,'conversation_search',{query:'agreement'}),
    toolEvents(apiFormat,'conversation_read',{message_id:'hit'}),
    textEvents(apiFormat,'prior agreement [1]'),
  ]);
  const run={model,timezone:'Asia/Shanghai',userId:'current'};
  await coordinate(run,{client,recall,input,check(){}},()=>{});
  assert.deepEqual(calls,[['conversation_search',{query:'agreement'},'Asia/Shanghai','current'],
    ['conversation_read',{message_id:'hit'},'Asia/Shanghai','current']]);
  assert.deepEqual(run.historySources,['hit']);
  assert.match(JSON.stringify(client.requests[2]),/source_number/);
  for(const role of ['worker','task']) {
    assert.ok(!toolsForRequest({role,recall}).some(t=>t.name.startsWith('conversation_')));
  }
  const wrong=scriptedClient([toolEvents(apiFormat,'conversation_search',{query:'test'})]);
  await assert.rejects(coordinate({role:'task',model},{client:wrong,recall,input,check(){}},()=>{}),/unexpected_action/);
  assert.equal(calls.length,2);
}
console.log('PASS: main-only conversation search, read and citation IDs across four protocols');

import { createChief, chiefTools } from './bunny-chief.mjs';
import { validatePermissionCard } from './bunny-permissions.mjs';
for (const apiFormat of formats) {
  const model=modelFor(apiFormat);
  const task={sessionId:'job',title:'Collect',state:'running',interruptVersion:'r1'};
  const sent=[];
  const chief=createChief({tasks:{
    listTasks:async()=>[task,{...task,sessionId:'foreign'}],getTask:async()=>task,
    append:async a=>sent.push(a),
  },inScope:id=>id==='job',check(){},review:async()=>null});
  const run={model,worker:model,id:'main',source:{sessionId:'root',kind:'main'}};
  for (const name of ['assignment_create','background_task','bunny_task_space_create']) {
    const denied=scriptedClient([toolEvents(apiFormat,name,{prompt:'Research'})]);
    let created=0;
    const reply=await coordinate({...run,directOnly:true},{
      client:denied,chief,check(){},input:[{role:'user',content:'不要派发任务'}],
      async createTask(){created++;},
    },()=>{});
    assert.equal(created,0);
    assert.equal(requestToolNames(denied.requests[0],apiFormat).includes(name),false);
    assert.deepEqual(reply,['这条消息无需派发任务。']);
  }
  const input=()=>[{role:'user',content:'Please check my task and follow up'}];
  const criterion={text:'Cite evidence',check:{kind:'contains',file:'report.txt',all:['source']}};
  const official={title:'Research prices',content:'Research',done_when:[criterion],
    user_words:input()[0].content,request_id:'same',worktree:false,attachments:[]};
  const cases=[official,official,{...official,content:'changed'},{...official,request_id:'r2',user_words:'fake'},
    {...official,request_id:'r3',attachments:['/private']},{...official,prompt:'ambiguous'}];
  const scripts=scriptedClient([...cases.map((args,i)=>toolEvents(apiFormat,'assignment_create',args,'req'+i)),
    textEvents(apiFormat,'OK')]);
  const dispatched=[];
  await coordinate({...run},{client:scripts,input:input(),chief,check(){},
    async createTask(args){dispatched.push(args);return {status:'accepted',sessionId:'job'};}},()=>{});
  assert.equal(dispatched.length,1);
  assert.equal(dispatched[0].title,official.title);
  assert.equal(dispatched[0].prompt,official.content);
  assert.deepEqual(dispatched[0].doneWhen,[criterion]);
  assert.equal(dispatched[0].latestUserText,official.user_words);
  assert.match(JSON.stringify(scripts.requests.at(-1)),/bunny_task_invalid/);
  const client=scriptedClient([
    toolEvents(apiFormat,'assignment_create',{prompt:'Research'}),
    toolEvents(apiFormat,'session_list',{},'tool_2'),
    toolEvents(apiFormat,'session_get',{sessionId:'job'},'tool_3'),
    toolEvents(apiFormat,'assignment_send',{sessionId:'job',text:'Add sources'},'tool_4'),
  ]);
  let creates=0;
  await coordinate(run,{client,input:input(),chief,check(){},
    async createTask(){creates++;return {status:'accepted',sessionId:'job'};}},()=>{});
  assert.equal(creates,1);
  assert.doesNotMatch(JSON.stringify(client.requests),/foreign/);
  for (const {name} of chiefTools) {
    assert.ok(requestToolNames(client.requests[0],apiFormat).includes(name));
    assert.ok(!toolsForRequest({role:'task',chief,hasWorker:true}).some(t=>t.name===name));
  }
  const grant=validatePermissionCard(run.ask.permission);
  assert.equal(grant.targetVersion,'r1');
  assert.equal(sent.length,0);
  for (const allow of [false,true]) {
    await coordinate({model,permission:{...grant,allow}},{client:scriptedClient([textEvents(apiFormat,'OK')]),
      input:input(),chief,check(){}},()=>{});
    assert.equal(sent.length,Number(allow));
  }
  assert.equal(sent[0].expectedVersion,'r1');
  task.interruptVersion='r2';
  assert.equal((await chief.invoke(grant.action,grant.params,{...grant,allow:true})).error,'version_conflict');
  assert.equal((await chief.invoke('session_get',{sessionId:'foreign'})).ok,false);
  assert.equal((await chief.invoke('assignment_cancel',{sessionId:'job',version:'r2'})).ok,false);
}
console.log('PASS: Chief tool dispatch, scoping, one-time approval handoff and stale version across four protocols');

for (const apiFormat of formats) {
  const run={model:modelFor(apiFormat)};
  const sent=[];
  const client=scriptedClient([
    toolEvents(apiFormat,'send_to_user',{content:['Starting','Checking now']}),
    toolEvents(apiFormat,'send_to_user',{content:['Result','Conclusion'],end_turn:true},'tool_2'),
  ]);
  const answer=await coordinate(run,{client,input:[{role:'user',content:'Investigate the plan'}],
    check(){},chief:{},publish:async parts=>{assert.equal(client.requests.length,1);sent.push(...parts);}},()=>{});
  assert.deepEqual(sent,['Starting','Checking now']);
  assert.deepEqual(answer,['Result','Conclusion']);
  assert.equal(client.requests.length,2);
  assert.equal(run.ask,undefined);
}
console.log('PASS: staged send_to_user and immediate end_turn across four protocols');

{
  const model=modelFor('anthropic-messages');
  const db=new DatabaseSync(':memory:');
  const schedules=createSchedules({db,followup:{
    plan:()=>({session:'root',space:null,model:['p','m'],url:'https://ci.example.org/build'}),
    valid:()=>true,
  }});
  for(const mode of ['default','auto','bypassPermissions']){
    const run={model,permissionMode:mode,timezone:'UTC',source:{kind:'main',sessionId:'root',userMessageId:'origin'}};
    const ctx={schedules,check(){},input:[{role:'user',content:'Check CI'}]};
    await coordinate(run,{...ctx,client:scriptedClient([toolEvents(model.apiFormat,'self_reminder',
      {action:'set',delay_seconds:600,prompt:'Check CI'})])},()=>{});
    const card=run.ask.permission;
    assert.equal(card.risk,'high');
    assert.match(run.ask.steps[0].question,/GET https:\/\/ci.example.org\/build/);
    assert.equal(schedules.handle({op:'list'}).items.length,0);
    await coordinate({...run,permission:{...card,allow:mode==='bypassPermissions'}},
      {...ctx,client:scriptedClient([textEvents(model.apiFormat,'ok')])},()=>{});
    assert.equal(schedules.handle({op:'list'}).items.length,mode==='bypassPermissions'?1:0);
  }
  await schedules.close();db.close();
  console.log('PASS: self_reminder requires a high-risk card including the exact GET in all three modes');
}

// Exercise the actual approval, scheduler and delivery database, including a
// new delivery between pages. No model or notification service is needed.
{
  const db=new DatabaseSync(':memory:');
  let now=Date.UTC(2026,0,1);
  let calls=0;
  const schedules=createSchedules({db,now:()=>now,dispatch:async()=>({sessionId:'worker-'+(++calls)})});
  const plan=(name,args)=>prepareCron(schedules,name,args,{now,timezone:'UTC',hasWorker:true});
  const approve=(action,{body},requestId)=>commitCron(schedules,{action,allow:true,params:body,requestId,
    targetVersion:body.version===undefined?null:String(body.version)});
  const create=schedule=>plan('cron_create',{cron_name:'Report',kind:'task',prompt:'private evidence',schedule});
  for(const expr of ['5 9 1 * 2','5 9 32 * *','5 9 0 * *','0 0 * * 8','0 0 * 1 *','0 0 * * 2-4'])
    assert.throws(()=>create(expr),/invalid_schedule/);
  const sunday=create('5 9 * * 0');
  assert.match(sunday.question,/每周 日 09:05/);
  assert.equal(schedules.handle({op:'list'}).items.length,0);
  const {cron_id}=approve('cron_create',sunday,'weekly');
  const job=()=>schedules.handle({op:'list'}).items.find(j=>j.id===cron_id);
  assert.equal(job().nextAtMs,Date.UTC(2026,0,4,9,5));
  approve('cron_update',plan('cron_update',{cron_id,cron_name:'Changed'}),'rename');
  assert.equal(job().weekday,0);
  const monthly=plan('cron_update',{cron_id,schedule:'15 8 31 * *'});
  assert.match(monthly.question,/每月 31 日 08:15/);
  approve('cron_update',monthly,'monthly');
  assert.equal(job().nextAtMs,Date.UTC(2026,0,31,8,15));
  assert.equal(job().weekday,undefined);
  const run=()=>schedules.handle({op:'runNow',id:cron_id,version:job().version});
  const history=args=>schedules.listCronRuns({cronId:cron_id,limit:1,...args});
  assert.deepEqual(history().runs,[]);
  await run();now++;await run();
  const page=history();
  assert.equal(page.runs[0].sessionId,'worker-2');
  assert.equal(page.runs[0].deliveredAt,now);
  assert.ok(page.nextCursor);
  assert.doesNotMatch(JSON.stringify(page),/private evidence|Changed/);
  now++;await run();
  const last=history({cursor:page.nextCursor});
  assert.equal(last.runs[0].sessionId,'worker-1');
  assert.equal(last.hasMore,false);
  const second=approve('cron_create',create('0 12 * * *'),'other');
  for(const args of [{cronId:undefined},{cronId:'bad'},{limit:0},{limit:null},{cursor:'0'},
      {cronId:second.cron_id,cursor:page.nextCursor}]) assert.throws(()=>history(args),/invalid_schedule/);
  const recurring={kind:'task',cron_name:'paused',prompt:'check',schedule:'15 8 * * *'};
  for(const value of ['False',0,null,'on']) assert.throws(()=>plan('cron_create',{...recurring,enabled:value}),/invalid_schedule/);
  const paused=plan('cron_create',{...recurring,enabled:'false'});
  assert.match(paused.question,/新建并暂停/);
  const receipt=approve('cron_create',paused,'paused1');
  assert.equal(receipt.status,'paused');
  assert.throws(()=>approve('cron_create',plan('cron_create',recurring),'paused1'),/version_conflict/);
  const resume=plan('cron_update',{cron_id:receipt.cron_id,enabled:'true'});
  assert.equal(approve('cron_update',resume,'resumed').status,'ready');
  assert.equal(calls,3);
  await schedules.close();
  db.close();
}
console.log('PASS: weekly/monthly proposals and scoped cron delivery history');

// Compare provider payloads, not just prompt fragments. Changes to rendering,
// snapshots and batching must leave the prefix through prior turns unchanged.
for (const apiFormat of formats) {
  const model=modelFor(apiFormat);
  const input=[{role:'user',content:'B'},{role:'assistant',content:'C'},{role:'user',content:'D'}];
  const original=structuredClone(input);
  const requests=[];
  for (const enabled of [false,true,false]) {
    const client=scriptedClient([textEvents(apiFormat,'ok')]);
    await coordinate({model,worker:model,mainBrowser:true,browser:true,source:{kind:'main',sessionId:'root'},
      widgetsEnabled:()=>enabled,skydiveEnabled:()=>enabled,turnContext:'\nproject-'+enabled,
      snapshot:async()=>({text:'\nstate-'+enabled})},
      {client,chief:{},input,check(){},notes:{context:()=>({enabled:true,system:'\nnote-'+enabled})}},()=>{});
    const request=client.requests[0];
    const rows=request.contents??request.input??request.messages;
    const system=request.system??request.instructions??request.systemInstruction?.parts[0].text??rows[0].content;
    assert.match(system,/call the assignment_create tool/);
    assert.match(system,/Use remember/);
    const last=JSON.stringify(rows.at(-1));
    for (const marker of ['Mobile inline charts','Skydive: after']) assert.equal(last.includes(marker),enabled);
    for (const marker of ['project-','state-','note-']) assert.ok(last.includes(marker+enabled));
    assert.deepEqual(input,original);
    requests.push(JSON.stringify([system,request.tools,rows.slice(0,-1)]));
  }
  assert.equal(requests[0],requests[1],apiFormat);
  assert.equal(requests[0],requests[2],apiFormat);
}

{
  const model=modelFor('anthropic-messages');
  let enabled=true;
  const client=scriptedClient([toolEvents(model.apiFormat,'list_deliverables',{}),textEvents(model.apiFormat,'ok')]);
  await coordinate({model,ptcEnabled:()=>enabled,directOnly:true,worker:model},
    {client,chief:{},helpers:{},notes:{context:()=>({enabled,system:enabled?'\nOLD_NOTE':''})},
      input:[{role:'user',content:'check'}],check(){},
      files:{store:{list(){enabled=false;return {folders:[],files:[]};}}}},()=>{});
  assert.equal(client.requests.length,2);
  for (const [i,q] of client.requests.entries()) {
    const names=q.tools.map(t=>t.name);
    assert.ok(!names.includes('task') && !names.includes('assignment_create'));
    assert.doesNotMatch(q.system,/assignment_create|phone_flow|Prefer direct browser use/);
    assert.equal(names.includes('remember'),i===0);
    assert.equal(JSON.stringify(q).includes('OLD_NOTE'),i===0);
    assert.equal(q.system.includes('PTC is enabled'),i===0);
    const code=q.tools.find(t=>t.name==='run_code');
    assert.deepEqual(code.input_schema.required,[i?'script':'code']);
    assert.equal(code.description.includes('await tools.'),i===0);
  }
}

// Across consecutive turns a revoked note must disappear. Only the prefix
// before the previous transient reminder is expected to be reusable.
{
  const model=modelFor('anthropic-messages');
  const input=[{role:'user',content:'B'},{role:'assistant',content:'C'},{role:'user',content:'D'}];
  const client=scriptedClient([textEvents(model.apiFormat,'E'),textEvents(model.apiFormat,'G')]);
  for (const system of ['\nFORGOTTEN_NOTE','']) {
    await coordinate({model},{client,input:structuredClone(input),check(){},
      notes:{context:()=>({enabled:true,system})}},()=>{});
    input.push({role:'assistant',content:'E'},{role:'user',content:'F'});
  }
  const [a,b]=client.requests;
  assert.equal(a.system,b.system);
  assert.deepEqual(a.tools,b.tools);
  assert.deepEqual(a.messages.slice(0,2),b.messages.slice(0,2));
  assert.match(a.messages[2].content,/FORGOTTEN_NOTE/);
  assert.equal(b.messages[2].content,'D');
  assert.doesNotMatch(JSON.stringify(b),/FORGOTTEN_NOTE/);
}

// Revocation and stable positions between tool calls, all provider adapters.
for(const apiFormat of formats){
  const model=modelFor(apiFormat);
  const client=scriptedClient([toolEvents(apiFormat,'list_deliverables',{}),
    toolEvents(apiFormat,'list_deliverables',{}),textEvents(apiFormat,'ok')]);
  let calls=0;
  await coordinate({model,mainPhone:true,phoneApp:'test.app',mainBrowser:true,browser:true,browserVision:false,
    source:{kind:'main',sessionId:'root'},
    refreshPhone:async()=>({phoneApp:calls===1?'test.app':'other.app',phoneVision:false}),
    refreshBrowser:async()=>({browser:calls===1,browserVision:false})},
    {client,input:[{role:'user',content:'list'}],check(){},
      files:{store:{list(){calls++;return {folders:[],files:[]};}}}},()=>{});
  const [first,next,last]=client.requests;
  assert.deepEqual(next.tools,first.tools);
  for(const tool of ['browser','phone_flow']){
    assert.ok(requestToolNames(first,apiFormat).includes(tool));
    assert.ok(!requestToolNames(last,apiFormat).includes(tool));
  }
}

for(const apiFormat of formats){
  const model={...modelFor(apiFormat),contextWindow:32000};
  const client=scriptedClient([textEvents(apiFormat,'ok')]);
  const input=[{role:'user',content:'keep CSV'},{role:'assistant',content:'字'.repeat(64000)},
    {role:'user',content:'latest instruction'}];
  const original=structuredClone(input);
  let calls=0;
  await coordinate({model},{client,input,turnFacts:{},check(){},refitHistory:async limit=>{
    assert.ok(limit>0 && limit<model.contextWindow);
    calls++;
    return [{role:'system',content:'retained decision: keep CSV'}];
  }},()=>{});
  assert.equal(calls,1);
  assert.equal(client.requests.length,1);
  assert.match(JSON.stringify(client.requests[0]),/retained decision: keep CSV/);
  assert.match(JSON.stringify(client.requests[0]),/latest instruction/);
  assert.deepEqual(input,original);
}

{
  let version=1;
  const model=modelFor('anthropic-messages');
  const client=scriptedClient([textEvents(model.apiFormat,'ok')]);
  await coordinate({model,snapshot:async()=>{version=2;return {text:'state'};}},
    {client,input:[{role:'user',content:'test'}],check(){},
      notes:{context:()=>({version,enabled:version===1,system:version===1?'FORGOTTEN_DURING_SNAPSHOT':''})}},()=>{});
  assert.equal(client.requests.length,1);
  assert.doesNotMatch(JSON.stringify(client.requests),/FORGOTTEN_DURING_SNAPSHOT/);
  assert.ok(!client.requests[0].tools.some(t=>t.name==='remember'));
}

for(const apiFormat of formats){
  const model=modelFor(apiFormat);
  const client=scriptedClient([toolEvents(apiFormat,'discover_tools',{query:'select:move_folder'}),
    textEvents(apiFormat,'ok'),textEvents(apiFormat,'again')]);
  const discoveries=new Map();
  for(const content of ['organize','continue']){
    await coordinate({model},{client,input:[{role:'user',content}],discoveries,check(){}},()=>{});
  }
  const [a,b,c]=client.requests;
  assert.ok(requestToolNames(a,apiFormat).includes('discover_tools'));
  assert.ok(!requestToolNames(a,apiFormat).includes('move_folder'));
  assert.ok(requestToolNames(b,apiFormat).includes('move_folder'));
  assert.deepEqual(b.tools,c.tools);
  assert.ok(!requestToolNames(b,apiFormat).includes('rename_folder'));
}
for(const role of ['assistant','task']) for(const mode of ['default','auto','bypassPermissions']){
 const model=modelFor('anthropic-messages'), params={query:'Moon',provider:'wikipedia_en'};
 const run={role,model,permissionMode:mode,source:{kind:role==='task'?'task':'main',sessionId:'s'}};
 const ctx={check(){},input:[{role:'user',content:'Research'}]};
 await coordinate(run,{...ctx,client:scriptedClient([toolEvents(model.apiFormat,'web_search',params)])},()=>{});
 assert.match(run.ask.steps[0].question,/en.wikipedia.org/);
 for(const allow of [true,false]){
 const c=scriptedClient([textEvents(model.apiFormat,'done')]), stream=c.stream.bind(c);
 let sent=0;
 c.stream=async x=>{if(!x.web)return stream(x);sent++;assert.deepEqual(x.web,{encyclopedia:'en',term:'Moon'});x.onEvent({web:{untrusted:true,source:'https://en.wikipedia.org',organic:[]}})};
 await coordinate({...run,permission:{...run.ask.permission,allow}},{...ctx,client:c},()=>{});
 assert.equal(sent,allow?1:0);
 }
}
console.log('PASS Wikipedia consent');
for (const mode of ['auto','bypassPermissions']) {
  const model=modelFor('anthropic-messages');
  const run={model,role:'task',source:{sessionId:'s',kind:'task'},permissionMode:mode,browser:true};
  const ctx={check(){},input:[{role:'user',content:'public information'}]};
  const steps=[toolEvents(model.apiFormat,'web_search',{query:'Moon'}),
    toolEvents(model.apiFormat,'browser',{action:'navigate',input:{url:'https://example.org/'}})];
  const client=scriptedClient(steps), stream=client.stream.bind(client);
  const sent=[];
  client.stream=async x=>{
    if(!x.web) return stream(x);
    sent.push(x.web);
    throw Object.assign(Error('fixture'),{code:'provider_rate_limit'});
  };
  await coordinate(run,{...ctx,client},()=>{});
  if(mode==='auto'){
    const approval=run.ask.permission;
    delete run.ask;
    await coordinate(Object.assign(run,{permission:{...approval,allow:true}}),{...ctx,client},()=>{});
  }
  assert.deepEqual(sent,[{query:'Moon'}]);
  assert.equal(run.ask,undefined);
  assert.equal(steps.length,0);
}
console.log('PASS search failure blocks unsolicited browser');
