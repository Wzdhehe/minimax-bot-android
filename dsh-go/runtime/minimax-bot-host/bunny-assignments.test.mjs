// SPDX-License-Identifier: AGPL-3.0-only
// Windows-runnable unit coverage for the mobile Assignment composition.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  ASSIGNMENT_CREATE_TABLE, DEFAULT_INTERNAL_SPACE_NAME, assignmentEntryName,
  criterionText, normalizeCreateInput, storedCriterion, createBunnyAssignments,
} from './bunny-assignments.mjs';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function createWorld({ delayCreate = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bunny-assign-'));
  const rawDb = new DatabaseSync(':memory:');
  const sessions = new Map();
  const tasks = new Map();
  const spaces = new Map();
  const links = new Map();
  const calls = { createSessions: [], openInSpace: [], deleteSessions: [], deleteTasks: [], spacesCreated: [], rendered: [] };
  const fail = {};
  let spaceSeq = 0;
  let idSeq = 0;
  let clock = 1000;
  let spaceDirRoot = join(root, 'spaces');

  const repo = {
    async get(sessionId) { return clone(tasks.get(sessionId)); },
    async list(options = {}) {
      const result = [];
      for (const [sessionId, assignment] of tasks) {
        if (!sessions.has(sessionId)) continue;
        if (options.assignerAgentName !== undefined && assignment.assignerAgentName !== options.assignerAgentName) continue;
        if (options.assignerSessionId !== undefined && assignment.assignerSessionId !== options.assignerSessionId) continue;
        if (options.request && (assignment.requestAssignerSessionId !== options.request.assignerSessionId ||
            assignment.requestId !== options.request.requestId)) continue;
        result.push({ sessionId, assignment: clone(assignment) });
      }
      return result;
    },
    async openInSpace(sessionId, assignment, spaceId, note) {
      if (fail.openInSpace) throw fail.openInSpace;
      if (!sessions.has(sessionId)) throw Error('Assignment target was deleted');
      const saved = clone(assignment);
      tasks.set(sessionId, saved);
      links.set(sessionId, spaceId);
      calls.openInSpace.push({ sessionId, assignment: clone(saved), spaceId, note: clone(note) });
      return clone(saved);
    },
    async deleteForSession(sessionId) {
      if (fail.deleteTask) throw fail.deleteTask;
      calls.deleteTasks.push(sessionId);
      const had = tasks.delete(sessionId);
      return had ? 1 : 0;
    },
  };
  const fakeSessions = {
    async get(sessionId) { return clone(sessions.get(sessionId)); },
    async delete(sessionId) {
      if (fail.deleteSession) throw fail.deleteSession;
      calls.deleteSessions.push(sessionId);
      sessions.delete(sessionId);
    },
  };
  const records = {
    async createSession(input) {
      if (fail.createSession) throw fail.createSession;
      if (delayCreate) await new Promise(done => setTimeout(done, delayCreate));
      calls.createSessions.push(clone(input));
      const record = {
        sessionId: input.sessionId, agentName: input.agentName,
        workspaceDir: input.workspaceDir, isDefaultWorkspace: input.isDefaultWorkspace ?? true,
        runtime: 'pi-agent', sessionType: 'branch',
        sessionKind: input.sessionKind ?? 'conversation',
        archived: false, parentSessionId: input.parentSessionId ?? null,
        visibility: input.visibility ?? 'visible', title: input.title ?? null,
        ...(input.purpose ? { purpose: input.purpose } : {}),
        effectiveModel: `${input.model?.providerId}/${input.model?.modelId}`,
        ...(input.model?.thinking ? { effectiveModelThinking: clone(input.model.thinking) } : {}),
        ...(input.model?.contextLimit ? { effectiveModelContextWindow: input.model.contextLimit } : {}),
        ...(input.effectiveModelMaxOutputTokens ? { effectiveModelMaxOutputTokens: input.effectiveModelMaxOutputTokens } : {}),
        createdAtMs: clock, updatedAtMs: clock, columnarVersion: 3,
      };
      sessions.set(input.sessionId, record);
      return clone(record);
    },
  };
  const worklines = {
    async list() { return [...spaces.values()].map(clone); },
    async create(input) {
      if (fail.createSpace) throw fail.createSpace;
      if ([...spaces.values()].some(space => space.name === input.name)) {
        throw Object.assign(Error('already exists'), { code: 'WORKLINE_ALREADY_EXISTS', status: 409 });
      }
      const id = 'sp-' + (++spaceSeq);
      const space = { id, name: input.name, goal: input.goal ?? '' };
      spaces.set(id, space);
      calls.spacesCreated.push(clone(space));
      return clone(space);
    },
    directory(id) {
      if (!spaces.has(id)) throw Error('missing space');
      return join(spaceDirRoot, id);
    },
    sessionSpace(sessionId) { return links.get(sessionId); },
  };
  const renderTaskFirstMessage = input => {
    calls.rendered.push(clone(input));
    const criteria = input.criteria.length
      ? `\n\n完成标准：\n${input.criteria.map(item => `- ${item}`).join('\n')}` : '';
    const quoted = input.userWords.trim().split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
    return `${input.content}${criteria}\n\n用户原话：\n${quoted}`;
  };
  const createPurpose = id => `bunny-assignment:${id}`;
  const parsePurpose = purpose => {
    const prefix = 'bunny-assignment:';
    if (typeof purpose !== 'string' || !purpose.startsWith(prefix)) return undefined;
    return purpose.slice(prefix.length).trim() || undefined;
  };
  const world = {
    root, rawDb, sessions, tasks, spaces, links, calls, fail,
    repo, records, sessionsRepo: fakeSessions, worklines,
    seedMainRoot(id = 'main-root', extra = {}) {
      const row = {
        sessionId: id, agentName: 'bunny', sessionType: 'root', sessionKind: 'conversation',
        parentSessionId: null, visibility: 'hidden', archived: false, runtime: 'pi-agent',
        title: 'Main', workspaceDir: join(root, 'workspace', id), columnarVersion: 3,
        ...extra,
      };
      sessions.set(id, row);
      return row;
    },
    seedSpace(id, name) {
      const space = { id, name, goal: '' };
      spaces.set(id, space);
      return space;
    },
    seedLog(row) {
      rawDb.prepare(`INSERT OR REPLACE INTO ${ASSIGNMENT_CREATE_TABLE}
        (caller_session_id, request_id, state, session_id, space_id, workspace_dir, created_at_ms, updated_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.callerSessionId, row.requestId, row.state, row.sessionId ?? null,
        row.spaceId ?? null, row.workspaceDir ?? null, row.createdAtMs, row.updatedAtMs);
    },
    logRow(callerSessionId, requestId) {
      return rawDb.prepare(`SELECT * FROM ${ASSIGNMENT_CREATE_TABLE} WHERE caller_session_id=? AND request_id=?`)
        .get(callerSessionId, requestId);
    },
    wrap(overrides = {}) {
      return createBunnyAssignments({
        repo, records, sessions: fakeSessions, worklines, rawDb,
        now: () => clock, createId: () => (++idSeq).toString(16).padStart(32, '0'),
        createPurpose, parsePurpose, renderTaskFirstMessage,
        mkdir: async path => { mkdirSync(path, { recursive: true }); },
        removeDir: async path => {
          if (fail.removeDir) throw fail.removeDir;
          rmSync(path, { recursive: true, force: true });
        },
        ...overrides,
      });
    },
    tick(delta = 100) { clock += delta; return clock; },
    now() { return clock; },
    close() { rawDb.close(); rmSync(root, { recursive: true, force: true }); },
  };
  return world;
}

const model = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', effort: 'high', contextWindow: 512000, maxTokens: 128000 };
const baseInput = (overrides = {}) => ({
  callerSessionId: 'main-root', title: '整理报告', content: '请整理资料',
  doneWhen: ['生成报告'], userWords: '帮我把资料整理成报告', requestId: 'req-1',
  model: { ...model }, ...overrides,
});

test('input, criterion and entry-name helpers match official task semantics', () => {
  assert.equal(storedCriterion('  完成  '), '完成');
  assert.equal(storedCriterion({ text: ' 含标题 ', check: { kind: 'contains', file: 'report.md', all: ['# 标题'] } }),
    '含标题 ⟦check:{"kind":"contains","file":"report.md","all":["# 标题"]}⟧');
  assert.throws(() => storedCriterion({ text: 'x', check: { kind: 'contains', file: 'a', all: [] } }),
    { code: 'bunny_assignment_invalid' });
  assert.equal(criterionText('完成 ⟦check:{"kind":"contains","file":"a.md","all":["x"]}⟧'), '完成');
  assert.equal(criterionText('保留 ⟦check:broken⟧'), '保留 ⟦check:broken⟧');
  assert.equal(assignmentEntryName('mvs_0123456789abcdef0123456789abcdef', '  Hello, 世界!  '),
    '01234567-Hello-世界');
  assert.equal(assignmentEntryName('mvs_0123456789abcdef0123456789abcdef', '***'), '01234567-task');
  assert.throws(() => normalizeCreateInput(baseInput({ reviewRisk:'execute' })), { code:'bunny_assignment_invalid' });
  assert.throws(() => normalizeCreateInput(baseInput({ title: '' })), { code: 'bunny_assignment_invalid' });
  assert.throws(() => normalizeCreateInput(baseInput({ doneWhen: [] })), { code: 'bunny_assignment_invalid' });
  assert.throws(() => normalizeCreateInput(baseInput({ project: 'default' })), { code: 'bunny_assignment_invalid' });
  assert.throws(() => normalizeCreateInput(baseInput({ content: 'x'.repeat(16001) })), { code: 'bunny_assignment_invalid' });
});

test('non-Bunny callers and malformed creates are rejected without side effects', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot('main-root');
    world.sessions.set('other-root', { sessionId: 'other-root', agentName: 'other', sessionType: 'root',
      sessionKind: 'conversation', parentSessionId: null, visibility: 'hidden', archived: false });
    world.sessions.set('branch-root', { sessionId: 'branch-root', agentName: 'bunny', sessionType: 'branch',
      sessionKind: 'conversation', parentSessionId: null, visibility: 'hidden', archived: false });
    const assignments = world.wrap();
    for (const callerSessionId of ['other-root', 'branch-root', 'missing-root']) {
      await assert.rejects(assignments.create(baseInput({ callerSessionId })),
        { code: 'bunny_assignment_forbidden' });
    }
    await assert.rejects(assignments.create(baseInput({ title: ' ' })), { code: 'bunny_assignment_invalid' });
    await assert.rejects(assignments.create(baseInput({ requestId: '' })), { code: 'bunny_assignment_invalid' });
    assert.equal(world.calls.createSessions.length, 0);
    assert.equal(world.spaces.size, 0);
    assert.equal(world.tasks.size, 0);
  } finally { world.close(); }
});

test('create stores official session fields, Space link, assignment and first message', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    const assignments = world.wrap();
    const result = await assignments.create(baseInput({
      reviewRisk:'consequential',
      doneWhen: ['生成报告', { text: '包含标题', check: { kind: 'contains', file: 'report.md', all: ['# 报告'] } }],
      userWords: '第一行\n帮我把资料整理成报告',
    }));
    assert.equal(result.reused, false);
    assert.equal(result.status, 'accepted');
    assert.equal(result.agentName, 'bunny');
    assert.equal(result.title, '整理报告');
    assert.equal(result.reportBack, true);
    assert.equal(result.queued, true);
    assert.equal(result.worklineId, result.space.id);
    assert.equal(result.space.name, DEFAULT_INTERNAL_SPACE_NAME);
    assert.equal(world.calls.spacesCreated.length, 1);
    assert.equal(world.calls.spacesCreated[0].name, DEFAULT_INTERNAL_SPACE_NAME);

    const sid = result.sessionId;
    assert.match(sid, /^mvs_[0-9a-f]{32}$/);
    const sessionInput = world.calls.createSessions[0];
    const expectedDir = join(world.worklines.directory(result.space.id), 'artifacts',
      assignmentEntryName(sid, '整理报告'));
    assert.equal(sessionInput.workspaceDir, expectedDir);
    assert.equal(sessionInput.agentName, 'bunny');
    assert.equal(sessionInput.title, '整理报告');
    assert.equal(sessionInput.sessionKind, 'conversation');
    assert.equal(sessionInput.parentSessionId, null);
    assert.equal(sessionInput.visibility, 'hidden');
    assert.equal(sessionInput.purpose, 'bunny-assignment:main-root');
    assert.equal(sessionInput.isDefaultWorkspace, true);
    assert.equal(sessionInput.preserveDefaultWorkspaceIdentity, true);
    assert.deepEqual(sessionInput.model, {
      providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash',
      thinking: { effort: 'high' }, contextLimit: 512000,
    });
    assert.equal(sessionInput.effectiveModelMaxOutputTokens, 128000);
    assert.equal(statSync(expectedDir).isDirectory(), true);
    assert.equal(result.executionLocation.directory, expectedDir);

    const stored = world.tasks.get(sid);
    assert.equal(stored.goal, '请整理资料');
    assert.equal(stored.reviewRisk,'consequential');
    assert.equal(stored.assignerSessionId, 'main-root');
    assert.equal(stored.assignerAgentName, 'bunny');
    assert.equal(stored.assignerWasRoot, true);
    assert.equal(stored.via, 'create');
    assert.equal(stored.depth, 1);
    assert.equal(stored.reportBack, true);
    assert.equal(stored.requestId, 'req-1');
    assert.equal(stored.requestAssignerSessionId, 'main-root');
    assert.equal(stored.userWords, '第一行\n帮我把资料整理成报告');
    assert.deepEqual(stored.doneWhen, [
      '生成报告',
      '包含标题 ⟦check:{"kind":"contains","file":"report.md","all":["# 报告"]}⟧',
    ]);
    assert.equal(stored.pendingStart.queuedAt, stored.assignedAt);
    assert.ok(stored.pendingStart.content.includes('完成标准：\n- 生成报告\n- 包含标题'));
    assert.ok(!stored.pendingStart.content.includes('⟦check:'));
    assert.ok(stored.pendingStart.content.includes('> 帮我把资料整理成报告'));
    assert.equal('project' in stored, false);
    assert.equal('worktree' in stored, false);
    assert.equal('computerUse' in stored, false);
    assert.equal('review' in stored, false);
    assert.equal(world.links.get(sid), result.space.id);
    assert.deepEqual(world.calls.openInSpace[0].note, {
      spaceId: result.space.id, execLocation: 'space',
    });
    assert.deepEqual(world.calls.rendered[0].criteria, ['生成报告', '包含标题']);
    const log = world.logRow('main-root', 'req-1');
    assert.equal(log.state, 'complete');
    assert.equal(log.session_id, sid);
    assert.equal(log.space_id, result.space.id);
    assert.equal(log.workspace_dir, expectedDir);
  } finally { world.close(); }
});

test('explicit space id/name and model validation precede side effects', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    const custom = world.seedSpace('sp-custom', '工作报告');
    const assignments = world.wrap({
      checkModel: async candidate => {
        if (candidate.modelId === 'removed') throw Error('unavailable');
      },
    });
    const byId = await assignments.create(baseInput({ requestId: 'by-id', space: custom.id }));
    assert.equal(byId.space.id, custom.id);
    const byName = await assignments.create(baseInput({ requestId: 'by-name', space: '工作报告' }));
    assert.equal(byName.space.id, custom.id);
    assert.equal(world.calls.spacesCreated.length, 0);
    await assert.rejects(assignments.create(baseInput({ requestId: 'missing-space', space: '不存在' })),
      { code: 'bunny_assignment_space_missing' });
    await assert.rejects(assignments.create(baseInput({ requestId: 'no-model', model: undefined })),
      { code: 'bunny_model_unavailable' });
    await assert.rejects(assignments.create(baseInput({ requestId: 'removed-model',
      model: { ...model, modelId: 'removed' } })), { code: 'bunny_model_unavailable' });
    assert.equal(world.calls.createSessions.length, 2);
    assert.equal(world.tasks.size, 2);
  } finally { world.close(); }
});

test('same requestId sequential and concurrent calls reuse one task', async () => {
  const world = createWorld({ delayCreate: 10 });
  try {
    world.seedMainRoot();
    const assignments = world.wrap();
    const first = await assignments.create(baseInput({ requestId: 'seq' }));
    assert.equal(await world.wrap().findCreated(baseInput({ requestId: 'seq' })), first.sessionId);
    assert.equal(await assignments.findCreated(baseInput({ requestId: 'other' })), undefined);
    const second = await assignments.create(baseInput({ requestId: 'seq' }));
    assert.equal(first.reused, false);
    assert.equal(second.reused, true);
    assert.equal(second.sessionId, first.sessionId);
    const [a, b] = await Promise.all([
      assignments.create(baseInput({ requestId: 'par' })),
      assignments.create(baseInput({ requestId: 'par' })),
    ]);
    assert.equal(a.sessionId, b.sessionId);
    assert.deepEqual([a.reused, b.reused].sort(), [false, true]);
    assert.equal(world.calls.createSessions.length, 2);
    assert.equal(world.calls.spacesCreated.length, 1);
    assert.equal(world.tasks.size, 2);
    assert.equal(world.spaces.size, 1);
    assert.equal(world.links.size, 2);
    assert.equal(world.rawDb.prepare(`SELECT count(*) AS n FROM ${ASSIGNMENT_CREATE_TABLE}`).get().n, 2);
  } finally { world.close(); }
});

test('default internal Space conflict is resolved by re-reading the worklines', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    let conflicted = false;
    const originalCreate = world.worklines.create;
    world.worklines.create = async input => {
      if (!conflicted) {
        conflicted = true;
        await originalCreate(input);
        throw Object.assign(Error('already exists'), { code: 'WORKLINE_ALREADY_EXISTS', status: 409 });
      }
      return originalCreate(input);
    };
    const assignments = world.wrap();
    const result = await assignments.create(baseInput({ requestId: 'conflict-space' }));
    assert.equal(result.space.name, DEFAULT_INTERNAL_SPACE_NAME);
    assert.equal(world.spaces.size, 1);
    assert.equal(world.tasks.size, 1);
  } finally { world.close(); }
});

test('failed create removes its session, directory, log and task and can be retried', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    world.fail.openInSpace = Error('store busy');
    const assignments = world.wrap();
    await assert.rejects(assignments.create(baseInput({ requestId: 'retry' })),
      { code: 'bunny_assignment_unavailable' });
    assert.equal(world.sessions.size, 1); // only main-root
    assert.equal(world.tasks.size, 0);
    assert.equal(world.logRow('main-root', 'retry'), undefined);
    const artifacts = join(world.worklines.directory([...world.spaces.keys()][0]), 'artifacts');
    const entries = world.calls.createSessions[0] ? existsSync(join(artifacts,
      assignmentEntryName(world.calls.createSessions[0].sessionId, '整理报告'))) : false;
    assert.equal(entries, false);

    world.fail.openInSpace = undefined;
    const retried = await assignments.create(baseInput({ requestId: 'retry' }));
    assert.equal(retried.reused, false);
    assert.notEqual(retried.sessionId, world.calls.createSessions[0].sessionId);
    assert.equal(world.tasks.size, 1);
    assert.equal(world.sessions.size, 2);

    // Failure before the session exists also cleans the directory and log.
    world.fail.createSession = Error('session rejected');
    await assert.rejects(assignments.create(baseInput({ requestId: 'early-fail' })),
      { code: 'bunny_assignment_unavailable' });
    assert.equal(world.logRow('main-root', 'early-fail'), undefined);
    assert.equal(world.tasks.size, 1);
  } finally { world.close(); }
});

test('cleanup failure leaves cleanup_pending and startup recovery finishes without orphans', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    world.fail.openInSpace = Error('store busy');
    world.fail.deleteSession = Error('delete failed');
    const assignments = world.wrap();
    await assert.rejects(assignments.create(baseInput({ requestId: 'pending' })),
      { code: 'bunny_assignment_outcome_unknown' });
    assert.equal(world.logRow('main-root', 'pending').state, 'cleanup_pending');
    assert.ok(world.sessions.has(world.logRow('main-root', 'pending').session_id));
    world.fail.deleteSession = undefined;
    world.fail.openInSpace = undefined;
    const restarted = world.wrap();
    const summary = await restarted.recoverPending();
    assert.equal(summary.cleaned, 1);
    assert.equal(summary.pending, 0);
    assert.equal(world.logRow('main-root', 'pending'), undefined);
    assert.equal(world.sessions.size, 1);
    assert.equal(world.tasks.size, 0);
    const retried = await world.wrap().create(baseInput({ requestId: 'pending' }));
    assert.equal(retried.reused, false);
    assert.equal(world.tasks.size, 1);
  } finally { world.close(); }
});

test('crash between steps is recovered without orphan sessions, directories or duplicate tasks', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    const assignments = world.wrap();
    const space = await world.worklines.create({ name: DEFAULT_INTERNAL_SPACE_NAME, goal: '' });

    // Crash right after the log row was written, before the directory or session existed.
    const sidA = 'mvs_' + 'a'.repeat(32);
    const dirA = join(world.worklines.directory(space.id), 'artifacts', assignmentEntryName(sidA, 'A'));
    mkdirSync(dirA, { recursive: true });
    world.seedLog({ callerSessionId: 'main-root', requestId: 'crash-a', state: 'prepared',
      sessionId: sidA, spaceId: space.id, workspaceDir: dirA, createdAtMs: 1, updatedAtMs: 1 });
    const summaryA = await assignments.recoverPending();
    assert.equal(summaryA.cleaned, 1);
    assert.equal(existsSync(dirA), false);
    assert.equal(world.logRow('main-root', 'crash-a'), undefined);

    // Crash after the session was created, before the task/space link existed.
    const sidB = 'mvs_' + 'b'.repeat(32);
    const dirB = join(world.worklines.directory(space.id), 'artifacts', assignmentEntryName(sidB, 'B'));
    mkdirSync(dirB, { recursive: true });
    await world.records.createSession({
      sessionId: sidB, agentName: 'bunny', workspaceDir: dirB, isDefaultWorkspace: true,
      title: 'B', sessionKind: 'conversation', parentSessionId: null,
      purpose: 'bunny-assignment:main-root', visibility: 'hidden',
      model: { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash' },
    });
    world.seedLog({ callerSessionId: 'main-root', requestId: 'crash-b', state: 'session_created',
      sessionId: sidB, spaceId: space.id, workspaceDir: dirB, createdAtMs: 2, updatedAtMs: 2 });
    const summaryB = await assignments.recoverPending();
    assert.equal(summaryB.cleaned, 1);
    assert.equal(world.sessions.has(sidB), false);
    assert.equal(existsSync(dirB), false);
    assert.equal(world.logRow('main-root', 'crash-b'), undefined);

    // Crash after openInSpace committed, before the log row was marked complete.
    const created = await assignments.create(baseInput({ requestId: 'crash-c', title: 'C' }));
    world.seedLog({ callerSessionId: 'main-root', requestId: 'crash-c', state: 'session_created',
      sessionId: created.sessionId, spaceId: created.space.id, workspaceDir: created.executionLocation.directory,
      createdAtMs: 3, updatedAtMs: 3 });
    const restarted = world.wrap();
    const summaryC = await restarted.recoverPending();
    assert.equal(summaryC.completed, 1);
    assert.equal(world.logRow('main-root', 'crash-c').state, 'complete');
    assert.ok(world.sessions.has(created.sessionId));
    assert.ok(world.tasks.has(created.sessionId));
    const replay = await restarted.create(baseInput({ requestId: 'crash-c', title: 'C' }));
    assert.equal(replay.reused, true);
    assert.equal(replay.sessionId, created.sessionId);
    assert.equal(world.calls.createSessions.length, 2); // crash-b seed + crash-c original
  } finally { world.close(); }
});

test('restart reads source, Space and model snapshot; missing sessions filter and unavailable models are marked', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot('main-root');
    world.seedMainRoot('main-root-2');
    const assignments = world.wrap();
    const created = await assignments.create(baseInput({ requestId: 'restart' }));
    await world.records.createSession({
      sessionId: 'mvs_' + 'f'.repeat(32), agentName: 'bunny', workspaceDir: join(world.root, 'x'),
      title: 'Other', sessionKind: 'conversation', parentSessionId: null,
      purpose: 'bunny-assignment:main-root-2', visibility: 'hidden',
      model: { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash' },
    });
    world.tasks.set('mvs_' + 'f'.repeat(32), {
      assignerSessionId: 'main-root-2', assignerAgentName: 'bunny', assignerWasRoot: true,
      reportBack: true, assignedAt: 1, via: 'create', depth: 1, requestId: 'other',
      requestAssignerSessionId: 'main-root-2', goal: 'x', doneWhen: ['y'], userWords: 'z',
    });
    world.links.set('mvs_' + 'f'.repeat(32), created.space.id);

    const restarted = world.wrap();
    const view = await restarted.getTask({ callerSessionId: 'main-root', sessionId: created.sessionId });
    assert.equal(view.sessionId, created.sessionId);
    assert.equal(view.assignment.assignerSessionId, 'main-root');
    assert.equal(view.assignment.goal, '请整理资料');
    assert.equal(view.assignment.userWords, '帮我把资料整理成报告');
    assert.equal(view.space.id, created.space.id);
    assert.equal(view.model.providerId, 'minimax');
    assert.equal(view.model.modelId, 'MiniMax-M3.1-Flash');
    assert.equal(view.model.effort, 'high');
    assert.equal(view.model.contextWindow, 512000);
    assert.equal(view.model.maxTokens, 128000);
    assert.equal(view.model.effectiveModel, 'minimax/MiniMax-M3.1-Flash');
    assert.equal(view.model.available, true);
    assert.equal(view.modelError, undefined);
    const list = await restarted.listTasks({ callerSessionId: 'main-root' });
    assert.equal(list.length, 1);
    assert.equal(list[0].sessionId, created.sessionId);
    const otherList = await restarted.listTasks({ callerSessionId: 'main-root-2' });
    assert.equal(otherList.length, 1);
    assert.equal(otherList[0].sessionId, 'mvs_' + 'f'.repeat(32));

    // A deleted task session disappears from both reads, like the official list filter.
    await world.sessionsRepo.delete(created.sessionId);
    assert.equal(await restarted.getTask({ callerSessionId: 'main-root', sessionId: created.sessionId }), undefined);
    assert.deepEqual(await restarted.listTasks({ callerSessionId: 'main-root' }), []);
    // Put the session back for model-unavailable checking.
    world.sessions.set(created.sessionId, {
      sessionId: created.sessionId, agentName: 'bunny', sessionType: 'branch', sessionKind: 'conversation',
      parentSessionId: null, visibility: 'hidden', archived: false, workspaceDir: created.executionLocation.directory,
      purpose: 'bunny-assignment:main-root', effectiveModel: 'minimax/MiniMax-M3.1-Flash',
      effectiveModelThinking: { effort: 'high' }, effectiveModelContextWindow: 512000,
      effectiveModelMaxOutputTokens: 128000, columnarVersion: 3,
    });
    const unavailable = world.wrap({ checkModel: async () => { throw Error('missing'); } });
    const marked = await unavailable.getTask({ callerSessionId: 'main-root', sessionId: created.sessionId });
    assert.equal(marked.model.available, false);
    assert.equal(marked.model.error, 'bunny_model_unavailable');
    assert.equal(marked.modelError, 'bunny_model_unavailable');
    assert.equal(marked.model.providerId, 'minimax');
    assert.equal(marked.model.modelId, 'MiniMax-M3.1-Flash');
    // Replay still returns the original task even if the current model is gone.
    const replay = await unavailable.create(baseInput({ requestId: 'restart' }));
    assert.equal(replay.reused, true);
    assert.equal(replay.sessionId, created.sessionId);
  } finally { world.close(); }
});

test('corrupt log paths never delete files outside the internal Space artifacts directory', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    const assignments = world.wrap();
    const space = await world.worklines.create({ name: DEFAULT_INTERNAL_SPACE_NAME, goal: '' });
    const outside = join(world.root, 'outside');
    mkdirSync(outside, { recursive: true });
    const sid = 'mvs_' + 'c'.repeat(32);
    world.seedLog({ callerSessionId: 'main-root', requestId: 'outside', state: 'prepared',
      sessionId: sid, spaceId: space.id, workspaceDir: outside, createdAtMs: 1, updatedAtMs: 1 });
    const summary = await assignments.recoverPending();
    assert.equal(summary.cleaned, 1);
    assert.equal(existsSync(outside), true);
    assert.equal(world.logRow('main-root', 'outside'), undefined);
  } finally { world.close(); }
});

test('stale creation log with another session id cleans its orphan and reuses the official task', async () => {
  const world = createWorld();
  try {
    world.seedMainRoot();
    const assignments = world.wrap();
    const created = await assignments.create(baseInput({ requestId: 'mismatch' }));
    const orphanId = 'mvs_' + 'a'.repeat(32);
    const orphanDir = join(world.worklines.directory(created.space.id), 'artifacts', 'aaaaaaaa-孤儿');
    mkdirSync(orphanDir, { recursive: true });
    world.sessions.set(orphanId, {
      sessionId: orphanId, agentName: 'bunny', sessionType: 'branch', sessionKind: 'conversation',
      parentSessionId: null, visibility: 'hidden', archived: false, runtime: 'pi-agent',
      workspaceDir: orphanDir, columnarVersion: 3,
    });
    world.seedLog({ callerSessionId: 'main-root', requestId: 'mismatch', state: 'prepared',
      sessionId: orphanId, spaceId: created.space.id, workspaceDir: orphanDir,
      createdAtMs: 1, updatedAtMs: 1 });
    const again = await assignments.create(baseInput({ requestId: 'mismatch' }));
    assert.equal(again.reused, true);
    assert.equal(again.sessionId, created.sessionId);
    assert.equal(again.title, created.title);
    assert.equal(world.sessions.has(orphanId), false);
    assert.equal(existsSync(orphanDir), false);
    assert.equal(world.logRow('main-root', 'mismatch').session_id, created.sessionId);
    assert.equal(world.tasks.size, 1);
    assert.equal(world.calls.deleteSessions.includes(orphanId), true);
  } finally { world.close(); }
});

test('V15 trusted callback sees resolved project, never a missing selector or model authorization', async () => {
  const w=createWorld();
  try {
    w.seedMainRoot();
    const a=w.wrap(), calls=[];
    const blocked=(space,caller)=>{ calls.push([space.name,caller]); return false; };
    await assert.rejects(a.create(baseInput({requestId:'missing',space:'absent'}),blocked));
    assert.equal(calls.length,0);
    const input=baseInput({requestId:'gated'});
    await assert.rejects(a.create(input,blocked),{code:'bunny_assignment_space_unavailable'});
    assert.deepEqual(calls,[[DEFAULT_INTERNAL_SPACE_NAME,input.callerSessionId]]);
    assert.equal(w.calls.createSessions.length,0);
    const task=await a.create(input,(space,caller)=>!!space.id && caller===input.callerSessionId);
    assert.ok(task.sessionId);
  } finally { w.close(); }
});
