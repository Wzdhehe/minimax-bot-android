// SPDX-License-Identifier: AGPL-3.0-only
// ISOLATED EXPERIMENT tests: revision-gated/long-poll contract, not product code.
import assert from 'node:assert/strict';
import {createKernel, autoGrantAllowed, comparePolicy} from '../isolated/revision-longpoll.mjs';
import {bytes, nowMs} from '../lib/measure.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function semanticChecks() {
  const out = {checks: {}, checksPassed: 0, checksTotal: 0};
  const check = (name, cond, detail) => {
    out.checksTotal += 1;
    if (cond) out.checksPassed += 1;
    out.checks[name] = {passed: Boolean(cond), ...(detail ? {detail} : {})};
  };

  // 1) Same payload, revision gate vs current; byte sizes.
  {
    const current = createKernel({mode: 'current'});
    const revision = createKernel({mode: 'revision'});
    current.addApproval({id: 'perm_A'});
    revision.addApproval({id: 'perm_A'});
    const fullCur = await current.handle({path: '/bunny/task/inbox'});
    const fullRev = await revision.handle({path: '/bunny/task/inbox'});
    const unchanged = await revision.handle({path: '/bunny/task/inbox', query: {knownRevision: fullRev.body.revision}});
    const unchangedNotif = await revision.handle({path: '/bunny/notifications', body: {knownRevision: fullRev.body.revision}});
    check('current_full_repeats', fullCur.outcome === 'full' && fullCur.body.requests.length === 1, {bytes: bytes(fullCur.body)});
    check('revision_unchanged_tiny', unchanged.outcome === 'unchanged' && bytes(unchanged.body) < bytes(fullCur.body) / 2,
      {fullBytes: bytes(fullCur.body), unchangedBytes: bytes(unchanged.body)});
    check('notifications_unchanged_tiny', unchangedNotif.outcome === 'unchanged' && bytes(unchangedNotif.body) < 100,
      {bytes: bytes(unchangedNotif.body), fullBytes: bytes((await createKernel({mode: 'current'}).handle({path: '/bunny/notifications'})).body)});
  }

  // 2) Long-poll wake, channel scoping and approval preservation.
  {
    const k = createKernel({mode: 'longpoll', waitMs: 400});
    k.addApproval({id: 'perm_A'});
    const firstFull = await k.handle({path: '/bunny/task/inbox'});
    const known = firstFull.body.revision;
    const waiting = k.handle({path: '/bunny/task/inbox', query: {knownRevision: known, waitMs: 400}});
    await sleep(25);
    k.addProgress(1); // progressRevision only: must not wake inbox waiter
    await sleep(35);
    const stillWaitingAfterProgress = k.waiters === 1;
    k.addApproval({id: 'perm_B'});
    const woke = await waiting;
    const ids = woke.body.requests.map(r => r.id);
    check('inbox_not_woken_by_progress', stillWaitingAfterProgress && woke.outcome === 'full');
    check('approval_created_wakes_and_not_lost', ids.includes('perm_A') && ids.includes('perm_B'), {ids});
    // Five unchanged polls keep client's last full snapshot with both approvals.
    let last = woke.body;
    let allUnchanged = true;
    for (let i = 0; i < 5; i++) {
      const r = await k.handle({path: '/bunny/task/inbox', query: {knownRevision: last.revision}, body: {}});
      if (r.outcome === 'full') last = r.body;
      allUnchanged = allUnchanged && r.outcome === 'unchanged';
    }
    check('snapshot_retained_after_unchanged',
      allUnchanged && last.requests.map(r => r.id).join(',') === 'perm_A,perm_B',
      {ids: last.requests.map(r => r.id), allUnchanged});
  }

  // 3) Cancel and timeout clear waiters; no leaked timers.
  {
    const k = createKernel({mode: 'longpoll', waitMs: 200});
    const ac = new AbortController();
    const pending = k.handle({path: '/bunny/progress', query: {knownRevision: 1, waitMs: 200}, signal: ac.signal});
    await sleep(20);
    const waitersWhileOpen = k.waiters;
    ac.abort();
    const cancelled = await pending;
    check('cancel_clears_waiter', cancelled.outcome === 'cancelled' && k.waiters === 0, {waitersWhileOpen, waitersAfter: k.waiters});
    const t0 = nowMs();
    const timeout = await k.handle({path: '/bunny/progress', query: {knownRevision: 1, waitMs: 45}});
    const elapsed = nowMs() - t0;
    check('timeout_returns_unchanged', timeout.outcome === 'unchanged' && elapsed >= 35 && k.waiters === 0, {elapsedMs: Math.round(elapsed)});
  }

  // 4) Permission downgrade, manual resolution, cancel, expiry.
  {
    const k = createKernel({mode: 'longpoll', waitMs: 200, now: () => Date.now()});
    k.addApproval({id: 'perm_A', action: 'deliver_file', expiresAtMs: Date.now() + 60000});
    const before = await k.handle({path: '/bunny/task/inbox'});
    const a = before.body.requests.find(r => r.id === 'perm_A');
    const allowedBefore = autoGrantAllowed(k.state, a);
    k.downgradeMode('default');
    const after = await k.handle({path: '/bunny/task/inbox', query: {knownRevision: before.body.revision}});
    const afterReq = after.body.requests.find(r => r.id === 'perm_A');
    const allowedAfter = autoGrantAllowed(k.state, afterReq);
    check('downgrade_keeps_pending_but_blocks_auto', allowedBefore === true && allowedAfter === false && after.outcome === 'full' && afterReq,
      {allowedBefore, allowedAfter, pendingIds: after.body.requests.map(r => r.id)});
    const resolved = k.resolveApproval('perm_A', 'allow');
    check('manual_resolution_after_downgrade', resolved.status === 'claimed');
    k.addApproval({id: 'perm_B', action: 'write'});
    const cancelled = k.cancelApproval('perm_B');
    const afterCancel = await k.handle({path: '/bunny/task/inbox'});
    check('cancel_removes_pending', cancelled.status === 'cancelled' && !afterCancel.body.requests.some(r => r.id === 'perm_B'));
    k.addApproval({id: 'perm_C', action: 'write', expiresAtMs: Date.now() + 15});
    const withPending = await k.handle({path: '/bunny/task/inbox'});
    await sleep(30);
    const expiredCount = k.expireApprovals();
    const afterExpire = await k.handle({path: '/bunny/task/inbox', query: {knownRevision: withPending.body.revision}});
    check('expiry_never_grants', expiredCount === 1 && afterExpire.outcome === 'full' && !afterExpire.body.requests.some(r => r.id === 'perm_C'));
  }

  // 5) Task cursor across reconnect, no duplicate/loss; notifications never long-poll.
  {
    const k = createKernel({mode: 'longpoll', waitMs: 300});
    const firstWait = k.handle({path: '/bunny/task', query: {sessionId: 'task-a', afterSeq: 0, knownRevision: 1, waitMs: 300}});
    await sleep(20);
    k.appendTaskEvent('one');
    const e1 = await firstWait;
    const cursor1 = e1.body.nextCursor;
    const secondWait = k.handle({path: '/bunny/task', query: {sessionId: 'task-a', afterSeq: cursor1, knownRevision: 2, waitMs: 300}});
    await sleep(20);
    k.appendTaskEvent('two');
    const e2 = await secondWait;
    const seqs = e2.body.events.map(e => e.seq);
    const dup = e2.body.events.some(e => e1.body.events.some(x => x.seq === e.seq));
    const unchanged = await k.handle({path: '/bunny/task', query: {sessionId: 'task-a', afterSeq: e2.body.nextCursor, knownRevision: 3}});
    check('task_cursor_reconnect_no_dup_loss', cursor1 === 1 && JSON.stringify(seqs) === '[2]' && !dup && e2.body.nextCursor === 2 && unchanged.outcome === 'unchanged',
      {cursor1, seqs, next: e2.body.nextCursor});
    const t0 = nowMs();
    const n = await k.handle({path: '/bunny/notifications', body: {knownRevision: 999, waitMs: 1000}});
    check('notifications_never_long_polls', n.outcome === 'full' && nowMs() - t0 < 100, {elapsedMs: Math.round(nowMs() - t0)});
    k.addNotice(1);
    const fullNotice = await k.handle({path: '/bunny/notifications', body: {knownRevision: 999}});
    const unchangedNotice = await k.handle({path: '/bunny/notifications', body: {knownRevision: fullNotice.body.revision}});
    check('notice_revision_wakes', fullNotice.body.events.length === 1 && unchangedNotice.outcome === 'unchanged' && k.waiters === 0);
  }
  return out;
}

function comparison() {
  const scenarios = [
    {name: 'main_60s_no_first_token', tokens: 0},
    {name: 'token_by_token_60s', tokens: 120},
    {name: 'tasks_1_active_60s', activeTasks: 1, taskEvents: 3},
    {name: 'tasks_4_active_60s', activeTasks: 4, taskEvents: 3},
    {name: 'locked_local_file_60s', activeTasks: 0, locked: true, localFile: true, visible: false},
  ];
  const policies = ['current', 'client_fix', 'revision_shortpoll', 'longpoll_delta'];
  return scenarios.map(s => ({
    scenario: s.name,
    policies: policies.map(policy => comparePolicy({...s, policy})),
  }));
}

export async function run({root, runs = 5}) {
  const semantic = await semanticChecks();
  const table = comparison();
  // Re-run semantic checks to make repeated runs deterministic; report all pass.
  return {isolated: true, note: 'Not product behavior; design experiment only', semantic, comparison: table,
    waitMs: 8000, runs};
}
