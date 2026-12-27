// SPDX-License-Identifier: AGPL-3.0-only
// R3 浏览器状态机与搜索路由：真实 bunny-browser.browserPolicy/browserQuestion/
// browserResult/browserArgs。仅使用本地替身，不连接网络或手机。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserPolicy, browserQuestion, browserResult, browserArgs, browserFailure,
  textBrowserTool, browserTool, MAIN_BROWSER } from '../../../../tooling/android-node-probe/bunny-browser.mjs';

const navigate = url => ({ action: 'navigate', input: { url } });

test('R3 independent runs do not inherit grants or revocations',()=>{
  const first=browserPolicy(), second=browserPolicy();
  first.block();
  assert.equal(first.allowed(),false);
  assert.equal(second.allowed(),true);
  assert.equal(second.inherit,undefined);
});

test('R3 disabled native switch stays disabled',async()=>{
  const disabled={browser:false,browserVision:false};
  assert.deepEqual(await browserPolicy().status(async()=>disabled),disabled);
});

test('R3 blocked run does not even probe',async()=>{
  const gate=browserPolicy();
  gate.block();
  assert.equal((await gate.status(()=>assert.fail())).browser,false);
});

test('R3 revocation during a probe also disables vision',async()=>{
  const gate=browserPolicy();
  const result=await gate.status(async()=>{
    gate.block();
    return {browser:true,browserVision:true};
  });
  assert.deepEqual(result,{browser:false,browserVision:false});
});

test('R3 browser question canonicalization and action validation stay closed', () => {
  assert.equal(typeof browserQuestion(navigate('https://example.com/')), 'string');
  assert.equal(browserQuestion(navigate('http://example.com/')), null);
  assert.equal(browserQuestion(navigate('https://example.com/?token=abc')), null);
  assert.equal(browserQuestion(navigate('https://localhost/')), null);
  assert.equal(browserQuestion({ action: 'close_tab' }), '', 'closing needs no approval');
  assert.equal(browserQuestion({ action: 'close_tab', input: {} }), '');
  assert.equal(browserQuestion({ action: 'locate', input: { vision: 'p / m' } }).includes('图标定位'), true);
  assert.equal(browserQuestion({ action: 'flow', input: { steps: [{ op: 'scroll', target: 'down' }, { op: 'inspect' }] } }), '');
  assert.equal(browserQuestion({ action: 'flow', input: { steps: [{ op: 'click' }] } }), null);
  assert.deepEqual(browserArgs({ action: 'navigate', url: 'example.com/a' }), { action: 'navigate', input: { url: 'https://example.com/a' } });
  assert.equal(browserFailure({ action: 'bogus' }).error, 'invalid_browser_action');
  assert.equal(textBrowserTool.parameters.properties.action.enum.includes('locate'), false);
  assert.equal(browserTool.parameters.properties.action.enum.includes('close_tab'), true);
});

test('R3 browserResult blocks disabled browser, missing lease and maps stream failures', async () => {
  const events = [];
  const frames = {};
  const run = {
    role: 'task',
    model: { providerId: 'p', modelId: 'm', inputs: ['text'] },
    source: { kind: 'task', sessionId: 'task-1' },
    browserAllowed: () => false,
    browser: true,
    browserLease: 'lease-1',
    onBrowserClosed: () => events.push('closed'),
    onBrowserCommand: () => events.push('command'),
  };
  const disabled = await browserResult(run, {}, undefined, navigate('https://example.com/'), 'perm_1', frames);
  assert.deepEqual(JSON.parse(disabled), { ok: false, error: 'browser_disabled' });
  // close_tab bypasses the route gate but still requires a lease.
  const noLease = await browserResult({ ...run, browserLease: undefined }, {}, undefined, { action: 'close_tab' }, undefined, frames);
  assert.deepEqual(JSON.parse(noLease), { ok: false, error: 'no_browser_lease' });
  const client = { async stream({ onEvent }) { onEvent({ web: { browser: true, ok: true } }); } };
  const closed = await browserResult(run, client, undefined, { action: 'close_tab' }, undefined, frames);
  assert.equal(JSON.parse(closed).untrusted, true);
  assert.equal(events.includes('closed'), true);
  const failing = { async stream() { throw Error('network'); } };
  const failed = await browserResult({ ...run, browserAllowed: () => true }, failing, undefined, navigate('https://example.com/'), 'perm_1', frames);
  assert.deepEqual(JSON.parse(failed), { ok: false, error: 'browser_unavailable' });
  const ownerless = await browserResult({ ...run, role: 'assistant', browserAllowed: () => true, source: { kind: 'main', sessionId: 'main-1' } },
    client, undefined, navigate('https://example.com/'), 'perm_1', frames);
  assert.deepEqual(JSON.parse(ownerless), { ok: false, error: 'invalid_browser_action' });
  const taskOwned = await browserResult({ ...run, browserAllowed: () => true }, client, undefined,
    navigate('https://example.com/'), 'perm_1', frames);
  assert.equal(JSON.parse(taskOwned).ok, true);
});
