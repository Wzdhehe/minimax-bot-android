// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { zipSync, strToU8 } from "fflate";
const { openPlugins, registerPlugins, pluginExtension } = await import(
  process.env.TEST_BUNDLE === "1"
    ? "./bunny-plugins.generated.mjs"
    : "./index.mjs"
);

function bundle(changes = {}, type = "streamable-http", extra = {}) {
  const manifest = {
    schemaVersion: 1,
    name: "demo",
    version: "1.0.0",
    author: "Test",
    description: "Demo",
    icon: "icon.png",
    category: "Other",
    exampleQueries: [],
    apps: [],
    skills: ["skills/review/SKILL.md"],
    mcpServers: ["tools.mcp.json"],
    ...changes,
  };
  const remote =
    type === "stdio"
      ? { type, command: "never-run" }
      : {
          type,
          url: "https://example.org/mcp",
          tools: [{ name: "get.info", inputSchema: { type: "object" } }],
        };
  return Buffer.from(
    zipSync(
      {
        ".minimax-plugin/plugin.json": strToU8(JSON.stringify(manifest)),
        "icon.png": strToU8("icon"),
        "skills/review/SKILL.md": strToU8(
          "---\nname: review\ndescription: Review files\n---\nDo the review.",
        ),
        "skills/hidden/SKILL.md": strToU8(
          "---\nname: hidden\ndescription: hidden\n---\nHidden.",
        ),
        "tools.mcp.json": strToU8(
          JSON.stringify({
            schemaVersion: 1,
            mcpServers: { "demo.api": remote },
          }),
        ),
        ...extra,
      },
      { level: 0 },
    ),
  );
}
async function setup(t, host) {
  const dir = await mkdtemp(tmpdir() + "/bunny-plugins-");
  t.after(() => rm(dir, { force: true, recursive: true }));
  const m = await openPlugins(dir, host);
  return { dir, m };
}
test("official manifest, SkillRegistry, extension and persisted lifecycle", async (t) => {
  const { dir, m } = await setup(t);
  await m.install(bundle());
  assert.equal(m.turn().prompt, "");
  await assert.rejects(m.install(bundle()), /ALREADY/);
  await m.enable("demo", true);
  await m.close();
  const restored = await openPlugins(dir);
  const tools = [];
  registerPlugins(restored, {
    contributeSystemPrompt(fn) {
      assert.match(fn(), /<available_skills>.*demo:review/s);
      assert.doesNotMatch(fn(), /Do the review|hidden/);
    },
    registerTool(tool) {
      tools.push(tool);
    },
  });
  assert.equal(tools[0].name, "skill");
  assert.match(tools[0].execute({ name: "demo:review" }), /Do the review/);
  assert.throws(() => tools[0].execute({ name: "demo:hidden" }));
  await restored.enable("demo", false);
  assert.throws(() => tools[0].execute({ name: "demo:review" }));
  await restored.uninstall("demo");
  assert.deepEqual((await openPlugins(dir)).list(), []);
});
for (const [title, bytes] of Object.entries({
  version: bundle({ schemaVersion: 3 }),
  badSemver: bundle({ version: "1" }),
  duplicate: bundle({
    skills: ["skills/review/SKILL.md", "skills/review/SKILL.md"],
  }),
  missing: bundle({ icon: "missing.png" }),
  escape: bundle({}, "http", { "../x": strToU8("x") }),
  mismatch: bundle({}, "http", {
    "skills/review/SKILL.md": strToU8(
      "---\nname: wrong\ndescription: Test\n---\nHi",
    ),
  }),
  invalidZip: Buffer.from("invalid"),
}))
  test("reject " + title, async (t) => {
    const { m } = await setup(t);
    await assert.rejects(m.install(bytes));
    assert.deepEqual(m.list(), []);
  });
test("stdio never launched", async (t) => {
  const { m } = await setup(t);
  await m.install(bundle({ skills: [] }, "stdio"));
  assert.deepEqual(m.list()[0].unsupported, ["stdio"]);
  await assert.rejects(m.enable("demo", true), /NO_SUPPORTED/);
});
function mock(type) {
  const calls = [],
    cards = [];
  let stream;
  return {
    calls,
    cards,
    approve(card) {
      cards.push(card);
      return { id: card.id, allow: true };
    },
    async request(url, init) {
      if (init.method === "GET") {
        if (type !== "sse") return new Response(null, { status: 405 });
        return new Response(
          new ReadableStream({
            start(c) {
              stream = c;
              c.enqueue(strToU8("event: endpoint\ndata: /messages\n\n"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const { method, id, params } = JSON.parse(init.body);
      calls.push(method);
      if (id === undefined) return new Response(null, { status: 202 });
      const result =
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "test", version: "1" },
            }
          : method === "tools/list"
            ? {
                tools: ["get.info", "not.allowed"].map((name) => ({
                  name,
                  inputSchema: { type: "object" },
                })),
              }
            : { content: [{ type: "text", text: params.name }] };
      const msg = { jsonrpc: "2.0", id, result };
      if (type !== "sse") return Response.json(msg);
      stream.enqueue(
        strToU8("event: message\ndata: " + JSON.stringify(msg) + "\n\n"),
      );
      return new Response(null, { status: 202 });
    },
  };
}
for (const type of ["streamable-http", "sse"])
  test(
    type + " discovery, scoped approval, revocation",
    { timeout: 5000 },
    async (t) => {
      const host = mock(type);
      const { m } = await setup(t, host);
      t.after(() => m.close());
      await m.install(bundle({}, type));
      await m.enable("demo", true);
      assert.equal(host.calls.length, 0);
      await m.connect("demo", "demo.api");
      const { tools } = m.turn();
      assert.deepEqual(
        tools.map((t) => t.name),
        ["skill", "mcp__demo_api__get_info"],
      );
      assert.equal((await tools[1].execute({})).content[0].text, "get.info");
      assert.deepEqual(
        host.cards.map((c) => c.action),
        ["connect", "call"],
      );
      host.approve = () => ({ id: host.cards[1].id, allow: true });
      await assert.rejects(tools[1].execute({}), /DENIED/);
      await m.enable("demo", false);
      await assert.rejects(tools[1].execute({}));
      assert.equal(host.calls.filter((n) => n === "tools/call").length, 1);
    },
  );

import { mkdir, writeFile } from "node:fs/promises";
test("standalone refresh and official AgentExtension tool shape", async (t) => {
  const { dir, m } = await setup(t);
  await m.close();
  const root = dir + "/standalone";
  await mkdir(root + "/check", { recursive: true });
  const file = root + "/check/SKILL.md";
  await writeFile(
    file,
    "---\nname: check\ndescription: Directory skill\n---\nUnique body.",
  );
  const manager = await openPlugins(dir, { skillRoots: [root] });
  const tools = [];
  pluginExtension(manager).init({
    registerTool(tool) {
      tools.push(tool);
    },
    contributeSystemPrompt(fn) {
      assert.match(fn(), /Directory skill/);
      assert.doesNotMatch(fn(), /Unique body/);
    },
  });
  const [tool] = tools;
  assert.equal(tool.def.name, "skill");
  assert.match(
    (await tool.impl.execute({}, { name: "check" })).text,
    /Unique body/,
  );
  await rm(file);
  await manager.refreshSkills();
  await assert.rejects(
    tool.impl.execute({}, { name: "check" }),
    /SKILL_UNAVAILABLE/,
  );
  assert.equal(manager.turn().prompt, "");
  await manager.close();
});
test("network broker and explicit approval both required", async (t) => {
  const host = {};
  const { m } = await setup(t, host);
  await m.install(bundle());
  await m.enable("demo", true);
  await assert.rejects(m.connect("demo", "demo.api"), /NO_NETWORK_BROKER/);
  host.request = () => assert.fail("must not connect");
  await assert.rejects(m.connect("demo", "demo.api"), /DENIED/);
});

test("manifest cannot grant host capabilities", async (t) => {
  const { m } = await setup(t);
  await assert.rejects(m.install(bundle({ hostCapabilities: ["phone"] })));
});
test("approved tool args are frozen across asynchronous permission UI", async (t) => {
  const host = mock("http");
  const { m } = await setup(t, host);
  await m.install(bundle());
  await m.enable("demo", true);
  await m.connect("demo", "demo.api");
  const tool = m.turn().tools[1];
  const args = { query: "original" };
  let seen;
  const send = host.request;
  host.request = (url, init) => {
    if (init.body) seen = JSON.parse(init.body).params.arguments;
    return send(url, init);
  };
  const pending = tool.execute(args);
  args.query = "edited";
  await pending;
  assert.deepEqual(seen, { query: "original" });
  await m.disconnect("demo", "demo.api");
  await assert.rejects(tool.execute({}));
  await m.close();
});
test("uninstall while approving prevents all network traffic", async (t) => {
  const host = mock("http");
  const { m } = await setup(t, host);
  await m.install(bundle());
  await m.enable("demo", true);
  host.approve = async ({ id }) => {
    await m.uninstall("demo");
    return { id, allow: true };
  };
  await assert.rejects(m.connect("demo", "demo.api"));
  assert.deepEqual(host.calls, []);
});

import { createHash } from "node:crypto";
import { parsePluginArchive } from "./official.generated.mjs";
test("market pages, verified install, failed update keeps active version, update disables", async (t) => {
  let version = "1.0.0",
    bad = false;
  const summary = () => ({
    name: "demo",
    version,
    tags: [{ key: "code", displayName: "Code" }],
  });
  const market = {
    listMarketplace: async ({ cursor }) =>
      cursor
        ? { plugins: [summary()] }
        : { plugins: [], nextCursor: "2", hasMore: true },
    getMarketplace: async () => ({ plugin: { summary: summary() } }),
    downloadAuthorized: async () => {
      const bytes = bundle({ version });
      return {
        bytes,
        expiresAtMs: Date.now() + 30000,
        package: {
          name: "demo",
          version,
          archiveSha256: bad
            ? "bad"
            : createHash("sha256").update(bytes).digest("hex"),
          contentDigest: parsePluginArchive(bytes).digest.contentDigest,
        },
      };
    },
  };
  const { m } = await setup(t, { market });
  assert.equal((await m.market.catalog()).tags[0].key, "code");
  await m.market.install("demo", version);
  await m.enable("demo", true);
  version = "1.1.0";
  bad = true;
  await assert.rejects(m.market.install("demo", version), /ARCHIVE_MISMATCH/);
  assert.equal(m.list()[0].enabled, true);
  bad = false;
  await m.market.install("demo", version);
  assert.equal(m.list()[0].version, version);
  assert.equal(m.list()[0].enabled, false);
});

const { accountSession } = await import(
  process.env.TEST_BUNDLE === "1"
    ? "./bunny-account.generated.mjs"
    : "./account.mjs"
);
function accountFixture() {
  let count = 0,
    signed = true;
  const panel = () => ({
    scene: 2,
    days: Array.from({ length: 7 }, (_, i) => ({
      day_no: i + 1,
      points: 4,
      status: i === 0 ? (count ? 3 : 2) : 1,
      is_today: i === 0,
    })),
  });
  const gateway = {
    getSigninPanel: async () => panel(),
    claimSignin: async () => {
      count++;
      return {
        claim_id: "fake",
        claim_result: 1,
        day_no: 1,
        points: 4,
        expire_at_ms: Date.now() + 60000,
        panel: panel(),
      };
    },
  };
  const core = {
    getStatus: async () => ({ status: signed ? "authenticated" : "anonymous" }),
    cancelLogin: async () => {},
    logout: async () => {
      signed = false;
    },
  };
  const usage = {
    getUsageQuota: async () => ({
      signedIn: true,
      creditBalance: "0",
      subscriptionType: "mplan",
      private: "omit",
    }),
    getUsageSummary: async () => ({ days: [] }),
  };
  return {
    session: accountSession(core, {
      gateway,
      usage,
      readPlan: async () => "token_plan",
    }),
    count: () => count,
    usage,
  };
}
test("manual check-in coalesces and never auto claims", async () => {
  const { session, count } = accountFixture();
  assert.equal((await session.status()).plan, "token_plan");
  assert.equal(count(), 0);
  const both = await Promise.all([session.checkIn(), session.checkIn()]);
  assert.equal(both[0].points, 4);
  assert.equal((await session.status()).streak, 1);
  assert.equal((await session.checkIn()).status, "already-claimed");
  assert.equal(count(), 1);
});
test("balance zero remains valid, partial results and logout", async () => {
  const { session, usage } = accountFixture();
  usage.getUsageSummary = async () => {
    throw Error();
  };
  const d = await session.usage();
  assert.equal(d.creditBalance, "0");
  assert.equal(d.private, undefined);
  assert.equal(d.summary, undefined);
  await session.logout();
  assert.deepEqual(await session.usage(), { signedIn: false });
  await assert.rejects(session.checkIn(), /LOGIN_REQUIRED/);
});
test("login only projects the verification prompt and coalesces requests", async () => {
  const prompts = [];
  const session = accountSession(
    {
      login: async ({ onDeviceAuthorization }) =>
        onDeviceAuthorization({
          verificationUri: "https://example.org/",
          userCode: "TEST",
          expiresInSec: 30,
        }),
    },
    {
      allowedOrigins: ["https://example.org"],
      openVerification: (p) => prompts.push(p),
    },
  );
  await Promise.all([session.login(), session.login()]);
  assert.equal(prompts.length, 1);
  assert.deepEqual(Object.keys(prompts[0]).sort(), [
    "expiresAtMs",
    "url",
    "userCode",
  ]);
});

test("manual account switch persists and invalidates stale reads", async (t) => {
  const { dir } = await setup(t);
  const { profileManager } = await import(
    process.env.TEST_BUNDLE === "1"
      ? "./bunny-account.generated.mjs"
      : "./account.mjs"
  );
  let resolve;
  const make = (id) => ({
    login: async () => {},
    status: async () => ({ authenticated: true }),
    usage: () =>
      new Promise((r) => {
        resolve = r;
      }),
    checkIn: async () => id,
    logout: async () => {},
  });
  const m = await profileManager(dir, make);
  await m.login("A");
  const { active: a } = await m.status();
  await m.login("B");
  const usage = m.usage();
  await m.select(a);
  resolve({ creditBalance: "55" });
  await assert.rejects(usage, /ACCOUNT_CHANGED/);
  assert.equal(await (await profileManager(dir, make)).checkIn(), a);
  await m.logout();
  assert.equal((await m.status()).profiles.length, 1);
  await assert.rejects(m.checkIn(), /LOGIN_REQUIRED/);
});

const { profileManager, SubscriptionRejected } = await import(
  process.env.TEST_BUNDLE === "1"
    ? "./bunny-account.generated.mjs"
    : "./account.mjs"
);
async function routeFixture(t) {
  const { dir } = await setup(t);
  const make = (id) => ({
    login: async () => {},
    checkIn: async () => id,
    status: async () => ({ authenticated: true }),
  });
  const m = await profileManager(dir, make);
  for (const label of ["A", "B", "C"]) await m.login(label);
  const [a, b, c] = (await m.status()).profiles.map((p) => p.id);
  await m.select(a);
  return { m, a, b, c, reopen: () => profileManager(dir, make) };
}
const request = { model: "demo", eligible: async () => true };
test("routing opt-in, persisted backup priority and independent check-in", async (t) => {
  const { m, a, b, c, reopen } = await routeFixture(t);
  const calls = [];
  const attempt = async ({ id }) => {
    calls.push(id);
    if (id === a) throw new SubscriptionRejected(1400010161);
    return "ok";
  };
  await assert.rejects(
    m.runSubscription({ ...request, attempt }),
    SubscriptionRejected,
  );
  assert.deepEqual(calls, [a]);
  await assert.rejects(m.configureRouting(true, [a, a]));
  await m.configureRouting(true, [a, c, b]);
  const restored = await reopen();
  const reply = await restored.runSubscription({ ...request, attempt });
  assert.deepEqual(reply, { result: "ok", profileId: c, switched: true });
  await restored.runSubscription({ ...request, attempt });
  assert.deepEqual(calls, [a, a, c, c]);
  assert.equal(await restored.checkIn(), a);
});
test("ignore transport errors, auth, throttling and already committed responses", async (t) => {
  const { m, a, b } = await routeFixture(t);
  await m.configureRouting(true, [a, b]);
  for (const code of [401, 429, 50111, 50150, 50112, 50151, 50110, 0]) {
    const seen = [];
    await assert.rejects(
      m.runSubscription({
        ...request,
        attempt: async ({ id, commit }) => {
          seen.push(id);
          if (code === 50110) commit();
          throw code ? new SubscriptionRejected(code) : Error("余额不足");
        },
      }),
    );
    assert.deepEqual(seen, [a]);
  }
});
test("unavailable backup skipped, all exhausted pauses, no replay", async (t) => {
  const { m, a, b, c } = await routeFixture(t);
  await m.configureRouting(true, [a, b, c]);
  const calls = [];
  const run = () =>
    m.runSubscription({
      model: "demo",
      eligible: async (id) => id !== b,
      attempt: async ({ id }) => {
        calls.push(id);
        throw new SubscriptionRejected(2067);
      },
    });
  await assert.rejects(run(), /SUBSCRIPTION_PAUSED/);
  await assert.rejects(run(), /SUBSCRIPTION_PAUSED/);
  assert.deepEqual(calls, [a, c]);
});
test("cancel or manual profile change stops fallback", async (t) => {
  const { m, a, b } = await routeFixture(t);
  await m.configureRouting(true, [a, b]);
  for (const cancel of [true, false]) {
    const ctl = new AbortController();
    const calls = [];
    await assert.rejects(
      m.runSubscription({
        ...request,
        signal: ctl.signal,
        attempt: async ({ id }) => {
          calls.push(id);
          if (cancel) ctl.abort();
          else await m.select(b);
          throw new SubscriptionRejected(42212);
        },
      }),
      cancel ? /abort/i : /ACCOUNT_CHANGED/,
    );
    assert.deepEqual(calls, [a]);
  }
});

test("MMX and ASR share explicit source, never silently fall back", async (t) => {
  const { dir } = await setup(t);
  const m = await profileManager(dir, (id) => ({
    login: async () => {},
    authenticated: async () => true,
  }));
  const broker = {
    hasCustomKey: async () => true,
    supportsAccount: async (id, kind) => kind === "asr",
    account: (id) => id,
    custom: () => 42,
  };
  assert.equal((await m.mediaAccess("mmx", broker)).source, "custom");
  await m.setMediaSource("account");
  await assert.rejects(
    (await m.mediaAccess("asr", broker)).dispatch(),
    /LOGIN_REQUIRED/,
  );
  await m.login("A");
  await assert.rejects(
    (await m.mediaAccess("mmx", broker)).dispatch(),
    /SERVICE_UNAVAILABLE/,
  );
  const old = await m.mediaAccess("asr", broker);
  assert.equal(typeof (await old.dispatch()), "string");
  await m.login("B");
  await assert.rejects(old.dispatch(), /ACCOUNT_CHANGED/);
  await m.setMediaSource("custom");
  for (const key of ["mmx", "asr"])
    assert.equal(await (await m.mediaAccess(key, broker)).dispatch(), 42);
});
