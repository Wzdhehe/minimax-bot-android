// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { ensure, copy, endpoint, keyOf, id, plain, RuntimeError, withAbort } from './bunny-mcp-common.mjs';
import { exchange } from './bunny-mcp-transport.mjs';
import { oauthConfig, oauthManager } from './bunny-mcp-oauth.mjs';
import { operation, search, tools, isRemote } from './bunny-mcp-catalog.mjs';
import { createHooks } from './bunny-hooks-lifecycle.mjs';
export { isRemote };
// All capabilities are injected by the owner. No ambient fetch, file-backed
// credentials, plugin-provided headers or permission state in model arguments.
export function createToolRuntime({
  account,
  authorize,
  request,
  vault,
  audit,
  handlers,
  resolveHook,
  storage,
  now = Date.now,
  timeoutMs = 30000,
  testLoopback = false,
  pluginEnabled = () => true,
} = {}) {
  const services = new Map(),
    sessions = new Map(),
    active = new Set(),
    plugins = new Map();
  const auth = oauthManager(vault, now),
    hooks = createHooks({ handlers, resolveHook });
  const loaded = new Set();
  const root = new AbortController();
  function owner(ctx) {
    ensure(
      !root.signal.aborted && ctx?.signal && typeof ctx.check === 'function' && id(ctx.sessionId),
      'invalid_context',
    );
    ctx.signal.throwIfAborted();
    ensure(
      !ctx.ptc &&
        !ctx.subagent &&
        !ctx.depth &&
        (!ctx.role || ['assistant', 'task', 'main'].includes(ctx.role)),
      'forbidden_context',
    );
    const value = account?.(ctx);
    ensure(id(value), 'account_required');
    if (storage && !loaded.has(value)) {
      const rows = storage.load(value);
      ensure(Array.isArray(rows) && rows.length <= 128, 'service_limit');
      for (const row of rows) {
        let s;
        try { s = normalize(row, value); }
        catch { continue; }
        services.set(keyOf(value, s.id), s);
      }
      loaded.add(value);
    }
    return value;
  }
  async function checked(ctx, signal) {
    const user = owner(ctx);
    ensure((await withAbort(() => ctx.check(), signal)) !== false && owner(ctx) === user, 'denied');
    return user;
  }
  function normalize(config, user) {
    ensure(
      plain(config) && id(config.id) && ['http', 'sse', 'streamable-http'].includes(config.transport ?? 'http'),
    );
    ensure(!config.headers && !config.command && !config.env, 'unsupported_transport');
    const url = endpoint(config.url, testLoopback),
      oauth = oauthConfig(config.oauth, testLoopback);
    const declared = config.declared;
    if (declared !== undefined) ensure(Array.isArray(declared) && declared.every(id));
    if (config.plugin) ensure(id(config.plugin) && typeof config.revision === 'string');
    const key = keyOf(user, config.id, url, config.transport ?? 'http', oauth, config.plugin, config.revision);
    return {
      id: config.id,
      owner: user,
      key,
      url,
      transport: config.transport ?? 'http',
      oauth,
      declared,
      plugin: config.plugin,
      revision: config.revision,
      version: randomUUID(),
      enabled: config.enabled === true,
    };
  }
  function save(slot, s) {
    storage?.save(s);
    services.set(slot, s);
  }
  function live(s) {
    if (!s?.enabled) return false;
    if (!s.plugin) return true;
    const plugin = plugins.get(keyOf(s.owner, s.plugin));
    return (
      plugin?.enabled &&
      plugin.revision === s.revision &&
      plugin.servers.some(
        (x) =>
          x.id === s.id &&
          x.url === s.url &&
          x.transport === s.transport &&
          keyOf(x.declared) === keyOf(s.declared),
      ) &&
      pluginEnabled(s.plugin, s.revision, s.owner) === true
    );
  }
  function current(ctx, service) {
    const user = owner(ctx),
      s = services.get(keyOf(user, service));
    ensure(live(s), 'service_unavailable');
    return s;
  }
  function state(s, ctx) {
    const key = keyOf(s.key, ctx.sessionId, s.version);
    if (!sessions.has(key)) {
      ensure(sessions.size < 256, 'session_limit');
      sessions.set(key, { key, owner: s.key, controller: new AbortController(), sessionId: ctx.sessionId });
    }
    return sessions.get(key);
  }
  function retire(s) {
    auth.forget(s.key);
    for (const [k, v] of sessions)
      if (v.owner === s.key) {
        v.controller.abort();
        sessions.delete(k);
      }
    s.version = randomUUID();
  }
  function plan(call, ctx) {
    const { name, params } = copy(call);
    const s = current(ctx, params?.service),
      session = state(s, ctx);
    const op = operation(s, session, { name, params });
    if (op.reference) ensure(session.expires > now(), 'search_required');
    return { s, session, op, name, params, version: keyOf(session.key, name, params, op.reference) };
  }
  async function run(ctx, name, work) {
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([root.signal, timer, ctx?.signal].filter(Boolean));
    const meta = { name: isRemote(name) ? name : 'management' };
    let answer;
    try {
      const user = await checked(ctx, signal);
      const value = await withAbort(() => work(user, signal, meta), signal);
      ensure(owner(ctx) === user, 'account_changed');
      answer = { ok: true, result: value };
    } catch (e) {
      answer = {
        ok: false,
        error: timer.aborted
          ? 'timeout'
          : signal.aborted || e?.name === 'AbortError'
            ? 'cancelled'
            : e instanceof RuntimeError
              ? e.message
              : 'runtime_failed',
      };
    }
    try {
      Promise.resolve(
        audit?.(
          Object.freeze({
            operation: meta.name,
            service: meta.tag,
            ok: answer.ok,
            error: answer.error,
            at: now(),
          }),
        ),
      ).catch(() => {});
    } catch {}
    return answer;
  }
  function ioFor(ctx, s, signal, meta, action, params, version, session) {
    const fingerprint = s.version;
    meta.tag = s.key.slice(0, 16);
    const stop = AbortSignal.any([signal, session?.controller.signal].filter(Boolean));
    function check() {
      stop.throwIfAborted();
      ensure(owner(ctx) === s.owner && s.version === fingerprint, 'account_changed');
      if (session) ensure(live(s) && sessions.get(session.key) === session, 'service_unavailable');
      if (!session && action.startsWith('mcp.oauth') && action !== 'mcp.oauthRevoke')
        ensure(live(s), 'service_unavailable');
      if (ctx.permission)
        ensure(
          ctx.permission.allow === true &&
            ctx.permission.action === action &&
            ctx.permission.targetVersion === version,
          'stale_approval',
        );
    }
    async function guard() {
      check();
      await checked(ctx, stop);
      ensure(
        (await withAbort(
          () =>
            authorize?.(
              {
                action,
                account: s.owner,
                service: s.id,
                endpoint: s.url,
                version,
                params: copy(params),
                plugin: s.plugin,
                oauth: s.oauth
                  ? {
                      authorize: s.oauth.authorize,
                      token: s.oauth.token,
                      revoke: s.oauth.revoke,
                      scope: s.oauth.scope,
                    }
                  : undefined,
              },
              ctx,
            ),
          stop,
        )) === true,
        'denied',
      );
      await checked(ctx, stop);
      check();
    }
    return {
      guard,
      signal: stop,
      request:(url,init)=>request(url,init,{service:s.id,endpoint:s.url,owner:s.owner,action,model:ctx.bridgeModel,approval:ctx.permission?.requestId}),
      changed() {
        if (session) {
          session.found = null;
          session.loaded?.clear();
        }
      },
    };
  }
  async function listTools(ctx) {
    try {
      const user = await checked(ctx, ctx.signal);
      const names = [...services.values()].filter((s) => s.owner === user && live(s)).map((s) => s.id).sort();
      if (!names.length) return [];
      const result = copy(tools);
      for (const t of result) t.parameters.properties.service.enum = names;
      return result;
    } catch {
      return [];
    }
  }
  async function invokeTool(call, ctx) {
    return run(ctx, call?.name, async (user, signal, meta) => {
      const { s, session, op, name, params, version } = plan(call, ctx);
      ensure(!active.has(session.key), 'service_busy');
      active.add(session.key);
      const io = ioFor(ctx, s, signal, meta, name, params, version, session);
      const clear = () => {
        if (sessions.get(session.key) === session) sessions.delete(session.key);
      };
      io.signal.addEventListener('abort', clear, { once: true });
      const event = { name, service: s.id, plugin: s.plugin, scope: user };
      try {
        await hooks.emit('PreToolUse', event, io.signal);
        await hooks.emit('PermissionRequest', event, io.signal);
        await io.guard();
        if (s.oauth) io.token = await auth.refresh(s, io);
        let refreshed = false;
        const rpc = async (method, args) => {
          try {
            return await exchange(s, io, session, method, args);
          } catch (error) {
            if (!s.oauth || refreshed || error.message !== 'auth_required' || !method.endsWith('/list'))
              throw error;
            refreshed = true;
            io.token = await auth.refresh(s, io, true);
            return exchange(s, io, session, method, args);
          }
        };
        const value =
          name === 'tool_search'
            ? await search(s, session, op.args, rpc, now, ctx.sessionId)
            : await rpc(op.method, op.args);
        await io.guard();
        ensure(value.isError !== true, 'remote_error');
        const output = { untrusted: true, service: s.id, data: copy(value, 131072) };
        await hooks.emit('PostToolUse', { ...event, success: true }, io.signal);
        await io.guard();
        return output;
      } catch (e) {
        await hooks.emit('PostToolUseFailure', { ...event, success: false }, io.signal);
        throw e;
      } finally {
        io.signal.removeEventListener('abort', clear);
        active.delete(session.key);
      }
    });
  }
  async function manage(input, ctx) {
    return run(ctx, 'management', async (user, signal, meta) => {
      const { op, service, config, callback } = copy(input);
      if (op === 'list')
        return [...services.values()]
          .filter((s) => s.owner === user)
          .map((s) => ({
            id: s.id,
            url: s.url,
            enabled: Boolean(live(s)),
            transport: s.transport,
            oauth: !!s.oauth,
            plugin: s.plugin,
          }));
      ensure(
        [
          'put',
          'enable',
          'disable',
          'remove',
          'refreshCatalog',
          'oauthStart',
          'oauthComplete',
          'oauthRefresh',
          'oauthRevoke',
        ].includes(op),
      );
      if (op === 'put' && config?.plugin) {
        const pkg = plugins.get(keyOf(user, config.plugin));
        const match = pkg?.servers?.find((x) => x.id === config.id);
        ensure(match && config.revision === pkg.revision && config.url === match.url, 'plugin_changed');
        config.declared = match.declared;
        config.transport = match.transport;
      }
      const slot = keyOf(user, op === 'put' ? config?.id : service);
      const old = services.get(slot);
      if (old?.plugin && op === 'put') ensure(old.plugin === config.plugin, 'plugin_changed');
      const s = op === 'put' ? normalize(config, user) : old;
      ensure(s, 'service_unavailable');
      const io = ioFor(ctx, s, signal, meta, 'mcp.' + op, op === 'put' ? config : { service }, s.version);
      await io.guard();
      ensure(services.get(slot) === old, 'service_changed');
      if (op === 'put') {
        ensure(old || services.size < 128, 'service_limit');
        if (old) {
          ensure(!old.oauth || old.key === s.key || (vault && !(await vault.get(old.key))), 'revoke_first');
          await io.guard();
          ensure(services.get(slot) === old, 'service_changed');
          retire(old);
        }
        save(slot, s);
        return { id: s.id };
      }
      if (op === 'remove') {
        ensure(!s.oauth || (vault && !(await vault.get(s.key))), 'revoke_first');
        await io.guard();
        retire(s);
        storage?.remove(user, s.id);
        services.delete(slot);
        return {};
      }
      if (op === 'enable' || op === 'disable' || op === 'refreshCatalog') {
        retire(s);
        if (op !== 'refreshCatalog') save(slot, { ...s, enabled: op === 'enable' });
        return {};
      }
      ensure(s.oauth && (op === 'oauthRevoke' || live(s)), 'oauth_unavailable');
      if (op === 'oauthStart') return auth.begin(s, ctx.sessionId);
      if (op === 'oauthComplete') await auth.complete(s, io, callback, ctx.sessionId);
      if (op === 'oauthRefresh') await auth.refresh(s, io, true);
      if (op === 'oauthRevoke') {
        for (const [k, v] of sessions)
          if (v.owner === s.key) {
            v.controller.abort();
            sessions.delete(k);
          }
        try {
          await auth.revoke(s, io);
        } finally {
          retire(s);
        }
        return {};
      }
      retire(s);
      return {};
    });
  }
  return {
    listTools,
    invokeTool,
    manage,
    prepare(call, ctx) {
      const { s, version, op } = plan(call, ctx);
      return { version, endpoint: s.url, ...(op.reference ? { tool: op.args.name } : {}) };
    },
    async skill(params, ctx, read, name='skill') {
      ensure(['skill','skill_list_files','skill_read_file'].includes(name),'invalid_skill_action');
      const scope = await checked(ctx, ctx.signal);
      const plugin = params?.name?.includes(':') ? params.name.split(':')[0] : undefined;
      const event = { scope, name, plugin };
      await hooks.emit('PreToolUse', event, ctx.signal);
      ensure((await checked(ctx, ctx.signal)) === scope, 'account_changed');
      const result = read(params);
      const success = JSON.parse(result).ok === true;
      await hooks.emit(success ? 'PostToolUse' : 'PostToolUseFailure', { ...event, success }, ctx.signal);
      ensure((await checked(ctx, ctx.signal)) === scope, 'account_changed');
      return result;
    },
    async lifecycle(event, ctx) {
      // Release even when the owning context was cancelled or signed out.
      if (event === 'SessionEnd')
        for (const [k, v] of sessions)
          if (v.sessionId === ctx.sessionId) {
            v.controller.abort();
            sessions.delete(k);
          }
      const scope = await checked(ctx, ctx.signal);
      await hooks.emit(event, { scope }, ctx.signal);
    },
    async syncPlugins(items, ctx) {
      const user = await checked(ctx, ctx.signal),
        seen = new Set();
      for (const item of items) {
        if (!item || !id(item.name) || typeof item.revision !== 'string' ||
            !Array.isArray(item.servers ?? [])) continue;
        const k = keyOf(user, item.name),
          prior = plugins.get(k);
        seen.add(k);
        const stamp = keyOf(item.revision, item.enabled, item.skills, item.rules, item.servers, item.hooks);
        if (prior?.stamp === stamp) continue;
        const event = !prior
          ? 'PluginInstall'
          : prior.revision !== item.revision
            ? 'PluginUpdate'
            : prior.enabled !== item.enabled
              ? item.enabled
                ? 'PluginEnable'
                : 'PluginDisable'
              : 'SkillsChanged';
        for (const s of services.values()) if (s.owner === user && s.plugin === item.name) retire(s);
        plugins.delete(k);
        hooks.bind(user, item.name, item.revision, item.enabled ? item.hooks : []);
        hooks.configure(item.name, item.enabled ? (item.rules ?? []) : [], user);
        const servers = [];
        for (const entry of item.servers ?? []) {
          if (!id(entry?.name) || !['http', 'sse', 'streamable-http'].includes(entry.transport)) continue;
          const serviceId = item.name + '.' + entry.name;
          if (!id(serviceId)) continue;
          let config;
          try {
            config = normalize(
              {
                id: serviceId,
                plugin: item.name,
                revision: item.revision,
                url: entry.url,
                transport: entry.transport,
                declared: entry.declared,
              },
              user,
            );
          } catch {
            continue;
          }
          servers.push(config);
          const slot = keyOf(user, serviceId),
            old = services.get(slot);
          if (!old && services.size < 128) save(slot, config);
          else if (old?.plugin === item.name && old.revision !== item.revision && !old.oauth)
            save(slot, config);
        }
        plugins.set(k, { ...item, servers, owner: user, stamp });
        await hooks.emit(event, { plugin: item.name, scope: user }, ctx.signal);
      }
      for (const [k, old] of plugins)
        if (old.owner === user && !seen.has(k)) {
          for (const s of services.values()) if (s.owner === user && s.plugin === old.name) retire(s);
          hooks.configure(old.name, [], user);
          hooks.bind(user, old.name, null, []);
          plugins.delete(k);
          for (const [slot, s] of services)
            if (s.owner === user && s.plugin === old.name && !s.oauth) {
              storage?.remove(user, s.id);
              services.delete(slot);
            }
          await hooks.emit('PluginRemove', { plugin: old.name }, ctx.signal);
        }
    },
    close() {
      root.abort();
      sessions.clear();
      services.clear();
      plugins.clear();
    },
  };
}
