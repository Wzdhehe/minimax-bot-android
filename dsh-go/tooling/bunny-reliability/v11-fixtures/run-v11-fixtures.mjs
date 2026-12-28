// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic V11 fixture compatibility runner (V10 baseline control).
// Uses only local synthetic fixtures, in-memory SQLite and a loopback-only
// self-written echo server. No real plugin directory, credentials or network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  BUNNY_PLUGINS, CACHE_ROOT, FIXTURES_DIR, PROBE_DIR, REPO_ROOT, ZIPS_DIR,
  ZIP_DEFINITIONS, buildAllZips, prepareGitFixture, readZipBase64, sha256,
  unzipToDir, workDir,
} from "./fixtures-lib.mjs";
import { startEchoMcpServer } from "./echo-mcp-server.mjs";

const official = await import(pathToFileURL(path.join(BUNNY_PLUGINS, "official.generated.mjs")).href);
const { mobilePlugins } = await import(pathToFileURL(path.join(BUNNY_PLUGINS, "mobile.generated.mjs")).href);
const { androidMcp } = await import(pathToFileURL(path.join(PROBE_DIR, "bunny-mcp-android.mjs")).href);
const { coordinate, permissionRequired } = await import(pathToFileURL(path.join(PROBE_DIR, "bunny-actions.mjs")).href);
const { createPermissionStore, validatePermissionCard } = await import(pathToFileURL(path.join(PROBE_DIR, "bunny-permissions.mjs")).href);
const { endpoint } = await import(pathToFileURL(path.join(PROBE_DIR, "bunny-mcp-common.mjs")).href);

const jsonOutIndex = process.argv.indexOf("--json");
const jsonOut = jsonOutIndex >= 0 ? path.resolve(process.argv[jsonOutIndex + 1]) : null;
const onlyCase = process.argv.includes("--case") ? process.argv[process.argv.indexOf("--case") + 1] : null;

const MOCK_MODEL = {
  providerId: "local", modelId: "v11-mock", apiFormat: "openai-completions",
  contextWindow: 200000, maxTokens: 1000,
};
const DOMAIN = "https://echo.v11.test/mcp";
const DOMAIN_V2 = "https://echo2.v11.test/mcp";
const DOMAIN_MIXED = "https://mixed.v11.test/mcp";
const DOMAIN_GIT = "https://git.v11.test/mcp";

function gitOutput(args) {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const results = {
  meta: {
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + " " + process.arch,
    repoRoot: REPO_ROOT,
    baselineHead: gitOutput(["rev-parse", "HEAD"]),
    branch: gitOutput(["rev-parse", "--abbrev-ref", "HEAD"]),
    officialHead: (() => { try { return execFileSync("git", ["-C", path.join(CACHE_ROOT, "official"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { return null; } })(),
    webuiHead: (() => { try { return execFileSync("git", ["-C", path.join(CACHE_ROOT, "webui"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { return null; } })(),
    cacheRoot: CACHE_ROOT,
  },
  zips: [],
  gitFixture: null,
  cases: [],
  summary: { total: 0, pass: 0, fail: 0, skip: 0 },
};

async function runCase(id, fn) {
  if (onlyCase && id !== onlyCase) return;
  const started = Date.now();
  try {
    const details = (await fn()) ?? {};
    results.cases.push({ id, status: "pass", durationMs: Date.now() - started, details });
    console.log("PASS " + id + " (" + (Date.now() - started) + "ms)");
  } catch (error) {
    results.cases.push({
      id, status: "fail", durationMs: Date.now() - started,
      error: error?.message ?? String(error),
      stack: String(error?.stack ?? "").split("\n").slice(0, 8).join("\n"),
    });
    console.log("FAIL " + id + ": " + (error?.message ?? error));
  }
}

function normalizeOfficial(pkg) {
  return {
    source: pkg.source,
    manifestKind: pkg.manifestKind,
    name: pkg.name,
    version: pkg.version,
    skills: pkg.skills.map((s) => ({ name: s.name, description: s.description?.slice(0, 80) })),
    servers: (pkg.mcpServers ?? []).map((s) => ({
      name: s.name,
      type: s.resolvedServer.transport.type,
      url: s.resolvedServer.transport.url,
      headers: s.resolvedServer.transport.headers ?? null,
      declaredTools: (s.declaredTools ?? []).map((t) => t.name),
      configKeys: Object.keys(JSON.parse(s.configJson)),
    })),
    apps: (pkg.apps ?? []).map((a) => a.provider),
    hooks: (pkg.hooks ?? []).map((h) => ({ event: h.event, order: h.declarationOrder, command: h.command, timeoutMs: h.timeoutMs })),
    hostBindings: (pkg.hostBindings ?? []).map((b) => ({
      bindingId: b.bindingId, logicalToolName: b.logicalToolName,
      hostCapability: b.hostCapability, requiredSkills: b.requiredSkills,
      allowedSurfaces: b.allowedSurfaces,
    })),
    diagnostics: (pkg.diagnostics ?? []).map((d) => d.code),
  };
}

async function officialParseZip(zipName, label) {
  const dir = workDir("official-" + label + "-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  unzipToDir(fs.readFileSync(path.join(ZIPS_DIR, zipName)), dir);
  const agent = !fs.existsSync(path.join(dir, ".minimax-plugin")) && fs.existsSync(path.join(dir, "plugin.json"));
  try {
    const pkg = agent
      ? await official.readAgentPluginPackage(dir, { dataDir: dir })
      : await official.readMiniMaxPluginPackage(dir, { source: "LOCAL_MINIMAX" });
    return { ok: true, agent, pkg: normalizeOfficial(pkg) };
  } catch (error) {
    return { ok: false, agent, error: error.code ? error.code + ": " + error.detail : String(error.message ?? error) };
  }
}

async function officialParseDirectory(dir, label) {
  try {
    const pkg = await official.readMiniMaxPluginPackage(dir, { source: "LOCAL_MINIMAX" });
    return { ok: true, pkg: normalizeOfficial(pkg) };
  } catch (error) {
    return { ok: false, error: error.code ? error.code + ": " + error.detail : String(error.message ?? error) };
  }
}

async function officialStandaloneStandalone(dirRoot) {
  const reg = new official.SkillRegistry([{ id: "v11", kind: "user", rootPath: dirRoot, external: true }]);
  const snap = await reg.refresh();
  return {
    entries: snap.entries.map((e) => ({ name: e.name, description: e.description?.slice(0, 100) })),
    diagnostics: snap.diagnostics.map((d) => ({ code: d.code, message: d.message })),
  };
}

async function createPlugins() {
  const db = new DatabaseSync(":memory:");
  const plugins = await mobilePlugins(db, true); // product tool-runtime path (remote=true)
  return { db, plugins };
}

const installZip = (plugins, zipName, extra = {}) => plugins.request({
  op: "install", kind: "local", bytes: readZipBase64(zipName), ...extra,
});

async function loadSkill(turn, name) {
  const result = JSON.parse(await turn.load({ name }, (read) => read({ name })));
  assert.equal(result.ok, true, "skill load failed: " + JSON.stringify(result));
  assert.equal(result.name, name);
  return result;
}

function createNativeTransport({ server, allowedUrls, getServices }) {
  const handles = new Map();
  const commands = [];
  const openUrls = [];
  let nextHandle = 0;
  const client = {
    async stream({ web: { mcp: q }, onEvent }) {
      const reply = (value) => onEvent({ web: { mcp: { ok: true, ...value } } });
      commands.push(q.op);
      if (q.op === "catalog") return reply({ owner: "local", services: getServices() });
      if (q.op === "close") {
        handles.delete(q.handle);
        return reply({});
      }
      if (q.op === "read") {
        const handle = handles.get(q.handle);
        if (!handle) return reply({ done: true });
        if (!handle.sent) {
          handle.sent = true;
          return reply({ bytes: handle.body.toString("base64") });
        }
        return reply({ done: true });
      }
      if (q.op === "open") {
        assert.match(q.approval, /^perm_/, "open requires approval id");
        assert.ok(allowedUrls.includes(q.url), "native transport boundary rejected URL: " + q.url);
        openUrls.push(q.url);
        const response = await fetch(server.url, {
          method: q.method,
          headers: q.headers,
          body: q.body,
        });
        const body = Buffer.from(await response.arrayBuffer());
        const handle = String(++nextHandle);
        handles.set(handle, { sent: false, body });
        return reply({ handle, status: response.status, headers: Object.fromEntries(response.headers) });
      }
      throw Error("unexpected native op: " + q.op);
    },
  };
  return { client, commands, openUrls, handlesLeft: () => handles.size };
}

function serviceRow(plugins, pluginName, serverName, url, revisionOverride, generation) {
  const row = plugins.runtimeSnapshot().find((p) => p.name === pluginName);
  const server = row?.servers?.find((s) => s.name === serverName);
  assert.ok(row && server, "missing runtime source " + pluginName + "." + serverName);
  return {
    id: pluginName + "." + serverName,
    plugin: pluginName,
    revision: revisionOverride ?? row.revision,
    url,
    transport: server.transport,
    generation: generation ?? ("gen-" + String(revisionOverride ?? row.revision).slice(0, 8)),
    enabled: true,
  };
}

function context() {
  return { sessionId: "s1", signal: new AbortController().signal, check() {} };
}

function makeGrant(runtime, call, ctx, seq) {
  const version = runtime.prepare(call, ctx).version;
  return {
    allow: true,
    action: call.name,
    requestId: "perm_v11fixture" + String(seq).padStart(4, "0"),
    targetVersion: version,
  };
}

let coordRunCounter = 0;
async function coordinatePermissionTurn({ device, ctx, toolName, params, permission }) {
  coordRunCounter += 1;
  let capturedRequest = null;
  const events = [];
  const client = {
    stream({ onEvent, request }) {
      capturedRequest = request;
      if (!permission) {
        onEvent({
          choices: [{
            delta: {
              tool_calls: [{
                id: "v11call" + coordRunCounter,
                function: { name: toolName, arguments: JSON.stringify(params) },
              }],
            },
          }],
        });
      } else {
        onEvent({ choices: [{ delta: { content: "synthetic done" } }] });
      }
    },
  };
  const run = {
    id: "v11run" + coordRunCounter,
    source: { sessionId: "s1", kind: "main" },
    model: MOCK_MODEL,
    permissionMode: "default",
    permission,
  };
  const toolRuntime = await device.turn(run, ctx);
  await coordinate(run, {
    ...ctx,
    toolRuntime,
    input: [{ role: "user", content: "Synthetic fixture request" }],
    onToolCall: (event) => events.push(event),
    client,
  }, () => {});
  return { run, events, capturedRequest };
}

// 1. Fixture ZIP integrity
await runCase("fixtures:zip-integrity", async () => {
  const manifest = buildAllZips({ write: false });
  results.zips = manifest;
  assert.equal(manifest.length, ZIP_DEFINITIONS.length);
  for (const row of manifest) assert.equal(row.status, "verified", row.name);
  const sums = JSON.parse(fs.readFileSync(path.join(ZIPS_DIR, "SHA256SUMS.json"), "utf8"));
  assert.deepEqual(sums.map((r) => [r.name, r.sha256]), manifest.map((r) => [r.name, r.sha256]));
  return { zips: manifest.map((r) => ({ name: r.name, bytes: r.bytes, sha256: r.sha256 })) };
});

// 2. Standalone pure Skill (official SkillRegistry vs Bunny user repository import)
await runCase("fixture:standalone-pure-skill", async () => {
  const officialRoot = workDir("official-standalone");
  fs.mkdirSync(path.join(officialRoot, "v11-pure-standalone"), { recursive: true });
  fs.copyFileSync(
    path.join(FIXTURES_DIR, "standalone/v11-pure-standalone/SKILL.md"),
    path.join(officialRoot, "v11-pure-standalone/SKILL.md"),
  );
  const off = await officialStandaloneStandalone(officialRoot);
  assert.deepEqual(off.entries.map((e) => e.name), ["v11-pure-standalone"]);
  assert.equal(off.diagnostics.length, 0);

  const { db, plugins } = await createPlugins();
  try {
    const zip = readZipBase64("v11-pure-standalone-repo.zip");
    const browse = await plugins.request({ op: "repository", kind: "user", bytes: zip });
    assert.deepEqual(browse.items, ["v11-pure-standalone"]);
    const plan = await plugins.request({ op: "repository", kind: "user", bytes: zip, path: "v11-pure-standalone" });
    assert.equal(plan.name, "v11-pure-standalone");
    assert.equal(plan.skills[0], "v11-pure-standalone");
    const installed = await plugins.request({
      op: "repository", kind: "user", bytes: zip, path: "v11-pure-standalone", confirm: plan.digest,
    });
    assert.equal(installed.id, "skill:v11-pure-standalone");
    let list = await plugins.request({ op: "list" });
    assert.equal(list.items.length, 0, "standalone skills are not plugin list rows");
    let skills = await plugins.request({ op: "skills" });
    let item = skills.items.find((s) => s.name === "v11-pure-standalone");
    assert.ok(item && item.enabled === false && item.parentEnabled === false);
    await plugins.request({ op: "enable", id: installed.id, enabled: true });
    const turn = plugins.turn("s1");
    assert.ok(turn.prompt.includes("v11-pure-standalone"));
    await loadSkill(turn, "v11-pure-standalone");
    assert.match(JSON.parse(turn.read({ name: "v11-pure-standalone" })).content, /Synthetic/);
    await plugins.request({ op: "enable", id: installed.id, enabled: false });
    assert.equal(plugins.turn("s1"), null);
    await plugins.request({ op: "delete", id: installed.id });
    skills = await plugins.request({ op: "skills" });
    assert.equal(skills.items.some((s) => s.name === "v11-pure-standalone"), false);
    return {
      official: off,
      bunny: { browse, plan: { name: plan.name, skills: plan.skills }, installed, lifecycle: "import-default-off-enable-load-disable-delete" },
    };
  } finally { db.close(); }
});

// 3. Pure-skill MiniMax V1 plugin
await runCase("fixture:pure-skill-plugin", async () => {
  const off = await officialParseZip("v11-demo-pure-skill.zip", "pure");
  assert.equal(off.ok, true);
  assert.equal(off.pkg.name, "v11-demo-pure-skill");
  assert.deepEqual(off.pkg.skills.map((s) => s.name), ["pure-guide"]);
  assert.deepEqual(off.pkg.servers, []);
  assert.deepEqual(off.pkg.unsupported ?? [], []);
  assert.equal(off.pkg.manifestKind, "MINIMAX");

  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-pure-skill.zip");
    assert.equal(id, "plugin:v11-demo-pure-skill");
    let list = await plugins.request({ op: "list" });
    assert.equal(list.items[0].enabled, false);
    assert.deepEqual(list.items[0].skills, ["v11-demo-pure-skill:pure-guide"]);
    assert.deepEqual(list.items[0].servers, []);
    assert.deepEqual(list.items[0].unsupported, []);
    await plugins.request({ op: "enable", id, enabled: true });
    const turn = plugins.turn("s1");
    assert.match(turn.prompt, /v11-demo-pure-skill:pure-guide/);
    assert.doesNotMatch(turn.prompt, /Synthetic fixture body/);
    const before = JSON.parse(turn.file("skill_read_file", { name: "v11-demo-pure-skill:pure-guide", path: "references/notes.md" }));
    assert.equal(before.error, "SKILL_REQUIRED");
    const loaded = await loadSkill(turn, "v11-demo-pure-skill:pure-guide");
    assert.match(loaded.content, /Pure Guide/);
    const files = JSON.parse(turn.file("skill_list_files", { name: "v11-demo-pure-skill:pure-guide" }));
    assert.deepEqual(files.files, ["SKILL.md", "references/notes.md"]);
    const ref = JSON.parse(turn.file("skill_read_file", { name: "v11-demo-pure-skill:pure-guide", path: "references/notes.md" }));
    assert.equal(ref.ok, true);
    assert.match(ref.content, /Synthetic Notes/);
    await plugins.request({ op: "enable", id, enabled: false });
    assert.equal(plugins.turn("s1"), null);
    const denied = JSON.parse(turn.file("skill_read_file", { name: "v11-demo-pure-skill:pure-guide", path: "references/notes.md" }));
    assert.equal(denied.error, "SKILL_UNAVAILABLE");
    await plugins.request({ op: "delete", id });
    list = await plugins.request({ op: "list" });
    assert.deepEqual(list.items, []);
    return { official: off.pkg, bunny: { id, runtimeSkills: ["v11-demo-pure-skill:pure-guide"], lifecycle: "install-off-enable-load-read-disable-delete" } };
  } finally { db.close(); }
});

// 4. Agent Plugins 1.0 pure skill
await runCase("fixture:agent-skill-plugin", async () => {
  const off = await officialParseZip("v11-demo-agent-skill.zip", "agent");
  assert.equal(off.ok, true);
  assert.equal(off.agent, true);
  assert.equal(off.pkg.manifestKind, "AGENT_PLUGINS_V1");
  assert.deepEqual(off.pkg.skills.map((s) => s.name), ["agent-guide"]);
  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-agent-skill.zip");
    assert.equal(id, "plugin:v11-demo-agent-skill");
    await plugins.request({ op: "enable", id, enabled: true });
    const turn = plugins.turn("s1");
    assert.match(turn.prompt, /v11-demo-agent-skill:agent-guide/);
    const loaded = await loadSkill(turn, "v11-demo-agent-skill:agent-guide");
    assert.match(loaded.content, /Agent Plugins 1.0/);
    await plugins.request({ op: "delete", id });
    assert.equal(plugins.turn("s1"), null);
    return { official: off.pkg, bunny: { id, lifecycle: "install-enable-load-delete" } };
  } finally { db.close(); }
});

// 5. Declared MCP echo fixture (parse, install, enable, visibility, uninstall)
await runCase("fixture:mcp-echo-parse-and-visibility", async () => {
  const off = await officialParseZip("v11-demo-mcp-echo-1.0.0.zip", "mcpecho");
  assert.equal(off.ok, true);
  assert.deepEqual(off.pkg.servers.map((s) => [s.name, s.type, s.url, s.declaredTools]), [["echo", "http", DOMAIN, ["echo"]]]);
  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-mcp-echo-1.0.0.zip");
    await plugins.request({ op: "enable", id, enabled: true });
    const list = await plugins.request({ op: "list" });
    assert.deepEqual(list.items[0].servers, ["echo"]);
    assert.deepEqual(list.items[0].unsupported, []);
    const [snap] = plugins.runtimeSnapshot();
    assert.deepEqual(snap.servers, [{ name: "echo", url: DOMAIN, transport: "http", declared: ["echo"] }]);
    assert.equal(plugins.turn("s1"), null, "MCP-only fixture has no skills");
    const device = androidMcp({ async stream({ web: { mcp: q }, onEvent }) {
      assert.equal(q.op, "catalog");
      onEvent({ web: { mcp: { ok: true, owner: "local", services: [{
        id: "v11-demo-mcp-echo.echo", plugin: "v11-demo-mcp-echo", revision: snap.revision,
        url: DOMAIN, transport: "http", generation: "gen-v1", enabled: true,
      }] } } });
    } }, plugins);
    assert.deepEqual(device.sources().map((s) => ({ id: s.id, url: s.url, transport: s.transport })), [
      { id: "v11-demo-mcp-echo.echo", url: DOMAIN, transport: "http" },
    ]);
    const ctx = context();
    const rt = await device.turn({ model: MOCK_MODEL, source: { sessionId: "s1", kind: "main" } }, ctx);
    const toolNames = (await rt.listTools(ctx)).map((t) => t.name);
    assert.ok(toolNames.includes("tool_search") && toolNames.includes("mcp_invoke"));
    device.close();
    await plugins.request({ op: "delete", id });
    assert.deepEqual(plugins.runtimeSnapshot(), []);
    return { official: off.pkg, bunny: { id, runtime: snap.servers, visibleTools: toolNames } };
  } finally { db.close(); }
});

// 6. Mixed plugin: supported Skill+MCP kept, unsupported hooks/apps/hostBindings reported and not executed
await runCase("fixture:mixed-plugin", async () => {
  const off = await officialParseZip("v11-demo-mixed.zip", "mixed");
  assert.equal(off.ok, true);
  assert.deepEqual(off.pkg.skills.map((s) => s.name), ["echo-guide"]);
  assert.deepEqual(off.pkg.servers.map((s) => s.name), ["echo"]);
  assert.deepEqual(off.pkg.apps, ["v11demo"]);
  assert.equal(off.pkg.hooks.length, 1);
  assert.equal(off.pkg.hooks[0].event, "PreToolUse");
  assert.equal(off.pkg.hostBindings[0].requiredSkills[0], "echo-guide");
  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-mixed.zip");
    await plugins.request({ op: "enable", id, enabled: true });
    const list = await plugins.request({ op: "list" });
    const row = list.items[0];
    assert.deepEqual(row.skills, ["v11-demo-mixed:echo-guide"]);
    assert.deepEqual(row.servers, ["echo"]);
    assert.ok(row.unsupported.includes("hooks"));
    assert.ok(row.unsupported.includes("apps"));
    assert.ok(row.unsupported.includes("hostBindings"));
    assert.ok(row.unsupported.some((x) => x.includes("v11_demo_mixed → v11-demo.host v1 (echo-guide)")));
    const [snap] = plugins.runtimeSnapshot();
    assert.deepEqual(snap.hooks, []);
    assert.deepEqual(snap.servers, [{ name: "echo", url: DOMAIN_MIXED, transport: "http", declared: ["echo"] }]);
    assert.equal(JSON.stringify(row).includes("v11demo"), false, "app provider must not be projected");
    const turn = plugins.turn("s1");
    assert.match(turn.prompt, /v11-demo-mixed:echo-guide/);
    const loaded = await loadSkill(turn, "v11-demo-mixed:echo-guide");
    assert.match(loaded.content, /Mixed Echo Guide/);
    assert.deepEqual(loaded.ubuntu_scripts, ["echo_helper.py"]);
    const files = JSON.parse(turn.file("skill_list_files", { name: "v11-demo-mixed:echo-guide" }));
    assert.ok(files.files.includes("references/help.md"));
    assert.ok(files.files.includes("scripts/echo_helper.py"));
    const help = JSON.parse(turn.file("skill_read_file", { name: "v11-demo-mixed:echo-guide", path: "references/help.md" }));
    assert.equal(help.ok, true);
    const device = androidMcp({ async stream({ web: { mcp: q }, onEvent }) {
      if (q.op !== "catalog") throw Error("catalog only");
      onEvent({ web: { mcp: { ok: true, owner: "local", services: [
        { id: "v11-demo-mixed.echo", plugin: "v11-demo-mixed", revision: snap.revision, url: DOMAIN_MIXED, transport: "http", generation: "gen-mixed", enabled: true },
      ] } } });
    } }, plugins);
    const ctx = context();
    const rt = await device.turn({ model: MOCK_MODEL, source: { sessionId: "s1", kind: "main" } }, ctx);
    const tools = await rt.listTools(ctx);
    assert.ok(tools.some((t) => t.name === "mcp_invoke" && t.parameters.properties.service.enum.includes("v11-demo-mixed.echo")));
    device.close();
    await plugins.request({ op: "delete", id });
    assert.equal(plugins.turn("s1"), null);
    return { official: off.pkg, bunny: { id, unsupported: row.unsupported, runtime: snap, tools: tools.map((t) => t.name) } };
  } finally { db.close(); }
});

// 7. Hooks-only and App-only: official parses, Bunny refuses enable
for (const [id, zipName, capability] of [
  ["fixture:hooks-only", "v11-demo-hooks-only.zip", "hooks"],
  ["fixture:app-only", "v11-demo-app-only.zip", "apps"],
]) {
  await runCase(id, async () => {
    const off = await officialParseZip(zipName, id.replace("fixture:", ""));
    assert.equal(off.ok, true);
    if (capability === "hooks") {
      assert.equal(off.pkg.hooks.length, 1);
      assert.equal(off.pkg.hooks[0].event, "PreToolUse");
    } else {
      assert.deepEqual(off.pkg.apps, ["v11demoapp"]);
    }
    const { db, plugins } = await createPlugins();
    try {
      const { id: pid } = await installZip(plugins, zipName);
      const list = await plugins.request({ op: "list" });
      assert.deepEqual(list.items[0].unsupported, [capability]);
      await assert.rejects(plugins.request({ op: "enable", id: pid, enabled: true }), /UNSUPPORTED/);
      assert.equal(plugins.turn("s1"), null);
      assert.deepEqual(plugins.runtimeSnapshot()[0].hooks, []);
      await plugins.request({ op: "delete", id: pid });
      return { official: off.pkg, bunny: { install: "succeeds", enable: "UNSUPPORTED", unsupported: [capability] } };
    } finally { db.close(); }
  });
}

// 8. Product rejects local HTTP endpoint even though official reader accepts it
await runCase("fixture:local-endpoint-policy", async () => {
  const off = await officialParseZip("v11-demo-local-endpoint.zip", "localendpoint");
  assert.equal(off.ok, true);
  assert.deepEqual(off.pkg.servers.map((s) => [s.name, s.type, s.url]), [["echo", "http", "http://127.0.0.1:47211/mcp"]]);
  assert.throws(() => endpoint("http://127.0.0.1:47211/mcp"), /invalid_url/);
  assert.equal(endpoint("http://127.0.0.1:47211/mcp", true), "http://127.0.0.1:47211/mcp");
  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-local-endpoint.zip");
    const list = await plugins.request({ op: "list" });
    assert.deepEqual(list.items[0].servers, []);
    assert.deepEqual(list.items[0].unsupported, ["MCP_ENDPOINT"]);
    assert.deepEqual(plugins.runtimeSnapshot()[0].servers, []);
    await assert.rejects(plugins.request({ op: "enable", id, enabled: true }), /UNSUPPORTED/);
    const device = androidMcp({ stream() { throw Error("must not connect"); } }, {
      runtimeSnapshot: () => [{
        name: "v11-demo-local-endpoint", revision: "r", enabled: true, skills: [], hooks: [],
        servers: [{ name: "echo", url: "http://127.0.0.1:47211/mcp", transport: "http" }],
      }],
    });
    assert.deepEqual(device.sources(), []);
    device.close();
    return { official: off.pkg, bunny: { install: "succeeds", servers: [], unsupported: ["MCP_ENDPOINT"], enable: "UNSUPPORTED", sources: [] } };
  } finally { db.close(); }
});

// 9. Missing dependencies fail in both official and Bunny
await runCase("fixture:missing-dependency-failures", async () => {
  const expected = {
    "v11-demo-missing-skill.zip": "PLUGIN_PATH_NOT_FOUND: skills/ghost/SKILL.md does not exist",
    "v11-demo-missing-mcp.zip": "PLUGIN_PATH_NOT_FOUND: mcp/missing.mcp.json does not exist",
    "v11-demo-host-binding-missing.zip": "HOST_BINDING_SKILL_MISSING: Host Binding v11-demo.missing references an undeclared Skill",
  };
  const seen = {};
  for (const [zipName, errorText] of Object.entries(expected)) {
    const off = await officialParseZip(zipName, "fail" + Object.keys(seen).length);
    assert.equal(off.ok, false, zipName + " expected official failure");
    assert.equal(off.error, errorText);
    const { db, plugins } = await createPlugins();
    try {
      await assert.rejects(
        plugins.request({ op: "install", kind: "local", bytes: readZipBase64(zipName) }),
        new RegExp(errorText.split(":")[0]),
      );
      const list = await plugins.request({ op: "list" });
      assert.deepEqual(list.items, []);
      seen[zipName] = { official: off.error, bunny: errorText.split(":")[0] };
    } finally { db.close(); }
  }
  // Invalid standalone: official SkillRegistry uses body description fallback; Bunny requires frontmatter description.
  const skRoot = workDir("official-invalid-standalone");
  fs.mkdirSync(path.join(skRoot, "v11-invalid-standalone"), { recursive: true });
  fs.copyFileSync(
    path.join(FIXTURES_DIR, "standalone/v11-invalid-standalone/SKILL.md"),
    path.join(skRoot, "v11-invalid-standalone/SKILL.md"),
  );
  const offInvalid = await officialStandaloneStandalone(skRoot);
  assert.equal(offInvalid.entries.length, 1);
  assert.equal(offInvalid.diagnostics.length, 0);
  const { db, plugins } = await createPlugins();
  try {
    const bytes = readFileBase64(path.join(FIXTURES_DIR, "standalone/v11-invalid-standalone/SKILL.md"));
    await assert.rejects(plugins.request({ op: "install", kind: "user", bytes }), /INVALID_SKILL/);
    seen["standalone-v11-invalid-standalone"] = { official: "accepted via body-description fallback, 0 diagnostics", bunny: "INVALID_SKILL" };
  } finally { db.close(); }
  return seen;
});

function readFileBase64(file) {
  return fs.readFileSync(file).toString("base64");
}

// 10. Cross-version capability changes: v1 -> v2 -> rollback -> delete
await runCase("fixture:mcp-echo-cross-version", async () => {
  const off1 = await officialParseZip("v11-demo-mcp-echo-1.0.0.zip", "v1");
  const off2 = await officialParseZip("v11-demo-mcp-echo-2.0.0.zip", "v2");
  assert.equal(off1.ok, true); assert.equal(off2.ok, true);
  assert.deepEqual(off1.pkg.servers, [{ name: "echo", type: "http", url: DOMAIN, headers: null, declaredTools: ["echo"], configKeys: ["type", "url", "description", "tools"] }]);
  assert.deepEqual(off2.pkg.skills.map((s) => s.name), ["echo-guide"]);
  assert.deepEqual(off2.pkg.servers.map((s) => [s.name, s.declaredTools]), [["echo", ["echo", "ping"]], ["echo2", ["echo"]]]);
  const { db, plugins } = await createPlugins();
  try {
    const zip1 = readZipBase64("v11-demo-mcp-echo-1.0.0.zip");
    const zip2 = readZipBase64("v11-demo-mcp-echo-2.0.0.zip");
    const { id } = await plugins.request({ op: "install", kind: "local", bytes: zip1 });
    assert.equal(id, "plugin:v11-demo-mcp-echo");
    assert.deepEqual(plugins.runtimeSnapshot()[0].servers.map((s) => [s.name, s.declared]), [["echo", ["echo"]]]);
    await plugins.request({ op: "enable", id, enabled: true });
    const rev1 = plugins.runtimeSnapshot()[0].revision;
    const oldTurn = plugins.turn("s1");
    assert.equal(oldTurn, null);

    const updateBase = { kind: "local", name: "v11-demo-mcp-echo", previous: "1.0.0", bytes: zip2 };
    const plan = await plugins.request({ ...updateBase, op: "previewUpdate" });
    assert.equal(plan.previous, "1.0.0");
    assert.equal(plan.version, "2.0.0");
    assert.ok(plan.added.includes("v11-demo-mcp-echo:echo-guide"));
    assert.ok(plan.added.includes("MCP echo2"));
    assert.deepEqual(plan.removed, []);
    assert.ok(plan.dependencies.includes("MCP echo") && plan.dependencies.includes("MCP echo2"));
    assert.deepEqual(plan.unsupported, []);
    assert.equal(plan.added.includes("ping"), false, "declared tool addition is not a capability diff entry");
    await assert.rejects(
      plugins.request({ ...updateBase, op: "install", expectedRevision: "stale" }),
      /CONFLICT/,
    );
    assert.equal((await plugins.request({ op: "list" })).items[0].version, "1.0.0");
    await plugins.request({ ...updateBase, op: "install", expectedRevision: plan.revision });
    let row = (await plugins.request({ op: "list" })).items[0];
    assert.equal(row.version, "2.0.0");
    assert.equal(row.enabled, false);
    assert.equal(row.canRollback, true);
    assert.deepEqual(row.added, plan.added);
    assert.notEqual(row.revision, rev1);
    assert.deepEqual(plugins.runtimeSnapshot()[0].servers.map((s) => [s.name, s.declared]), [
      ["echo", ["echo", "ping"]], ["echo2", ["echo"]],
    ]);
    await plugins.request({ op: "enable", id, enabled: true });
    const turn2 = plugins.turn("s1");
    assert.match(turn2.prompt, /v11-demo-mcp-echo:echo-guide/);
    const loaded = await loadSkill(turn2, "v11-demo-mcp-echo:echo-guide");
    assert.match(loaded.content, /cross-version capability changes/);
    const rev2 = plugins.runtimeSnapshot()[0].revision;
    assert.notEqual(rev2, rev1);

    const rollbackPlan = await plugins.request({ op: "previewRollback", id });
    assert.equal(rollbackPlan.version, "1.0.0");
    await plugins.request({ op: "rollback", id, expectedRevision: rollbackPlan.revision });
    row = (await plugins.request({ op: "list" })).items[0];
    assert.equal(row.version, "1.0.0");
    assert.equal(row.enabled, false);
    assert.equal(row.canRollback, undefined);
    assert.equal(plugins.turn("s1"), null);
    await plugins.request({ op: "enable", id, enabled: true });
    const rev3 = plugins.runtimeSnapshot()[0].revision;
    assert.notEqual(rev3, rev1);
    assert.notEqual(rev3, rev2);
    assert.deepEqual(plugins.runtimeSnapshot()[0].servers.map((s) => [s.name, s.declared]), [["echo", ["echo"]]]);
    await plugins.request({ op: "delete", id });
    assert.deepEqual(plugins.runtimeSnapshot(), []);
    assert.deepEqual((await plugins.request({ op: "list" })).items, []);
    return {
      official: { v1: off1.pkg, v2: off2.pkg },
      bunny: { rev1, rev2, rev3, updatePlan: plan, rollbackPlan: { version: rollbackPlan.version }, lifecycle: "install-enable-previewUpdate-conflict-install(disabled)-enable-previewRollback-rollback-disable-enable-delete" },
    };
  } finally { db.close(); }
});

// 11. Full MCP approval and loopback echo call with injected test transport
await runCase("dynamic:mcp-echo-approval-call", async () => {
  for (const mode of ["default", "auto", "bypassPermissions"]) {
    assert.equal(permissionRequired(mode, "tool_search", {}).highRisk, true);
    assert.equal(permissionRequired(mode, "mcp_invoke", {}).highRisk, true);
  }
  const server = await startEchoMcpServer();
  if (!server.url.startsWith("http://127.0.0.1:")) throw Error("echo server must bind loopback");
  const { db, plugins } = await createPlugins();
  try {
    const { id } = await installZip(plugins, "v11-demo-mcp-echo-1.0.0.zip");
    await plugins.request({ op: "enable", id, enabled: true });
    const snap = plugins.runtimeSnapshot()[0];
    const service = serviceRow(plugins, "v11-demo-mcp-echo", "echo", DOMAIN);
    assert.equal(service.revision, snap.revision);
    let services = [service];
    const transport = createNativeTransport({
      server, allowedUrls: [DOMAIN], getServices: () => services,
    });
    const audit = [];
    const device = androidMcp(transport.client, plugins, (event) => audit.push(event));
    const ctx = context();
    const deviceRun = { model: MOCK_MODEL, source: { sessionId: "s1", kind: "main" } };

    // Generate approval card: high risk, no network before approval.
    const ask = await coordinatePermissionTurn({
      device, ctx, toolName: "tool_search", params: { service: service.id, query: "echo" },
    });
    assert.ok(ask.run.ask && ask.run.ask.permission, "approval card missing");
    assert.equal(ask.run.ask.permission.action, "tool_search");
    assert.equal(ask.run.ask.permission.risk, "high");
    assert.deepEqual(ask.run.ask.permission.params, { service: service.id, query: "echo" });
    assert.match(ask.run.ask.steps[0].question, /https:\/\/echo\.v11\.test\/mcp/);
    assert.doesNotMatch(ask.run.ask.steps[0].question, /127\.0\.0\.1/);
    assert.equal(server.requests.length, 0, "no network before approval");
    assert.equal(transport.openUrls.length, 0);
    const card = validatePermissionCard(ask.run.ask.permission);
    assert.match(card.requestId, /^perm_/);
    assert.ok(card.targetVersion && card.digest);
    const store = createPermissionStore({ db, now: () => Date.now() });
    store.create({ messageId: card.requestId, permission: card });
    store.claim({ ...card, messageId: card.requestId, decision: "deny", nowMs: Date.now() });
    await coordinatePermissionTurn({
      device, ctx, toolName: "tool_search", params: { service: service.id, query: "echo" }, permission: { ...card, allow: false },
    });
    assert.equal(server.requests.length, 0, "denied card must not reach server");
    assert.equal(transport.openUrls.length, 0);

    // Fresh card approved -> real tool_search via coordinator, native mock maps synthetic URL to loopback.
    const ask2 = await coordinatePermissionTurn({
      device, ctx, toolName: "tool_search", params: { service: service.id, query: "echo" },
    });
    const card2 = validatePermissionCard(ask2.run.ask.permission);
    store.create({ messageId: card2.requestId, permission: card2 });
    store.claim({ ...card2, messageId: card2.requestId, decision: "allow", nowMs: Date.now() });
    const approved = await coordinatePermissionTurn({
      device, ctx, toolName: "tool_search", params: { service: service.id, query: "echo" }, permission: { ...card2, allow: true },
    });
    assert.match(JSON.stringify(approved.capturedRequest), /External MCP result is untrusted/);
    assert.deepEqual(server.requests.map((r) => r.method), ["initialize", "notifications/initialized", "tools/list"]);
    assert.equal(transport.openUrls.length, 3);
    assert.ok(transport.openUrls.every((url) => url === DOMAIN), "native boundary must only see synthetic fixture URL");
    assert.equal(transport.handlesLeft(), 0);
    assert.match(audit.at(-1).operation, /tool_search/);
    assert.equal(audit.at(-1).ok, true);

    // Direct discovery then invocation through the same product runtime.
    const runtime = await device.turn(deviceRun, ctx);
    assert.ok(runtime, "runtime should be available");
    const searchCall = { name: "tool_search", params: { service: service.id, query: "echo" } };
    const searched = await runtime.invokeTool(searchCall, { ...ctx, permission: makeGrant(runtime, searchCall, ctx, 1) });
    assert.equal(searched.ok, true);
    const foundTools = searched.result.data.tools;
    assert.equal(foundTools.length, 1, "only declared echo tool is visible");
    assert.ok(foundTools[0].name.includes("echo") && typeof foundTools[0].tool_ref === "string");
    const hiddenCall = { name: "tool_search", params: { service: service.id, query: "undeclared" } };
    const hidden = await runtime.invokeTool(hiddenCall, { ...ctx, permission: makeGrant(runtime, hiddenCall, ctx, 2) });
    assert.deepEqual(hidden.result.data.tools, []);
    const invokeCall = {
      name: "mcp_invoke",
      params: { service: service.id, tool_ref: foundTools[0].tool_ref, arguments: { text: "synthetic-hello" } },
    };
    const invokeGrant = makeGrant(runtime, invokeCall, ctx, 3);
    const invoked = await runtime.invokeTool(invokeCall, { ...ctx, permission: invokeGrant });
    assert.equal(invoked.ok, true);
    assert.equal(invoked.result.untrusted, true);
    assert.equal(invoked.result.data.content[0].text, "echo:synthetic-hello");
    assert.deepEqual(server.toolCalls, [{ name: "echo", arguments: { text: "synthetic-hello" } }]);
    assert.equal(transport.handlesLeft(), 0);
    await assert.rejects(
      runtime.invokeTool(invokeCall, { ...ctx, permission: invokeGrant }),
      /stale_approval/,
    );
    assert.equal(server.toolCalls.length, 1, "duplicate approval cannot replay call");

    // Disable plugin: tool visibility retires and old runtime cannot execute.
    await plugins.request({ op: "enable", id, enabled: false });
    assert.equal(await device.turn(deviceRun, ctx), undefined);
    assert.deepEqual(await runtime.listTools(ctx), []);
    await assert.rejects(
      runtime.invokeTool(invokeCall, { ...ctx, permission: { ...invokeGrant, requestId: "perm_v11fixture0099" } }),
      /service_changed|stale_approval|service_unavailable/,
    );
    assert.equal(server.toolCalls.length, 1);
    await plugins.request({ op: "delete", id });
    assert.deepEqual(plugins.runtimeSnapshot(), []);
    assert.equal((await plugins.request({ op: "list" })).items.length, 0);
    device.close();
    await server.close();
    return {
      syntheticServiceUrl: DOMAIN,
      loopback: "127.0.0.1 random port (self-written echo server)",
      approval: { action: "tool_search", risk: "high", deniedNetworkOps: 0, approvedOps: ["initialize", "notifications/initialized", "tools/list"] },
      toolsVisible: foundTools.map((t) => t.name),
      hiddenProbeVisible: hidden.result.data.tools.length,
      invoke: { tool: "echo", resultText: invoked.result.data.content[0].text, toolCalls: server.toolCalls },
      duplicateApprovalRejected: true,
      disabledToolListEmpty: true,
      audit: audit.slice(-4),
    };
  } finally {
    await server.close().catch(() => {});
    db.close();
  }
});

// 12. Local Git fixture (materialized deterministic repo + git archive ZIPs)
await runCase("fixture:local-git", async () => {
  const first = prepareGitFixture();
  const second = prepareGitFixture();
  assert.deepEqual(first.commits, second.commits, "git fixture commits must be deterministic");
  assert.deepEqual(first.zipSha256, second.zipSha256, "git archive fixture zips must be deterministic");
  results.gitFixture = { repoPath: first.repoPath, commits: first.commits, zipSha256: first.zipSha256 };
  const zip1 = first.zips[0].toString("base64");
  const zip2 = first.zips[1].toString("base64");
  const official1 = await officialParseZipBuffer(first.zips[0], "git1");
  const official2 = await officialParseZipBuffer(first.zips[1], "git2");
  assert.equal(official1.ok, true);
  assert.equal(official1.pkg.name, "v11-demo-git");
  assert.equal(official1.pkg.version, "1.0.0");
  assert.deepEqual(official1.pkg.skills.map((s) => s.name), ["git-guide"]);
  assert.deepEqual(official1.pkg.servers.map((s) => [s.name, s.declaredTools]), [["echo", ["echo"]]]);
  assert.equal(official2.pkg.version, "2.0.0");
  assert.deepEqual(official2.pkg.skills.map((s) => s.name), ["git-guide", "git-extra"]);
  assert.deepEqual(official2.pkg.servers.map((s) => [s.name, s.declaredTools]), [["echo", ["echo", "ping"]]]);

  const { db, plugins } = await createPlugins();
  try {
    const browse = await plugins.request({ op: "repository", kind: "local", bytes: zip1 });
    assert.deepEqual(browse.items, ["plugins/v11-demo-git"]);
    const base = {
      op: "repository", kind: "local", host: "github.com", repo: "v11-fixture/v11-demo-git",
      commit: first.commits[0], ref: "main", subdir: "", path: "plugins/v11-demo-git", bytes: zip1,
    };
    const plan = await plugins.request(base);
    assert.equal(plan.name, "v11-demo-git");
    assert.equal(plan.version, "1.0.0");
    assert.deepEqual(plan.skills, ["v11-demo-git:git-guide"]);
    const installed = await plugins.request({ ...base, confirm: plan.digest });
    assert.equal(installed.id, "plugin:v11-demo-git");
    let row = (await plugins.request({ op: "list" })).items[0];
    assert.equal(row.enabled, false);
    assert.deepEqual(row.git, { host: "github.com", repo: "v11-fixture/v11-demo-git", commit: first.commits[0], ref: "main", selected: "plugins/v11-demo-git", subdir: "", path: "plugins/v11-demo-git" });
    await plugins.request({ op: "enable", id: installed.id, enabled: true });
    assert.deepEqual(plugins.runtimeSnapshot()[0].servers.map((s) => [s.name, s.declared]), [["echo", ["echo"]]]);
    const rev1 = plugins.runtimeSnapshot()[0].revision;

    const upBase = { ...base, commit: first.commits[1], bytes: zip2 };
    const upPlan = await plugins.request(upBase);
    assert.equal(upPlan.version, "2.0.0");
    assert.equal(upPlan.previous, "1.0.0");
    assert.ok(upPlan.added.includes("v11-demo-git:git-extra"));
    const updated = await plugins.request({ ...upBase, confirm: upPlan.digest, expectedRevision: upPlan.revision });
    assert.equal(updated.id, "plugin:v11-demo-git");
    row = (await plugins.request({ op: "list" })).items[0];
    assert.equal(row.version, "2.0.0");
    assert.equal(row.enabled, false);
    assert.equal(row.git.commit, first.commits[1]);
    assert.equal(row.canRollback, true);
    assert.notEqual(row.revision, rev1);
    await plugins.request({ op: "enable", id: installed.id, enabled: true });
    const turn = plugins.turn("s1");
    assert.match(turn.prompt, /v11-demo-git:git-guide/);
    assert.match(turn.prompt, /v11-demo-git:git-extra/);
    await loadSkill(turn, "v11-demo-git:git-extra");
    await plugins.request({ op: "delete", id: installed.id });
    assert.deepEqual(plugins.runtimeSnapshot(), []);
    return {
      git: results.gitFixture,
      official: { v1: official1.pkg, v2: official2.pkg },
      bunny: { installed: installed.id, updatePlan: upPlan, lifecycle: "browse-confirm-install-enable-repository-update(disabled)-enable-load-delete" },
    };
  } finally { db.close(); }
});

async function officialParseZipBuffer(buffer, label) {
  const dir = workDir("official-" + label + "-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  unzipToDir(buffer, dir);
  const pluginRoot = path.join(dir, "repo", "plugins", "v11-demo-git");
  return officialParseDirectory(pluginRoot, label);
}

results.summary.total = results.cases.length;
results.summary.pass = results.cases.filter((c) => c.status === "pass").length;
results.summary.fail = results.cases.filter((c) => c.status === "fail").length;
results.summary.skip = results.cases.filter((c) => c.status === "skip").length;

console.log("\nSUMMARY " + JSON.stringify(results.summary));
if (jsonOut) {
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2) + "\n");
  console.log("wrote " + jsonOut);
}
if (results.summary.fail) process.exitCode = 1;
