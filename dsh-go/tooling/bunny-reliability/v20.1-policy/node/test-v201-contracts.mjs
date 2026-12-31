// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 contract checks for the two stale V20 assumptions:
// real envelope protection fields and the removed standalone allowlist entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../../..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');
const between = (text, start, end) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, 'missing block start: ' + start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to >= 0, 'missing block end: ' + end);
  return text.slice(from, to);
};

test('real envelope carries AVAILABLE denial flags and revocation payload stays minimal', () => {
  const bot = 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot';
  const policy = read(bot + '/NativePhonePolicy.kt');
  assert.match(policy, /fun SkyAccess\.denial\(\): Map<String, Boolean> = mapOf\(/);
  assert.match(policy, /"protected" to \(this != SkyAccess\.BLOCKED && this != SkyAccess\.AVAILABLE\)/);
  assert.match(policy, /"blocked" to \(this == SkyAccess\.BLOCKED\)/);

  const link = read(bot + '/DuplexLink.kt');
  const screen = between(link, 'private fun screen(): Map<String,Any> {', 'private fun envelope(');
  assert.ok(screen.length > 0);
  const envelope = between(link, 'private fun envelope(', 'private fun destination(');
  assert.match(envelope, /SkyAccess\.AVAILABLE\.denial\(\)/);
  assert.match(envelope, /"screen" to \(screen\(\) \+ SkyAccess\.AVAILABLE\.denial\(\)\)/);
  assert.match(envelope, /"allowed" to allowed/);

  const revoke = between(link, 'private fun revoke(', 'private fun screen()');
  assert.match(revoke, /denial\.denial\(\)/);
  assert.match(revoke, /"allowed" to emptyList<String>\(\)/);
  assert.match(revoke, /"type" to "session\.closed"/);
  assert.match(revoke, /"reason" to "revoked"/);
  assert.doesNotMatch(revoke, /labels|jpeg|bytes|pixels|targetId|app"/,
    'revocation payload must not include page data or pixels');

  assert.match(link, /private fun answer\(r: Reply, value: Any, target: String\? = null\) = r\.success\(envelope\(target\)/);
  assert.match(link, /val attrs = if \(type == "response\.tool_call\.done"\) envelope\(destination\) else scope\(\)/);
  assert.match(link, /private fun same\(frame: Any\?\): Boolean \{[\s\S]*?map\["protected"\] == true \|\| map\["blocked"\] == true/);

  const agent = read('dsh-go/tooling/android-node-probe/bunny-duplex.mjs');
  assert.match(agent, /stamp\?\.protected===true\|\|stamp\?\.blocked===true/);
  const bridge = read('dsh-go/tooling/android-node-probe/bunny-duplex-bridge.mjs');
  assert.match(bridge, /b\.op==='answer'&&\(b\.screen\?\.protected===true\|\|b\.screen\?\.blocked===true\)/);
  assert.ok((bridge.match(/b\.screen\?\.protected===true\|\|b\.screen\?\.blocked===true/g) || []).length >= 2);
  const dartAgent = read('dsh-go/app/lib/bunny/bunny_duplex_agent.dart');
  assert.match(dartAgent, /screen\['protected'\] == true \|\| screen\['blocked'\] == true/);
  assert.match(dartAgent, /await _end\(revoked: true\)/);
  assert.match(dartAgent, /'op': revoked \? 'revoked' : 'close'/);
});

test('standalone phoneSelect/phoneAllow entry is gone while blacklist controls remain', () => {
  const host = read('dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneHost.kt');
  assert.doesNotMatch(host, /getStringSet\("permitted"/);
  assert.doesNotMatch(host, /putStringSet\("permitted"/);
  assert.doesNotMatch(host, /private fun permitted\(/);
  assert.doesNotMatch(host, /"phoneSelect"/);
  assert.doesNotMatch(host, /"phoneAllow"/);
  assert.doesNotMatch(host, /else prefs\(c\)\.getString\("app",null\) == app/);
  assert.match(host, /internal fun blocked\(c: Context\) = prefs\(c\)\.getStringSet\("blocked",emptySet\(\)\)\.orEmpty\(\)/);
  assert.match(host, /classification\.eligible\(app, canOpen\(c\), blocked\(c\)\) \{ supported\(c,it\) \}/);
  assert.match(host, /"phoneBlock" -> \{/);
  assert.match(host, /putStringSet\("blocked", if \(deny\) current \+ pkg else current - pkg\)/);
  assert.match(host, /\.remove\("permitted"\)/, 'uninstall may only clean the stale preference key');
  assert.match(host, /SkydiveBridge\.page\(\)\?\.app/);
  assert.match(host, /standalone\.app/);
  const settings = between(host, 'fun settings(c: Context', 'return mapOf("skyOptions"');
  assert.doesNotMatch(settings, /"phoneSelect"/);
  assert.doesNotMatch(settings, /"phoneAllow"/);

  const lib = path.join(repo, 'dsh-go/app/lib');
  const dartFiles = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.dart')) dartFiles.push(full);
    }
  };
  walk(lib);
  const productionDart = dartFiles.map(file => fs.readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(productionDart, /['"]phoneSelect['"]/);
  assert.doesNotMatch(productionDart, /['"]phoneAllow['"]/);
  const phoneUi = read('dsh-go/app/lib/bunny/bunny_phone.dart');
  assert.match(phoneUi, /blockedTile\(\)/);
  assert.match(phoneUi, /'phoneBlock'/);
  assert.match(phoneUi, /'phoneRestrictions'/);
  assert.doesNotMatch(phoneUi, /Allowed app/);
  assert.doesNotMatch(phoneUi, /allowedApps/);
});
