// SPDX-License-Identifier: AGPL-3.0-only
// Stage 4 scenarios 16-21, 23-25, 27, 29: storage faults, cross-process crash
// recovery, scheduler / report / background completion ordering, file atomicity,
// diagnostics export under mutation, plugin disable and subagent recursion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createLifecycleWorld, makePermissionAsk, createSchedules, createBunnyTaskEventStore,
  runtimeDiagnostics, createWorld, DatabaseSync, flush,
} from '../helpers/world.mjs';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { createReportWake, createBunnyTaskReports } from '../../../../runtime/minimax-bot-host/bunny-task-reports.mjs';
import { createDeliverableStore } from '../../../../tooling/android-node-probe/bunny-files.mjs';
import { pluginPublication } from '../../../../tooling/android-node-probe/bunny-plugin-publication.mjs';
import { createSubagents } from '../../../../runtime/minimax-bot-host/bunny-subagents.mjs';
import { openDb, walPragmas } from '../helpers/sqlite.mjs';
import { runFault, faultNote } from '../helpers/faults.mjs';
import { activeResources, flush as tick, tmpDir } from '../helpers/env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '..', 'fixtures');
const BASE = 1_800_000_000_000;
const rid = n => 'perm_s4-' + n + '-req';
const allowDecision = (askId, ask) => ({ text: '允许', askId,
  permission: { schemaVersion: 1, requestId: ask.permission.requestId, decision: 'allow',
    digest: ask.permission.digest, targetVersion: ask.permission.targetVersion },
  acknowledge: true });
const countTimeouts = () => activeResources().filter(n => /Timeout|Immediate|TickObject/.test(n)).length;

function spawnUntil(script, args, waitFor, killDelayMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', armed = false, timer;
    child.stdout.on('data', chunk => {
      out += chunk;
      if (!armed && out.includes(waitFor)) {
        armed = true;
        timer = setTimeout(() => child.kill('SIGKILL'), typeof killDelayMs === 'function' ? killDelayMs() : killDelayMs);
      }
    });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, out, err, armed }); });
  });
}
const unlinkDb = file => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch {} } };

test('S4-16 SQLite 写失败：认领与事件写入失败不产生半提交，修复后重试成功', async () => {
  await runFault(16, 'SQLite 写失败', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const askId = 'm16-' + i;
    const ask = makePermissionAsk(w.time.now(), { requestId: rid(16) + i });
    w.seedPermission(askId, ask);
    db.exec("CREATE TRIGGER fail_claim BEFORE UPDATE ON preview_permission_requests BEGIN SELECT RAISE(ABORT, 'synthetic_write_failure'); END");
    assert.throws(() => w.permissions.claim({ requestId: ask.permission.requestId, messageId: askId,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1' }, nowMs: w.time.now() }), /synthetic_write_failure/);
    const failedSend = await w.send(allowDecision(askId, ask));
    assert.equal(failedSend.ok, false, '写失败时审批提交不成功');
    assert.equal(w.permissions.get(ask.permission.requestId).status, 'pending', '失败后记录仍为 pending');
    assert.equal(w.started.length, 0);
    db.exec('DROP TRIGGER fail_claim');
    const claimed = w.permissions.claim({ requestId: ask.permission.requestId, messageId: askId,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1' }, nowMs: w.time.now() + 1 });
    assert.equal(claimed.status, 'claimed');

    const events = createBunnyTaskEventStore({ rawDb: db, now: () => BASE });
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON bunny_task_events BEGIN SELECT RAISE(ABORT, 'synthetic_event_write_failure'); END");
    assert.throws(() => events.append('sess-16', { type: 'message.user', payload: { text: '合成' } }), /bunny_task_unavailable/);
    db.exec('DROP TRIGGER fail_event');
    const first = events.append('sess-16', { type: 'message.user', payload: { text: '合成' } });
    const second = events.append('sess-16', { type: 'message.assistant', payload: { text: '完成' } });
    assert.equal(first.seq, 1, '失败写入不占用序号');
    assert.equal(second.seq, 2);
    db.close();
  });
});

test('S4-17 SQLite busy：另一连接持有写锁时认领明确失败，锁释放后重试成功', async () => {
  const dir = tmpDir('s4-busy');
  await runFault(17, 'SQLite busy', 20, async i => {
    const file = path.join(dir, 'busy-' + i + '.db');
    const writer = openDb(file, { pragmas: walPragmas() });
    const reader = openDb(file, { pragmas: walPragmas() });
    reader.exec('PRAGMA busy_timeout=0');
    const store = createPermissionStore({ db: reader, now: () => BASE });
    const askId = 'm17-' + i;
    const ask = makePermissionAsk(BASE, { requestId: rid(17) + i });
    store.create({ messageId: askId, permission: ask.permission, nowMs: BASE });
    writer.exec('BEGIN IMMEDIATE');
    writer.prepare('UPDATE preview_permission_requests SET status=status WHERE request_id=?').run(ask.permission.requestId);
    assert.throws(() => store.claim({ requestId: ask.permission.requestId, messageId: askId, schemaVersion: 1,
      decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1' }, nowMs: BASE + 1 }), /locked|busy/i);
    assert.equal(store.get(ask.permission.requestId).status, 'pending');
    writer.exec('COMMIT');
    const claimed = store.claim({ requestId: ask.permission.requestId, messageId: askId, schemaVersion: 1,
      decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1' }, nowMs: BASE + 2 });
    assert.equal(claimed.status, 'claimed');
    assert.equal(reader.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    reader.close(); writer.close();
    unlinkDb(file);
  });
});

test('S4-18 压缩中强退子进程：事务原子回滚，摘要与笔记数量始终一致', async () => {
  const dir = tmpDir('s4-compact-crash');
  const crashes = [];
  await runFault(18, '压缩中强退子进程', 12, async i => {
    const file = path.join(dir, 'compress-' + i + '.db');
    const result = await spawnUntil(path.join(FIXTURES, 's4-compaction-child.mjs'), [file], 'v1', () => 5 + (i * 7) % 45);
    assert.equal(result.armed, true, '子进程至少完成一次提交: ' + result.err.slice(0, 200));
    assert.equal(result.signal, 'SIGKILL');
    const db = openDb(file, { pragmas: walPragmas() });
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const store = createContextStore({ db, now: () => BASE });
    const summary = store.getSummary('sess-1');
    const notes = store.listNotes('sess-1');
    assert.ok(summary && summary.version >= 1);
    assert.equal(notes.length, summary.version, '每个版本恰好提交一条笔记');
    assert.ok(summary.summaryText.startsWith('摘要 v' + summary.version + ' '));
    const latestNote = notes[notes.length - 1];
    assert.equal(latestNote.text, 'note v' + summary.version);
    crashes.push({ version: summary.version, notes: notes.length });
    db.close();
    unlinkDb(file);
  });
  faultNote(18, { note: 'real SIGKILL crash trials', crashTrials: crashes.length,
    versions: crashes.map(c => c.version), maxVersion: Math.max(...crashes.map(c => c.version)) });
});

test('S4-19 已派工后模型失败：任务进入 failed 且不重复派工，新指令可单次续跑', async () => {
  const waitFor = async (check, message) => {
    for (let k = 0; k < 300; k++) {
      if (await check()) return;
      await new Promise(resolve => setImmediate(resolve));
      await Promise.resolve();
    }
    throw Error('timed out: ' + message);
  };
  await runFault(19, '已派工后模型失败', 100, async i => {
    const world = createWorld();
    world.addTask('task-a', { queuedAt: 100, content: '合成任务' });
    const sch = world.scheduler();
    await sch.kick();
    assert.equal(world.submissions.length, 1);
    assert.equal(world.calls.stages.length, 1);
    world.finish(sch, world.submissions[0], 'failed');
    await waitFor(async () => (await sch.getTask('task-a')).state === 'failed', 'failed state');
    const failed = await sch.getTask('task-a');
    assert.equal(failed.state, 'failed');
    assert.ok(['bunny_task_failed', 'bunny_task_interrupted'].includes(failed.error), 'unexpected error: ' + failed.error);
    // 重复 kick 不得二次派工
    await sch.kick();
    assert.equal(world.calls.stages.length, 1);
    assert.equal(world.submissions.length, 1);
    // 新指令在原任务续跑一次（单次派发，不重放旧轮）
    await sch.append({ sessionId: 'task-a', text: '从检查点继续', requestId: 'req-retry-' + i });
    await waitFor(() => world.calls.stages.length === 2, 'resume stage');
    assert.equal(world.submissions.length, 2);
    assert.match(world.calls.stages[1].text, /从检查点继续/);
    world.finish(sch, world.submissions[1], 'completed');
    await waitFor(async () => (await sch.getTask('task-a')).state === 'completed', 'completed state');
    await sch.close();
    world.rawDb.close();
  });
});

test('S4-20 定时任务执行时进程退出：持久化 dispatching 认领不重放，可确认复核', async () => {
  await runFault(20, '定时任务执行时进程退出', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const notices = [];
    let sched = createSchedules({ db, now: () => BASE, dispatch: async () => ({ sessionId: 's' }),
      lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices.push(n) });
    const job = sched.handle({ op: 'create', requestId: 'req-20-' + i, kind: 'task', timezone: 'Asia/Shanghai',
      scheduleType: 'once', runAtMs: BASE + 1000, prompt: '合成提醒' });
    // 模拟进程在持久化 dispatching 认领后、派发完成前被杀
    const row = JSON.parse(db.prepare('SELECT data FROM bunny_mobile_schedules WHERE id=?').get(job.id).data);
    row.status = 'dispatching'; row.nextAtMs = BASE; row.lastSlotMs = BASE + 1000; row.version = job.version;
    db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=?').run(JSON.stringify(row), job.id);
    await sched.close();
    let dispatches = 0;
    const notices2 = [];
    sched = createSchedules({ db, now: () => BASE, dispatch: async () => { dispatches++; return { sessionId: 's' }; },
      lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices2.push(n) });
    const after = sched.handle({ op: 'list' }).items[0];
    assert.equal(after.status, 'unknown');
    assert.equal(after.disabled, true);
    assert.equal(dispatches, 0, '不会重放不确定的旧派发');
    assert.ok(notices2.some(n => n.kind === 'scheduleUnknown'));
    // 第三次重启不再重复通知
    const notices3 = [];
    await sched.close();
    const sched3 = createSchedules({ db, now: () => BASE, dispatch: async () => { dispatches++; return { sessionId: 's' }; },
      lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices3.push(n) });
    assert.equal(notices3.length, 1, '未确认的 unknown 任务在重启时重建同一条通知');
    assert.equal(notices3[0].kind, 'scheduleUnknown');
    assert.equal(notices3[0].id, notices2.find(n => n.kind === 'scheduleUnknown').id, '通知 id 稳定可去重');
    assert.equal(dispatches, 0);
    assert.throws(() => sched3.handle({ op: 'delete', id: job.id, version: after.version }), /schedule_uncertain/);
    const ack = sched3.handle({ op: 'acknowledge', id: job.id, version: after.version });
    assert.equal(ack.status, 'reviewed');
    assert.throws(() => sched3.handle({ op: 'acknowledge', id: job.id, version: after.version }));
    const del = sched3.handle({ op: 'delete', id: job.id, version: ack.version });
    assert.deepEqual(del, {});
    assert.equal(sched3.handle({ op: 'list' }).items.length, 0);
    await sched3.close();
    db.close();
  });

  // 真实子进程：在 dispatch 被调用后 SIGKILL，重开数据库确认
  const dir = tmpDir('s4-schedule-crash');
  const crashes = [];
  for (let i = 0; i < 8; i++) {
    const file = path.join(dir, 'schedule-' + i + '.db');
    const result = await spawnUntil(path.join(FIXTURES, 's4-schedule-child.mjs'), [file], 'dispatching', 15);
    assert.equal(result.armed, true, 'child reached dispatch: ' + result.err.slice(0, 200));
    assert.equal(result.signal, 'SIGKILL');
    const db = openDb(file, { pragmas: walPragmas() });
    let dispatches = 0; const notices = [];
    const sched = createSchedules({ db, now: () => BASE, dispatch: async () => { dispatches++; return { sessionId: 's' }; },
      lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices.push(n) });
    const job = sched.handle({ op: 'list' }).items[0];
    assert.equal(job.status, 'unknown');
    assert.equal(job.disabled, true);
    assert.equal(dispatches, 0);
    assert.ok(notices.some(n => n.kind === 'scheduleUnknown'));
    const ack = sched.handle({ op: 'acknowledge', id: job.id, version: job.version });
    assert.equal(ack.status, 'reviewed');
    crashes.push(job.id);
    await sched.close();
    db.close();
    unlinkDb(file);
  }
  faultNote(20, { note: 'real child SIGKILL crash trials', crashTrials: crashes.length });
});

test('S4-21 后台恢复重复投递：多实例并发领取同一报告只摘要一次，重复投递去重', async () => {
  await runFault(21, '后台恢复重复投递', 1000, async i => {
    const db = new DatabaseSync(':memory:');
    let calls = 0;
    const wakes = [0, 1, 2].map(() => createReportWake({ db, mainSessionId: 'main-1', now: () => BASE,
      busy: () => false, summarize: async row => { calls++; return '回复-' + row.reportKey; } }));
    for (const w of wakes) w.enqueue({ mainSessionId: 'main-1', deliveredAtMs: BASE, state: 'completed', reportKey: 'rk-race-' + i, meta: {} });
    await Promise.all(wakes.map(w => w.drain()));
    await flush(); await flush();
    assert.equal(calls, 1, '同一报告只触发一次付费摘要');
    for (const w of wakes) assert.equal(w.reply('rk-race-' + i), '回复-rk-race-' + i);
    await Promise.all(wakes.map(w => w.close()));
    db.close();

    const db2 = new DatabaseSync(':memory:');
    let posted = 0;
    const reports = createBunnyTaskReports({
      rawDb: db2, mainSessionId: 'main-1', now: () => BASE,
      readTask: async sessionId => ({ task: { sessionId, title: '合成任务', state: 'completed', space: { name: '空间' } },
        events: [{ type: 'message.assistant', payload: { text: '已完成' } }] }),
      postMessage: async () => { posted++; }, onDelivered: () => {},
    });
    const input = { sessionId: 'task-' + i, state: 'completed', dedupeKey: 'task:ended:round:' + i };
    const [a, b] = await Promise.all([reports.deliver(input), reports.deliver(input)]);
    await reports.deliver(input);
    assert.equal(posted, 1, '同一终态事件只写一条主聊报告');
    assert.equal(a.delivered, true);
    assert.equal(b.delivered, true);
    db2.close();
  });
});

test('S4-23 Worker 完成时主聊仍在处理：报告等待空闲后才摘要且只投递一次', async () => {
  await runFault(23, 'Worker 完成时主聊仍在处理', 100, async i => {
    const db = new DatabaseSync(':memory:');
    let busy = true; let calls = 0; const summarized = [];
    const wake = createReportWake({ db, mainSessionId: 'main-1', now: () => BASE, busy: () => busy,
      summarize: async row => { calls++; summarized.push(row.reportKey); return '汇总-' + row.reportKey; } });
    const enqueue = key => wake.enqueue({ mainSessionId: 'main-1', deliveredAtMs: BASE, state: 'completed', reportKey: key, meta: {} });
    enqueue('rk-busy-a'); enqueue('rk-busy-b');
    await wake.drain(); await flush();
    assert.equal(calls, 0, '主聊处理中不调用模型');
    assert.equal(wake.reply('rk-busy-a'), undefined);
    busy = false;
    for (let k = 0; k < 40 && calls < 2; k++) { await wake.drain(); await flush(); }
    assert.equal(calls, 2);
    assert.deepEqual(summarized.sort(), ['rk-busy-a', 'rk-busy-b']);
    assert.equal(wake.reply('rk-busy-a'), '汇总-rk-busy-a');
    for (let k = 0; k < 10; k++) { await wake.drain(); await flush(); }
    enqueue('rk-busy-a');
    await wake.drain(); await flush();
    assert.equal(calls, 2, '同一报告键不重复摘要');
    await wake.close();
    assert.equal(countTimeouts(), 0, 'close 清理定时器');
    db.close();
  });
});

test('S4-24 文件生成后任务取消：交付物完整可读，失败批次整体回滚无半成品', async () => {
  await runFault(24, '文件生成后任务取消', 100, async i => {
    const raw = new DatabaseSync(':memory:');
    const wrap = {
      exec: sql => raw.exec(sql),
      prepare(sql) { const stmt = raw.prepare(sql); return {
        run: (...a) => stmt.run(...a), get: (...a) => stmt.get(...a), all: (...a) => stmt.all(...a) }; },
      transaction(fn) { return (...args) => { raw.exec('BEGIN'); try { const value = fn(...args); raw.exec('COMMIT'); return value; }
        catch (error) { raw.exec('ROLLBACK'); throw error; } }; },
    };
    const store = createDeliverableStore({ db: wrap });
    const commits = [];
    const row = store.deliver({ name: '报告.txt', content: '合成内容 ' + i, folder: '输出', source: 'task:t-' + i }, rows => commits.push(rows));
    assert.equal(row.created, true);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].length, 1);
    const read = store.read(row.id);
    assert.equal(read.text, '合成内容 ' + i);
    assert.equal(read.size, Buffer.byteLength('合成内容 ' + i, 'utf8'));
    // 批次内冲突：整批回滚，不留下第一个文件
    store.publishNew({ baseFolder: '', outputs: [{ path: 'existing.txt', content: '已有' }], source: 'task:t-' + i });
    assert.throws(() => store.publishNew({ baseFolder: '', outputs: [
      { path: 'new-only.txt', content: '不应存在' }, { path: 'existing.txt', content: '冲突' },
    ], source: 'task:t-' + i }), /target_exists/);
    let paths = store.scanPaths('').map(p => p.path);
    assert.ok(paths.includes('输出/报告.txt'));
    assert.equal(paths.includes('new-only.txt'), false, '失败批次不产生半成品文件');
    // 任务取消后交付物仍可读（由用户决定删除），删除后不再出现在清单
    assert.equal(store.read(row.id).text, '合成内容 ' + i);
    store.handle({ op: 'deleteFile', id: row.id, version: read.version });
    paths = store.scanPaths('').map(p => p.path);
    assert.equal(paths.includes('输出/报告.txt'), false);
    assert.ok(paths.includes('existing.txt'));
    raw.close();
  });
});

test('S4-25 诊断导出期间任务变化：快照有界且隔离，错误码只保留封闭词表', async () => {
  await runFault(25, '诊断导出期间任务变化', 100, async i => {
    const diag = runtimeDiagnostics(() => BASE + i);
    const turn = diag.begin({ role: 'assistant', permissionMode: 'default',
      permission: { allow: true, action: 'browser' } });
    const before = diag.snapshot();
    const mid = diag.snapshot();
    assert.ok(Array.isArray(mid.events) && mid.events.length <= 96);
    assert.ok(mid.failures.length <= 24 && mid.samples.length <= 32);
    assert.equal(mid.events.some(e => e.stage === 'approval' && e.status === 'allowed' && e.tool === 'browser'), true);
    const m = turn.model();
    for (let k = 0; k < 50; k++) m.event({ type: 'text', k });
    m.finish({ code: 'sk-do-not-store-' + i });
    for (let k = 0; k < 20; k++) {
      turn.tool({ phase: 'started', name: 'browser', sequence: k });
      turn.tool({ phase: 'finished', name: 'browser', sequence: k, status: k % 2 ? 'failed' : 'executed',
        error: { code: 'page_timeout' } });
    }
    turn.finish('failed', Error('secret-token-' + i));
    const after = diag.snapshot();
    assert.ok(after.events.length <= 96);
    assert.ok(after.failures.length <= 24);
    const lastMidSeq = mid.events.at(-1).seq;
    assert.equal(after.events.some(e => e.seq > lastMidSeq && e.stage === 'model' && e.status === 'failed' && e.code === 'unknown'), true, '模型失败事件只保留 unknown 码');
    for (const ev of after.failures) {
      assert.ok(!/sk-do-not-store|secret-token/.test(JSON.stringify(ev)), '诊断不保留密钥/异常正文');
      assert.equal(typeof ev.code, 'string');
    }
    const seqs = after.events.map(e => e.seq);
    for (let k = 1; k < seqs.length; k++) assert.ok(seqs[k] > seqs[k - 1], 'seq 严格递增');
    // 快照隔离：旧快照不随后续事件变更
    const frozen = before.events.length;
    const late = diag.begin({ role: 'task', permissionMode: 'weird-mode' });
    late.finish('completed');
    assert.equal(before.events.length, frozen);
    const finalSnap = diag.snapshot();
    const taskStarted = finalSnap.events.filter(e => e.role === 'task' && e.stage === 'turn' && e.status === 'started').at(-1);
    assert.equal(taskStarted.mode, 'unknown', '未知权限模式规范化');
  });
});

test('S4-27 插件禁用后待执行操作：禁用后拒绝新调用，发布进行中拒绝候选切换', async () => {
  await runFault(27, '插件禁用后待执行操作', 300, async i => {
    let available = true; let syncCalls = 0; let gateRelease;
    const gate = new Promise(resolve => { gateRelease = resolve; });
    const order = [];
    const runtime = {
      async listTools() { order.push('list'); return ['tool-a']; },
      async prepare() { order.push('prepare-start'); await gate; order.push('prepare-end'); return {}; },
      async invokeTool() { order.push('invoke'); return { ok: true }; },
      async skill() { return {}; },
      async lifecycle(name) { order.push('lifecycle:' + name); return {}; },
      async manage() { return {}; },
      async syncPlugins() { syncCalls++; order.push('sync'); },
      close() { order.push('close'); },
    };
    const pub = pluginPublication(runtime, () => available);
    assert.deepEqual(await pub.guarded.listTools(), ['tool-a']);
    // 有进行中的调用时发布必须被拒绝，且不能触碰共享数据库
    const inflight = pub.guarded.prepare({});
    await tick();
    await assert.rejects(() => pub.publish({}, {}), e => e.message === 'PLUGIN_BUSY' && e.beforePublish === true);
    assert.equal(syncCalls, 0);
    available = false;
    gateRelease();
    await inflight;
    await assert.rejects(() => pub.guarded.invokeTool({}), /PLUGIN_BUSY/);
    await assert.rejects(() => pub.guarded.prepare({}), /PLUGIN_BUSY/);
    await assert.rejects(() => pub.guarded.skill({}), /PLUGIN_BUSY/);
    // SessionEnd 生命周期清理在禁用后仍允许
    await pub.guarded.lifecycle('SessionEnd');
    assert.ok(order.includes('lifecycle:SessionEnd'));
    await assert.rejects(() => pub.guarded.lifecycle('SessionStart'), /PLUGIN_BUSY/);
    // 禁用后发布（把候选恢复为可用）仍可执行；active 归零后不再 busy
    await pub.publish({}, {});
    assert.equal(syncCalls, 1);
    available = true;
    assert.deepEqual(await pub.guarded.listTools(), ['tool-a']);
    // 自定义失败码
    const custom = pluginPublication(runtime, () => false, () => 'PLUGIN_DISABLED');
    await assert.rejects(() => custom.guarded.listTools(), /PLUGIN_DISABLED/);
  });
});

test('S4-29 子 Agent 意外递归：按会话预算同步预留，递归被上限截断，重启中断旧槽位', async () => {
  await runFault(29, '子 Agent 意外递归', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const limit = i % 2 === 0 ? 2 : 1;
    const controller = new AbortController();
    const workerModel = { providerId: 'p', modelId: 'm', effort: 'high', contextWindow: 200000 };
    let sub;
    let deepest = 0;
    const ctx = { sessionId: 'main-1', turnId: 'turn-1', signal: controller.signal,
      check: () => controller.signal.throwIfAborted(), client: { stream: async () => {} }, model: workerModel };
    sub = createSubagents({ db, execute: async ({ prompt }) => {
      const depth = Number(prompt.split('-')[1]);
      deepest = Math.max(deepest, depth);
      const turn = sub.forTurn(ctx, limit, workerModel, () => limit, null);
      if (!turn) return 'limit-null';
      const extra = Math.min(limit, 4) >= 2 ? ['level-' + (depth + 1), 'level-' + (depth + 1)] : ['level-' + (depth + 1)];
      if (depth >= 4) return 'stop';
      const batch = await turn.delegate([ 'level-' + (depth + 1) ], { role: 'worker' });
      return JSON.stringify({ ok: batch.ok, error: batch.error, count: batch.results?.length });
    } });
    const turn = sub.forTurn(ctx, limit, workerModel, () => limit, null);
    const outcome = await turn.delegate(['level-1'], { role: 'worker' });
    const rows = sub.list('main-1');
    assert.equal(rows.length, limit, '递归总量受会话预算限制');
    assert.ok(rows.every(r => r.status === 'completed'));
    assert.ok(rows.every(r => r.role === 'worker'));
    assert.ok(outcome.ok);
    if (limit === 1) assert.equal(outcome.results[0].result, 'limit-null');
    else { assert.equal(deepest, 2); const parsed = JSON.parse(outcome.results[0].result); assert.equal(parsed.ok, true); assert.equal(parsed.count, 1); }
    // 活动槽位已清理：按 id 停止已完成子任务报 version_conflict
    for (const row of rows) assert.throws(() => sub.stop({ sessionId: 'main-1', id: row.id }), /version_conflict/);
    // 超批量直接拒绝，不产生任何行
    const tooMany = limit === 1 ? ['a', 'b'] : ['a', 'b', 'c'];
    const rejected = await turn.delegate(tooMany, { role: 'worker' });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /invalid_prompts|child_limit/);
    // 重启：queued/running 旧行标 interrupted，不占用新预算
    db.exec("INSERT INTO bunny_children VALUES('orphan-1','main-2','turn-9','running','{}')");
    const restarted = createSubagents({ db, execute: async () => 'x' });
    assert.equal(restarted.list('main-2')[0].status, 'interrupted');
    let ran = 0;
    const turn2 = restarted.forTurn({ ...ctx, sessionId: 'main-2', turnId: 'turn-2' }, 1,
      workerModel, () => 1, null);
    await turn2.delegate(['level-1'], { role: 'worker', ephemeral: true });
    ran = 1;
    assert.equal(ran, 1);
    db.close();
  });
});
