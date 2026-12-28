// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: MCP runtime OAuth cancel/expire/deny/401, revision-bound approvals,
// concurrent requests, timeout/cancel/account-switch cleanup and secret-leak checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createToolRuntime } from '../../android-node-probe/bunny-tool-runtime-v2.mjs';

const gate = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setImmediate(r));
const json = (value, status = 200, headers = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
const empty = (status) => new Response(null, { status });
const hang = (g, signal) =>
  Promise.race([
    g.promise,
    new Promise((_, reject) => {
      if (signal?.aborted) return reject(new Error('aborted'));
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }),
  ]);

function mcpFixture({ timeoutMs = 500 } = {}) {
  const state = {
    calls: [],
    mode: {
      list401Once: false,
      call401: false,
      revokeStatus: 200,
      tokenMode: 'ok', // ok | fail401 | invalid_grant
      tokenDelay: null,
      rpcError: false,
      hangList: null,
      onListStart: null,
    },
    sessionSeq: 0,
  };
  const vault = new Map();
  const audit = [];
  let user = 'alice';
  let now = 1_000_000;

  async function request(url, init) {
    const u = String(url);
    if (u === 'https://auth.example/token') {
      const form = Object.fromEntries(new URLSearchParams(init.body));
      state.calls.push({ kind: 'token', form, headers: init.headers });
      if (state.mode.tokenDelay) await state.mode.tokenDelay.promise;
      if (state.mode.tokenMode === 'fail401') return json({ error: 'SECRET-TOKEN-ERROR' }, 401);
      if (state.mode.tokenMode === 'invalid_grant') return json({ error: 'invalid_grant' }, 400);
      const refresh = form.grant_type === 'refresh_token';
      return json({
        access_token: refresh ? 'token-2' : 'token-1',
        refresh_token: refresh ? 'refresh-2' : 'refresh-1',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'read',
      });
    }
    if (u === 'https://auth.example/revoke') {
      state.calls.push({ kind: 'revoke', headers: init.headers, body: init.body });
      return empty(state.mode.revokeStatus);
    }
    const body = JSON.parse(init.body);
    state.calls.push({
      kind: 'rpc', method: body.method, params: body.params, id: body.id,
      headers: init.headers, auth: init.headers?.authorization,
      session: init.headers?.['mcp-session-id'] ?? null,
    });
    if (body.method === 'initialize') {
      const sid = 'sess-' + (++state.sessionSeq);
      return json({
        jsonrpc: '2.0', id: body.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } },
      }, 200, { 'mcp-session-id': sid });
    }
    if (body.method === 'notifications/initialized') return empty(202);
    if (body.method === 'tools/list') {
      if (state.mode.onListStart) {
        const hook = state.mode.onListStart;
        state.mode.onListStart = null;
        hook();
      }
      if (state.mode.hangList) await hang(state.mode.hangList, init.signal);
      if (state.mode.list401Once) {
        state.mode.list401Once = false;
        return empty(401);
      }
      if (state.mode.rpcError) {
        return json({ jsonrpc: '2.0', id: body.id, error: { code: -1, message: 'SECRET-RPC-ERROR' } });
      }
      return json({
        jsonrpc: '2.0', id: body.id,
        result: {
          tools: [{
            name: 'lookup',
            description: 'SECRET-DESCRIPTION',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
          }],
        },
      });
    }
    if (body.method === 'tools/call') {
      if (state.mode.call401) return empty(401);
      if (state.mode.rpcError) {
        return json({ jsonrpc: '2.0', id: body.id, error: { code: -1, message: 'SECRET-RPC-ERROR' } });
      }
      return json({
        jsonrpc: '2.0', id: body.id,
        result: {
          content: [{
            type: 'text',
            text: 'SECRET-RESULT:' + (init.headers?.['mcp-session-id'] ?? '') + ':' +
              JSON.stringify(body.params?.arguments ?? {}),
          }],
        },
      });
    }
    return json({ jsonrpc: '2.0', id: body.id, result: {} });
  }

  const runtime = createToolRuntime({
    account: () => user,
    authorize: () => true,
    request,
    vault,
    audit: (e) => audit.push(e),
    now: () => now,
    timeoutMs,
  });
  const ctx = (sessionId = 'chat', extra = {}) => ({
    sessionId,
    signal: new AbortController().signal,
    check() {},
    ...extra,
  });
  const oauth = {
    clientId: 'public-mobile',
    authorize: 'https://auth.example/authorize',
    token: 'https://auth.example/token',
    revoke: 'https://auth.example/revoke',
    scope: 'read',
    redirectUri: 'org.example.bunny:/callback',
  };
  return {
    state, vault, audit, runtime, oauth,
    setUser: (v) => { user = v; },
    tick: (n) => { now += n; },
    put: (config = {}, c = ctx()) =>
      runtime.manage({ op: 'put', config: { id: 'demo', url: 'https://mcp.example/mcp', enabled: true, ...config } }, c),
    manage: (op, extra = {}, c = ctx()) => runtime.manage({ op, service: 'demo', ...extra }, c),
    invoke: (name, params = {}, c = ctx()) =>
      runtime.invokeTool({ name, params: { service: 'demo', ...params } }, c),
    search: (c = ctx(), query = 'lookup') =>
      runtime.invokeTool({ name: 'tool_search', params: { service: 'demo', query } }, c),
  };
}

test('T05 OAuth cancel, denial, expiry, PKCE single-use callback and token secrecy', async (t) => {
  const f = mcpFixture();
  t.after(() => f.runtime.close());
  assert.equal((await f.put({ oauth: f.oauth })).ok, true);
  const unauthed = await f.search();
  assert.equal(unauthed.ok, false);
  assert.equal(unauthed.error, 'auth_required');
  assert.equal(f.state.calls.length, 0, 'unapproved/unauthed search must not hit the network');

  // User cancels at the authorization endpoint -> denial is terminal.
  const s1 = await f.manage('oauthStart');
  assert.equal(s1.ok, true, JSON.stringify(s1));
  const u1 = new URL(s1.result.authorizationUrl);
  assert.equal(u1.origin + u1.pathname, 'https://auth.example/authorize');
  assert.equal(u1.searchParams.get('response_type'), 'code');
  assert.equal(u1.searchParams.get('client_id'), 'public-mobile');
  assert.equal(u1.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u1.searchParams.get('redirect_uri'), f.oauth.redirectUri);
  assert.equal(u1.searchParams.get('resource'), 'https://mcp.example/mcp');
  const denied = f.oauth.redirectUri + '?state=' + u1.searchParams.get('state') + '&error=access_denied';
  const deniedRes = await f.manage('oauthComplete', { callback: denied });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.error, 'oauth_denied');
  const deniedReplay = await f.manage('oauthComplete', { callback: denied });
  assert.equal(deniedReplay.error, 'oauth_expired');
  assert.equal(f.vault.size, 0);
  assert.equal(f.state.calls.filter((c) => c.kind === 'token').length, 0);

  // Pending authorization expires before the callback.
  const s2 = await f.manage('oauthStart');
  const u2 = new URL(s2.result.authorizationUrl);
  f.tick(300001);
  const late = f.oauth.redirectUri + '?state=' + u2.searchParams.get('state') + '&code=SECRET-CODE';
  const lateRes = await f.manage('oauthComplete', { callback: late });
  assert.equal(lateRes.error, 'oauth_expired');
  assert.equal(f.vault.size, 0);
  assert.equal(f.state.calls.filter((c) => c.kind === 'token').length, 0);

  // Token endpoint failure is surfaced generically and never leaked into audit.
  const sFail = await f.manage('oauthStart');
  const uFail = new URL(sFail.result.authorizationUrl);
  f.state.mode.tokenMode = 'fail401';
  const failRes = await f.manage('oauthComplete', {
    callback: f.oauth.redirectUri + '?state=' + uFail.searchParams.get('state') + '&code=SECRET-CODE',
  });
  assert.equal(failRes.error, 'oauth_failed');
  assert.equal(f.vault.size, 0);
  f.state.mode.tokenMode = 'ok';

  // Valid callback: state is bound, PKCE S256 is verifiable, and callback is single-use.
  const s3 = await f.manage('oauthStart');
  const u3 = new URL(s3.result.authorizationUrl);
  const state3 = u3.searchParams.get('state');
  const valid = f.oauth.redirectUri + '?state=' + state3 + '&code=SECRET-CODE';
  const wrongState = await f.manage('oauthComplete', { callback: valid + '&state=other' });
  assert.equal(wrongState.error, 'oauth_state');
  const tokensBeforeValid = f.state.calls.filter((c) => c.kind === 'token').length;
  const completed = await f.manage('oauthComplete', { callback: valid });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  const tokenCalls = f.state.calls.filter((c) => c.kind === 'token');
  assert.equal(tokenCalls.length, tokensBeforeValid + 1);
  assert.equal(tokenCalls.at(-1).form.grant_type, 'authorization_code');
  const form = tokenCalls.at(-1).form;
  assert.equal(form.grant_type, 'authorization_code');
  assert.equal(form.code, 'SECRET-CODE');
  assert.equal(form.client_id, 'public-mobile');
  assert.equal(form.resource, 'https://mcp.example/mcp');
  assert.equal(
    createHash('sha256').update(form.code_verifier).digest('base64url'),
    u3.searchParams.get('code_challenge'),
  );
  const tokensAfterValid = f.state.calls.filter((c) => c.kind === 'token').length;
  const replay = await f.manage('oauthComplete', { callback: valid });
  assert.equal(replay.error, 'oauth_expired');
  assert.equal(f.state.calls.filter((c) => c.kind === 'token').length, tokensAfterValid);

  const found = await f.search();
  assert.equal(found.ok, true, JSON.stringify(found));
  const listCall = f.state.calls.filter((c) => c.kind === 'rpc' && c.method === 'tools/list').at(-1);
  assert.equal(listCall.auth, 'Bearer token-1');
  assert.match(found.result.data.tools[0].tool_ref, /^[0-9a-f]{64}$/);
  assert.equal(found.result.untrusted, true);

  // Management listing exposes capability flags only - no OAuth metadata or tokens.
  const listed = await f.manage('list');
  assert.equal(listed.ok, true);
  assert.deepEqual(Object.keys(listed.result[0]).sort(), ['enabled', 'id', 'oauth', 'plugin', 'transport', 'url']);
  assert.equal(listed.result[0].oauth, true);
  assert.equal(listed.result[0].enabled, true);
  assert.doesNotMatch(JSON.stringify(listed), /public-mobile|auth\.example|token-1|refresh-1|clientId|redirectUri/);
  const auditText = JSON.stringify(f.audit);
  assert.doesNotMatch(auditText, /token-1|refresh-1|SECRET-CODE|SECRET-TOKEN-ERROR|SECRET-DESCRIPTION|SECRET-RESULT|code_verifier|public-mobile/);
});

test('T05 401 refresh only for discovery; call 401 is not replayed; concurrent refresh busy; invalid grant/revoke clear vault', async (t) => {
  const f = mcpFixture();
  t.after(() => f.runtime.close());
  await f.put({ oauth: f.oauth });
  const start = await f.manage('oauthStart');
  const state = new URL(start.result.authorizationUrl).searchParams.get('state');
  assert.equal((await f.manage('oauthComplete', {
    callback: f.oauth.redirectUri + '?state=' + state + '&code=c1',
  })).ok, true);
  assert.equal((await f.search()).ok, true);

  // 401 on tools/list triggers exactly one forced refresh and one retry with the new token.
  // Expire the cached catalog so discovery actually hits the network.
  f.tick(60001);
  f.state.mode.list401Once = true;
  const refreshed = await f.search();
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
  const tokenCalls = f.state.calls.filter((c) => c.kind === 'token');
  assert.equal(tokenCalls.filter((c) => c.form.grant_type === 'refresh_token').length, 1);
  const lastList = f.state.calls.filter((c) => c.kind === 'rpc' && c.method === 'tools/list').at(-1);
  assert.equal(lastList.auth, 'Bearer token-2');

  // 401 on tools/call returns auth_required without rotating credentials or replaying the call.
  const toolRef = refreshed.result.data.tools[0].tool_ref;
  const tokensBefore = f.state.calls.filter((c) => c.kind === 'token').length;
  f.state.mode.call401 = true;
  const failedCall = await f.invoke('mcp_invoke', { tool_ref: toolRef, arguments: { q: 'SECRET-INPUT' } });
  assert.equal(failedCall.ok, false);
  assert.equal(failedCall.error, 'auth_required');
  assert.equal(f.state.calls.filter((c) => c.kind === 'rpc' && c.method === 'tools/call').length, 1);
  assert.equal(f.state.calls.filter((c) => c.kind === 'token').length, tokensBefore, 'call 401 must not refresh+replay');
  f.state.mode.call401 = false;

  // A normal call works again after the auth failure (transport re-initializes safely).
  const okCall = await f.invoke('mcp_invoke', { tool_ref: toolRef, arguments: { q: 'SECRET-INPUT' } });
  assert.equal(okCall.ok, true, JSON.stringify(okCall));
  assert.equal(okCall.result.untrusted, true);
  assert.match(okCall.result.data.content[0].text, /^SECRET-RESULT:sess-\d+:.*SECRET-INPUT/);

  // Concurrent forced refresh: one owner, second gets oauth_busy, no duplicate token rotation.
  const delay = gate();
  f.state.mode.tokenDelay = delay;
  const p1 = f.manage('oauthRefresh');
  await tick();
  const p2 = await f.manage('oauthRefresh');
  assert.equal(p2.ok, false);
  assert.equal(p2.error, 'oauth_busy');
  delay.resolve();
  const r1 = await p1;
  assert.equal(r1.ok, true, JSON.stringify(r1));
  f.state.mode.tokenDelay = null;
  const refreshCalls = f.state.calls.filter((c) => c.kind === 'token' && c.form.grant_type === 'refresh_token');
  assert.equal(refreshCalls.length, 2, 'initial 401 refresh + single locked manual refresh');

  // invalid_grant during refresh deletes persisted credentials.
  f.state.mode.tokenMode = 'invalid_grant';
  const invalid = await f.manage('oauthRefresh');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'auth_required');
  assert.equal(f.vault.size, 0);
  assert.equal((await f.search()).error, 'auth_required');
  f.state.mode.tokenMode = 'ok';

  // Re-login, then remote revoke failure still clears local credentials and blocks reuse.
  const s2 = await f.manage('oauthStart');
  const state2 = new URL(s2.result.authorizationUrl).searchParams.get('state');
  assert.equal((await f.manage('oauthComplete', {
    callback: f.oauth.redirectUri + '?state=' + state2 + '&code=c2',
  })).ok, true);
  f.state.mode.revokeStatus = 503;
  const revoked = await f.manage('oauthRevoke');
  assert.equal(revoked.ok, false);
  assert.equal(revoked.error, 'remote_revoke_unconfirmed');
  assert.equal(f.vault.size, 0);
  assert.equal((await f.search()).error, 'auth_required');

  const auditText = JSON.stringify(f.audit);
  assert.doesNotMatch(auditText, /token-1|token-2|refresh-1|refresh-2|SECRET-INPUT|SECRET-RESULT|SECRET-DESCRIPTION|c1|c2|code_verifier/);
});

test('T05 concurrent sessions isolated, same-session busy, timeout/cancel/account-switch cleanup, stale approvals rejected', async (t) => {
  const f = mcpFixture();
  t.after(() => f.runtime.close());
  await f.put({});

  // A blocks in tools/list; same-session overlap is busy; another session still works.
  const enteredA = gate();
  f.state.mode.onListStart = () => enteredA.resolve();
  f.state.mode.hangList = gate();
  const ctrlA = new AbortController();
  const aPromise = f.search({ sessionId: 'session-a', signal: ctrlA.signal, check() {} });
  await enteredA.promise;
  const busy = await f.search({ sessionId: 'session-a', signal: new AbortController().signal, check() {} });
  assert.equal(busy.ok, false);
  assert.equal(busy.error, 'service_busy');
  f.state.mode.hangList = null;
  const bFound = await f.search({ sessionId: 'session-b', signal: new AbortController().signal, check() {} });
  assert.equal(bFound.ok, true, JSON.stringify(bFound));
  ctrlA.abort();
  const aCancelled = await aPromise;
  assert.equal(aCancelled.ok, false);
  assert.equal(aCancelled.error, 'cancelled');
  assert.doesNotMatch(JSON.stringify(aCancelled), /SECRET/);
  // Session-a is usable again after cancellation cleanup.
  const againA = await f.search({ sessionId: 'session-a', signal: new AbortController().signal, check() {} });
  assert.equal(againA.ok, true, JSON.stringify(againA));

  // Timeout aborts the request and releases bookkeeping for retry.
  const tf = mcpFixture({ timeoutMs: 50 });
  t.after(() => tf.runtime.close());
  await tf.put({});
  tf.state.mode.hangList = gate();
  const timedOut = await tf.search({ sessionId: 'slow', signal: new AbortController().signal, check() {} });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error, 'timeout');
  tf.state.mode.hangList = null;
  const retried = await tf.search({ sessionId: 'slow', signal: new AbortController().signal, check() {} });
  assert.equal(retried.ok, true, JSON.stringify(retried));

  // Account switch during an in-flight read discards the payload.
  const af = mcpFixture();
  t.after(() => af.runtime.close());
  await af.put({});
  const enteredSwitch = gate();
  const releaseSwitch = gate();
  af.state.mode.onListStart = () => enteredSwitch.resolve();
  af.state.mode.hangList = releaseSwitch;
  const ctrlSwitch = new AbortController();
  const inFlight = af.search({ sessionId: 'account-session', signal: ctrlSwitch.signal, check() {} });
  await enteredSwitch.promise;
  af.setUser('other');
  releaseSwitch.resolve();
  const discarded = await inFlight;
  assert.equal(discarded.ok, false);
  assert.equal(discarded.error, 'account_changed');
  assert.doesNotMatch(JSON.stringify(discarded), /SECRET-RESULT|SECRET-DESCRIPTION/);
  // Other account sees no service from alice and cannot use the old approval.
  assert.deepEqual((await af.manage('list', {}, { sessionId: 'account-session', signal: new AbortController().signal, check() {} })).result, []);
  af.setUser('alice');
  const restored = await af.search({ sessionId: 'account-session', signal: new AbortController().signal, check() {} });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(JSON.stringify(af.audit).includes('SECRET'), false);

  // Approval is bound to action + version; service rotate (disable/enable) invalidates old approval.
  const prepCtx = () => ({ sessionId: 'perm', signal: new AbortController().signal, check() {} });
  const call = { name: 'tool_search', params: { service: 'demo', query: 'lookup' } };
  const prepared = f.runtime.prepare(call, prepCtx());
  assert.equal(prepared.endpoint, 'https://mcp.example/mcp');
  assert.match(prepared.version, /^[0-9a-f]{64}$/);
  const wrongAction = await f.runtime.invokeTool(call, { ...prepCtx(), permission: { allow: true, action: 'mcp_invoke', targetVersion: prepared.version } });
  assert.equal(wrongAction.error, 'stale_approval');
  const wrongVersion = await f.runtime.invokeTool(call, { ...prepCtx(), permission: { allow: true, action: 'tool_search', targetVersion: 'stale' } });
  assert.equal(wrongVersion.error, 'stale_approval');
  const goodApproval = await f.runtime.invokeTool(call, { ...prepCtx(), permission: { allow: true, action: 'tool_search', targetVersion: prepared.version } });
  assert.equal(goodApproval.ok, true, JSON.stringify(goodApproval));
  await f.manage('disable');
  await f.manage('enable');
  const replayed = await f.runtime.invokeTool(call, { ...prepCtx(), permission: { allow: true, action: 'tool_search', targetVersion: prepared.version } });
  assert.equal(replayed.ok, false);
  assert.equal(replayed.error, 'stale_approval');
});
