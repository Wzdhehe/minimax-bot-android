// SPDX-License-Identifier: AGPL-3.0-only
// Inject synthetic secrets into diagnostics, task events, receipts and child
// stdout/stderr; assert logs/exports/diagnostic snapshots never retain them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { resolveProductRoot, loadProduct } from '../lib/product.mjs';
import { openDb, SYNTHETIC_SECRETS, SECRET_NEEDLES, scanSecrets, makePermissionCard, decisionFor } from '../lib/fixture.mjs';

const root = resolveProductRoot(process.argv.slice(2));
const product = await loadProduct(root);
const { permissions: permsModule, actions, diagnostics, taskEvents } = product.modules;
const BASE = 1_800_000_000_000;
const secretText = Object.values(SYNTHETIC_SECRETS).join(' | ');

test('t03 runtime diagnostics never retains injected secrets and stays bounded', () => {
  let now = 100_000;
  const d = diagnostics.runtimeDiagnostics(() => now);
  const syntheticRequestId = 'perm_' + SYNTHETIC_SECRETS.raw.replace(/[^A-Za-z0-9-]/g, '-') + '-0001';
  for (let i = 0; i < 140; i++) {
    now += 250;
    const t = d.begin({
      role: i % 2 ? 'task' : 'assistant',
      permissionMode: ['default', 'auto', 'bypassPermissions'][i % 3],
      permission: { requestId: syntheticRequestId, allow: i % 3 !== 0, claimedAt: now - 3, action: 'delete_deliverable' },
    });
    const m = t.model();
    m.retry({ code: 'provider_rate_limit', message: secretText });
    m.event({ response: { error: { code: 'rate_limit_exceeded', message: secretText } } });
    m.finish({ message: secretText });
    t.tool({ phase: 'started', name: 'web_search', sequence: i, args: { query: secretText } });
    t.tool({ phase: 'finished', name: 'web_search', sequence: i, status: 'failed', result: JSON.stringify({ ok: false, error: 'search_unavailable', detail: secretText }) });
    t.finish('failed', { code: SYNTHETIC_SECRETS.raw, message: secretText });
    d.decision(i % 2 ? 'task' : 'assistant', syntheticRequestId, i % 3 ? 'allowed' : 'denied');
    d.failure(i % 2 ? 'task' : 'assistant', { code: secretText, message: secretText });
    d.snapshot();
  }
  const snap = d.snapshot();
  const raw = JSON.stringify(snap);
  const hits = scanSecrets(raw);
  assert.equal(hits.length, 0, 'synthetic secret leaked into diagnostics snapshot');
  assert.ok(!raw.includes(SYNTHETIC_SECRETS.raw), 'raw synthetic secret must not appear in snapshot');
  assert.ok(snap.events.length <= 96, 'events ring must stay bounded');
  assert.ok(snap.failures.length <= 24, 'failures ring must stay bounded');
  assert.ok(snap.samples.length <= 32, 'samples ring must stay bounded');
  const codes = new Set(['provider_rate_limit', 'provider_timeout', 'provider_rejected', 'unknown', 'bunny_model_failed', 'search_unavailable', 'permission_failed']);
  for (const failure of snap.failures) assert.ok(codes.has(failure.code), 'unexpected diagnostic code: ' + failure.code);
  const ticket = d.ticket(syntheticRequestId);
  assert.equal(typeof ticket, 'number');
  const ticketValue = d.ticket(syntheticRequestId);
  assert.equal(ticket, ticketValue, 'ticket mapping is stable within a process');
  assert.ok(!String(ticket).includes('SYNTH'));
});

test('t03 task events redact secrets in free text, sensitive keys and persisted payload', () => {
  const db = openDb(':memory:');
  const store = taskEvents.createBunnyTaskEventStore({ rawDb: db, now: () => BASE });
  for (const [name, value] of Object.entries(SYNTHETIC_SECRETS)) {
    const clean = taskEvents.safeText('prefix ' + value + ' suffix', 4000);
    assert.equal(scanSecrets(clean).length, 0, 'safeText leaked ' + name);
  }
  assert.equal(taskEvents.safeText(SYNTHETIC_SECRETS.sk, 500), '[redacted]');
  assert.ok(taskEvents.safeText(SYNTHETIC_SECRETS.privateKey, 500).includes('[redacted]'));
  assert.ok(taskEvents.safeText(SYNTHETIC_SECRETS.urlCreds, 500).includes('[redacted]@example.invalid'));
  assert.ok(taskEvents.safeText(SYNTHETIC_SECRETS.password, 500).includes('[redacted]'));
  assert.ok(taskEvents.safeText(SYNTHETIC_SECRETS.bearer, 500).includes('[redacted]'));
  const payload = {
    text: secretText,
    apiKey: SYNTHETIC_SECRETS.raw,
    authorization: SYNTHETIC_SECRETS.bearer,
    headers: { cookie: SYNTHETIC_SECRETS.cookie },
    password: SYNTHETIC_SECRETS.raw,
    nested: { content: [secretText, { note: SYNTHETIC_SECRETS.apiKey }] },
  };
  const event = store.append('task-physics-test', { type: taskEvents.TASK_EVENT_TYPES.messageUser, payload, createdAtMs: BASE });
  const row = db.prepare('SELECT payload_json FROM bunny_task_events WHERE session_id=? AND seq=?').get('task-physics-test', event.seq);
  const hits = scanSecrets(row.payload_json + JSON.stringify(event));
  assert.equal(hits.length, 0, 'persisted task event payload leaked synthetic secret');
  const listed = store.list('task-physics-test', { limit: 10 });
  assert.equal(scanSecrets(JSON.stringify(listed)).length, 0, 'task event list leaked synthetic secret');
  assert.equal(event.payload.apiKey, '[redacted]');
  assert.equal(event.payload.authorization, '[redacted]');
  assert.equal(event.payload.headers, '[redacted]');
  assert.equal(event.payload.password, '[redacted]');
  const ask = taskEvents.projectAskCard({ steps: [{ question: 'Confirm ' + secretText, options: [{ label: 'ok ' + SYNTHETIC_SECRETS.sk, description: SYNTHETIC_SECRETS.bearer }] }] });
  assert.equal(scanSecrets(JSON.stringify(ask)).length, 0, 'projected ask card leaked synthetic secret');
  db.close();
});

test('t03 permission receipts and diagnostics exclude synthetic secrets; local DB scope documented', () => {
  const db = openDb(':memory:');
  const store = permsModule.createPermissionStore({ db, now: () => BASE });
  const params = { id: 'file-secret', content: 'api_key=' + SYNTHETIC_SECRETS.raw };
  const card = makePermissionCard(actions, { requestId: 'perm_t03-secret-000001', createdAt: BASE,
    action: 'delete_deliverable', params, source: { kind: 'main', sessionId: 's1' } });
  store.create({ messageId: 'msg-t03', permission: card, nowMs: BASE });
  store.claim({ requestId: card.requestId, messageId: 'msg-t03', ...decisionFor(card), source: card.source, nowMs: BASE + 1 });
  store.finish(card.requestId, 'executed', JSON.stringify({ ok: true, detail: 'Bearer ' + SYNTHETIC_SECRETS.raw }), BASE + 2);
  const rec = store.get(card.requestId);
  const receipt = permsModule.permissionReceipt(rec, { ...card.source, requestId: card.requestId, askId: 'msg-t03' }, BASE + 3);
  assert.equal(scanSecrets(JSON.stringify(receipt)).length, 0, 'permission receipt leaked synthetic secret');
  assert.deepEqual(Object.keys(receipt).sort(), ['accepted', 'decision', 'outcome', 'requestId']);
  const d = diagnostics.runtimeDiagnostics(() => BASE);
  const t = d.begin({ role: 'assistant', permission: { requestId: card.requestId, allow: true, action: 'delete_deliverable' } });
  t.tool({ phase: 'finished', name: 'delete_deliverable', sequence: 1, status: 'failed', result: JSON.stringify({ error: 'permission_failed', detail: secretText }) });
  t.finish('failed', { code: 'permission_failed', message: secretText });
  d.decision('assistant', card.requestId, 'allowed');
  assert.equal(scanSecrets(JSON.stringify(d.snapshot())).length, 0, 'diagnostics leaked synthetic secret');
  // Scope note: the local approval table intentionally stores params/result for
  // execution; this is not a log/export surface but must not be mistaken for one.
  const rawRow = db.prepare('SELECT params_json, result_json FROM preview_permission_requests WHERE request_id=?').get(card.requestId);
  assert.ok(rawRow.params_json.includes('api_key='), 'local approval row keeps params for execution');
  db.close();
});

test('t03 child process stdout/stderr and log capture contain no synthetic secrets', () => {
  const script = `
    import { pathToFileURL } from 'node:url';
    const imp = rel => import(pathToFileURL(process.env.PRODUCT_ROOT + '/' + rel).href);
    const [perms, actions, diagMod, events] = await Promise.all([
      imp('dsh-go/tooling/android-node-probe/bunny-permissions.mjs'),
      imp('dsh-go/tooling/android-node-probe/bunny-actions.mjs'),
      imp('dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs'),
      imp('dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs'),
    ]);
    const secret = process.env.SYNTH_SECRET;
    const d = diagMod.runtimeDiagnostics(() => 1000);
    const t = d.begin({ role: 'assistant', permission: { requestId: 'perm_' + secret.replace(/[^A-Za-z0-9-]/g, '-') + '-0001', allow: true } });
    const m = t.model();
    m.finish({ message: secret });
    t.tool({ phase: 'finished', name: 'web_search', sequence: 1, status: 'failed', result: '{"error":"search_unavailable","detail":"' + secret + '"}' });
    t.finish('failed', { code: 'unknown', message: secret });
    d.failure('assistant', { message: secret });
    const snap = d.snapshot();
    const safe = events.safeText(secret, 1000);
    process.stdout.write(JSON.stringify({ snap, safe, bytes: JSON.stringify(snap).length }) + '\\n');
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PRODUCT_ROOT: root, SYNTH_SECRET: secretText },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(res.status, 0, 'child script failed: ' + (res.stderr || '').slice(0, 300));
  const combined = res.stdout + '\n' + res.stderr;
  assert.equal(scanSecrets(combined).length, 0, 'console output leaked synthetic secret');
  assert.ok(!combined.includes(SYNTHETIC_SECRETS.raw), 'raw synthetic secret appeared on stdout/stderr');
});
