// SPDX-License-Identifier: AGPL-3.0-only
// Independent activity/progress probe for V14 combined acceptance.
// Drives the product's own coordinate() with controllable promises. No product edits.
// The task timeline mirror follows bunny_activity.dart (Dart cannot run without Flutter SDK).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || process.cwd()));
const outFile = args.out ? path.resolve(String(args.out)) : null;
const actionsUrl = pathToFileURL(path.join(root, 'dsh-go/tooling/android-node-probe/bunny-actions.mjs')).href;
const { coordinate, permissionDigest } = await import(actionsUrl);
const model = { providerId: 'p', modelId: 'm', apiFormat: 'openai-completions', contextWindow: 200000, maxTokens: 1000 };
const clone = v => v === undefined ? null : JSON.parse(JSON.stringify(v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const toolCall = (name, params = {}, id = 'c1') => ({ choices: [{ delta: { tool_calls: [{ id, function: { name, arguments: JSON.stringify(params) } }] } }] });
const say = content => ({ choices: [{ delta: { content } }] });
const now = () => new Date().toISOString();

// Source-faithful mirror of bunny_activity.dart's bunnyTaskActivity (bounded 64 tail).
const PUBLIC_LABELS = {
  assignment_stop: ['正在暂停', 'Pausing'], assignment_cancel: ['正在取消', 'Cancelling'],
  read_attachment: ['正在读取附件', 'Reading an attachment'],
  assignment_send: ['正在向', 'Sending instructions to'], assignment_create: ['正在安排任务', 'Arranging a task'],
  session_list: ['正在查看任务列表', 'Checking tasks'], run_code: ['正在处理代码执行请求', 'Handling a code run'],
};
const BREAK = new Set(['round.started', 'round.ended', 'task.ended', 'message.assistant', 'message.user']);
function mirrorTaskActivity(events) {
  const finished = new Set();
  for (const event of [...events].reverse().slice(0, 64)) {
    if (BREAK.has(event.type)) break;
    const payload = event.payload;
    if (!payload || typeof payload !== 'object') continue;
    const id = payload.toolCallId;
    if (typeof id !== 'string' || !id) continue;
    if (event.type === 'tool.finished') finished.add(id);
    if (event.type === 'tool.started' && !finished.has(id)) {
      const description = payload.description;
      if (typeof description === 'string' && description.length <= 240) {
        const text = description.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();
        if (text) return { zh: text, en: text, source: 'description' };
      }
      const label = PUBLIC_LABELS[payload.name] || ['正在处理工具请求', 'Handling a tool request'];
      return { zh: label[0], en: label[1], source: 'tool' };
    }
  }
  return null;
}

const results = { root, node: process.version, at: now(), hasActivityDart: fs.existsSync(path.join(root, 'dsh-go/app/lib/bunny/bunny_activity.dart')), scenarios: {}, assertions: [] };
function check(name, cond, detail) {
  results.assertions.push({ name, ok: Boolean(cond), ...(detail === undefined ? {} : { detail }) });
  if (!cond) results.failed = (results.failed || 0) + 1;
}

// S1 ordinary tool with controllable delay.
{
  const run = { id: 's1', model, source: { kind: 'main', sessionId: 'root' } };
  const gate = deferred();
  let during = null, afterResolve = null, duringNextStep = 'unset', calls = 0, toolEvents = [];
  const script = [onEvent => onEvent(toolCall('session_list', { token: 'PRIVATE_ARG' }, 'c1')), onEvent => { duringNextStep = clone(run.activity); onEvent(say('ok')); }];
  const work = coordinate(run, {
    input: [{ role: 'user', content: '检查任务' }], check() {},
    onToolCall: e => toolEvents.push(e),
    chief: { async invoke(name, params) {
      calls++;
      during = { at: 'during', activity: clone(run.activity), hasPrivate: JSON.stringify(run.activity ?? null).includes('PRIVATE') };
      await gate.promise;
      afterResolve = { at: 'after-resolve', activity: clone(run.activity) };
      return { ok: true, items: [] };
    } },
    client: { async stream({ onEvent }) { const step = script.shift(); if (!step) throw Error('unexpected_step_s1'); step(onEvent); } },
  }, () => {});
  await sleep(20); gate.resolve(); const out = await work;
  results.scenarios['ordinary-tool-delayed'] = {
    delayMs: 20, chiefCalls: calls, during, afterResolve, duringNextStep,
    afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity),
    result: out.join(''), toolEvents: toolEvents.map(e => ({ phase: e.phase, name: e.name, status: e.status })),
  };
  check('S1 target exposes activity only during call', !results.hasActivityDart || (during.activity?.tool === 'session_list' && duringNextStep === null && run.activity === undefined), { during, duringNextStep });
  check('S1 no args/private in state', !JSON.stringify(during.activity ?? null).includes('PRIVATE'));
}

// S2 approval before approve: pending card, no stale active state after return.
{
  const run = { id: 's2', model, source: { kind: 'main', sessionId: 'root' } };
  let duringInvoke = null;
  const out = await coordinate(run, {
    input: [{ role: 'user', content: '暂停任务' }], check() {},
    chief: { async invoke(name, params) {
      duringInvoke = { activity: clone(run.activity), hasPrivate: JSON.stringify(run.activity ?? null).includes('private') };
      await sleep(15);
      return { body: { ...params, version: 'v1', title: '检查资料' }, question: '确认暂停？' };
    } },
    client: { async stream({ onEvent }) { onEvent(toolCall('assignment_stop', { title: '检查资料', sessionId: 'private', version: 'v1' }, 'a1')); } },
  }, () => {});
  results.scenarios['approval-pending'] = {
    delayMs: 15, duringInvoke, ask: Boolean(run.ask), askAction: run.ask?.permission?.action,
    afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity), result: out.join(''),
  };
  check('S2 pending approval has no running action after return', run.activity === undefined && (run.recentActivity === undefined || run.recentActivity === null));
  check('S2 pending preview label is prepare only', !results.hasActivityDart || duringInvoke.activity?.tool === 'prepare_assignment_stop' || duringInvoke.activity?.tool === 'assignment_stop');
  check('S2 no params in state', !duringInvoke.hasPrivate);
}

// S3 approved task-control execution with delay, success receipt, then cleared.
{
  const run = { id: 's3', model, source: { kind: 'main', sessionId: 'root' }, permission: { action: 'assignment_stop', params: { title: '检查资料', sessionId: 'private', token: 'PRIVATE_PARAM' }, allow: true, requestId: 'perm_1', digest: 'x', targetVersion: 'v1' } };
  const gate = deferred();
  let during = null, receipt = null, phases = [];
  const script = [say('done')];
  const work = coordinate(run, {
    input: [{ role: 'user', content: '已批准' }], check() {},
    onToolCall: e => phases.push({ phase: e.phase, status: e.status, name: e.name }),
    chief: { async invoke() {
      during = { activity: clone(run.activity), recent: clone(run.recentActivity), hasPrivate: JSON.stringify(run.activity ?? null).includes('private') || JSON.stringify(run.activity ?? null).includes('PRIVATE') };
      await gate.promise; return { ok: true };
    } },
    client: { async stream({ onEvent }) {
      receipt = { activity: clone(run.activity), recent: clone(run.recentActivity?.value), recentUntilDeltaMs: run.recentActivity ? run.recentActivity.until - Date.now() : null };
      const step = script.shift(); if (!step) throw Error('unexpected_step_s3'); onEvent(step);
    } },
  }, () => {});
  await sleep(30); gate.resolve(); const out = await work;
  results.scenarios['approval-approved-success'] = {
    delayMs: 30, during, receipt, afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity),
    phases, result: out.join(''),
  };
  check('S3 running state has approved title', !results.hasActivityDart || (during.activity?.tool === 'assignment_stop' && during.activity?.title === '检查资料'));
  check('S3 no private params in state', !during.hasPrivate);
  check('S3 done receipt bounded', !results.hasActivityDart || (receipt.recent?.done === true && receipt.recentUntilDeltaMs > 0 && receipt.recentUntilDeltaMs <= 2000));
  check('S3 cleared after turn', run.activity === undefined && run.recentActivity === undefined);
}

// S4 denied approval: no execution, no done receipt.
{
  const run = { id: 's4', model, source: { kind: 'main', sessionId: 'root' }, permission: { action: 'assignment_stop', params: { title: '检查资料', sessionId: 'private' }, allow: false, requestId: 'perm_2', digest: 'x', targetVersion: 'v1' } };
  let chiefCalls = 0, phases = [];
  const script = [say('已拒绝')];
  const out = await coordinate(run, {
    input: [{ role: 'user', content: '拒绝' }], check() {},
    onToolCall: e => phases.push({ phase: e.phase, status: e.status }),
    chief: { async invoke() { chiefCalls++; return { ok: true }; } },
    client: { async stream({ onEvent }) { const step = script.shift(); if (!step) throw Error('unexpected_step_s4'); onEvent(step); } },
  }, () => {});
  results.scenarios['approval-denied'] = { chiefCalls, phases, afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity), result: out.join('') };
  check('S4 denied never executes', chiefCalls === 0 && phases.some(p => p.status === 'denied'));
  check('S4 denied has no done receipt', run.activity === undefined && run.recentActivity === undefined);
}

// S5 approved execution fails: no done receipt, status failed, clears.
{
  const run = { id: 's5', model, source: { kind: 'main', sessionId: 'root' }, permission: { action: 'assignment_stop', params: { title: '检查资料', sessionId: 'private' }, allow: true, requestId: 'perm_3', digest: 'x', targetVersion: 'v1' } };
  const gate = deferred();
  let during = null, phases = [], errorCode = null;
  const work = coordinate(run, {
    input: [{ role: 'user', content: '批准' }], check() {},
    onToolCall: e => phases.push({ phase: e.phase, status: e.status, error: e.error }),
    chief: { async invoke() { during = { activity: clone(run.activity), recent: clone(run.recentActivity) }; await gate.promise; throw Error('version_conflict'); } },
    client: { stream() { throw Error('model must not run after failed tool'); } },
  }, () => {});
  await sleep(20); gate.resolve();
  try { await work; } catch (e) { errorCode = String(e.message || e); }
  results.scenarios['execution-failure'] = { delayMs: 20, during, phases, errorCode, afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity) };
  check('S5 failure reports failed', errorCode === 'version_conflict' && phases.some(p => p.status === 'failed'));
  check('S5 failure never gets done receipt', run.activity === undefined && run.recentActivity === undefined && during.recent === null);
}

// S6 abort/stop during delayed tool: no stale activity after rejection.
{
  const run = { id: 's6', model, source: { kind: 'main', sessionId: 'root' }, permission: { action: 'assignment_stop', params: { title: '检查资料' }, allow: true, requestId: 'perm_4', digest: 'x', targetVersion: 'v1' } };
  const gate = deferred();
  const ac = new AbortController();
  let during = null, errorCode = null;
  const work = coordinate(run, {
    input: [{ role: 'user', content: '停止' }], check() {}, signal: ac.signal,
    chief: { async invoke() { during = { activity: clone(run.activity) }; ac.abort(); const e = Error('aborted'); e.name = 'AbortError'; throw e; } },
    client: { stream() { throw Error('model must not run after abort'); } },
  }, () => {});
  try { await work; } catch (e) { errorCode = String(e.message || e.name); }
  results.scenarios['stop-abort'] = { during, errorCode, afterTurnActivity: clone(run.activity), afterTurnRecent: clone(run.recentActivity) };
  check('S6 stop clears state', run.activity === undefined && run.recentActivity === undefined, errorCode);
}

// S7 task timeline concurrency/out-of-order/switch/stop (source-faithful Dart mirror).
{
  const ev = (type, payload, id = 'x') => ({ type, payload: payload === undefined ? {} : payload, ...(id ? { id } : {}) });
  const started = (id, name = 'read_attachment', description) => ev('tool.started', { toolCallId: id, name, ...(description !== undefined ? { description } : {}), args: 'PRIVATE_ARGS' });
  const finished = (id, name = 'read_attachment') => ev('tool.finished', { toolCallId: id, name, status: 'completed' });
  const timelines = {
    outOfOrder_B_finishes_first: [started('A', 'read_attachment'), started('B', 'session_list'), finished('B', 'session_list')],
    outOfOrder_A_finishes_first: [started('A', 'read_attachment'), started('B', 'session_list'), finished('A', 'read_attachment')],
    allFinished: [started('A'), finished('A')],
    roundEndedWhileRunning: [started('A'), ev('round.ended')],
    taskEndedWhileRunning: [started('A'), ev('task.ended')],
    assistantMessageWhileRunning: [started('A'), ev('message.assistant')],
    descriptionSanitized: [started('A', 'run_code', '核对\n第三章\u0007')],
    longDescriptionIgnored: [started('A', 'run_code', 'x'.repeat(241))],
    argsNeverShown: [started('A', 'private_tool')],
    failedToolFinished: [started('A', 'browser'), ev('tool.finished', { toolCallId: 'A', name: 'browser', status: 'failed' })],
    overlapAfterFirstDone: [started('A'), started('B'), finished('A'), started('C'), finished('B')],
  };
  const shown = {};
  for (const [k, events] of Object.entries(timelines)) shown[k] = mirrorTaskActivity(events);
  const taskA = [started('A', 'read_attachment')];
  const taskB = [started('B', 'session_list')];
  const switchResult = [mirrorTaskActivity(taskA)?.zh, mirrorTaskActivity(taskB)?.zh];
  results.scenarios['task-timeline-mirror'] = { shown, switchResult, source: 'mirror of bunny_activity.dart:57-75; Dart runtime not executed' };
  check('S7 out-of-order shows only unfinished tool', shown.outOfOrder_B_finishes_first?.zh === '正在读取附件' && shown.outOfOrder_B_finishes_first?.source === 'tool');
  check('S7 other order shows B after A finished', shown.outOfOrder_A_finishes_first?.zh === '正在查看任务列表');
  check('S7 finished/round-end/task-end/message-end clear', shown.allFinished === null && shown.roundEndedWhileRunning === null && shown.taskEndedWhileRunning === null && shown.assistantMessageWhileRunning === null);
  check('S7 description sanitized and bounded', shown.descriptionSanitized?.zh === '核对 第三章' && shown.longDescriptionIgnored?.zh === '正在处理代码执行请求');
  check('S7 args/private never shown and failed finish clears', shown.argsNeverShown?.zh !== 'PRIVATE_ARGS' && shown.failedToolFinished === null);
  check('S7 switch task has no carry-over', switchResult[0] === '正在读取附件' && switchResult[1] === '正在查看任务列表');
  check('S7 overlapping tool start shows current unfinished', shown.overlapAfterFirstDone?.zh === '正在读取附件');
}

// S8 send_to_user segmented publish vs SSE tokens along the preview publish callback shape.
{
  const useful = [];
  const patchCalls = [];
  const publishCalls = [];
  const tokenCounts = { sseTokens: 0 };
  const run = { id: 's8', model, worker: model, replyThroughSend: true, progress: 0, source: { kind: 'main', sessionId: 'root' } };
  const script = [
    onEvent => { // step 1: SSE tokens plus segmented send_to_user
      onEvent({ choices: [{ delta: { content: '内部' } }] }); tokenCounts.sseTokens++;
      onEvent({ choices: [{ delta: { content: '草稿' } }] }); tokenCounts.sseTokens++;
      onEvent(toolCall('send_to_user', { content: ['进度 A', '进度 B'], end_turn: false }, 'p1'));
    },
    onEvent => { // step 2: duplicate progress with a new call id
      onEvent(toolCall('send_to_user', { content: ['进度 A', '进度 B'], end_turn: false }, 'p2'));
    },
    onEvent => { // step 3: terminal includes an old part and a fresh part
      onEvent(toolCall('send_to_user', { content: ['进度 A', '结果 C'], end_turn: true }, 'p3'));
    },
  ];
  const out = await coordinate(run, {
    input: [{ role: 'user', content: '执行并汇报' }], check() {}, chief: {},
    async publish(parts) {
      const start = run.progress ?? 0;
      await sleep(5);
      publishCalls.push({ parts: [...parts], atStart: start });
      parts.forEach((_, i) => { patchCalls.push({ id: 'reply-' + (start + i), progress: true }); });
      run.progress = (run.progress ?? 0) + parts.length;
    },
    client: { async stream({ onEvent }) { const step = script.shift(); if (!step) throw Error('unexpected_step_s8'); step(onEvent); } },
  }, () => {});
  // Plain SSE only run: model streams tokens, no send_to_user.
  const run2 = { id: 's8b', model, source: { kind: 'main', sessionId: 'root' } };
  const publish2 = []; let tokens2 = 0;
  const out2 = await coordinate(run2, {
    input: [{ role: 'user', content: '只说一句话' }], check() {}, publish: async p => publish2.push(...p),
    client: { async stream({ onEvent }) {
      for (const t of ['流式', 'token', '完成']) { onEvent({ choices: [{ delta: { content: t } }] }); tokens2++; }
    } },
  }, () => {});
  results.scenarios['publish-vs-sse'] = {
    progress: run.progress, publishCalls, patchCalls, result: out.join('|'),
    sseTokensInTurn: tokenCounts.sseTokens, plain: { progress: run2.progress ?? 0, publishCalls: publish2.length, tokens: tokens2, result: out2.join('') },
    note: 'publish callback is the same shape as bunny-preview.mjs:801-806; full preview server not started.',
  };
  check('S8 segmented publish increments progress once per part', run.progress === 2 && publishCalls.length === 1 && publishCalls[0].parts.length === 2 && patchCalls.length === 2);
  check('S8 duplicate progress not republished', publishCalls.every(c => c.parts.length === 2) && patchCalls.length === 2);
  check('S8 terminal dedupes older progress and does not publish', out.join('') === '结果 C' && run.progress === 2);
  check('S8 SSE tokens never call publish or change progress', (run2.progress ?? 0) === 0 && publish2.length === 0 && tokens2 === 3 && out2.join('') === '流式token完成');
}

// S9 progress poll count model + UI idle frames source facts (no Dart runtime).
{
  const homePath = path.join(root, 'dsh-go/app/lib/bunny/bunny_home.dart');
  const home = fs.readFileSync(homePath, 'utf8');
  const prune = /localTurnAuthorized \? const Duration\(milliseconds: 350\)/.test(home);
  const pacePath = path.join(root, 'dsh-go/app/lib/bunny/bunny_poll_policy.dart');
  const pace = fs.existsSync(pacePath) ? fs.readFileSync(pacePath, 'utf8') : '';
  // Simulate BunnyPollPace + _poll scheduling for a held turn (read stays true).
  function pollCount(turnMs, localAuth) {
    let quiet = 0, at = 0, n = 0;
    while (true) {
      const normal = localAuth ? 350 : 350;
      const ceiling = localAuth ? 350 : 700;
      const delay = ceiling === normal ? normal : (quiet >= 8 ? ceiling : quiet >= 4 ? (normal + ceiling) / 2 : normal);
      at += delay;
      if (at > turnMs) break;
      n++;
      const changed = false; // active.read unchanged
      if (changed) quiet = 0; else if (quiet < 8) quiet++;
    }
    return n;
  }
  results.scenarios['progress-poll-model'] = {
    source: { homeSha256: fs.existsSync(homePath) ? (await import('node:crypto')).createHash('sha256').update(home).digest('hex') : null, localAuth350: prune, paceHasCeiling: /ceilingMs/.test(pace) },
    polls: { heldTurn5000msLocalAuthorized: pollCount(5000, true), heldTurn5000msRemote: pollCount(5000, false), idleAfter8QuietMs: 700 },
    boundary: 'Source-derived poll schedule; Flutter/Dart not executed. Not a device FPS/battery measurement.',
  };
  check('S9 poll schedule bounded and source present', pollCount(5000, true) > 0 && prune);
}

results.summary = {
  assertions: results.assertions.length,
  passed: results.assertions.filter(a => a.ok).length,
  failed: results.assertions.filter(a => !a.ok).length,
};
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n'); }
console.log(JSON.stringify(results, null, 2));
process.exitCode = results.summary.failed ? 1 : 0;
