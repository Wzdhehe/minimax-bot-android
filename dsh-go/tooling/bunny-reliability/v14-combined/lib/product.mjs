// SPDX-License-Identifier: AGPL-3.0-only
// Shared loader for V14 independent acceptance tooling. Reads the product tree
// selected by --root and never writes into it.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) { out[arg.slice(2, eq)] = arg.slice(eq + 1); continue; }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

export function resolveProductRoot(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const raw = args.root || process.env.PRODUCT_ROOT || process.cwd();
  let root = path.resolve(raw);
  if (!existsSync(path.join(root, 'dsh-go')) && existsSync(path.join(root, 'tooling', 'android-node-probe'))) {
    root = path.dirname(root);
  }
  for (const rel of [
    'dsh-go/tooling/android-node-probe/bunny-permissions.mjs',
    'dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs',
  ]) {
    if (!existsSync(path.join(root, rel))) throw Error('product_root_invalid: missing ' + rel + ' under ' + root);
  }
  return root;
}

export async function loadProduct(root) {
  const base = path.join(root, 'dsh-go', 'tooling', 'android-node-probe');
  const host = path.join(root, 'dsh-go', 'runtime', 'minimax-bot-host');
  const load = rel => import(pathToFileURL(path.join(root, rel)).href);
  const [permissions, actions, diagnostics, taskEvents] = await Promise.all([
    load('dsh-go/tooling/android-node-probe/bunny-permissions.mjs'),
    load('dsh-go/tooling/android-node-probe/bunny-actions.mjs'),
    load('dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs'),
    load('dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs'),
  ]);
  return { root, base, host, modules: { permissions, actions, diagnostics, taskEvents } };
}
