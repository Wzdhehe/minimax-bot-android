// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {sha256} from './measure.mjs';

export function resolveRoot(value) {
  const root = resolve(value || process.cwd());
  const required = [
    'dsh-go/app/lib/bunny/bunny_home.dart',
    'dsh-go/app/lib/bunny/bunny_task_detail.dart',
    'dsh-go/app/lib/bunny/bunny_foreground.dart',
    'dsh-go/runtime/minimax-bot-host/bunny-history.mjs',
    'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
  ];
  const missing = required.filter(path => !existsSync(join(root, path)));
  if (missing.length) throw new Error('product_root_incomplete: ' + missing.join(', '));
  return root;
}
export function git(root, args) {
  const out = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});
  return out.status === 0 ? out.stdout.trim() : null;
}
export function metadata(root) {
  const packageNode = process.versions.node;
  const flutter = spawnSync('flutter', ['--version'], {encoding: 'utf8'});
  const java = spawnSync('java', ['-version'], {encoding: 'utf8'});
  const files = [
    'dsh-go/app/lib/bunny/bunny_home.dart',
    'dsh-go/app/lib/bunny/bunny_task_detail.dart',
    'dsh-go/app/lib/bunny/bunny_foreground.dart',
    'dsh-go/app/lib/bunny/bunny_poll_policy.dart',
    'dsh-go/runtime/minimax-bot-host/bunny-history.mjs',
    'dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs',
    'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs',
    'dsh-go/runtime/minimax-bot-host/bot-fd-transport.mjs',
    'dsh-go/runtime/minimax-bot-host/bot-fd-ingress.mjs',
    'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyNotifications.kt',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyPolling.kt',
    'dsh-go/app/lib/main.dart',
  ];
  return {
    productRoot: root,
    head: git(root, ['rev-parse', 'HEAD']),
    branch: git(root, ['branch', '--show-current']),
    status: git(root, ['status', '--short']),
    node: packageNode,
    python: spawnSync('python3', ['--version'], {encoding: 'utf8'}).stdout?.trim() || null,
    flutter: flutter.status === 0 ? flutter.stdout.split('\n').slice(0, 2).join(' / ') : 'UNAVAILABLE',
    java: java.status === 0 ? (java.stderr || java.stdout).split('\n')[0] : 'UNAVAILABLE',
    android: existsSync(join(root, 'dsh-go/app/android/app/src/main/AndroidManifest.xml')) ? 'sources-present; SDK/device NOT_PROVIDED' : 'UNAVAILABLE',
    fileDigests: Object.fromEntries(files.map(f => [f, sha256(readFileSync(join(root, f)))])),
  };
}
export function lines(root, path, start, end) {
  const all = readFileSync(join(root, path), 'utf8').split('\n');
  return all.slice(start - 1, end).map((text, i) => ({line: start + i, text})).filter(x => x.text.length > 0);
}
export function findLine(root, path, needle) {
  const all = readFileSync(join(root, path), 'utf8').split('\n');
  const i = all.findIndex(x => x.includes(needle));
  return i < 0 ? null : i + 1;
}
