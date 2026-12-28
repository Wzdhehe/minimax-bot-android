// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic parity probe: official V1 reader/archive vs V11 mobilePlugins for synthetic packages.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadOfficial, loadMobile, buildPackage, writeTree, withTempDir, installRequest, sha256, fflate, pluginsDir } from './probe-lib.mjs';

const official = await loadOfficial();
const { mobilePlugins } = await loadMobile();
const { repository } = await import(pathToFileURL(path.join(pluginsDir, 'archive.mjs')).href);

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

const mcpFile = (servers) => JSON.stringify({ schemaVersion: 1, mcpServers: servers });
const server = (url, tools = [{ name: 'search' }]) => ({ type: 'streamable-http', url, ...(tools ? { tools } : {}) });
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

async function probeAndroid(pkg, { market = false, remote = true, digestZip = null, afterEnable = null } = {}) {
  const db = new DatabaseSync(':memory:');
  const out = {};
  try {
    const manager = await mobilePlugins(db, remote);
    out.composerBeforeEnable = manager.composerCatalog('assistant').map((x) => x.kind);
    const request = market
      ? {
          op: 'install', kind: 'market', name: pkg.manifest.name, version: pkg.manifest.version,
          previous: null, bytes: Buffer.from(pkg.zip).toString('base64'), sha: sha256(pkg.zip),
          expires: Date.now() + 600000,
          digest: official.parsePluginArchive(digestZip ?? pkg.zip).digest.contentDigest,
        }
      : installRequest('local', pkg.zip);
    try {
      const result = await manager.request(request);
      out.installed = true;
      out.id = result.id;
    } catch (error) {
      out.installed = false;
      out.installError = String(error.code ?? error.message);
      out.list = (await manager.request({ op: 'list' })).items;
      return out;
    }
    try {
      await manager.request({ op: 'enable', id: out.id, enabled: true });
      out.enabled = true;
    } catch (error) {
      out.enabled = false;
      out.enableError = String(error.code ?? error.message);
    }
    if (afterEnable) await afterEnable(manager, out);
    const list = await manager.request({ op: 'list' });
    const item = list.items.find((entry) => entry.name === pkg.manifest.name);
    out.list = item ? {
      name: item.name, version: item.version, enabled: item.enabled,
      skills: item.skills, servers: item.servers, unsupported: item.unsupported,
      diagnostics: item.diagnostics, blockers: item.blockers, source: item.source,
      ...(item.canRollback ? { canRollback: true } : {}),
      ...(item.added ? { added: item.added } : {}),
    } : null;
    out.snapshot = manager.runtimeSnapshot();
    out.composer = manager.composerCatalog('assistant').map((x) => ({ kind: x.kind, id: x.id, name: x.name, source: x.source }));
    return out;
  } finally { db.close(); }
}

const valid = buildPackage();
const mixed = buildPackage({
  fields: { apps: ['github.app.json'], mcpServers: ['servers.mcp.json'], hooks: ['hooks/hooks.json'], hostBindings: ['bindings/tool.binding.json'] },
  extra: {
    'github.app.json': appJson,
    'servers.mcp.json': mcpFile({
      remote: server('https://mcp.example.org/rpc'),
      local: { type: 'stdio', command: 'node', args: ['server.mjs'] },
      authed: { type: 'streamable-http', url: 'https://mcp.example.org/authed', headers: { Authorization: 'Bearer synthetic' } },
    }),
    'server.mjs': '// synthetic\n',
    'bindings/tool.binding.json': bindingJson,
    ...hookFiles,
  },
});
const mcpPkg = (name, mcpServers, extra = {}) =>
  buildPackage({ name, fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile(mcpServers), ...extra } });

const deflated = buildPackage({ level: 6 });
const storeCopy = buildPackage({ level: 0 });
const invalidApp = buildPackage({ fields: { apps: ['bad.app.json'] }, extra: { 'bad.app.json': JSON.stringify({ schemaVersion: 1, provider: 'Bad Provider!' }) } });
const validApp = buildPackage({ fields: { apps: ['github.app.json'] }, extra: { 'github.app.json': appJson } });
const appOnly = buildPackage({ skills: [], fields: { apps: ['github.app.json'] }, extra: { 'github.app.json': appJson } });
const toolOnly = buildPackage({ name: 'tool-only', skills: [], fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ api: server('https://example.org/mcp', [{ name: 'echo' }]) }) } });
const toolOnlyEmpty = buildPackage({ name: 'tool-empty', skills: [], fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ api: server('https://example.org/mcp', []) }) } });
const skillOnly = buildPackage({ name: 'skill-only' });
const endpointCases = [
  ['mcp-port', 'https://example.org:9999/mcp'],
  ['mcp-local-domain', 'https://api.local/mcp'],
  ['mcp-ip-host', 'https://127.0.0.1/mcp'],
  ['mcp-query', 'https://example.org/mcp?x=1'],
];
const cases = [
  { name: 'valid-skill', pkg: valid },
  { name: 'mixed-all', pkg: mixed },
  { name: 'mcp-stdio', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ local: { type: 'stdio', command: 'node', args: ['server.mjs'] } }), 'server.mjs': '// synthetic\n' } }) },
  { name: 'mcp-headers', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ authed: { type: 'streamable-http', url: 'https://mcp.example.org/authed', headers: { Authorization: 'Bearer synthetic' } } }) } }) },
  { name: 'mcp-http-url', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ plain: server('http://mcp.example.org/rpc') }) } }) },
  { name: 'mcp-clean', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ remote: server('https://mcp.example.org/rpc') }) } }) },
  { name: 'mcp-auth-field', pkg: buildPackage({ fields: { mcpServers: ['servers.mcp.json'] }, extra: { 'servers.mcp.json': mcpFile({ remote: { ...server('https://mcp.example.org/rpc'), auth: { token: 'synthetic' } } }) } }) },
  { name: 'invalid-app-local', pkg: invalidApp },
  { name: 'invalid-app-market', pkg: invalidApp, market: true },
  { name: 'valid-app-local', pkg: validApp },
  { name: 'app-only', pkg: appOnly },
  { name: 'hostbinding-missing-skill', pkg: buildPackage({ fields: { hostBindings: ['bindings/tool.binding.json'] }, extra: { 'bindings/tool.binding.json': JSON.stringify({ schemaVersion: 1, bindingId: 'search', logicalToolName: 'search', hostCapability: { id: 'search', version: 1 }, requiredSkills: ['other'], allowedSurfaces: ['interactive'] }) } }) },
  { name: 'zero-capability', pkg: buildPackage({ skills: [] }) },
  { name: 'deflate-local', pkg: deflated },
  { name: 'deflate-market', pkg: deflated, market: true, digestZip: storeCopy.zip },
  { name: 'tool-only-remote', pkg: toolOnly },
  { name: 'tool-only-no-remote', pkg: toolOnly, remote: false },
  { name: 'tool-empty-tools', pkg: toolOnlyEmpty },
  { name: 'skill-disabled-blockers', pkg: skillOnly, afterEnable: async (manager, out) => {
      const id = 'plugin:skill-only';
      await manager.request({ op: 'enable', id, name: 'skill-only:review', enabled: false });
    } },
  ...endpointCases.map(([name, url]) => ({ name, pkg: mcpPkg(name, { api: server(url) }) })),
  { name: 'mcp-uppercase-host', pkg: mcpPkg('mcp-uppercase-host', { api: server('https://Example.ORG/mcp') }) },
];

const results = [];
for (const testCase of cases) {
  const archive = readArchive(testCase.pkg.zip);
  const officialStrict = await readOfficial(testCase.pkg.files, 'OFFICIAL');
  const officialLocal = await readOfficial(testCase.pkg.files, 'LOCAL_MINIMAX');
  const android = await probeAndroid(testCase.pkg, testCase);
  const snapshot = android.snapshot ?? [];
  const snapshotServers = snapshot.filter((p) => p.enabled).flatMap((p) => p.servers.map((s) => ({ name: s.name, transport: s.transport, ...(s.declared ? { declared: s.declared } : {}) })));
  const snapshotHooks = snapshot.reduce((n, p) => n + p.hooks.length, 0);
  results.push({
    case: testCase.name, market: !!testCase.market,
    archive, officialStrict, officialLocal,
    android: {
      installed: android.installed, installError: android.installError,
      enabled: android.enabled, enableError: android.enableError,
      list: android.list, snapshotServers, snapshotHooks,
      composerBeforeEnable: android.composerBeforeEnable, composer: android.composer,
    },
  });
  console.log([
    testCase.name,
    'archive=' + (archive.ok ? 'ok' : archive.error),
    'official=' + (officialStrict.ok ? 'ok' : officialStrict.error),
    'localReader=' + (officialLocal.ok ? 'ok' : officialLocal.error),
    'android=' + (android.installed ? (android.enabled ? 'enabled' : 'installed(disabled:' + android.enableError + ')') : 'rejected:' + android.installError),
    'servers=' + snapshotServers.length,
    'hooks=' + snapshotHooks,
    'unsupported=' + JSON.stringify(android.list?.unsupported ?? null),
    'diagnostics=' + JSON.stringify(android.list?.diagnostics ?? null),
    'blockers=' + JSON.stringify(android.list?.blockers ?? null),
    'composer=' + JSON.stringify((android.composer ?? []).map((x) => x.kind + ':' + (x.name ?? x.source))),
  ].join(' | '));
}

const byName = new Map(results.map((r) => [r.case, r]));
const expect = (cond, msg) => { if (!cond) throw new Error('probe-package-parity expectation failed: ' + msg); };

// Core parity invariants (confirm the probe has discriminating power).
expect(byName.get('valid-skill').android.installed && byName.get('valid-skill').android.enabled, 'valid skill installs/enables');
expect(byName.get('mixed-all').android.snapshotHooks === 0, 'hooks never projected');
expect(byName.get('mixed-all').android.snapshotServers.length === 1, 'mixed-all keeps one HTTPS no-header server');
expect(byName.get('mcp-headers').android.snapshotServers.length === 0, 'headers server rejected');
expect(byName.get('mcp-http-url').android.snapshotServers.length === 0, 'http server rejected');
expect(byName.get('mcp-auth-field').android.installed === false && byName.get('mcp-auth-field').android.installError === 'MCP_SCHEMA_INVALID', 'auth field rejected by official reader');
expect(byName.get('hostbinding-missing-skill').android.installError === 'HOST_BINDING_SKILL_MISSING', 'host binding missing skill');
expect(byName.get('deflate-local').archive.ok === false && byName.get('deflate-local').archive.error === 'UNSUPPORTED_COMPRESSION', 'official archive rejects deflate');
expect(byName.get('deflate-local').android.installed === true && byName.get('deflate-local').android.enabled === true, 'local accepts deflate');
expect(byName.get('deflate-market').android.installed === false, 'market rejects deflate');
expect(byName.get('invalid-app-local').officialStrict.error === 'APP_SCHEMA_INVALID', 'official strict rejects invalid app');
expect(byName.get('invalid-app-local').officialLocal.ok === true, 'LOCAL_MINIMAX tolerates invalid app');
expect(byName.get('invalid-app-local').android.list.diagnostics.includes('APP_SCHEMA_INVALID'), 'raw diagnostic code exposed');
expect(byName.get('invalid-app-market').android.installed === true, 'market path also tolerates invalid app (source fixed LOCAL_MINIMAX)');
expect(byName.get('tool-only-remote').android.list.blockers.length === 0 && byName.get('tool-only-remote').android.composer.some((x) => x.kind === 'plugin'), 'tool-only remote visible');
expect(byName.get('tool-only-no-remote').android.enableError === 'UNSUPPORTED' && byName.get('tool-only-no-remote').android.list.blockers.includes('MCP_UNAVAILABLE'), 'no remote -> MCP_UNAVAILABLE');
expect(byName.get('tool-empty-tools').android.list.blockers.includes('NO_DECLARED_TOOLS') && byName.get('tool-empty-tools').android.composer.length === 0, 'empty tools blocked from composer');
expect(byName.get('skill-disabled-blockers').android.list.blockers.includes('SKILLS_DISABLED'), 'skill-only disabled blockers');
expect(byName.get('app-only').android.list.blockers.includes('NO_MOBILE_CAPABILITY'), 'app-only blockers');
for (const [name] of endpointCases) {
  const row = byName.get(name);
  assert.ok(row, 'missing endpoint case ' + name);
  expect(row.android.list.unsupported.includes('MCP_ENDPOINT'), name + ' unsupported includes MCP_ENDPOINT');
  expect(row.android.snapshotServers.length === 0, name + ' server filtered');
}
// WHATWG URL hostname normalizes ASCII case, so mixed-case public host still passes the static regex.
expect(byName.get('mcp-uppercase-host').android.list.unsupported.length === 0 && byName.get('mcp-uppercase-host').android.snapshotServers.length === 1, 'uppercase public host normalized and accepted');

// Repository repack currently emits deflate and fails official V1 archive validation.
const wrapped = {};
for (const [rel, bytes] of Object.entries(valid.files)) wrapped['root/' + rel] = bytes;
const wrappedZip = Buffer.from(fflate.zipSync(wrapped, { level: 0, mtime: new Date(2000, 0, 1) }));
const repacked = Buffer.from(await repository(wrappedZip, 'local', '', '.'));
const repackMethod = repacked.readUInt16LE(8);
let repackArchive;
try { official.parsePluginArchive(repacked); repackArchive = { ok: true }; }
catch (error) { repackArchive = { ok: false, error: String(error.code ?? error.message) }; }
assert.equal(repackMethod, 8);
assert.equal(repackArchive.error, 'UNSUPPORTED_COMPRESSION');
// Candidate fix checked in this probe: STORE level 0 tree output is accepted.
const storeCandidate = Buffer.from(fflate.zipSync(valid.files, { level: 0, mtime: new Date(2000, 0, 1) }));
const storeCandidateResult = (() => { try { return { ok: true, digest: official.parsePluginArchive(storeCandidate).digest.contentDigest }; } catch (e) { return { ok: false, error: String(e.code ?? e.message) }; } })();
assert.equal(storeCandidateResult.ok, true);
console.log('repository-repack | method=' + repackMethod + ' | archive=' + JSON.stringify(repackArchive) + ' | storeCandidate=' + JSON.stringify(storeCandidateResult));

console.log(JSON.stringify({
  probe: 'package-parity', platform: process.platform, node: process.version,
  cases: results.length,
  rawCodeExamples: {
    unsupported: byName.get('mixed-all').android.list.unsupported,
    diagnostics: byName.get('invalid-app-local').android.list.diagnostics,
    blockers: {
      'tool-empty-tools': byName.get('tool-empty-tools').android.list.blockers,
      'app-only': byName.get('app-only').android.list.blockers,
      'skill-disabled-blockers': byName.get('skill-disabled-blockers').android.list.blockers,
    },
  },
  repositoryRepack: { wrapping: 'root/', method: repackMethod, archive: repackArchive, storeCandidate: storeCandidateResult },
  results,
}, null, 2));
