// SPDX-License-Identifier: AGPL-3.0-only
// P2b structured approval checks: only an exact decision bound to a persisted
// request authorizes execution; decisions are one-time, version-checked,
// recovered as needs_review after restart, and legacy cards cannot authorize.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { coordinate, permissionDigest, PERMISSION_TTL_MS } from './bunny-actions.mjs';
import { createPreviewAskStore, createPreviewSendController } from './bunny-preview.mjs';
import {
  createPermissionStore,
  isStructuredPermission,
  permissionSourceMatches,
  projectPermissionAsk,
  validatePermissionCard,
} from './bunny-permissions.mjs';

const base = 1_800_000_000_000;
const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000 };

function textEvents(value) {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

function scriptedClient(steps) {
  const calls = { requests: [] };
  const client = {
    calls,
    async stream({ request, onEvent }) {
      calls.requests.push(request);
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
  return client;
}

function fakeStore(seed) {
  const rows = new Map(Object.entries(seed).map(([id, row]) => [id, { ...row }]));
  const calls = [];
  return {
    rows,
    calls,
    get(id) { const row = rows.get(id); return row ? { ...row } : null; },
    list() {
      return {
        folders: [],
        files: [...rows.values()].map(row => ({ ...row })),
      };
    },
    moveFile({ id, folder }) {
      calls.push(['moveFile', { id, folder }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      row.folder = folder ?? '';
      row.updatedAt = (row.updatedAt ?? 0) + 1;
      return { ...row };
    },
    deleteFile({ id }) {
      calls.push(['deleteFile', { id }]);
      const row = rows.get(id);
      if (!row) throw Error('file_missing');
      rows.delete(id);
      return { ...row };
    },
    read() { throw Error('unexpected_read'); },
    deliver() { throw Error('unexpected_deliver'); },
  };
}

function permissionCardFor(createdAt, { requestId = 'perm_' + randomUUID(), action = 'move_deliverable', params = { id: 'f1', folder: 'Trash' }, source = { kind: 'main', sessionId: 's1' }, risk = action.startsWith('delete_') ? 'high' : 'normal', targetVersion = null } = {}) {
  const expiresAt = createdAt + PERMISSION_TTL_MS;
  return {
    schemaVersion: 1,
    requestId,
    action,
    params,
    risk,
    digest: permissionDigest(action, params),
    targetVersion,
    createdAt,
    expiresAt,
    source,
  };
}

function askFor(permission) {
  return {
    steps: [{
      question: 'Bunny 请求执行敏感操作。是否允许？',
      multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt: permission.createdAt,
    expiresAt: permission.expiresAt,
    status: 'pending',
    permission,
  };
}

function decision(permission, value = 'allow', overrides = {}) {
  return {
    schemaVersion: 1,
    requestId: permission.requestId,
    decision: value,
    digest: permission.digest,
    targetVersion: permission.targetVersion,
    ...overrides,
  };
}

function makeHarness({ scope, clock = base, sourceSession = 's1', submitText, selection, scheduleApproval, approvalEpoch } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  const read = db.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const write = db.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)');
  const time = { now: clock };
  const permissions = createPermissionStore({ db, scope, now: () => time.now });
  const askStore = createPreviewAskStore({
    read: id => read.get(id)?.meta,
    write: (id, json) => write.run(id, json),
    now: () => time.now,
  });
  const submissions = [];
  const runs = [];
  const controller = createPreviewSendController({
    now: () => time.now,
    meta: askStore.meta,
    patch: askStore.patch,
    selection: selection ?? (async () => model),
    permissionMode: () => 'default',
    attachments: { get: () => { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined,
    fileOf: () => undefined,
    permissions,
    source: () => ({ kind: 'main', sessionId: sourceSession,accountScope:scope?.() }),
    submitText: submitText ?? (async (text, id) => {
      submissions.push({ text, id });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    }),
    scheduleApproval, approvalEpoch,
    onStart(run) { runs.push(run); },
    onFinish() {},
    createId: () => 'run-' + (runs.length + 1),
  });
  const seed = (id, ask, { register = true, messageId = id } = {}) => {
    if (register) permissions.create({ messageId, permission: ask.permission, nowMs: time.now });
    write.run(id, JSON.stringify({ ask: { ...ask } }));
  };
  const readAsk = id => JSON.parse(read.get(id)?.meta ?? '{}').ask;
  return { db, time, permissions, askStore, seed, readAsk, submissions, runs, controller };
}

const target = () => ({ f1: { id: 'f1', name: 'joke.txt', folder: '', mime: 'text/plain', size: 4, type: 'doc', updatedAt: 1 } });

// Validation and legacy card projection.
{
  const permission = permissionCardFor(base);
  assert.equal(validatePermissionCard(permission), permission);
  assert.equal(isStructuredPermission(permission), true);
  assert.equal(isStructuredPermission({ action: 'move_deliverable', params: { id: 'f1' }, risk: 'high' }), false);
  assert.throws(() => validatePermissionCard({ ...permission, digest: '0'.repeat(64) }), /permission_card_invalid/);
  assert.throws(() => validatePermissionCard({ ...permission, requestId: 'bad' }), /permission_card_invalid/);
  const fileVersion = 'a'.repeat(64);
  const overwrite = permissionCardFor(base, { action: 'deliver_file',
    params: { name: 'report.txt', content: 'new', folder: '' }, risk: 'high', targetVersion: fileVersion });
  assert.equal(validatePermissionCard(overwrite), overwrite);
  assert.equal(isStructuredPermission(overwrite), true);
  for (const invalid of [
    { ...overwrite, risk: 'normal' },
    { ...overwrite, targetVersion: null },
    { ...overwrite, targetVersion: 'absent' },
    { ...overwrite, targetVersion: 'short' },
    { ...overwrite, targetVersion: 'A'.repeat(64) },
  ]) assert.throws(() => validatePermissionCard(invalid), /permission_card_invalid/);
  assert.throws(() => validatePermissionCard({ ...permission, action: 'background_task', digest: permissionDigest('background_task', permission.params) }), /permission_card_invalid/);
  assert.throws(() => validatePermissionCard({ ...permission, expiresAt: permission.expiresAt + 1 }), /permission_card_invalid/);
  assert.equal(permissionSourceMatches(permission.source, { kind: 'main', sessionId: 's1', runId: 'r1' }), true);
  assert.equal(permissionSourceMatches(permission.source, { kind: 'main', sessionId: 's2', runId: 'r1' }), false);

  const legacy = { steps: [], createdAt: base, status: 'pending', permission: { action: 'delete_deliverable', params: {}, risk: 'high' } };
  const projected = projectPermissionAsk(legacy, null, base + 1);
  assert.equal(projected.status, 'skipped');
  assert.equal(projected.permission.unavailable, 'reissue_required');
  const pending = projectPermissionAsk(askFor(permission), null, base + 1);
  assert.equal(pending.status, 'skipped');
  assert.equal(pending.permission.unavailable, 'reissue_required');
}

// Free-form text, missing or altered structured fields never authorize.
{
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  const cases = [
    ['free-text', { text: '允许', askId: 'm1' }, /permission_decision_required/],
    ['empty-object', { text: '允许', askId: 'm1', permission: {} }, /permission_decision_invalid/],
    ['schema-version', { text: '允许', askId: 'm1', permission: decision(permission, 'allow', { schemaVersion: 2 }) }, /permission_decision_invalid/],
    ['request-id', { text: '允许', askId: 'm1', permission: decision(permission, 'allow', { requestId: 'perm_other-0000' }) }, /permission_request_mismatch/],
    ['bad-decision', { text: '允许', askId: 'm1', permission: decision(permission, 'maybe') }, /permission_decision_invalid/],
    ['digest', { text: '允许', askId: 'm1', permission: decision(permission, 'allow', { digest: '0'.repeat(64) }) }, /permission_digest_mismatch/],
    ['version', { text: '允许', askId: 'm1', permission: decision(permission, 'allow', { targetVersion: 'stale' }) }, /permission_version_mismatch/],
    ['missing-version', { text: '允许', askId: 'm1', permission: decision(permission, 'allow', { targetVersion: undefined }) }, /permission_version_mismatch/],
  ];
  for (const [name, body, expected] of cases) {
    const h = makeHarness();
    h.seed('m1', ask);
    await assert.rejects(() => h.controller(body), expected, name);
    assert.equal(h.submissions.length, 0, name);
    assert.equal(h.runs.length, 0, name);
    assert.equal(h.readAsk('m1').status, 'pending', name);
    assert.equal(h.permissions.get(permission.requestId).status, 'pending', name);
  }

  // A rejected send releases its in-flight slot, so a valid retry succeeds.
  const h = makeHarness();
  h.seed('m1', ask);
  await assert.rejects(() => h.controller({ text: '允许', askId: 'm1' }), /permission_decision_required/);
  await h.controller({ text: '允许', askId: 'm1', permission: decision(permission, 'allow') });
  assert.equal(h.submissions.length, 1);
  assert.equal(h.runs.length, 1);
  assert.equal(h.permissions.get(permission.requestId).status, 'claimed');
}

// Record must belong to the same message; decision source must match the card.
{
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  const h = makeHarness();
  h.seed('m2', ask, { register: false });
  h.permissions.create({ messageId: 'm1', permission, nowMs: base });
  await assert.rejects(() => h.controller({ text: '允许', askId: 'm2', permission: decision(permission) }), /permission_missing/);
  assert.equal(h.submissions.length, 0);

  const wrongSource = makeHarness({ sourceSession: 's2' });
  wrongSource.seed('m1', ask);
  await assert.rejects(() => wrongSource.controller({ text: '允许', askId: 'm1', permission: decision(permission) }), /permission_source_mismatch/);
  assert.equal(wrongSource.submissions.length, 0);
  assert.equal(wrongSource.permissions.get(permission.requestId).status, 'pending');
}

// A tampered UI payload cannot change the action or params executed.
{
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  const h = makeHarness();
  const store = fakeStore(target());
  h.seed('m1', ask);
  const tampered = {
    ...decision(permission, 'allow'),
    action: 'delete_deliverable',
    params: { id: 'f1' },
  };
  await h.controller({ text: '允许', askId: 'm1', permission: tampered });
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].permission.action, 'move_deliverable');
  assert.deepEqual(h.runs[0].permission.params, { id: 'f1', folder: 'Trash' });
  assert.equal(h.permissions.get(permission.requestId).action, 'move_deliverable');
  await coordinate(h.runs[0], {
    client: scriptedClient([textEvents('已移动')]),
    input: [{ role: 'user', content: '允许' }],
    check() {},
    files: { store },
    onPermissionOutcome(requestId, outcome, result) {
      assert.equal(requestId, permission.requestId);
      assert.equal(h.permissions.finish(requestId, outcome, result, h.time.now), true);
    },
  }, () => {});
  assert.deepEqual(store.calls, [['moveFile', { id: 'f1', folder: 'Trash' }]]);
  assert.equal(store.rows.get('f1').folder, 'Trash');
  const record = h.permissions.get(permission.requestId);
  assert.equal(record.status, 'completed');
  assert.equal(record.outcome, 'executed');
  assert.match(JSON.stringify(record.result), /f1/);
}

// Claim enforces every bound field and the expiry boundary; the store marks
// an expired request so it cannot be claimed later.
{
  const db = new DatabaseSync(':memory:');
  const time = { now: base };
  const store = createPermissionStore({ db, now: () => time.now });
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  store.create({ messageId: 'm1', permission, nowMs: base });
  const actor = { kind: 'main', sessionId: 's1', runId: 'r1' };
  const baseClaim = {
    requestId: permission.requestId,
    messageId: 'm1',
    schemaVersion: 1,
    decision: 'allow',
    digest: permission.digest,
    targetVersion: permission.targetVersion,
    source: actor,
    nowMs: base + 1,
  };
  assert.throws(() => store.claim({ ...baseClaim, messageId: 'm2' }), /permission_message_mismatch/);
  assert.throws(() => store.claim({ ...baseClaim, schemaVersion: 2 }), /permission_schema_mismatch/);
  assert.throws(() => store.claim({ ...baseClaim, digest: '0'.repeat(64) }), /permission_digest_mismatch/);
  assert.throws(() => store.claim({ ...baseClaim, targetVersion: 'stale' }), /permission_version_mismatch/);
  assert.throws(() => store.claim({ ...baseClaim, source: { kind: 'main', sessionId: 's2', runId: 'r1' } }), /permission_source_mismatch/);
  assert.throws(() => store.claim({ ...baseClaim, decision: 'yes' }), /permission_decision_invalid/);
  assert.equal(store.get(permission.requestId).status, 'pending');
  assert.throws(() => store.claim({ ...baseClaim, nowMs: permission.expiresAt }), /permission_expired/);
  const expired = store.get(permission.requestId);
  assert.equal(expired.status, 'completed');
  assert.equal(expired.outcome, 'expired');
  assert.equal(expired.decision, null);
  assert.throws(() => store.claim({ ...baseClaim, nowMs: permission.expiresAt + 1 }), /permission_closed/);

  const duplicate = permissionCardFor(base, { requestId: permission.requestId });
  assert.equal(store.create({ messageId: 'm1', permission: duplicate, nowMs: base }).requestId, permission.requestId);
  assert.throws(() => store.create({
    messageId: 'm1',
    permission: { ...duplicate, params: { id: 'f1', folder: 'Other' }, digest: permissionDigest('move_deliverable', { id: 'f1', folder: 'Other' }) },
    nowMs: base,
  }), /permission_duplicate_conflict/);
  assert.throws(() => store.create({ messageId: 'm1', permission: { ...askFor(permission).permission, action: 'x' }, nowMs: base }), /permission_card_invalid/);
}

// One-time claim: an allow claim blocks any second claim; denial closes too.
{
  const db = new DatabaseSync(':memory:');
  const store = createPermissionStore({ db, now: () => base });
  const permission = permissionCardFor(base);
  store.create({ messageId: 'm1', permission, nowMs: base });
  const args = {
    requestId: permission.requestId, messageId: 'm1', schemaVersion: 1,
    digest: permission.digest, targetVersion: permission.targetVersion,
    source: { kind: 'main', sessionId: 's1', runId: 'r1' }, nowMs: base + 10,
  };
  const claimed = store.claim({ ...args, decision: 'allow' });
  assert.equal(claimed.status, 'claimed');
  assert.equal(claimed.decision, 'allow');
  assert.equal(claimed.claimedBy.runId, 'r1');
  assert.throws(() => store.claim({ ...args, decision: 'allow', nowMs: base + 11 }), /permission_closed/);
  assert.throws(() => store.claim({ ...args, decision: 'deny', nowMs: base + 12 }), /permission_closed/);
  assert.equal(store.finish(permission.requestId, 'executed', '{"ok":true}', base + 13), true);
  assert.equal(store.finish(permission.requestId, 'failed', '{"ok":false}', base + 14), false);
  assert.throws(() => store.finish(permission.requestId, 'weird', null, base + 15), /permission_outcome_invalid/);
  assert.equal(store.get(permission.requestId).outcome, 'executed');

  const deniedPermission = permissionCardFor(base);
  store.create({ messageId: 'm2', permission: deniedPermission, nowMs: base });
  const denied = store.claim({
    ...args, requestId: deniedPermission.requestId, messageId: 'm2',
    digest: deniedPermission.digest, decision: 'deny', nowMs: base + 1,
  });
  assert.equal(denied.status, 'completed');
  assert.equal(denied.outcome, 'denied');
  assert.equal(store.finish(deniedPermission.requestId, 'executed', null, base + 2), false);
  assert.throws(() => store.claim({
    ...args, requestId: deniedPermission.requestId, messageId: 'm2', digest: deniedPermission.digest, decision: 'allow',
  }), /permission_closed/);
}

// Restart recovery turns an interrupted allow into needs_review; it can never
// be replayed, and hydration projects the persisted outcome.
{
  const db = new DatabaseSync(':memory:');
  const first = createPermissionStore({ db, now: () => base });
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  first.create({ messageId: 'm1', permission, nowMs: base });
  first.claim({
    requestId: permission.requestId, messageId: 'm1', schemaVersion: 1,
    decision: 'allow', digest: permission.digest, targetVersion: permission.targetVersion,
    source: { kind: 'main', sessionId: 's1', runId: 'r1' }, nowMs: base + 5,
  });
  const recovered = first.recoverInterrupted(base + 1000);
  assert.equal(recovered, 1);
  assert.equal(first.recoverInterrupted(base + 2000), 0);
  const record = first.get(permission.requestId);
  assert.equal(record.status, 'completed');
  assert.equal(record.outcome, 'needs_review');
  assert.equal(record.completedAt, base + 1000);
  assert.equal(first.finish(permission.requestId, 'executed', null, base + 1001), false);

  const projected = projectPermissionAsk(ask, record, base + 1002);
  assert.equal(projected.status, 'answered');
  assert.equal(projected.permission.decision, 'allow');
  assert.equal(projected.permission.outcome, 'needs_review');
  assert.equal(projected.permission.requestId, permission.requestId);

  const restarted = makeHarness();
  restarted.permissions.create({ messageId: 'm1', permission, nowMs: base });
  // Seed the same claimed row state from another store: claim then reopen.
  restarted.permissions.claim({
    requestId: permission.requestId, messageId: 'm1', schemaVersion: 1,
    decision: 'allow', digest: permission.digest, targetVersion: permission.targetVersion,
    source: { kind: 'main', sessionId: 's1', runId: 'r1' }, nowMs: base + 5,
  });
  restarted.time.now = base + 1000;
  restarted.permissions.recoverInterrupted(restarted.time.now);
  const state = projectPermissionAsk(askFor(permission), restarted.permissions.get(permission.requestId), restarted.time.now);
  restarted.seed('m1', state, { register: false });
  await assert.rejects(
    () => restarted.controller({ text: '允许', askId: 'm1', permission: decision(permission) }),
    /permission_closed|permission_decision_required|permission_card_invalid/,
  );
  assert.equal(restarted.submissions.length, 0);
}

// A submit failure after claiming allow marks the request needs_review.
{
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  const h = makeHarness({
    submitText: async () => { throw Error('submit_failed'); },
  });
  h.seed('m1', ask);
  await assert.rejects(() => h.controller({ text: '允许', askId: 'm1', permission: decision(permission) }), /submit_failed/);
  assert.equal(h.runs.length, 1);
  const record = h.permissions.get(permission.requestId);
  assert.equal(record.status, 'completed');
  assert.equal(record.outcome, 'needs_review');
  assert.equal(record.decision, 'allow');
  const projected = projectPermissionAsk(h.readAsk('m1'), record, h.time.now);
  assert.equal(projected.permission.outcome, 'needs_review');
  assert.equal(projected.status, 'answered');
}

// projectPermissionAsk reflects decision and timestamps from the record.
{
  const db = new DatabaseSync(':memory:');
  const store = createPermissionStore({ db, now: () => base });
  const permission = permissionCardFor(base);
  const ask = askFor(permission);
  store.create({ messageId: 'm1', permission, nowMs: base });
  const pending = projectPermissionAsk(ask, store.get(permission.requestId), base + 10);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.permission.requestId, permission.requestId);
  const late = projectPermissionAsk(ask, store.get(permission.requestId), permission.expiresAt);
  assert.equal(late.status, 'skipped');
  assert.equal(late.skippedAt, permission.expiresAt);
  store.claim({
    requestId: permission.requestId, messageId: 'm1', schemaVersion: 1,
    decision: 'deny', digest: permission.digest, targetVersion: permission.targetVersion,
    source: { kind: 'main', sessionId: 's1', runId: 'r1' }, nowMs: base + 20,
  });
  const decided = projectPermissionAsk(ask, store.get(permission.requestId), base + 30);
  assert.equal(decided.status, 'answered');
  assert.equal(decided.permission.decision, 'deny');
  assert.equal(decided.permission.outcome, 'denied');
  assert.equal(decided.answeredAt, base + 20);
}

console.log('PASS: P2b structured permission decisions persisted, bounded, one-time and restart-safe');

// The host decision, tool result and model continuation have separate clocks.
{
  const {permissionReceipt} = await import('./bunny-permissions.mjs');
  const tool = Promise.withResolvers(), model = Promise.withResolvers();
  let executions = 0;
  const h = makeHarness({ submitText: async () => {
    await tool.promise;
    if (h.runs.at(-1).permission.allow) executions++;
    return { completion: model.promise };
  } });
  const a = permissionCardFor(base), b = permissionCardFor(base);
  h.seed('a', askFor(a));

  const approve = {text:'允许',askId:'a',permission:decision(a),acknowledge:true};
  await assert.rejects(h.controller({...approve, file:{}}), /invalid_send/);
  const result = await Promise.race([h.controller({...approve,timezone:'Asia/Shanghai'}),new Promise(r=>setImmediate(()=>r('blocked')))]);
  assert.equal(result.accepted,true,'approval blocked on tool');
  const owner = {...a.source, requestId:a.requestId, askId:'a'};
  const query = () => permissionReceipt(h.permissions.get(a.requestId),owner,h.time.now);
  assert.deepEqual(query(),result);
  assert.throws(()=>permissionReceipt(h.permissions.get(a.requestId),{...owner,askId:'b'},h.time.now),/missing/);
  assert.equal(executions,0);
  await assert.rejects(h.controller(approve),/closed/);
  tool.resolve();
  await new Promise(r=>setImmediate(r));
  h.permissions.finish(a.requestId,'executed',null,h.time.now);
  h.time.now += 60_000;
  assert.equal(query().outcome,'executed');
  model.reject(Error('later_model_failure'));
  await new Promise(r=>setImmediate(r));
  assert.equal(h.permissions.get(a.requestId).outcome,'executed');
  const freshB = permissionCardFor(h.time.now,{requestId:b.requestId});
  h.seed('b',askFor(freshB));
  await h.controller({text:'拒绝',askId:'b',permission:decision(freshB,'deny'),acknowledge:true});
  await new Promise(r=>setImmediate(r));
  assert.equal(h.permissions.get(b.requestId).outcome,'denied');
  assert.equal(executions,1);
  h.db.close();
}

// Accept while generating without replacing the current model's turn.
{
  const {createApprovalQueue} = await import('./bunny-preview.mjs');
  let busy = true;
  const queue = createApprovalQueue(() => busy);
  const h = makeHarness({scheduleApproval:queue.schedule});
  function submit(id) {
    const card = permissionCardFor(h.time.now);
    h.seed(id, askFor(card));
    return {card,body:{text:'允许',askId:id,permission:decision(card),acknowledge:true}};
  }
  const a = submit('a'), b = submit('b');
  assert.equal((await h.controller(a.body)).accepted,true);
  assert.equal((await h.controller(b.body)).accepted,true);
  assert.equal(h.runs.length,0);
  busy = false;
  queue.advance();
  assert.equal(h.runs.length,1);
  queue.cancel();
  queue.advance();
  assert.equal(h.runs.length,1);
  assert.equal(h.permissions.get(b.card.requestId).outcome,'queue_cancelled');
  await assert.rejects(h.controller(b.body),/closed/);
  busy = true;
  const c = submit('c');
  await h.controller(c.body);
  h.time.now += 60001;
  busy = false;
  queue.advance();
  assert.equal(h.runs.length,1);
  assert.equal(h.permissions.get(c.card.requestId).outcome,'queue_expired');
  const d = submit('d');
  assert.equal(h.permissions.revoke(d.card.requestId,'other'),false);
  assert.equal(h.permissions.revoke(d.card.requestId,'d'),true);
  await assert.rejects(h.controller(d.body),/closed/);
  assert.equal(projectPermissionAsk(askFor(d.card),h.permissions.get(d.card.requestId),h.time.now).status,'skipped');
  h.db.close();
}

// A stop during asynchronous model selection invalidates the in-flight decision.
{
  let epoch = 0;
  const h = makeHarness({approvalEpoch:()=>epoch});
  const card = permissionCardFor(base);
  h.seed('stale',askFor(card));
  const pending = h.controller({text:'允许',askId:'stale',permission:decision(card),acknowledge:true});
  epoch++;
  await assert.rejects(pending,/permission_closed/);
  assert.equal(h.submissions.length,0);
  h.db.close();
}

// A previous mode cannot authorize a late automatic reply. The original
// request stays pending and an explicit decision remains possible.
{
  const h=makeHarness();
  const card=permissionCardFor(base);
  h.seed('changed',askFor(card));
  const body={text:'允许',askId:'changed',permission:decision(card),acknowledge:true};
  await assert.rejects(h.controller({...body,automaticMode:'bypassPermissions'}),/permission_changed/);
  assert.equal(h.submissions.length,0);
  assert.equal(h.permissions.get(card.requestId).status,'pending');
  assert.equal((await h.controller({...body,automaticMode:'default'})).accepted,true);
  h.db.close();
}

// An account change invalidates the entire old generation, even if a later
// account uses the same main session. A fresh request still progresses.
{
  const {createApprovalQueue}=await import('./bunny-preview.mjs');
  let busy=true, account='a';
  const queue=createApprovalQueue(()=>busy);
  const h=makeHarness({scope:()=>account,scheduleApproval:queue.schedule});
  async function approve(id) {
    const card=permissionCardFor(base,{source:{kind:'main',sessionId:'s1',runId:id,accountScope:account}});
    h.seed(id,askFor(card));
    const response=await h.controller({text:'允许',askId:id,permission:decision(card),acknowledge:true});
    assert.equal(response.accepted,true);
    return card.requestId;
  }
  const old=[await approve('x'),await approve('y')];
  account='b';
  await approve('z');
  busy=false;
  queue.advance();
  await new Promise(resolve=>setImmediate(resolve));
  for (const id of old) assert.equal(h.permissions.get(id).outcome,'queue_cancelled');
  assert.equal(h.runs.length,1);
  h.db.close();
}
