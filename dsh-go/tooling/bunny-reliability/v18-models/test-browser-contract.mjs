// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  browserTool, textBrowserTool, browserArgs, browserQuestion, browserResult,
  browserStatus, browserOwner, browserPolicy, MAIN_BROWSER,
} from '../../android-node-probe/bunny-browser.mjs';
import {browserReuse} from '../../android-node-probe/bunny-browser-sessions.mjs';

const model = {
  providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', apiFormat: 'anthropic-messages',
  inputs: ['text', 'image'],
};

test('BROWSER-01 question matrix: read-only actions need no approval, mutating actions always ask', () => {
  const empty = [
    {action: 'inspect'}, {action: 'close_tab'}, {action: 'close'},
    {action: 'scroll', input: {direction: 'down'}}, {action: 'wait', input: {kind: 'timeout', timeout: 100}},
    {action: 'query', input: {kind: 'text'}}, {action: 'query', input: {kind: 'rows'}},
    {action: 'flow', input: {steps: [{op: 'inspect'}, {op: 'scroll', target: 'down'}, {op: 'expect', target: 'OK'}]}},
    {action: 'navigate', input: {url: 'https://example.com/path'}},
  ];
  assert.equal(browserQuestion(empty[0]), '');
  assert.equal(browserQuestion(empty[1]), '');
  assert.equal(browserQuestion(empty[2]), '');
  assert.equal(browserQuestion(empty[3]), '');
  assert.equal(browserQuestion(empty[4]), '');
  assert.equal(browserQuestion(empty[5]), '');
  assert.equal(browserQuestion(empty[6]), '');
  assert.equal(browserQuestion(empty[7]), '');
  const nav = browserQuestion(empty[8]);
  assert.ok(typeof nav === 'string' && nav.startsWith('Browser · https://example.com/path'));
  const mutating = [
    {action: 'click', input: {ref: 'e1_2'}},
    {action: 'fill', input: {ref: 'e1_2', text: 'search terms'}},
    {action: 'select', input: {ref: 'e1_2', values: ['Option A']}},
    {action: 'play', input: {ref: 'e1_2'}},
    {action: 'pause', input: {ref: 'e1_2'}},
    {action: 'back'}, {action: 'forward'}, {action: 'reload'},
    {action: 'locate', input: {vision: 'p / m'}},
    {action: 'navigate', input: {url: 'https://example.com/public'}},
  ];
  for (const params of mutating) {
    const q = browserQuestion(params);
    assert.ok(typeof q === 'string' && q.length > 0, JSON.stringify(params));
  }
  // Invalid/unsafe inputs are rejected (null), never downgraded to a read.
  const invalid = [
    {action: 'inspect', extra: 1},
    {action: 'navigate', input: {url: 'http://example.com/'}},
    {action: 'navigate', input: {url: 'https://example.com/?token=secret'}},
    {action: 'navigate', input: {url: 'https://user:pass@example.com/'}},
    {action: 'click', input: {ref: 'bad'}},
    {action: 'fill', input: {ref: 'e1_2', text: 'my password'}},
    {action: 'flow', input: {steps: [{op: 'wait', target: '登录'}]}},
    {action: 'flow', input: {steps: Array.from({length: 7}, () => ({op: 'inspect'}))}},
    {action: 'wait', input: {kind: 'timeout', timeout: 3001}},
    {action: 'locate', input: {vision: 'no-slash'}},
    {action: 'select', input: {ref: 'e1_2', values: ['one', 'two']}},
    {action: 'close_tab', input: {x: 1}},
  ];
  for (const params of invalid) assert.equal(browserQuestion(params), null, JSON.stringify(params));
  // text-only catalog removes locate from the exposed schema.
  assert.ok(browserTool.parameters.properties.action.enum.includes('locate'));
  assert.equal(textBrowserTool.parameters.properties.action.enum.includes('locate'), false);
  assert.deepEqual(browserArgs({action: 'navigate', url: 'example.com/x'}), {action: 'navigate', input: {url: 'https://example.com/x'}});
  assert.deepEqual(browserArgs({action: 'close'}), {action: 'close_tab'});
});

function makeRun(over = {}) {
  const calls = {command: 0, closed: 0};
  const run = {
    role: 'assistant',
    source: {kind: 'main', sessionId: MAX_SESSION, runId: 'run-1'},
    mainBrowser: true,
    model,
    browserAllowed: () => true,
    onBrowserCommand() { calls.command++; },
    onBrowserClosed() { calls.closed++; },
    ...over,
  };
  return {run, calls};
}
const MAX_SESSION = 'main';

test('BROWSER-02 real wiring: owner/approval/scope gates and web command dispatch', async () => {
  // Owner rules: main chat needs mainBrowser; task session gets its own owner; recovery has none.
  assert.equal(browserOwner({source: {kind: 'main', sessionId: 'main'}, mainBrowser: true, role: 'assistant'}), MAIN_BROWSER);
  assert.equal(browserOwner({source: {kind: 'main', sessionId: 'main'}, mainBrowser: false, role: 'assistant'}), null);
  assert.equal(browserOwner({source: {kind: 'task', sessionId: 'task-1'}, role: 'task'}), 'task-1');
  assert.equal(browserOwner({source: {kind: 'task', sessionId: 'task-1'}, role: 'task', recovery: true}), null);
  // Inspect (no approval) reaches native web command with the run's exact model.
  {
    const {run, calls} = makeRun();
    const seen = [];
    const client = {async stream(args) {
      seen.push(args);
      args.onEvent({web: {browser: true, ok: true, screen: ['fixture']}});
    }};
    const result = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'inspect'}, undefined, {}));
    assert.equal(result.ok, true);
    assert.equal(result.untrusted, true);
    assert.equal(calls.command, 1);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].providerId, model.providerId);
    assert.equal(seen[0].modelId, model.modelId);
    assert.equal(seen[0].web.browser, 'inspect');
    assert.equal(seen[0].web.session, MAIN_BROWSER);
    assert.equal(Object.hasOwn(seen[0].web, 'approval'), false);
    assert.equal(Object.hasOwn(seen[0].web, 'scope'), false);
  }
  // Mutating action without approval or reusable scope never reaches native.
  {
    const {run, calls} = makeRun();
    const seen = [];
    const client = {async stream(args) { seen.push(args); args.onEvent({web: {browser: true, ok: true}}); }};
    const blocked = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'click', input: {ref: 'e1_2'}}, undefined, {}));
    assert.deepEqual(blocked, {ok: false, error: 'invalid_browser_action'});
    assert.equal(seen.length, 0);
    assert.equal(calls.command, 0);
    // Explicit per-action approval is forwarded with exact value.
    const approved = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'click', input: {ref: 'e1_2'}}, 'perm_fixture123', {}));
    assert.equal(approved.ok, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].web.approval, 'perm_fixture123');
    assert.equal(seen[0].web.browser, 'click');
    // Same-site reusable scope is forwarded when mode/binding match.
    run.browserLease = 'lease-1';
    run.browserRealm = 'realm-1';
    run.browserScope = {id: 'perm_scope1234', site: 'example.com', owner: MAIN_BROWSER,
      token: 'lease-1', realm: 'realm-1', mode: 'default'};
    assert.equal(browserReuse(run, MAIN_BROWSER, {action: 'click', input: {ref: 'e1_2'}}), 'perm_scope1234');
    const reused = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'click', input: {ref: 'e1_2'}}, undefined, {}));
    assert.equal(reused.ok, true);
    assert.equal(seen.at(-1).web.scope, 'perm_scope1234');
    assert.equal(Object.hasOwn(seen.at(-1).web, 'approval'), false);
    // Cross-site navigation does not reuse the scope.
    assert.equal(browserReuse(run, MAIN_BROWSER, {action: 'navigate', input: {url: 'https://other.example/'}}), undefined);
  }
  // browserAllowed=false fails closed; close_tab requires an existing lease.
  {
    const {run} = makeRun({browserAllowed: () => false});
    const seen = [];
    const client = {async stream(args) { seen.push(args); }};
    const disabled = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'inspect'}, undefined, {}));
    assert.deepEqual(disabled, {ok: false, error: 'browser_disabled'});
    assert.equal(seen.length, 0);
    const noLease = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'close_tab'}, undefined, {}));
    assert.deepEqual(noLease, {ok: false, error: 'no_browser_lease'});
  }
  // locate requires vision capability and exact model vision target.
  {
    const {run} = makeRun({browserVision: true});
    const seen = [];
    const client = {async stream(args) { seen.push(args); args.onEvent({web: {browser: true, ok: true, browserFrame: '01234567-89ab-cdef-0123-456789abcdef'}}); }};
    const bad = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'locate', input: {vision: 'other / model'}}, 'perm_abc12345', {}));
    assert.equal(bad.error, 'vision_unavailable');
    const frames = {};
    const ok = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'locate', input: {vision: model.providerId + ' / ' + model.modelId}}, 'perm_abc12345', frames));
    assert.equal(ok.ok, true);
    assert.equal(ok.iconOrder, 'left_to_right');
    assert.equal(frames.browser, '01234567-89ab-cdef-0123-456789abcdef');
    assert.equal(seen.at(-1).web.approval, 'perm_abc12345');
    const noImage = makeRun({browserVision: true,
      model: {...model, inputs: ['text']}});
    const noImg = JSON.parse(await browserResult(noImage.run, client, new AbortController().signal,
      {action: 'locate', input: {vision: model.providerId + ' / ' + model.modelId}}, 'perm_abc12345', {}));
    assert.equal(noImg.error, 'vision_unavailable');
    const visionOff = makeRun({browserVision: false});
    const off = JSON.parse(await browserResult(visionOff.run, client, new AbortController().signal,
      {action: 'locate', input: {vision: model.providerId + ' / ' + model.modelId}}, 'perm_abc12345', {}));
    assert.equal(off.error, 'browser_disabled');
  }
  // Missing owner fails closed; malformed or failed native reply becomes browser_unavailable.
  {
    const {run} = makeRun();
    run.source = {kind: 'main', sessionId: 'main'};
    run.mainBrowser = false;
    const client = {async stream(args) { args.onEvent({web: {browser: true, ok: true}}); }};
    const noOwner = JSON.parse(await browserResult(run, client, new AbortController().signal,
      {action: 'inspect'}, undefined, {}));
    assert.equal(noOwner.error, 'invalid_browser_action');
  }
  {
    const {run} = makeRun();
    const bad = {async stream({onEvent}) { onEvent({web: {browser: true, ok: 'yes'}}); }};
    const res = JSON.parse(await browserResult(run, bad, new AbortController().signal,
      {action: 'inspect'}, undefined, {}));
    assert.equal(res.error, 'browser_unavailable');
  }
});

test('BROWSER-03 status/retry/policy mapping and fail-closed capability defaults', async () => {
  // Native returns enabled=true, vision=true -> both capabilities true only with enabled.
  {
    const seen = [];
    const client = {async stream(args) {
      seen.push(args);
      args.onEvent({web: {browser: true, enabled: true, vision: true}});
    }};
    const status = await browserStatus(client, model, new AbortController().signal);
    assert.deepEqual(status, {browser: true, browserVision: true});
    assert.equal(seen[0].providerId, model.providerId);
    assert.equal(seen[0].modelId, model.modelId);
    assert.equal(seen[0].web.browser, 'status');
  }
  {
    // Vision is never reported when enabled is false.
    const client = {async stream({onEvent}) { onEvent({web: {browser: true, enabled: false, vision: true}}); }};
    assert.deepEqual(await browserStatus(client, model, new AbortController().signal), {browser: false, browserVision: false});
  }
  {
    // Scope and lease metadata pass through only for a well-formed account epoch/scope.
    const client = {async stream({onEvent}) { onEvent({web: {browser: true, enabled: true, vision: false,
      accountEpoch: '01234567-89ab-cdef-0123-456789abcdef', manual: true, activeLease: true,
      owned: true, site: 'example.com', scope: 'perm_scope1234'}}); }};
    const status = await browserStatus(client, model, new AbortController().signal);
    assert.deepEqual(status, {browser: true, browserVision: false,
      accountEpoch: '01234567-89ab-cdef-0123-456789abcdef', manual: true, activeLease: true,
      site: 'example.com', scope: 'perm_scope1234'});
  }
  {
    // A malformed scope is not passed to the run.
    const client = {async stream({onEvent}) { onEvent({web: {browser: true, enabled: true, vision: true,
      accountEpoch: '01234567-89ab-cdef-0123-456789abcdef', owned: true, site: 'example.com', scope: 'bad'}}); }};
    const status = await browserStatus(client, model, new AbortController().signal);
    assert.equal(Object.hasOwn(status, 'scope'), false);
    assert.equal(Object.hasOwn(status, 'site'), false);
  }
  {
    // Transient failure retries once; persistent failure maps to disabled.
    let attempts = 0;
    const client = {async stream({onEvent}) {
      attempts++;
      if (attempts === 1) throw Error('transient');
      onEvent({web: {browser: true, enabled: true, vision: false}});
    }};
    assert.deepEqual(await browserStatus(client, model, new AbortController().signal), {browser: true, browserVision: false});
    assert.equal(attempts, 2);
    const down = {async stream() { throw Error('down'); }};
    assert.deepEqual(await browserStatus(down, model, new AbortController().signal), {browser: false, browserVision: false});
  }
  {
    // Policy block is sticky within a run and avoids probing after block.
    let probes = 0;
    const gate = browserPolicy();
    gate.block();
    const result = await gate.status(async () => { probes++; return {browser: false, browserVision: false}; });
    assert.deepEqual(result, {browser: false, browserVision: false});
    assert.equal(probes, 0);
    assert.equal(gate.allowed(), false);
  }
  {
    // Policy block during an in-flight probe discards the probe's positive result.
    const gate = browserPolicy();
    const result = await gate.status(async () => {
      gate.block();
      return {browser: true, browserVision: true};
    });
    assert.deepEqual(result, {browser: false, browserVision: false});
  }
});
