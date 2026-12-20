// SPDX-License-Identifier: AGPL-3.0-only
import { ensure, id, withAbort } from './bunny-mcp-common.mjs';
const events = new Set([
  'SessionStart',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'PluginInstall',
  'PluginEnable',
  'PluginDisable',
  'PluginUpdate',
  'PluginRemove',
  'SkillsChanged',
]);
// Only trusted host adapters are executable. Packages may add declarative denies,
// never a shell command, permission mode, target rewrite or credential.
export function createHooks({ handlers = [], resolveHook, timeoutMs = 1000 } = {}) {
  const rules = new Map(),
    bound = new Map();
  return {
    bind(scope, plugin, revision, descriptors = []) {
      const key = scope + '|' + plugin;
      bound.delete(key);
      if (!resolveHook) return;
      ensure(Array.isArray(descriptors) && descriptors.length <= 64, 'invalid_hook');
      const list = [];
      for (const { event, order } of descriptors) {
        if (!events.has(event) || !Number.isSafeInteger(order)) continue;
        const handler = resolveHook(Object.freeze({ scope, plugin, revision, event, order }));
        if (typeof handler === 'function') list.push({ event, handler, scope, plugin });
      }
      if (list.length) bound.set(key, list);
    },
    configure(plugin, entries, scope = '') {
      ensure(id(plugin) && Array.isArray(entries) && entries.length <= 64, 'invalid_hook');
      const checked = entries.map((r) => {
        ensure(
          ['PreToolUse', 'PermissionRequest'].includes(r?.event) &&
            r.action === 'deny' &&
            id(r.name) &&
            Object.keys(r).every((k) => ['name', 'event', 'action'].includes(k)),
          'invalid_hook',
        );
        return { ...r };
      });
      const key = scope + '|' + plugin;
      if (checked.length) rules.set(key, checked);
      else rules.delete(key);
    },
    async emit(event, meta, signal) {
      ensure(events.has(event), 'unknown_hook');
      const before = ['PreToolUse', 'PermissionRequest', 'UserPromptSubmit'].includes(event);
      if (
        rules
          .get((meta.scope ?? '') + '|' + meta.plugin)
          ?.some((r) => r.event === event && r.name === meta.name)
      )
        ensure(false, 'hook_denied');
      const safe = Object.freeze({
        event,
        name: meta.name,
        plugin: meta.plugin,
        service: meta.service,
        success: meta.success,
      });
      const local = [...bound.values()]
        .flat()
        .filter(
          (x) => x.event === event && x.scope === meta.scope && (!meta.plugin || x.plugin === meta.plugin),
        );
      for (const handler of [...handlers, ...local.map((x) => x.handler)]) {
        const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        let result;
        try {
          result = await withAbort(() => handler(safe, stop), stop);
        } catch {
          if (before) ensure(false, 'hook_failed');
          continue;
        }
        if (before && result != null)
          ensure(
            result === 'abstain' || result?.decision === 'abstain',
            result?.decision === 'deny' ? 'hook_denied' : 'hook_escalation',
          );
      }
    },
  };
}
