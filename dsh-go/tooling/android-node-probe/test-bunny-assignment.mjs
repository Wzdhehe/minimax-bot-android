// SPDX-License-Identifier: AGPL-3.0-only
// Linux integration only. Two real SQLite databases (primary + Bunny store)
// are shared across fresh Node processes through eight granted descriptors,
// using the official Assignment repository, SessionRecordService and Space
// service from the pinned 787f87af source. No account, network or real data.
// Usage: node test-bunny-assignment.mjs <library.so> <wrapper.cjs> <source-root>
// Hosts without the Linux FD addon or the official source exit 2 (blocked).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeRoot, probeSchema } from './bunny-probe-parts.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const hostDir = resolve(here, '../../runtime/minimax-bot-host');
const cli = process.argv.slice(2);

const MODELS = {
  normal: { providerId: 'fixture', modelId: 'normal', effort: 'high', contextWindow: 120000, maxTokens: 8192 },
  legacy: { providerId: 'fixture', modelId: 'legacy', contextWindow: 60000 },
};

if (cli.length === 3) {
  await runParent(cli[0], cli[1], cli[2]);
} else if (cli[0] === '--phase' && cli.length === 7) {
  await runPhase(cli[1], cli[2], cli[3], cli[4], cli[5], cli[6]);
} else {
  console.error('BLOCKED: Linux SQLite FD addon, wrapper and the pinned official Bunny source are required; ' +
    'run via test-fd-vfs.py --bunny-source on Linux.');
  process.exit(2);
}

async function runParent(library, wrapper, source) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-assign-'));
  const fds = [];
  try {
    const storeDir = join(dir, 'store');
    execFileSync(process.execPath,
      [join(here, 'test-bunny-store.mjs'), '--build-store', storeDir, source],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180000 });
    const workDir = join(dir, 'work');
    fs.mkdirSync(workDir, { mode: 0o700 });
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(workDir, String(i)), 'wx+', 0o600));
    let state = {};
    const phase = (step, payload = {}) => {
      const result = execFileSync(process.execPath,
        [fileURLToPath(import.meta.url), '--phase', step, library, wrapper, storeDir, workDir,
          JSON.stringify({ ...state, ...payload })],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit', ...fds], timeout: 30000, env: {} });
      const last = result.trim().split('\n').at(-1);
      assert.ok(last, step + ' produced no result');
      return JSON.parse(last);
    };
    state = { ...state, ...phase('create', { allowModels: ['fixture/normal', 'fixture/legacy'] }) };
    state = { ...state, ...phase('seed-crashes') };
    state = { ...state, ...phase('recover', { allowModels: ['fixture/normal', 'fixture/legacy'] }) };
    state = { ...state, ...phase('restart', { allowModels: ['fixture/normal'] }) };
    assert.ok(fs.fstatSync(fds[0]).size > 0, 'primary database was not written');
    assert.ok(fs.fstatSync(fds[4]).size > 0, 'Bunny database was not written');
    console.log('PASS: official Assignment create/Space/Session/model snapshot, idempotent replay, ' +
      'crash recovery across processes, restart readback and isolation on Linux dual FDs only');
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runPhase(step, library, wrapper, storeDir, workDir, rawPayload) {
  const payload = JSON.parse(rawPayload);
  const api = await import(pathToFileURL(join(storeDir, 'store.mjs')).href);
  const { installMobileFilesystem } = await import(pathToFileURL(join(storeDir, 'fs.mjs')).href);
  const module = { exports: {} }, addon = { exports: {} };
  process.dlopen(addon, library);
  new Function('require', 'module', 'exports', fs.readFileSync(wrapper, 'utf8'))(
    createRequire(import.meta.url), module, module.exports);
  const binding = addon.exports;
  binding.setFdVfs(3, 4, 5, 6, 7, 8, 9, 10);
  for (let fd = 3; fd <= 10; fd++) fs.closeSync(fd);
  const metadata = binding.fdVfsMetadata, bunnyMetadata = binding.bunnyFdVfsMetadata;
  const read = fs.readFileSync.bind(fs), write = fs.writeFileSync.bind(fs);
  const filesystem = installMobileFilesystem({ files: {
    readSync(name) {
      try { return read(join(workDir, name)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
    replaceSync(name, bytes) { write(join(workDir, name), bytes); return 'published'; },
  }, metadata, bunnyMetadata });
  const dataDir = filesystem.runtimeRoot;
  const open = name => options => new module.exports(name, { ...options, nativeBinding: binding });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata,
    bunny: { open: open('bunny.db'), metadata: bunnyMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: () => payload.storeNow ?? 100 });
  const main = new api.DatabaseClient({ dataDir });
  let tick = payload.clock ?? 1000;
  const now = () => (tick += 10);
  try {
    if (step === 'create') probeSchema(api, main);
    const fsp = await import('node:fs/promises');
    const { createBunnyAssignments, DEFAULT_INTERNAL_SPACE_NAME } = await import(
      pathToFileURL(join(hostDir, 'bunny-assignments.mjs')).href);
    const reviews = [], events = [];
    const review = { async assertWritable(text) { reviews.push(text); } };
    const catalog = new api.ArtifactLibraryService(main.db, store.db, dataDir,
      { rootAgents: ['bunny'], itemReview: { name: review, goal: review } });
    const worklines = new api.BunnyWorklineService(catalog, row => events.push(row));
    const sessions = api.createSessionRepository({ db: main.db });
    const created = [], pointer = {};
    const { creation } = probeRoot(api, main, dataDir, store, sessions, created, pointer);
    const repo = api.createAssignmentTaskRepository({ db: store.db, sessions: main.db,
      storeHasData: () => store.hasData(), nowMs: now });
    const allowed = new Set(payload.allowModels ?? []);
    const assignments = createBunnyAssignments({
      repo, records: creation, sessions, worklines, rawDb: main.rawDb, now,
      createPurpose: api.createBunnyAssignmentPurpose,
      parsePurpose: api.parseBunnyAssignmentPurpose,
      renderTaskFirstMessage: api.renderTaskFirstMessage,
      storeAvailable: () => store.unavailable === undefined,
      async checkModel(model) {
        if (!allowed.has(model.providerId + '/' + model.modelId)) throw Error('bunny_model_unavailable');
        if (model.effort !== undefined && !['low', 'high'].includes(model.effort)) {
          throw Error('bunny_model_unavailable');
        }
        if (model.contextWindow !== undefined && ![120000, 60000].includes(model.contextWindow)) {
          throw Error('bunny_model_unavailable');
        }
      },
    });

    if (step === 'create') {
      const root = await creation.createRootSession({ agentName: 'bunny' });
      assert.match(root.sessionId, /^mvs_[a-f0-9]{32}$/);
      assert.equal(root.sessionType, 'root');
      assert.equal(root.visibility, 'hidden');
      await sessions.create({ sessionId: 'other-root', agentName: 'other', workspaceDir: dataDir,
        runtime: 'pi-agent', sessionType: 'root', sessionKind: 'conversation', visibility: 'hidden' });
      const baseInput = {
        callerSessionId: root.sessionId,
        title: '整理 CSV 结果',
        content: '汇总 data.csv 的金额列并生成报告',
        doneWhen: ['报告已生成',
          { text: '包含合计', check: { kind: 'contains', file: 'report.md', all: ['合计'] } }],
        userWords: '请整理这份数据',
        requestId: 'req-create-1',
        model: MODELS.normal,
      };
      await assert.rejects(
        assignments.create({ ...baseInput, callerSessionId: 'other-root', requestId: 'req-other' }),
        { code: 'bunny_assignment_forbidden' });
      await assert.rejects(
        assignments.create({ ...baseInput, callerSessionId: 'mvs_' + 'f'.repeat(32), requestId: 'req-missing' }),
        { code: 'bunny_assignment_forbidden' });
      await assert.rejects(
        assignments.create({ ...baseInput, requestId: 'req-extra', project: '/tmp/p' }),
        { code: 'bunny_assignment_invalid' });
      await assert.rejects(
        assignments.create({ ...baseInput, requestId: 'req-model',
          model: { providerId: 'fixture', modelId: 'missing', effort: 'high', contextWindow: 120000 } }),
        { code: 'bunny_model_unavailable' });
      assert.deepEqual(await worklines.list(), []);
      assert.equal((await repo.list()).length, 0);
      assert.equal(main.rawDb.prepare('SELECT count(*) AS n FROM bunny_assignment_creates').get().n, 0);
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM local_runtime_sessions WHERE agent_name = 'bunny'").get().n, 1);

      const releaseSpace = await worklines.create({ name: '发布空间', goal: '发布检查' });
      assert.equal(typeof releaseSpace.id, 'string');
      assert.ok(releaseSpace.id.length > 0);

      const [first, second] = await Promise.all([
        assignments.create(baseInput), assignments.create(baseInput),
      ]);
      assert.equal(first.status, 'accepted');
      assert.equal(first.reused, false);
      assert.equal(second.reused, true);
      assert.equal(first.sessionId, second.sessionId);
      assert.match(first.sessionId, /^mvs_[a-f0-9]{32}$/);
      assert.equal(first.space.name, DEFAULT_INTERNAL_SPACE_NAME);
      assert.equal(first.worklineId, first.space.id);
      assert.equal(first.queued, true);
      assert.equal(first.reportBack, true);
      assert.equal(first.agentName, 'bunny');
      assert.equal(first.executionLocation.directory, second.executionLocation.directory);
      const taskA = first.sessionId;
      const sessionA = await sessions.get(taskA);
      assert.equal(sessionA.sessionType, 'branch');
      assert.equal(sessionA.sessionKind, 'conversation');
      assert.equal(sessionA.parentSessionId, null);
      assert.equal(sessionA.visibility, 'hidden');
      assert.equal(sessionA.agentName, 'bunny');
      assert.equal(sessionA.title, '整理 CSV 结果');
      assert.equal(sessionA.purpose, api.createBunnyAssignmentPurpose(root.sessionId));
      assert.equal(api.parseBunnyAssignmentPurpose(sessionA.purpose), root.sessionId);
      assert.equal(sessionA.effectiveModel, 'fixture/normal');
      assert.equal(sessionA.effectiveModelThinking?.effort, 'high');
      assert.equal(sessionA.effectiveModelContextWindow, 120000);
      assert.equal(sessionA.effectiveModelMaxOutputTokens, 8192);
      const spaces = await worklines.list();
      assert.equal(spaces.length, 2);
      const internal = spaces.find(space => space.name === DEFAULT_INTERNAL_SPACE_NAME);
      assert.ok(internal);
      assert.equal(spaces.filter(space => space.name === DEFAULT_INTERNAL_SPACE_NAME).length, 1);
      assert.equal(first.space.id, internal.id);
      const spaceDirA = worklines.directory(internal.id);
      const expectedDirA = join(spaceDirA, 'artifacts', taskA.slice(4, 12) + '-整理-CSV-结果');
      assert.equal(sessionA.workspaceDir, expectedDirA);
      assert.equal(fs.statSync(expectedDirA).isDirectory(), true);
      assert.equal(fs.statSync(join(spaceDirA, 'artifacts')).isDirectory(), true);
      assert.equal(worklines.sessionSpace(taskA), internal.id);
      const assignmentA = await repo.get(taskA);
      assert.equal(assignmentA.goal, baseInput.content);
      assert.deepEqual(assignmentA.doneWhen, [
        '报告已生成', '包含合计 ⟦check:{"kind":"contains","file":"report.md","all":["合计"]}⟧']);
      assert.equal(assignmentA.userWords, baseInput.userWords);
      assert.equal(assignmentA.assignerSessionId, root.sessionId);
      assert.equal(assignmentA.assignerAgentName, 'bunny');
      assert.equal(assignmentA.assignerWasRoot, true);
      assert.equal(assignmentA.reportBack, true);
      assert.equal(assignmentA.via, 'create');
      assert.equal(assignmentA.depth, 1);
      assert.equal(assignmentA.requestId, 'req-create-1');
      assert.equal(assignmentA.requestAssignerSessionId, root.sessionId);
      const instructionA = api.renderTaskFirstMessage({
        content: baseInput.content, criteria: ['报告已生成', '包含合计'], userWords: baseInput.userWords,
      });
      assert.equal(assignmentA.pendingStart.content, instructionA);
      assert.ok(Number.isSafeInteger(assignmentA.pendingStart.queuedAt));
      assert.equal((await repo.list({ request: {
        assignerSessionId: root.sessionId, requestId: 'req-create-1' } })).length, 1);
      const logA = main.rawDb.prepare(
        'SELECT state, session_id, space_id FROM bunny_assignment_creates WHERE caller_session_id = ? AND request_id = ?',
      ).get(root.sessionId, 'req-create-1');
      assert.equal(logA.state, 'complete');
      assert.equal(logA.session_id, taskA);
      assert.equal(logA.space_id, internal.id);
      const third = await assignments.create(baseInput);
      assert.equal(third.reused, true);
      assert.equal(third.sessionId, taskA);
      assert.equal((await repo.list({ request: {
        assignerSessionId: root.sessionId, requestId: 'req-create-1' } })).length, 1);

      const inputB = {
        callerSessionId: root.sessionId,
        title: '发布检查',
        content: '检查发布材料是否齐全',
        doneWhen: ['检查完成'],
        userWords: '请检查发布材料',
        requestId: 'req-create-2',
        space: '发布空间',
        model: MODELS.legacy,
      };
      const createdB = await assignments.create(inputB);
      assert.equal(createdB.status, 'accepted');
      assert.equal(createdB.reused, false);
      assert.equal(createdB.space.id, releaseSpace.id);
      assert.equal(createdB.worklineId, releaseSpace.id);
      const taskB = createdB.sessionId;
      const sessionB = await sessions.get(taskB);
      assert.equal(sessionB.sessionType, 'branch');
      assert.equal(sessionB.visibility, 'hidden');
      assert.equal(sessionB.purpose, api.createBunnyAssignmentPurpose(root.sessionId));
      assert.equal(sessionB.effectiveModel, 'fixture/legacy');
      assert.equal(sessionB.effectiveModelContextWindow, 60000);
      assert.equal(sessionB.effectiveModelMaxOutputTokens ?? null, null);
      const expectedDirB = join(worklines.directory(releaseSpace.id), 'artifacts',
        taskB.slice(4, 12) + '-发布检查');
      assert.equal(sessionB.workspaceDir, expectedDirB);
      assert.equal(fs.statSync(expectedDirB).isDirectory(), true);
      assert.equal(worklines.sessionSpace(taskB), releaseSpace.id);
      const assignmentB = await repo.get(taskB);
      assert.equal(assignmentB.goal, inputB.content);
      assert.deepEqual(assignmentB.doneWhen, ['检查完成']);
      const listed = await assignments.listTasks({ callerSessionId: root.sessionId });
      assert.equal(listed.length, 2);
      assert.deepEqual(listed.map(task => task.sessionId).sort(), [taskA, taskB].sort());
      process.stdout.write(JSON.stringify({
        rootId: root.sessionId, taskA, taskB,
        internalSpaceId: internal.id, releaseSpaceId: releaseSpace.id,
        taskAWorkspace: sessionA.workspaceDir, taskBWorkspace: sessionB.workspaceDir,
      }));
      return;
    }

    if (step === 'seed-crashes') {
      const { rootId, internalSpaceId } = payload;
      const artifactsDir = join(worklines.directory(internalSpaceId), 'artifacts');
      const seedPreparedId = 'mvs_' + '1'.repeat(32);
      const seedSessionId = 'mvs_' + '2'.repeat(32);
      const seedTaskId = 'mvs_' + '3'.repeat(32);
      const seedDirectId = 'mvs_' + '4'.repeat(32);
      const dirPrepared = join(artifactsDir, seedPreparedId.slice(4, 12) + '-中断准备');
      const dirSession = join(artifactsDir, seedSessionId.slice(4, 12) + '-中断会话');
      const dirTask = join(artifactsDir, seedTaskId.slice(4, 12) + '-已建任务');
      const dirDirect = join(artifactsDir, seedDirectId.slice(4, 12) + '-直接重试');
      const insert = main.rawDb.prepare(
        'INSERT INTO bunny_assignment_creates (caller_session_id, request_id, state, session_id, space_id, workspace_dir, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const dir of [dirPrepared, dirSession, dirTask, dirDirect]) {
        await fsp.mkdir(dir, { recursive: true });
      }
      insert.run(rootId, 'req-crash-prepared', 'prepared', seedPreparedId, internalSpaceId, dirPrepared, 900, 900);
      insert.run(rootId, 'req-crash-session', 'prepared', seedSessionId, internalSpaceId, dirSession, 900, 900);
      insert.run(rootId, 'req-crash-task', 'prepared', seedTaskId, internalSpaceId, dirTask, 900, 900);
      insert.run(rootId, 'req-crash-direct', 'prepared', seedDirectId, internalSpaceId, dirDirect, 900, 900);
      const mark = main.rawDb.prepare(
        'UPDATE bunny_assignment_creates SET state = ?, updated_at_ms = ? WHERE caller_session_id = ? AND request_id = ?');
      const createSeedSession = async (sessionId, title, workspaceDir) => {
        const record = await creation.createSession({
          sessionId, agentName: 'bunny', workspaceDir,
          isDefaultWorkspace: true, preserveDefaultWorkspaceIdentity: true,
          title, sessionKind: 'conversation', parentSessionId: null,
          purpose: api.createBunnyAssignmentPurpose(rootId), visibility: 'hidden',
          model: { providerId: 'fixture', modelId: 'normal', thinking: { effort: 'high' }, contextLimit: 120000 },
          effectiveModelMaxOutputTokens: 8192,
        });
        assert.equal(record.sessionId, sessionId);
        assert.equal(record.sessionType, 'branch');
        assert.equal(record.visibility, 'hidden');
        return record;
      };
      await createSeedSession(seedSessionId, '中断会话', dirSession);
      mark.run('session_created', 910, rootId, 'req-crash-session');
      await createSeedSession(seedTaskId, '已建任务', dirTask);
      mark.run('session_created', 910, rootId, 'req-crash-task');
      const saved = await repo.openInSpace(seedTaskId, {
        assignerSessionId: rootId, assignerAgentName: 'bunny', assignerWasRoot: true, reportBack: true,
        assignedAt: 999, via: 'create', depth: 1, requestId: 'req-crash-task',
        requestAssignerSessionId: rootId, goal: '崩溃前已写入的任务', doneWhen: ['已完成'],
        userWords: '请完成任务', pendingStart: { content: '崩溃前指令', queuedAt: 999 },
      }, internalSpaceId, { spaceId: internalSpaceId, execLocation: 'space' });
      assert.equal(saved.goal, '崩溃前已写入的任务');
      assert.equal(worklines.sessionSpace(seedTaskId), internalSpaceId);
      assert.equal((await repo.get(seedTaskId)).requestId, 'req-crash-task');
      assert.equal(await repo.get(seedSessionId), undefined);
      assert.equal(await repo.get(seedPreparedId), undefined);
      const rows = main.rawDb.prepare(
        'SELECT request_id, state FROM bunny_assignment_creates WHERE caller_session_id = ? ORDER BY request_id').all(rootId);
      assert.equal(rows.length, 6);
      process.stdout.write(JSON.stringify({
        seedPreparedId, seedSessionId, seedTaskId, seedDirectId,
        dirPrepared, dirSession, dirDirect,
      }));
      return;
    }

    if (step === 'recover') {
      const { rootId, internalSpaceId, seedPreparedId, seedSessionId, seedTaskId, seedDirectId,
        dirPrepared, dirSession, dirDirect } = payload;
      const retry = await assignments.create({
        callerSessionId: rootId, title: '直接重试', content: '直接重试内容', doneWhen: ['完成'],
        userWords: '请直接重试', requestId: 'req-crash-direct', model: MODELS.normal,
      });
      assert.equal(retry.status, 'accepted');
      assert.equal(retry.reused, false);
      assert.notEqual(retry.sessionId, seedDirectId);
      assert.match(retry.sessionId, /^mvs_[a-f0-9]{32}$/);
      assert.equal(fs.existsSync(dirDirect), false);
      assert.equal(await sessions.get(seedDirectId), undefined);
      const logRetry = main.rawDb.prepare(
        'SELECT state, session_id, space_id FROM bunny_assignment_creates WHERE caller_session_id = ? AND request_id = ?',
      ).get(rootId, 'req-crash-direct');
      assert.equal(logRetry.state, 'complete');
      assert.equal(logRetry.session_id, retry.sessionId);
      assert.equal(logRetry.space_id, internalSpaceId);
      assert.equal((await repo.get(retry.sessionId)).requestId, 'req-crash-direct');

      const summary = await assignments.recoverPending();
      assert.deepEqual(summary, { completed: 4, cleaned: 2, pending: 0, skipped: false });
      assert.equal(await sessions.get(seedPreparedId), undefined);
      assert.equal(fs.existsSync(dirPrepared), false);
      assert.equal(await sessions.get(seedSessionId), undefined);
      assert.equal(await repo.get(seedSessionId), undefined);
      assert.equal(fs.existsSync(dirSession), false);
      assert.equal(main.rawDb.prepare(
        'SELECT count(*) AS n FROM bunny_assignment_creates WHERE request_id = ?').get('req-crash-prepared').n, 0);
      assert.equal(main.rawDb.prepare(
        'SELECT count(*) AS n FROM bunny_assignment_creates WHERE request_id = ?').get('req-crash-session').n, 0);
      assert.equal(main.rawDb.prepare(
        'SELECT state FROM bunny_assignment_creates WHERE caller_session_id = ? AND request_id = ?',
      ).get(rootId, 'req-crash-task').state, 'complete');
      assert.equal((await sessions.get(seedTaskId)).title, '已建任务');
      assert.equal((await repo.get(seedTaskId)).goal, '崩溃前已写入的任务');
      assert.equal(fs.statSync(join(worklines.directory(internalSpaceId), 'artifacts',
        seedTaskId.slice(4, 12) + '-已建任务')).isDirectory(), true);
      const replayTask = await assignments.create({
        callerSessionId: rootId, title: '不应新建', content: '不应新建', doneWhen: ['无'],
        userWords: '不应新建', requestId: 'req-crash-task', model: MODELS.normal,
      });
      assert.equal(replayTask.reused, true);
      assert.equal(replayTask.sessionId, seedTaskId);
      assert.equal(replayTask.title, '已建任务');
      const retriedPrepared = await assignments.create({
        callerSessionId: rootId, title: '重试准备', content: '重试准备内容', doneWhen: ['准备完成'],
        userWords: '请重试准备', requestId: 'req-crash-prepared', model: MODELS.normal,
      });
      assert.equal(retriedPrepared.reused, false);
      assert.notEqual(retriedPrepared.sessionId, seedPreparedId);
      const retriedSession = await assignments.create({
        callerSessionId: rootId, title: '重试会话', content: '重试会话内容', doneWhen: ['会话完成'],
        userWords: '请重试会话', requestId: 'req-crash-session', model: MODELS.normal,
      });
      assert.equal(retriedSession.reused, false);
      assert.notEqual(retriedSession.sessionId, seedSessionId);
      const listed = await assignments.listTasks({ callerSessionId: rootId });
      assert.equal(listed.length, 6);
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM bunny_assignment_creates WHERE caller_session_id = ? AND state = 'complete'",
      ).get(rootId).n, 6);
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM bunny_assignment_creates WHERE state != 'complete'").get().n, 0);
      process.stdout.write(JSON.stringify({
        directTaskId: retry.sessionId, retriedPreparedId: retriedPrepared.sessionId,
        retriedSessionId: retriedSession.sessionId, recovered: summary, totalTasks: listed.length,
      }));
      return;
    }

    if (step === 'restart') {
      const { rootId, taskA, taskB, seedTaskId, directTaskId, retriedPreparedId,
        internalSpaceId, releaseSpaceId, taskAWorkspace } = payload;
      const replay = await assignments.create({
        callerSessionId: rootId, title: '整理 CSV 结果', content: '汇总 data.csv 的金额列并生成报告',
        doneWhen: ['报告已生成', { text: '包含合计', check: { kind: 'contains', file: 'report.md', all: ['合计'] } }],
        userWords: '请整理这份数据', requestId: 'req-create-1', model: MODELS.normal,
      });
      assert.equal(replay.reused, true);
      assert.equal(replay.sessionId, taskA);
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM local_runtime_sessions WHERE agent_name = 'bunny'").get().n, 7);

      const viewA = await assignments.getTask({ callerSessionId: rootId, sessionId: taskA });
      assert.ok(viewA);
      assert.equal(viewA.title, '整理 CSV 结果');
      assert.equal(viewA.space.id, internalSpaceId);
      assert.equal(viewA.space.name, '内部空间');
      assert.equal(viewA.worklineId, internalSpaceId);
      assert.equal(viewA.assignment.goal, '汇总 data.csv 的金额列并生成报告');
      assert.deepEqual(viewA.assignment.doneWhen, [
        '报告已生成', '包含合计 ⟦check:{"kind":"contains","file":"report.md","all":["合计"]}⟧']);
      assert.equal(viewA.assignment.userWords, '请整理这份数据');
      assert.equal(viewA.assignment.requestId, 'req-create-1');
      assert.equal(viewA.assignment.pendingStart.content, api.renderTaskFirstMessage({
        content: '汇总 data.csv 的金额列并生成报告', criteria: ['报告已生成', '包含合计'], userWords: '请整理这份数据',
      }));
      assert.equal(viewA.session.purpose, api.createBunnyAssignmentPurpose(rootId));
      assert.equal(viewA.session.effectiveModel, 'fixture/normal');
      assert.equal(viewA.model.available, true);
      assert.equal(viewA.model.providerId, 'fixture');
      assert.equal(viewA.model.modelId, 'normal');
      assert.equal(viewA.model.effort, 'high');
      assert.equal(viewA.model.contextWindow, 120000);
      assert.equal(viewA.model.maxTokens, 8192);
      assert.equal(Object.hasOwn(viewA, 'modelError'), false);
      assert.equal(viewA.session.workspaceDir, taskAWorkspace);
      assert.equal(fs.statSync(taskAWorkspace).isDirectory(), true);

      const viewB = await assignments.getTask({ callerSessionId: rootId, sessionId: taskB });
      assert.ok(viewB);
      assert.equal(viewB.space.id, releaseSpaceId);
      assert.equal(viewB.space.name, '发布空间');
      assert.equal(viewB.assignment.goal, '检查发布材料是否齐全');
      assert.equal(viewB.session.effectiveModel, 'fixture/legacy');
      assert.equal(viewB.model.providerId, 'fixture');
      assert.equal(viewB.model.modelId, 'legacy');
      assert.equal(viewB.model.effectiveModel, 'fixture/legacy');
      assert.equal(viewB.model.available, false);
      assert.equal(viewB.model.error, 'bunny_model_unavailable');
      assert.equal(viewB.modelError, 'bunny_model_unavailable');
      assert.equal((await sessions.get(taskB)).effectiveModel, 'fixture/legacy');
      await assert.rejects(
        assignments.getTask({ callerSessionId: 'other-root', sessionId: taskA }),
        { code: 'bunny_assignment_forbidden' });

      assert.equal((await assignments.listTasks({ callerSessionId: rootId })).length, 6);
      await sessions.delete(directTaskId);
      assert.equal(await assignments.getTask({ callerSessionId: rootId, sessionId: directTaskId }), undefined);
      const listed = await assignments.listTasks({ callerSessionId: rootId });
      assert.equal(listed.length, 5);
      assert.ok(!listed.some(task => task.sessionId === directTaskId));
      assert.ok(await repo.get(directTaskId), 'task row remains while its missing session is filtered');
      assert.equal((await repo.list({ assignerAgentName: 'bunny', assignerSessionId: rootId })).length, 5);
      const ids = new Set(listed.map(task => task.sessionId));
      assert.deepEqual(ids, new Set([taskA, taskB, seedTaskId, retriedPreparedId,
        payload.retriedSessionId]));

      const otherRoot = await creation.createRootSession({ agentName: 'bunny' });
      assert.notEqual(otherRoot.sessionId, rootId);
      assert.equal((await assignments.listTasks({ callerSessionId: otherRoot.sessionId })).length, 0);
      assert.equal(await assignments.getTask({ callerSessionId: otherRoot.sessionId, sessionId: taskA }), undefined);
      const otherCreated = await assignments.create({
        callerSessionId: otherRoot.sessionId, title: '隔离任务', content: '隔离任务内容',
        doneWhen: ['隔离完成'], userWords: '请隔离执行', requestId: 'req-create-1', model: MODELS.normal,
      });
      assert.equal(otherCreated.reused, false);
      assert.notEqual(otherCreated.sessionId, taskA);
      assert.match(otherCreated.sessionId, /^mvs_[a-f0-9]{32}$/);
      assert.equal((await assignments.listTasks({ callerSessionId: otherRoot.sessionId })).length, 1);
      assert.equal((await assignments.listTasks({ callerSessionId: rootId })).length, 5);
      assert.equal((await repo.get(taskA)).goal, '汇总 data.csv 的金额列并生成报告');
      assert.equal((await assignments.getTask({ callerSessionId: rootId, sessionId: taskA })).title, '整理 CSV 结果');
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM bunny_assignment_creates WHERE caller_session_id = ? AND state = 'complete'",
      ).get(rootId).n, 6);
      assert.equal(main.rawDb.prepare(
        "SELECT count(*) AS n FROM bunny_assignment_creates WHERE caller_session_id = ? AND state = 'complete'",
      ).get(otherRoot.sessionId).n, 1);
      process.stdout.write(JSON.stringify({
        tasksForRoot: 5, tasksForOther: 1, modelA: viewA.model, modelB: viewB.model,
      }));
      return;
    }

    throw Error('unknown_phase_' + step);
  } finally {
    try { store.close(); } catch { /* already closed or never opened */ }
    try { main.close(); } catch { /* failed before open */ }
    lease.finish(true);
    filesystem.close();
  }
}
