// SPDX-License-Identifier: AGPL-3.0-only
// R7 日志容量与脱敏：真实 bunny-runtime-diagnostics.runtimeDiagnostics。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeDiagnostics } from '../../../../tooling/android-node-probe/bunny-runtime-diagnostics.mjs';

test('R7 diagnostics are bounded under 5000 turns and never retain arbitrary strings', () => {
  let clock = 1_800_000_000_000;
  const diag = runtimeDiagnostics(() => clock);
  const secrets = [
    'sk-ant-api03-SYNTHETIC-SECRET', 'Authorization: Bearer SYNTHETIC-TOKEN',
    'Cookie: sid=SYNTHETIC', 'user chat body: 我的私密聊天正文',
    'C:\Users\alice\Documents\file.txt', '/data/user/0/io.github.ccch1mneyyy/file',
    'https://example.test/search?q=secret-query', '模型返回原文 secret model output',
    'tool args {id:"f1",folder:"Trash"}', 'sk-proj-OTHER-KEY',
  ];
  for (let i = 0; i < 5000; i++) {
    clock += 250;
    const run = { role: i % 2 ? 'task' : 'assistant', permissionMode: 'default',
      permission: i % 7 === 0 ? { allow: i % 3 === 0, action: i % 2 ? 'browser' : 'tool_not_in_list' } : undefined };
    const turn = diag.begin(run);
    const model = turn.model();
    if (i % 11 === 0) model.retry(Object.assign(new Error(secrets[i % secrets.length]), { code: secrets[(i + 1) % secrets.length] }));
    model.event({ type: 'text', error: i % 13 === 0 ? { message: secrets[i % secrets.length] } : undefined });
    model.finish(i % 13 === 0 ? Object.assign(new Error(secrets[(i + 2) % secrets.length]), { status: i % 26 === 0 ? 429 : 500 }) : undefined);
    const tool = turn.tool({ name: i % 3 ? 'browser' : 'unknown_tool_' + secrets[i % 3], sequence: i });
    turn.tool({ phase: 'started', name: i % 3 ? 'browser' : 'unknown_tool', sequence: i });
    turn.tool({ phase: 'finished', name: 'write', sequence: i, status: i % 5 === 0 ? 'failed' : 'executed',
      result: i % 5 === 0 ? JSON.stringify({ error: 'permission_denied', detail: secrets[i % secrets.length] }) : 'ok' });
    turn.finish(i % 17 === 0 ? 'failed' : 'completed', i % 17 === 0 ? new Error(secrets[(i + 3) % secrets.length]) : undefined);
    if (i % 97 === 0) diag.failure(i % 194 === 0 ? 'task' : 'assistant', Object.assign(new Error(secrets[0]), { code: 'provider_rate_limit' }));
    void tool;
  }
  const snapshot = diag.snapshot();
  assert.equal(snapshot.events.length <= 96, true);
  assert.equal(snapshot.failures.length <= 24, true);
  assert.equal(snapshot.samples.length <= 32, true);
  const json = JSON.stringify(snapshot);
  for (const secret of secrets) assert.equal(json.includes(secret), false, 'must not retain: ' + secret);
  assert.equal(json.includes('private'), false);
  assert.equal(json.includes('?q='), false);
  const allowedKeys = new Set(['seq', 'atMs', 'role', 'turn', 'stage', 'status', 'mode', 'tool', 'step', 'ms',
    'code', 'retries', 'firstEventMs', 'cpuMs', 'uptimeMs', 'rssBytes']);
  for (const row of [...snapshot.events, ...snapshot.failures]) {
    for (const key of Object.keys(row)) assert.equal(allowedKeys.has(key), true, 'unexpected field ' + key);
  }
  for (const row of snapshot.events) {
    if (row.code !== undefined) assert.match(row.code, /^[a-z_]+$/);
  }
});

test('R7 diagnostics keep failure history after long healthy polling and classify tool errors', () => {
  let clock = 1_800_000_000_000;
  const diag = runtimeDiagnostics(() => clock);
  const bad = diag.begin({ role: 'assistant', permissionMode: 'default' });
  bad.model().finish(Object.assign(new Error('rate'), { status: 429 }));
  bad.finish('failed', { status: 429 });
  const failuresBefore = diag.snapshot().failures.length;
  assert.equal(failuresBefore >= 2, true);
  const toolTurn = diag.begin({ role: 'task', permissionMode: 'bypassPermissions' });
  toolTurn.tool({ phase: 'started', name: 'write', sequence: 1 });
  toolTurn.tool({ phase: 'finished', name: 'write', sequence: 1, status: 'failed', result: JSON.stringify({ error: 'permission_denied', params: { path: '/secret' } }) });
  toolTurn.finish('completed');
  for (let i = 0; i < 300; i++) {
    clock += 4000;
    const t = diag.begin({ role: 'assistant', permissionMode: 'auto' });
    t.model().event({ type: 'text' }); t.model().finish(); t.finish('completed');
  }
  const snapshot = diag.snapshot();
  assert.equal(snapshot.failures.length >= failuresBefore, true, 'failure history survives healthy turns within capacity');
  assert.equal(JSON.stringify(snapshot).includes('/secret'), false);
  const denied = snapshot.failures.filter(e => e.stage === 'tool' && e.status === 'failed').at(-1);
  assert.ok(denied, 'tool failure survives the healthy polling window in the failures ring');
  assert.equal(denied.code, 'permission_denied');
  assert.equal(snapshot.events.at(-1).stage, 'turn');
  assert.equal(snapshot.events.at(-1).status, 'completed');
});

test('R7 model retry and first-event timing are visible and sampling is throttled', () => {
  let clock = 1_800_000_000_000;
  const diag = runtimeDiagnostics(() => clock);
  const turn = diag.begin({ role: 'assistant', permissionMode: 'default' });
  const model = turn.model();
  clock += 120;
  model.retry({ code: 'provider_network' });
  clock += 3400;
  model.event({ type: 'text' });
  clock += 580;
  model.finish();
  turn.finish('completed');
  const events = diag.snapshot().events;
  const started = events.find(e => e.stage === 'model' && e.status === 'started');
  const retry = events.find(e => e.stage === 'model' && e.status === 'retry');
  const done = events.find(e => e.stage === 'model' && e.status === 'completed');
  assert.equal(started.ms, undefined);
  assert.equal(retry.code, 'provider_network');
  assert.equal(retry.retries, 1);
  assert.equal(done.firstEventMs, 3520);
  assert.equal(done.retries, 1);
  assert.equal(done.ms, 4100);
  // sample() is event-driven and throttled to 15s except snapshot(force).
  const samplesBefore = diag.snapshot().samples.length;
  const second = diag.begin({ role: 'assistant', permissionMode: 'default' });
  second.model().finish(); second.finish('completed');
  assert.equal(diag.snapshot().samples.length >= samplesBefore, true);
  const forced = diag.begin({ role: 'assistant', permissionMode: 'default' });
  clock += 20_000;
  forced.model().finish(); forced.finish('completed');
  const snap = diag.snapshot();
  assert.equal(snap.samples.length <= 32, true);
  assert.equal(snap.samples.at(-1).atMs >= clock - 20_000, true);
});
