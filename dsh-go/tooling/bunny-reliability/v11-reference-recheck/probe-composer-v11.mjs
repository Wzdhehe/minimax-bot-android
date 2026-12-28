// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic probe: V11 composerCatalog / resolveSelections / createComposer binding and invalidation.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadMobile, loadProbeModule, buildPackage } from './probe-lib.mjs';

const { mobilePlugins } = await loadMobile();
const { createComposer, references } = await loadProbeModule('bunny-composer.mjs');
const { createPreviewSendController } = await loadProbeModule('bunny-preview.mjs');

const pick = ({ kind, id, name, revision }) => ({ kind, id, revision, ...(kind === 'skill' ? { name } : {}) });
const out = { probe: 'composer-v11', platform: process.platform, node: process.version, checks: [], staticReferences: {
  store: 'dsh-go/tooling/bunny-plugins/mobile.mjs:317-359 composerCatalog/resolveSelections; :703-711 blockers; :735-744 request guard',
  composer: 'dsh-go/tooling/android-node-probe/bunny-composer.mjs:11-33 references; :35-187 createComposer',
  previewRoutes: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs:115 error whitelist; :1799 bindSelections; :1871 composerCatalog; :1880 plugins.request no guard; :2123-2131 task/append',
  actions: 'dsh-go/tooling/android-node-probe/bunny-actions.mjs:1180-1191,1353,1969-1974 selection revalidation',
  flutter: 'dsh-go/app/lib/bunny/plugin_compat/composer_picker.dart:31-49 account scope before/after catalog; :134-147 validate; :217-240 max 8; bunny_home.dart:216-218,402-418,1520-1536,1752-1765; bunny_task_detail.dart:710; mobile_bridge.dart:22-26 no account/cancel options',
} };
const check = (name, detail) => { out.checks.push({ name, detail }); console.log('ok - ' + name + ' ' + JSON.stringify(detail)); };

function makeDemo(version, { description = 'Bearer SECRET_TOKEN /private/data <b>synthetic</b>', body = 'PRIVATE_FIXTURE_BODY', tools = ['echo'], skillNames = ['outline'], extraServers = {} } = {}) {
  const mcp = JSON.stringify({
    schemaVersion: 1,
    mcpServers: {
      api: { type: 'streamable-http', url: 'https://example.org/mcp', tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) },
      ...extraServers,
    },
  });
  const skills = skillNames.map((name) => ({ name, description: '整理章节', body }));
  return buildPackage({
    name: 'v11-demo', version, description, skills,
    fields: { mcpServers: ['demo.mcp.json'] }, extra: { 'demo.mcp.json': mcp }, level: 0,
  });
}
const install = (pkg, extra = {}) => ({ op: 'install', kind: 'local', bytes: pkg.zip.toString('base64'), ...extra });

const db = new DatabaseSync(':memory:');
try {
  const store = await mobilePlugins(db, true);
  const id = 'plugin:v11-demo';
  const v1 = makeDemo('1.0.0');

  // --- A. Store composerCatalog / resolveSelections ---
  assert.deepEqual(store.composerCatalog('assistant'), []);
  await store.request(install(v1));
  assert.deepEqual(store.composerCatalog('assistant'), []);
  await store.request({ op: 'enable', id, enabled: true });
  const rows = store.composerCatalog('assistant');
  const skillRow = rows.find((x) => x.kind === 'skill');
  const pluginRow = rows.find((x) => x.kind === 'plugin');
  assert.equal(skillRow.name, 'v11-demo:outline');
  assert.equal(skillRow.source, 'v11-demo');
  assert.deepEqual(Object.keys(skillRow).sort(), ['description', 'id', 'kind', 'label', 'name', 'revision', 'source']);
  for (const forbidden of ['PRIVATE_FIXTURE_BODY', 'Bearer', 'SECRET_TOKEN', '/private', 'SKILL.md', 'https', 'expand', 'epoch']) {
    assert.equal(JSON.stringify(rows).includes(forbidden), false, 'catalog leaked ' + forbidden);
  }
  assert.equal(skillRow.description.includes('<'), false);
  check('catalog-visible-only-after-enable-and-sanitized', { rows: rows.map((x) => ({ kind: x.kind, id: x.id, name: x.name, source: x.source, description: x.description })) });

  assert.throws(() => store.composerCatalog('child'), /INVALID_ACTION/);
  assert.throws(() => store.composerCatalog('assistant', 'x'.repeat(513)), /INVALID_ACTION/);
  const picks = rows.map(pick);
  assert.deepEqual(store.resolveSelections('assistant', [...picks, ...picks]), rows);
  assert.deepEqual(store.resolveSelections('assistant'), []);
  assert.deepEqual(store.resolveSelections('assistant', Array(32).fill(pick(skillRow))).length, 1);
  for (const bad of [null, 'x', [skillRow], [{ ...pick(skillRow), path: 'x' }], Array(33).fill(pick(skillRow))]) {
    assert.throws(() => store.resolveSelections('assistant', bad), /INVALID_SELECTION/);
  }
  const nullProto = Object.assign(Object.create(null), pick(skillRow));
  assert.throws(() => store.resolveSelections('assistant', [nullProto]), /INVALID_SELECTION/);
  assert.throws(() => store.resolveSelections('assistant', [{ ...pick(skillRow), revision: 'x'.repeat(193) }]), /INVALID_SELECTION/);
  const signedA = store.composerCatalog('assistant', 'profile-A');
  assert.notDeepEqual(signedA.map((x) => x.revision), rows.map((x) => x.revision));
  assert.equal(store.resolveSelections('assistant', signedA.map(pick), 'profile-A').length, signedA.length);
  assert.throws(() => store.resolveSelections('assistant', signedA.map(pick), 'profile-B'), /SELECTION_STALE/);
  assert.throws(() => store.resolveSelections('assistant', [{ ...pick(skillRow), revision: 'stale' }]), /SELECTION_STALE/);
  assert.throws(() => store.resolveSelections('task', picks), /SELECTION_STALE/);
  check('selection-limits-binding-and-whitelist', { maxInput: 33, canonicalFields: ['kind', 'id', 'name', 'revision'], bindingIsolation: true });

  // --- B. createComposer with real store + synthetic native snapshot ---
  const rev1 = store.runtimeSnapshot()[0].revision;
  let account = 'acct-A';
  let model = { providerId: 'p1', modelId: 'm1' };
  let service = {
    id: 'v11-demo.api', plugin: 'v11-demo', revision: rev1, generation: 'g1', enabled: true,
    transport: 'http', url: 'https://example.org/mcp', declared: ['echo'],
  };
  let snapshotCalls = 0;
  const snapshot = async (usedModel, signal) => {
    signal?.throwIfAborted();
    snapshotCalls++;
    return { owner: account, services: [{ ...service }] };
  };
  const composer = createComposer({
    plugins: store, mainSessionId: 'main',
    mainModel: () => model,
    taskModel: (sessionId) => (['task1', 'task2'].includes(sessionId) ? model : null),
    snapshot,
  });
  const refs = async (sessionId) => (await composer.catalog(sessionId ? { sessionId } : {})).items.map(pick);
  assert.throws(() => references([...Array(17).fill(pick(skillRow))]), /reselect/);
  assert.deepEqual(references([...Array(16).fill(pick(skillRow))]), [pick(skillRow)]);
  const baseRefs = await refs();
  assert.deepEqual(baseRefs.map((x) => x.kind).sort(), ['plugin', 'skill']);
  assert.deepEqual(await composer.bind([...baseRefs, ...baseRefs]), baseRefs);
  const reminder = await composer.reminder(baseRefs);
  assert.match(reminder, /Explicit user selections for this message only/);
  assert.match(reminder, /v11-demo\.api/);
  assert.equal(/PRIVATE_FIXTURE_BODY|Bearer|SECRET_TOKEN|\/private/.test(reminder), false);
  assert.equal(/[<>]/.test(reminder), false);
  assert.ok(Buffer.byteLength(reminder) < 9000);
  await assert.rejects(composer.catalog({ role: 'task' }), /reselect/);
  await assert.rejects(composer.catalog({ sessionId: 'task1', extra: 1 }), /reselect/);
  await assert.rejects(composer.bind(baseRefs, 'task1'), /reselect/);
  await assert.rejects(composer.bind(baseRefs, 'missing-session'), /reselect/);
  check('createComposer-catalog-bind-reminder', { kinds: baseRefs.map((x) => x.kind), snapshotCalls, reminderBytes: Buffer.byteLength(reminder) });

  // Account, model, session and service-generation binding.
  account = 'acct-B';
  await assert.rejects(composer.bind(baseRefs), /reselect/);
  account = 'acct-A';
  const refsBeforeModel = baseRefs;
  model = { providerId: 'p2', modelId: 'm2' };
  await assert.rejects(composer.bind(refsBeforeModel), /reselect/);
  model = { providerId: 'p1', modelId: 'm1' };
  service = { ...service, generation: 'g2' };
  await assert.rejects(composer.bind(baseRefs), /reselect/); // whole selection stale due plugin ref
  const skillOnly = baseRefs.filter((x) => x.kind === 'skill');
  assert.deepEqual(await composer.bind(skillOnly), skillOnly); // skill binding does not include service generation
  service = { ...service, generation: 'g1' };
  const taskRefs = await refs('task1');
  assert.deepEqual(await composer.bind(taskRefs, 'task1'), taskRefs);
  await assert.rejects(composer.bind(taskRefs, 'task2'), /reselect/);
  await assert.rejects(composer.bind(taskRefs), /reselect/);
  check('binding-owner-model-session-service-generation', { accountChangedStale: true, modelChangedStale: true, serviceGenerationStaleForPluginOnly: true, taskSessionBound: true });

  // OAuth gate in composer (defensive fields; production catalog(false) folds into enabled, see mcp probe).
  await store.request({ op: 'enable', id, name: 'v11-demo:outline', enabled: false });
  service = { ...service, requiresLogin: true, connected: false };
  assert.deepEqual(await refs(), []); // tool-only plugin with no service match disappears
  service = { ...service, connected: true };
  const connectedRefs = await refs();
  assert.equal(connectedRefs.some((x) => x.kind === 'plugin'), true);
  const connectedReminder = await composer.reminder(connectedRefs);
  assert.match(connectedReminder, /v11-demo\.api/);
  service = { ...service, requiresLogin: false, connected: false };
  await store.request({ op: 'enable', id, name: 'v11-demo:outline', enabled: true });
  const restoredRefs = await refs();
  assert.equal(restoredRefs.length, 2);
  check('composer-oauth-gate-and-skill-restore', { unconnectedVisible: false, connectedVisible: true, restoredKinds: restoredRefs.map((x) => x.kind) });

  // --- C. Send controller integration ---
  const runs = [], messages = [];
  const send = createPreviewSendController({
    bindSelections: (input) => composer.bind(input, undefined, new AbortController().signal),
    selection: async () => model,
    permissionMode: () => 'default',
    quoteOf: (q) => q,
    fileOf: (x) => x,
    onStart: (r) => runs.push(r),
    onFinish() {},
    submitText: async (text) => { messages.push(text); return { completion: Promise.resolve({ status: 'completed' }) }; },
  });
  const body = { text: '整理章节', quote: { role: 'user', text: '引用' }, selections: restoredRefs };
  await send(body);
  assert.deepEqual(runs[0].selections, restoredRefs);
  assert.deepEqual(runs[0].quote, body.quote);
  await store.request({ op: 'enable', id, enabled: false });
  await assert.rejects(send(body), /reselect/);
  await send({ text: 'legacy' });
  assert.equal(runs[1].selections, undefined);
  assert.deepEqual(messages, ['整理章节', 'legacy']);
  await store.request({ op: 'enable', id, enabled: true });
  check('preview-send-controller-binds-and-revalidates', { sentSelections: runs[0].selections.length, legacyOmitted: runs[1].selections === undefined, snapshotCalls });

  // --- D. Upgrade / rollback / reinstall / per-skill toggle invalidate references ---
  const v2 = makeDemo('2.0.0', { tools: ['echo', 'write'] });
  const beforeUpgrade = await refs();
  const upgradeReq = { ...install(v2), name: 'v11-demo', previous: '1.0.0' };
  const plan = await store.request({ ...upgradeReq, op: 'previewUpdate' });
  assert.ok(plan.added.includes('MCP api.write'));
  await store.request({ ...upgradeReq, expectedRevision: plan.revision });
  await assert.rejects(composer.bind(beforeUpgrade), /reselect/); // disabled after update
  await store.request({ op: 'enable', id, enabled: true });
  service = { ...service, revision: store.runtimeSnapshot()[0].revision };
  await assert.rejects(composer.bind(beforeUpgrade), /reselect/);
  const afterUpgrade = await refs();
  assert.deepEqual(afterUpgrade.map((x) => x.kind).sort(), ['plugin', 'skill']);
  assert.deepEqual(await composer.bind(afterUpgrade), afterUpgrade);
  check('upgrade-invalidates-old-references', { added: plan.added, oldRefsStale: true, newRefsValid: true });

  const rollbackPlan = await store.request({ op: 'previewRollback', id });
  await store.request({ op: 'rollback', id, expectedRevision: rollbackPlan.revision });
  await assert.rejects(composer.bind(afterUpgrade), /reselect/);
  await store.request({ op: 'enable', id, enabled: true });
  service = { ...service, revision: store.runtimeSnapshot()[0].revision };
  await assert.rejects(composer.bind(afterUpgrade), /reselect/);
  const afterRollback = await refs();
  assert.deepEqual(await composer.bind(afterRollback), afterRollback);
  check('rollback-invalidates-previous-references', { restoredVersion: (await store.request({ op: 'list' })).items[0].version, oldRefsStale: true, newRefsValid: true });

  await store.request({ op: 'delete', id });
  await store.request(install(v1));
  await store.request({ op: 'enable', id, enabled: true });
  service = { ...service, revision: store.runtimeSnapshot()[0].revision };
  await assert.rejects(composer.bind(afterRollback), /reselect/);
  const afterReinstall = await refs();
  assert.deepEqual(await composer.bind(afterReinstall), afterReinstall);
  check('delete-and-reinstall-invalidates-references', { oldRefsStale: true, newRefsValid: true });

  await store.request({ op: 'enable', id, name: 'v11-demo:outline', enabled: false });
  await assert.rejects(composer.bind(afterReinstall), /reselect/);
  await store.request({ op: 'enable', id, name: 'v11-demo:outline', enabled: true });
  await assert.rejects(composer.bind(afterReinstall), /reselect/);
  const afterSkillToggle = await refs();
  assert.deepEqual(await composer.bind(afterSkillToggle), afterSkillToggle);
  check('per-skill-disable-enable-invalidates-references', { staleAfterDisable: true, staleAfterReenable: true, newRefsValid: true });

  // --- E. 20 skills -> plugin target caps 16 + moreSkills; references cap 16 ---
  const manySkills = Array.from({ length: 20 }, (_, i) => 's' + String(i + 1).padStart(2, '0'));
  const manyPkg = buildPackage({
    name: 'many-demo', version: '1.0.0', description: 'many', skills: manySkills.map((name) => ({ name, description: 'many skill', body: 'BODY_' + name })),
    level: 0,
  });
  await store.request(install(manyPkg));
  await store.request({ op: 'enable', id: 'plugin:many-demo', enabled: true });
  const manyRefs = await refs();
  const manyPluginRef = manyRefs.find((x) => x.kind === 'plugin' && x.id === 'plugin:many-demo');
  assert.ok(manyPluginRef);
  const manyReminder = await composer.reminder([manyPluginRef]);
  const selectionPayload = JSON.parse(manyReminder.split('\n').at(-1));
  const pluginTarget = selectionPayload.find((x) => x.kind === 'plugin' && x.id === 'many-demo');
  assert.equal(pluginTarget.skills.length, 16);
  assert.equal(pluginTarget.moreSkills, true);
  assert.equal(pluginTarget.skills.includes('many-demo:s01'), true); // sorted: s01..s16 kept, s17..s20 omitted
  assert.equal(pluginTarget.skills.includes('many-demo:s16'), true);
  assert.equal(pluginTarget.skills.includes('many-demo:s17'), false);
  const skillSelections = manyRefs.filter((x) => x.kind === 'skill' && x.id === 'plugin:many-demo');
  assert.equal(skillSelections.length, 20);
  assert.throws(() => references(skillSelections), /reselect/); // 20 > 16
  assert.equal(references(skillSelections.slice(0, 16)).length, 16);
  check('plugin-target-caps-16-skills-and-marks-moreSkills', { totalVisibleSkills: 20, targetSkills: pluginTarget.skills.length, moreSkills: pluginTarget.moreSkills, firstKept: pluginTarget.skills[0], lastKept: pluginTarget.skills.at(-1) });

  // --- F. Quarantine makes composer unavailable (fail-closed) ---
  store.quarantine();
  await assert.rejects(composer.catalog({}), /composer_unavailable/);
  check('quarantined-store-fails-closed', { error: 'composer_unavailable' });
} finally {
  db.close();
}

out.limits = {
  storeResolveSelectionsMax: 32,
  composerReferencesMax: 16,
  flutterPickerMax: 8,
  note: 'Layered caps: Dart UI allows 8 (composer_picker.dart:228), B references() allows 16, A store resolveSelections allows 32. Documented V11 behavior; no hidden overflow found in this probe.',
};
console.log(JSON.stringify(out, null, 2));
