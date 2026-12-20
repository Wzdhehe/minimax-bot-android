// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { mobilePlugins } from "./mobile.generated.mjs";
import { parsePluginArchive } from "./official.generated.mjs";

const md =
  "---\nname: review\ndescription: Inspect data\n---\nUnique test body.";
function plugin(version = "1.0.0", extra = {}) {
  const manifest = {
    schemaVersion: 1,
    name: "demo",
    version,
    author: "Test",
    description: "Inspect files",
    icon: "icon.png",
    category: "Other",
    exampleQueries: [],
    apps: [],
    mcpServers: [],
    skills: ["skills/review/SKILL.md"],
  };
  return Buffer.from(
    zipSync(
      {
        ".minimax-plugin/plugin.json": strToU8(JSON.stringify(manifest)),
        "icon.png": strToU8("icon"),
        "skills/review/SKILL.md": strToU8(md),
        ...extra,
      },
      { level: 0 },
    ),
  );
}
const install = (kind, buf, extra = {}) => ({
  op: "install",
  kind,
  bytes: buf.toString("base64"),
  ...extra,
});
const enabled = (id, value = true) => ({ op: "enable", id, enabled: value });
test("SQLite plugin lifecycle and revoked turns", async () => {
  const db = new DatabaseSync(":memory:");
  let m = await mobilePlugins(db);
  assert.equal(m.turn(), null);
  const { id } = await m.request(install("local", plugin()));
  assert.equal(m.turn(), null);
  await m.request(enabled(id));
  m = await mobilePlugins(db);
  const turn = m.turn();
  assert.match(turn.prompt, /demo:review/);
  assert.doesNotMatch(turn.prompt, /Unique test body/);
  assert.match(turn.read({ name: "demo:review" }), /Unique test body/);
  await m.request({ ...enabled(id, false), name: "demo:review" });
  assert.equal(m.turn(), null);
  assert.match(turn.read({ name: "demo:review" }), /SKILL_UNAVAILABLE/);
  await m.request({ ...enabled(id), name: "demo:review" });
  assert.match(turn.read({ name: "demo:review" }), /SKILL_UNAVAILABLE/);
  assert.match(m.turn().read({ name: "demo:review" }), /Unique test body/);
  assert.doesNotMatch(
    JSON.stringify(await m.request({ op: "skills" })),
    /Unique test body|bytes|epoch/,
  );
  await m.request({ op: "delete", id });
  assert.deepEqual((await m.request({ op: "list" })).items, []);
});
test("builtin, user import and collision", async () => {
  const m = await mobilePlugins(new DatabaseSync(":memory:"));
  await m.request(enabled("skill:code-review"));
  assert.match(m.turn().prompt, /code-review/);
  await assert.rejects(m.request({ op: "delete", id: "skill:code-review" }));
  const a = install("user", Buffer.from(md));
  const { id } = await m.request(a);
  await assert.rejects(m.request(a), /CONFLICT/);
  await m.request(enabled(id));
  assert.match(m.turn().read({ name: "review" }), /Unique test body/);
  await m.request({ op: "delete", id });
  assert.doesNotMatch(m.turn().prompt, /skill:\/\/mobile\/review/);
});
test("authorized update bound to installed version, bad digest and database rollback", async () => {
  const db = new DatabaseSync(":memory:");
  const m = await mobilePlugins(db);
  const market = (version) => {
    const bytes = plugin(version);
    return install("market", bytes, {
      name: "demo",
      version,
      expires: Date.now() + 60000,
      sha: createHash("sha256").update(bytes).digest("hex"),
      digest: parsePluginArchive(bytes).digest.contentDigest,
    });
  };
  const { id } = await m.request({...market("1.0.0"), previous:null});
  await m.request(enabled(id));
  const update = { ...market("2.0.0"), previous: "1.0.0" };
  for (const change of [
    { expires: 1 },
    { sha: "oops" },
    { digest: "bad" },
    { previous: "0.1.0" },
  ])
    await assert.rejects(m.request({ ...update, ...change }));
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'full'); END",
  );
  await assert.rejects(m.request(update));
  assert.ok(m.turn());
  assert.equal((await m.request({ op: "list" })).items[0].version, "1.0.0");
  db.exec("DROP TRIGGER fail");
  await m.request(update);
  assert.equal(m.turn(), null);
  assert.equal((await m.request({ op: "list" })).items[0].version, "2.0.0");
  db.exec("UPDATE bunny_mobile_plugins_v1 SET checksum='bad'");
  const recovered = await mobilePlugins(db);
  assert.deepEqual((await recovered.request({ op: "list" })).broken, [id]);
  await recovered.request({ op: "delete", id });
});
test("path traversal, size and corrupt manifest fail closed", async () => {
  const m = await mobilePlugins(new DatabaseSync(":memory:"));
  for (const extra of [
    { "../bad": strToU8("x") },
    { bomb: new Uint8Array(4194305) },
    { ".minimax-plugin/plugin.json": strToU8("{}") },
  ])
    await assert.rejects(m.request(install("local", plugin("1.0.0", extra))));
});
test("real coordinator exposes skill only to main and task; no implicit body", async () => {
  const { coordinate } =
    await import("../android-node-probe/bunny-actions.mjs");
  const m = await mobilePlugins(new DatabaseSync(":memory:"));
  const { id } = await m.request(install("user", Buffer.from(md)));
  await m.request(enabled(id));
  const model = {
    providerId: "p",
    modelId: "m",
    apiFormat: "openai-completions",
    efforts: [],
    contextWindow: 200000,
    maxTokens: 1000,
  };
  for (const role of ["assistant", "task", "child"]) {
    const requests = [];
    const client = {
      async stream({ request, onEvent }) {
        requests.push(request);
        const delta =
          role !== "child" && requests.length === 1
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: "t1",
                    function: { name: "skill", arguments: '{"name":"review"}' },
                  },
                ],
              }
            : { content: "done" };
        onEvent({ choices: [{ delta }] });
      },
    };
    await coordinate(
      { id: "run", role, model, read: false, worker: null },
      {
        mobileSkills: m.turn(),
        client,
        input: [{ role: "user", content: "Review project" }],
        check() {},
      },
      () => {},
    );
    assert.equal(
      requests[0].tools.some((t) => t.function.name === "skill"),
      role !== "child",
    );
    assert.doesNotMatch(JSON.stringify(requests[0]), /Unique test body/);
    if (role !== "child") {
      assert.match(JSON.stringify(requests[0]), /available_skills/);
      assert.match(JSON.stringify(requests[1]), /Unique test body/);
    }
  }
});

test("catalog version comparison, invalid YAML, symlinks and incompatible versions", async () => {
  const m = await mobilePlugins(new DatabaseSync(":memory:"));
  const versions = async () =>
    (
      await m.request({
        op: "versions",
        entries: [
          { name: "demo", version: "2.0.0" },
          { name: "test", version: "not-semver" },
        ],
      })
    ).items.map((e) => e.action);
  assert.deepEqual(await versions(), ["install", "unavailable"]);
  await assert.rejects(
    m.request(install("user", Buffer.from("---\nname: [\n---\nBody"))),
  );
  await assert.rejects(m.request(install("local", plugin("!"))));
  const symlink = plugin();
  const offset = symlink.indexOf(Buffer.from([80, 75, 1, 2]));
  symlink.writeUInt32LE(0xa1ff0000, offset + 38);
  await assert.rejects(m.request(install("local", symlink)));
  await m.request(install("local", plugin()));
  assert.deepEqual(await versions(), ["local", "unavailable"]);
});
test("local upgrade cannot replace a different plugin or replay an old version", async () => {
  const m = await mobilePlugins(new DatabaseSync(":memory:"));
  const { id } = await m.request(install("local", plugin()));
  await m.request(enabled(id));
  const update = install("local", plugin("1.1.0"), {
    previous: "1.0.0",
    name: "demo",
  });
  await assert.rejects(m.request({ ...update, name: "other" }), /CONFLICT/);
  assert.ok(m.turn());
  await m.request(update);
  assert.equal(m.turn(), null);
  await assert.rejects(m.request(update), /CONFLICT/);
});

test("only enabled skill scripts with a bounded source are readable", async () => {
  const db = new DatabaseSync(":memory:");
  const m = await mobilePlugins(db);
  await m.request(install("local", plugin("1.0.0",{
    "skills/review/scripts/sum.py":strToU8("print(42)"),
    "skills/review/scripts/no.js":strToU8("ignored"),
    "skills/review/scripts/long.sh":strToU8("x".repeat(65537)),
  })));
  await m.request(enabled("plugin:demo"));
  assert.ok((await m.request({op:"skills"})).items.every(s=>!("scripts" in s)));
  const t=m.turn();
  assert.deepEqual(JSON.parse(t.read({name:"demo:review"})).ubuntu_scripts,["sum.py"]);
  assert.equal(t.script("demo:review","sum.py"),"print(42)");
  assert.equal(t.script("demo:review","../sum.py"),undefined);
  await m.request(enabled("plugin:demo",false));
  assert.equal(t.script("demo:review","sum.py"),undefined);
  db.close();
});

test('only the enabled skill can resolve its helper and resources, absent from the model body',async()=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  await m.request(install('local',plugin('1.0.0',{
    'skills/review/scripts/main.py':strToU8('import helper'),
    'skills/review/scripts/lib/helper.py':strToU8('x=42'),
    'skills/review/requirements.txt':strToU8('openpyxl==3.1.5'),
    'skills/review/templates/data.json':strToU8('["TEMPLATE_SENTINEL"]'),
    'skills/review/assets/icon.png':new Uint8Array([0,2,255]),
    'other/ignored.txt':strToU8('unrelated'),
  })));
  await m.request(enabled('plugin:demo'));
  const t=m.turn();
  const b=t.bundle('demo:review','main.py');
  assert.deepEqual(b.files.map(f=>f.path),['assets/icon.png','requirements.txt','scripts/lib/helper.py','templates/data.json']);
  assert.equal(b.source,'import helper');
  assert.equal(t.bundle('demo:review','../main.py'),undefined);
  assert(!t.read({name:'demo:review'}).includes('TEMPLATE_SENTINEL'));
  assert((await m.request({op:'skills'})).items.every(item=>!('resources' in item)));
  await m.request(enabled('plugin:demo',false));
  assert.equal(t.bundle('demo:review','main.py'),undefined);
  db.close();
});

test("repository discovery scopes plugins and standalone skills, confirms exact contents and defaults off",async()=>{
  const db=new DatabaseSync(":memory:"), m=await mobilePlugins(db);
  const bytes=Buffer.from(zipSync({
    "repo-sha/examples/tool/plugin.json":strToU8(JSON.stringify({$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",name:"portable",version:"1.0.0",description:"Test"})),
    "repo-sha/examples/tool/skills/review/SKILL.md":strToU8(md),
    "repo-sha/examples/other/.minimax-plugin/plugin.json":strToU8("{}"),
    "repo-sha/another/SKILL.md":strToU8(md),
  })).toString("base64");
  const spec={op:"repository",kind:"local",subdir:"examples",bytes};
  assert.deepEqual((await m.request(spec)).items,["other","tool"]);
  await assert.rejects(m.request({...spec,path:"../another"}));
  await assert.rejects(m.request({...spec,subdir:"missing"}),/NO_MATCH/);
  for (const [kind,path] of [["local","tool"],["user","tool/skills/review"]]){
    const choice={...spec,kind,path};
    const preview=await m.request(choice);
    assert.equal(m.turn(),null);
    await assert.rejects(m.request({...choice,confirm:"wrong"}),/CONFLICT/);
    const approved={...choice,confirm:preview.digest};
    assert.ok((await m.request(approved)).id);
    await assert.rejects(m.request(approved),/CONFLICT/);
    assert.equal(m.turn(),null);
  }
  db.close();
});
