// SPDX-License-Identifier: AGPL-3.0-only
// Opt-in verification only. No account, product data or remote policy.
import fs from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createBunnyPolicyGate, resolveBunnyModel } from '../../runtime/minimax-bot-host/bunny-access.mjs';
import { createBunnyStoreSession } from '../../runtime/minimax-bot-host/bunny-store-session.mjs';
import { createBunnyTextExecutor } from '../../runtime/minimax-bot-host/bunny-text-executor.mjs';
import { probeSchema, probeRoot, probeQueue, probeIngress } from './bunny-probe-parts.mjs';

export async function runBunnyChat({ api, installMobileFilesystem, Database, nativeBinding, binding, descriptor, first, files }) {
  const metadata = nativeBinding.fdVfsMetadata, bunnyMetadata = nativeBinding.bunnyFdVfsMetadata;
  // The test Space fits inline. Persist its single manifest through the
  // Main file capability and refuse to silently lose any chunked resources.
  const manifest = 'runtime-fs-state.json';
  const mirrors = new Map();
  if (!first) mirrors.set(manifest, Buffer.from(await files.read(manifest)));
  const filesystem = installMobileFilesystem({ metadata, bunnyMetadata, files: {
    readSync: name => mirrors.get(name),
    replaceSync(name, bytes) { mirrors.set(name, Buffer.from(bytes)); return 'published'; },
  } });
  const dataDir = filesystem.runtimeRoot;
  const open = name => options => new Database(name, { ...options, nativeBinding });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata,
    bunny: { open: open('bunny.db'), metadata: bunnyMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: Date.now });
  const main = new api.DatabaseClient({ dataDir });
  if (first) probeSchema(api, main);
  // Test-only account and policy. Never mark a missing production decision enabled.
  const snapshot = { userId: 'probe', generation: 1, explicit: true, remote: { force_disabled: false } };
  const enabled = createBunnyPolicyGate(api, () => snapshot);
  for (const remote of [undefined, {}, { force_disabled: 'false' }, { force_disabled: true },
      { disabledUserIds: ['probe'] }]) {
    assert.equal(createBunnyPolicyGate(api, () => ({ ...snapshot, remote }))(), false);
  }
  // The pinned desktop bucket for the synthetic ID "probe" is 3.
  const decision = (remote, explicit) => createBunnyPolicyGate(api, () => ({ ...snapshot, remote, explicit }))();
  assert.equal(decision({ userIdHashEndNumbers: [3] }), true);
  assert.equal(decision({ userIdHashEndNumbers: [4] }), false);
  assert.equal(decision({ userIdHashEndNumbers: [3] }, false), false);
  const exempt = { force_disabled: true, force_disabled_exempt_user_ids: ['probe'] };
  assert.equal(decision(exempt), true);
  assert.equal(decision({ ...exempt, disabled_user_ids: ['probe'] }, true), false);
  assert.equal(enabled(), true);
  const model = resolveBunnyModel(descriptor);
  assert.equal(model.modelId, 'normal');
  const review = { async assertWritable() {} };
  const catalog = new api.ArtifactLibraryService(main.db, store.db, dataDir,
    { rootAgents: ['bunny'], itemReview: { name: review, goal: review } });
  const worklines = new api.BunnyWorklineService(catalog, () => {});
  const sessions = api.createSessionRepository({ db: main.db });
  const { coordinator, messages } = probeRoot(api, main, dataDir, store, sessions, [], {});
  const { queue, completions, acceptance, capability } = probeQueue(api, main, sessions);
  const received = [], partial = Promise.withResolvers();
  const textExecutor = createBunnyTextExecutor({ binding, acceptance, messages, enabled,
    onDelta(event) {
      received.push(event);
      if (received.length === 3) partial.resolve();
    },
    wake: id => dispatcher.dispatch(id),
  });
  const processStartedAtMs = Date.now();
  const dispatcher = api.createQueueDispatcher({ queue: capability, executor: textExecutor,
    async recoverState() { await acceptance.recoverProcessRestart({ processStartedAtMs }); },
    classifyQueuedItem: () => 'ready',
    onPreparing: completions.prepareExecution, onExecution: completions.observe });
  const turns = api.createTurnSubmissionService({ queue, completions, dispatcher, activeTurnId: () => undefined });
  const ports = probeIngress(api, sessions, messages, { turns, queue, abort: textExecutor.abort }, main.rawDb);
  const session = createBunnyStoreSession({ store, worklines, coordinator, ...ports, enabled,
    readWorklines: api.readBunnyWorklines, textExecutor,
    resolveModel: () => model });
  try {
    const space = first ? await session.createSpace({ name: 'Probe', goal: 'Verify' }) : (await session.listSpaces())[0];
    assert.equal(space.name, 'Probe');
    const directory = worklines.directory(space.id);
    const meta = JSON.parse(fs.readFileSync(join(directory, 'meta.json'), 'utf8'));
    assert.equal(meta.space_id, space.id);
    assert.equal(meta.space_name, space.name);
    assert.equal(meta.goal, space.goal);
    assert.ok(fs.readFileSync(join(directory, 'context.md'), 'utf8').includes(space.goal));
    const { sessionId } = await session.enterMain(space.id);
    if (first) {
      const start = await session.submitText(space.id, 'BUNNY FIRST', 'bunny-start');
      assert.equal((await start.completion).status, 'completed');
      assert.deepEqual(received.map(e => e.text), ['hello', ' world']);
      const stop = await session.submitText(space.id, 'BUNNY STOP', 'bunny-stop');
      await Promise.race([partial.promise, stop.completion.then(() => { throw Error('premature_end'); })]);
      assert.equal(received[2].turnId, stop.turnId);
      // Queue behind an incomplete SSE stream. The subsequent view switch
      // must not change the captured Space or stop the wrong turn.
      const next = await session.submitText(space.id, 'BUNNY NEXT', 'bunny-next');
      assert.equal(next.mode, 'queued');
      assert.equal(await next.stop(), 'unconfirmed');
      await session.enterMain(null);
      assert.equal(await stop.stop(), 'accepted');
      assert.equal((await stop.completion).status, 'aborted');
      assert.equal((await next.completion).status, 'completed');
      assert.deepEqual(received.map(e => e.text), ['hello', ' world', 'hello', 'hello', ' world']);
    }
    const page = await session.history();
    assert.deepEqual(page.messages.map(m => m.text), ['BUNNY FIRST', 'hello world', 'BUNNY STOP', 'BUNNY NEXT', 'hello world']);
    assert.deepEqual([...mirrors.keys()], [manifest]);
    if (first) assert.equal(await files.replace(manifest, mirrors.get(manifest)), 'published');
    snapshot.userId = 'different';
    assert.equal(enabled(), false);
    snapshot.userId = 'probe';
    assert.equal(enabled(), false);
    await assert.rejects(session.history(), { code: 'bunny_disabled' });
    return { sessionId, phase: first ? 'stream-stop-next' : 'reopen', messages: page.messages.length };
  } finally {
    await textExecutor.close();
    await dispatcher.close();
    completions.close();
    session.close();
    main.close();
    lease.finish(true);
    filesystem.close();
  }
}
