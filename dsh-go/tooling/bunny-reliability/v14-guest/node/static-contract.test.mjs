// SPDX-License-Identifier: AGPL-3.0-only
// Source-level wiring contract checks (not a substitute for device UI runs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
const dsh = path.resolve(import.meta.dirname, '../../../..');
const read = rel => readFileSync(path.join(dsh, rel), 'utf8');

test('UbuntuHost status is a probe and never constructs TaskBroker', () => {
  const src = read('runtime/bunny-ubuntu/client/bunny/ubuntu/UbuntuHost.java');
  assert.match(src, /broker\(c,"status"\.equals\(body\.optString\("ubuntu"\)\)\)/);
  assert.match(src, /if\(b==null\)return TaskBroker\.idleStatus\(body\);/);
  const probe = src.indexOf('if(current==null && !probe)');
  const ctor = src.indexOf('new TaskBroker(');
  assert(probe > 0 && ctor > probe, 'TaskBroker only constructed inside !probe branch');
  assert.match(src, /if\(current==null && \(op\.equals\("automatic"\) \|\| op\.equals\("grantTask"\)/);
});

test('Ubuntu UI settings page only probes status; no open/plan/run calls', () => {
  const ubuntu = read('app/lib/bunny/ubuntu/ubuntu.dart');
  assert.match(ubuntu, /initState\(\)[\s\S]{0,120}_call\('status'\);/);
  assert.match(ubuntu, /Future<void> _call\(String op\)/);
  for (const op of ['open','plan','run','append','take','extend']) {
    assert.equal(new RegExp("['\"]" + op + "['\"]").test(ubuntu), false, 'unexpected op ' + op);
  }
  assert.match(ubuntu, /result\?\['approved'\] != true\) return;/);
  assert.match(ubuntu, /invokeMethod<void>\('revoke'/);
  const prefs = read('app/lib/bunny/bunny_preferences.dart');
  assert.match(prefs, /action: \(\) => open\(const UbuntuPage\(\)\)/);
  assert.equal(prefs.includes("bunny/ubuntu"), false, 'settings page must not call channel');
  const bridge = read('app/lib/bunny/plugin_compat/mobile_bridge.dart');
  assert.match(bridge, /invokeMapMethod<String, dynamic>\('status'\)/);
  assert.equal(/invoke(Map)?Method[^(]*\(\s*['"](open|plan|run|release|clear|review|approve|grantTask|automatic|revoke)['"]/.test(bridge), false, 'plugin page only status probe');
});

test('task runtime connects Ubuntu only for normal task rounds and releases on task end', () => {
  const src = read('tooling/android-node-probe/bunny-preview.mjs');
  assert.equal((src.match(/createUbuntuSessions\(\)/g) || []).length, 1);
  assert.equal((src.match(/ubuntuSessions\.connect\(/g) || []).length, 1);
  const connectAt = src.indexOf('ubuntuSessions.connect(');
  const guard = src.lastIndexOf('round.recovery || round.peerWake ? {} :', connectAt);
  assert(guard > 0 && connectAt - guard < 600, 'connect is guarded out for recovery/peerWake');
  assert.match(src, /onTaskEnded: payload => \{[\s\S]{0,200}ubuntuSessions\.release\(payload\.sessionId\)/);
  for (const name of ['stage', 'select']) {
    const re = new RegExp('ubuntuSessions\\.' + name + '\\(', 'g');
    assert.equal((src.match(re) || []).length, 1);
    const at = src.indexOf('ubuntuSessions.' + name + '(');
    assert(src.slice(Math.max(0, at - 220), at).includes("path==='/files'"));
  }
});

test('V13 plugin skill cache invalidation and account-scoped projection hooks are present', () => {
  const mobile = read('tooling/bunny-plugins/mobile.mjs');
  assert.match(mobile, /let skillRows;/);
  assert.match(mobile, /return skillRows \?\?= /);
  assert.equal((mobile.match(/catalogs\.clear\(\); skillRows=undefined;/g) || []).length, 2);
  assert.match(mobile, /index\.save\(id,revision\(r\.state\),checksum,r\.pkg\)/);
  assert.match(mobile, /index\?\.remove\(id\)/);
  const proj = read('tooling/bunny-plugins/projection.mjs');
  assert.match(proj, /CREATE TABLE IF NOT EXISTS bunny_projection_v13/);
  assert.match(proj, /PRIMARY KEY\(owner,id\)/);
});
