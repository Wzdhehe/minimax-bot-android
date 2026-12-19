// SPDX-License-Identifier: AGPL-3.0-only
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  rename,
  unlink,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { parsePackage, check } from "./archive.mjs";
import {
  SkillRegistry,
  defineRuntimeTool,
  skillsExtension,
  McpNameRegistry,
  configuredMcpNameKey,
} from "./official.generated.mjs";
import { marketplace } from "./market.mjs";
import { discover } from "./remote.mjs";

// One instance per private store, outside the agent workspace. Only the UI calls management.
export async function openPlugins(directory, host = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const names = new McpNameRegistry(path.join(directory, "names.json"));
  names.assignServers(
    (host.configuredServers || []).map((name) => ({
      key: configuredMcpNameKey(name),
      name,
    })),
  );
  const packages = new Map();
  const standalone = new SkillRegistry(
    (host.skillRoots || []).map((rootPath, i) => ({
      id: "standalone-" + i,
      kind: "user",
      rootPath,
      external: true,
    })),
  );
  let standaloneSignal = new AbortController();
  async function refreshSkills() {
    await standalone.refresh();
    standaloneSignal.abort();
    standaloneSignal = new AbortController();
  }
  await refreshSkills();
  const file = (name) => path.join(directory, name + ".installed");
  let closed = false,
    tail = Promise.resolve();
  function serial(fn) {
    const next = tail.then(() => {
      check(!closed, "CLOSED");
      return fn();
    });
    tail = next.catch(() => {});
    return next;
  }
  const record = (pkg, enabled) => ({
    ...pkg,
    enabled,
    abort: new AbortController(),
    connections: new Map(),
  });
  for (const filename of await readdir(directory)) {
    if (filename.startsWith(".read-"))
      await rm(path.join(directory, filename), {
        force: true,
        recursive: true,
      });
    if (!filename.endsWith(".installed")) continue;
    const bytes = await readFile(path.join(directory, filename));
    check(bytes[0] <= 3, "INVALID_STATE");
    const pkg = await parsePackage(bytes.subarray(1), directory);
    check(pkg.info.name + ".installed" === filename);
    packages.set(
      pkg.info.name,
      record({ ...pkg, market: bytes[0] >= 2 }, !!(bytes[0] & 1)),
    );
  }
  async function save(pkg, bytes, enabled) {
    const dest = file(pkg.info.name);
    await writeFile(
      dest + ".tmp",
      Buffer.concat([Buffer.from([+enabled + (pkg.market ? 2 : 0)]), bytes]),
      { mode: 0o600 },
    );
    await rename(dest + ".tmp", dest);
    packages.set(pkg.info.name, record(pkg, enabled));
  }
  function get(name) {
    const pkg = packages.get(name);
    check(!closed && pkg, "NOT_INSTALLED");
    return pkg;
  }
  function list() {
    return [...packages.values()].map((p) =>
      structuredClone({
        ...p.info,
        market: !!p.market,
        enabled: p.enabled,
        connected: [...p.connections.keys()],
      }),
    );
  }
  function turn() {
    check(!closed, "CLOSED");
    const active = [...packages.values()].filter((p) => p.enabled);
    const skills = new Map(),
      tools = [];
    for (const entry of standalone.getAvailableSkills()) {
      if (entry.name.includes(":")) continue;
      skills.set(entry.name, {
        ...entry,
        signal: standaloneSignal.signal,
        read: () => standalone.readByLocationUri(entry.locationUri),
      });
    }
    for (const p of active) {
      for (const s of p.skills)
        skills.set(s.name, { ...s, signal: p.abort.signal });
      for (const c of p.connections.values()) tools.push(...c.tools);
    }
    const winners = [...skills.values()];
    let prompt = "";
    skillsExtension({ registry: { getSnapshot: () => ({ winners }) } }).init({
      contributeSystemPrompt(provider) {
        prompt = provider({}) || "";
      },
    });
    if (skills.size)
      tools.unshift({
        name: "skill",
        description:
          "Load complete SKILL.md by exact name or plugin:skill name from available_skills.",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
          additionalProperties: false,
        },
        execute({ name }) {
          const skill = skills.get(name);
          check(skill && !skill.signal.aborted, "SKILL_UNAVAILABLE");
          return skill.read();
        },
      });
    return { prompt, tools };
  }
  return {
    list,
    turn,
    refreshSkills: () => serial(refreshSkills),
    market: marketplace(host.market, list, async (ref, bytes, previous) =>
      serial(async () => {
        const prior = packages.get(ref.name);
        check(
          previous ? prior?.market && prior.info.version === previous : !prior,
          "INSTALL_STATE_CHANGED",
        );
        const pkg = await parsePackage(bytes, directory, ref.contentDigest);
        check(
          pkg.info.name === ref.name && pkg.info.version === ref.version,
          "PACKAGE_MISMATCH",
        );
        check(
          pkg.skills.length || pkg.servers.length,
          "NO_SUPPORTED_CAPABILITY",
        );
        await save({ ...pkg, market: true }, bytes, false);
        prior?.abort.abort();
        return list();
      }),
    ),
    install(data) {
      check(data instanceof Uint8Array && data.byteLength <= 8388608);
      const bytes = Buffer.from(data);
      return serial(async () => {
        const pkg = await parsePackage(bytes, directory);
        check(!packages.has(pkg.info.name), "ALREADY_INSTALLED");
        await save(pkg, bytes, false);
        return list();
      });
    },
    enable(name, enabled) {
      return serial(async () => {
        const p = get(name);
        check(typeof enabled === "boolean");
        if (enabled === p.enabled) return list();
        check(
          !enabled || p.skills.length || p.servers.length,
          "NO_SUPPORTED_CAPABILITY",
        );
        await save(p, (await readFile(file(name))).subarray(1), enabled);
        p.abort.abort();
        return list();
      });
    },
    uninstall(name) {
      return serial(async () => {
        const p = get(name);
        await unlink(file(name));
        packages.delete(name);
        p.abort.abort();
        return list();
      });
    },
    async connect(name, serverName) {
      const p = get(name);
      const server = p.servers.find((s) => s.name === serverName);
      check(p.enabled && server, "NOT_ENABLED");
      const c = await discover(p.info, server, host, names, p.abort.signal);
      if (p.abort.signal.aborted) {
        await c.close();
        throw Error("DISABLED");
      }
      const prior = p.connections.get(serverName);
      p.connections.set(serverName, c);
      if (prior) await prior.close();
      return list();
    },
    async disconnect(name, serverName) {
      const p = get(name);
      const c = p.connections.get(serverName);
      p.connections.delete(serverName);
      if (c) await c.close();
      return list();
    },
    close: () =>
      serial(() => {
        closed = true;
        standaloneSignal.abort();
        for (const p of packages.values()) p.abort.abort();
        packages.clear();
      }),
  };
}

// Register once per turn on a disposable Bunny host scope.
export function registerPlugins(manager, scope) {
  const { prompt, tools } = manager.turn();
  if (prompt) scope.contributeSystemPrompt(() => prompt);
  for (const tool of tools) scope.registerTool(tool);
}

// Official AgentExtension shape. The host owns the lifetime of each assembly.
export function pluginExtension(manager) {
  return {
    id: "bunny-plugin-compat",
    description: "Local skills and approved remote MCP tools",
    init(pi) {
      const snapshot = manager.turn();
      pi.contributeSystemPrompt(() => snapshot.prompt || null);
      for (const tool of snapshot.tools)
        pi.registerTool(
          defineRuntimeTool({
            name: tool.name,
            description: tool.description,
            schema: tool.parameters,
            source: tool.name === "skill" ? "builtin" : "configured",
            executionMode: tool.name === "skill" ? "parallel" : "sequential",
            async execute(ctx, input, signal) {
              signal?.throwIfAborted();
              const result = await tool.execute(input, signal, {
                sessionId: ctx.sessionId,
                turnId: ctx.turnId,
              });
              const text =
                typeof result === "string" ? result : JSON.stringify(result);
              return {
                tool_name: tool.name,
                text,
                content: [{ type: "text", text }],
                isError: result?.isError === true,
              };
            },
          }),
        );
    },
  };
}
