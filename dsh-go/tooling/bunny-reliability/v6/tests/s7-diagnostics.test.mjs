// SPDX-License-Identifier: AGPL-3.0-only
// Stage 7 dynamic characterisation of the closed-vocabulary diagnostics
// producer (bunny-runtime-diagnostics.mjs). It locks the current behaviour
// reported in 12-DIAGNOSTICS-GAP.md: runtime error codes and tool/action
// names that are absent from the JS whitelist are mapped to 'unknown'/'other',
// while aliases and known codes are preserved and no free text is retained.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeDiagnostics } from '../../../../tooling/android-node-probe/bunny-runtime-diagnostics.mjs';

const BASE = 1_800_000_000_000;
const err = (code, message) => Object.assign(new Error(message ?? code), { code });

test('S7-01 runtime/plugin error codes outside the JS whitelist become unknown and free text is dropped', () => {
  const diag = runtimeDiagnostics(() => BASE);
  for (const code of ['workspace_lost', 'guest_exit', 'transfer_timeout', 'read_interrupted', 'PLUGIN_BUSY', 'plugin_disabled', 'bunny_ubuntu_unavailable', 'wake_failed']) {
    diag.failure('task', err(code, 'SECRET chat body /data/user/0/sk-1234567890abcdef'));
  }
  const snap = diag.snapshot();
  assert.equal(snap.failures.length, 8);
  for (const f of snap.failures) {
    assert.equal(f.code, 'unknown', 'not in JS codes whitelist -> unknown');
    assert.equal(f.stage, 'executor');
    assert.equal('message' in f, false, 'no free text retained');
  }
  const text = JSON.stringify(snap);
  assert.equal(text.includes('SECRET'), false);
  assert.equal(text.includes('/data/user'), false);
});

test('S7-02 known codes and aliases are preserved (no over-masking)', () => {
  const diag = runtimeDiagnostics(() => BASE);
  diag.failure('task', err('provider_quota'));
  diag.failure('task', err('bunny_model_timeout'));
  diag.failure('assistant', err(429));
  diag.failure('assistant', err('ECONNRESET'));
  diag.failure('assistant', err('permission_expired'));
  const codes = diag.snapshot().failures.map(f => f.code);
  assert.deepEqual(codes, ['provider_quota', 'bunny_model_timeout', 'provider_rate_limit', 'provider_network', 'permission_expired']);
});

test('S7-03 approval actions and tool names outside the whitelist are shown as other; known ones kept', () => {
  const diag = runtimeDiagnostics(() => BASE);
  const t1 = diag.begin({ role: 'task', permissionMode: 'default', permission: { allow: true, action: 'wake' } });
  t1.finish('completed');
  const t2 = diag.begin({ role: 'assistant', permissionMode: 'bypassPermissions', permission: { allow: false, action: 'browser' } });
  t2.tool({ phase: 'started', name: 'plugin_run', sequence: 0 });
  t2.tool({ phase: 'finished', name: 'plugin_run', sequence: 0, status: 'failed', result: JSON.stringify({ error: 'PLUGIN_BUSY' }) });
  t2.tool({ phase: 'started', name: 'browser', sequence: 1 });
  t2.tool({ phase: 'finished', name: 'browser', sequence: 1, status: 'executed', result: '{"ok":true}' });
  t2.finish('completed');
  const events = diag.snapshot().events;
  const approvals = events.filter(e => e.stage === 'approval');
  assert.deepEqual(approvals.map(e => [e.status, e.tool]), [['allowed', 'other'], ['denied', 'browser']]);
  const tools = events.filter(e => e.stage === 'tool');
  const failedTool = tools.find(e => e.status === 'failed');
  assert.equal(failedTool.tool, 'other');
  assert.equal(failedTool.code, 'unknown', 'PLUGIN_BUSY not in codes whitelist');
  const executedTool = tools.find(e => e.status === 'executed');
  assert.equal(executedTool.tool, 'browser');
  const modes = events.filter(e => e.stage === 'turn' && e.status === 'started').map(e => e.mode);
  assert.deepEqual(modes, ['default', 'bypassPermissions']);
});

test('S7-04 model error code, unsupported permission mode and result parsing bounds', () => {
  const diag = runtimeDiagnostics(() => BASE);
  const t = diag.begin({ role: 'assistant', permissionMode: 'unknown-mode' });
  const m = t.model();
  m.event({ type: 'error', error: { code: 'provider_overloaded' } });
  m.finish(err('provider_timeout'));
  t.tool({ phase: 'finished', name: 'browser', sequence: 9, status: 'failed',
    result: 'x'.repeat(9000) });
  t.tool({ phase: 'finished', name: 'browser', sequence: 10, status: 'failed',
    result: JSON.stringify({ error: 'provider_quota' }) });
  t.finish('failed', err('workspace_lost'));
  const snap = diag.snapshot();
  const modelFailed = snap.events.find(e => e.stage === 'model' && e.status === 'failed');
  assert.equal(modelFailed.code, 'provider_overloaded', 'first whitelisted error code from the stream wins');
  const started = snap.events.find(e => e.stage === 'turn' && e.status === 'started');
  assert.equal(started.mode, 'unknown');
  const toolFailed = snap.events.filter(e => e.stage === 'tool' && e.status === 'failed');
  assert.equal(toolFailed[0].code, 'unknown', 'result > 8192 bytes is not parsed');
  assert.equal(toolFailed[1].code, 'provider_quota');
  const turnFailed = snap.events.find(e => e.stage === 'turn' && e.status === 'failed');
  assert.equal(turnFailed.code, 'unknown', 'workspace_lost is not classified by the JS producer');
});
