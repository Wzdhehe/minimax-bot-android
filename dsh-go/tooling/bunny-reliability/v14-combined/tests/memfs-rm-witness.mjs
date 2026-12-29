// SPDX-License-Identifier: AGPL-3.0-only
// Minimal witness for the V14 combined store-open retention (DEF-V14C-001).
// Shows that bundled memfs 4.51.1 Superblock.rm()/rmdir() delete only the Link and
// never unlink inodes, so each standalone() builtin parse leaves inode buffers alive.
// Host Node only; synthetic input, no device/account/network.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.cwd()));
const memfsEntry = path.resolve(String(args.memfs || path.join(root,
  'dsh-go/tooling/bunny-plugins/node_modules/memfs/lib/index.js')));
const skillPath = args.skill ? path.resolve(String(args.skill)) : null;
const opens = Number(args.opens || 30);
const outFile = args.out ? path.resolve(String(args.out)) : null;
const mode = String(args.mode || 'rm');

const { fs: mfs, vol } = await import(pathToFileURL(memfsEntry).href);
const body = skillPath ? fs.readFileSync(skillPath, 'utf8') : 'x'.repeat(2764);
const snap = () => {
  const u = process.memoryUsage();
  return { external: u.external, arrayBuffers: u.arrayBuffers, heapUsed: u.heapUsed, rss: u.rss };
};
const gc = async () => {
  await new Promise(r => setTimeout(r, 30)); global.gc(); global.gc();
  await new Promise(r => setTimeout(r, 10)); global.gc(); global.gc();
};
const core = vol._core;
const inodeStats = () => {
  const rows = Object.values(core.inodes).map(n => ({ ino: n.ino, size: n.size, capacity: n.capacity, bufLen: n.buf ? n.buf.length : 0 }));
  return { count: rows.length, fileInodes: rows.filter(r => r.bufLen > 0).length,
    bufferBytes: rows.reduce((s, r) => s + r.bufLen, 0), rows };
};

await gc();
const base = snap();
const inodesBefore = inodeStats();
for (let i = 0; i < opens; i++) {
  await mfs.promises.mkdir('/scratch', { recursive: true });
  const dir = await mfs.promises.mkdtemp('/scratch/import-');
  await mfs.promises.mkdir(dir + '/input');
  await mfs.promises.writeFile(dir + '/input/SKILL.md', body);
  if (mode === 'rm-read') {
    const txt = await mfs.promises.readFile(dir + '/input/SKILL.md', 'utf8');
    // Mirrors mobile.mjs standalone(): decode text, and SkillRegistry refresh reads the file.
    new TextDecoder('utf8', { fatal: true }).decode(Buffer.from(txt));
  }
  if (mode === 'unlink-control') {
    await mfs.promises.unlink(dir + '/input/SKILL.md');
    await mfs.promises.rmdir(dir + '/input');
    await mfs.promises.rmdir(dir);
  } else {
    await mfs.promises.rm(dir, { recursive: true, force: true });
  }
}
await gc();
const after = snap();
const inodesAfter = inodeStats();
const result = {
  witness: 'memfs-rm-inode-retention/1', node: process.version, memfs: JSON.parse(fs.readFileSync(path.join(path.dirname(memfsEntry), '..', 'package.json'), 'utf8')).version,
  mode, opens, bodyBytes: Buffer.byteLength(body),
  base, after,
  deltaExternal: after.external - base.external,
  deltaArrayBuffers: after.arrayBuffers - base.arrayBuffers,
  deltaHeapUsed: after.heapUsed - base.heapUsed,
  deltaRss: after.rss - base.rss,
  inodesBefore: { count: inodesBefore.count, fileInodes: inodesBefore.fileInodes, bufferBytes: inodesBefore.bufferBytes },
  inodesAfter: { count: inodesAfter.count, fileInodes: inodesAfter.fileInodes, bufferBytes: inodesAfter.bufferBytes },
  retainedFileCapacityBytes: inodesAfter.rows.filter(r => r.bufLen > 0).reduce((s, r) => s + r.capacity, 0),
  note: 'Host memfs witness only. Product embed is mobile.generated.mjs built with memfs 4.51.1 (same Superblock.rm). Not an Android runtime measurement.',
};
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n'); }
console.log(JSON.stringify(result, null, 2));
