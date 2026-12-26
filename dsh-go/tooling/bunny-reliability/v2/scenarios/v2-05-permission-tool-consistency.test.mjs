// SPDX-License-Identifier: AGPL-3.0-only
// V2.3 permissions and tool consistency against the real TOOL_REGISTRY, real
// toolCatalog/toolsForRequest, real configurePtc, real permission digest and
// the real SQLite permission store / workbench toggles. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  TOOL_REGISTRY, toolsForRequest, toolCatalog, permissionRequired,
  permissionSignature, permissionDigest, permissionTargetVersion, PERMISSION_TTL_MS,
  APPROVAL_ACTIONS,
} from '../../../android-node-probe/bunny-actions.mjs';
import { catalog as ptcCatalog, configurePtc as ptcConfigure } from '../../../android-node-probe/bunny-ptc.mjs';
import { createPermissionStore } from '../../../android-node-probe/bunny-permissions.mjs';
import { createWorkbench } from '../../../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { attachTransactions } from '../../helpers/common.mjs';

test('V2-05 tool registry has unique names and per-role catalog matches the request list', () => {
  const names = TOOL_REGISTRY.map(tool => tool.name);
  assert.equal(new Set(names).size, names.length, 'tool names are unique');
  for (const tool of TOOL_REGISTRY) {
    assert.ok(Array.isArray(tool.roles) && tool.roles.length > 0, tool.name + ' has roles');
    assert.ok(tool.parameters && typeof tool.parameters === 'object');
  }
  const options = { notes: true, recall: true, hasWorker: true, hasAttachments: true };
  for (const role of ['assistant', 'task', 'worker']) {
    const listed = toolsForRequest({ ...options, role }).map(t => t.name).sort();
    const catalogNames = toolCatalog({ chief: false, notes: true, recall: true, assistantSelected: true, workerSelected: true, hasAttachments: true })
      .items.filter(item => item.roles.includes(role) && item.availability[role].exposed).map(item => item.name).sort();
    assert.deepEqual(listed, catalogNames, role + ': toolsForRequest matches exposed catalog entries');
  }
  // Sub-agent role (child) never receives any registered tool.
  assert.deepEqual(toolsForRequest({ ...options, role: 'child' }).map(t => t.name), [], 'child role has no tools');
  // Task/worker roles cannot spawn assignments (no recursive derivation through the assistant-only chief tool).
  for (const role of ['task', 'worker']) {
    assert.equal(toolsForRequest({ ...options, role, chief: true }).some(t => t.name === 'assignment_create'), false,
      role + ' must not inherit assignment_create');
  }
});

test('V2-05 disabled feature tools disappear from the catalog and return when enabled', () => {
  const withAll = toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: true, hasWorker: true, hasAttachments: true }).map(t => t.name);
  const noRecall = toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: false, hasWorker: true, hasAttachments: true }).map(t => t.name);
  assert.ok(withAll.includes('conversation_search'), 'recall on exposes history search');
  assert.equal(noRecall.includes('conversation_search'), false, 'recall off hides history search');
  assert.equal(noRecall.includes('conversation_read'), false, 'recall off hides history read');
  assert.ok(noRecall.includes('read'), 'turning recall off never removes core file tools');

  const notesOff = toolsForRequest({ role: 'assistant', notes: { enabled: false }, recall: true, hasWorker: true, hasAttachments: true }).map(t => t.name);
  const notesOn = toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: true, hasWorker: true, hasAttachments: true }).map(t => t.name);
  assert.equal(notesOff.includes('remember'), false, 'notes disabled hides remember');
  assert.ok(notesOn.includes('remember'), 'notes enabled exposes remember');
  assert.equal(toolsForRequest({ role: 'assistant', notes: undefined, recall: true }).some(t => t.name === 'work_ledger'), false,
    'work_ledger requires the notes store');

  const noWorker = toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: true, hasWorker: false, hasAttachments: false }).map(t => t.name);
  const worker = toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: true, hasWorker: true, hasAttachments: true }).map(t => t.name);
  assert.ok(worker.length > noWorker.length, 'worker model selection exposes more tools');
});

test('V2-05 PTC toggle rewrites run_code schema while normal script calling stays available', () => {
  const build = () => toolsForRequest({ role: 'assistant', notes: { enabled: true }, recall: true, hasWorker: true, hasAttachments: true });
  const plain = build();
  const runPlain = plain.find(t => t.name === 'run_code');
  assert.ok(runPlain, 'run_code is always registered');
  assert.ok(runPlain.parameters.properties.script, 'PTC off keeps the ordinary script schema');
  assert.equal(runPlain.parameters.properties.code, undefined, 'PTC off does not expose the PTC code field');

  const ptcOn = build();
  ptcConfigure(ptcOn, 'assistant', true);
  const runPtc = ptcOn.find(t => t.name === 'run_code');
  assert.ok(runPtc.parameters.properties.code, 'PTC on exposes the code field');
  assert.deepEqual(runPtc.parameters.required, ['code']);
  assert.match(runPtc.description, /PTC:/);
  assert.notEqual(runPtc.parameters.properties.script, runPlain.parameters.properties.script, 'schema is rewritten, not appended in place');
  // ordinary tools survive the PTC rewrite
  assert.ok(ptcOn.some(t => t.name === 'read') && ptcOn.some(t => t.name === 'deliver_file'));

  // PTC catalog only exposes read tools (and skill for non-child roles)
  const allNames = ptcOn.map(t => t.name);
  const cat = ptcCatalog(ptcOn, 'assistant');
  for (const name of cat.names) {
    const tool = ptcOn.find(t => t.name === name);
    assert.ok(tool, 'catalog entry exists in the tools list');
  }
  assert.ok(cat.names.includes('read'));
  assert.equal(cat.names.includes('deliver_file'), false, 'write tools are not batch-readable via PTC');
  assert.equal(cat.names.includes('run_code'), false, 'run_code is never self-nested');
  assert.deepEqual(cat.parallel, ptcOn.map(t => t.name).filter(n => cat.parallel.includes(n)));
  assert.equal(ptcCatalog(ptcOn, 'child').names.includes('skill'), false, 'child role cannot load skills through PTC');
});

test('V2-05 Skydive and PTC toggles are independent and persist across restart', () => {
  const db = new DatabaseSync(':memory:');
  attachTransactions(db);
  const session = { listSpaces: async () => [{ id: 's1', name: '空间', goal: '' }] };
  const wb = createWorkbench({ db, session, invalidate: () => {}, kick: async () => {} });
  assert.equal(wb.ptc(), true, 'PTC defaults to on');
  assert.equal(wb.skydive(), false, 'Skydive defaults to off');
  assert.equal(wb.skydive(true), true);
  assert.equal(wb.ptc(), true, 'toggling Skydive never changes PTC');
  assert.equal(wb.ptc(false), false);
  assert.equal(wb.skydive(), true, 'toggling PTC never changes Skydive');
  assert.equal(wb.ptc(true), true);
  assert.equal(wb.skydive(false), false);
  // a fresh instance on the same database sees the persisted values
  const wb2 = createWorkbench({ db, session, invalidate: () => {}, kick: async () => {} });
  assert.equal(wb2.ptc(), true);
  assert.equal(wb2.skydive(), false);
  assert.throws(() => wb2.ptc('yes'), /bunny_space_invalid/);
  assert.throws(() => wb2.skydive(1), /bunny_space_invalid/);
  db.close();
});

test('V2-05 approval digest binds the exact tool name and parameters', () => {
  const a = permissionDigest('deliver_file', { name: 'a.md', content: 'x', folder: '' });
  const same = permissionDigest('deliver_file', { folder: '', content: 'x', name: 'a.md' });
  assert.equal(a, same, 'digest is canonical across object key order');
  const changedContent = permissionDigest('deliver_file', { name: 'a.md', content: 'y', folder: '' });
  assert.notEqual(a, changedContent, 'changed content changes the digest');
  const changedName = permissionDigest('deliver_file', { name: 'b.md', content: 'x', folder: '' });
  assert.notEqual(a, changedName, 'changed target name changes the digest');
  const otherAction = permissionDigest('delete_deliverable', { name: 'a.md', content: 'x', folder: '' });
  assert.notEqual(a, otherAction, 'changed action changes the digest');
  assert.equal(permissionSignature('web_search', { query: 'x', limit: 2 }), 'web_search:{"limit":2,"query":"x"}');
  assert.notEqual(permissionDigest('deliver_file', { name: 'a.md', content: 'x', folder: '' }),
    permissionDigest('write', { name: 'a.md', content: 'x', folder: '' }), 'same params under another tool differ');
});

test('V2-05 permission mode classification gates overwrite and destructive actions', () => {
  const file = { name: 'existing.md', content: 'x', folder: '' };
  assert.equal(permissionRequired('default', 'deliver_file', file, { overwrite: false }), null, 'new deliver_file needs no approval in default mode');
  assert.ok(permissionRequired('default', 'deliver_file', file, { overwrite: true }), 'overwrite needs approval in default mode');
  assert.equal(permissionRequired('bypassPermissions', 'deliver_file', file, { overwrite: true }), null, 'bypass mode skips overwrite approval');
  assert.deepEqual(permissionRequired('auto', 'deliver_file', file, { overwrite: true }), { highRisk: true });
  assert.equal(permissionRequired('auto', 'rename_deliverable', { id: 'x', name: 'y' }), null, 'low-risk rename is auto in auto mode');
  assert.ok(permissionRequired('default', 'delete_deliverable', { id: 'x' }), 'destructive delete needs approval');
  assert.ok(permissionRequired('default', 'browser', { action: 'open', url: 'https://example.invalid' }), 'browser actions stay separately approved');
  assert.ok(permissionRequired('default', 'phone_flow', { action: 'apply' }), 'phone actions stay separately approved');
  assert.deepEqual(permissionRequired('default', 'bash', { command: 'ls' }), { highRisk: true }, 'ubuntu stays separately approved');
  assert.ok(APPROVAL_ACTIONS.has('delete_deliverable'));
});

test('V2-05 permission store rejects mismatched, replayed and expired claims', () => {
  let nowMs = 1_000_000;
  const db = new DatabaseSync(':memory:');
  attachTransactions(db);
  const store = createPermissionStore({ db, now: () => nowMs });
  const make = (requestId, overrides = {}) => {
    const params = { action: 'open', url: 'https://example.invalid/x' };
    return {
      schemaVersion: 1, requestId, action: 'browser', params,
      digest: permissionDigest('browser', params),
      targetVersion: null, risk: 'high',
      createdAt: nowMs, expiresAt: nowMs + PERMISSION_TTL_MS,
      source: { kind: 'task', sessionId: 'task-a' }, ...overrides,
    };
  };
  const first = make('perm_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa');
  store.create({ messageId: 'msg-a', permission: first, nowMs });
  // wrong task (message binding)
  assert.throws(() => store.claim({ requestId: first.requestId, messageId: 'msg-b', schemaVersion: 1, decision: 'allow', digest: first.digest, targetVersion: null, source: first.source, nowMs }), /permission_message_mismatch/);
  // wrong digest (params changed after approval)
  assert.throws(() => store.claim({ requestId: first.requestId, messageId: 'msg-a', schemaVersion: 1, decision: 'allow', digest: '0'.repeat(64), targetVersion: null, source: first.source, nowMs }), /permission_digest_mismatch/);
  // wrong source
  assert.throws(() => store.claim({ requestId: first.requestId, messageId: 'msg-a', schemaVersion: 1, decision: 'allow', digest: first.digest, targetVersion: null, source: { kind: 'task', sessionId: 'task-b' }, nowMs }), /permission_source_mismatch/);
  // correct claim consumes once
  const claimed = store.claim({ requestId: first.requestId, messageId: 'msg-a', schemaVersion: 1, decision: 'allow', digest: first.digest, targetVersion: null, source: first.source, nowMs });
  assert.equal(claimed.status, 'claimed');
  assert.throws(() => store.claim({ requestId: first.requestId, messageId: 'msg-a', schemaVersion: 1, decision: 'allow', digest: first.digest, targetVersion: null, source: first.source, nowMs }), /permission_closed/, 'a consumed approval cannot be replayed');
  // expired approval fails closed
  const second = make('perm_bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb');
  store.create({ messageId: 'msg-c', permission: second, nowMs });
  nowMs += PERMISSION_TTL_MS + 1;
  assert.throws(() => store.claim({ requestId: second.requestId, messageId: 'msg-c', schemaVersion: 1, decision: 'allow', digest: second.digest, targetVersion: null, source: second.source, nowMs }), /permission_expired/);
  const row = store.get(second.requestId);
  assert.equal(row.status, 'completed');
  assert.equal(row.outcome, 'expired');
  // denied approval records outcome and stays denied
  nowMs += 1;
  const third = make('perm_cccccccc-3333-4333-8333-cccccccccccc', { createdAt: nowMs, expiresAt: nowMs + PERMISSION_TTL_MS });
  store.create({ messageId: 'msg-d', permission: third, nowMs });
  const denied = store.claim({ requestId: third.requestId, messageId: 'msg-d', schemaVersion: 1, decision: 'deny', digest: third.digest, targetVersion: null, source: third.source, nowMs });
  assert.equal(denied.status, 'completed');
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.outcome, 'denied');
  db.close();
});
