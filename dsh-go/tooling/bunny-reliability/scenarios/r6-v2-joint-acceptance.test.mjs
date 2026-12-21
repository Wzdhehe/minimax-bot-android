// SPDX-License-Identifier: AGPL-3.0-only
// The manifest preserves historical gaps. Live checks below bind current modules.
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../helpers/common.mjs';

const manifest = JSON.parse(
  readFileSync(new URL('../fixtures/r6-v2-acceptance.json', import.meta.url), 'utf8'),
);
const moduleKeys = ['harness_v2', 'tool_runtime', 'chief_v2'];
const productDirs = ['dsh-go/runtime/minimax-bot-host', 'dsh-go/tooling/android-node-probe'];
const requiredTopics = [
  'CSV', 'Chief 自动派发', '工作模型分析', '请求工具权限', '用户批准',
  '工具第一次执行失败', '修复并重跑', '进程退出', '重新启动并恢复',
  '最终生成交付物', 'Chief 复核', '主聊收到一次完整总结',
];

function assertStringArray(value, label, minLength = 1) {
  assert.ok(Array.isArray(value) && value.length >= minLength, label + ' must be a non-empty array');
  for (const item of value) assert.ok(typeof item === 'string' && item.trim(), label + ' entries must be strings');
}

test('R6 manifest freezes the 12-step joint scenario with explicit wiring and acceptance criteria', () => {
  assert.equal(manifest.schemaVersion, 1);
  assert.match(manifest.baseline, /^68898b0[0-9a-f]{33}$/);
  assert.equal(manifest.status, 'BLOCKED');
  assert.ok(manifest.verificationScope.includes('Host-only'));
  assert.deepEqual(Object.keys(manifest.modules).sort(), [...moduleKeys].sort());
  for (const key of moduleKeys) {
    const mod = manifest.modules[key];
    assert.equal(mod.status, 'BLOCKED');
    assert.equal(mod.presentInBaseline, false);
    assert.ok(typeof mod.gap === 'string' && mod.gap.length > 20);
    assertStringArray(mod.baselineEvidence, key + '.baselineEvidence');
    for (const file of mod.baselineEvidence) {
      assert.equal(existsSync(join(REPO_ROOT, file)), true, 'evidence file exists: ' + file);
    }
    assertStringArray(mod.requiredCapabilities, key + '.requiredCapabilities');
    assertStringArray(mod.wiringRequirements, key + '.wiringRequirements', 3);
    assertStringArray(mod.acceptanceCriteria, key + '.acceptanceCriteria', 3);
  }
  assert.equal(manifest.scenarios.length, 1);
  const scenario = manifest.scenarios[0];
  assert.equal(scenario.id, 'R6-E2E-CSV-01');
  assert.equal(scenario.status, 'BLOCKED');
  assert.deepEqual([...scenario.blockedBy].sort(), [...moduleKeys].sort());
  assert.ok(scenario.whenUnblocked.includes('update fixtures/r6-v2-acceptance.json'));
  assertStringArray(scenario.preconditions, 'preconditions', 3);
  assertStringArray(scenario.overallAcceptanceCriteria, 'overallAcceptanceCriteria', 3);
  assert.equal(scenario.steps.length, 12);
  scenario.steps.forEach((step, index) => {
    assert.equal(step.id, 'S' + (index + 1));
    assert.ok(typeof step.action === 'string' && step.action.trim());
    assert.ok(typeof step.expected === 'string' && step.expected.trim());
    assert.equal(step.status, 'BLOCKED');
    assert.ok(Array.isArray(step.blockedBy) && step.blockedBy.length > 0);
    for (const key of step.blockedBy) assert.ok(moduleKeys.includes(key), step.id + ' blockedBy ' + key);
    assertStringArray(step.wiringRequirements, step.id + '.wiringRequirements');
    assertStringArray(step.acceptanceCriteria, step.id + '.acceptanceCriteria');
  });
  const bucket = scenario.steps.map(step => step.action).join(' | ');
  for (const topic of requiredTopics) {
    assert.ok(bucket.includes(topic), 'manifest covers required step: ' + topic);
  }
  const text = JSON.stringify(manifest);
  assert.doesNotMatch(text, /(?:^|[^A-Za-z0-9])(?:Bearer\s+[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9]{8,})/);
  assert.doesNotThrow(() => JSON.parse(text));
});

test('R6 Harness and Tool Runtime adapters are present beyond the baseline', () => {
  const pattern = /(?:harness[-_]?v2|tool[-_]?runtime|chief[-_]?v2)/i;
  const found = [];
  for (const dir of productDirs) {
    for (const entry of readdirSync(join(REPO_ROOT, dir), { withFileTypes: true })) {
      if (entry.isFile() && !entry.name.startsWith("test-") && pattern.test(entry.name)) found.push(dir + '/' + entry.name);
    }
  }
  assert.deepEqual(found.sort(), ['dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs',
    'dsh-go/tooling/android-node-probe/bunny-tool-runtime-storage.mjs', manifest.modules.tool_runtime.adapter],
    'V2-like modules detected; bind real exports in fixtures/r6-v2-acceptance.json and replace BLOCKED steps with executable acceptance tests');
  const manifestText = JSON.stringify(manifest);
  assert.doesNotMatch(manifestText, /"exports"\s*:\s*\[/, 'manifest must not fabricate concrete export lists');
  assert.doesNotMatch(manifestText, /import\s+.*from/, 'manifest must not fabricate import paths or symbols');
});

test('R6 Harness V2 retries before the first event only', async () => {
  const { streamSafely } = await import('../../android-node-probe/bunny-harness-v2.mjs');
  let attempts = 0;
  const events = [];
  const client = { async stream({onEvent}) {
    if (++attempts > 1) onEvent('partial');
    throw Error('503');
  }};
  await assert.rejects(streamSafely(client, {onEvent: e => events.push(e)}, true, () => {}, async () => {}), /503/);
  assert.equal(attempts, 2);
  assert.deepEqual(events, ['partial']);
});

test('R6 Tool Runtime checks live approval before remote discovery', async t => {
  const {adapter, factory} = manifest.modules.tool_runtime;
  const create = (await import(join(REPO_ROOT,adapter)))[factory];
  let allow = true, calls = 0;
  const ctx = {sessionId:'chat', signal:new AbortController().signal, check() {}};
  const runtime = create({account:()=> 'local', authorize:()=>allow,
    request:async()=>{calls++; throw Error('offline');}});
  t.after(()=>runtime.close());
  assert.ok((await runtime.manage({op:'put',service:'demo',
    config:{id:'demo',url:'https://example.org/mcp',enabled:true}},ctx)).ok);
  assert.ok((await runtime.listTools(ctx)).some(t=>t.name==='tool_search'));
  const search=()=>runtime.invokeTool({name:'tool_search',params:{service:'demo',query:'lookup'}},ctx);
  allow=false;
  assert.equal((await search()).error,'denied');
  assert.equal(calls,0);
  allow=true;
  assert.equal((await search()).ok,false);
  assert.ok(calls>0);
});

const previewInputs = ['BUNNY_PREVIEW_BUNDLE','BUNNY_SQLITE_ADDON','BUNNY_SQLITE_WRAPPER'].map(key=>process.env[key]);
for (const [name,args,expected] of [
  ['R6 Chief dispatches CSV, verifies one artifact and preserves one summary through restart',
    [], /PASS: R6 Chief CSV dispatch/],
  ['R6 interrupted CSV edit requires review without replay after two restarts',
    ['--interrupt-edit'], /PASS: R6 interrupted CSV edit needs review after two restarts/],
]) {
  test(name, {
    skip: previewInputs.every(value=>!value) ? 'BLOCKED: Linux Preview bundle and SQLite probe required (see README)' : false,
  },()=>{
    assert.ok(previewInputs.every(value=>value && existsSync(value)), 'missing Preview or SQLite path');
    const script=join(REPO_ROOT,manifest.modules.chief_v2.previewTest);
    const log=execFileSync('python3',[script,...previewInputs,...args],{encoding:'utf8',timeout:45000,
      env:{...process.env,PYTHONOPTIMIZE:'0'}});
    assert.match(log,expected);
  });
}
for (const scenario of manifest.scenarios) {
  test('R6 BLOCKED - ' + scenario.id + ' ' + scenario.title,
    { skip: 'BLOCKED: cross-session attachment reference still requires joint coverage' }, () => {});
}
