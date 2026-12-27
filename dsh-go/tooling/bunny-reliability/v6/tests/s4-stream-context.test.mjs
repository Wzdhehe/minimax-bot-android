// SPDX-License-Identifier: AGPL-3.0-only
// Stage 4 scenarios 1-5 (model stream faults), 22 (worker cancel + late
// result) and 26 (model switched to a smaller context window). Real product
// modules: bunny-stream-v3, bunny-subagents, bunny-context-budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { streamSafely } from '../../../../tooling/android-node-probe/bunny-stream-v3.mjs';
import { createSubagents } from '../../../../runtime/minimax-bot-host/bunny-subagents.mjs';
import {
  computeContextBudget, resolveRequestOutputLimit, resolveWindowTokens,
  estimateMessageTokens, trimOldestTurn,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import { runFault } from '../helpers/faults.mjs';
import { activeResources } from '../helpers/env.mjs';

const countTimeouts = () => activeResources().filter(n => /Timeout|Immediate|TickObject/.test(n)).length;
const transientCodes = ['provider_network', 'provider_timeout', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET',
  '502', '503', '504', '408', '429', 'overloaded_error', 'rate_limit_error'];
const errorOf = code => Object.assign(Error(String(code)), { code: /^\d+$/.test(String(code)) ? Number(code) : code });

test('S4-01 首事件前断流：最多 3 次尝试，成功后事件只交付一次', async () => {
  await runFault(1, '首事件前断流', 100, async i => {
    const failCount = i % 3;
    const delays = []; const events = []; let attempts = 0;
    const client = { async stream(opts) {
      attempts++;
      if (attempts <= failCount) throw errorOf('ECONNRESET');
      opts.onEvent({ type: 'text', sequence_number: 1, text: '合成回答' });
      return 'ok';
    } };
    const retries = await streamSafely(client, { onEvent: e => events.push(e) }, true, () => {}, async ms => { delays.push(ms); }, 5000);
    assert.equal(attempts, failCount + 1);
    assert.equal(retries, failCount);
    assert.equal(events.length, 1);
    assert.deepEqual(delays, failCount === 0 ? [] : failCount === 1 ? [400] : [400, 800]);

    // 三次都失败：停止重试并保留分类错误码，不留定时器
    let badAttempts = 0;
    const bad = { async stream() { badAttempts++; throw errorOf('provider_network'); } };
    await assert.rejects(() => streamSafely(bad, { onEvent: () => {} }, true, () => {}, async () => {}, 5000),
      e => e.code === 'provider_network');
    assert.equal(badAttempts, 3);
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-02 半途断流：丢弃未提交片段并去重重放，冲突事件与不可恢复断流不重试', async () => {
  await runFault(2, '半途断流', 100, async i => {
    const delays = []; let discards = 0; let attempts = 0; const all = []; const afterDiscard = [];
    const client = { async stream(opts) {
      attempts++;
      if (attempts === 1) {
        opts.onEvent({ type: 'text', sequence_number: 1, text: '甲' });
        opts.onEvent({ type: 'text', sequence_number: 2, text: '乙' });
        throw errorOf('provider_network');
      }
      // 同一尝试内重复投递 seq 2，再给 seq 3：seq 2 必须只交付一次
      for (const n of [1, 2, 2, 3]) opts.onEvent({ type: 'text', sequence_number: n, text: String(n) });
      return 'ok';
    } };
    await streamSafely(client, { onEvent: e => { all.push(e.sequence_number); if (discards) afterDiscard.push(e.sequence_number); },
      discardAttempt: () => { discards++; } }, true, () => {}, async ms => { delays.push(ms); }, 5000);
    assert.equal(discards, 1);
    assert.equal(attempts, 2);
    assert.deepEqual(all, [1, 2, 1, 2, 3]);
    assert.deepEqual(afterDiscard, [1, 2, 3], '丢弃后的重放尝试内，重复序号只交付一次');
    assert.deepEqual(delays, [400]);

    // 同一尝试内相同序号不同内容：报错，不静默覆盖
    let conflictAttempts = 0;
    const conflict = { async stream(opts) {
      conflictAttempts++;
      opts.onEvent({ type: 'text', sequence_number: 1, text: 'a' });
      opts.onEvent({ type: 'text', sequence_number: 1, text: 'b' });
      return 'ok';
    } };
    await assert.rejects(() => streamSafely(conflict, { onEvent: () => {}, discardAttempt: () => {} },
      true, () => {}, async () => {}, 5000), /conflicting_stream_event/);

    // 已提交部分后出现非 resumable 断流：不丢弃、不重试
    let hardAttempts = 0;
    const hard = { async stream(opts) {
      hardAttempts++;
      opts.onEvent({ type: 'text', sequence_number: 1 });
      throw errorOf('provider_rate_limit');
    } };
    await assert.rejects(() => streamSafely(hard, { onEvent: () => {}, discardAttempt: () => { throw Error('must not discard'); } },
      true, () => {}, async () => {}, 5000), e => e.code === 'provider_rate_limit');
    assert.equal(hardAttempts, 1);
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-03 网络恢复：瞬时错误恢复后只交付一遍完整结果', async () => {
  await runFault(3, '网络恢复', 120, async i => {
    const code = transientCodes[i % transientCodes.length];
    const delays = []; const delivered = []; let attempts = 0;
    const client = { async stream(opts) {
      attempts++;
      if (attempts === 1) throw errorOf(code);
      opts.onEvent({ type: 'text', sequence_number: 1, text: '恢复' });
      opts.onEvent({ type: 'done', sequence_number: 2 });
      return 'ok';
    } };
    const retries = await streamSafely(client, { onEvent: e => delivered.push(e.sequence_number) },
      true, () => {}, async ms => { delays.push(ms); }, 5000);
    assert.equal(attempts, 2);
    assert.equal(retries, 1);
    assert.deepEqual(delays, [400]);
    assert.deepEqual(delivered, [1, 2]);
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-04 限流：遵守 retry-after，超过 30s 不自动重试，最多 3 次尝试', async () => {
  await runFault(4, '限流', 100, async i => {
    const mode = i % 4;
    const delays = []; let attempts = 0;
    const client = { async stream(opts) {
      attempts++;
      if (mode === 0) {
        if (attempts === 1) { opts.onEvent({ type: 'error', error: { code: '429', retryAfterMs: 1500 } }); return; }
        opts.onEvent({ type: 'text', sequence_number: 1 }); return;
      }
      if (mode === 1) throw Object.assign(Error('rate'), { code: 'provider_rate_limit', retryAfterMs: 40000 });
      if (mode === 2) throw errorOf('provider_rate_limit');
      if (attempts === 1) {
        opts.onEvent({ type: 'error', error: { code: 'rate_limit_error', headers: { get: k => k === 'retry-after' ? '2' : null } } });
        return;
      }
      opts.onEvent({ type: 'text', sequence_number: 1 });
    } };
    const sleep = async ms => { delays.push(ms); };
    if (mode === 0) {
      const retries = await streamSafely(client, { onEvent: () => {} }, true, () => {}, sleep, 5000);
      assert.equal(retries, 1); assert.deepEqual(delays, [1500]); assert.equal(attempts, 2);
    } else if (mode === 1) {
      await assert.rejects(() => streamSafely(client, { onEvent: () => {} }, true, () => {}, sleep, 5000),
        e => e.code === 'provider_rate_limit');
      assert.equal(attempts, 1); assert.deepEqual(delays, []);
    } else if (mode === 2) {
      await assert.rejects(() => streamSafely(client, { onEvent: () => {} }, true, () => {}, sleep, 5000),
        e => e.code === 'provider_rate_limit');
      assert.equal(attempts, 3); assert.deepEqual(delays, [400, 800]);
    } else {
      const retries = await streamSafely(client, { onEvent: () => {} }, true, () => {}, sleep, 5000);
      assert.equal(retries, 1); assert.deepEqual(delays, [2000]); assert.equal(attempts, 2);
    }
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-05 额度不足：不重试、不丢弃消费者帧、保留错误码', async () => {
  await runFault(5, '额度不足', 100, async i => {
    let attempts = 0; const delays = [];
    const client = { async stream() { attempts++; throw errorOf('provider_quota'); } };
    await assert.rejects(() => streamSafely(client, { onEvent: () => {} }, true, () => {}, async ms => { delays.push(ms); }, 5000),
      e => e.code === 'provider_quota');
    assert.equal(attempts, 1); assert.deepEqual(delays, []);

    attempts = 0; const frames = [];
    const client2 = { async stream(opts) { attempts++; opts.onEvent({ type: 'error', error: { code: 'insufficient_quota' } }); } };
    await assert.rejects(() => streamSafely(client2, {
      onEvent: e => { frames.push(e); if (e.type === 'error') throw Object.assign(Error('bunny_model_failed'), { code: 'provider_quota' }); },
    }, true, () => {}, async ms => { delays.push(ms); }, 5000), e => e.code === 'provider_quota');
    assert.equal(attempts, 1);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].error.code, 'insufficient_quota');
    assert.deepEqual(delays, []);

    attempts = 0;
    const client3 = { async stream() { attempts++; throw errorOf('provider_network'); } };
    await assert.rejects(() => streamSafely(client3, { onEvent: () => {} }, false, () => {}, async () => {}, 5000),
      e => e.code === 'provider_network');
    assert.equal(attempts, 1, '禁用重试时网络错误也只请求一次');
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-22 Worker 取消后迟到结果：不落入结果、槽位释放、迟到流事件被丢弃', async () => {
  await runFault(22, 'Worker 取消后迟到结果', 100, async i => {
    const db = new DatabaseSync(':memory:');
    let release; const gate = new Promise(resolve => { release = resolve; });
    const sub = createSubagents({ db, execute: async () => { await gate; return '迟到的结果'; } });
    const controller = new AbortController();
    const ctx = { sessionId: 'main-1', turnId: 'turn-1', signal: controller.signal,
      check: () => { controller.signal.throwIfAborted(); },
      client: { stream: async () => {} }, model: { providerId: 'p', modelId: 'm' } };
    const turn = sub.forTurn(ctx, 2, { providerId: 'p', modelId: 'm', effort: 'high', contextWindow: 200000 }, () => 2, null);
    const pending = turn.delegate(['合成任务'], { role: 'worker' });
    const id = sub.list('main-1')[0].id;
    sub.stop({ sessionId: 'main-1', id });
    release();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.results[0].status, 'stopped');
    assert.equal(result.results[0].result, undefined, '迟到的模型文本不会进入结果');
    assert.equal(sub.list('main-1')[0].status, 'stopped');
    assert.throws(() => sub.stop({ sessionId: 'main-1', id }), /version_conflict/, 'active 槽位已清理');
    db.close();

    // 流式：abort 后到达的迟到事件不会触发消费者回调
    const ac = new AbortController();
    let captured;
    const stalled = { stream(opts) { captured = opts; return new Promise(() => {}); } };
    const p = streamSafely(stalled, { signal: ac.signal, onEvent: () => { throw Error('must not deliver late event'); } },
      true, () => {}, async () => {}, 60000);
    ac.abort();
    await assert.rejects(() => p, /broker_cancelled/);
    captured.onEvent({ type: 'text', sequence_number: 1 });
    assert.equal(countTimeouts(), 0);
  });
});

test('S4-26 模型切换更小上下文：预算单调收缩，超限报错，历史可整轮裁剪', async () => {
  const baseModel = { providerId: 'synthetic', modelId: 'synthetic-model', apiFormat: 'openai-completions', maxTokens: 16384, effort: 'none' };
  const system = '合成系统提示词';
  const tools = [{ type: 'function', function: { name: 'lookup', description: '查询合成数据', parameters: { type: 'object' } } }];
  const windows = [128000, 64000, 32000, 16000];
  const history = Array.from({ length: 120 }, (_, k) => [
    { role: 'user', content: '历史问题 ' + k + ' ' + '内容'.repeat(40) },
    { role: 'assistant', content: '历史回答 ' + k + ' ' + '结果'.repeat(60) },
  ]).flat();
  await runFault(26, '模型切换更小上下文', 100, async i => {
    const small = windows[i % windows.length];
    const big = computeContextBudget({ model: { ...baseModel, contextWindow: 200000 }, effort: 'none', system, tools, attachments: null, latestUser: '继续' });
    const shrunk = computeContextBudget({ model: { ...baseModel, contextWindow: small }, effort: 'none', system, tools, attachments: null, latestUser: '继续' });
    assert.ok(shrunk.availableInputTokens < big.availableInputTokens);
    assert.ok(shrunk.triggerTokens < big.triggerTokens);
    assert.ok(shrunk.retainedTargetTokens < big.retainedTargetTokens);
    assert.equal(shrunk.triggerTokens, Math.floor(shrunk.availableInputTokens * 0.75));
    assert.equal(resolveWindowTokens({ ...baseModel, contextWindow: small }, 200000).windowTokens, small, '覆盖窗口不能超过模型窗口');
    assert.equal(resolveWindowTokens({ ...baseModel, contextWindow: small }, 8192).windowSource, 'override');
    if (small <= 16000) {
      const trimmed = [...history, { role: 'user', content: '继续' }];
      let removed = 0;
      while (estimateMessageTokens(trimmed) > shrunk.availableInputTokens) {
        assert.equal(trimOldestTurn(trimmed), true);
        removed++;
        assert.ok(removed < history.length, '必须保留最新用户轮');
      }
      assert.ok(removed > 0);
      assert.equal(trimmed.at(-1).content, '继续');
      const out = resolveRequestOutputLimit({ model: { ...baseModel, contextWindow: small }, effort: 'none',
        estimatedInputTokens: estimateMessageTokens(trimmed) });
      assert.ok(out.maxOutputTokens > 0 && out.maxOutputTokens <= 16384);
    }
    if (i % 10 === 0) {
      assert.throws(() => computeContextBudget({ model: { ...baseModel, contextWindow: 500 }, effort: 'none',
        system, tools, attachments: null, latestUser: '继续' }), /context_window_too_small/);
      assert.throws(() => resolveRequestOutputLimit({ model: { ...baseModel, contextWindow: 32000 }, effort: 'none',
        estimatedInputTokens: 31500 }), /context_window_too_small/);
    }
  });
});
