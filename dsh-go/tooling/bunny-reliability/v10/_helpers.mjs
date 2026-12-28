// SPDX-License-Identifier: AGPL-3.0-only
// Shared synthetic fixtures for the independent V10 acceptance tests.
import { zipSync, strToU8 } from '../../bunny-plugins/node_modules/fflate/esm/index.mjs';
import { parsePluginArchive } from '../../bunny-plugins/official.generated.mjs';

export const zip = (files) => Buffer.from(zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }));

export function manifest(name, version, skills, extra = {}) {
  return {
    schemaVersion: 1,
    name,
    version,
    author: 'Synthetic',
    description: 'Synthetic package for V10 acceptance',
    icon: 'icon.png',
    category: 'Other',
    exampleQueries: [],
    apps: [],
    mcpServers: [],
    skills,
    ...extra,
  };
}

export function skillFile(skill, description, body) {
  return strToU8('---\nname: ' + skill + '\ndescription: ' + description + '\n---\n' + body);
}

/** Build a local ZIP plugin. skills is a map skillName -> { body, description?, files? } */
export function pluginZip(name, version, skills, opts = {}) {
  const { extra = {}, prefix = '', manifestExtra = {} } = opts;
  const files = {};
  const names = Object.keys(skills).map((s) => 'skills/' + s + '/SKILL.md');
  const m = manifest(name, version, names, manifestExtra);
  files[prefix + '.minimax-plugin/plugin.json'] = strToU8(JSON.stringify(m));
  files[prefix + 'icon.png'] = strToU8('icon');
  for (const [skill, spec] of Object.entries(skills)) {
    const root = prefix + 'skills/' + skill + '/';
    files[root + 'SKILL.md'] = skillFile(skill, spec.description ?? skill + ' desc', spec.body ?? skill + ' body');
    for (const [path, content] of Object.entries(spec.files ?? {})) {
      files[root + path] = typeof content === 'string' ? strToU8(content) : content;
    }
  }
  for (const [path, content] of Object.entries(extra)) {
    files[prefix + path] = typeof content === 'string' ? strToU8(content) : content;
  }
  return zip(files).toString('base64');
}

export function gitZip(version, body, commitLetter, opts = {}) {
  const { name = 'demo', repo = 'owner/demo', skill = 'review', textExtra = '' } = opts;
  const root = 'repo/';
  const pluginRoot = root + 'plugins/' + name + '/';
  const files = {
    [root + '.minimax-plugin/marketplace.json']: strToU8(JSON.stringify({
      schemaVersion: 1,
      plugins: [{ name, path: 'plugins/' + name, deliveryTargets: ['desktop'] }],
    })),
    [pluginRoot + '.minimax-plugin/plugin.json']: strToU8(JSON.stringify(
      manifest(name, version, ['skills/' + skill + '/SKILL.md']),
    )),
    [pluginRoot + 'icon.png']: strToU8('icon'),
    [pluginRoot + 'skills/' + skill + '/SKILL.md']: skillFile(skill, skill + ' desc', body),
    [pluginRoot + 'skills/' + skill + '/references/help.md']: strToU8('REF ' + body + textExtra),
  };
  return zip(files).toString('base64');
}

export function repositoryRequest(version, body, commitLetter, extra = {}) {
  const bytes = gitZip(version, body, commitLetter);
  return {
    op: 'repository', kind: 'local', host: 'github.com', repo: 'owner/demo',
    subdir: '', commit: commitLetter.repeat(40), ref: 'HEAD', bytes, ...extra,
  };
}

export const localInstall = (bytes, extra = {}) => ({ op: 'install', kind: 'local', bytes, ...extra });
export const enablePlugin = (name, enabled = true) => ({ op: 'enable', id: 'plugin:' + name, enabled });

export async function enableSkill(turn, name) {
  const raw = await turn.load({ name }, (read) => read({ name }));
  return JSON.parse(raw);
}

export function fileRead(turn, action, params) {
  return JSON.parse(turn.file(action, params));
}

export function marketInstall(version, body, opts = {}) {
  const bytes = pluginZip('demo', version, opts.skills ?? { review: { body } }, opts);
  const buf = Buffer.from(bytes, 'base64');
  return {
    op: 'install', kind: 'market', name: 'demo', version,
    bytes, sha: createSha(buf), digest: parsePluginArchive(buf).digest.contentDigest,
    expires: Date.now() + 3600_000,
    ...(opts.previous ? { previous: opts.previous } : {}),
  };
}

import { createHash } from 'node:crypto';
export function createSha(buf) {
  return createHash('sha256').update(buf).digest('hex');
}
