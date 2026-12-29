// SPDX-License-Identifier: AGPL-3.0-only
// V14 combined notify/wake probe: 0/1/64/256 tasks SQL counts, expiry, isolation,
// missing-row init, immediate status change, and send_to_user vs SSE progress.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorld, permissionAsk, waitFor } from '../lib/scheduler-world.mjs';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const outFile = args.out ? path.resolve(String(args.out)) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = xs => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

const results = { root, node: process.version, at: new Date().toISOString(), scenarios: {}, assertions: [] };
function check(name, cond, detail) {
  results.assertions.push({ name, ok: Boolean(cond), ...(detail === undefined ? {} : { detail }) });
  if (!cond) results.failed = (results.failed || 0) + 1;
}
function instrument(world) {
  const stats = { prepares: 0, executions: 0, byKind: {}, stateQueries: [], stateQueryIdLists: [], rowsReturned: 0 };
  const prepare = world.rawDb.prepare.bind(world.rawDb);
  const kindOf = sql => {
    if (/FROM bunny_task_runtime/i.test(sql) && /^\s*SELECT/i.test(sql)) return 'runtimeStateSelect';
    if (/bunny_task_requests/i.test(sql) && /^\s*SELECT/i.test(sql)) return 'requestSelect';
    if (/bunny_task_requests/i.test(sql)) return 'requestWrite';
    if (/bunny_task_runtime/i.test(sql) && /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) return 'runtimeWrite';
    if (/bunny_task_events/i.test(sql)) return 'event';
    if (/^\s*SELECT/i.test(sql)) return 'otherSelect';
    return 'other';
  };
  world.rawDb.prepare = sql => {
    stats.prepares++;
    const stmt = prepare(sql);
    const kind = kindOf(sql);
    for (const method of ['all', 'get', 'run']) {
      if (typeof stmt[method] !== 'function') continue;
      const fn = stmt[method].bind(stmt);
      stmt[method] = (...a) => {
        stats.executions++;
        stats.byKind[kind] = (stats.byKind[kind] || 0) + 1;
        if (kind === 'runtimeStateSelect') {
          let ids = null;
          try { ids = JSON.parse(a[0]); } catch {}
          stats.stateQueries.push({ ids: Array.isArray(ids) ? ids.length : null });
          if (Array.isArray(ids)) stats.stateQueryIdLists.push(ids);
        }
        return fn(...a);
      };
    }
    return stmt;
  };
  return stats;
}
const reset = stats => { stats.executions = 0; stats.byKind = {}; stats.stateQueries = []; stats.stateQueryIdLists = []; stats.prepares = 0; };

const S = results.scenarios;

// N1: SQL counts and latency for 0/1/64/256 visible completed tasks (one warm-up, 5 samples).
S.wakeCounts = { byTaskCount: {} };
for (const count of [0, 1, 64, 256]) {
  const world = createWorld();
  for (let i = 0; i < count; i++) world.addTask('job' + i, { completion: { state: 'completed' } });
  const stats = instrument(world);
  const s = world.scheduler();
  await s.hasWakeWork(); // warm-up: seeds missing runtime rows
  const seedRows = world.rawDb.prepare('SELECT count(*) AS n FROM bunny_task_runtime').get().n;
  reset(stats);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    reset(stats);
    const t0 = performance.now();
    const wake = await s.hasWakeWork();
    samples.push({ ms: performance.now() - t0, wake, executions: stats.executions, byKind: { ...stats.byKind }, stateQueries: stats.stateQueries.length, stateIdsMax: Math.max(0, ...stats.stateQueries.map(q => q.ids ?? 0)) });
  }
  const first = samples[0];
  S.wakeCounts.byTaskCount[count] = {
    seedRows, samples: samples.map(x => +x.ms.toFixed(3)),
    medianMs: +median(samples.map(x => x.ms)).toFixed(3), minMs: +Math.min(...samples.map(x => x.ms)).toFixed(3), maxMs: +Math.max(...samples.map(x => x.ms)).toFixed(3),
    wake: first.wake, sqlPerPoll: first.executions, sqlByKind: first.byKind,
    runtimeStateSelectsPerPoll: first.stateQueries, stateIdsPerQuery: first.stateIdsMax,
  };
  check('N1 ' + count + ' tasks: expected one batched state query or zero', count === 0 ? first.stateQueries === 0 && first.byKind.runtimeStateSelect === undefined : (first.stateQueries === 1 && first.stateIdsMax === count), S.wakeCounts.byTaskCount[count]);
  check('N1 ' + count + ' tasks: no wake for completed tasks', first.wake === false);
  await s.close(); world.rawDb.close();
}
for (const count of [0, 1, 64, 256]) {
  const r = S.wakeCounts.byTaskCount[count];
  check('N1 ' + count + ' tasks: other queries counted separately', r.sqlByKind.requestSelect === (count === 0 ? 1 : 1), r.sqlByKind);
}

// N2: immediate status change at 256 tasks.
{
  const world = createWorld();
  for (let i = 0; i < 256; i++) world.addTask('job' + i, { completion: { state: 'completed' } });
  const stats = instrument(world);
  const s = world.scheduler();
  await s.hasWakeWork();
  reset(stats);
  const before = await s.hasWakeWork();
  world.rawDb.exec("UPDATE bunny_task_runtime SET state='running' WHERE session_id='job255'");
  const after = await s.hasWakeWork();
  const stateQueriesAfter = stats.stateQueries.length;
  world.rawDb.exec("UPDATE bunny_task_runtime SET state='completed' WHERE session_id='job255'");
  const back = await s.hasWakeWork();
  S.immediateChange256 = { before, after, back, stateQueriesAfter, stateQueriesTotal: stats.stateQueries.length, stateIdsMax: Math.max(...stats.stateQueries.map(q => q.ids ?? 0)) };
  check('N2 immediate running true / completed false at 256 tasks', before === false && after === true && back === false);
  check('N2 status queries remain one per poll', stats.stateQueries.length === 3 && S.immediateChange256.stateIdsMax === 256, S.immediateChange256);
  await s.close(); world.rawDb.close();
}

// N3: missing-row initialization (delete runtime rows, then poll).
{
  const world = createWorld();
  for (let i = 0; i < 64; i++) world.addTask('job' + i, { completion: { state: 'completed' } });
  const s = world.scheduler();
  await s.hasWakeWork();
  world.rawDb.exec('DELETE FROM bunny_task_runtime');
  const stats = instrument(world);
  reset(stats);
  const wake = await s.hasWakeWork();
  const rows = world.rawDb.prepare('SELECT count(*) AS n FROM bunny_task_runtime').get().n;
  S.missingRows = { wake, rows, sqlByKind: { ...stats.byKind }, stateQueries: stats.stateQueries.length, seedWrites: stats.byKind.runtimeWrite || 0 };
  check('N3 missing rows initialized and no wake for completed', wake === false && rows === 64 && stats.stateQueries.length === 1, S.missingRows);
  await s.close(); world.rawDb.close();
}

// N4: expired approval during poll (short TTL), status flips to failed once.
{
  const world = createWorld();
  world.addTask('exp', { queuedAt: 100 });
  const s = world.scheduler();
  await s.kick();
  const ask = permissionAsk({ sessionId: 'exp', requestId: 'perm_aaaaaaaa-2222-3333-4444-555555555555', createdAt: world.now, expiresAt: world.now + 1000 });
  world.finish(s, world.submissions[0], 'completed', { ask });
  await waitFor(async () => (await s.getTask('exp')).state === 'waiting_approval', 'waiting approval');
  const beforeWake = await s.hasWakeWork();
  const beforeRow = world.rawDb.prepare("SELECT status FROM bunny_task_requests WHERE request_id=?").get(ask.permission.requestId);
  world.advance(1500);
  const stats = instrument(world);
  reset(stats);
  const wake = await s.hasWakeWork();
  const afterRow = world.rawDb.prepare("SELECT status FROM bunny_task_requests WHERE request_id=?").get(ask.permission.requestId);
  const runtime = world.rawDb.prepare("SELECT state,error FROM bunny_task_runtime WHERE session_id='exp'").get();
  const task = await s.getTask('exp');
  S.expiredApproval = { beforeWake, beforeStatus: beforeRow?.status, wake, afterStatus: afterRow?.status, runtime, taskState: task.state, taskError: task.error, sqlByKind: { ...stats.byKind }, stateQueries: stats.stateQueries.length };
  check('N4 waiting approval does not wake', beforeWake === false && beforeRow?.status === 'pending');
  check('N4 expired approval fails closed', wake === false && afterRow?.status === 'expired' && runtime.state === 'failed' && runtime.error === 'permission_expired' && task.state === 'failed', S.expiredApproval);
  await s.close(); world.rawDb.close();
}

// N5: account isolation: hidden running task from another owner must not wake or enter SQL ids.
{
  const world = createWorld();
  for (let i = 0; i < 64; i++) world.addTask('job' + i, { completion: { state: 'completed' } });
  const stats = instrument(world);
  const s = world.scheduler();
  await s.hasWakeWork();
  const hidden = new Set(['hidden']);
  world.addTask('hidden', { completion: { state: 'completed' } });
  await s.hasWakeWork(); // seed runtime row while visible
  const origList = world.tasks.listTasks.bind(world.tasks);
  world.tasks.listTasks = async (a) => (await origList(a)).filter(v => !hidden.has(v.sessionId));
  world.rawDb.exec("UPDATE bunny_task_runtime SET state='running' WHERE session_id='hidden'");
  reset(stats);
  const isolated = await s.hasWakeWork();
  const capturedIds = stats.stateQueryIdLists[0] || [];
  world.tasks.listTasks = origList;
  const visibleWake = await s.hasWakeWork();
  S.accountIsolation = { isolated, visibleWake, capturedIdsCount: capturedIds.length, hiddenIncluded: capturedIds.includes('hidden'), stateQueries: stats.stateQueries.length, totalQueries: stats.executions };
  check('N5 hidden running task does not wake and not in state ids', isolated === false && capturedIds.length === 64 && !capturedIds.includes('hidden'), S.accountIsolation);
  check('N5 visible running task wakes after unhide', visibleWake === true);
  await s.close(); world.rawDb.close();
}

// N6: send_to_user segmented publish vs SSE tokens along preview's publish callback shape.
{
  const actionsUrl = pathToFileURL(path.join(root, 'dsh-go/tooling/android-node-probe/bunny-actions.mjs')).href;
  const { coordinate } = await import(actionsUrl);
  const previewPath = path.join(root, 'dsh-go/tooling/android-node-probe/bunny-preview.mjs');
  const preview = fs.readFileSync(previewPath, 'utf8');
  const shapeOk = /const start=run\.progress\?\?0;\s*\n\s*await ctx\.publish\(parts\);\s*\n\s*parts\.forEach\(\(_,i\)=>patch\(ctx\.replyId\(start\+i\),\{progress:true,dispatchProject:run\.spaceId\?\?undefined\}\)\);\s*\n\s*run\.progress=\(run\.progress\?\?0\)\+parts\.length;/.test(preview);
  const model = { providerId: 'p', modelId: 'm', apiFormat: 'openai-completions', contextWindow: 200000, maxTokens: 1000 };
  const toolCall = (name, params, id) => ({ choices: [{ delta: { tool_calls: [{ id, function: { name, arguments: JSON.stringify(params) } }] } }] });
  const publishCalls = [], patchCalls = [];
  let sseTokens = 0;
  const run = { id: 'notify-progress', model, worker: model, replyThroughSend: true, progress: 0, source: { kind: 'main', sessionId: 'root' } };
  const script = [
    onEvent => { onEvent({ choices: [{ delta: { content: 'ss' } }] }); sseTokens++; onEvent(toolCall('send_to_user', { content: ['阶段 A', '阶段 B'], end_turn: false }, 'p1')); },
    onEvent => onEvent(toolCall('send_to_user', { content: ['阶段 A', '阶段 B'], end_turn: false }, 'p2')),
    onEvent => onEvent(toolCall('send_to_user', { content: ['阶段 A', '结论 C'], end_turn: true }, 'p3')),
  ];
  const out = await coordinate(run, {
    input: [{ role: 'user', content: '汇报' }], check() {}, chief: {},
    async publish(parts) {
      const start = run.progress ?? 0;
      await sleep(2);
      publishCalls.push([...parts]);
      parts.forEach((_, i) => patchCalls.push('reply-' + (start + i)));
      run.progress = (run.progress ?? 0) + parts.length;
    },
    client: { async stream({ onEvent }) { const step = script.shift(); if (!step) throw Error('unexpected_step'); step(onEvent); } },
  }, () => {});
  // SSE-only turn.
  const run2 = { id: 'sse', model, source: { kind: 'main', sessionId: 'root' } };
  const publishes2 = []; let tokens2 = 0;
  const out2 = await coordinate(run2, {
    input: [{ role: 'user', content: '流式' }], check() {}, publish: async p => publishes2.push(...p),
    client: { async stream({ onEvent }) { for (const t of ['A', 'B', 'C']) { onEvent({ choices: [{ delta: { content: t } }] }); tokens2++; } } },
  }, () => {});
  S.publishProgress = {
    previewPublishCallbackShapePresent: shapeOk,
    progress: run.progress, publishCalls: publishCalls.length, publishedParts: publishCalls.flat().length,
    progressPatches: patchCalls.length, patchIds: patchCalls, sseTokensInTurn: sseTokens,
    result: out.join('|'), plain: { progress: run2.progress ?? 0, publishes: publishes2.length, tokens: tokens2, result: out2.join('') },
    boundary: 'Real coordinate() with the same publish callback shape as bunny-preview.mjs:801-806; full preview HTTP server not started.',
  };
  check('N6 preview publish shape present in product', shapeOk);
  check('N6 progress increments only per send_to_user part', run.progress === 2 && publishCalls.length === 1 && publishCalls[0].length === 2 && patchCalls.length === 2);
  check('N6 duplicate and terminal sends do not republish; terminal dedupes', out.join('|') === '结论 C' && run.progress === 2);
  check('N6 SSE tokens never change progress', (run2.progress ?? 0) === 0 && publishes2.length === 0 && tokens2 === 3 && out2.join('') === 'ABC');
}

results.summary = { assertions: results.assertions.length, passed: results.assertions.filter(a => a.ok).length, failed: results.assertions.filter(a => !a.ok).length };
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n'); }
console.log(JSON.stringify(results, null, 2));
process.exitCode = results.summary.failed ? 1 : 0;
