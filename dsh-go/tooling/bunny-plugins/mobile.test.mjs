// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { mobilePlugins } from "./mobile.generated.mjs";
import { parsePluginArchive } from "./official.generated.mjs";

async function loadSkill(turn, name='demo:review') {
  const args = {name};
  const result = await turn.load(args, read => read(args));
  assert.equal(JSON.parse(result).ok, true);
}
const md =
  "---\nname: review\ndescription: Inspect data\n---\nUnique test body.";
function plugin(version = "1.0.0", extra = {}, fields = {}) {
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
    ...fields,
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
  assert.deepEqual((await recovered.request({op:"versions",entries:[{name:"demo",version:"2.0.0"}]})).items,
    [{action:"unavailable",reason:"broken"}]);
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
  await loadSkill(m.turn("upgrade"));
  await assert.rejects(m.request({ ...update, name: "other" }), /CONFLICT/);
  assert.deepEqual(m.turn("upgrade").loadedSkills(),["demo:review"]);
  assert.ok(m.turn());
  await m.request(update);
  assert.equal(m.turn(), null);
  await m.request(enabled(id));
  assert.deepEqual(m.turn("upgrade").loadedSkills(),[]);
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
  await loadSkill(t);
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
  await loadSkill(t);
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

test("read-only files work without scripts, are bounded, and expire on revocation",async()=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin('1.0.0',{
    'skills/review/references/help.md':strToU8('one\n二\nthree'),
    'skills/review/assets/logo.png':new Uint8Array([0,255]),
  })));
  await m.request(enabled(id));
  const turn=m.turn(), name='demo:review';
  const read=(path,more={})=>JSON.parse(turn.file('skill_read_file',{name,path,...more}));
  assert.equal(read('SKILL.md').error,'SKILL_REQUIRED');
  await loadSkill(turn);
  assert.deepEqual(JSON.parse(turn.file('skill_list_files',{name})).files,['SKILL.md','assets/logo.png','references/help.md']);
  assert.equal(read('references/help.md',{offset:2,limit:1}).content,'二');
  assert.equal(read('references/help.md',{offset:2,limit:1}).next_offset,3);
  assert.equal(read('assets/logo.png').error,'binary_entry');
  for(const path of ['../SKILL.md','/etc/passwd','references/../SKILL.md','references\\help.md'])assert.equal(read(path).ok,false);
  assert.equal(read('SKILL.md',{limit:201}).ok,false);
  assert.match(read('SKILL.md').content,/Unique/);
  await m.request(enabled(id,false));
  assert.equal(read('SKILL.md').error,'SKILL_UNAVAILABLE');
});

test("upgrade preserves disabled skills and announces newly bundled scripts after restart",async()=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  const {id}=await m.request(install('local',plugin()));
  await m.request(enabled(id));
  await m.request({...enabled(id,false),name:'demo:review'});
  await m.request(install('local',plugin('2.0.0',{'skills/review/scripts/report.py':strToU8('print(1)')}),{previous:'1.0.0',name:'demo'}));
  const reopened=await mobilePlugins(db);
  const info=(await reopened.request({op:'list'})).items[0];
  assert.equal(info.enabled,false);
  assert.deepEqual(info.added,['demo:review/report.py']);
  await reopened.request(enabled(id));
  assert.equal(reopened.turn(),null);
  await reopened.request({...enabled(id),name:'demo:review'});
  assert.ok(reopened.turn());
});

test("publication prepares privately, compensates sync and DB failures, quarantines failed restore",async()=>{
  const db=new DatabaseSync(':memory:');
  let active=[],fail=0,wait;
  const m=await mobilePlugins(db,true,async snapshot=>{
    active=snapshot;
    if(wait)await wait.promise;
    if(fail){fail--;throw Error('sync');}
  });
  fail=1;
  await assert.rejects(m.request(install('local',plugin())),/PLUGIN_SYNC_FAILED/);
  assert.deepEqual(active,[]);
  assert.equal((await m.request({op:'list'})).items.length,0);
  const {id}=await m.request(install('local',plugin()));
  wait=Promise.withResolvers();
  const change=m.request(enabled(id));
  await new Promise(r=>setImmediate(r));
  assert.equal(m.available(),false);
  assert.equal(m.turn(),null);
  wait.resolve();wait=null;
  await change;
  const prev=m.turn();
  db.exec("CREATE TRIGGER reject BEFORE INSERT ON bunny_mobile_plugins_v1 BEGIN SELECT RAISE(ABORT,'full'); END");
  await assert.rejects(m.request(enabled(id,false)),/full/);
  assert.ok(active[0].enabled && m.turn());
  db.exec('DROP TRIGGER reject');
  fail=1;
  await assert.rejects(m.request(install('local',plugin('2.0.0'),{name:'demo',previous:'1.0.0'})),/PLUGIN_SYNC_FAILED/);
  assert.equal((await m.request({op:'list'})).items[0].version,'1.0.0');
  fail=2;
  await assert.rejects(m.request({op:'delete',id}),/RUNTIME_RECOVERY_REQUIRED/);
  assert.equal(m.turn(),null);
  assert.equal(JSON.parse(prev.read({name:'demo:review'})).ok,false);
  assert.equal((await m.request({op:'list'})).items.length,1);
  assert.ok(active[0].enabled && (await mobilePlugins(db)).turn());
});

test('SQLite market cache excludes download grants and preserves last good page',async()=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db);
  const entry={name:'demo',version:'1.0.0',capabilities:{skill_count:2,secret:'forbidden'},token:'forbidden'};
  const query={op:'marketPage',cursor:''};
  await m.request({...query,page:{plugins:[entry],download_url:'forbidden'}});
  await assert.rejects(m.request({...query,page:{plugins:[],has_more:true}}));
  const result=await (await mobilePlugins(db)).request(query);
  assert.equal(result.page.plugins[0].capabilities.skill_count,2);
  assert.doesNotMatch(JSON.stringify(result),/forbidden/);
  for(let i=0;i<25;i++)await m.request({...query,cursor:String(i),page:{plugins:[]}});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bunny_market_public_v1').get().n,20);
  assert.ok((await m.request(query)).page);
});

test('coordinator routes skill file tools through hooks and skill_run through Ubuntu planning',async()=>{
  const {coordinate}=await import('../android-node-probe/bunny-actions.mjs');
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin('1.0.0',{
    'skills/review/references/help.md':strToU8('fixture-reference'),
    'skills/review/scripts/report.py':strToU8('print(42)'),
  })));
  await m.request(enabled(id));
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:64000};
  for(const role of ['assistant','task']){
    let step=0,hooks=0,planned=0;
    const run={role,model,id:'run',permissionMode:'bypassPermissions',source:{kind:role,sessionId:'s'}};
    if(role==='task')run.ubuntu={tools:[{name:'ubuntu_skill',description:'offline',parameters:{type:'object'}}],
      async plan(p){planned++;assert.equal(p.action,'ubuntu_skill');return 'version';},execute:assert.fail};
    const actions=[['skill',{name:'demo:review'}],['skill_list_files',{name:'demo:review'}],['skill_read_file',{name:'demo:review',path:'references/help.md'}]];
    if(role==='task') actions.push(['skill_run',{skill:'demo:review',script:'report.py'}]);
    if(role==='task') actions.unshift(['skill_run',{skill:'demo:review',script:'report.py'}]);
    await coordinate(run,{mobileSkills:m.turn(role),check(){},input:[{role:'user',content:'use skill'}],
      toolRuntime:{listTools:()=>[],skill(p,ctx,read){hooks++;return read(p);}},
      client:{async stream({request,onEvent}){
        assert.equal(request.tools.some(t=>t.function.name==='skill_run'),role==='task');
        assert.ok(!request.tools.some(t=>t.function.name==='ubuntu_skill'));
        if(role==='task' && step===1) assert.match(JSON.stringify(request.messages),/SKILL_REQUIRED/);
        if(step===(role==='task'?4:3))assert.match(JSON.stringify(request.messages),/fixture-reference/);
        const a=actions[step++];
        const delta=a?{tool_calls:[{index:0,id:'call'+step,function:{name:a[0],arguments:JSON.stringify(a[1])}}]}:{content:'done'};
        onEvent({choices:[{delta}]});
      }}},()=>{});
    assert.equal(hooks,3);
    if(role==='task'){assert.equal(planned,1);assert.equal(run.ask.permission.action,'ubuntu_skill');}
  }
});

test("runtime publication excludes concurrent tool calls and refuses to mutate a busy host",{timeout:5000},async()=>{
  const {pluginPublication}=await import('../android-node-probe/bunny-plugin-publication.mjs');
  const gate=Promise.withResolvers(),sync=Promise.withResolvers(),started=Promise.withResolvers();
  let m;
  const host=pluginPublication({listTools:()=>gate.promise,syncPlugins:()=>{started.resolve();return sync.promise;}},()=>m.available());
  m=await mobilePlugins(new DatabaseSync(':memory:'),true,host.publish);
  const running=host.guarded.listTools();
  await assert.rejects(m.request(install('local',plugin())),/PLUGIN_BUSY/);
  assert.ok(m.available());
  gate.resolve([]);await running;
  const pending=m.request(install('local',plugin()));
  await started.promise;
  assert.equal(m.available(),false);
  await assert.rejects(host.guarded.listTools(),/PLUGIN_BUSY/);
  sync.resolve();await pending;
  assert.deepEqual(await host.guarded.listTools(),[]);
});

test('Unicode reference fallback cannot grant a script bundle or leak into settings',async()=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin('1.0.0',{
    'skills/review/references/报价 说明.md':strToU8('按季度'),
    'skills/review/scripts/go.sh':strToU8('echo demo'),
  })));
  await m.request(enabled(id));
  const t=m.turn();
  await loadSkill(t);
  const page=JSON.parse(t.file('skill_read_file',{name:'demo:review',path:'references/报价 说明.md'}));
  assert.equal(page.content,'按季度');
  assert.equal(t.bundle('demo:review','go.sh'),undefined);
  assert.doesNotMatch(JSON.stringify(await m.request({op:'skills'})),/documents|base64/);
});

test("authorization expiring during publication restores the previous runtime",async t=>{
  const start=Date.now();
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const db=new DatabaseSync(':memory:');
  let active;
  const m=await mobilePlugins(db,true,async rows=>{active=rows;now+=2000;});
  const bytes=plugin();
  await assert.rejects(m.request(install('market',bytes,{
    name:'demo',version:'1.0.0',expires:start+1000,
    sha:createHash('sha256').update(bytes).digest('hex'),
    digest:parsePluginArchive(bytes).digest.contentDigest,
  })),/ARCHIVE_MISMATCH/);
  assert.deepEqual(active,[]);
  assert.equal((await m.request({op:'list'})).items.length,0);
});

test('standalone metadata must name the skill, never inherit the scratch directory',async()=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  await assert.rejects(m.request(install('user',Buffer.from('---\nname: valid\n---\ntext'))),/INVALID_SKILL/);
  for(const name of ['', '[]','123','false','null','{}','" "']){
    await assert.rejects(m.request(install('user',Buffer.from('---\nname: '+name+'\ndescription: test\n---\ntext'))),/INVALID_SKILL/);
  }
  assert.ok((await m.request(install('user',Buffer.from('---\nname: input\ndescription: test\n---\ntext')))).id);
});
test('mobile rejects unsupported transports from the runtime and explains the installed subset',async()=>{
  for(const [server,reason] of [
    [{type:'streamable-http',url:'https://example.org/api',headers:{'X-Public':'example'}},'MCP_HEADERS'],
    [{type:'streamable-http',url:'http://example.org/api'},'MCP_ENDPOINT'],
    [{type:'stdio',command:'example'},'stdio'],
  ]){
    const m=await mobilePlugins(new DatabaseSync(':memory:'),true);
    const manifest={schemaVersion:1,name:'demo',version:'1.0.0',author:'Test',description:'Demo',icon:'icon.png',category:'Other',exampleQueries:[],apps:[],skills:['skills/review/SKILL.md'],mcpServers:['tools.mcp.json']};
    await m.request(install('local',plugin('1.0.0',{
      '.minimax-plugin/plugin.json':strToU8(JSON.stringify(manifest)),
      'tools.mcp.json':strToU8(JSON.stringify({schemaVersion:1,mcpServers:{api:server}}))
    })));
    const [row]=(await m.request({op:'list'})).items;
    assert.ok(row.unsupported.includes(reason),JSON.stringify(row));
    assert.deepEqual(row.servers,[]);
    assert.deepEqual(m.runtimeSnapshot()[0].servers,[]);
  }
});

test('managed receipts are session scoped and revoked on reset, plugin change and restart',async()=>{
  const db=new DatabaseSync(':memory:');
  const m=await mobilePlugins(db), name='demo:review';
  const {id}=await m.request(install('local',plugin('1.0.0',{
    'skills/review/scripts/go.sh':strToU8('echo ok'),
  })));
  await m.request(enabled(id));
  const first=m.turn('one');
  assert.equal(first.bundle(name,'go.sh'),undefined);
  assert.equal(JSON.parse(first.read({name})).ok,true);
  assert.deepEqual(first.loadedSkills(),[]);
  await loadSkill(first);
  assert.deepEqual(m.turn('one').loadedSkills(),[name]);
  assert.equal(m.turn('one').bundle(name,'go.sh').source,'echo ok');
  assert.equal(m.turn('two').bundle(name,'go.sh'),undefined);
  assert.deepEqual((await mobilePlugins(db)).turn('one').loadedSkills(),[]);
  await loadSkill(m.turn('two'));
  m.clearSession('one');
  assert.equal(first.loaded(name),false);
  assert.deepEqual(m.turn('two').loadedSkills(),[name]);
  await m.request(enabled(id,false));
  await m.request(enabled(id));
  assert.deepEqual(m.turn('two').loadedSkills(),[]);
  assert.equal(JSON.parse(await first.load({name},read=>read({name}))).error,'SKILL_UNAVAILABLE');
  assert.deepEqual(m.turn('one').loadedSkills(),[]);
  db.close();
});

test('post-hook failure, fabricated response and reset during load cannot mint a skill receipt',async()=>{
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin()));
  await m.request(enabled(id));
  const t=m.turn('s'), args={name:'demo:review'};
  await assert.rejects(t.load(args,read=>{read(args);throw Error('denied');}),/denied/);
  await t.load(args,()=>JSON.stringify({ok:true,...args}));
  await t.load(args,read=>{const result=read(args);m.clearSession('s');return result;});
  assert.deepEqual(t.loadedSkills(),[]);
});

test('approval continuation checks the current session receipt before calling Ubuntu',async()=>{
  const {coordinate}=await import('../android-node-probe/bunny-actions.mjs');
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin('1.0.0',{
    'skills/review/scripts/go.sh':strToU8('echo ok'),
  })));
  await m.request(enabled(id));
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:64000};
  for (const reset of [false,true]) {
    const sessionId='resume'+reset;
    await loadSkill(m.turn(sessionId));
    if (reset) m.clearSession(sessionId);
    let executions=0, outcome;
    const run={role:'task',id:'resume',model,source:{kind:'task',sessionId},
      permission:{action:'ubuntu_skill',allow:true,requestId:'request',params:{skill:'demo:review',script:'go.sh'}},
      ubuntu:{tools:[],async execute(){executions++;return '{"ok":true}';}}};
    await coordinate(run,{sessionId,mobileSkills:m.turn(sessionId),check(){},
      input:[{role:'user',content:'yes'}],
      onPermissionOutcome(_id,status,result){outcome={status,...JSON.parse(result)};},
      client:{async stream({onEvent}){onEvent({choices:[{delta:{content:'done'}}]});}}},()=>{});
    assert.equal(executions,reset ? 0 : 1);
    assert.deepEqual(outcome,reset ? {status:'failed',ok:false,error:'SKILL_REQUIRED'} : {status:'executed',ok:true});
  }
});

test('skill and dependent call in one model response cannot open the gate',async()=>{
  const {coordinate}=await import('../android-node-probe/bunny-actions.mjs');
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  const {id}=await m.request(install('local',plugin()));
  await m.request(enabled(id));
  let step=0;
  const model={providerId:'p',modelId:'m',apiFormat:'openai-completions',contextWindow:64000};
  await coordinate({role:'assistant',id:'batch',model},{mobileSkills:m.turn('s'),check(){},
    input:[{role:'user',content:'test'}],client:{async stream({request,onEvent}){
      if(step++===0)onEvent({choices:[{delta:{tool_calls:['skill','skill_list_files'].map((name,index)=>({
        index,id:'c'+index,function:{name,arguments:'{"name":"demo:review"}'},
      }))}}]});
      else {
        assert.match(JSON.stringify(request.messages),/standalone_skill_step_required/);
        onEvent({choices:[{delta:{content:'done'}}]});
      }
    }}},()=>{});
  assert.equal(step,2);
  assert.deepEqual(m.turn('s').loadedSkills(),[]);
});

test('scoped overrides survive restart, fallback cannot inherit a receipt or replace a builtin', async () => {
  const db = new DatabaseSync(':memory:');
  let m = await mobilePlugins(db);
  const name = 'code-review';
  const add = async (scope, text) => {
    const data = Buffer.from(md.replace('review', name).replace('Unique test body.', text));
    const {id} = await m.request(install('user', data, {scope}));
    await m.request(enabled(id));
    return id;
  };
  await m.request(enabled('skill:code-review'));
  const globalId = await add(undefined, 'global fixture');
  const old = m.turn('id');
  await loadSkill(old,name);
  const assistantId = await add('assistant', 'assistant fixture');
  assert.equal(JSON.parse(old.read({name})).ok,false);
  await add('task','task fixture');
  await assert.rejects(add('assistant','duplicate'), /CONFLICT/);
  await assert.rejects(add('child','child'), /INVALID_SKILL/);
  m = await mobilePlugins(db);
  const main = m.turn('id'), task = m.turn('id','task');
  assert.match(main.read({name}), /assistant fixture/);
  assert.match(task.read({name}), /task fixture/);
  assert.match((await m.request({op:'view',name,id:globalId})).content,/global fixture/);
  await loadSkill(main,name);
  assert.deepEqual(task.loadedSkills(),[]);
  await loadSkill(task,name);
  await m.request(enabled(assistantId,false));
  assert.deepEqual(task.loadedSkills(),[name]);
  assert.deepEqual(m.turn('id').loadedSkills(),[]);
  assert.match(m.turn('id').read({name}), /global fixture/);
  await m.request({op:'delete',id:globalId});
  assert.doesNotMatch(m.turn('id').read({name}), /fixture/);
});

test('preview checks actual bytes, compares both directions and leaves live state intact', async () => {
  const m = await mobilePlugins(new DatabaseSync(':memory:'));
  const pack = (v,f) => plugin(v,{['skills/review/scripts/'+f]:strToU8('print(1)')});
  const {id} = await m.request(install('local',pack('1.0.0','old.py')));
  await m.request(enabled(id));
  const t=m.turn('worker','task');
  await loadSkill(t);
  const update=install('local',pack('2.0.0','new.py'),{name:'demo',previous:'1.0.0'});
  const plan=await m.request({...update,op:'previewUpdate'});
  assert.deepEqual(plan.added,['demo:review/new.py']);
  assert.deepEqual(plan.removed,['demo:review/old.py']);
  assert.deepEqual(plan.dependencies,['Ubuntu']);
  await assert.rejects(m.request({...update,expectedRevision:'bad'}),/CONFLICT/);
  assert.equal(t.bundle('demo:review','old.py').source,'print(1)');
  await m.request({...update,expectedRevision:plan.revision});
  assert.equal(t.bundle('demo:review','old.py'),undefined);
  await m.request(enabled(id));
  assert.deepEqual(m.turn('worker','task').loadedSkills(),[]);
});

test('official host capability versions are advisory only and required skills must exist', async () => {
  const m=await mobilePlugins(new DatabaseSync(':memory:'));
  await m.request(install('local',plugin()));
  const preview=requiredSkills=>m.request(install('local',plugin('2.0.0',{
    'bindings/demo.binding.json':strToU8(JSON.stringify({
      schemaVersion:1,bindingId:'inspect',logicalToolName:'inspect',
      hostCapability:{id:'desktop',version:2},requiredSkills,allowedSurfaces:['interactive'],
    })),
  },{hostBindings:['bindings/demo.binding.json']}),{op:'previewUpdate',name:'demo',previous:'1.0.0'}));
  await assert.rejects(preview(['missing']));
  const plan=await preview(['review']);
  assert.ok(plan.unsupported.includes('inspect → desktop v2 (review)'));
  assert.ok(plan.added.includes('inspect → desktop v2 (review)'));
});

test('pinned desktop cron adapter reads mobile SQLite pages and parses zoned dates', async t=>{
  const {createLocalMavisCronAdapter,parseOnceRunAtMs}=await import('./mobile.generated.mjs');
  const {createSchedules}=await import('../../runtime/minimax-bot-host/bunny-schedules.mjs');
  const {prepareCron}=await import('../android-node-probe/bunny-cron-tools.mjs');
  const db=new DatabaseSync(':memory:');
  let now=Date.UTC(2026,0,1);
  const schedules=createSchedules({db,now:()=>now,dispatch:async()=>({sessionId:'worker'})});
  t.after(async()=>{await schedules.close();db.close();});
  schedules.createLocalMavisCronAdapter=createLocalMavisCronAdapter;
  schedules.parseOnceRunAtMs=parseOnceRunAtMs;
  const propose=(name,args)=>prepareCron(schedules,name,args,{now,timezone:'Asia/Shanghai',hasWorker:true});
  const plan=args=>propose('cron_create',{cron_name:'report',prompt:'secret data',kind:'task',...args}).body;
  assert.equal(plan({at:'2026-01-01 09:00'}).runAtMs,now+3600000);
  assert.equal(plan({after:'1h30m'}).runAtMs,now+5400000);
  assert.throws(()=>plan({at:'2026-02-30 10:00'}),/invalid_schedule/);
  const job=schedules.handle({...plan({schedule:'1 8 * * *'}),requestId:'cron'});
  const history=(params={})=>propose('cron_read',{view:'runs',cron_id:job.id,limit:1,...params}).result;
  assert.throws(()=>history({cron_id:'other'}),/invalid_schedule/);
  await schedules.handle({op:'runNow',id:job.id,version:job.version});
  now+=60000;
  await schedules.tick();
  const page=await history();
  assert.equal(page.command,'cron sessions');
  assert.equal(page.response.hasMore,true);
  const [run]=page.response.sessions;
  assert.deepEqual(run,{runId:run.runId,sessionId:'worker',triggerSource:'scheduled',
    createdAt:now,deliveredAt:now,status:'delivered'});
  const cursor=page.response.nextCursor;
  assert.deepEqual(JSON.parse(Buffer.from(cursor,'base64url').toString()),{
    version:1,kind:'runs',scope:{cronId:job.id},createdAtMs:now,id:run.runId});
  const last=await history({cursor});
  assert.equal(last.response.sessions[0].triggerSource,'manual');
  assert.equal(last.response.hasMore,false);
  assert.doesNotMatch(JSON.stringify(page),/secret data/);
  await assert.rejects(history({cursor:'not-valid'}),/invalid_schedule/);
  const read=params=>propose('cron_read',{view:'list',limit:1,...params}).result;
  const other=schedules.handle({...plan({after:'2d'}),requestId:'later'});
  const list=await read({agent_name:'me'});
  assert.equal(list.command,'cron list');
  assert.equal(list.response.tasks[0].cronId,other.id);
  assert.equal(list.response.tasks[0].status,'active');
  assert.doesNotMatch(JSON.stringify(list),/secret data/);
  const next=list.response.nextCursor;
  assert.throws(()=>read({agent_name:'other'}),/invalid_schedule/);
  await assert.rejects(read({cursor:next}),/invalid_schedule/);
  await assert.rejects(read({cursor,agent_name:'bunny'}),/invalid_schedule/);
  schedules.handle({op:'pause',id:other.id,version:other.version});
  now++;
  schedules.handle({...plan({after:'30m'}),requestId:'newest'});
  const remaining=await read({agent_name:'bunny',cursor:next});
  assert.equal(remaining.response.tasks[0].cronId,job.id);
  assert.equal(remaining.response.hasMore,false);
  const detail=await propose('cron_read',{view:'detail',cron_id:other.id}).result;
  assert.equal(detail.command,'cron get');
  assert.equal(detail.response.task.prompt,'secret data');
  assert.equal(detail.response.task.status,'paused');
});

test("repository update binds host, path, revision and commit and disables the new version",async()=>{
  const db=new DatabaseSync(":memory:"), m=await mobilePlugins(db);
  const pack=(version,commit)=>({op:"repository",kind:"local",repo:"alice/repo",host:"github.com",commit:commit.repeat(40),path:"tool",
    bytes:Buffer.from(zipSync({
      "repo/tool/plugin.json":strToU8(JSON.stringify({$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",name:"portable",version,description:"Test"})),
      "repo/tool/skills/review/SKILL.md":strToU8(md)
    })).toString("base64")});
  const a=pack("1.0.0","a"),b=pack("2.0.0","b");
  const {id}=await m.request({...a,confirm:(await m.request(a)).digest});
  await m.request(enabled(id));
  const plan=await m.request(b);
  assert.equal(plan.previous,"1.0.0");
  const next={...b,confirm:plan.digest,expectedRevision:plan.revision};
  for(const bad of [{host:"gitlab.com"},{repo:"mallory/repo"},{expectedRevision:"stale"},{commit:a.commit}])
    await assert.rejects(m.request({...next,...bad}),/CONFLICT/);
  assert.equal((await m.request({op:"list"})).items[0].enabled,true);
  await m.request(next);
  const row=(await (await mobilePlugins(db)).request({op:"list"})).items[0];
  assert.equal(row.version,"2.0.0");
  assert.equal(row.enabled,false);
  assert.equal(row.git.commit,b.commit);
  await assert.rejects(m.request(next),/CONFLICT/);
  db.close();
});

test("official V1 marketplace restricts selection to declared roots, preserves order and never auto-installs",async()=>{
  const db=new DatabaseSync(":memory:"),m=await mobilePlugins(db);
  const a={name:"demo",path:"plugins/demo",deliveryTargets:["desktop"],installationPolicy:"DEFAULT_INSTALLED_UNREMOVABLE"};
  const b={name:"beta",path:"plugins/beta",deliveryTargets:["cloud"]};
  const pack=plugins=>({op:"repository",kind:"local",bytes:Buffer.from(zipSync({
    "repo/.minimax-plugin/marketplace.json":strToU8(JSON.stringify({schemaVersion:1,plugins})),
    "repo/plugins/demo/.minimax-plugin/plugin.json":strToU8('{"name":"demo"}'),
    "repo/plugins/beta/.minimax-plugin/plugin.json":strToU8('{"name":"beta"}'),
    "repo/examples/hidden/plugin.json":strToU8("{}")
  })).toString("base64")});
  const catalog=await m.request(pack([a,b]));
  assert.deepEqual(catalog.items,[a.path,b.path]);
  assert.deepEqual(catalog.targets[b.path],["cloud"]);
  await assert.rejects(m.request({...pack([a,b]),path:"examples/hidden"}));
  for(const invalid of [[a,a],[{...a,deliveryTargets:["android"]}],[{...a,path:"../demo"}],[{...b,name:"another"}],[{...b,url:"https://evil.example"}]])
    await assert.rejects(m.request(pack(invalid)),/INVALID_CATALOG/);
  assert.equal((await m.request({op:"list"})).items.length,0);
  db.close();
});

test("text-only repository import never follows symlinks or rejects unrelated link metadata",async()=>{
  const db=new DatabaseSync(":memory:"),m=await mobilePlugins(db);
  const scan=(link)=>{
    const zip=Buffer.from(zipSync({"r/CLAUDE.md":strToU8("AGENTS.md"),"r/demo/SKILL.md":strToU8(md)}));
    const marker=Buffer.from([80,75,1,2]);
    const offset=link?zip.lastIndexOf(marker):zip.indexOf(marker);
    zip.writeUInt32LE(0xa1ff0000,offset+38);
    return {op:"repository",kind:"user",path:"demo",bytes:zip.toString("base64")};
  };
  assert.equal((await m.request(scan(false))).name,"review");
  await assert.rejects(m.request(scan(true)),/INVALID_PACKAGE/);
  await assert.rejects(m.request({...scan(false),kind:"local"}),/INVALID_PACKAGE/);
  db.close();
});
