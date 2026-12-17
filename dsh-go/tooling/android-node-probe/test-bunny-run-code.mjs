// SPDX-License-Identifier: AGPL-3.0-only
// C3 coverage: restricted run_code for the work model, structured error
// feedback, repair and rerun, artifact publication only on success and task
// event recording. Runs on Windows with node:sqlite; no Flutter dependency.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createDeliverableStore } from './bunny-files.mjs';
import { coordinate } from './bunny-actions.mjs';
import { createBunnyCodeExecutor } from '../../runtime/minimax-bot-host/bunny-code-executor.mjs';
import { executeBunnyCodeTool } from '../../runtime/minimax-bot-host/bunny-code-runner.mjs';
import {
  createBunnyTaskEventStore, createBunnyTaskEventRecorder, createBunnyTaskQuery,
} from '../../runtime/minimax-bot-host/bunny-task-events.mjs';

function testDb() {
  const raw = new DatabaseSync(':memory:');
  return {
    exec: sql => raw.exec(sql),
    prepare(sql) {
      const stmt = raw.prepare(sql);
      return {
        run: (...args) => stmt.run(...args),
        get: (...args) => stmt.get(...args),
        all: (...args) => stmt.all(...args),
      };
    },
    transaction(fn) {
      return (...args) => {
        raw.exec('BEGIN');
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
      };
    },
  };
}

const parse = text => JSON.parse(text);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000, maxTokens: 1000 };

function textEvents(value) {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

function toolEvents(name, args, id = 'tool_1') {
  return [
    { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop' },
  ];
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

const db = testDb();
const store = createDeliverableStore({ db });
const executor = createBunnyCodeExecutor();
const run = (params, options = {}) => executeBunnyCodeTool({
  executor, store, params, signal: options.signal, source: options.source,
}).then(parse);

const sales = 'month,amount\n2026-01,10\n2026-01,5\n2026-02,7\n';
const salesFile = store.deliver({ name: 'sales.csv', content: sales, source: 'user' });
assert.equal(salesFile.created, true);

const badScript = [
  "const rows = inputs['sales.csv'].trim().split('\\n');",
  'const total = ;',
  'return total;',
].join('\n');
const fixedScript = [
  "const rows = inputs['sales.csv'].trim().split('\\n');",
  'let total = 0;',
  "for (const row of rows.slice(1)) total += Number(row.split(',')[1]);",
  "writeOutput('report/monthly.csv', 'month,total\\n2026-01,' + total + '\\n');",
  "writeOutput('report/summary.json', JSON.stringify({ total: total, rows: rows.length - 1 }));",
  "print('total', total);",
  'return { total: total, rows: rows.length - 1 };',
].join('\n');

// First attempt fails with a structured syntax diagnostic and publishes nothing.
const failed = await run({ script: badScript, inputIds: [salesFile.id], folder: 'reports' }, { source: 'task:task-run' });
assert.equal(failed.ok, false);
assert.equal(failed.kind, 'script_execution');
assert.equal(failed.status, 'failed');
assert.equal(failed.runId.startsWith('run_'), true);
assert.equal(failed.error.code, 'syntax_error');
assert.equal(failed.error.name, 'SyntaxError');
assert.equal(failed.error.line, 2);
assert.ok(failed.error.column > 0);
assert.match(failed.error.message, /Unexpected token/);
assert.deepEqual(failed.outputs, []);
assert.deepEqual(failed.published, []);
assert.deepEqual(failed.inputs, [{
  name: 'sales.csv', bytes: Buffer.byteLength(sales, 'utf8'), source: 'deliverable', id: salesFile.id,
}]);
assert.equal(store.list().files.length, 1, 'failed run publishes nothing');
assert.equal(executor.readOutput(failed.runId, 'report/monthly.csv'), null);
assert.deepEqual(executor.getRecord(failed.runId).outputs, []);

// A runtime failure after writeOutput must still publish nothing.
const runtimeFailed = await run({
  script: "writeOutput('report/leak.txt', 'secret');\nreturn missing.value;",
  folder: 'reports',
}, { source: 'task:task-run' });
assert.equal(runtimeFailed.ok, false);
assert.equal(runtimeFailed.error.code, 'runtime_error');
assert.equal(runtimeFailed.error.name, 'ReferenceError');
assert.equal(runtimeFailed.error.line, 2);
assert.match(runtimeFailed.error.message, /missing is not defined/);
assert.deepEqual(runtimeFailed.outputs, []);
assert.deepEqual(runtimeFailed.published, []);
assert.equal(store.list().files.length, 1, 'runtime failure after writeOutput publishes nothing');
assert.deepEqual(executor.getRecord(runtimeFailed.runId).outputs, []);

// The repaired script runs on the authorized deliverable and publishes both files.
const fixed = await run({ script: fixedScript, inputIds: [salesFile.id], folder: 'reports' }, { source: 'task:task-run' });
assert.equal(fixed.ok, true, JSON.stringify(fixed.error));
assert.equal(fixed.kind, 'script_execution');
assert.equal(fixed.status, 'succeeded');
assert.equal(fixed.runtime, 'javascript');
assert.notEqual(fixed.runId, failed.runId);
assert.deepEqual(fixed.result, { total: 22, rows: 3 });
assert.equal(fixed.stdout, 'total 22');
assert.deepEqual(fixed.outputs.map(item => item.name), ['report/monthly.csv', 'report/summary.json']);
assert.equal(fixed.published.length, 2);
const csvOut = fixed.published[0];
const jsonOut = fixed.published[1];
assert.equal(csvOut.name, 'monthly.csv');
assert.equal(csvOut.folder, 'reports/report');
assert.equal(csvOut.created, true);
assert.equal(csvOut.size, Buffer.byteLength('month,total\n2026-01,22\n', 'utf8'));
assert.equal(jsonOut.name, 'summary.json');
assert.equal(jsonOut.folder, 'reports/report');
const csvRow = store.read(csvOut.id);
assert.equal(csvRow.text, 'month,total\n2026-01,22\n');
assert.equal(csvRow.source, 'task:task-run');
assert.deepEqual(JSON.parse(store.read(jsonOut.id).text), { total: 22, rows: 3 });
assert.equal(store.list().files.length, 3);
assert.equal(executor.readOutput(fixed.runId, 'report/monthly.csv'), null, 'staged copy is discarded after publication');
assert.equal(executor.getRecord(fixed.runId).discarded, true);

// Inline inputs are read-only strings; request shape errors are actionable.
const inline = await run({
  script: "return inputs['a.txt'] + ':' + inputs['b.txt'];",
  inputs: { 'a.txt': 'A', 'b.txt': 'B' },
});
assert.equal(inline.ok, true, JSON.stringify(inline.error));
assert.equal(inline.result, 'A:B');
assert.deepEqual(inline.inputs, [
  { name: 'a.txt', bytes: 1, source: 'inline' },
  { name: 'b.txt', bytes: 1, source: 'inline' },
]);
assert.deepEqual(inline.published, []);
for (const [params, code] of [
  [{ script: 'return 1;', limits: {} }, 'invalid_request'],
  [{ script: 123 }, 'invalid_request'],
  [{ script: 'return 1;', inputs: { '../evil.txt': 'x' } }, 'invalid_request'],
  [{ script: 'return 1;', inputs: { 'sales.csv': 'x' }, inputIds: [salesFile.id] }, 'invalid_request'],
  [{ script: 'return 1;', inputIds: [salesFile.id, salesFile.id] }, 'invalid_request'],
  [{ script: 'return 1;', inputIds: ['file_missing'] }, 'file_missing'],
]) {
  const rejected = await run(params);
  assert.equal(rejected.ok, false, JSON.stringify(params));
  assert.equal(rejected.error.code, code, JSON.stringify(params));
}
const emptyOutput = await run({ script: "writeOutput('empty.txt', ''); return 1;" });
assert.equal(emptyOutput.ok, false);
assert.equal(emptyOutput.status, 'failed');
assert.equal(emptyOutput.error.code, 'invalid_content');
assert.deepEqual(emptyOutput.published, []);
assert.equal(store.list().files.length, 3, 'empty output is not published');

// Existing deliverables are never overwritten and a multi-file publish is atomic.
const originalCsv = store.read(csvOut.id).text;
const collisionScript = [
  "writeOutput('report/monthly.csv', 'changed');",
  "writeOutput('report/new.txt', 'new file');",
  'return 1;',
].join('\n');
const collision = await run({ script: collisionScript, folder: 'reports' }, { source: 'task:task-run' });
assert.equal(collision.ok, false);
assert.equal(collision.status, 'failed');
assert.equal(collision.error.code, 'target_exists');
assert.match(collision.error.message, /deliver_file/);
assert.deepEqual(collision.published, []);
assert.equal(collision.outputs.length, 2);
assert.equal(collision.result, 1);
assert.equal(executor.getRecord(collision.runId).discarded, true);
assert.equal(store.read(csvOut.id).text, originalCsv);
assert.equal(store.list().files.some(file => file.name === 'new.txt'), false, 'failed publication is atomic');
assert.equal(store.list().files.length, 3);

const badPath = await run({
  script: "writeOutput('" + 'x'.repeat(85) + "/out.txt', 'x'); return 1;",
});
assert.equal(badPath.ok, false);
assert.equal(badPath.status, 'failed');
assert.equal(badPath.error.code, 'invalid_output_path');
assert.equal(store.list().files.length, 3);
const badFolder = await run({ script: "writeOutput('ok.txt', 'x'); return 1;", folder: '../bad' });
assert.equal(badFolder.ok, false);
assert.equal(badFolder.status, 'invalid');
assert.equal(badFolder.error.code, 'invalid_output_path');
assert.deepEqual(badFolder.outputs, []);
assert.deepEqual(badFolder.published, []);
assert.equal(store.list().files.length, 3);

// An invalid folder is rejected before execution even without outputs, and a
// folder/file path collision fails publication atomically.
const badFolderNoOutput = await run({ script: 'return 1;', folder: '../bad' });
assert.equal(badFolderNoOutput.ok, false);
assert.equal(badFolderNoOutput.status, 'invalid');
assert.equal(badFolderNoOutput.error.code, 'invalid_output_path');
assert.deepEqual(badFolderNoOutput.published, []);
assert.equal(store.list().files.length, 3);
const slashFolder = await run({ script: 'return 1;', folder: '/' });
assert.equal(slashFolder.ok, true, JSON.stringify(slashFolder.error));
const leadingFolder = await run({ script: 'return 1;', folder: '/reports' });
assert.equal(leadingFolder.ok, true, JSON.stringify(leadingFolder.error));
const doubleSlashFolder = await run({ script: 'return 1;', folder: '//bad' });
assert.equal(doubleSlashFolder.ok, false);
assert.equal(doubleSlashFolder.error.code, 'invalid_output_path');
const slashStore = createDeliverableStore({ db: testDb() });
const slashOut = parse(await executeBunnyCodeTool({
  executor, store: slashStore,
  params: { script: "writeOutput('root.txt', 'r'); return 1;", folder: '/' },
}));
assert.equal(slashOut.ok, true, JSON.stringify(slashOut.error));
assert.equal(slashOut.published[0].folder, '');
store.mkdir({ parent: 'reports', name: 'occupied.txt' });
const folderConflict = await run({
  script: "writeOutput('occupied.txt', 'x'); writeOutput('other.txt', 'y'); return 1;",
  folder: 'reports',
});
assert.equal(folderConflict.ok, false);
assert.equal(folderConflict.status, 'failed');
assert.equal(folderConflict.error.code, 'name_conflict');
assert.deepEqual(folderConflict.published, []);
assert.equal(store.list().files.length, 3);
assert.equal(store.list().files.some(file => file.name === 'other.txt'), false);

// Cancellation and timeout report clear errors and publish nothing.
const controller = new AbortController();
const running = run({
  script: "writeOutput('cancel.txt', 'x');\nwhile (true) {}",
  folder: 'cancel',
}, { signal: controller.signal, source: 'task:task-run' });
setTimeout(() => controller.abort(), 20);
const cancelled = await running;
assert.equal(cancelled.ok, false);
assert.equal(cancelled.status, 'cancelled');
assert.equal(cancelled.error.code, 'aborted');
assert.deepEqual(cancelled.outputs, []);
assert.deepEqual(cancelled.published, []);
assert.equal(store.list().files.length, 3);

const timeoutExecutor = createBunnyCodeExecutor({ limits: { timeoutMs: 30, maxSteps: 100000000 } });
const timed = parse(await executeBunnyCodeTool({
  executor: timeoutExecutor, store,
  params: { script: "writeOutput('timeout.txt', 'x');\nwhile (true) {}", folder: 'timeout' },
  source: 'task:task-run',
}));
assert.equal(timed.ok, false);
assert.equal(timed.status, 'failed');
assert.equal(timed.error.code, 'timeout');
assert.deepEqual(timed.published, []);
assert.equal(store.list().files.length, 3);
await timeoutExecutor.close();

// The work-model tool loop records the failed attempt, the repaired retry and
// both published artifacts against the same task.
const eventDb = new DatabaseSync(':memory:');
const events = createBunnyTaskEventStore({ rawDb: eventDb, now: () => 1000 });
const recorder = createBunnyTaskEventRecorder({ events, now: () => 1000 });
const client = scriptedClient([
  toolEvents('run_code', { script: badScript, inputIds: [salesFile.id], folder: 'task-fixed' }, 'call_bad'),
  toolEvents('run_code', { script: fixedScript, inputIds: [salesFile.id], folder: 'task-fixed' }, 'call_good'),
  textEvents('已完成月度汇总。'),
]);
const taskRun = {
  id: 'round-code', role: 'task', model, read: false, worker: null,
  system: 'TASK_SYSTEM', source: { kind: 'task', sessionId: 'task-code-1' },
};
const segments = await coordinate(taskRun, {
  client,
  input: [{ role: 'user', content: '按月份汇总销售并在失败时修复脚本' }],
  check() {},
  files: { store },
  code: {
    run: (params, options) => executeBunnyCodeTool({
      executor, store, params, signal: options.signal, source: 'task:' + options.source.sessionId,
    }),
  },
  onToolCall: event => recorder.toolCall('task-code-1', 'round-code', event),
}, () => {});
assert.deepEqual(segments, ['已完成月度汇总。']);
assert.equal(client.requests.length, 3);
assert.ok(JSON.stringify(client.requests[0].tools).includes('"name":"run_code"'));
const firstPayload = JSON.parse(client.requests[1].messages.at(-1).content[0].content);
assert.equal(firstPayload.ok, false);
assert.equal(firstPayload.error.code, 'syntax_error');
assert.equal(firstPayload.error.line, 2);
assert.ok(firstPayload.error.column > 0);
assert.match(firstPayload.error.message, /Unexpected token/);
const secondPayload = JSON.parse(client.requests[2].messages.at(-1).content[0].content);
assert.equal(secondPayload.ok, true);
assert.equal(secondPayload.published.length, 2);
const allEvents = events.list('task-code-1', { limit: 50 }).events;
assert.deepEqual(allEvents.map(event => event.type), [
  'tool.started', 'tool.finished', 'tool.started', 'tool.finished', 'artifact.delivered', 'artifact.delivered',
]);
assert.equal(allEvents[0].payload.name, 'run_code');
assert.equal(allEvents[1].payload.status, 'failed');
assert.equal(allEvents[1].payload.error, 'syntax_error');
assert.equal(JSON.parse(allEvents[1].payload.result).error.line, 2);
assert.equal(allEvents[2].payload.toolCallId, 'round-code:2');
assert.equal(allEvents[3].payload.status, 'completed');
const artifacts = allEvents.filter(event => event.type === 'artifact.delivered');
assert.equal(artifacts.length, 2);
assert.ok(artifacts.every(event => event.payload.toolCallId === 'round-code:2' && event.payload.created === true));
assert.equal(artifacts[0].payload.name, 'monthly.csv');
assert.equal(artifacts[0].payload.folder, 'task-fixed/report');
assert.equal(store.read(artifacts[0].payload.artifactId).text, 'month,total\n2026-01,22\n');
assert.equal(store.read(artifacts[0].payload.artifactId).source, 'task:task-code-1');
assert.equal(new Set(artifacts.map(event => event.payload.artifactId)).size, 2);
assert.equal(new Set(allEvents.filter(event => event.type === 'tool.started').map(event => event.payload.toolCallId)).size, 2);
assert.equal(store.list().files.length, 5);

const query = createBunnyTaskQuery({
  tasks: {
    async listTasks() { return []; },
    async getTask(sessionId) {
      return sessionId === 'task-code-1'
        ? { sessionId, title: '月度汇总', state: 'completed', createdAtMs: 1, updatedAtMs: 1000 }
        : undefined;
    },
  },
  events,
  mainSessionId: 'main-1',
});
const page = await query.getTask({ sessionId: 'task-code-1', afterSeq: 0, limit: 20 });
assert.equal(page.events.length, 6);
assert.equal(page.events.filter(event => event.type === 'artifact.delivered').length, 2);
recorder.close();

// Without a code capability the registered tool fails cleanly instead of crashing the loop.
const fallbackClient = scriptedClient([
  toolEvents('run_code', { script: 'return 1;' }, 'call_nocode'),
  textEvents('代码执行不可用。'),
]);
const fallbackEvents = [];
const fallbackSegments = await coordinate({
  id: 'round-nocode', role: 'task', model, read: false, worker: null, system: 'TASK',
}, {
  client: fallbackClient,
  input: [{ role: 'user', content: '计算一下' }],
  check() {},
  onToolCall: event => fallbackEvents.push(event),
}, () => {});
assert.deepEqual(fallbackSegments, ['代码执行不可用。']);
assert.equal(JSON.parse(fallbackClient.requests[1].messages.at(-1).content[0].content).error.code, 'bunny_code_unavailable');
assert.equal(fallbackEvents[1].status, 'failed');
assert.equal(fallbackEvents[1].error, 'bunny_code_unavailable');

// A busy executor is reported to the model rather than throwing.
const busyExecutor = createBunnyCodeExecutor({ limits: { maxConcurrent: 1, timeoutMs: 1000, maxSteps: 100000000 } });
const busyRun = executeBunnyCodeTool({ executor: busyExecutor, store, params: { script: 'while (true) {}' } });
await delay(15);
const busy = parse(await executeBunnyCodeTool({ executor: busyExecutor, store, params: { script: 'return 1;' } }));
assert.equal(busy.ok, false);
assert.equal(busy.error.code, 'bunny_code_busy');
await busyExecutor.close();
const busyResult = parse(await busyRun);
assert.equal(busyResult.ok, false);

// Work-model scripts never receive the host tool bridge.
const noBridge = await run({ script: "return callTool('list_deliverables', {});" });
assert.equal(noBridge.ok, false);
assert.equal(noBridge.kind, 'script_execution');
assert.equal(noBridge.error.code, 'runtime_error');
assert.equal(noBridge.error.name, 'ReferenceError');
assert.match(noBridge.error.message, /callTool is not defined/);
assert.equal(Object.prototype.hasOwnProperty.call(noBridge, 'toolCalls'), false);

// Large inline inputs that fit the runner limits are not cut off by coordinate's
// tool-argument parser; the runner validates and executes them.
const largeText = 'x'.repeat(64500);
const largeClient = scriptedClient([
  toolEvents('run_code', { script: "return inputs['big.txt'].length;", inputs: { 'big.txt': largeText } }, 'call_large'),
  textEvents('大输入完成。'),
]);
const largeRun = {
  id: 'round-large', role: 'task', model, read: false, worker: null, system: 'TASK_SYSTEM',
  source: { kind: 'task', sessionId: 'task-large' },
};
const largeSegments = await coordinate(largeRun, {
  client: largeClient,
  input: [{ role: 'user', content: '统计大输入长度' }],
  check() {},
  files: { store },
  code: {
    run: (params, options) => executeBunnyCodeTool({
      executor, store, params, signal: options.signal, source: 'task:' + options.source.sessionId,
    }),
  },
}, () => {});
assert.deepEqual(largeSegments, ['大输入完成。']);
assert.equal(largeClient.requests.length, 2);
const largePayload = JSON.parse(largeClient.requests[1].messages.at(-1).content[0].content);
assert.equal(largePayload.ok, true, JSON.stringify(largePayload.error));
assert.equal(largePayload.result, 64500);

// Oversized tool arguments become a structured reply_limit tool result and the
// loop continues instead of aborting the turn.
const hugeClient = scriptedClient([
  toolEvents('run_code', { script: 'return 1;', inputs: { 'huge.txt': 'x'.repeat(4 * 1024 * 1024 + 1) } }, 'call_huge'),
  textEvents('参数过大后继续。'),
]);
const hugeEvents = [];
const hugeRun = {
  id: 'round-huge', role: 'task', model, read: false, worker: null, system: 'TASK_SYSTEM',
  source: { kind: 'task', sessionId: 'task-huge' },
};
const hugeSegments = await coordinate(hugeRun, {
  client: hugeClient,
  input: [{ role: 'user', content: '试一下超大参数' }],
  check() {},
  onToolCall: event => hugeEvents.push(event),
}, () => {});
assert.deepEqual(hugeSegments, ['参数过大后继续。']);
assert.equal(hugeClient.requests.length, 2);
const hugePayload = JSON.parse(hugeClient.requests[1].messages.at(-1).content[0].content);
assert.equal(hugePayload.kind, 'script_execution');
assert.equal(hugePayload.ok, false);
assert.equal(hugePayload.status, 'invalid');
assert.equal(hugePayload.error.code, 'reply_limit');
assert.deepEqual(hugePayload.published, []);
assert.equal(Object.prototype.hasOwnProperty.call(hugePayload, 'toolCalls'), false);
assert.deepEqual(hugeEvents.map(event => [event.phase, event.status, event.error]), [
  ['started', undefined, undefined],
  ['finished', 'failed', 'reply_limit'],
]);

// Main-assistant orchestration requires a host bridge and stays a separate kind.
const orchestrationMissing = parse(await executeBunnyCodeTool({
  executor, store, params: { script: 'return 1;' }, kind: 'tool_orchestration', source: 'main:main-missing',
}));
assert.equal(orchestrationMissing.ok, false);
assert.equal(orchestrationMissing.kind, 'tool_orchestration');
assert.equal(orchestrationMissing.error.code, 'bunny_code_unavailable');
assert.deepEqual(orchestrationMissing.toolCalls, []);

// The main assistant can orchestrate exposed tools through callTool; each call
// is permission-checked and gated operations are refused instead of prompting mid-script.
const orchStore = createDeliverableStore({ db: testDb() });
const notes = orchStore.deliver({ name: 'notes.txt', content: 'hello world', source: 'user' });
assert.equal(notes.created, true);
const orchestrationRunner = {
  run: (params, options) => executeBunnyCodeTool({
    executor, store: orchStore, params, signal: options?.signal,
    source: options?.source?.kind === 'main' && options.source.sessionId
      ? 'main:' + options.source.sessionId
      : (options?.source?.kind === 'task' && options.source.sessionId ? 'task:' + options.source.sessionId : 'code'),
    kind: options?.kind, callTool: options?.callTool,
  }),
};
const orchestrationScript = [
  "const listed = JSON.parse(callTool('list_deliverables', {}));",
  "const read = JSON.parse(callTool('read_deliverable', { id: listed.files[0].id }));",
  "const edit = JSON.parse(callTool('edit_deliverable', { id: read.id, version: read.version, oldText: 'hello', newText: 'changed' }));",
  "const overwrite = JSON.parse(callTool('deliver_file', { name: 'notes.txt', content: 'bad' }));",
  "const saved = JSON.parse(callTool('deliver_file', { name: 'saved.txt', content: 'saved body', folder: 'notes' }));",
  "const nested = JSON.parse(callTool('run_code', { script: 'return 1;' }));",
  "const missing = JSON.parse(callTool('not_a_tool', {}));",
  "writeOutput('summary.txt', read.text + '|' + edit.error + '|' + overwrite.error + '|' + nested.error + '|' + missing.error + '|' + saved.folder);",
  "return { files: listed.files.length, text: read.text, edit: edit.error, overwrite: overwrite.error, saved: saved.name, nested: nested.error, missing: missing.error };",
].join('\n');
const orchClient = scriptedClient([
  toolEvents('run_code', { script: orchestrationScript, folder: 'orch' }, 'call_orch'),
  textEvents('汇总完成。'),
]);
const mainRun = {
  id: 'main-turn-orch', role: 'assistant', model, read: false, worker: null, permissionMode: 'default',
  source: { kind: 'main', sessionId: 'main-orch' },
};
const mainEvents = [];
const mainSegments = await coordinate(mainRun, {
  client: orchClient,
  input: [{ role: 'user', content: '汇总 notes 并保存结果' }],
  check() {},
  files: { store: orchStore },
  code: orchestrationRunner,
  onToolCall: event => mainEvents.push(event),
}, () => {});
assert.deepEqual(mainSegments, ['汇总完成。']);
assert.equal(orchClient.requests.length, 2);
assert.ok(JSON.stringify(orchClient.requests[0].tools).includes('"name":"run_code"'));
const orchPayload = JSON.parse(orchClient.requests[1].messages.at(-1).content[0].content);
assert.equal(orchPayload.kind, 'tool_orchestration');
assert.equal(orchPayload.ok, true, JSON.stringify(orchPayload.error));
assert.deepEqual(orchPayload.result, {
  files: 1, text: 'hello world', edit: 'approval_required', overwrite: 'approval_required',
  saved: 'saved.txt', nested: 'tool_not_allowed', missing: 'unexpected_action',
});
assert.deepEqual(orchPayload.toolCalls, [
  { name: 'list_deliverables', ok: true },
  { name: 'read_deliverable', ok: true },
  { name: 'edit_deliverable', ok: false, error: 'approval_required' },
  { name: 'deliver_file', ok: false, error: 'approval_required' },
  { name: 'deliver_file', ok: true },
  { name: 'run_code', ok: false, error: 'tool_not_allowed' },
  { name: 'not_a_tool', ok: false, error: 'unexpected_action' },
]);
assert.equal(orchPayload.published.length, 1);
assert.equal(orchPayload.published[0].name, 'summary.txt');
assert.equal(orchPayload.published[0].folder, 'orch');
const summaryRow = orchStore.read(orchPayload.published[0].id);
assert.equal(summaryRow.source, 'main:main-orch');
assert.equal(summaryRow.text, 'hello world|approval_required|approval_required|tool_not_allowed|unexpected_action|notes');
assert.equal(orchStore.read(notes.id).text, 'hello world');
const savedRow = orchStore.list().files.find(file => file.name === 'saved.txt');
assert.ok(savedRow);
assert.equal(savedRow.folder, 'notes');
assert.equal(orchStore.read(savedRow.id).text, 'saved body');
assert.equal(orchStore.list().files.length, 3);
assert.equal(mainRun.fileIds.includes(savedRow.id), true);
assert.equal(mainRun.fileIds.includes(orchPayload.published[0].id), true);
assert.equal(new Set(mainRun.fileIds).size, 2);
assert.equal(mainEvents.length, 2);
assert.equal(mainEvents[0].name, 'run_code');
assert.equal(mainEvents[1].status, 'completed');
assert.equal(JSON.parse(mainEvents[1].result).kind, 'tool_orchestration');

// In bypass mode the same subcall passes its permission check and edits the file.
const bypassStore = createDeliverableStore({ db: testDb() });
const bypassDoc = bypassStore.deliver({ name: 'doc.txt', content: 'alpha beta', source: 'user' });
const bypassRunner = {
  run: (params, options) => executeBunnyCodeTool({
    executor, store: bypassStore, params, signal: options?.signal,
    source: options?.source?.kind === 'main' && options.source.sessionId ? 'main:' + options.source.sessionId : 'code',
    kind: options?.kind, callTool: options?.callTool,
  }),
};
const bypassScript = [
  "const listed = JSON.parse(callTool('list_deliverables', {}));",
  "const read = JSON.parse(callTool('read_deliverable', { id: listed.files[0].id }));",
  "const edit = JSON.parse(callTool('edit_deliverable', { id: read.id, version: read.version, oldText: 'alpha', newText: 'gamma' }));",
  "return { ok: edit.ok, error: edit.error || null };",
].join('\n');
const bypassClient = scriptedClient([
  toolEvents('run_code', { script: bypassScript }, 'call_bypass'),
  textEvents('修改完成。'),
]);
const bypassRun = {
  id: 'main-turn-bypass', role: 'assistant', model, read: false, worker: null,
  permissionMode: 'bypassPermissions', source: { kind: 'main', sessionId: 'main-bypass' },
};
const bypassSegments = await coordinate(bypassRun, {
  client: bypassClient,
  input: [{ role: 'user', content: '修改 doc 内容' }],
  check() {},
  files: { store: bypassStore },
  code: bypassRunner,
}, () => {});
assert.deepEqual(bypassSegments, ['修改完成。']);
const bypassPayload = JSON.parse(bypassClient.requests[1].messages.at(-1).content[0].content);
assert.equal(bypassPayload.kind, 'tool_orchestration');
assert.equal(bypassPayload.ok, true, JSON.stringify(bypassPayload.error));
assert.deepEqual(bypassPayload.result, { ok: true, error: null });
assert.deepEqual(bypassPayload.toolCalls, [
  { name: 'list_deliverables', ok: true },
  { name: 'read_deliverable', ok: true },
  { name: 'edit_deliverable', ok: true },
]);
assert.equal(bypassStore.read(bypassDoc.id).text, 'gamma beta');

// A failed orchestration keeps its subcall summary but publishes nothing.
const failStore = createDeliverableStore({ db: testDb() });
failStore.deliver({ name: 'only.txt', content: 'only', source: 'user' });
const failRunner = {
  run: (params, options) => executeBunnyCodeTool({
    executor, store: failStore, params, signal: options?.signal,
    source: options?.source?.kind === 'main' && options.source.sessionId ? 'main:' + options.source.sessionId : 'code',
    kind: options?.kind, callTool: options?.callTool,
  }),
};
const failScript = [
  "JSON.parse(callTool('list_deliverables', {}));",
  "const side = JSON.parse(callTool('deliver_file', { name: 'side.txt', content: 'kept side effect', folder: 'fail' }));",
  "writeOutput('leak.txt', 'x');",
  'return missing.value;',
].join('\n');
const failClient = scriptedClient([
  toolEvents('run_code', { script: failScript, folder: 'fail' }, 'call_fail'),
  textEvents('失败后继续。'),
]);
const failRun = {
  id: 'main-turn-fail', role: 'assistant', model, read: false, worker: null, permissionMode: 'default',
  source: { kind: 'main', sessionId: 'main-fail' },
};
const failSegments = await coordinate(failRun, {
  client: failClient,
  input: [{ role: 'user', content: '读取并汇总' }],
  check() {},
  files: { store: failStore },
  code: failRunner,
}, () => {});
assert.deepEqual(failSegments, ['失败后继续。']);
const failPayload = JSON.parse(failClient.requests[1].messages.at(-1).content[0].content);
assert.equal(failPayload.kind, 'tool_orchestration');
assert.equal(failPayload.ok, false);
assert.equal(failPayload.error.code, 'runtime_error');
assert.equal(failPayload.error.name, 'ReferenceError');
assert.match(failPayload.error.message, /missing is not defined/);
assert.deepEqual(failPayload.toolCalls, [
  { name: 'list_deliverables', ok: true },
  { name: 'deliver_file', ok: true },
]);
assert.deepEqual(failPayload.outputs, []);
assert.deepEqual(failPayload.published, []);
const sideRow = failStore.list().files.find(file => file.name === 'side.txt');
assert.ok(sideRow, 'successful callTool side effect remains in the library');
assert.equal(failStore.read(sideRow.id).text, 'kept side effect');
assert.equal(failStore.list().files.length, 2);
assert.equal(failRun.fileIds.length, 0, 'failed orchestration attaches no files to the turn');

// Published files and callTool-created files are all attached; no silent 32-id cap.
const manyStore = createDeliverableStore({ db: testDb() });
const manyRunner = {
  run: (params, options) => executeBunnyCodeTool({
    executor, store: manyStore, params, signal: options?.signal,
    source: options?.source?.kind === 'main' && options.source.sessionId ? 'main:' + options.source.sessionId : 'code',
    kind: options?.kind, callTool: options?.callTool,
  }),
};
const manyScript = [
  "for (let i = 0; i < 32; i++) callTool('deliver_file', { name: 'm' + i + '.txt', content: 'x', folder: 'many' });",
  "writeOutput('many.txt', 'many');",
  'return 32;',
].join('\n');
const manyClient = scriptedClient([
  toolEvents('run_code', { script: manyScript }, 'call_many'),
  textEvents('多文件完成。'),
]);
const manyRun = {
  id: 'main-turn-many', role: 'assistant', model, read: false, worker: null, permissionMode: 'default',
  source: { kind: 'main', sessionId: 'main-many' },
};
const manySegments = await coordinate(manyRun, {
  client: manyClient,
  input: [{ role: 'user', content: '创建多个文件' }],
  check() {},
  files: { store: manyStore },
  code: manyRunner,
}, () => {});
assert.deepEqual(manySegments, ['多文件完成。']);
const manyPayload = JSON.parse(manyClient.requests[1].messages.at(-1).content[0].content);
assert.equal(manyPayload.kind, 'tool_orchestration');
assert.equal(manyPayload.ok, true, JSON.stringify(manyPayload.error));
assert.equal(manyPayload.toolCalls.length, 32);
assert.ok(manyPayload.toolCalls.every(call => call.ok === true && call.name === 'deliver_file'));
assert.equal(manyPayload.published.length, 1);
assert.equal(manyRun.fileIds.length, 33);
assert.equal(new Set(manyRun.fileIds).size, 33);
assert.equal(manyStore.list().files.length, 33);

// Subcall volume is bounded and reports tool_limit without growing the summary past 32.
const limitScript = "let last = null; for (let i = 0; i < 33; i++) { const r = JSON.parse(callTool('list_deliverables', {})); if (i === 32) last = r.error; } return last;";
const callLimit = parse(await executeBunnyCodeTool({
  executor, store: orchStore, params: { script: limitScript }, kind: 'tool_orchestration',
  source: 'main:main-limit', callTool: async () => JSON.stringify({ ok: true }),
}));
assert.equal(callLimit.ok, true, JSON.stringify(callLimit.error));
assert.equal(callLimit.result, 'tool_limit');
assert.equal(callLimit.toolCalls.length, 32);

await executor.close();
console.log('PASS: C3 run_code execution, error feedback, repair rerun, artifact publication, task events and assistant tool orchestration');
