// SPDX-License-Identifier: AGPL-3.0-only
// Segmented launcher: each segment is a fresh Node process (fresh V8 heap,
// same SQLite file). Existing segment files are reused so re-running the same
// command resumes until the requested cumulative wall time is reached.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const outDir = path.resolve(String(args.out || path.join(here, '..', 'out')));
fs.mkdirSync(outDir, { recursive: true });
const tag = String(args.tag || args.mode || 'bounded').replace(/[^A-Za-z0-9_-]/g, '_');
const mode = String(args.mode || 'bounded');
const totalSec = Number(args.total ?? 5520);
const segmentSec = Number(args.segment ?? 900);
const intervalSec = Number(args.interval ?? 15);
const maxRate = Number(args['max-rate'] ?? 9);
const retentionDays = Number(args.retention ?? 30);
const maxRows = Number(args['max-rows'] ?? 120000);
const maxAttempts = Number(args.attempts ?? 3);
const statusPath = path.join(outDir, tag + '-status.json');
const logPath = path.join(outDir, tag + '-launcher.log');
const worker = path.join(here, 'soak.mjs');

function segFile(index) { return path.join(outDir, tag + '-seg' + String(index).padStart(3, '0') + '.json'); }
function readExisting() {
  const segments = [];
  let nextIndex = 0;
  for (const name of fs.readdirSync(outDir)) {
    const m = new RegExp('^' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-seg(\\d{3})\\.json$').exec(name);
    if (!m) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(outDir, name), 'utf8'));
      if (!Number.isFinite(data.actualMs) || data.actualMs <= 0) continue;
      const index = Number(m[1]);
      segments.push({ index, file: name, pid: data.pid, startedAt: data.startedAt, endedAt: data.endedAt,
        actualMs: data.actualMs, iterations: data.iterations, errors: data.errors });
      if (index + 1 > nextIndex) nextIndex = index + 1;
    } catch {}
  }
  segments.sort((a, b) => a.index - b.index);
  return { segments, nextIndex };
}
function writeStatus(extra = {}) {
  const { segments } = readExisting();
  const completedMs = segments.reduce((a, s) => a + (s.actualMs || 0), 0);
  const first = segments.length ? Math.min(...segments.map(s => s.startedAt)) : Date.now();
  const last = segments.length ? Math.max(...segments.map(s => s.endedAt)) : Date.now();
  const status = {
    tag, mode, root, launcherPid: process.pid,
    targetSec: totalSec, completedMs, completedSec: +(completedMs / 1000).toFixed(3),
    wallStartedAt: first, wallEndedAt: last, wallElapsedMs: last - first,
    segments, updatedAt: Date.now(), ...extra,
  };
  fs.writeFileSync(statusPath, JSON.stringify(status, null, 2));
  return status;
}

let status = writeStatus({ phase: 'starting' });
console.log('[launcher]', tag, 'resume', status.completedSec, 's /', totalSec, 's', 'segments', status.segments.length);
if (status.completedMs >= totalSec * 1000) {
  writeStatus({ phase: 'done' });
  console.log('[launcher]', tag, 'already complete');
  process.exit(0);
}

let failedAttempts = 0;
while (true) {
  const current = readExisting();
  const completedMs = current.segments.reduce((a, s) => a + (s.actualMs || 0), 0);
  if (completedMs >= totalSec * 1000) {
    const done = writeStatus({ phase: 'done' });
    console.log('[launcher]', tag, 'done', done.completedSec, 's in', done.segments.length, 'segments');
    process.exit(0);
  }
  const remainingSec = Math.ceil((totalSec * 1000 - completedMs) / 1000);
  const durationSec = Math.max(1, Math.min(segmentSec, remainingSec));
  const index = current.nextIndex + failedAttempts;
  const childArgs = [
    '--expose-gc', worker,
    '--root=' + root,
    '--out=' + outDir,
    '--tag=' + tag,
    '--mode=' + mode,
    '--duration=' + durationSec,
    '--segment=' + index,
    '--interval=' + intervalSec,
    '--max-rate=' + maxRate,
    '--retention=' + retentionDays,
    '--max-rows=' + maxRows,
  ];
  writeStatus({ phase: 'running', currentSegment: index, currentDurationSec: durationSec,
    attempts: failedAttempts, lastError: null });
  console.log('[launcher]', tag, 'start segment', index, 'duration', durationSec, 'remaining', remainingSec);
  const started = Date.now();
  const code = await new Promise((resolve) => {
    const log = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, childArgs, { cwd: here, stdio: ['ignore', log, log] });
    child.on('error', (error) => {
      fs.writeSync(log, '\n[launcher] spawn error ' + String(error) + '\n');
      resolve(1);
    });
    child.on('exit', (c, signal) => {
      fs.writeSync(log, '\n[launcher] segment ' + index + ' exit=' + c + ' signal=' + signal + ' wallMs=' + (Date.now() - started) + '\n');
      resolve(c ?? 1);
    });
  });
  const file = segFile(index);
  let ok = false;
  if (code === 0 && fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      ok = Number.isFinite(data.actualMs) && data.actualMs > 0 && data.errors === 0 && !data.fatal;
    } catch {}
  }
  if (!ok) {
    failedAttempts++;
    writeStatus({ phase: 'retrying', currentSegment: index, attempts: failedAttempts,
      lastError: 'segment_failed_exit_' + code });
    console.error('[launcher]', tag, 'segment', index, 'failed exit', code, 'attempt', failedAttempts);
    if (failedAttempts >= maxAttempts) {
      writeStatus({ phase: 'failed', attempts: failedAttempts, lastError: 'segment_failed_exit_' + code });
      process.exit(1);
    }
    continue;
  }
  failedAttempts = 0;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const st = writeStatus({ phase: 'running', currentSegment: null, attempts: 0, lastError: null });
  console.log('[launcher]', tag, 'segment', index, 'ok', data.actualMs, 'ms iterations', data.iterations,
    'completed', st.completedSec, '/', totalSec);
}
