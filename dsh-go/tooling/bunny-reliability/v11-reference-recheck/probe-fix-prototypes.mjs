// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic verification of research-only fix prototypes (not product code).
import assert from 'node:assert/strict';
import { loadOfficial, buildPackage } from './probe-lib.mjs';
import { describeCode, formatCapabilityList, formatCapabilityText, reconnectPlan, parseBearerChallenge, repackPluginZip } from './fix-prototypes.mjs';

const official = await loadOfficial();
const out = { probe: 'fix-prototypes', platform: process.platform, node: process.version, checks: [] };
const check = (name, detail) => { out.checks.push({ name, detail }); console.log('ok - ' + name + ' ' + JSON.stringify(detail)); };

const codes = ['hooks', 'apps', 'hostBindings', 'stdio', 'MCP_HEADERS', 'search → search v1 (review)', 'APP_SCHEMA_INVALID', 'NO_DECLARED_TOOLS', 'MCP_UNAVAILABLE', 'NO_MOBILE_CAPABILITY', 'SKILLS_DISABLED', 'MCP_FUTURE_UNKNOWN'];
const formatted = formatCapabilityList(codes, { locale: 'zh' });
assert.equal(formatted.length, codes.length);
assert.equal(formatted.find((x) => x.code === 'hooks').known, true);
assert.equal(formatted.find((x) => x.code === 'search → search v1 (review)').known, true);
assert.equal(formatted.find((x) => x.code === 'MCP_FUTURE_UNKNOWN').known, false);
assert.equal(formatted.find((x) => x.code === 'MCP_FUTURE_UNKNOWN').label, 'MCP_FUTURE_UNKNOWN');
assert.equal(formatCapabilityText(['hooks', 'MCP_HEADERS']).includes('hooks'), true);
assert.equal(formatCapabilityText(['hooks', 'MCP_HEADERS']).includes('MCP_HEADERS'), true);
check('capability-code-labels-keep-raw-code', { sample: formatted.slice(0, 6), unknown: formatted.at(-1), text: formatCapabilityText(['hooks', 'MCP_HEADERS']) });

const source = { id: 'v11-demo.api', plugin: 'v11-demo', revision: 'rev2', url: 'https://example.org/mcp', transport: 'http' };
assert.equal(reconnectPlan({ id: 'v11-demo.api', plugin: 'v11-demo', revision: 'rev1', url: 'https://example.org/mcp', transport: 'http', enabled: true, connected: true }, [source]).actions.join(','), 'forget,remove,add');
assert.equal(reconnectPlan({ id: 'v11-demo.api', plugin: 'v11-demo', revision: 'rev1', url: 'https://example.org/mcp', transport: 'http', enabled: true, connected: false }, [source]).actions.join(','), 'remove,add');
assert.equal(reconnectPlan({ ...source, enabled: true, requiresLogin: true, connected: false, generation: 'g1' }, [source]).actions.join(','), 'login');
assert.equal(reconnectPlan({ ...source, enabled: true, requiresLogin: false, connected: false, generation: 'g1' }, [source]).status, 'ready');
assert.equal(reconnectPlan({ id: 'manual', url: 'https://example.org/mcp', transport: 'http', enabled: true }, [source]).status, 'manual');
check('mcp-reconnect-plan-matches-kotlin-preconditions', {
  staleConnected: reconnectPlan({ id: 'v11-demo.api', plugin: 'v11-demo', revision: 'rev1', url: 'https://example.org/mcp', transport: 'http', enabled: true, connected: true }, [source]),
  staleNoToken: reconnectPlan({ id: 'v11-demo.api', plugin: 'v11-demo', revision: 'rev1', url: 'https://example.org/mcp', transport: 'http', enabled: true, connected: false }, [source]),
  loginRequired: reconnectPlan({ ...source, enabled: true, requiresLogin: true, connected: false }, [source]),
});

const challenge = parseBearerChallenge('Bearer resource_metadata="https://mcp.example.org/.well-known/oauth-protected-resource", scope="mcp:read"');
assert.deepEqual(challenge, { ok: true, scheme: 'Bearer', scope: 'mcp:read', resource_metadata: 'https://mcp.example.org/.well-known/oauth-protected-resource' });
assert.equal(parseBearerChallenge('Bearer resource_metadata="http://mcp.example.org/meta"').error, 'invalid_resource_metadata');
assert.equal(parseBearerChallenge('Bearer resource_metadata="https://127.0.0.1/meta"').error, 'invalid_resource_metadata');
assert.equal(parseBearerChallenge('Bearer resource_metadata="https://user:pass@mcp.example.org/meta"').error, 'invalid_resource_metadata');
assert.equal(parseBearerChallenge('Basic abc').error, 'not_bearer');
assert.equal(parseBearerChallenge('Bearer scope="a" scope="b"').error, 'duplicate_parameter');
check('bearer-challenge-parser-rejects-unsafe-urls', { parsed: challenge, httpRejected: true, loopbackRejected: true, credentialsRejected: true });

const valid = buildPackage();
const storeZip = repackPluginZip(valid.files);
assert.equal(storeZip.readUInt16LE(8), 0);
const parsed = official.parsePluginArchive(storeZip);
assert.match(parsed.digest.contentDigest, /^sha256-tree-v1:[a-f0-9]{64}$/);
check('store-repack-candidate-passes-official-archive-parser', { method: storeZip.readUInt16LE(8), digest: parsed.digest.contentDigest });

console.log(JSON.stringify(out, null, 2));
