#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// T-MCode-Bunny-Reliability-V6 runner. Wraps the Stage 1/2/4/5 checks and
// exposes the Stage 3 soak commands. --resume reads CHECKPOINT.json and skips
// stages already marked completed (soak tracks need --soak or --track).
// Usage:
//   node run.mjs --list
//   node run.mjs --resume            # run unfinished non-soak stages
//   node run.mjs --stage=s1|s2|s4|s5
//   node run.mjs --stage=s3 --track=A|B|C [--minutes=120] [--rounds=10000]
//   node run.mjs --verify            # check-refs + sanitize-check + git status
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const RUNS = path.resolve(process.env.V6_RUNS || path.join(REPO, '..', 'v6-runs'));
const args = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const i = a.indexOf('='); return i === -1 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const env = { ...process.env, V6_RUNS: RUNS };
const TEST = name => path.join(HERE, 'tests', name);

const STAGES = {
  s1: { title: 'Stage 1 resource lifecycle', kind: 'test', steps: [
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s1-resource-lifecycle.test.mjs')], log: 's1.log' },
  ] },
  s2: { title: 'Stage 2 database scale', kind: 'bench', steps: [
    { cmd: ['--expose-gc', path.join(HERE, 'bench', 'db-scale.mjs'), '--result=db-scale.json', '--resume'], log: 'db-scale.log' },
  ] },
  s4: { title: 'Stage 4 fault injection (30 scenarios)', kind: 'test', fresh: ['results/s4-faults.jsonl'], steps: [
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s4-stream-context.test.mjs')], log: 's4-stream-context.log' },
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s4-approval.test.mjs')], log: 's4-approval.log' },
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s4-browser-ubuntu.test.mjs')], log: 's4-browser-ubuntu.log' },
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s4-storage-schedule.test.mjs')], log: 's4-storage-schedule.log' },
  ] },
  s5: { title: 'Stage 5 V5/V6 regression', kind: 'test', steps: [
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s5-v5-regression.test.mjs')], log: 's5.log' },
  ] },
  s7: { title: 'Stage 7 diagnostics vocabulary characterisation', kind: 'test', steps: [
    { cmd: ['--test', '--test-reporter=spec', '--test-concurrency=1', TEST('s7-diagnostics.test.mjs')], log: 's7.log' },
  ] },
};

function loadCheckpoint() {
  for (const file of [path.join(HERE, 'CHECKPOINT.json'), path.join(RUNS, 'CHECKPOINT.json')]) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  }
  return null;
}
function runStep(stage, step) {
  const logDir = path.join(RUNS, 'logs'); fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, step.log);
  const started = Date.now();
  const res = spawnSync(process.execPath, step.cmd, { cwd: HERE, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(logFile, (res.stdout ?? '') + (res.stderr ?? ''));
  const tail = ((res.stdout ?? '').split('\n').filter(l => /^# |^ℹ |^✔ |^✖ |not ok|tests |pass |fail /.test(l)).slice(-12).join('\n'));
  console.log('[' + stage + '] ' + step.log + ' rc=' + res.status + ' in ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
  if (tail) console.log(tail);
  return res.status === 0;
}
function runStage(id) {
  const stage = STAGES[id];
  if (!stage) { console.log('no runnable stage ' + id + ' (valid: ' + Object.keys(STAGES).join(', ') + ')'); return false; }
  for (const rel of stage.fresh ?? []) { try { fs.unlinkSync(path.join(RUNS, rel)); } catch {} }
  let ok = true;
  for (const step of stage.steps) ok = runStep(id, step) && ok;
  return ok;
}
function soakCommand(track) {
  if (track === 'A') return 'node --expose-gc soak/soak.mjs --minutes=' + (args.minutes ?? 120) + ' --label=trackA-120m --sampleMs=30000';
  if (track === 'B') return 'bash ' + path.join(RUNS, 'trackB-driver.sh') + '   # 24 x 5 min independent processes';
  if (track === 'C') return 'node --expose-gc soak/track-c.mjs --rounds=' + (args.rounds ?? 10000) + ' --label=trackC-10k --maxMinutes=90 --sampleMs=30000 --restartEvery=500';
  return null;
}
function verify() {
  const tools = path.join(HERE, 'tools');
  let ok = true;
  for (const [name, file] of [['check-refs', 'check-refs.mjs'], ['sanitize-check', 'sanitize-check.mjs']]) {
    const r = spawnSync(process.execPath, [path.join(tools, file)], { cwd: REPO, env, stdio: 'inherit' });
    console.log('[verify] ' + name + ' rc=' + r.status);
    ok = ok && r.status === 0;
  }
  const st = spawnSync('git', ['-C', REPO, 'status', '--short'], { encoding: 'utf8' });
  console.log('[verify] git status --short:\n' + (st.stdout || '').trimEnd());
  return ok;
}

if (args.help || (!Object.keys(args).length)) {
  console.log('Usage: node run.mjs --list | --resume [--force] | --stage=s1|s2|s4|s5|s7 | --stage=s3 --track=A|B|C [--run] | --verify');
  process.exit(0);
}
if (args.list) {
  console.log('Runnable stages: ' + Object.keys(STAGES).join(', '));
  console.log('Soak tracks (not run by --resume unless --soak): A=120min continuous, B=24x5min fresh processes, C=>=10000 lifecycle rounds');
  const cp = loadCheckpoint();
  if (cp) console.log(JSON.stringify(Object.fromEntries(Object.entries(cp.stages ?? {}).map(([k, v]) => [k, v.status])), null, 1));
  process.exit(0);
}
if (args.verify) process.exit(verify() ? 0 : 1);

let ok = true;
if (args.stage) {
  if (args.stage === 's3') {
    const cmd = soakCommand(args.track);
    if (!cmd) { console.log('use --track=A|B|C'); process.exit(2); }
    console.log('Run (wall clock is real):\n  cd ' + HERE + ' && V6_RUNS=' + RUNS + ' ' + cmd);
    if (args.run) {
      const parts = cmd.split(/\s+/);
      if (parts[0] === 'bash') { const r = spawnSync('bash', [parts[1]], { cwd: HERE, env, stdio: 'inherit' }); ok = r.status === 0; }
      else { const r = spawnSync(process.execPath, cmd.replace(/^node\s+/, '').split(/\s+/), { cwd: HERE, env, stdio: 'inherit' }); ok = r.status === 0; }
    }
  } else if (args.stage === 'all') {
    for (const id of Object.keys(STAGES)) ok = runStage(id) && ok;
  } else ok = runStage(args.stage);
} else if (args.resume) {
  const cp = loadCheckpoint();
  for (const id of Object.keys(STAGES)) {
    const status = cp?.stages?.[id]?.status;
    if (status === 'completed' && !args.force) { console.log('[resume] skip ' + id + ' (checkpoint: completed)'); continue; }
    console.log('[resume] run ' + id);
    ok = runStage(id) && ok;
  }
  if (args.soak) {
    for (const track of ['A', 'B', 'C']) console.log('[resume] soak ' + track + ': cd ' + HERE + ' && V6_RUNS=' + RUNS + ' ' + soakCommand(track));
  } else {
    console.log('[resume] soak tracks are wall-clock long; run explicitly with --stage=s3 --track=A|B|C --run (or the commands in README.md)');
  }
} else if (args.soak) {
  for (const track of ['A', 'B', 'C']) console.log(soakCommand(track));
} else {
  console.log('nothing to do; see --help');
  process.exit(2);
}
process.exit(ok ? 0 : 1);
