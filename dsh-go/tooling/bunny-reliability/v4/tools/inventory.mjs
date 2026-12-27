// SPDX-License-Identifier: AGPL-3.0-only
// Static inventory of timers, animations, observers and wake primitives.
// Output is a source index (file:line), not a runtime claim.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const roots = {
  flutter: repo + 'dsh-go/app/lib/bunny',
  node: [repo + 'dsh-go/tooling/android-node-probe', repo + 'dsh-go/runtime/minimax-bot-host'],
  kotlin: repo + 'dsh-go/app/android/app/src/main/kotlin',
};
const rules = {
  flutter: [
    ['Timer.periodic', /Timer\.periodic\s*\(/], ['Timer()', /\bTimer\s*\(/],
    ['Future.delayed', /Future\.delayed\s*\(/], ['AnimationController', /AnimationController\s*\(/],
    ['StreamSubscription', /StreamSubscription/], ['WidgetsBindingObserver', /WidgetsBindingObserver/],
    ['addListener', /\.addListener\s*\(/], ['BackdropFilter', /BackdropFilter\s*\(/],
    ['ShaderMask', /ShaderMask\s*\(/], ['RepaintBoundary', /RepaintBoundary\s*\(/],
    ['addTimingsCallback', /addTimingsCallback\s*\(/],
  ],
  node: [
    ['setInterval', /\bsetInterval\s*\(/], ['setTimeout', /\bsetTimeout\s*\(/],
    ['setImmediate', /\bsetImmediate\s*\(/], ['AbortSignal.timeout', /AbortSignal\.timeout\s*\(/],
  ],
  kotlin: [
    ['startForeground', /startForeground\s*\(/], ['WakeLock', /WakeLock|PARTIAL_WAKE_LOCK/],
    ['AlarmManager', /AlarmManager/], ['WorkManager', /WorkManager/], ['Handler', /\bHandler\s*\(/],
    ['CoroutineScope/launch', /CoroutineScope|\blaunch\s*\{/], ['WebView', /WebView\s*\(/],
    ['Timer/Thread', /Timer\s*\(|Thread\s*\{/], ['startService', /startService\s*\(|startForegroundService\s*\(/],
  ],
};
function walk(dir, ext, list) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, ext, list);
    else if (p.endsWith(ext)) list.push(p);
  }
}
const inventory = {};
for (const [kind, dirs] of Object.entries({ flutter: [roots.flutter], node: roots.node, kotlin: [roots.kotlin] })) {
  const files = [];
  const ext = kind === 'flutter' ? '.dart' : kind === 'node' ? '.mjs' : '.kt';
  for (const d of dirs) walk(d, ext, files);
  const entries = [];
  for (const file of files.sort()) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const [label, re] of rules[kind]) {
        if (re.test(line)) entries.push({ file: path.relative(repo, file), line: index + 1, kind: label, text: line.trim().slice(0, 160) });
      }
    });
  }
  inventory[kind] = { files: files.length, matches: entries };
}
fs.mkdirSync(new URL('../results/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../results/static-inventory.json', import.meta.url), JSON.stringify(inventory, null, 2));
for (const [kind, data] of Object.entries(inventory)) {
  const counts = {};
  for (const m of data.matches) counts[m.kind] = (counts[m.kind] ?? 0) + 1;
  console.log(kind, 'files=' + data.files, JSON.stringify(counts));
}
