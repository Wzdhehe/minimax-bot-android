// SPDX-License-Identifier: AGPL-3.0-only
// Linux probe only. Official SQLite admission/settlement and queue owners.
// The executor stops at a controllable completion instead of calling a model.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export function createDispatchFixture(api, main, sessions, coordinator, messages) {
  const db = main.db;
  const completions = api.createQueuedTurnCompletionRegistry();
  const facts = { handle: events => completions.handleFacts(events) };
  const repository = api.createQueueRepository({ db });
  const queue = new api.CommittedQueueService({
    queue: new api.QueueService({ sessions, store: repository }), facts,
  });
  const acceptance = api.createTurnRepository({
    db, priorityFence: api.createQueueTurnAdmissionPriorityFence({ facts }),
    // No competing process owns these eight private probe descriptors.
    isLeaseOwnerAlive: () => false,
    sessionAdmission: { rejectionInTransaction(tx, { sessionId }) {
      const row = tx.select().from(api.sessions).all().find(s => s.sessionId === sessionId);
      if (row?.agentName !== 'bunny' || row.sessionType !== 'root' || row.sessionKind !== 'conversation') {
        return 'invalid-session';
      }
    } },
  });
  const capability = api.createQueueDispatchCapability({ repository, acceptance, facts });
  const wakes = [], deliveries = [], failures = [];
  const processStartedAtMs = Date.now();
  let action = 'defer', running;
  const dispatcher = api.createQueueDispatcher({
    queue: capability,
    async recoverState() { await acceptance.recoverProcessRestart({ processStartedAtMs }); },
    classifyQueuedItem(item) {
      wakes.push({ id: item.sessionId, view: coordinator.viewState() });
      return action === 'defer' ? 'defer' : 'ready';
    },
    onPreparing: completions.prepareExecution,
    onExecution: completions.observe,
    executor: { async execute(delivery) {
      const { sessionId, requestedTurnId: turnId, ingress, candidateCreatedAtMs } = delivery;
      deliveries.push(delivery);
      if (action === 'reject') return { accepted: false, reason: 'invalid-input' };
      if (action === 'throw') throw Error('fixture_unavailable');
      await delivery.beforeSubmit(turnId);
      const result = await acceptance.admit({
        sessionId, turnId, candidateCreatedAtMs, queueIngress: ingress,
        clientRequestId: ingress.clientRequestId, receiptAliases: ingress.receiptAliases,
        busyReason: 'turn', priority: { kind: 'fifo', queueClaimId: ingress.claimId, candidateCreatedAtMs },
        inputDigest: createHash('sha256').update(delivery.input.text).digest('hex'),
        inputMetadata: { attachmentCount: 0, hasContent: true, source: 'api' },
      });
      if (result.status === 'rejected') return { accepted: false, reason: result.reason };
      if (result.status === 'duplicate') return { accepted: false, reason: 'duplicate', turnId: result.turnId };
      const committed = await messages.commitUserMessage({ sessionId, turnId, source: 'api',
        message: { msg_id: delivery.userMessageId, role: 'user', msg_content: delivery.input.text } });
      assert.equal(committed.created, true);
      const pending = Promise.withResolvers();
      const accepted = { accepted: true, turnId, acceptedAtMs: result.acceptedAtMs, completion: pending.promise };
      delivery.onAccepted(accepted);
      await delivery.beforeStart(turnId);
      const finish = async outcome => {
        if (outcome === 'completed') {
          await messages.upsert({ sessionId, turnId, message: {
            msg_id: 'assistant-' + turnId, role: 'assistant', msg_content: '回复：' + delivery.input.text,
          } });
        }
        const settled = await acceptance.settle({ sessionId, turnId, leaseId: result.leaseId, outcome });
        assert.equal(settled.status, 'settled');
        pending.resolve({ status: outcome });
      };
      if (action === 'running') running = { sessionId, turnId, finish };
      else if (action !== 'interrupt') await finish(action);
      return accepted;
    } },
  });
  const turns = api.createTurnSubmissionService({
    queue, completions, dispatcher, activeTurnId: () => undefined,
    onQueueWakeFailure: ({ error }) => failures.push(error),
  });
  const receipt = id => main.rawDb.prepare(
    'SELECT status, queue_acknowledged_at_ms AS ack FROM local_runtime_turn_ingress WHERE turn_id=?'
  ).get(id);
  return {
    turns, queue, wakes,
    // The actual v1 ingress forwards abort to this fixture. Terminal status
    // still goes through the official transaction and completion registry.
    async abort({ sessionId, turnId, reason }) {
      assert.equal(reason, 'user_stop');
      if (!running) return { status: 'not-running' };
      if (running.sessionId !== sessionId || running.turnId !== turnId) return { status: 'turn-mismatch' };
      await running.finish('aborted');
      running = undefined;
      return { status: 'aborted', turnId };
    },
    async close() { await dispatcher.close(); completions.close(); },
    async prepareRestart(rootId) {
      // Leave one acknowledged Turn unsettled and a different claim unaccepted.
      // Neither owner will survive the boundary between the two child processes.
      const claim = await capability.claimNext({ sessionId: rootId });
      assert.equal(claim.clientRequestId, 'redeliver');
      await assert.rejects(capability.acknowledge({
        sessionId: rootId, claimId: claim.claimId, turnId: 'unaccepted',
      }), { name: 'QueueClaimNotAcceptedError' });
    },
    async recover(rootId) {
      const prior = await acceptance.findActiveTurn(rootId);
      assert.ok(prior);
      assert.ok(receipt(prior.turnId).ack);
      await dispatcher.recoverPending({ processStartedAtMs });
      assert.equal(receipt(prior.turnId).status, 'failed');
      assert.equal(await acceptance.findActiveTurn(rootId), undefined);
      assert.equal(deliveries.length, 0);
      const [released, untouched] = await queue.list(rootId);
      assert.equal(released.clientRequestId, 'redeliver');
      assert.equal(untouched.clientRequestId, 'persist');
      action = 'completed';
      await dispatcher.dispatch(rootId);
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0].ingress.itemId, released.itemId);
      assert.equal(deliveries[0].input.text, '恢复派发');
      assert.equal(receipt(released.requestedTurnId).status, 'completed');
      assert.ok(receipt(released.requestedTurnId).ack);
      // Running recovery twice must not redeliver acknowledged work.
      await dispatcher.recoverPending({ processStartedAtMs });
      assert.equal(deliveries.length, 1);
      assert.deepEqual((await queue.list(rootId)).map(row => row.itemId), [untouched.itemId]);
      action = 'defer';
      deliveries.length = 0;
      wakes.length = 0;
    },
    async exercise(session, rootId, spaceId, first) {
      assert.deepEqual(failures, []);
      const key = first ? 'first' : 'again';
      action = 'reject';
      const rejected = await session.submitText(null, '拒绝', key + '-reject');
      assert.equal((await rejected.completion).status, 'failed');
      assert.equal(receipt(rejected.turnId), undefined);
      action = 'throw';
      const waiting = await session.submitText(spaceId, '稍后执行', key + '-wait');
      assert.equal(failures.shift()?.message, 'fixture_unavailable');
      assert.equal(await session.queuedStatus(key + '-wait'), 'queued');
      await session.enterMain(null);
      action = 'completed';
      await Promise.all([dispatcher.dispatch(rootId), dispatcher.dispatch(rootId)]);
      assert.deepEqual(await waiting.completion, { turnId: waiting.turnId, status: 'completed' });
      assert.equal(deliveries.length, 3);
      const [attempt, retry] = deliveries.slice(-2);
      assert.equal(retry.sessionId, rootId);
      assert.equal(retry.input.text, '稍后执行');
      assert.equal(retry.ingress.itemId, attempt.ingress.itemId);
      assert.notEqual(retry.ingress.claimId, attempt.ingress.claimId);
      assert.equal(retry.userMessageId, attempt.userMessageId);
      assert.ok(receipt(waiting.turnId).ack);
      assert.equal(receipt(waiting.turnId).status, 'completed');
      assert.equal(await session.queuedStatus(key + '-wait'), 'absent');
      action = 'running';
      const active = await session.submitText(spaceId, '停止', key + '-stop');
      assert.equal((await acceptance.findActiveTurn(rootId)).turnId, active.turnId);
      assert.equal(await active.stop(), 'accepted');
      assert.deepEqual(await active.completion, { turnId: active.turnId, status: 'aborted' });
      assert.equal(await active.stop(), 'settled');
      assert.equal(receipt(active.turnId).status, 'aborted');
      for (const outcome of ['failed', 'aborted', 'completed']) {
        action = outcome;
        const next = await session.submitText(null, '下一轮', key + '-' + outcome);
        assert.deepEqual(await next.completion, { turnId: next.turnId, status: outcome });
        assert.equal(receipt(next.turnId).status, outcome);
        assert.ok(receipt(next.turnId).ack);
        assert.equal(await acceptance.findActiveTurn(rootId), undefined);
      }
      if (first) {
        action = 'interrupt';
        const lost = await session.submitText(null, '中断', 'interrupt');
        assert.equal(receipt(lost.turnId).status, 'accepted');
        assert.ok(receipt(lost.turnId).ack);
      }
      action = 'defer';
      assert.deepEqual(failures, []);
    },
  };
}
