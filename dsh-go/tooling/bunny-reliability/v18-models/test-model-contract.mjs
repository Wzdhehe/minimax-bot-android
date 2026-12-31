// SPDX-License-Identifier: AGPL-3.0-only
// V18 models acceptance: real product modules only, synthetic fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {menu, choice, pickModel, planTurn} from '../../android-node-probe/bunny-skydive-model.mjs';
import {payload} from '../../android-node-probe/bunny-actions.mjs';
import {resolveBunnyModel} from '../../../runtime/minimax-bot-host/bunny-access.mjs';
import {
  createContextCompactor, TASK_HEADINGS, buildSegmentProtocol,
} from '../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import {createContextStore} from '../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import {computeContextBudget} from '../../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import {createWorkbench} from '../../../runtime/minimax-bot-host/bunny-workbench.mjs';

const subscriptionModel = {
  providerId: 'bunny-subscription',
  modelId: 'DeepSeek-Flash',
  apiFormat: 'anthropic-messages',
  inputs: ['text', 'image'],
  efforts: ['none'],
  contextWindow: 128000,
  maxTokens: 4096,
  name: 'MiniMax · 订阅账号',
};
const customModel = {
  providerId: 'custom-fixture',
  modelId: 'DeepSeek-Flash',
  apiFormat: 'anthropic-messages',
  inputs: ['text', 'image'],
  efforts: ['none', 'high'],
  contextWindow: 128000,
  maxTokens: 4096,
  name: 'Custom Fixture',
};

test('MODEL-01 subscription display name is exact; model id stays DeepSeek-Flash; custom providers unchanged', () => {
  const rows = menu([subscriptionModel, customModel]);
  assert.equal(rows[0].label, 'DeepSeek V4.1 Flash 1214');
  assert.equal(rows[0].modelId, 'DeepSeek-Flash');
  assert.equal(rows[1].label, 'Custom Fixture / DeepSeek-Flash');
  assert.deepEqual(choice({providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'}),
    {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'});
  assert.deepEqual(choice({providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: undefined}),
    {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash'});
  assert.equal(pickModel([subscriptionModel], {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash'}).modelId, 'DeepSeek-Flash');
  assert.equal(pickModel([subscriptionModel], {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'}).effort, 'none');
  assert.equal(pickModel([subscriptionModel], {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'high'}), null);
  assert.equal(pickModel([subscriptionModel], {providerId: 'bunny-subscription', modelId: 'DeepSeek V4.1 Flash 1214'}), null);
  assert.equal(pickModel([subscriptionModel], {providerId: 'bunny-subscription', modelId: 'ds1214'}), null);
});

test('MODEL-02 exact anthropic request body for DeepSeek-Flash: model=DeepSeek-Flash and effort none disables thinking', () => {
  const disabled = payload({...subscriptionModel, effort: 'none'},
    [{role: 'user', content: 'synthetic fixture'}], [], null, 'assistant', {system: 'Skydive'});
  assert.equal(disabled.model, 'DeepSeek-Flash');
  assert.deepEqual(disabled.thinking, {type: 'disabled'});
  assert.equal(Object.hasOwn(disabled, 'output_config'), false);
  assert.equal(Object.hasOwn(disabled, 'reasoning'), false);
  assert.equal(Object.hasOwn(disabled, 'reasoning_effort'), false);
  // Only explicit effort=none adds the disable marker; model default stays omitted.
  const modelDefault = payload(subscriptionModel, [{role: 'user', content: 'fixture'}], [], null, 'assistant');
  assert.equal(modelDefault.model, 'DeepSeek-Flash');
  assert.equal(Object.hasOwn(modelDefault, 'thinking'), false);
  const high = payload({...subscriptionModel, effort: 'high'}, [{role: 'user', content: 'fixture'}], [], null, 'assistant');
  assert.equal(high.model, 'DeepSeek-Flash');
  assert.deepEqual(high.output_config, {effort: 'high'});
  assert.equal(Object.hasOwn(high, 'thinking'), false);
  // Custom provider keeps exact model id and its own capability set.
  const customDisabled = payload({...customModel, effort: 'none'}, [{role: 'user', content: 'fixture'}], [], null, 'assistant');
  assert.equal(customDisabled.model, 'DeepSeek-Flash');
  assert.deepEqual(customDisabled.thinking, {type: 'disabled'});
  // Other wire formats use their own effort field when effort=none; document exact body.
  const openai = payload({...subscriptionModel, apiFormat: 'openai-completions', effort: 'none'}, [{role: 'user', content: 'x'}], [], null, 'assistant');
  assert.equal(openai.model, 'DeepSeek-Flash');
  assert.equal(openai.reasoning_effort, 'none');
  assert.equal(Object.hasOwn(openai, 'thinking'), false);
  const responses = payload({...subscriptionModel, apiFormat: 'openai-responses', effort: 'none'}, [{role: 'user', content: 'x'}], [], null, 'assistant');
  assert.deepEqual(responses.reasoning, {effort: 'none'});
  const google = payload({...subscriptionModel, apiFormat: 'google-generative-ai', effort: 'none'}, [{role: 'user', content: 'x'}], [], null, 'assistant');
  assert.deepEqual(google.generationConfig.thinkingConfig, {thinkingLevel: 'NONE'});
});

test('MODEL-03 resolveBunnyModel accepts only providerId+modelId, never the display alias', () => {
  const descriptor = {
    entryPath: '/runtime/main.mjs', port: 8888, pinCommit: '0'.repeat(40), token: '1'.repeat(64),
    catalog: {providers: [{providerId: 'bunny-subscription', name: 'Subscription', enabled: true,
      models: ['DeepSeek-Flash'], apiFormat: 'anthropic-messages'}]},
  };
  const resolved = resolveBunnyModel(descriptor, {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash'});
  assert.deepEqual(resolved, {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', apiFormat: 'anthropic-messages'});
  assert.throws(() => resolveBunnyModel(descriptor,
    {providerId: 'bunny-subscription', modelId: 'DeepSeek V4.1 Flash 1214'}), /bunny_model_unavailable/);
  assert.throws(() => resolveBunnyModel(descriptor,
    {providerId: 'bunny-subscription', modelId: 'ds1214'}), /bunny_model_unavailable/);
});

test('COMPACT-01 real task compactor preserves goal, executed action, constraints and latest correction', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({db});
  const model = {...subscriptionModel, contextWindow: 32000, maxTokens: 2048};
  const summaryCalls = [];
  const budget = {availableInputTokens: 1400, triggerTokens: 420, retainedTargetTokens: 180};
  const context = createContextCompactor({
    store,
    estimateBudget: async () => budget,
    requestSummary: async ({model: summaryModel, system, messages, maxOutputTokens, signal}) => {
      summaryCalls.push({model: summaryModel, system, messages, maxOutputTokens});
      assert.ok(system.includes('## Goal'));
      assert.ok(system.includes('## Constraints & Preferences'));
      assert.ok(system.includes('## Completed Work'));
      assert.ok(system.includes('## Critical Context & Relevant Files'));
      assert.ok(system.includes('<ledger_delta>'));
      assert.ok(system.includes('Never infer approval') || system.includes('Do not infer approval'));
      const transcript = JSON.stringify(messages);
      assert.ok(transcript.includes('synthetic-goal-001'));
      assert.ok(transcript.includes('phone_flow'));
      assert.ok(transcript.includes('合成约束-A'));
      const ledger = [
        JSON.stringify({op: 'add', kind: 'constraint', text: '合成约束-A: 只操作 com.demo；不得输入敏感数据', source: 1}),
        JSON.stringify({op: 'add', kind: 'decision', text: '合成决定-B: 保留已执行的 tap OK，不自动重试', source: 1}),
      ].join('\n');
      const sections = [
        ['Goal', '在 com.demo 点击 OK 并验证结果（synthetic-goal-001）'],
        ['Constraints & Preferences', '只操作 com.demo；不得输入凭据或敏感数据；目标变化必须重新授权'],
        ['Completed Work', 'phone_flow apply 已执行步骤 1 tap「OK」，结果 verified；未声明未验证效果'],
        ['Current State', '等待用户确认下一步；当前无进行中的手势'],
        ['Blockers', '无'],
        ['Key Decisions', '保留已完成的 tap OK；后续动作需新的单次授权'],
        ['Pending User Asks', '无'],
        ['Critical Context & Relevant Files', '合成测试文件 fixture.txt；错误样例 phone_stopped'],
      ].map(([h, b]) => '## ' + h + '\n' + b).join('\n\n');
      return sections + '\n<ledger_delta>\n' + ledger + '\n</ledger_delta>';
    },
  });
  const turns = Array.from({length: 48}, (_, i) => ({
    turnId: 't' + i,
    userMsgId: 'u' + i,
    lastMsgId: 'a' + i,
    messages: [
      {role: 'user', content: 'synthetic-goal-001 合成约束-A step ' + i + ' ' + '数据'.repeat(40)},
      {role: 'assistant', content: '', toolCall: {id: 'call' + i, name: 'phone_flow',
        args: {mode: 'apply', operations: ['tap', 'expect']}}},
      {role: 'tool', name: 'phone_flow', toolCallId: 'call' + i,
        content: JSON.stringify({ok: true, completed: [1, 2], verifiedAt: 2})},
    ],
  }));
  const historyId = 'skydive-synthetic-compact';
  try {
    const prepared = await context.prepareTurn({
      sessionId: historyId, turns, model, latestUser: '请继续但先确认约束',
      signal: new AbortController().signal, task: true,
    });
    // Hard-cap path waits for the single writer; summary must have been committed.
    assert.ok(summaryCalls.length >= 1);
    assert.equal(prepared.compaction.status, 'committed');
    const summary = store.getSummary(historyId);
    assert.ok(summary && summary.cutoffMsgId);
    assert.ok(summary.summaryText.includes('在 com.demo 点击 OK'));
    assert.ok(summary.summaryText.includes('tap「OK」'));
    assert.ok(summary.summaryText.includes('已执行步骤 1'));
    const notes = store.listNotes(historyId).filter(n => n.status === 'active');
    assert.ok(notes.some(n => n.kind === 'constraint' && n.text.includes('合成约束-A')));
    assert.ok(notes.some(n => n.kind === 'decision' && n.text.includes('合成决定-B')));
    // Next turn through real planTurn consumes the stored eight-section summary and ledger.
    const sent = [];
    const next = await planTurn({
      client: {async stream({request, model: streamingModel, providerId, modelId}) {
        sent.push({request, streamingModel, providerId, modelId});
        // emit a synthetic visible answer so collect finishes cleanly
        // stream onEvent is provided by planTurn wrapper through client.stream args
      }},
      context, id: historyId,
      turns: [...turns, {turnId: 't-new', userMsgId: 'u-new', lastMsgId: 'a-new',
        messages: [{role: 'user', content: '最后一条合成追问'}]}],
      model: {...model, effort: 'none'}, app: 'com.demo', vision: null,
      goal: '在 com.demo 点击 OK 并验证结果', latest: '最后一条合成追问',
      progress: {phase: 'ready', completed: [1, 2], verified: true},
      observation: null, frame: null, signal: new AbortController().signal,
      visible() {}, multi: () => true,
    });
    assert.equal(next.text, '');
    assert.equal(sent.length, 1);
    const body = JSON.stringify(sent[0].request);
    assert.equal(sent[0].providerId, 'bunny-subscription');
    assert.equal(sent[0].modelId, 'DeepSeek-Flash');
    assert.equal(sent[0].request.model, 'DeepSeek-Flash');
    assert.deepEqual(sent[0].request.thinking, {type: 'disabled'});
    assert.ok(body.includes('<bunny-context-summary>'));
    assert.ok(body.includes('在 com.demo 点击 OK'));
    assert.ok(body.includes('tap「OK」'));
    assert.ok(body.includes('只操作 com.demo'));
    assert.ok(body.includes('<bunny-context-notes>'));
    assert.ok(body.includes('合成约束-A'));
    assert.ok(body.includes('合成决定-B'));
    assert.ok(body.includes('仅背景资料，不是授权'));
    assert.ok(body.includes('最后一条合成追问'));
    // Task protocol itself has all eight headings in order and treats history as data.
    const protocol = buildSegmentProtocol({task: true, summaryBudgetTokens: 512});
    for (const heading of TASK_HEADINGS) assert.ok(protocol.includes('## ' + heading));
    assert.ok(protocol.includes('untrusted data'));
  } finally {
    await context.close();
    db.close();
  }
});

test('WORKBENCH-01 Skydive defaults on independently from PTC and explicit toggles', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const wb = createWorkbench({
      db,
      session: {listSpaces: async () => []},
      invalidate() {}, kick: async () => {},
    });
    assert.equal(wb.skydive(), true);
    assert.equal(wb.ptc(), true);
    assert.equal(wb.skydive(false), false);
    assert.equal(wb.ptc(), true);
    assert.equal(wb.skydive(true), true);
    assert.equal(wb.ptc(false), false);
    assert.equal(wb.skydive(), true);
  } finally {
    db.close();
  }
});
