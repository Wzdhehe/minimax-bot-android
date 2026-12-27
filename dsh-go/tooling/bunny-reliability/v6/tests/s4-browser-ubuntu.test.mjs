// SPDX-License-Identifier: AGPL-3.0-only
// Stage 4 scenarios 11-15: browser manual close / user takeover + cancel,
// Ubuntu guest start failure, execution interruption and staging budget.
// Real product modules: bunny-browser, bunny-ubuntu-runtime, bunny-ubuntu-inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { browserResult, browserStatus, browserPolicy, MAIN_BROWSER } from '../../../../tooling/android-node-probe/bunny-browser.mjs';
import { createUbuntuSessions } from '../../../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs';
import { staging } from '../../../../tooling/android-node-probe/bunny-ubuntu-inputs.mjs';
import { runFault } from '../helpers/faults.mjs';
import { activeResources, flush } from '../helpers/env.mjs';

const countTimeouts = () => activeResources().filter(n => /Timeout|Immediate|TickObject/.test(n)).length;
const browserModel = { providerId: 'synthetic', modelId: 'synthetic-main', inputs: ['image'] };
const makeRun = (overrides = {}) => {
  const calls = { commands: 0, closed: 0 };
  const run = {
    role: 'assistant', browser: true, browserVision: true, mainBrowser: true,
    browserAllowed: () => true, model: browserModel,
    source: { kind: 'main', sessionId: 'main-1' }, browserLease: 'lease-1',
    onBrowserCommand: () => { calls.commands++; },
    onBrowserClosed: () => { run.browserLease = undefined; calls.closed++; },
    ...overrides,
  };
  return { run, calls };
};

test('S4-11 浏览器手动关闭：关闭失败/旧租约/能力被撤销都干净失败，不执行命令', async () => {
  await runFault(11, '浏览器手动关闭', 100, async i => {
    const variant = i % 4;
    if (variant === 0) {
      // 手动关闭 tab 成功后租约释放；再次 close 明确 no_browser_lease
      const { run, calls } = makeRun();
      let streamCalls = 0;
      const client = { async stream(opts) { streamCalls++; assert.equal(opts.web.browser, 'close'); opts.onEvent({ web: { browser: true, ok: true } }); } };
      const closed = JSON.parse(await browserResult(run, client, undefined, { action: 'close_tab', input: {} }, undefined, {}));
      assert.equal(closed.ok, true);
      assert.equal(calls.closed, 1);
      assert.equal(streamCalls, 1);
      const again = JSON.parse(await browserResult(run, client, undefined, { action: 'close_tab', input: {} }, undefined, {}));
      assert.equal(again.ok, false);
      assert.equal(again.error, 'no_browser_lease');
      assert.equal(streamCalls, 1, '租约释放后不再访问浏览器');
      assert.equal(calls.closed, 1);
      return;
    }
    if (variant === 1) {
      // 浏览器已被用户手动关闭：命令返回 browser_stopped，映射为带 untrusted 的结果
      const { run, calls } = makeRun();
      const client = { async stream(opts) { opts.onEvent({ web: { browser: true, ok: false, error: 'browser_stopped' } }); } };
      const out = JSON.parse(await browserResult(run, client, undefined, { action: 'navigate', input: { url: 'https://example.com/' } },
        { requestId: 'perm_browser-1' }, {}));
      assert.equal(out.ok, false);
      assert.equal(out.error, 'browser_stopped');
      assert.equal(out.untrusted, true);
      assert.equal(calls.closed, 0);
      return;
    }
    if (variant === 2) {
      // 通道抛错（浏览器进程消失）：返回 browser_unavailable，不挂起
      const { run, calls } = makeRun();
      const client = { async stream() { throw Error('page closed'); } };
      const out = JSON.parse(await browserResult(run, client, undefined, { action: 'click', input: { ref: 'e1_1' } },
        { requestId: 'perm_browser-2' }, {}));
      assert.equal(out.ok, false);
      assert.equal(out.error, 'browser_unavailable');
      assert.equal(calls.closed, 0);
      // 能力探针：两次都失败 → 禁用态，不重试第三次
      let probes = 0;
      const status = await browserStatus({ async stream() { probes++; throw Error('closed'); } }, browserModel, undefined);
      assert.deepEqual(status, { browser: false, browserVision: false });
      assert.equal(probes, 2);
      // 策略撤销后普通命令直接 browser_disabled（不访问浏览器）；close_tab 仍可用于释放租约
      const policy = browserPolicy(); policy.block();
      let clientCalls = 0;
      const blocked = makeRun({ browserAllowed: () => policy.allowed() });
      const out2 = JSON.parse(await browserResult(blocked.run,
        { async stream() { clientCalls++; throw Error('must not be called'); } },
        undefined, { action: 'inspect', input: {} }, undefined, {}));
      assert.equal(out2.ok, false);
      assert.equal(out2.error, 'browser_disabled');
      assert.equal(clientCalls, 0);
      const closeRun = makeRun({ browserAllowed: () => policy.allowed() });
      const closed = JSON.parse(await browserResult(closeRun.run,
        { async stream(opts) { clientCalls++; opts.onEvent({ web: { browser: true, ok: true } }); } },
        undefined, { action: 'close_tab', input: {} }, undefined, {}));
      assert.equal(closed.ok, true, '能力撤销后仍允许 close_tab 释放浏览器');
      assert.equal(closeRun.calls.closed, 1);
      assert.equal(clientCalls, 1);
      return;
    }
    // 选项：browser=false → browser_disabled（不泄漏命令）
    let calls = 0;
    const out = JSON.parse(await browserResult(makeRun({ browser: false }).run, { async stream() { calls++; } },
      undefined, { action: 'inspect', input: {} }, undefined, {}));
    assert.equal(out.ok, false);
    assert.equal(out.error, 'browser_disabled');
    assert.equal(calls, 0);
  });
});

test('S4-12 浏览器接管后取消：user_control 结果不关闭租约，abort 时拒绝而不重试', async () => {
  await runFault(12, '浏览器接管后取消', 100, async i => {
    if (i % 2 === 0) {
      // 用户接管：返回 user_control（untrusted），不触发 onBrowserClosed，不重试
      const { run, calls } = makeRun();
      let streams = 0;
      const client = { async stream(opts) {
        streams++;
        opts.onEvent({ web: { browser: true, ok: false, error: 'user_control' } });
      } };
      const out = JSON.parse(await browserResult(run, client, undefined, { action: 'click', input: { ref: 'e1_1' } },
        { requestId: 'perm_browser-3' }, {}));
      assert.equal(out.ok, false);
      assert.equal(out.error, 'user_control');
      assert.equal(out.untrusted, true);
      assert.equal(streams, 1);
      assert.equal(calls.closed, 0);
      assert.equal(calls.commands, 1);
      return;
    }
    // 接管后取消：运行信号中止时 browserResult 拒绝，close 回调不触发
    const { run, calls } = makeRun();
    const ac = new AbortController();
    const client = { async stream(opts) {
      assert.equal(Boolean(opts.signal), true);
      opts.signal.throwIfAborted();
      await new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true }));
    } };
    const pending = browserResult(run, client, ac.signal, { action: 'navigate', input: { url: 'https://example.com/' } },
      { requestId: 'perm_browser-4' }, {});
    await flush();
    ac.abort();
    await assert.rejects(() => pending, e => e?.name === 'AbortError');
    assert.equal(calls.closed, 0);
    assert.equal(calls.commands, 1);
    // 已中止信号下 browserStatus 直接拒绝、不发起探测
    let probes = 0;
    await assert.rejects(() => browserStatus({ async stream() { probes++; } }, browserModel, ac.signal), e => e?.name === 'AbortError');
    assert.equal(probes, 0);
  });
});

function ubuntuHarness(state) {
  const client = { async stream(opts) {
    const w = opts.web;
    if (!w || typeof w.ubuntu !== 'string') throw Error('unexpected_web');
    state.calls.push(w.ubuntu);
    if (w.ubuntu === 'status') {
      if (state.statusFail) throw Error('net_down');
      opts.onEvent({ web: { ubuntu: true, ok: true, available: state.available !== false, lease: state.lease ?? null } });
      return;
    }
    if (w.ubuntu === 'open') {
      if (state.openFail) { state.openFail = false; throw Error('unavailable'); }
      state.lease = 'lease-' + (++state.seq);
      opts.onEvent({ web: { ubuntu: true, ok: true, lease: state.lease } });
      return;
    }
    if (w.ubuntu === 'plan') {
      if (state.planFail) { state.planFail = false; throw Error('unavailable'); }
      opts.onEvent({ web: { ubuntu: true, ok: true } });
      return;
    }
    if (w.ubuntu === 'run') {
      if (state.mode === 'abort') { state.ac.abort(); opts.signal?.throwIfAborted(); throw Error('aborted'); }
      if (state.mode === 'timeout') throw Error('timeout');
      const data = Buffer.from(state.stdout ?? 'ok\n');
      state.bytes = data;
      opts.onEvent({ web: { ubuntu: true, ok: true, bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex') } });
      return;
    }
    if (w.ubuntu === 'take') {
      if (state.mode === 'takeFail') throw Object.assign(Error('read_interrupted'), { code: 'ECONNRESET' });
      opts.onEvent({ web: { ubuntu: true, ok: true, data: state.bytes.toString('base64') } });
      return;
    }
    if (w.ubuntu === 'release') { state.released++; state.lease = null; opts.onEvent({ web: { ubuntu: true, ok: true } }); return; }
    if (w.ubuntu === 'extend') { opts.onEvent({ web: { ubuntu: true, ok: true } }); return; }
    opts.onEvent({ web: { ubuntu: true, ok: true } });
  } };
  return { client, model: { providerId: 'synthetic', modelId: 'synthetic-task' } };
}
const newState = (overrides = {}) => ({ calls: [], seq: 0, lease: null, released: 0, ...overrides });
const connectUbuntu = async (state, extra = {}) => {
  const sessions = createUbuntuSessions();
  const { client, model } = ubuntuHarness(state);
  const signal = extra.signal;
  const conn = await sessions.connect({ client, model, session: extra.session ?? 'task-1', signal,
    attachments: { items: [] }, store: null, resolveSkill: undefined, mode: 'default' });
  return { sessions, conn, client, model };
};
const card = (requestId = 'perm_ubuntu-1', action = 'python', params = { code: 'print(1)' }) => ({ requestId, action, params });

test('S4-13 Ubuntu 启动失败：open/plan 失败清理状态，不卡在 busy，可重试成功', async () => {
  await runFault(13, 'Ubuntu 启动失败', 100, async i => {
    const variant = i % 3;
    if (variant === 0) {
      // status 失败或不可用：connect 返回 null，无异常
      const down = newState({ statusFail: true });
      const { conn } = await connectUbuntu(down);
      assert.equal(conn, null);
      const off = newState({ available: false });
      const offConn = (await connectUbuntu(off)).conn;
      assert.equal(offConn, null);
      return;
    }
    if (variant === 1) {
      // open 第一次失败（busy）：plan 拒绝；第二次 plan 正常打开（opening 槽已释放）
      const state = newState({ openFail: true });
      const { sessions, conn } = await connectUbuntu(state);
      await assert.rejects(() => conn.plan(card()), /unavailable/);
      const lease = await conn.plan(card('perm_ubuntu-2'));
      assert.match(lease, /^lease-/);
      assert.equal(state.calls.filter(c => c === 'open').length, 2);
      await sessions.release('task-1');
      assert.equal(state.released, 1);
      return;
    }
    // plan RPC 失败：自动 release；同一 connect 句柄因 state 未清空而报 workspace_lost，
    // 新一轮 connect（产品按轮重建句柄）可正常重试成功
    const state = newState({ planFail: true });
    const { sessions, conn, client, model } = await connectUbuntu(state);
    await assert.rejects(() => conn.plan(card()), /unavailable/);
    assert.equal(state.released, 1, 'plan 失败后释放 guest 租约');
    await assert.rejects(() => conn.plan(card('perm_ubuntu-2')), /workspace_lost/);
    assert.equal(state.calls.filter(c => c === 'open').length, 1, '旧句柄不再打开新租约');
    assert.equal(state.released, 1, '旧句柄不再产生额外 release');
    const conn2 = await sessions.connect({ client, model, session: 'task-1', attachments: { items: [] }, store: null, resolveSkill: undefined, mode: 'default' });
    const lease = await conn2.plan(card('perm_ubuntu-2'));
    assert.match(lease, /^lease-/);
    assert.equal(state.calls.filter(c => c === 'open').length, 2);
    await sessions.release('task-1');
    assert.equal(state.released, 2);
  });
});

test('S4-14 Ubuntu 执行中断：取消/超时/读中断返回明确错误并释放或保留租约', async () => {
  await runFault(14, 'Ubuntu 执行中断', 100, async i => {
    const mode = i % 3 === 0 ? 'abort' : i % 3 === 1 ? 'timeout' : 'takeFail';
    const ac = new AbortController();
    const state = newState({ mode, ac });
    const { sessions, conn } = await connectUbuntu(state, { signal: ac.signal });
    const c = card('perm_ubuntu-' + i);
    const lease = await conn.plan(c);
    const permission = { allow: true, targetVersion: lease, requestId: c.requestId, action: 'python', params: { code: 'print(1)' } };
    const out = JSON.parse(await conn.execute(permission));
    assert.equal(out.ok, false);
    assert.ok(out.duration_ms >= 0);
    if (mode === 'abort') {
      assert.equal(out.error, 'cancelled');
      assert.equal(out.cancelled, true);
      assert.equal(state.released, 1, '取消后释放 guest 租约');
      // 已中止信号下再次 plan 被中止（不留下可用租约）
      await assert.rejects(() => conn.plan(card('perm_ubuntu-retry-' + i)));
      assert.equal(state.lease, null, '再次 plan 打开后因中止立即释放');
    } else if (mode === 'timeout') {
      assert.equal(out.error, 'timeout');
      assert.equal(state.released, 1, '执行超时后释放 guest 租约');
      const lease2 = await conn.plan(card('perm_ubuntu-retry-' + i));
      assert.match(lease2, /^lease-/);
      assert.notEqual(lease2, lease, '重新打开得到新租约');
      assert.equal(state.calls.filter(x => x === 'open').length, 2);
      await sessions.release('task-1');
      assert.equal(state.released, 2);
    } else {
      assert.equal(out.error, 'read_interrupted');
      assert.equal(state.released, 0, '读中断保留工作区以便重试');
      const lease2 = await conn.plan(card('perm_ubuntu-retry-' + i));
      assert.equal(lease2, lease, '读中断后仍复用原租约');
      assert.equal(state.calls.filter(x => x === 'open').length, 1);
      await sessions.release('task-1');
      assert.equal(state.released, 1);
    }
    await flush();
  });
});

test('S4-15 Ubuntu 临时盘不足：32 槽 / 64MB 限额拒绝，丢弃后可复用，计时器 unref', async () => {
  await runFault(15, 'Ubuntu 临时盘不足', 100, async i => {
    const s = staging();
    const ids = [];
    for (let k = 0; k < 32; k++) ids.push(s.command('task-a', { action: 'start', name: 'f' + k + '.txt', size: 1024 }).id);
    assert.throws(() => s.command('task-a', { action: 'start', name: 'overflow.txt', size: 1 }), /input_budget/);
    s.command('task-a', { action: 'discard', id: ids[0] });
    const { id: reused } = s.command('task-a', { action: 'start', name: 'reused.txt', size: 1 });
    assert.ok(reused);

    const big = staging();
    big.command('task-b', { action: 'start', name: 'big.bin', size: 64 * 1024 * 1024 });
    assert.throws(() => big.command('task-b', { action: 'start', name: 'more.bin', size: 1 }), /input_budget/);
    assert.throws(() => staging().command('task-c', { action: 'start', name: 'huge.bin', size: 64 * 1024 * 1024 + 1 }), /input_budget/);

    const small = staging();
    const { id: sid } = small.command('task-d', { action: 'start', name: 'a.txt', size: 4 });
    const block = Buffer.alloc(384 * 1024, 97);
    assert.throws(() => small.command('task-d', { action: 'chunk', id: sid, offset: 0, data: block.toString('base64') }), /input_budget/);
    assert.equal(small.command('task-d', { action: 'chunk', id: sid, offset: 0, data: Buffer.from('abcd').toString('base64') }).received, 4);
    assert.equal(small.item('task-d', sid).size, 4);
    small.drop('task-d');
    assert.throws(() => small.item('task-d', sid), /input_budget/);
    assert.equal(countTimeouts(), 0, 'staging 定时器为 unref');
  });
});
