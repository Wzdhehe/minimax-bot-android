// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {duplexBridge} from '../../../android-node-probe/bunny-duplex-bridge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../../..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');
const synthetic = JSON.parse(read('dsh-go/tooling/bunny-reliability/v20-policy/fixtures/synthetic-cases.json'));
const appA = synthetic.apps.allowedA;
const xmlFiles = [
  'dsh-go/app/android/app/src/bunny/res/xml/bunny_phone.xml',
  'dsh-go/app/android/app/src/bunny/res/xml-v34/bunny_phone.xml',
];
const service = read('dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneService.kt');
const attr = (xml, name) => {
  const m = xml.match(new RegExp('android:' + name + '="([^"]*)"'));
  return m ? m[1] : '';
};

test('accessibility XML declares typeWindowsChanged consumed by refreshForeground', () => {
  for (const file of xmlFiles) {
    const events = attr(read(file), 'accessibilityEventTypes').split('|');
    assert.ok(events.includes('typeWindowsChanged'), file + ' lacks typeWindowsChanged');
  }
  assert.match(service, /TYPE_WINDOWS_CHANGED/);
});

test('accessibility XML declares flagRetrieveInteractiveWindows for windows.single/any guards', () => {
  for (const file of xmlFiles) {
    const flags = attr(read(file), 'accessibilityFlags').split('|');
    assert.ok(flags.includes('flagRetrieveInteractiveWindows'), file + ' lacks flagRetrieveInteractiveWindows');
  }
  assert.match(service, /windows\.single/);
  assert.match(service, /windows\.any/);
});

test('accessibility XML declares canPerformGestures for dispatchGesture', () => {
  for (const file of xmlFiles) {
    assert.equal(attr(read(file), 'canPerformGestures'), 'true', file + ' lacks canPerformGestures=true');
  }
  assert.match(service, /dispatchGesture\s*\(/);
});

test('accessibility XML declares typeViewTextChanged consumed by BunnyPhoneService', () => {
  for (const file of xmlFiles) {
    const events = attr(read(file), 'accessibilityEventTypes').split('|');
    assert.ok(events.includes('typeViewTextChanged'), file + ' lacks typeViewTextChanged');
  }
  assert.match(service, /TYPE_VIEW_TEXT_CHANGED/);
});

test('v34 accessibility XML keeps screenshot capability', () => {
  assert.equal(attr(read(xmlFiles[1]), 'canTakeScreenshot'), 'true');
});

test('native Duplex screen envelope exposes protection fields consumed by Node', () => {
  const link = read('dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/DuplexLink.kt');
  const start = link.indexOf('private fun screen(): Map<String,Any> {');
  assert.ok(start >= 0, 'DuplexLink.screen() must exist');
  const end = link.indexOf('private fun envelope(', start);
  const block = link.slice(start, end);
  assert.match(block, /(?:["']?(?:protected|blocked)["']?\s*(?:to|:))/,
    'DuplexLink.screen() never emits protected/blocked');
  const agent = read('dsh-go/tooling/android-node-probe/bunny-duplex.mjs');
  const bridge = read('dsh-go/tooling/android-node-probe/bunny-duplex-bridge.mjs');
  assert.match(agent, /stamp\?\.protected===true\|\|stamp\?\.blocked===true/);
  assert.match(bridge, /result\?\.screen\?\.protected===true\|\|result\?\.screen\?\.blocked===true/);
  assert.match(bridge, /b\.screen\?\.protected===true\|\|b\.screen\?\.blocked===true/);
});

async function bridged(field) {
  const bridge = duplexBridge({identity: () => ({owner: 'synthetic', epoch: 'one'}), signal: new AbortController().signal});
  try {
    const {key, ...scope} = await bridge.call({op: 'start', navigation: true});
    const nativeScreen = {
      app: appA,
      foreground: appA,
      targetId: 'synthetic:1',
      pageId: 'synthetic:1:10',
      version: 1,
      rotation: 0,
    };
    const open = await bridge.call({op: 'poll', key});
    assert.equal(open.method, 'open');
    await bridge.call({op: 'answer', key, id: open.id, value: true, screen: nativeScreen, allowed: [appA]});
    await tick();
    const plain = await bridge.call({op: 'progress', key, ...scope, text: 'synthetic', screen: nativeScreen});
    assert.equal(plain.sent, true);
    const revoked = await bridge.call({op: 'progress', key, ...scope, text: 'synthetic', screen: {...nativeScreen, [field]: true}});
    return {plain, revoked};
  } finally {
    bridge.close();
  }
}
test('legacy standalone Phone Use still has a reachable target configuration path', () => {
  const host = read('dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneHost.kt');
  assert.match(host, /private fun permitted\(c: Context\) = prefs\(c\)\.getStringSet\("permitted",emptySet\(\)\)\.orEmpty\(\)/);
  assert.match(host, /else prefs\(c\)\.getString\("app",null\) == app && PhoneScope\.matches\(app,permitted\(c\),blocked\(c\)\)/);
  assert.match(host, /"phoneSelect"/);
  assert.match(host, /"phoneAllow"/);
  const lib = path.join(repo, 'dsh-go/app/lib');
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.dart')) files.push(full);
    }
  };
  walk(lib);
  const productionDart = files.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(productionDart, /['"]phoneSelect['"]/,
    'no production Dart caller configures the legacy target required by BunnyPhoneHost.target()');
  assert.match(productionDart, /['"]phoneAllow['"]/,
    'no production Dart caller populates the legacy permitted allowlist');
});

test('duplex bridge revokes only when caller supplies protected/blocked screen flag', async () => {
  for (const field of ['protected', 'blocked']) {
    const {revoked} = await bridged(field);
    assert.deepEqual(revoked, {closed: true});
  }
});
