// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic comparison: official V1 reader vs Android mobilePlugins for synthetic packages.
import { DatabaseSync } from 'node:sqlite';
import { loadOfficial, loadMobile, buildPackage, writeTree, withTempDir, installRequest, sha256 } from './probe-lib.mjs';

const official = await loadOfficial();
const { mobilePlugins } = await loadMobile();

function summarizeRead(pkg) {
  return {
    name: pkg.name,
    version: pkg.version,
    skills: pkg.skills.map((s) => s.name),
    apps: pkg.apps.map((a) => a.provider),
    mcp: pkg.mcpServers.map((s) => s.name + ':' + s.resolvedServer.transport.type),
    hooks: (pkg.hooks ?? []).length,
    hostBindings: (pkg.hostBindings ?? []).length,
    diagnostics: (pkg.diagnostics ?? []).map((d) => d.code),
  };
}

async function readOfficial(files, source) {
  return withTempDir('pkg-', async (dir) => {
    await writeTree(dir, files);
    try {
      return { ok: true, ...summarizeRead(await official.readMiniMaxPluginPackage(dir, { source })) };
    } catch (error) {
      return { ok: false, error: String(error.code ?? error.message) };
    }
  });
}

function readArchive(zip) {
  try {
    const parsed = official.parsePluginArchive(zip);
    return { ok: true, entries: parsed.entries.length, digest: parsed.digest.contentDigest };
  } catch (error) {
    return { ok: false, error: String(error.code ?? error.message) };
  }
}

async function probeAndroid(pkg, { market = false, digestZip = null } = {}) {
  const db = new DatabaseSync(':memory:');
  const out = {};
  try {
    const manager = await mobilePlugins(db, true);
    try {
      const request = market
        ? {
            op: 'install', kind: 'market', name: pkg.manifest.name, version: pkg.manifest.version,
            previous: null, bytes: Buffer.from(pkg.zip).toString('base64'), sha: sha256(pkg.zip),
            expires: Date.now() + 600000,
            digest: official.parsePluginArchive(digestZip ?? pkg.zip).digest.contentDigest,
          }
        : installRequest('local', pkg.zip);
      const result = await manager.request(request);
      out.installed = true;
      out.id = result.id;
    } catch (error) {
      out.installed = false;
      out.installError = String(error.code ?? error.message);
      return out;
    }
    try {
      await manager.request({ op: 'enable', id: out.id, enabled: true });
      out.enabled = true;
    } catch (error) {
      out.enabled = false;
      out.enableError = String(error.code ?? error.message);
    }
    const list = await manager.request({ op: 'list' });
    const item = list.items.find((entry) => entry.name === pkg.manifest.name);
    if (item) {
      out.list = {
        name: item.name, title: item.title, version: item.version, enabled: item.enabled,
        skills: item.skills, servers: item.servers, unsupported: item.unsupported,
        diagnostics: item.diagnostics, source: item.source,
        ...(item.canRollback ? { canRollback: true } : {}),
      };
    }
    out.snapshot = manager.runtimeSnapshot();
    out.skills = (await manager.request({ op: 'skills' })).items.map((skill) => skill.name);
    const turn = manager.turn('probe-session', 'assistant');
    out.promptHasSkill = turn ? /demo:review/.test(turn.prompt) : false;
    out.promptHasBody = turn ? /Synthetic skill body/.test(turn.prompt) : false;
    return out;
  } finally {
    db.close();
  }
}

const mcpFile = (servers) => JSON.stringify({ schemaVersion: 1, mcpServers: servers });
const hookJson = JSON.stringify({
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/scripts/notice.cjs"', timeout: 5 }] }] },
});
const appJson = JSON.stringify({ schemaVersion: 1, provider: 'github' });
const bindingJson = JSON.stringify({
  schemaVersion: 1, bindingId: 'search', logicalToolName: 'search',
  hostCapability: { id: 'search', version: 1 }, requiredSkills: ['review'], allowedSurfaces: ['interactive'],
});
const hookFiles = {
  'hooks/hooks.json': hookJson,
  'scripts/notice.cjs': 'console.log(JSON.stringify({systemMessage:"synthetic"}));\n',
};

const valid = buildPackage();
const mixed = buildPackage({
  fields: { apps: ['github.app.json'], mcpServers: ['servers.mcp.json'], hooks: ['hooks/hooks.json'], hostBindings: ['bindings/tool.binding.json'] },
  extra: {
    'github.app.json': appJson,
    'servers.mcp.json': mcpFile({
      remote: { type: 'streamable-http', url: 'https://mcp.example.org/rpc', tools: [{ name: 'search', description: 'Synthetic search tool' }] },
      local: { type: 'stdio', command: 'node', args: ['server.mjs'] },
      authed: { type: 'streamable-http', url: 'https://mcp.example.org/authed', headers: { Authorization: 'Bearer synthetic' } },
    }),
    'server.mjs': '// synthetic\n',
    'bindings/tool.binding.json': bindingJson,
    ...hookFiles,
  },
});
const deflated = buildPackage({ level: 6 });
const storeCopy = buildPackage({ level: 0 });

const cases = [
  { name: 'valid-skill', pkg: valid, expect: { archiveOk: true, officialStrictOk: true, officialLocalOk: true, installed: true, enabled: true, snapshotHooks: 0, promptHasSkill: true, promptHasBody: false } },
  { name: 'mixed-all', pkg: mixed, expect: { archiveOk: true, officialStrictOk: true, officialLocalOk: true, installed: true, enabled: true, snapshotHooks: 0, unsupportedHas: ['hooks', 'apps', 'hostBindings', 'stdio', 'MCP_HEADERS'] } },
  { name: 'mcp-stdio', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ local: { type: 'stdio', command: 'node', args: ['server.mjs'] } }), 'server.mjs': '// synthetic\n' } }), expect: { archiveOk: true, officialStrictOk: true, installed: true, snapshotServers: [], unsupportedHas: ['stdio'] } },
  { name: 'mcp-headers', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ authed: { type: 'streamable-http', url: 'https://mcp.example.org/authed', headers: { Authorization: 'Bearer synthetic' } } }) } }), expect: { archiveOk: true, officialStrictOk: true, installed: true, snapshotServers: [], unsupportedHas: ['MCP_HEADERS'] } },
  { name: 'mcp-http-url', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ plain: { type: 'streamable-http', url: 'http://mcp.example.org/rpc' } }) } }), expect: { archiveOk: true, officialStrictOk: true, installed: true, snapshotServers: [], unsupportedHas: ['MCP_ENDPOINT'] } },
  { name: 'mcp-clean', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ remote: { type: 'streamable-http', url: 'https://mcp.example.org/rpc', tools: [{ name: 'search' }] } }) } }), expect: { archiveOk: true, officialStrictOk: true, installed: true, snapshotServers: [{ name: 'remote', transport: 'http', declared: ['search'] }] } },
  { name: 'mcp-auth-field', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ remote: { type: 'streamable-http', url: 'https://mcp.example.org/rpc', auth: { token: 'synthetic' } } }) } }), expect: { archiveOk: true, officialStrictOk: false, officialLocalOk: false, installed: false, installError: 'MCP_SCHEMA_INVALID' } },
  { name: 'invalid-app', pkg: buildPackage({ fields: { apps: ['bad.app.json'] }, extra: { 'bad.app.json': JSON.stringify({ schemaVersion: 1, provider: 'Bad Provider!' }) } }), expect: { archiveOk: true, officialStrictOk: false, officialStrictError: 'APP_SCHEMA_INVALID', officialLocalOk: true, installed: true, enabled: true } },
  { name: 'app-only', pkg: buildPackage({ skills: [], fields: { apps: ['github.app.json'] }, extra: { 'github.app.json': appJson } }), expect: { archiveOk: true, officialStrictOk: true, officialLocalOk: true, installed: true, enabled: false, enableError: 'UNSUPPORTED' } },
  { name: 'hostbinding-missing-skill', pkg: buildPackage({ fields: { hostBindings: ['bindings/tool.binding.json'] }, extra: { 'bindings/tool.binding.json': JSON.stringify({ schemaVersion: 1, bindingId: 'search', logicalToolName: 'search', hostCapability: { id: 'search', version: 1 }, requiredSkills: ['other'], allowedSurfaces: ['interactive'] }) } }), expect: { archiveOk: true, officialStrictOk: false, officialStrictError: 'HOST_BINDING_SKILL_MISSING', installed: false, installError: 'HOST_BINDING_SKILL_MISSING' } },
  { name: 'zero-capability', pkg: buildPackage({ skills: [] }), expect: { archiveOk: true, officialStrictOk: false, officialStrictError: 'MANIFEST_SCHEMA_INVALID', installed: false } },
  { name: 'deflate-local', pkg: deflated, expect: { archiveOk: false, installed: true, enabled: true } },
  { name: 'deflate-market', pkg: deflated, market: true, digestZip: storeCopy.zip, expect: { archiveOk: false, installed: false } },
];

const results = [];
const failedChecks = [];
for (const testCase of cases) {
  const archive = readArchive(testCase.pkg.zip);
  const officialStrict = await readOfficial(testCase.pkg.files, 'OFFICIAL');
  const officialLocal = await readOfficial(testCase.pkg.files, 'LOCAL_MINIMAX');
  const android = await probeAndroid(testCase.pkg, { market: testCase.market, digestZip: testCase.digestZip });
  const snapshot = android.snapshot ?? [];
  const snapshotServers = snapshot.filter((p) => p.enabled).flatMap((p) => p.servers.map((s) => ({ name: s.name, transport: s.transport, ...(s.declared ? { declared: s.declared } : {}) })));
  const snapshotHooks = snapshot.reduce((n, p) => n + p.hooks.length, 0);
  const unsupported = android.list?.unsupported ?? [];
  const actual = {
    archiveOk: archive.ok,
    archiveError: archive.error,
    officialStrictOk: officialStrict.ok,
    officialStrictError: officialStrict.error,
    officialStrict: officialStrict.ok ? officialStrict : undefined,
    officialLocalOk: officialLocal.ok,
    officialLocalError: officialLocal.error,
    officialLocalDiagnostics: officialLocal.diagnostics,
    installed: android.installed,
    installError: android.installError,
    enabled: android.enabled,
    enableError: android.enableError,
    snapshotServers,
    snapshotHooks,
    unsupported,
    listDiagnostics: android.list?.diagnostics,
    promptHasSkill: android.promptHasSkill,
    promptHasBody: android.promptHasBody,
    skills: android.skills,
  };
  for (const [key, expected] of Object.entries(testCase.expect ?? {})) {
    if (key === 'unsupportedHas') {
      for (const value of expected) {
        if (!unsupported.includes(value)) failedChecks.push({ case: testCase.name, key, expected: value, actual: unsupported });
      }
      continue;
    }
    const value = actual[key];
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
      failedChecks.push({ case: testCase.name, key, expected, actual: value });
    }
  }
  results.push({
    case: testCase.name, market: !!testCase.market,
    archive, officialStrict, officialLocal, android: {
      installed: android.installed, installError: android.installError, enabled: android.enabled, enableError: android.enableError,
      list: android.list, snapshotServers, snapshotHooks, promptHasSkill: android.promptHasSkill, promptHasBody: android.promptHasBody,
    },
  });
}

console.log(JSON.stringify({ probe: 'package-parity', node: process.version, platform: process.platform, results }, null, 2));
for (const r of results) {
  console.log([
    r.case,
    'archive=' + (r.archive.ok ? 'ok' : r.archive.error),
    'official=' + (r.officialStrict.ok ? 'ok' : r.officialStrict.error),
    'localReader=' + (r.officialLocal.ok ? 'ok' : r.officialLocal.error),
    'android=' + (r.android.installed ? (r.android.enabled ? 'enabled' : 'installed(disabled:' + r.android.enableError + ')') : 'rejected:' + r.android.installError),
    'snapshotServers=' + r.android.snapshotServers.length,
    'snapshotHooks=' + r.android.snapshotHooks,
    'unsupported=' + JSON.stringify(r.android.list?.unsupported ?? null),
  ].join(' | '));
}
console.log('CHECKS_FAILED=' + failedChecks.length);
if (failedChecks.length) console.log(JSON.stringify(failedChecks, null, 2));
process.exitCode = failedChecks.length ? 1 : 0;
