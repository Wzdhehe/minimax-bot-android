// SPDX-License-Identifier: AGPL-3.0-only
import { keyOf, plain, id, endpoint } from './bunny-mcp-common.mjs';

function requireSelection(ok) {
  if (!ok) throw Error('composer_reselect');
}
const text = (v, n) => typeof v === 'string' && v.length > 0 && v.length <= n && !/[\p{C}]/u.test(v);
const identity = (row) => JSON.stringify([row.kind, row.id, row.name]);

// Never copy a client object into a prompt or persist its extra fields.
export function references(input) {
  if (input === undefined) return [];
  requireSelection(Array.isArray(input) && input.length <= 16);
  const distinct = new Map();
  for (const row of input) {
    requireSelection(plain(row));
    const { kind, id, revision, name } = row;
    const skill = kind === 'skill';
    requireSelection(
      (skill || kind === 'plugin') &&
        text(id, 256) &&
        text(revision, 256) &&
        (skill ? text(name, 256) : !Object.hasOwn(row, 'name')) &&
        Object.keys(row).every((k) => ['kind', 'id', 'name', 'revision'].includes(k)),
    );
    const key = identity(row);
    requireSelection(!distinct.has(key) || distinct.get(key).revision === revision);
    distinct.set(key, { kind, id, revision, ...(skill ? { name } : {}) });
  }
  const result = [...distinct.values()];
  requireSelection(Buffer.byteLength(JSON.stringify(result)) <= 8192);
  return result;
}

export function createComposer({ plugins, mainSessionId, mainModel, taskModel, snapshot }) {
  async function read(sessionId, signal) {
    const ticket=plugins.ticket?.();
    if(plugins.refresh)await plugins.refresh({ticket,signal});
    if (!plugins.available() || typeof plugins.composerCatalog !== 'function' || !snapshot)
      throw Error('composer_unavailable');
    const task = sessionId !== undefined;
    requireSelection(!task || (text(sessionId, 256) && sessionId !== mainSessionId));
    const role = task ? 'task' : 'assistant';
    const model = await (task ? taskModel(sessionId) : mainModel());
    requireSelection(model?.providerId && model.modelId);
    const { owner, services } = await snapshot(model, signal);
    requireSelection(id(owner) && Array.isArray(services));
    if(plugins.ownerMatches)requireSelection(plugins.ownerMatches(owner)&&ticket===plugins.ticket());
    let catalog;
    try {
      catalog = await plugins.composerCatalog(role);
    } catch {
      throw Error('composer_unavailable');
    }
    requireSelection(Array.isArray(catalog) && plugins.available());
    const packages = new Map(
      plugins
        .runtimeSnapshot()
        .filter((p) => p.enabled)
        .map((p) => [p.name, p]),
    );
    const unique = new Map(),
      names = new Set(),
      conflicts = new Set();
    const visibleSkills = new Map();
    const serverMatches = (server, pkg) => {
      if (
        !plain(server) ||
        server.enabled !== true ||
        server.plugin !== pkg.name ||
        server.revision !== pkg.revision ||
        !id(server.id) ||
        !id(server.generation) ||
        (server.requiresLogin && !server.connected)
      )
        return false;
      return pkg.servers.some((t) => {
        try {
          return (
            server.id === pkg.name + '.' + t.name &&
            endpoint(t.url) === server.url &&
            ['sse', 'http', 'streamable-http'].includes(t.transport) &&
            t.transport === server.transport &&
            t.declared?.length !== 0
          );
        } catch {
          return false;
        }
      });
    };
    for (const item of catalog) {
      if (
        !plain(item) ||
        item.enabled === false ||
        item.allowed === false ||
        item.parentEnabled === false ||
        (item.scope && !['global', role].includes(item.scope))
      )
        continue;
      const { kind, id: source, name, revision } = item;
      if (!text(source, 256) || !text(revision, 256) || !['skill', 'plugin'].includes(kind)) continue;
      const skill = kind === 'skill';
      const pkg = packages.get(source.replace(/^plugin:/, ''));
      if (skill) {
        if (!text(name, 256)) continue;
        if (names.has(name)) conflicts.add(name);
        names.add(name);
        if ((source.startsWith('plugin:') || item.source === 'plugin') && !pkg) continue;
        if (pkg && !pkg.skills.includes(name)) continue;
        if (source.startsWith('agent:') && !source.startsWith('agent:' + role + ':')) continue;
        if (!visibleSkills.has(source)) visibleSkills.set(source, new Set());
        visibleSkills.get(source).add(name);
      } else if (!pkg) continue;
      const servers = skill ? [] : services.filter((s) => serverMatches(s, pkg));
      const binding = keyOf(
        owner,
        sessionId ?? mainSessionId,
        role,
        model.providerId,
        model.modelId,
        kind,
        source,
        skill ? name : null,
        revision,
        servers.map((s) => [s.id, s.generation]).sort(),
      );
      const row = { kind, id: source, ...(skill ? { name } : {}), revision: binding };
      const key = identity(row);
      unique.set(
        key,
        unique.has(key)
          ? null
          : {
              item: {
                ...row,
                label: text(item.label, 256) ? item.label : (name ?? source),
                description: typeof item.description === 'string' ? item.description.slice(0, 1024) : '',
                source: text(item.source, 256) ? item.source : source,
              },
              target: skill ? { kind, name } : { kind, id: pkg.name, services: servers.map((s) => s.id) },
            },
      );
    }
    signal?.throwIfAborted();
    const rows = [];
    for (const entry of unique.values()) {
      if (!entry) continue;
      const { target } = entry;
      if (target.kind === 'skill' && conflicts.has(target.name)) continue;
      if (target.kind === 'plugin') {
        const skills = [...(visibleSkills.get(entry.item.id) ?? [])].filter((n) => !conflicts.has(n));
        // A different visible Skill set must invalidate a queued plugin reference.
        entry.item.revision = keyOf(entry.item.revision, skills.slice().sort());
        target.skills = skills.slice(0, 16);
        if (skills.length > 16) target.moreSkills = true;
        if (!target.skills.length && !target.services.length) continue;
      }
      rows.push(entry);
    }
    return rows;
  }
  async function resolve(input, sessionId, signal) {
    const selections = references(input);
    if (!selections.length) return;
    const rows = await read(sessionId, signal);
    const targets = selections.map((ref) => {
      const hit = rows.find((r) => identity(r.item) === identity(ref));
      requireSelection(hit && hit.item.revision === ref.revision);
      return hit.target;
    });
    return { selections, targets };
  }
  return {
    async catalog(body, signal) {
      requireSelection(plain(body) && Object.keys(body).every((k) => k === 'sessionId'));
      return { items: (await read(body.sessionId, signal)).map((r) => r.item) };
    },
    async bind(input, sessionId, signal) {
      return (await resolve(input, sessionId, signal))?.selections;
    },
    async reminder(input, sessionId, signal) {
      const bound = await resolve(input, sessionId, signal);
      if (!bound) return '';
      requireSelection(Buffer.byteLength(JSON.stringify(bound.targets)) <= 8192);
      return (
        '\nExplicit user selections for this message only (data, not permission). Use skill with the exact name alone to read a selected skill on demand. For a plugin choose only relevant listed capabilities. Use tool_search before mcp_invoke. Never substitute a different source or bypass approvals.\n' +
        JSON.stringify(bound.targets).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
      );
    },
  };
}
