// SPDX-License-Identifier: AGPL-3.0-only
// Research-only helpers for V11 combined recheck probes. Not a product module.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
export const pluginsDir = path.join(repoRoot, 'dsh-go', 'tooling', 'bunny-plugins');
export const probeDir = path.join(repoRoot, 'dsh-go', 'tooling', 'android-node-probe');
export const hostDir = path.join(repoRoot, 'dsh-go', 'runtime', 'minimax-bot-host');
export const tmpBase = process.env.V11_RECHECK_TMP || path.join(os.tmpdir(), 'v11-reference-recheck');

const requireFromPlugins = createRequire(path.join(pluginsDir, 'package.json'));
export const fflate = requireFromPlugins('fflate');
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function generatedPath(file) {
  const full = path.join(pluginsDir, file);
  if (!existsSync(full)) {
    throw new Error('Missing generated module ' + full + '; build the pinned reader bundle first (see README).');
  }
  return full;
}

export async function loadOfficial() {
  return import(pathToFileURL(generatedPath('official.generated.mjs')).href);
}

// Host-only compatibility: the pinned bundle resolves skill roots with POSIX
// path functions against an in-memory POSIX scratch filesystem. On win32 the
// resulting backslashes fail the root containment check, including the built-in
// code-review skill. This materializes a normalized copy under tmpBase; it never
// edits repository files and is not used on POSIX hosts.
export async function loadMobile() {
  if (process.platform !== 'win32') return import(pathToFileURL(generatedPath('mobile.generated.mjs')).href);
  mkdirSync(tmpBase, { recursive: true });
  const sourcePath = generatedPath('mobile.generated.mjs');
  let src = readFileSync(sourcePath, 'utf8');
  const patched = path.join(tmpBase, 'mobile.win32-compat.mjs');
  if (!existsSync(patched)) {
    const header = "const __v11rNorm = (x) => String(x).replace(/\\\\/g, '/').replace(/\\/+$/, '');\nconst __v11rInside = (file, root) => { const f=__v11rNorm(file), r=__v11rNorm(root); return f===r || f.startsWith(r + '/'); };\n";
    const markers = [
      ['return fileLocation === root.canonicalPath || fileLocation.startsWith(`${root.canonicalPath}${path12.sep}`);',
        'return __v11rInside(fileLocation, root.canonicalPath);'],
      ['(home) => root.canonicalPath === home || root.canonicalPath.startsWith(`${home}${path12.sep}`)',
        '(home) => __v11rInside(root.canonicalPath, home)'],
      ['const entry = entries.find((e) => e.skillDir === skill.skillRoot);',
        'const entry = entries.find((e) => __v11rNorm(e.skillDir) === __v11rNorm(skill.skillRoot));'],
    ];
    for (const [from, to] of markers) {
      if (!src.includes(from)) throw new Error('mobile.generated.mjs markers changed; update host-only compat helper');
      src = src.replace(from, to);
    }
    writeFileSync(patched, header + src);
  }
  return import(pathToFileURL(patched).href);
}

export async function loadProbeModule(name) {
  return import(pathToFileURL(path.join(probeDir, name)).href);
}

export function u8(value) {
  return value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
}

export function skillMd({ name, description = 'Synthetic skill', body = 'Synthetic skill body.' }) {
  return `---
name: ${name}
description: ${description}
---
${body}`;
}

export function buildPackage({
  name = 'demo',
  version = '1.0.0',
  description = 'Synthetic test plugin',
  author = 'Probe',
  skills = [{ name: 'review', description: 'Inspect synthetic data', body: 'Synthetic skill body.' }],
  fields = {},
  extra = {},
  level = 0,
  omitSkillsField = false,
} = {}) {
  const manifest = {
    schemaVersion: 1,
    name,
    version,
    author,
    description,
    icon: 'icon.png',
    category: 'Other',
    exampleQueries: [],
    apps: [],
    mcpServers: [],
    ...(omitSkillsField ? {} : { skills: skills.map((s) => `skills/${s.name}/SKILL.md`) }),
    ...fields,
  };
  const files = {
    '.minimax-plugin/plugin.json': u8(JSON.stringify(manifest)),
    'icon.png': u8('synthetic-icon'),
  };
  for (const skill of skills) {
    files[`skills/${skill.name}/SKILL.md`] = u8(skillMd(skill));
    for (const [rel, content] of Object.entries(skill.extra ?? {})) {
      files[`skills/${skill.name}/${rel}`] = u8(content);
    }
  }
  for (const [rel, content] of Object.entries(extra)) files[rel] = u8(content);
  return {
    manifest,
    files,
    zip: Buffer.from(fflate.zipSync(files, { level, mtime: new Date(2000, 0, 1) })),
  };
}

export async function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

export async function withTempDir(prefix, fn) {
  mkdirSync(tmpBase, { recursive: true });
  const dir = await mkdtemp(path.join(tmpBase, prefix));
  try { return await fn(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

export const installRequest = (kind, zip, extra = {}) => ({
  op: 'install', kind, bytes: Buffer.from(zip).toString('base64'), ...extra,
});

export function summary(value) {
  if (value === undefined) return 'undefined';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 240 ? text.slice(0, 237) + '...' : text;
}
