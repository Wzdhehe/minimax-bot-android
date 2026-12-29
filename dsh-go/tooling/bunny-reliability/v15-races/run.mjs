// SPDX-License-Identifier: AGPL-3.0-only
// V15 races independent QA runner. Product modules are loaded from --root;
// synthetic data, scripted model and in-process task/ingress boundaries only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadModules, load, makeClock, createShared, createMainWorld, createTaskWorld,
  makeCard, askFor, approvalBody, flush, waitFor, BASE,
} from './lib/fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const ROOT = path.resolve(flag('root', path.resolve(HERE, '../../../..')));
const OFFICIAL = path.resolve(flag('official', '/workspace/v14/official-src'));
const EXPECTED_HEAD = flag('expect-head', null);
const OUT = path.resolve(flag('out', path.join(ROOT, 'docs/research/v15-races/evidence/results.json')));
const BASELINE_SHA = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
const OFFICIAL_SHA = '83d6ef829e74471eef2ab0adfac9fad361c71967';
const TOL = 5;

function git(root, argv) {
  try {
    return execFileSync('git', ['-C', root, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}
function readRel(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
  catch { return null; }
}
function lineOf(rel, pattern) {
  const text = readRel(rel);
  if (text === null) return null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (pattern.test(lines[i])) return i + 1;
  return null;
}
function lineNumbers(rel, pattern) {
  const text = readRel(rel);
  if (text === null) return [];
  const lines = text.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) if (pattern.test(lines[i])) found.push(i + 1);
  return found;
}

const mods = await loadModules(ROOT);
const TTL = mods.actions.PERMISSION_TTL_MS;
const cases = [];
const defects = [];
const observations = [];
const evidenceRefs = [];

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pass = actual => ({ ok: true, actual });
const fail = (actual, error = 'assertion_mismatch') => ({ ok: false, actual, error });
const ensure = (cond, actual, error = 'assertion_mismatch') => cond ? pass(actual) : fail(actual, error);
async function caseFn(def) {
  const base = { id: def.id, suite: def.suite, title: def.title, expected: def.expected ?? null,
    evidence: def.evidence ?? null };
  if (def.status) {
    cases.push({ ...base, status: def.status, actual: def.actual ?? null, error: def.error ?? null });
    return;
  }
  try {
    const out = await def.run();
    if (out && out.ok === false) {
      cases.push({ ...base, status: 'FAIL', actual: out.actual ?? null, error: out.error ?? 'assertion_mismatch' });
      if (def.defect) defects.push({ ...def.defect, caseId: def.id, actual: out.actual ?? null });
    } else {
      cases.push({ ...base, status: 'PASS', actual: out?.actual ?? out ?? null, error: null });
    }
    if (def.observation) observations.push({ ...def.observation, caseId: def.id });
  } catch (error) {
    cases.push({ ...base, status: 'FAIL', actual: null, error: String(error?.message ?? error) });
    if (def.defect) defects.push({ ...def.defect, caseId: def.id, actual: { thrown: String(error?.message ?? error) } });
    if (def.observation) observations.push({ ...def.observation, caseId: def.id });
  }
}
const attempt = async fn => {
  try { return { ok: true, value: await fn() }; }
  catch (error) { return { ok: false, error: error?.message ?? String(error) }; }
};

// ---------------------------------------------------------------------------
// S0 environment, baseline, static wiring and official reference
// ---------------------------------------------------------------------------
const head = git(ROOT, ['rev-parse', 'HEAD']);
const tree = git(ROOT, ['rev-parse', 'HEAD^{tree}']);
const branch = git(ROOT, ['rev-parse', '--abbrev-ref', 'HEAD']);
const baselineResolved = git(ROOT, ['rev-parse', '--verify', BASELINE_SHA + '^{commit}']);
const baselineTree = baselineResolved ? git(ROOT, ['rev-parse', BASELINE_SHA + '^{tree}']) : null;
const statusShort = git(ROOT, ['status', '--short']) ?? '';
const worktreeStatus = statusShort.split('\n').filter(Boolean);
const toolchain = {};
for (const tool of ['flutter', 'dart', 'gradle', 'java', 'javac', 'kotlinc', 'adb']) {
  try { toolchain[tool] = execFileSync('bash', ['-lc', 'command -v ' + tool], { encoding: 'utf8' }).trim() || null; }
  catch { toolchain[tool] = null; }
}
const nodeVersion = process.version;

await caseFn({ id: 'env:baseline-commit', suite: 'environment', title: 'V14 固定基线提交与 tree 可解析',
  expected: { baseline: BASELINE_SHA, tree: 'c85bf86b74d37ea5595a85c67500aeea2f1d77e2' },
  run: async () => {
    const actual = { baseline: baselineResolved, tree: baselineTree };
    return ensure(actual.baseline === BASELINE_SHA && actual.tree === 'c85bf86b74d37ea5595a85c67500aeea2f1d77e2', actual);
  } });
await caseFn({ id: 'env:head', suite: 'environment', title: '被测工作树 HEAD / branch 记录',
  expected: EXPECTED_HEAD ? { head: EXPECTED_HEAD } : { head: BASELINE_SHA },
  run: async () => {
    const actual = { head, tree, branch, node: nodeVersion };
    if (EXPECTED_HEAD) return ensure(head === EXPECTED_HEAD, actual);
    return ensure(head === BASELINE_SHA, actual);
  } });
await caseFn({ id: 'env:worktree-status', suite: 'environment', title: '工作树改动仅限本组允许目录与只读依赖链接',
  expected: { allowed: ['dsh-go/tooling/bunny-reliability/v15-races/', 'docs/research/v15-races/'] },
  run: async () => {
    const bad = worktreeStatus.filter(line => {
      const p = line.slice(3).replace(/^"|"$/g, '');
      return !(p.startsWith('dsh-go/tooling/bunny-reliability/v15-races/') ||
        p.startsWith('docs/research/v15-races/') ||
        p === 'dsh-go/tooling/mobile-runtime-bundle/node_modules' ||
        p === 'dsh-go/tooling/bunny-plugins/node_modules');
    });
    return ensure(bad.length === 0, { status: worktreeStatus, disallowed: bad });
  } });
await caseFn({ id: 'env:toolchain', suite: 'environment', title: '宿主工具链探测',
  expected: { note: '缺失项决定 BLOCKED 范围' },
  run: async () => pass({ node: nodeVersion, arch: process.arch, platform: process.platform, toolchain }) });

const staticCases = [
  ['static:main-ledger-single-latch', 'dsh-go/app/lib/bunny/bunny_permission_panel.dart',
    { inflight: /_inflight = <String>\{\}/, closed: /_closed = <String>\{\}/,
      latch: /if \(closed\(id\) \|\| !_inflight\.add\(id\)\) throw StateError\('permission_closed'\);/,
      receipt: /call\('permission', \{'op': 'receipt', \.\.\.owner\}\)/ },
    'Flutter ApprovalLedger 同一 requestId 单飞锁与 /permission receipt 对账'],
  ['static:main-owner-askid', 'dsh-go/app/lib/bunny/bunny_home.dart',
    { acknowledge: /'acknowledge': true/, owner: /\{'requestId': permission\['requestId'\], 'askId': id\}/ },
    '主聊审批发送携带 acknowledge 与 askId 归属'],
  ['static:task-owner-session', 'dsh-go/app/lib/bunny/bunny_permission_panel.dart',
    { owner: /final owner = \{'sessionId': request\.sessionId, 'requestId': request\.requestId\};/,
      route: /ApprovalLedger\.shared\.decide\(call, 'task\/permission'/,
      deadline: /r\.permissionExpiresAtMs > 0 && r\.permissionExpiresAtMs < r\.expiresAtMs \? r\.permissionExpiresAtMs : r\.expiresAtMs/ },
    '任务审批 owner 绑定 sessionId+requestId 与权限到期时间'],
  ['static:preview-queue-expiry', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
    { queue: /export function createApprovalQueue\(busy\)/,
      expired: /expired: \(\) => now\(\) >= claimed\.expiresAt/,
      cancelFinish: /if \(permission\.allow\) permissions\.finish\(claimed\.requestId, reason, null, now\(\)\);/,
      ack: /if \(claimed && body\.acknowledge === true\)/ },
    '主聊审批 FIFO 超时/取消落库以及 acknowledge 先回执'],
  ['static:server-receipt-owner', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
    { owner: /const owner = body\.askId != null/,
      receipt: /permissionReceipt\(permissions\.get\(body\.requestId\), \{\.\.\.owner/,
      mainKind: /kind:'main'/ },
    '服务端 /permission receipt 按 askId/sessionId 分主聊与任务归属'],
  ['static:permission-store-contract', 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs',
    { table: /CREATE TABLE IF NOT EXISTS preview_permission_requests/,
      pendingOnlyClaim: /WHERE request_id=\? AND status='pending' AND expires_at > \?/,
      finishClaimedAllow: /WHERE request_id=\? AND status='claimed' AND decision='allow'/,
      recover: /SET status='completed', outcome='needs_review', completed_at=\? WHERE status='claimed'/ },
    '权限表一次性 claim、TTL、finish 与重启 needs_review 约束'],
  ['static:task-resolve-owner', 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs',
    { sessionCheck: /sessionId !== undefined && sessionId !== request\.sessionId/,
      versionCheck: /version !== undefined && version !== request\.version\)\) throw failure\('bunny_task_request_mismatch'\)/,
      claim: /claimed = claimPermission\(\{ request: projection, ask: cloneJson\(ask\), decision, nowMs: timestamp \}\)/,
      input: /store\.inputInsert\(\{/,
      queueId: /queueKey\('task-permission', request\.sessionId, requestId\)/ },
    '任务审批 resolvePermission 版本/归属校验与持久输入队列'],
  ['static:task-queued-ttl-check', 'dsh-go/tooling/android-node-probe/bunny-actions.mjs',
    { checkClaim: /if \(run\.permission\.allow && checkClaim && !checkClaim\(run\.permission\)\)/,
      queueExpired: /onPermissionOutcome\?\.\(run\.permission\.requestId,'queue_expired',null\);/ },
    '任务已批准排队超 TTL 时在执行前复核并记 queue_expired'],
  ['static:task-cancel-no-settle', 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs',
    { cancelRequests: /store\.cancelSessionRequests\(sessionId, timestamp\)/,
      cancelInputs: /store\.cancelPendingInputs\(sessionId, timestamp\)/ },
    '任务取消路径取消任务请求与待发输入（未调用权限存储撤销/结算）'],
];
for (const [id, rel, patterns, title] of staticCases) {
  await caseFn({ id, suite: 'staticWiring', title, expected: Object.keys(patterns),
    evidence: [{ file: rel, lines: lineNumbers(rel, /./).slice(0, 0) }],
    run: async () => {
      const text = readRel(rel);
      if (text === null) return fail({ missingFile: rel }, 'file_missing');
      const found = {};
      const missing = [];
      for (const [key, pattern] of Object.entries(patterns)) {
        const ln = lineOf(rel, pattern);
        found[key] = ln;
        if (!ln) missing.push(key);
      }
      return ensure(missing.length === 0, { file: rel, lines: found, missing },
        missing.length ? 'pattern_missing:' + missing.join(',') : 'assertion_mismatch');
    } });
}

// Verify task cancel path really has no permission settlement call.
await caseFn({ id: 'static:task-cancel-window', suite: 'staticWiring',
  title: '静态核对 cancelTask 函数窗口内没有 permissions.revoke/finish 调用',
  expected: { revokeOrFinishCalls: 0 }, evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1688-1768' }],
  run: async () => {
    const rel = 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs';
    const text = readRel(rel) ?? '';
    const lines = text.split('\n');
    const start = lines.findIndex(line => /async function cancelTask\(/.test(line));
    if (start < 0) return fail({ missing: 'cancelTask' }, 'cancelTask_not_found');
    let depth = 0, found = false, end = start;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i]) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      end = i;
      if (i > start && depth <= 0) break;
    }
    const windowText = lines.slice(start, end + 1).join('\n');
    found = /permissions?\.(revoke|finish)|readPermission|claimPermission/.test(windowText);
    return ensure(!found, { startLine: start + 1, endLine: end + 1, hasPermissionSettlement: found });
  } });

await caseFn({ id: 'static:permission-no-account-column', suite: 'staticWiring',
  title: '权限表无账号列；跨账号隔离依赖外层独立存储与 source.sessionId 校验',
  expected: { noAccountColumn: true }, evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '53-73' }],
  run: async () => {
    const rel = 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs';
    const text = readRel(rel) ?? '';
    const start = text.indexOf('CREATE TABLE IF NOT EXISTS preview_permission_requests');
    const ddl = start >= 0 ? text.slice(start, text.indexOf(')', start) + 1) : '';
    const hasAccount = /account|owner_uid|generation/i.test(ddl);
    return ensure(Boolean(ddl) && !hasAccount, { ddlHasAccountColumn: hasAccount, ddlLine: lineOf(rel, /CREATE TABLE IF NOT EXISTS preview_permission_requests/) });
  } });

// Official read-only reference facts.
const officialHead = fs.existsSync(OFFICIAL) ? git(OFFICIAL, ['rev-parse', 'HEAD']) : null;
await caseFn({ id: 'official:sha', suite: 'official', title: '官方参考源码固定 SHA 可访问',
  expected: { sha: OFFICIAL_SHA }, evidence: [{ file: 'MINIMAX-AI/minimax-code', lines: 'read-only local snapshot' }],
  run: async () => {
    if (!fs.existsSync(OFFICIAL)) return fail({ official: OFFICIAL, exists: false }, 'official_missing');
    return ensure(officialHead === OFFICIAL_SHA, { official: OFFICIAL, head: officialHead });
  } });
const officialRel = 'packages/local-runtime-v2/src/service/permission/approval.service.ts';
const officialFiles = {
  service: officialRel,
  helpers: 'packages/local-runtime-v2/src/service/permission/approval/permission-request-helpers.ts',
  contracts: 'packages/local-runtime-v2/src/service/permission/request-contracts.ts',
  origin: 'packages/local-runtime-v2/src/application/session/bunny-permission-ask-origin.ts',
};
const officialFacts = {};
for (const [key, rel] of Object.entries(officialFiles)) {
  const full = path.join(OFFICIAL, rel);
  const text = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  officialFacts[key] = text === null ? null : {
    lines: text.split('\n').length,
    fingerprintDedupe: rel.endsWith('permission-request-helpers.ts') ? /findPendingLocalPermissionRequest/.test(text) : null,
    claim: rel === officialRel ? /private claim\(record: LocalPermissionRequest\): boolean/.test(text) : null,
    replySkips: rel === officialRel ? /!this\.claim\(record\)/.test(text) : null,
    abortSession: rel === officialRel ? /abortSession\(sessionId: string\)/.test(text) : null,
    expiresAtField: /expiresAt/.test(text),
    ttlTimer: /setTimeout\(/.test(text),
    sqlite: /sqlite|Database/i.test(text),
  };
}
await caseFn({ id: 'official:approval-semantics', suite: 'official',
  title: '官方审批服务实证：内存 pending、指纹去重、claim 单次、session abort、无 TTL/SQLite',
  expected: { fingerprintDedupe: true, claim: true, abortSession: true, ttlTimer: false, sqlite: false },
  evidence: [{ file: officialRel, lines: '53-110, 132-184, 218-247, 343-365' },
    { file: officialFiles.helpers, lines: '38-69' }, { file: officialFiles.origin, lines: '82-127' }],
  run: async () => {
    const image = {
      service: { lines: officialFacts.service?.lines ?? null, claim: officialFacts.service?.claim, replySkips: officialFacts.service?.replySkips,
        abortSession: officialFacts.service?.abortSession, expiresAtField: officialFacts.service?.expiresAtField, ttlTimer: officialFacts.service?.ttlTimer,
        sqlite: officialFacts.service?.sqlite },
      helpers: { fingerprintDedupe: officialFacts.helpers?.fingerprintDedupe, expiresAtField: officialFacts.helpers?.expiresAtField },
      origin: { lines: officialFacts.origin?.lines, taskRoute: /taskRoute\(/.test(fs.readFileSync(path.join(OFFICIAL, officialFiles.origin), 'utf8')) },
      contracts: { expiresAtField: officialFacts.contracts?.expiresAtField },
    };
    const ok = image.service.claim === true && image.service.replySkips === true && image.service.abortSession === true &&
      image.helpers.fingerprintDedupe === true && image.service.ttlTimer === false && image.service.sqlite === false &&
      image.service.expiresAtField === false;
    return ensure(ok, image);
  } });

// ---------------------------------------------------------------------------
// S1 permission store direct races (real bunny-permissions + SQLite)
// ---------------------------------------------------------------------------
function directStore(opts = {}) {
  const clock = makeClock(opts.start ?? BASE);
  const shared = createShared({ mods, dbPath: opts.dbPath ?? ':memory:', clock });
  return { clock, shared };
}
function cardFor(shared, opts = {}) {
  return makeCard(mods, {
    source: { kind: 'main', sessionId: 'main-1' }, createdAt: shared.clock.now(),
    ...opts, ...(opts.store ? {} : {}),
  });
}
function claimArgs(shared, messageId, card, value = 'allow', nowMs = null, source = null) {
  return {
    requestId: card.requestId, messageId, schemaVersion: 1, decision: value,
    digest: card.digest, targetVersion: card.targetVersion,
    source: source ?? { kind: 'main', sessionId: 'main-1', runId: 'run-1' },
    nowMs: nowMs ?? shared.clock.now(),
  };
}

await caseFn({ id: 'store:ttl-before-exact-after', suite: 'permissionStore',
  title: '权限 store TTL 边界：expiresAt-1 可认领并执行；== expiresAt 过期；之后拒绝',
  expected: { before: 'claimed', exact: 'permission_expired', after: 'permission_closed' },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '145-188' }],
  run: async () => {
    const { shared } = directStore(); const db = shared.db; const perms = shared.permissions;
    const card = cardFor(shared, { requestId: 'perm_ttl-before-0001' });
    perms.create({ messageId: 'm1', permission: card, nowMs: shared.clock.now() });
    const claimed = perms.claim(claimArgs(shared, 'm1', card, 'allow', card.expiresAt - 1));
    const finished = perms.finish(card.requestId, 'executed', '{"ok":true}', card.expiresAt - 1);
    const finishAgain = perms.finish(card.requestId, 'failed', null, card.expiresAt);
    const exactCard = cardFor(shared, { requestId: 'perm_ttl-exact-0002' });
    perms.create({ messageId: 'm2', permission: exactCard, nowMs: shared.clock.now() });
    const exact = await attempt(() => perms.claim(claimArgs(shared, 'm2', exactCard, 'allow', exactCard.expiresAt)));
    const exactRow = perms.get(exactCard.requestId);
    const after = await attempt(() => perms.claim(claimArgs(shared, 'm2', exactCard, 'allow', exactCard.expiresAt + 1)));
    const actual = { claimed: claimed.status, finished, finishAgain,
      exact: { ok: exact.ok, error: exact.error, row: { status: exactRow.status, outcome: exactRow.outcome, decision: exactRow.decision } },
      after: { ok: after.ok, error: after.error } };
    return ensure(claimed.status === 'claimed' && finished === true && finishAgain === false &&
      exact.ok === false && exact.error === 'permission_expired' && exactRow.status === 'completed' && exactRow.outcome === 'expired' &&
      after.ok === false && after.error === 'permission_closed', actual);
  } });

await caseFn({ id: 'store:revoke-only-pending', suite: 'permissionStore',
  title: 'revoke 仅作用于 pending：撤销后不可再认领；已 claim 的 allow 不会被 revoke 静默回滚',
  expected: { wrongMessage: false, revokePending: true, claimAfterRevoke: 'permission_closed', revokeClaimed: false, stillClaimed: 'claimed' },
  run: async () => {
    const { shared } = directStore(); const perms = shared.permissions;
    const card = cardFor(shared, { requestId: 'perm_revoke-pending-01' });
    perms.create({ messageId: 'm1', permission: card, nowMs: shared.clock.now() });
    const wrong = perms.revoke(card.requestId, 'other');
    const revoked = perms.revoke(card.requestId, 'm1');
    const rowAfter = perms.get(card.requestId);
    const claimAfter = await attempt(() => perms.claim(claimArgs(shared, 'm1', card, 'allow', card.expiresAt - 1)));
    const card2 = cardFor(shared, { requestId: 'perm_revoke-claimed-02' });
    perms.create({ messageId: 'm2', permission: card2, nowMs: shared.clock.now() });
    perms.claim(claimArgs(shared, 'm2', card2, 'allow', card2.expiresAt - 1));
    const revokeClaimed = perms.revoke(card2.requestId, 'm2');
    const row2 = perms.get(card2.requestId);
    const finish2 = perms.finish(card2.requestId, 'executed', null, card2.expiresAt - 1);
    const actual = { wrongMessage: wrong, revokePending: revoked,
      pendingRow: { status: rowAfter.status, outcome: rowAfter.outcome, decision: rowAfter.decision },
      claimAfterRevoke: { ok: claimAfter.ok, error: claimAfter.error },
      revokeClaimed, stillClaimed: row2.status, finishClaimed: finish2 };
    return ensure(wrong === false && revoked === true && rowAfter.outcome === 'expired' &&
      claimAfter.ok === false && claimAfter.error === 'permission_closed' &&
      revokeClaimed === false && row2.status === 'claimed' && finish2 === true, actual);
  } });

await caseFn({ id: 'store:concurrent-claims', suite: 'permissionStore',
  title: '同一 requestId 并发认领（200 轮×5 并发）只有一次 allow 成功',
  expected: { rounds: 200, acceptedPerRound: 1, rejectedPerRound: 4 }, evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '145-188' }],
  run: async () => {
    const { shared } = directStore(); const perms = shared.permissions;
    let badRounds = 0; let totalAccepted = 0; let totalRejected = 0;
    for (let i = 0; i < 200; i++) {
      const card = cardFor(shared, { requestId: 'perm_conc-' + String(i).padStart(4, '0') + '-x' });
      perms.create({ messageId: 'm-' + i, permission: card, nowMs: shared.clock.now() });
      const results = await Promise.all(Array.from({ length: 5 }, (_, k) =>
        attempt(() => perms.claim(claimArgs(shared, 'm-' + i, card, k % 2 === 0 ? 'allow' : 'deny', card.expiresAt - 1)))));
      const okCount = results.filter(r => r.ok).length;
      const rejected = results.filter(r => !r.ok);
      totalAccepted += okCount; totalRejected += rejected.length;
      const row = perms.get(card.requestId);
      if (okCount !== 1 || rejected.length !== 4 || rejected.some(r => r.error !== 'permission_closed') ||
          !row.decision) badRounds++;
    }
    return ensure(badRounds === 0 && totalAccepted === 200 && totalRejected === 800,
      { badRounds, totalAccepted, totalRejected });
  } });

await caseFn({ id: 'store:duplicate-create', suite: 'permissionStore',
  title: '重复 requestId：相同内容幂等返回；参数冲突拒绝；不同 ID 同 digest 并存互不影响',
  expected: { same: true, conflict: 'permission_duplicate_conflict', distinct: 2 },
  run: async () => {
    const { shared } = directStore(); const perms = shared.permissions;
    const c1 = cardFor(shared, { requestId: 'perm_dup-0001-aaaa', params: { id: 'f1', folder: 'A' } });
    const first = perms.create({ messageId: 'm1', permission: c1, nowMs: shared.clock.now() });
    const duplicate = perms.create({ messageId: 'm1', permission: { ...c1 }, nowMs: shared.clock.now() });
    const conflictingParams = { id: 'f1', folder: 'B' };
    const conflict = await attempt(() => perms.create({ messageId: 'm1',
      permission: { ...c1, params: conflictingParams, digest: mods.actions.permissionDigest(c1.action, conflictingParams) },
      nowMs: shared.clock.now() }));
    const c2 = cardFor(shared, { requestId: 'perm_dup-0002-bbbb', params: { id: 'f1', folder: 'A' } });
    const second = perms.create({ messageId: 'm2', permission: c2, nowMs: shared.clock.now() });
    perms.claim(claimArgs(shared, 'm1', c1, 'allow', c1.expiresAt - 1));
    const c2row = perms.get(c2.requestId);
    const sameDigest = c1.digest === c2.digest;
    return ensure(first.requestId === duplicate.requestId && conflict.ok === false &&
      conflict.error === 'permission_duplicate_conflict' && second.requestId === c2.requestId &&
      sameDigest && c2row.status === 'pending' && c2row.decision === null,
      { same: first.requestId === duplicate.requestId, conflict: conflict.error,
        distinctIds: [c1.requestId, c2.requestId], sameDigest, c2Status: c2row.status, c2Decision: c2row.decision });
  } });

await caseFn({ id: 'store:source-and-receipt-isolation', suite: 'permissionStore',
  title: '来源/归属隔离：跨 session source 拒绝；主聊 askId 错配与任务跨 session 回执均拒绝',
  expected: { wrongSource: 'permission_source_mismatch', wrongAskReceipt: 'permission_missing', crossTaskReceipt: 'permission_missing' },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '46-50, 244-255' }],
  run: async () => {
    const { shared } = directStore(); const perms = shared.permissions;
    const mainCard = cardFor(shared, { requestId: 'perm_source-0001-aa' });
    perms.create({ messageId: 'm1', permission: mainCard, nowMs: shared.clock.now() });
    const wrongSource = await attempt(() => perms.claim(claimArgs(shared, 'm1', mainCard, 'allow', mainCard.expiresAt - 1,
      { kind: 'main', sessionId: 'main-2', runId: 'r2' })));
    const taskCardA = makeCard(mods, { requestId: 'perm_source-task-a1', createdAt: shared.clock.now(),
      source: { kind: 'task', sessionId: 'task-a' }, params: { id: 'fa', folder: 'A' }, store: shared.store });
    const taskCardB = makeCard(mods, { requestId: 'perm_source-task-b2', createdAt: shared.clock.now(),
      source: { kind: 'task', sessionId: 'task-b' }, params: { id: 'fb', folder: 'B' }, store: shared.store });
    perms.create({ messageId: 'ma', permission: taskCardA, nowMs: shared.clock.now() });
    perms.create({ messageId: 'mb', permission: taskCardB, nowMs: shared.clock.now() });
    perms.claim({ requestId: taskCardA.requestId, messageId: 'ma', schemaVersion: 1, decision: 'allow',
      digest: taskCardA.digest, targetVersion: taskCardA.targetVersion, source: taskCardA.source, nowMs: shared.clock.now() });
    const wrongAsk = await attempt(() => mods.permissions.permissionReceipt(perms.get(mainCard.requestId),
      { kind: 'main', sessionId: 'main-1', askId: 'other', requestId: mainCard.requestId }, shared.clock.now()));
    const crossTask = await attempt(() => mods.permissions.permissionReceipt(perms.get(taskCardA.requestId),
      { kind: 'task', sessionId: 'task-b', requestId: taskCardA.requestId }, shared.clock.now()));
    const receiptA = mods.permissions.permissionReceipt(perms.get(taskCardA.requestId),
      { kind: 'task', sessionId: 'task-a', requestId: taskCardA.requestId }, shared.clock.now());
    const receiptB = mods.permissions.permissionReceipt(perms.get(taskCardB.requestId),
      { kind: 'task', sessionId: 'task-b', requestId: taskCardB.requestId }, shared.clock.now());
    const actual = { wrongSource: { ok: wrongSource.ok, error: wrongSource.error },
      wrongAsk: { ok: wrongAsk.ok, error: wrongAsk.error }, crossTask: { ok: crossTask.ok, error: crossTask.error },
      receiptA, receiptB };
    return ensure(wrongSource.ok === false && wrongSource.error === 'permission_source_mismatch' &&
      wrongAsk.ok === false && wrongAsk.error === 'permission_missing' &&
      crossTask.ok === false && crossTask.error === 'permission_missing' &&
      receiptA.accepted === true && receiptA.outcome === 'claimed' &&
      receiptB.accepted === false && receiptB.outcome === 'pending', actual);
  } });

await caseFn({ id: 'store:sqlite-restart', suite: 'permissionStore',
  title: 'SQLite 重启：claimed allow 恢复为 needs_review 且不可重放；pending 保留且重启后可认领',
  expected: { recovered: 1, claimedOutcome: 'needs_review', pendingStillPending: true, secondRecover: 0 },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '95-145, 180-188' }],
  run: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v15races-'));
    const dbPath = path.join(dir, 'races.db');
    const clock = makeClock(BASE);
    const first = createShared({ mods, dbPath, clock });
    const cardClaimed = cardFor(first, { requestId: 'perm_restart-claim01' });
    const cardPending = cardFor(first, { requestId: 'perm_restart-pend02' });
    first.permissions.create({ messageId: 'm1', permission: cardClaimed, nowMs: clock.now() });
    first.permissions.create({ messageId: 'm2', permission: cardPending, nowMs: clock.now() });
    first.permissions.claim(claimArgs(first, 'm1', cardClaimed, 'allow', clock.now() + 5));
    first.close();
    const clock2 = makeClock(BASE + 10);
    const second = createShared({ mods, dbPath, clock: clock2 });
    const recovered = second.permissions.recoverInterrupted(clock2.now());
    const recoveredAgain = second.permissions.recoverInterrupted(clock2.now() + 1);
    const claimed = second.permissions.get(cardClaimed.requestId);
    const pending = second.permissions.get(cardPending.requestId);
    const replay = await attempt(() => second.permissions.claim(claimArgs(second, 'm1', cardClaimed, 'allow', clock2.now() + 2)));
    const finishReplay = second.permissions.finish(cardClaimed.requestId, 'executed', null, clock2.now() + 3);
    const claimPending = second.permissions.claim(claimArgs(second, 'm2', cardPending, 'allow', cardPending.expiresAt - 1));
    const actual = { recovered, recoveredAgain, claimed: { status: claimed.status, decision: claimed.decision, outcome: claimed.outcome },
      pendingStillPending: pending.status === 'pending', replay: { ok: replay.ok, error: replay.error }, finishReplay,
      claimPending: claimPending.status };
    second.close();
    fs.rmSync(dir, { recursive: true, force: true });
    return ensure(recovered === 1 && recoveredAgain === 0 && claimed.status === 'completed' &&
      claimed.decision === 'allow' && claimed.outcome === 'needs_review' && pending.status === 'pending' &&
      replay.ok === false && finishReplay === false && claimPending.status === 'claimed', actual);
  } });

// ---------------------------------------------------------------------------
// S2 main-chat approval queue races (real preview controller + queue)
// ---------------------------------------------------------------------------
function mainSetup(opts = {}) {
  const clock = makeClock(opts.start ?? BASE);
  const shared = createShared({ mods, dbPath: opts.dbPath ?? ':memory:', clock });
  const fB = shared.realStore.deliver({ name: opts.bName ?? 'main-b.md', content: 'synthetic b', folder: '' });
  const fC = shared.realStore.deliver({ name: opts.cName ?? 'main-c.md', content: 'synthetic c', folder: '' });
  const main = createMainWorld({ shared, mods, sourceSession: opts.sourceSession ?? 'main-1' });
  return { clock, shared, main, fB, fC };
}
function seedMainMove(main, messageId, file, folder, extra = {}) {
  return main.seedAsk(messageId, {
    action: 'move_deliverable', params: { id: file.id, folder }, risk: 'normal',
    createdAt: main.source ? undefined : undefined, ...extra,
  });
}
function mutationsFor(shared, requestId) {
  return shared.storeCalls.filter(call => call.requestId === requestId);
}

await caseFn({ id: 'main:busy-BC-reverse-approve', suite: 'mainQueue',
  title: '主聊忙碌时同时批准 B/C（逆序发送 C→B）：各执行一次，按批准入队顺序执行，不丢不重',
  expected: { executionsB: 1, executionsC: 1, order: ['C', 'B'] },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', lines: '246-260, 442-462' }],
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const busyId = await main.startBusy('普通主聊');
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    const rC = await main.send(approvalBody('m-c', askC));
    const rB = await main.send(approvalBody('m-b', askB));
    const before = { busy: main.busy, current: main.current?.id, rowB: shared.permissions.get(askB.permission.requestId).status,
      rowC: shared.permissions.get(askC.permission.requestId).status, mutations: shared.storeCalls.length };
    main.finishSubmission(busyId, 'completed');
    await waitFor(() => main.executions.filter(e => e.outcome === 'completed').length === 2, { message: 'two executions' });
    const callsC = mutationsFor(shared, askC.permission.requestId);
    const callsB = mutationsFor(shared, askB.permission.requestId);
    const order = shared.storeCalls.map(c => c.requestId === askC.permission.requestId ? 'C' : c.requestId === askB.permission.requestId ? 'B' : '?');
    const actual = { before, acceptedC: rC.ok, acceptedB: rB.ok, order,
      executionsB: callsB.length, executionsC: callsC.length,
      rowB: shared.permissions.get(askB.permission.requestId).outcome,
      rowC: shared.permissions.get(askC.permission.requestId).outcome,
      receiptB: main.receipt(askB.permission.requestId, 'm-b'),
      receiptC: main.receipt(askC.permission.requestId, 'm-c') };
    return ensure(before.busy === true && before.rowB === 'claimed' && before.rowC === 'claimed' &&
      before.mutations === 0 && rC.ok && rB.ok && callsB.length === 1 && callsC.length === 1 &&
      eq(order, ['C', 'B']) && actual.rowB === 'executed' && actual.rowC === 'executed' &&
      actual.receiptB.outcome === 'executed' && actual.receiptC.outcome === 'executed', actual);
  } });

await caseFn({ id: 'main:busy-BC-mixed-deny', suite: 'mainQueue',
  title: '主聊忙碌时 B 拒绝、C 允许：拒绝立即持久且不执行，C 排队后仅执行一次',
  expected: { executionsB: 0, executionsC: 1, rowB: 'denied', rowC: 'executed' },
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const busyId = await main.startBusy('普通主聊');
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    const rB = await main.send(approvalBody('m-b', askB, 'deny'));
    const rC = await main.send(approvalBody('m-c', askC, 'allow'));
    const rowBDuring = shared.permissions.get(askB.permission.requestId);
    main.finishSubmission(busyId, 'completed');
    await waitFor(() => main.executions.some(e => e.outcome === 'completed'), { message: 'C executed' });
    for (let i = 0; i < 10; i++) await flush();
    const rowB = shared.permissions.get(askB.permission.requestId);
    const rowC = shared.permissions.get(askC.permission.requestId);
    const actual = { rowBDuring: { status: rowBDuring.status, outcome: rowBDuring.outcome },
      executionsB: mutationsFor(shared, askB.permission.requestId).length,
      executionsC: mutationsFor(shared, askC.permission.requestId).length,
      rowB: rowB.outcome, rowC: rowC.outcome, rB: rB.ok, rC: rC.ok };
    return ensure(actual.rowBDuring.outcome === 'denied' && actual.executionsB === 0 &&
      actual.executionsC === 1 && actual.rowB === 'denied' && actual.rowC === 'executed' && rB.ok && rC.ok, actual);
  } });

await caseFn({ id: 'main:queue-expired', suite: 'mainQueue',
  title: '主聊忙碌导致审批排队超过原 TTL：全部以 queue_expired 结束、零执行、回执可核对',
  expected: { executions: 0, outcomeB: 'queue_expired', outcomeC: 'queue_expired' },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', lines: '246-260, 448-458' }],
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const busyId = await main.startBusy('普通主聊');
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    const rB = await main.send(approvalBody('m-b', askB));
    const rC = await main.send(approvalBody('m-c', askC));
    main.advance(TTL);
    main.finishSubmission(busyId, 'completed');
    for (let i = 0; i < 30; i++) await flush();
    const rowB = shared.permissions.get(askB.permission.requestId);
    const rowC = shared.permissions.get(askC.permission.requestId);
    const actual = { executions: shared.storeCalls.length, startedAware: main.started.map(s => s.id),
      rowB: { status: rowB.status, decision: rowB.decision, outcome: rowB.outcome },
      rowC: { status: rowC.status, decision: rowC.decision, outcome: rowC.outcome },
      receiptB: main.receipt(askB.permission.requestId, 'm-b'),
      receiptC: main.receipt(askC.permission.requestId, 'm-c') };
    return ensure(rB.ok && rC.ok && shared.storeCalls.length === 0 &&
      rowB.status === 'completed' && rowB.outcome === 'queue_expired' &&
      rowC.status === 'completed' && rowC.outcome === 'queue_expired' &&
      actual.receiptB.outcome === 'queue_expired' && actual.receiptC.outcome === 'queue_expired', actual);
  } });

await caseFn({ id: 'main:queue-expired-boundary', suite: 'mainQueue',
  title: '排队过期边界：早先批准者在忙碌结束前过期取消，较晚且未过期者继续执行一次',
  expected: { outcomeB: 'queue_expired', executionsB: 0, outcomeC: 'executed', executionsC: 1 },
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const busyId = await main.startBusy('普通主聊');
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const rB = await main.send(approvalBody('m-b', askB));
    main.advance(30000);
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    const rC = await main.send(approvalBody('m-c', askC));
    main.advance(31000);
    main.finishSubmission(busyId, 'completed');
    await waitFor(() => main.executions.some(e => e.outcome === 'completed'), { message: 'C executed' });
    for (let i = 0; i < 10; i++) await flush();
    const rowB = shared.permissions.get(askB.permission.requestId);
    const rowC = shared.permissions.get(askC.permission.requestId);
    const actual = { rowB: rowB.outcome, executionsB: mutationsFor(shared, askB.permission.requestId).length,
      rowC: rowC.outcome, executionsC: mutationsFor(shared, askC.permission.requestId).length, accepted: [rB.ok, rC.ok] };
    return ensure(rowB.outcome === 'queue_expired' && actual.executionsB === 0 &&
      rowC.outcome === 'executed' && actual.executionsC === 1, actual);
  } });

await caseFn({ id: 'main:duplicate-concurrent', suite: 'mainQueue',
  title: '主聊审批并发重复点击（同 allow 并发）：只接受一次、只 claim 一次、只执行一次',
  expected: { accepted: 1, executions: 1 }, evidence: [{ file: 'dsh-go/app/lib/bunny/bunny_permission_panel.dart', lines: '58-66' }],
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-dup', fB, '归档');
    const [a, b] = await Promise.all([
      main.send(approvalBody('m-dup', ask, 'allow')),
      main.send(approvalBody('m-dup', ask, 'allow')),
    ]);
    const accepted = [a, b].filter(x => x.ok);
    const rejected = [a, b].filter(x => !x.ok);
    await waitFor(() => main.executions.length >= 1, { message: 'executed once' });
    for (let i = 0; i < 10; i++) await flush();
    const again = await main.send(approvalBody('m-dup', ask, 'allow'));
    const actual = { accepted: accepted.length, rejected: rejected.map(x => x.error),
      executions: mutationsFor(shared, ask.permission.requestId).length,
      row: shared.permissions.get(ask.permission.requestId).outcome,
      again: { ok: again.ok, error: again.error } };
    return ensure(accepted.length === 1 && rejected.length === 1 && actual.executions === 1 &&
      actual.row === 'executed' && again.ok === false, actual);
  } });

await caseFn({ id: 'main:duplicate-allow-deny', suite: 'mainQueue',
  title: '主聊并发重复点击 allow/deny 竞争：先到一次为准，持久结果与执行一致，不混写',
  expected: { accepted: 1, stateConsistent: true },
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-race', fB, '归档');
    const [a, b] = await Promise.all([
      main.send(approvalBody('m-race', ask, 'allow')),
      main.send(approvalBody('m-race', ask, 'deny')),
    ]);
    const accepted = [a, b].filter(x => x.ok);
    const winner = a.ok ? 'allow' : 'deny';
    for (let i = 0; i < 20; i++) await flush();
    const row = shared.permissions.get(ask.permission.requestId);
    const mutations = mutationsFor(shared, ask.permission.requestId).length;
    const consistent = winner === 'allow'
      ? row.decision === 'allow' && ['claimed', 'completed'].includes(row.status) && row.outcome !== 'denied'
      : row.decision === 'deny' && row.outcome === 'denied' && mutations === 0;
    return ensure(accepted.length === 1 && consistent &&
      (winner === 'allow' || mutations === 0),
      { accepted: accepted.length, winner, row: { status: row.status, decision: row.decision, outcome: row.outcome }, mutations });
  } });

await caseFn({ id: 'main:deny-then-late-allow', suite: 'mainQueue',
  title: '先拒绝后迟到允许：拒绝已持久且零执行，迟到允许被拒且不覆盖结果',
  expected: { denyAccepted: true, lateRejected: true, executions: 0, outcome: 'denied' },
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-deny', fB, '归档');
    const deny = await main.send(approvalBody('m-deny', ask, 'deny'));
    for (let i = 0; i < 15; i++) await flush();
    const late = await main.send(approvalBody('m-deny', ask, 'allow'));
    const row = shared.permissions.get(ask.permission.requestId);
    const actual = { denyAccepted: deny.ok, late: { ok: late.ok, error: late.error },
      executions: shared.storeCalls.length,
      row: { status: row.status, decision: row.decision, outcome: row.outcome },
      receipt: main.receipt(ask.permission.requestId, 'm-deny') };
    return ensure(deny.ok && late.ok === false && shared.storeCalls.length === 0 &&
      row.decision === 'deny' && row.outcome === 'denied' && actual.receipt.outcome === 'denied', actual);
  } });

await caseFn({ id: 'main:stop-cancels-queued', suite: 'mainQueue',
  title: '停止当前轮：排队审批全部 queue_cancelled、零执行，当前轮中断不误标执行',
  expected: { executions: 0, outcomeB: 'queue_cancelled', outcomeC: 'queue_cancelled' },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', lines: '2320-2336, 1868-1917' }],
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const busyId = await main.startBusy('普通主聊');
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    await main.send(approvalBody('m-b', askB));
    await main.send(approvalBody('m-c', askC));
    const stop = await main.stop();
    for (let i = 0; i < 30; i++) await flush();
    const rowB = shared.permissions.get(askB.permission.requestId);
    const rowC = shared.permissions.get(askC.permission.requestId);
    const actual = { stop, executions: shared.storeCalls.length,
      rowB: { status: rowB.status, decision: rowB.decision, outcome: rowB.outcome },
      rowC: { status: rowC.status, decision: rowC.decision, outcome: rowC.outcome },
      receiptB: main.receipt(askB.permission.requestId, 'm-b'),
      receiptC: main.receipt(askC.permission.requestId, 'm-c') };
    return ensure(stop.ok === true && shared.storeCalls.length === 0 &&
      rowB.status === 'completed' && rowB.outcome === 'queue_cancelled' &&
      rowC.status === 'completed' && rowC.outcome === 'queue_cancelled' &&
      actual.receiptB.outcome === 'queue_cancelled' && actual.receiptC.outcome === 'queue_cancelled', actual);
  } });

await caseFn({ id: 'main:late-after-expiry', suite: 'mainQueue',
  title: '主聊过期后批准：拒绝 permission_expired，零执行，回执按当前时间判为 expired',
  expected: { error: 'permission_expired', executions: 0, receiptOutcome: 'expired' },
  observation: { id: 'OBS-V15R-03', severity: 'P3', title: '主聊过期审批的权限行保持 pending，仅在回执投影/再次 claim 时呈现 expired' },
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-late', fB, '归档');
    main.advance(TTL);
    const late = await main.send(approvalBody('m-late', ask));
    const row = shared.permissions.get(ask.permission.requestId);
    const receipt = main.receipt(ask.permission.requestId, 'm-late');
    const actual = { late: { ok: late.ok, error: late.error },
      row: { status: row.status, decision: row.decision, outcome: row.outcome },
      receipt, executions: shared.storeCalls.length };
    return ensure(late.ok === false && late.error === 'permission_expired' &&
      shared.storeCalls.length === 0 && receipt.outcome === 'expired' && receipt.accepted === false, actual);
  } });

await caseFn({ id: 'main:source-change-account', suite: 'mainQueue',
  title: '主聊来源会话变化（模拟切号后旧卡）：旧 ask 不可被新会话认领，原来源仍可用',
  expected: { wrongSourceError: 'permission_source_mismatch', executions: 0, originalThenExecutes: 1 },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', lines: '364-392' }],
  run: async () => {
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath: ':memory:', clock });
    const f = shared.realStore.deliver({ name: 'acct.md', content: 'x', folder: '' });
    const mainA = createMainWorld({ shared, mods, sourceSession: 'main-A' });
    const ask = mainA.seedAsk('m-acct', { action: 'move_deliverable', params: { id: f.id, folder: '归档' }, risk: 'normal' });
    const mainB = createMainWorld({ shared, mods, sourceSession: 'main-B' });
    const wrong = await mainB.send(approvalBody('m-acct', ask));
    const rowDuring = shared.permissions.get(ask.permission.requestId);
    const right = await mainA.send(approvalBody('m-acct', ask));
    await waitFor(() => mainA.executions.some(e => e.outcome === 'completed'), { message: 'mainA executed' });
    const actual = { wrong: { ok: wrong.ok, error: wrong.error },
      rowDuring: { status: rowDuring.status, decision: rowDuring.decision },
      right: { ok: right.ok }, executions: shared.storeCalls.length,
      receiptWrong: await attempt(() => mods.permissions.permissionReceipt(shared.permissions.get(ask.permission.requestId),
        { kind: 'main', sessionId: 'main-B', askId: 'm-acct', requestId: ask.permission.requestId }, clock.now())) };
    return ensure(wrong.ok === false && wrong.error === 'permission_source_mismatch' &&
      rowDuring.status === 'pending' && right.ok === true && shared.storeCalls.length === 1, actual);
  } });

await caseFn({ id: 'main:same-action-isolation', suite: 'mainQueue',
  title: '同操作并发不同 requestId：批准一张只执行对应一张，另一张保持 pending，随后各自一次',
  expected: { afterFirst: { executionsB: 1, executionsC: 0, rowC: 'pending' }, total: { B: 1, C: 1 } },
  run: async () => {
    const { shared, main, fB, fC } = mainSetup();
    const askB = seedMainMove(main, 'm-b', fB, '归档B');
    const askC = seedMainMove(main, 'm-c', fC, '归档C');
    const rB = await main.send(approvalBody('m-b', askB));
    await waitFor(() => main.executions.some(e => e.outcome === 'completed'), { message: 'B executed' });
    for (let i = 0; i < 10; i++) await flush();
    const afterFirst = { executionsB: mutationsFor(shared, askB.permission.requestId).length,
      executionsC: mutationsFor(shared, askC.permission.requestId).length,
      rowB: shared.permissions.get(askB.permission.requestId).outcome,
      rowC: shared.permissions.get(askC.permission.requestId).status,
      askCStatus: main.askStore.meta('m-c').ask.status };
    const rC = await main.send(approvalBody('m-c', askC));
    await waitFor(() => main.executions.filter(e => e.outcome === 'completed').length === 2, { message: 'C executed' });
    const actual = { afterFirst, rB: rB.ok, rC: rC.ok,
      total: { B: mutationsFor(shared, askB.permission.requestId).length, C: mutationsFor(shared, askC.permission.requestId).length },
      distinctIds: askB.permission.requestId !== askC.permission.requestId };
    return ensure(afterFirst.executionsB === 1 && afterFirst.executionsC === 0 &&
      afterFirst.rowC === 'pending' && afterFirst.askCStatus === 'pending' &&
      actual.total.B === 1 && actual.total.C === 1 && actual.distinctIds, actual);
  } });

await caseFn({ id: 'main:disconnect-receipt', suite: 'mainQueue',
  title: '主聊断线后重发同一批准：不重复执行，/permission receipt 返回已接受的持久决定',
  expected: { retryRejected: true, executions: 1, receiptAccepted: true },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-permissions.mjs', lines: '244-255' }],
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-drop', fB, '归档');
    const body = approvalBody('m-drop', ask);
    const first = await main.send(body);
    const retry = await main.send(body);
    await waitFor(() => main.executions.some(e => e.outcome === 'completed'), { message: 'executed once' });
    const receipt = main.receipt(ask.permission.requestId, 'm-drop');
    const actual = { first, retry: { ok: retry.ok, error: retry.error }, receipt,
      executions: mutationsFor(shared, ask.permission.requestId).length };
    return ensure(first.ok && first.value.accepted === true && retry.ok === false &&
      actual.executions === 1 && receipt.accepted === true && receipt.decision === 'allow' &&
      receipt.outcome === 'executed', actual);
  } });

await caseFn({ id: 'main:execute-failure-no-replay', suite: 'mainQueue',
  title: '批准后工具失败（目标缺失）：记 failed、零实际变更，重复批准被拒且不自动重放',
  expected: { outcome: 'failed', mutations: 0, reAccepted: false },
  run: async () => {
    const { shared, main } = mainSetup();
    const ask = main.seedAsk('m-fail', { action: 'move_deliverable',
      params: { id: 'missing-file', folder: '归档' }, risk: 'normal', targetVersion: 'missing' });
    const first = await main.send(approvalBody('m-fail', ask));
    await waitFor(() => main.executions.some(e => e.failed || e.outcome === 'failed' || e.outcome === 'completed'), { message: 'failed execution settled' });
    for (let i = 0; i < 15; i++) await flush();
    const row = shared.permissions.get(ask.permission.requestId);
    const replay = await main.send(approvalBody('m-fail', ask));
    const actual = { first: first.ok, row: { status: row.status, decision: row.decision, outcome: row.outcome, result: row.result },
      replay: { ok: replay.ok, error: replay.error }, executionsRecord: main.executions, mutations: shared.storeCalls.length };
    return ensure(first.ok && row.status === 'completed' && row.decision === 'allow' &&
      row.outcome === 'failed' && replay.ok === false && shared.storeCalls.length === 0, actual);
  } });

await caseFn({ id: 'main:restart-claimed-queued', suite: 'mainQueue',
  title: '主聊已 claim 排队进程重启：SQLite 恢复 needs_review，旧队列不重放、零执行',
  expected: { recovered: 1, outcome: 'needs_review', executions: 0, resendRejected: true },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', lines: '540-544' }],
  run: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v15races-'));
    const dbPath = path.join(dir, 'main.db');
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath, clock });
    const f = shared.realStore.deliver({ name: 'restart.md', content: 'x', folder: '' });
    const main = createMainWorld({ shared, mods, sourceSession: 'main-1' });
    const busy = await main.startBusy('普通主聊');
    const ask = main.seedAsk('m-restart', { action: 'move_deliverable', params: { id: f.id, folder: '归档' }, risk: 'normal' });
    const ack = await main.send(approvalBody('m-restart', ask));
    const beforeRow = shared.permissions.get(ask.permission.requestId);
    shared.close();
    const clock2 = makeClock(BASE + 1000);
    const shared2 = createShared({ mods, dbPath, clock: clock2 });
    const recovered = shared2.permissions.recoverInterrupted(clock2.now());
    const row = shared2.permissions.get(ask.permission.requestId);
    const main2 = createMainWorld({ shared: shared2, mods, sourceSession: 'main-1' });
    const resend = await main2.send(approvalBody('m-restart', ask));
    for (let i = 0; i < 20; i++) await flush();
    const actual = { ack: ack.ok, before: { status: beforeRow.status, decision: beforeRow.decision },
      recovered, row: { status: row.status, decision: row.decision, outcome: row.outcome },
      resend: { ok: resend.ok, error: resend.error },
      executions: shared2.storeCalls.length, executionsNew: main2.executions.length };
    shared2.close(); fs.rmSync(dir, { recursive: true, force: true });
    return ensure(ack.ok && beforeRow.status === 'claimed' && recovered === 1 &&
      row.status === 'completed' && row.outcome === 'needs_review' &&
      resend.ok === false && shared2.storeCalls.length === 0 && main2.executions.length === 0, actual);
  } });

await caseFn({ id: 'main:revoke-pending', suite: 'mainQueue',
  title: '待决主聊审批被撤回：持久标记 expired，稍后批准被拒、零执行',
  expected: { revoked: true, rowOutcome: 'expired', lateRejected: true, executions: 0 },
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-revoke', fB, '归档');
    const revoked = main.revokeCurrentAsk(ask.permission.requestId, 'm-revoke');
    const receipt = main.receipt(ask.permission.requestId, 'm-revoke');
    const late = await main.send(approvalBody('m-revoke', ask));
    const row = shared.permissions.get(ask.permission.requestId);
    const actual = { revoked, receipt, late: { ok: late.ok, error: late.error },
      row: { status: row.status, outcome: row.outcome, decision: row.decision }, executions: shared.storeCalls.length };
    return ensure(revoked === true && receipt.outcome === 'expired' && late.ok === false &&
      row.status === 'completed' && row.outcome === 'expired' && shared.storeCalls.length === 0, actual);
  } });

await caseFn({ id: 'main:mode-change-stale-automatic', suite: 'mainQueue',
  title: '权限模式变化后旧自动模式批准被拒：不落 claim，显式批准仍可一次执行',
  expected: { staleRejected: true, staleError: 'permission_changed', explicitExecutes: 1 },
  run: async () => {
    const { shared, main, fB } = mainSetup();
    const ask = seedMainMove(main, 'm-mode', fB, '归档');
    const body = approvalBody('m-mode', ask);
    const stale = await main.send({ ...body, automaticMode: 'bypassPermissions' });
    const rowAfter = shared.permissions.get(ask.permission.requestId);
    const explicit = await main.send({ ...body, automaticMode: 'default' });
    await waitFor(() => main.executions.some(e => e.outcome === 'completed'), { message: 'explicit executed' });
    const actual = { stale: { ok: stale.ok, error: stale.error }, rowAfter: rowAfter.status,
      explicit: explicit.ok, executions: mutationsFor(shared, ask.permission.requestId).length };
    return ensure(stale.ok === false && stale.error === 'permission_changed' && rowAfter.status === 'pending' &&
      explicit.ok === true && actual.executions === 1, actual);
  } });

// ---------------------------------------------------------------------------
// S3 task scheduler multi-session races (real scheduler + shared permissions)
// ---------------------------------------------------------------------------
function taskSetup(opts = {}) {
  const clock = makeClock(opts.start ?? BASE);
  const shared = createShared({ mods, dbPath: opts.dbPath ?? ':memory:', clock });
  const files = (opts.fileNames ?? ['task-b.md', 'task-c.md']).map(name =>
    shared.realStore.deliver({ name, content: 'synthetic ' + name, folder: '' }));
  const world = createTaskWorld({ shared, mods, statePath: opts.statePath ?? null,
    concurrency: opts.concurrency ?? (() => 2), permissionMode: opts.permissionMode ?? (() => 'default') });
  return { clock, shared, world, files };
}
function taskCard(shared, sessionId, file, folder, opts = {}) {
  return makeCard(mods, {
    source: { kind: 'task', sessionId }, params: { id: file.id, folder },
    store: shared.store, risk: 'normal', createdAt: opts.createdAt ?? shared.clock.now(),
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
    ...(opts.params ? { params: opts.params } : {}),
  });
}
function pendingReq(sch, sessionId) {
  const list = sch.listRequests(sessionId).filter(r => r.status === 'pending');
  return list.at(-1);
}
async function waitTaskState(sch, sessionId, state, message) {
  await waitFor(async () => (await sch.getTask(sessionId))?.state === state, { message: message ?? sessionId + ' ' + state });
}
async function waitTaskTerminal(sch, sessionId, timeout = 400) {
  await waitFor(async () => {
    const t = await sch.getTask(sessionId);
    return t && ['completed', 'failed', 'cancelled', 'stopped'].includes(t.state);
  }, { attempts: timeout, message: sessionId + ' terminal' });
}
async function twoWaitingTasks(opts = {}) {
  const setup = taskSetup(opts);
  const { shared, world, files } = setup;
  const cardB = taskCard(shared, 'task-b', files[0], '归档B', opts.cardB);
  const cardC = taskCard(shared, 'task-c', files[1], '归档C', opts.cardC);
  world.addTask('task-b', { title: opts.title ?? '同标题任务', ask: askFor(cardB) });
  world.addTask('task-c', { title: opts.title ?? '同标题任务', ask: askFor(cardC) });
  const sch = await world.makeScheduler({ concurrency: opts.concurrency });
  await sch.kick();
  await waitTaskState(sch, 'task-b', 'waiting_approval');
  await waitTaskState(sch, 'task-c', 'waiting_approval');
  return { ...setup, cardB, cardC, sch };
}

await caseFn({ id: 'task:main-busy-BC-reverse', suite: 'taskRaces',
  title: '主聊忙碌时任务 B/C 同时申请，逆序批准 C→B：各自执行一次且不阻塞主聊',
  expected: { B: 1, C: 1, order: ['C', 'B'], mainStillBusy: true },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1612-1686' }],
  run: async () => {
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath: ':memory:', clock });
    const fB = shared.realStore.deliver({ name: 'combo-b.md', content: 'b', folder: '' });
    const fC = shared.realStore.deliver({ name: 'combo-c.md', content: 'c', folder: '' });
    const fM = shared.realStore.deliver({ name: 'combo-main.md', content: 'm', folder: '' });
    const main = createMainWorld({ shared, mods, sourceSession: 'main-1' });
    const busyId = await main.startBusy('主聊忙碌中');
    const mainAsk = main.seedAsk('m-main', { action: 'move_deliverable', params: { id: fM.id, folder: '归档M' }, risk: 'normal' });
    const cardB = taskCard(shared, 'task-b', fB, '归档B');
    const cardC = taskCard(shared, 'task-c', fC, '归档C');
    const world = createTaskWorld({ shared, mods, concurrency: () => 2 });
    world.addTask('task-b', { title: '同标题任务', ask: askFor(cardB) });
    world.addTask('task-c', { title: '同标题任务', ask: askFor(cardC) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    await waitTaskState(sch, 'task-c', 'waiting_approval');
    const reqB = pendingReq(sch, 'task-b');
    const reqC = pendingReq(sch, 'task-c');
    const resC = await sch.resolvePermission({ requestId: reqC.requestId, decision: 'allow', sessionId: 'task-c', version: reqC.version });
    const resB = await sch.resolvePermission({ requestId: reqB.requestId, decision: 'allow', sessionId: 'task-b', version: reqB.version });
    await waitTaskTerminal(sch, 'task-b');
    await waitTaskTerminal(sch, 'task-c');
    const mainStillBusy = Boolean(main.current) && main.current.id === busyId;
    const order = shared.storeCalls.map(c => c.requestId === cardC.requestId ? 'C' : c.requestId === cardB.requestId ? 'B' : '?');
    const mainAskRow = shared.permissions.get(mainAsk.permission.requestId);
    main.finishSubmission(busyId, 'completed');
    for (let i = 0; i < 10; i++) await flush();
    const actual = { resB: resB.status, resC: resC.status, order,
      executionsB: mutationsFor(shared, cardB.requestId).length,
      executionsC: mutationsFor(shared, cardC.requestId).length,
      mainStillBusy, mainAskRowStatus: mainAskRow.status,
      stateB: (await sch.getTask('task-b'))?.state, stateC: (await sch.getTask('task-c'))?.state };
    return ensure(resB.status === 'answered' && resC.status === 'answered' &&
      actual.executionsB === 1 && actual.executionsC === 1 && eq(order, ['C', 'B']) &&
      mainStillBusy === true && mainAskRow.status === 'pending' &&
      actual.stateB === 'completed' && actual.stateC === 'completed', actual);
  } });

await caseFn({ id: 'task:one-approval-isolation', suite: 'taskRaces',
  title: '同标题不同 ID：只批准 B 时仅 B 执行，C 保持 waitingApproval/pending 且文件未动',
  expected: { afterB: { B: 1, C: 0, stateC: 'waiting_approval', rowC: 'pending' }, afterC: { B: 1, C: 1 } },
  run: async () => {
    const { shared, files, cardB, cardC, sch } = await twoWaitingTasks();
    const reqB = pendingReq(sch, 'task-b');
    await sch.resolvePermission({ requestId: reqB.requestId, decision: 'allow', sessionId: 'task-b', version: reqB.version });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const afterB = {
      executionsB: mutationsFor(shared, cardB.requestId).length,
      executionsC: mutationsFor(shared, cardC.requestId).length,
      stateC: (await sch.getTask('task-c'))?.state,
      rowC: shared.permissions.get(cardC.requestId).status,
      cFolder: shared.realStore.get(files[1].id).folder,
      cTitle: (await sch.getTask('task-c'))?.title,
      bTitle: (await sch.getTask('task-b'))?.title,
      distinctIds: cardB.requestId !== cardC.requestId,
    };
    const reqC = pendingReq(sch, 'task-c');
    await sch.resolvePermission({ requestId: reqC.requestId, decision: 'allow', sessionId: 'task-c', version: reqC.version });
    await waitTaskTerminal(sch, 'task-c');
    const actual = { afterB, afterC: { B: mutationsFor(shared, cardB.requestId).length, C: mutationsFor(shared, cardC.requestId).length },
      bFolder: shared.realStore.get(files[0].id).folder, cFolderAfter: shared.realStore.get(files[1].id).folder };
    return ensure(afterB.executionsB === 1 && afterB.executionsC === 0 &&
      afterB.stateC === 'waiting_approval' && afterB.rowC === 'pending' &&
      afterB.cFolder === '' && afterB.distinctIds && afterB.bTitle === afterB.cTitle &&
      actual.afterC.B === 1 && actual.afterC.C === 1 &&
      actual.bFolder === '归档B' && actual.cFolderAfter === '归档C', actual);
  } });

await caseFn({ id: 'task:same-tool-same-params', suite: 'taskRaces',
  title: '并发相同工具同参数：requestId/digest 区分；批准 B 只变一次，C 未批不执行，之后批准 C 版本冲突不二次写入',
  expected: { distinctIds: true, sameDigest: true, afterB: 1, afterC: 1, outcomeC: 'failed' },
  run: async () => {
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath: ':memory:', clock });
    const f = shared.realStore.deliver({ name: 'same.md', content: 'same', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: f.id, folder: '归档' },
      store: shared.store, createdAt: clock.now() });
    const cardC = makeCard(mods, { source: { kind: 'task', sessionId: 'task-c' }, params: { id: f.id, folder: '归档' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, concurrency: () => 2 });
    world.addTask('task-b', { title: '同标题任务', ask: askFor(cardB) });
    world.addTask('task-c', { title: '同标题任务', ask: askFor(cardC) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    await waitTaskState(sch, 'task-c', 'waiting_approval');
    const reqB = pendingReq(sch, 'task-b');
    await sch.resolvePermission({ requestId: reqB.requestId, decision: 'allow', sessionId: 'task-b', version: reqB.version });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const afterB = { B: mutationsFor(shared, cardB.requestId).length, C: mutationsFor(shared, cardC.requestId).length,
      rowC: shared.permissions.get(cardC.requestId).status, stateC: (await sch.getTask('task-c'))?.state,
      folder: shared.realStore.get(f.id).folder };
    const reqC = pendingReq(sch, 'task-c');
    const resC = await sch.resolvePermission({ requestId: reqC.requestId, decision: 'allow', sessionId: 'task-c', version: reqC.version });
    await waitTaskTerminal(sch, 'task-c');
    for (let i = 0; i < 10; i++) await flush();
    const rowC = shared.permissions.get(cardC.requestId);
    const actual = { distinctIds: cardB.requestId !== cardC.requestId, sameDigest: cardB.digest === cardC.digest,
      afterB, resC: resC.status, rowC: { decision: rowC.decision, status: rowC.status, outcome: rowC.outcome },
      afterC: { B: mutationsFor(shared, cardB.requestId).length, C: mutationsFor(shared, cardC.requestId).length },
      finalFolder: shared.realStore.get(f.id).folder };
    return ensure(actual.distinctIds && actual.sameDigest && afterB.B === 1 && afterB.C === 0 &&
      afterB.stateC === 'waiting_approval' && afterB.folder === '归档' &&
      actual.afterC.B === 1 && actual.afterC.C === 0 && rowC.outcome === 'failed', actual);
  } });

await caseFn({ id: 'task:duplicate-concurrent', suite: 'taskRaces',
  title: '任务审批并发重复点击：同一 requestId 只接受一次、只 claim 一次、只执行一次',
  expected: { accepted: 1, claims: 1, executions: 1 },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1612-1686' }],
  run: async () => {
    const { shared, world, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const [a, b] = await Promise.all([
      attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version })),
      attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version })),
    ]);
    const accepted = [a, b].filter(x => x.ok);
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const actual = { accepted: accepted.length, rejected: [a, b].filter(x => !x.ok).map(x => x.error),
      claims: world.calls.permissionClaims.length, executions: mutationsFor(shared, cardB.requestId).length,
      row: { status: row.status, decision: row.decision, outcome: row.outcome } };
    return ensure(accepted.length === 1 && actual.claims === 1 && actual.executions === 1 &&
      row.outcome === 'executed', actual);
  } });

await caseFn({ id: 'task:duplicate-allow-deny', suite: 'taskRaces',
  title: '任务审批并发 allow/deny：仅一次生效且持久结果/执行次数与胜者一致',
  expected: { accepted: 1, consistent: true },
  run: async () => {
    const { shared, world, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const a = attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version }));
    const b = attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'deny', sessionId: 'task-b', version: req.version }));
    const [ra, rb] = await Promise.all([a, b]);
    const accepted = [ra, rb].filter(x => x.ok);
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 15; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const executions = mutationsFor(shared, cardB.requestId).length;
    const winner = ra.ok ? 'allow' : rb.ok ? 'deny' : null;
    const consistent = winner === 'allow'
      ? row.decision === 'allow' && executions === 1
      : winner === 'deny' ? row.decision === 'deny' && row.outcome === 'denied' && executions === 0 : false;
    return ensure(accepted.length === 1 && consistent, { accepted: accepted.length, winner,
      errors: [ra.error, rb.error], row: { status: row.status, decision: row.decision, outcome: row.outcome }, executions });
  } });

await caseFn({ id: 'task:duplicate-sequential', suite: 'taskRaces',
  title: '任务审批顺序重复提交：第二次被拒，不产生第二个输入/第二次执行',
  expected: { secondRejected: true, executions: 1 },
  run: async () => {
    const { shared, world, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const first = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version }));
    const second = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version }));
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const actual = { first: { ok: first.ok }, second: { ok: second.ok, error: second.error },
      claims: world.calls.permissionClaims.length,
      executions: mutationsFor(shared, cardB.requestId).length,
      row: shared.permissions.get(cardB.requestId).outcome };
    return ensure(first.ok && second.ok === false && actual.claims === 1 &&
      actual.executions === 1 && actual.row === 'executed', actual);
  } });

await caseFn({ id: 'task:expiry-before', suite: 'taskRaces',
  title: '任务审批在 TTL 前 1ms 批准：正常认领并执行一次，持久 executed',
  expected: { accepted: true, executions: 1, outcome: 'executed' },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    shared.clock.set(cardB.expiresAt - 1);
    const res = await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const actual = { res: res.status, row: { status: row.status, decision: row.decision, outcome: row.outcome },
      executions: mutationsFor(shared, cardB.requestId).length };
    return ensure(res.status === 'answered' && row.status === 'completed' && row.outcome === 'executed' &&
      actual.executions === 1, actual);
  } });

await caseFn({ id: 'task:expiry-exact-after', suite: 'taskRaces',
  title: '任务审批在 TTL 到期边界及之后批准：拒绝、任务 permission_expired、请求 expired、零执行',
  expected: { rejected: true, taskState: 'failed', zeroExecutions: true },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '637-686, 1612-1628' }],
  observation: { id: 'OBS-V15R-02', severity: 'P3', title: '任务审批过期后旧版本请求返回 bunny_task_request_mismatch 而非 bunny_task_request_expired' },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    shared.clock.set(cardB.expiresAt);
    const late = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version }));
    const task = await sch.getTask('task-b');
    const requests = sch.listRequests('task-b');
    const row = shared.permissions.get(cardB.requestId);
    const actual = { late: { ok: late.ok, error: late.error }, state: task?.state, error: task?.error,
      request: requests.map(r => ({ status: r.status, decision: r.decision })).at(-1),
      permissionRow: { status: row.status, decision: row.decision, outcome: row.outcome },
      executions: mutationsFor(shared, cardB.requestId).length };
    return ensure(late.ok === false && task?.state === 'failed' && task?.error === 'permission_expired' &&
      requests.some(r => r.status === 'expired') && actual.executions === 0, actual);
  } });

await caseFn({ id: 'task:claimed-queued-expired', suite: 'taskRaces',
  title: '任务已 claim allow 但排队超过原 TTL：执行前复核 queue_expired，工具零执行，回执/持久一致',
  expected: { outcome: 'queue_expired', executions: 0, taskTerminal: true },
  evidence: [{ file: 'dsh-go/tooling/android-node-probe/bunny-actions.mjs', lines: '1356-1364' }],
  run: async () => {
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath: ':memory:', clock });
    const fB = shared.realStore.deliver({ name: 'q-b.md', content: 'b', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: fB.id, folder: '归档B' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, concurrency: () => 1 });
    world.hold.add('task-a');
    world.addTask('task-b', { title: 'B', ask: askFor(cardB) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    world.addTask('task-a', { title: 'A' });
    await sch.kick();
    await waitTaskState(sch, 'task-a', 'running');
    const req = pendingReq(sch, 'task-b');
    const appr = await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    const claimedRow = shared.permissions.get(cardB.requestId);
    clock.advance(TTL + 1);
    const subA = world.submissions.find(s => s.sessionId === 'task-a' && !s.done);
    world.finish(subA, 'completed');
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 20; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const task = await sch.getTask('task-b');
    const request = sch.listRequests('task-b').at(-1);
    const actual = { claimedStatus: claimedRow.status, appr: appr.status,
      row: { status: row.status, decision: row.decision, outcome: row.outcome },
      state: task?.state, error: task?.error, request: { status: request?.status, outcome: request?.outcome },
      executions: mutationsFor(shared, cardB.requestId).length,
      recordOutcomes: world.records.filter(r => r.requestId === cardB.requestId).map(r => r.outcome) };
    return ensure(claimedRow.status === 'claimed' && row.status === 'completed' &&
      row.decision === 'allow' && row.outcome === 'queue_expired' &&
      actual.executions === 0 && ['failed', 'completed', 'stopped'].includes(task?.state) &&
      request?.outcome === 'queue_expired', actual);
  } });

await caseFn({ id: 'task:cancel-while-waiting', suite: 'taskRaces',
  title: '任务等待审批时取消：持久权限请求应终态且回执不再 pending；取消后迟到批准零执行',
  expected: { executions: 0, permissionTerminal: true, receiptNotPending: true },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1688-1768' }],
  defect: { id: 'DEF-V15R-01', severity: 'P2', title: '任务取消未结算权限存储：pending 行永久残留且 TTL 内回执 pending；已 claim 排队取消后永久 claimed 且回执仍为 claimed' },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const reqOld = pendingReq(sch, 'task-b');
    const cancel = await sch.cancelTask('task-b');
    const freshList = sch.listRequests('task-b');
    const fresh = freshList.at(-1);
    const lateOld = await attempt(() => sch.resolvePermission({ requestId: reqOld.requestId, decision: 'allow', sessionId: 'task-b', version: reqOld.version }));
    const lateFresh = fresh ? await attempt(() => sch.resolvePermission({ requestId: fresh.requestId, decision: 'allow', sessionId: 'task-b', version: fresh.version })) : null;
    const rowAtCancel = shared.permissions.get(cardB.requestId);
    const receiptAtCancel = mods.permissions.permissionReceipt(rowAtCancel, { kind: 'task', sessionId: 'task-b', requestId: cardB.requestId }, shared.clock.now());
    shared.clock.advance(TTL + 1);
    const row = shared.permissions.get(cardB.requestId);
    const receipt = mods.permissions.permissionReceipt(row, { kind: 'task', sessionId: 'task-b', requestId: cardB.requestId }, shared.clock.now());
    const actual = { cancel, requestStatus: fresh?.status, lateOld: { ok: lateOld.ok, error: lateOld.error },
      lateFresh: lateFresh ? { ok: lateFresh.ok, error: lateFresh.error } : null,
      permissionRowAtCancel: { status: rowAtCancel.status, decision: rowAtCancel.decision, outcome: rowAtCancel.outcome },
      receiptAtCancel,
      permissionRowAfterTtl: { status: row.status, decision: row.decision, outcome: row.outcome },
      receiptAfterTtl: receipt, executions: mutationsFor(shared, cardB.requestId).length, state: (await sch.getTask('task-b'))?.state };
    const terminal = row.status === 'completed' && Boolean(row.outcome);
    return ensure(actual.executions === 0 && actual.state === 'cancelled' && terminal && receiptAtCancel.outcome !== 'pending', actual,
      !terminal ? 'permission_row_not_terminal' : (receiptAtCancel.outcome === 'pending' ? 'receipt_still_pending' : 'assertion_mismatch'));
  } });

await caseFn({ id: 'task:cancel-after-allow-queued', suite: 'taskRaces',
  title: '任务已批准 allow 但排队时取消：零执行且权限/回执应终态 queue_cancelled，而不是永久 claimed',
  expected: { executions: 0, permissionTerminal: true, receiptNotClaimed: true },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1688-1768' }],
  defect: { id: 'DEF-V15R-01', severity: 'P2', title: '任务取消未结算权限存储：pending 行永久残留且 TTL 内回执 pending；已 claim 排队取消后永久 claimed 且回执仍为 claimed' },
  run: async () => {
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath: ':memory:', clock });
    const fB = shared.realStore.deliver({ name: 'cancel-q.md', content: 'b', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: fB.id, folder: '归档B' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, concurrency: () => 1 });
    world.hold.add('task-a');
    world.addTask('task-b', { title: 'B', ask: askFor(cardB) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    world.addTask('task-a', { title: 'A' });
    await sch.kick();
    await waitTaskState(sch, 'task-a', 'running');
    const req = pendingReq(sch, 'task-b');
    const appr = await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    const claimedRow = shared.permissions.get(cardB.requestId);
    const cancel = await sch.cancelTask('task-b');
    const subA = world.submissions.find(s => s.sessionId === 'task-a' && !s.done);
    world.finish(subA, 'completed');
    for (let i = 0; i < 30; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const receipt = mods.permissions.permissionReceipt(row, { kind: 'task', sessionId: 'task-b', requestId: cardB.requestId }, clock.now());
    const actual = { appr: appr.status, claimed: { status: claimedRow.status, decision: claimedRow.decision }, cancel,
      permissionRow: { status: row.status, decision: row.decision, outcome: row.outcome },
      receipt, state: (await sch.getTask('task-b'))?.state,
      executions: mutationsFor(shared, cardB.requestId).length };
    const terminal = row.status === 'completed' && row.outcome === 'queue_cancelled';
    const receiptNotClaimed = receipt.outcome !== 'claimed';
    return ensure(actual.executions === 0 && actual.state === 'cancelled' && terminal && receiptNotClaimed, actual,
      !terminal ? 'permission_row_still_claimed' : 'receipt_still_claimed');
  } });

await caseFn({ id: 'task:cancel-late-approval', suite: 'taskRaces',
  title: '任务取消后迟到批准（旧/新版本）：均被拒且零执行，任务保持 cancelled',
  expected: { rejected: true, executions: 0, state: 'cancelled' },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const reqOld = pendingReq(sch, 'task-b');
    await sch.cancelTask('task-b');
    const fresh = sch.listRequests('task-b').at(-1);
    const oldRes = await attempt(() => sch.resolvePermission({ requestId: reqOld.requestId, decision: 'allow', sessionId: 'task-b', version: reqOld.version }));
    const freshRes = fresh ? await attempt(() => sch.resolvePermission({ requestId: fresh.requestId, decision: 'allow', sessionId: 'task-b', version: fresh.version })) : { ok: false, error: 'no_fresh_request' };
    for (let i = 0; i < 10; i++) await flush();
    const actual = { oldRes: { ok: oldRes.ok, error: oldRes.error },
      freshRes: { ok: freshRes.ok, error: freshRes.error },
      state: (await sch.getTask('task-b'))?.state,
      executions: mutationsFor(shared, cardB.requestId).length };
    return ensure(oldRes.ok === false && freshRes.ok === false && actual.executions === 0 &&
      actual.state === 'cancelled', actual);
  } });

await caseFn({ id: 'task:restart-claimed-queued', suite: 'taskRaces',
  title: '任务已 claim allow 排队时 SQLite 重启：恢复 needs_review，不重放，任务失败中断且零执行',
  expected: { recovered: 1, outcome: 'needs_review', executions: 0, stateTerminal: true },
  evidence: [{ file: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs', lines: '1770-1848' }],
  run: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v15races-'));
    const dbPath = path.join(dir, 'task.db');
    const statePath = path.join(dir, 'state.json');
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath, clock });
    const fB = shared.realStore.deliver({ name: 'rq-b.md', content: 'b', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: fB.id, folder: '归档B' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, statePath, concurrency: () => 1 });
    world.hold.add('task-a');
    world.addTask('task-b', { title: 'B', ask: askFor(cardB) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    world.addTask('task-a', { title: 'A' });
    await sch.kick();
    await waitTaskState(sch, 'task-a', 'running');
    const req = pendingReq(sch, 'task-b');
    await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    await sch.close();
    shared.close();
    const clock2 = makeClock(BASE + 10);
    const shared2 = createShared({ mods, dbPath, clock: clock2 });
    const recovered = shared2.permissions.recoverInterrupted(clock2.now());
    const world2 = createTaskWorld({ shared: shared2, mods, statePath, concurrency: () => 1 });
    const sch2 = await world2.makeScheduler();
    const summary = await sch2.recover();
    await sch2.kick();
    for (let i = 0; i < 30; i++) await flush();
    const row = shared2.permissions.get(cardB.requestId);
    const task = await sch2.getTask('task-b');
    const actual = { recovered, summary, row: { status: row.status, decision: row.decision, outcome: row.outcome },
      state: task?.state, error: task?.error, executions: shared2.storeCalls.length };
    shared2.close(); fs.rmSync(dir, { recursive: true, force: true });
    return ensure(recovered === 1 && row.status === 'completed' && row.decision === 'allow' &&
      row.outcome === 'needs_review' && actual.executions === 0 &&
      ['failed', 'stopped', 'cancelled'].includes(task?.state), actual);
  } });

await caseFn({ id: 'task:restart-running-claimed', suite: 'taskRaces',
  title: '任务已开始执行已批准操作时进程中断：重启恢复 needs_review，不重放该操作',
  expected: { outcome: 'needs_review', executionsAfterRestart: 0 },
  run: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v15races-'));
    const dbPath = path.join(dir, 'task-run.db');
    const statePath = path.join(dir, 'state.json');
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath, clock });
    const fB = shared.realStore.deliver({ name: 'rr-b.md', content: 'b', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: fB.id, folder: '归档B' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, statePath, concurrency: () => 1 });
    world.addTask('task-b', { title: 'B', ask: askFor(cardB) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    // Freeze the resumed round after admission but before coordinate executes.
    let releaseGate; world.executionGate = new Promise(resolve => { releaseGate = resolve; });
    const req = pendingReq(sch, 'task-b');
    await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    await waitTaskState(sch, 'task-b', 'running');
    const beforeCrash = shared.permissions.get(cardB.requestId);
    const beforeState = (await sch.getTask('task-b'))?.state;
    shared.close();
    const clock2 = makeClock(BASE + 10);
    const shared2 = createShared({ mods, dbPath, clock: clock2 });
    const recovered = shared2.permissions.recoverInterrupted(clock2.now());
    const row0 = shared2.permissions.get(cardB.requestId);
    const world2 = createTaskWorld({ shared: shared2, mods, statePath, concurrency: () => 1 });
    const sch2 = await world2.makeScheduler();
    await sch2.recover();
    await sch2.kick();
    for (let i = 0; i < 20; i++) await flush();
    const row = shared2.permissions.get(cardB.requestId);
    const task = await sch2.getTask('task-b');
    const actual = { recovered, beforeCrash: { status: beforeCrash.status, decision: beforeCrash.decision, outcome: beforeCrash.outcome },
      beforeState, preRecoverStatus: row0.status, row: { status: row.status, outcome: row.outcome },
      state: task?.state, error: task?.error, executionsAfterRestart: shared2.storeCalls.length };
    shared2.close(); fs.rmSync(dir, { recursive: true, force: true });
    return ensure(recovered === 1 && beforeCrash.status === 'claimed' && beforeState === 'running' &&
      row.status === 'completed' && row.outcome === 'needs_review' && shared2.storeCalls.length === 0, actual);
  } });

await caseFn({ id: 'task:restart-pending-approval', suite: 'taskRaces',
  title: '任务待审批请求跨 SQLite 重启保留：重启后仍可批准并只执行一次',
  expected: { recovered: 0, requestPending: true, executedOnce: 1 },
  run: async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v15races-'));
    const dbPath = path.join(dir, 'task-pend.db');
    const statePath = path.join(dir, 'state.json');
    const clock = makeClock(BASE);
    const shared = createShared({ mods, dbPath, clock });
    const fB = shared.realStore.deliver({ name: 'rp-b.md', content: 'b', folder: '' });
    const cardB = makeCard(mods, { source: { kind: 'task', sessionId: 'task-b' }, params: { id: fB.id, folder: '归档B' },
      store: shared.store, createdAt: clock.now() });
    const world = createTaskWorld({ shared, mods, statePath, concurrency: () => 1 });
    world.addTask('task-b', { title: 'B', ask: askFor(cardB) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitTaskState(sch, 'task-b', 'waiting_approval');
    const req = pendingReq(sch, 'task-b');
    await sch.close(); shared.close();
    const clock2 = makeClock(BASE + 1000);
    const shared2 = createShared({ mods, dbPath, clock: clock2 });
    const recovered = shared2.permissions.recoverInterrupted(clock2.now());
    const world2 = createTaskWorld({ shared: shared2, mods, statePath, concurrency: () => 1 });
    const sch2 = await world2.makeScheduler();
    const summary = await sch2.recover();
    const requests = sch2.listRequests('task-b');
    const pending = requests.find(r => r.requestId === req.requestId);
    const res = await sch2.resolvePermission({ requestId: pending.requestId, decision: 'allow', sessionId: 'task-b', version: pending.version });
    await waitTaskTerminal(sch2, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const row = shared2.permissions.get(cardB.requestId);
    const actual = { recovered, summary, requestPending: pending?.status === 'pending', res: res.status,
      row: { status: row.status, decision: row.decision, outcome: row.outcome },
      executions: mutationsFor(shared2, cardB.requestId).length };
    shared2.close(); fs.rmSync(dir, { recursive: true, force: true });
    return ensure(recovered === 0 && pending?.status === 'pending' && res.status === 'answered' &&
      row.outcome === 'executed' && actual.executions === 1, actual);
  } });

await caseFn({ id: 'task:disconnect-receipt', suite: 'taskRaces',
  title: '任务审批回包丢失后重试：不重复入队/执行，/permission receipt 返回已接受决定',
  expected: { retryRejected: true, executions: 1, receiptAccepted: true },
  run: async () => {
    const { shared, world, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const body = { requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version };
    const first = await attempt(() => sch.resolvePermission(body));
    const retry = await attempt(() => sch.resolvePermission(body));
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const receipt = mods.permissions.permissionReceipt(shared.permissions.get(cardB.requestId),
      { kind: 'task', sessionId: 'task-b', requestId: cardB.requestId }, shared.clock.now());
    const actual = { first: { ok: first.ok, status: first.value?.status }, retry: { ok: retry.ok, error: retry.error },
      receipt, executions: mutationsFor(shared, cardB.requestId).length,
      claims: world.calls.permissionClaims.length };
    return ensure(first.ok && first.value.status === 'answered' && retry.ok === false &&
      receipt.accepted === true && receipt.decision === 'allow' && receipt.outcome === 'executed' &&
      actual.executions === 1 && actual.claims === 1, actual);
  } });

await caseFn({ id: 'task:source-session-mismatch', suite: 'taskRaces',
  title: '任务审批归属错配（错误 sessionId / 版本）：拒绝且不落 claim，正确归属只执行一次',
  expected: { wrongSessionRejected: true, wrongVersionRejected: true, correctExecutes: 1 },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const wrongSession = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-c', version: req.version }));
    const wrongVersion = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version + 99 }));
    const rowDuring = shared.permissions.get(cardB.requestId);
    const right = await sch.resolvePermission({ requestId: req.requestId, decision: 'allow', sessionId: 'task-b', version: req.version });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const actual = { wrongSession: { ok: wrongSession.ok, error: wrongSession.error },
      wrongVersion: { ok: wrongVersion.ok, error: wrongVersion.error },
      rowDuring: { status: rowDuring.status, decision: rowDuring.decision },
      right: right.status, executions: mutationsFor(shared, cardB.requestId).length };
    return ensure(wrongSession.ok === false && wrongVersion.ok === false &&
      rowDuring.status === 'pending' && right.status === 'answered' && actual.executions === 1, actual);
  } });

await caseFn({ id: 'task:automatic-mode-mismatch', suite: 'taskRaces',
  title: '任务自动授权模式变化：旧 automaticMode 批准被拒且保持 pending，显式批准执行一次',
  expected: { staleRejected: true, staleError: 'bunny_task_request_mismatch', executedOnce: 1 },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const stale = await attempt(() => sch.resolvePermission({ requestId: req.requestId, decision: 'allow',
      sessionId: 'task-b', version: req.version, automaticMode: 'bypassPermissions' }));
    const rowDuring = shared.permissions.get(cardB.requestId);
    const right = await sch.resolvePermission({ requestId: req.requestId, decision: 'allow',
      sessionId: 'task-b', version: req.version, automaticMode: 'default' });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 10; i++) await flush();
    const actual = { stale: { ok: stale.ok, error: stale.error }, rowDuring: rowDuring.status,
      right: right.status, executions: mutationsFor(shared, cardB.requestId).length };
    return ensure(stale.ok === false && stale.error === 'bunny_task_request_mismatch' &&
      rowDuring.status === 'pending' && right.status === 'answered' && actual.executions === 1, actual);
  } });

await caseFn({ id: 'task:deny', suite: 'taskRaces',
  title: '任务审批拒绝：持久 denied、零工具变更、任务结束且回执 decision=deny',
  expected: { outcome: 'denied', executions: 0, receiptDecision: 'deny' },
  run: async () => {
    const { shared, cardB, sch } = await twoWaitingTasks();
    const req = pendingReq(sch, 'task-b');
    const res = await sch.resolvePermission({ requestId: req.requestId, decision: 'deny', sessionId: 'task-b', version: req.version });
    await waitTaskTerminal(sch, 'task-b');
    for (let i = 0; i < 15; i++) await flush();
    const row = shared.permissions.get(cardB.requestId);
    const receipt = mods.permissions.permissionReceipt(row, { kind: 'task', sessionId: 'task-b', requestId: cardB.requestId }, shared.clock.now());
    const actual = { res: res.status, row: { status: row.status, decision: row.decision, outcome: row.outcome },
      receipt, executions: mutationsFor(shared, cardB.requestId).length,
      state: (await sch.getTask('task-b'))?.state };
    return ensure(res.status === 'answered' && row.status === 'completed' && row.decision === 'deny' &&
      row.outcome === 'denied' && receipt.decision === 'deny' && receipt.outcome === 'denied' &&
      actual.executions === 0, actual);
  } });

// ---------------------------------------------------------------------------
// S4 host-only microbenchmark (distinguished from simulated clock/device)
// ---------------------------------------------------------------------------
let bench = null;
await caseFn({ id: 'bench:permission-contention', suite: 'benchmark',
  title: '宿主机基准：权限争用 200 轮×5 并发与 20 个任务审批周期（模拟时钟，非真机）',
  expected: { accepted: 200, rejected: 800, cycles: 20 },
  run: async () => {
    const rounds = 200; const contenders = 5;
    const { shared } = directStore();
    const start1 = performance.now();
    let accepted = 0, rejected = 0;
    for (let i = 0; i < rounds; i++) {
      const card = cardFor(shared, { requestId: 'perm_bench-' + String(i).padStart(4, '0') + '-zz' });
      shared.permissions.create({ messageId: 'bm-' + i, permission: card, nowMs: shared.clock.now() });
      const results = await Promise.all(Array.from({ length: contenders }, (_, k) =>
        attempt(() => shared.permissions.claim(claimArgs(shared, 'bm-' + i, card, k % 2 ? 'deny' : 'allow', card.expiresAt - 1)))));
      accepted += results.filter(r => r.ok).length;
      rejected += results.filter(r => !r.ok).length;
    }
    const claimWallMs = performance.now() - start1;
    // Task approval cycles on a fresh world.
    const clock2 = makeClock(BASE);
    const shared2 = createShared({ mods, dbPath: ':memory:', clock: clock2 });
    const files = Array.from({ length: 20 }, (_, i) => shared2.realStore.deliver({ name: 'bench-' + i + '.md', content: 'x', folder: '' }));
    const world = createTaskWorld({ shared: shared2, mods, concurrency: () => 4 });
    const cards = files.map((file, i) => makeCard(mods, {
      source: { kind: 'task', sessionId: 'bench-' + i }, params: { id: file.id, folder: '归档' },
      store: shared2.store, createdAt: clock2.now(), requestId: 'perm_bench-task-' + String(i).padStart(4, '0'),
    }));
    for (let i = 0; i < 20; i++) world.addTask('bench-' + i, { title: 'B' + i, ask: askFor(cards[i]) });
    const sch = await world.makeScheduler();
    await sch.kick();
    await waitFor(async () => {
      const list = await Promise.all(Array.from({ length: 20 }, (_, i) => sch.getTask('bench-' + i)));
      return list.every(t => t?.state === 'waiting_approval');
    }, { attempts: 600, message: 'bench waiting' });
    const start2 = performance.now();
    const reqs = await Promise.all(Array.from({ length: 20 }, async (_, i) => pendingReq(sch, 'bench-' + i)));
    await Promise.all(reqs.map((req, i) => sch.resolvePermission({ requestId: req.requestId,
      decision: 'allow', sessionId: 'bench-' + i, version: req.version })));
    await waitFor(async () => {
      const list = await Promise.all(Array.from({ length: 20 }, (_, i) => sch.getTask('bench-' + i)));
      return list.every(t => t?.state === 'completed');
    }, { attempts: 1200, message: 'bench completed' });
    const taskWallMs = performance.now() - start2;
    bench = {
      environment: { host: process.platform + '-' + process.arch, node: process.version, simulatedClockBase: BASE,
        note: '宿主墙钟耗时；TTL 使用模拟时钟 advance，不包含真机/WebView/Flutter/Android 调度开销' },
      permissionClaimContention: { rounds, contenders, accepted, rejected, hostWallMs: Math.round(claimWallMs * 100) / 100 },
      taskApprovalCycles: { tasks: 20, concurrency: 4, hostWallMs: Math.round(taskWallMs * 100) / 100,
        executions: shared2.storeCalls.length },
      androidDevice: 'BLOCKED',
    };
    return ensure(accepted === 200 && rejected === 800 && shared2.storeCalls.length === 20, bench);
  } });

// ---------------------------------------------------------------------------
// S5 BLOCKED / NOT_RUN accepted gaps
// ---------------------------------------------------------------------------
const missingToolchain = ['flutter', 'dart', 'gradle', 'java', 'javac', 'kotlinc', 'adb'].filter(t => !toolchain[t]);
cases.push({ id: 'blocked:android-arm64-preview', suite: 'blocked',
  title: 'Android ARM64 BUNNY_PREVIEW=true 真机进程/HTTP/Flutter 审批 UI 端到端竞态',
  expected: { status: 'BLOCKED' }, status: 'BLOCKED',
  actual: { missingToolchain, reason: '沙箱无 Android SDK/NDK/Gradle/设备，无法构建或运行真实 APK；已用真实 Node 产品模块与 SQLite 覆盖协议/调度路径' }, error: null });
cases.push({ id: 'blocked:flutter-widget-ledger', suite: 'blocked',
  title: 'Flutter ApprovalLedger/BunnyApprovalQueue Widget 竞态与帧延迟',
  expected: { status: 'BLOCKED' }, status: 'BLOCKED',
  actual: { missingToolchain: missingToolchain.filter(t => ['flutter', 'dart'].includes(t)), reason: '无 Flutter/Dart SDK；仅静态核对 Dart 台账/归属代码与服务器回执测试' }, error: null });
cases.push({ id: 'notrun:account-switch-runtime', suite: 'notrun',
  title: '真实切换账号时旧审批卡/旧任务请求/旧 SQLite 串线实测',
  expected: { status: 'NOT_RUN' }, status: 'NOT_RUN',
  actual: { reason: '需 Flutter/Android 账号切换环境；模块级已覆盖 source.sessionId 错配拒绝、receipt askId/sessionId 拒绝与权限表无账号列静态风险',
    coveredBy: ['main:source-change-account', 'store:source-and-receipt-isolation'] }, error: null });
cases.push({ id: 'notrun:official-runtime', suite: 'notrun',
  title: '官方 TypeScript 运行时编译执行对照',
  expected: { status: 'NOT_RUN' }, status: 'NOT_RUN',
  actual: { reason: '官方参考为只读源码快照；本仓无官方 workspace node_modules/编译产物，按约定只读核对源码取证' }, error: null });
cases.push({ id: 'notrun:v15-retest', suite: 'notrun',
  title: 'V15 集成 SHA 收到后同夹具复测',
  expected: { status: 'NOT_RUN' }, status: 'NOT_RUN',
  actual: { reason: '尚未收到 V15 集成 SHA；收到后同一会话使用同一 --root/夹具复测并分目录留存' }, error: null });

// ---------------------------------------------------------------------------
// Summary and writes
// ---------------------------------------------------------------------------
const summary = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0, total: cases.length };
for (const c of cases) summary[c.status] = (summary[c.status] ?? 0) + 1;
const result = {
  meta: {
    tool: 'v15-races', suite: 'MCode05 multi-session approval races and duplicate execution',
    baselineSha: BASELINE_SHA, baselineTree, head, tree, branch,
    node: nodeVersion, platform: process.platform, arch: process.arch,
    root: ROOT, officialSha: OFFICIAL_SHA, officialPath: OFFICIAL,
    generatedAt: new Date().toISOString(), toolchain,
    status: head === BASELINE_SHA ? 'V14_BASELINE' : 'RETEST',
    worktreeStatus, script: 'dsh-go/tooling/bunny-reliability/v15-races/run.mjs',
    clock: { simulatedBase: BASE, ttlMs: TTL, note: 'TTL/队列推进使用可控时钟；benchmark 宿主耗时单独列出' },
    officialFacts,
  },
  summary,
  defects: (() => {
    const merged = new Map();
    for (const item of defects) {
      if (!merged.has(item.id)) merged.set(item.id, { ...item, caseIds: [item.caseId] });
      else merged.get(item.id).caseIds.push(item.caseId);
    }
    return [...merged.values()];
  })(),
  observations,
  bench,
  cases,
  gaps: cases.filter(c => c.status === 'BLOCKED' || c.status === 'NOT_RUN').map(c => ({ id: c.id, status: c.status, title: c.title })),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
const lines = ['# V15 races results summary', 'generatedAt: ' + result.meta.generatedAt,
  'head: ' + head + ' (' + branch + ')', 'baseline: ' + BASELINE_SHA,
  'summary: ' + JSON.stringify(summary), '', 'FAIL:'];
for (const c of cases.filter(c => c.status === 'FAIL')) {
  lines.push('- ' + c.id + ' | ' + c.title + ' | ' + (c.error ?? '') + ' | actual=' + JSON.stringify(c.actual));
}
lines.push('', 'DEFECTS:');
for (const d of result.defects) lines.push('- ' + d.id + ' [' + d.severity + '] ' + d.title + ' | cases=' + d.caseIds.join(','));
lines.push('', 'OBSERVATIONS:');
for (const o of observations) lines.push('- ' + o.id + ' [' + o.severity + '] ' + o.title + ' | case=' + o.caseId);
lines.push('', 'BLOCKED/NOT_RUN:');
for (const c of cases.filter(c => c.status === 'BLOCKED' || c.status === 'NOT_RUN')) lines.push('- ' + c.status + ' ' + c.id + ' | ' + c.title);
fs.writeFileSync(OUT.replace(/results\.json$/, 'SUMMARY.md'), lines.join('\n') + '\n');
console.log(JSON.stringify(summary));
console.log('results:', OUT);
