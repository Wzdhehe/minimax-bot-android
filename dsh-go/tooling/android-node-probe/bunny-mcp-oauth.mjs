// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, createHash } from 'node:crypto';
import { ensure, endpoint, send, jsonBody, plain } from './bunny-mcp-common.mjs';
const nonce = () => randomBytes(32).toString('base64url');
const token = (v) => typeof v === 'string' && /^[!-~]{1,8192}$/.test(v);
export function oauthConfig(o, test) {
  if (!o) return null;
  ensure(
    plain(o) && token(o.clientId) && typeof o.redirectUri === 'string' && o.redirectUri.length <= 1024,
    'bad_oauth',
  );
  const redirect = new URL(o.redirectUri);
  ensure(
    !redirect.username &&
      !redirect.password &&
      !redirect.hash &&
      !redirect.search &&
      (redirect.protocol === 'https:' ||
        (test && redirect.protocol === 'http:' && redirect.hostname === '127.0.0.1') ||
        /^[a-z][a-z0-9+.-]*\.[a-z0-9.-]+:$/.test(redirect.protocol)),
    'bad_redirect',
  );
  ensure(!o.scope || (typeof o.scope === 'string' && /^[\x20-\x7e]{1,1024}$/.test(o.scope)), 'bad_scope');
  return {
    clientId: o.clientId,
    redirectUri: o.redirectUri,
    scope: o.scope || '',
    authorize: endpoint(o.authorize, test),
    token: endpoint(o.token, test),
    revoke: endpoint(o.revoke, test),
  };
}
// The host owns persistent storage. No secrets in service config or audit output.
export function oauthManager(vault, now = Date.now) {
  const attempts = new Map(),
    busy = new Set();
  async function locked(key, work) {
    ensure(!busy.has(key), 'oauth_busy');
    busy.add(key);
    try {
      return await work();
    } finally {
      busy.delete(key);
    }
  }
  function begin(s, sessionId) {
    ensure(s.oauth && vault, 'oauth_unavailable');
    const { authorize, clientId, scope, redirectUri } = s.oauth;
    const state = nonce(),
      verifier = nonce(),
      url = new URL(authorize);
    attempts.set(s.key, { state, sessionId, verifier, expires: now() + 300000 });
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      state,
      resource: s.url,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return { authorizationUrl: url.href };
  }
  async function submit(s, io, params, prior) {
    const response = await send(
      s.oauth.token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ ...params, client_id: s.oauth.clientId, resource: s.url }).toString(),
      },
      io,
    );
    if (!response.ok) {
      if (response.status === 400 && prior) {
        const body = await jsonBody(response, io.signal, 32768);
        if (body?.error === 'invalid_grant') {
          await io.guard();
          await vault.delete(s.key);
          ensure(false, 'auth_required');
        }
      } else response.body?.cancel().catch(() => {});
      ensure(false, 'oauth_failed');
    }
    const body = await jsonBody(response, io.signal, 32768);
    ensure(
      token(body?.access_token) &&
        /^bearer$/i.test(body.token_type) &&
        (body.refresh_token === undefined || token(body.refresh_token)),
      'oauth_invalid',
    );
    if (body.scope !== undefined)
      ensure(
        typeof body.scope === 'string' &&
          body.scope.split(' ').every((x) => s.oauth.scope.split(' ').includes(x)),
        'scope_changed',
      );
    const ttl = body.expires_in ?? 3600;
    ensure(Number.isSafeInteger(ttl) && ttl > 0 && ttl <= 31536000, 'oauth_invalid');
    const next = {
      access: body.access_token,
      refresh: body.refresh_token ?? prior?.refresh,
      expires: now() + ttl * 1000,
    };
    await io.guard();
    io.signal.throwIfAborted();
    await vault.set(s.key, next);
    return next;
  }
  async function refresh(s, io, force = false) {
    ensure(s.oauth && vault, 'oauth_unavailable');
    return locked(s.key, async () => {
      const prior = await vault.get(s.key);
      ensure(prior && token(prior.access), 'auth_required');
      if (!force && prior.expires > now() + 15000) return prior.access;
      ensure(token(prior.refresh), 'auth_required');
      return (await submit(s, io, { grant_type: 'refresh_token', refresh_token: prior.refresh }, prior)).access;
    });
  }
  return {
    begin,
    refresh,
    forget: (key) => attempts.delete(key),
    async complete(s, io, callback, sessionId) {
      return locked(s.key, async () => {
        const attempt = attempts.get(s.key);
        ensure(attempt && attempt.sessionId === sessionId && attempt.expires > now(), 'oauth_expired');
        const url = new URL(callback);
        const q = url.searchParams;
        ensure(
          !url.hash &&
            url.href.split('?')[0] === new URL(s.oauth.redirectUri).href &&
            q.getAll('state').length === 1 &&
            q.get('state') === attempt.state,
          'oauth_state',
        );
        attempts.delete(s.key);
        ensure(!q.has('error') && q.getAll('code').length === 1 && token(q.get('code')), 'oauth_denied');
        await submit(s, io, {
          grant_type: 'authorization_code',
          code: q.get('code'),
          code_verifier: attempt.verifier,
          redirect_uri: s.oauth.redirectUri,
        });
      });
    },
    async revoke(s, io) {
      ensure(s.oauth && vault, 'oauth_unavailable');
      return locked(s.key, async () => {
        attempts.delete(s.key);
        const prior = await vault.get(s.key);
        await io.guard();
        io.signal.throwIfAborted();
        await vault.delete(s.key);
        if (!prior) return;
        for (const [name, value] of [
          ['refresh_token', prior.refresh],
          ['access_token', prior.access],
        ]) {
          if (!value) continue;
          const response = await send(
            s.oauth.revoke,
            {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                client_id: s.oauth.clientId,
                token: value,
                token_type_hint: name,
              }).toString(),
            },
            io,
          );
          await response.body?.cancel();
          ensure(response.ok, 'remote_revoke_unconfirmed');
        }
      });
    },
  };
}
