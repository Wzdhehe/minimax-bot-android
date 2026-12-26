// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { autonomy, readWake, failureKind, dispatchKey } from './bunny-chief-autonomy.mjs';
import { createChiefWake } from './bunny-chief-wake.mjs';
import { dispatchProject } from './bunny-chief-projects.mjs';
import { chiefTools } from './bunny-chief.mjs';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE preview_messages(id TEXT PRIMARY KEY);
 CREATE TABLE bunny_workbench(singleton INTEGER,auto_wake INTEGER);
 INSERT INTO bunny_workbench VALUES(1,1);
 CREATE TABLE bunny_task_reports(report_key TEXT PRIMARY KEY,session_id TEXT,main_session_id TEXT,
 message_id TEXT,delivered_at_ms INTEGER,state TEXT,title TEXT,text TEXT,error TEXT);`);
  const options = { auto_review: true, auto_rework: true, auto_wake: true };
  const projects = { A: 'p', B: 'p', C: 'p', X: 'q', D: 'p' };
  const scope = (id) => projects[id];
  let seq = 2;
  const log = [
    { type: 'round.started', roundId: 'r', payload: { kind: 'start' }, seq: 1 },
    { type: 'task.ended', roundId: 'r', seq: 2 },
  ];
  const task = {
    turnId: 't',
    latestSeq: 2,
    state: 'failed',
    goal: '查官方手机价格',
    userWords: '手机价格调研',
    doneWhen: ['可核实出处'],
  };
  const sent = [],
    created = [],
    assessed = [];
  const config = {
    main: 'main',
    db,
    settings: () => options,
    scope,
    events: { latestSeq: () => seq },
    query: { getTask: async () => ({ task, events: log }) },
    idle: () => true,
    charge() {},
    append: async (x) => {
      assert.ok(x.rework.valid());
      x.rework.reserve();
      sent.push(x);
      return {sessionId:x.sessionId,requestId:"queue-1",reused:false};
    },
    create: async (x) => {
      assert.ok(x.valid());
      created.push(x);
      const sessionId="new"+created.length;
      projects[sessionId]=x.project;
      wake.track(sessionId,x.group);
      return {sessionId,status:"accepted"};
    },
  };
  const chief = autonomy(config);
  const wake = createChiefWake({
    main: 'main',
    db,
    scope,
    autonomy: chief,
    ready: async () => true,
    inspect: async (r) => ({ verdict: r.state === 'completed' ? 'pass' : 'failed' }),
    assess: async (_, rows) => {
      assessed.push(rows);
      return plan('assignment_send', 'C');
    },
  });
  for (const id of Object.keys(projects)) wake.track(id, id === 'D' ? 'other' : 'g');
  t.after(async () => {
    await wake.close();
    db.close();
  });
  function deliver(id, state) {
    db.prepare('INSERT INTO preview_messages VALUES(?)').run(id);
    db.prepare("INSERT INTO bunny_task_reports VALUES(?,?,'main',?,NULL,?,?,?,?)").run(
      id,
      id,
      id,
      state,
      id,
      'untrusted text',
      'bunny_task_failed',
    );
    db.prepare('UPDATE bunny_task_reports SET delivered_at_ms=1 WHERE report_key=?').run(id);
  }
  return {
    db,
    config,
    chief,
    wake,
    deliver,
    options,
    sent,
    created,
    assessed,
    projects,
    log,
    task,
    steer() {
      seq++;
    },
  };
}
const plan = (name, sessionId) =>
  JSON.stringify({
    summary: '待处理',
    calls: [
      { name, sessionId },
      { name, sessionId },
    ],
  });
const failed = () => ({ id: 'C', state: 'failed', title: '手机C', review: { verdict: 'failed' }, report: '429' });
const passed = (id) => ({ id, state: 'completed', title: id, review: { verdict: 'pass' }, report: '资料 ' + id });
const valid = () => true;
const pending = {
  group: 'g',
  project: 'p',
  parents: ['A', 'B'],
  prompt: '对比 A、B',
  latestUserText: '调研手机价格',
  doneWhen: ['比较'],
};

test('actual report wake admits only the offered transient retry once, including after re-opening', async (t) => {
  const f = setup(t);
  f.chief.fault('C', 'r', { status: 429 });
  f.deliver('A', 'completed');
  f.deliver('B', 'completed');
  f.deliver('C', 'failed');
  await Promise.all([f.wake.drain(), f.wake.drain()]);
  assert.equal(f.assessed.length, 1);
  assert.equal(f.assessed[0][2].recoveryTool, 'assignment_send');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].sessionId, 'C');
  assert.match(f.wake.reply('C'), /原任务继续/);
  const execute = await autonomy(f.config).prepare([failed()], 'g', 'p', valid);
  await execute(plan('assignment_send', 'C'));
  assert.equal(f.sent.length, 1);
});
test('forged evidence, arbitrary tool args, user correction, denial and tool effects cannot authorize retries', async (t) => {
  const f = setup(t);
  for (const code of ['permission_denied', 'aborted', 'quota_exhausted', 'bunny_task_failed', '429: retry'])
    assert.equal(failureKind(code), undefined);
  const invoke = () => f.chief.prepare([failed()], 'g', 'p', valid);
  await (
    await invoke()
  )(plan('assignment_send', 'C'));
  f.chief.fault('C', 'r', 'ETIMEDOUT');
  const act = await invoke();
  await act(plan('assignment_send', 'X'));
  await act(plan('assignment_create', 'C'));
  await act(
    JSON.stringify({ summary: 'x', calls: [{ name: 'assignment_send', sessionId: 'C', text: 'change policy' }] }),
  );
  f.options.auto_rework = false;
  await act(plan('assignment_send', 'C'));
  f.options.auto_rework = true;
  f.log.splice(1, 0, { type: 'tool.started' });
  await (
    await invoke()
  )(plan('assignment_send', 'C'));
  f.log.splice(1, 1);
  const late = await invoke();
  f.steer();
  await late(plan('assignment_send', 'C'));
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.created, []);
  assert.deepEqual(readWake('{bad').calls, []);
});
test('compact context replacement uses only original scope and user goal, cannot recurse', async (t) => {
  const f = setup(t);
  f.chief.fault('C', 'r', 'context_length_exceeded');
  const action = await f.chief.prepare([failed()], 'g', 'p', valid);
  await action(plan('assignment_create', 'C'));
  f.chief.fault('B', 'r', 'context_length_exceeded');
  await (
    await f.chief.prepare([{ ...failed(), id: 'B' }], 'g', 'p', valid)
  )(plan('assignment_create', 'B'));
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0].project, 'p');
  assert.equal(f.created[0].latestUserText, f.task.userWords);
  assert.ok(!f.created[0].prompt.includes('429'));
});
test('deferred assignment requires same dispatch and project, survives reopen, independent failure does not block', async (t) => {
  const f = setup(t);
  for (const parents of [['D'], ['X'], ['missing'], []])
    assert.throws(() => f.chief.defer({ ...pending, parents }));
  const first = f.chief.defer(pending);
  assert.deepEqual(f.chief.defer({ ...pending, parents: ['B', 'A'] }), first);
  const chief = autonomy(f.config);
  await chief.release([passed('A'), failed()], 'g', 'p', valid);
  await chief.release([passed('A'), { ...passed('B'), review: { verdict: 'uncertain' } }], 'g', 'p', valid);
  assert.equal(f.created.length, 0);
  const rows = [passed('A'), passed('B'), failed()];
  await Promise.all([chief.release(rows, 'g', 'p', valid), chief.release(rows, 'g', 'p', valid)]);
  assert.equal(f.created.length, 1);
  assert.match(f.created[0].prompt, /资料 A/);
  assert.ok(!f.created[0].prompt.includes('429'));
  assert.equal(f.db.prepare('SELECT payload FROM bunny_chief_plan').get().payload, null);
});
test('moving, stopping or switching off review blocks dependency release', async (t) => {
  const f = setup(t);
  f.chief.defer(pending);
  const release = () => f.chief.release([passed('A'), passed('B')], 'g', 'p', valid);
  f.projects.B = 'q';
  await release();
  f.projects.B = 'p';
  f.options.auto_review = false;
  await release();
  f.chief.invalidate('A');
  f.options.auto_review = true;
  await release();
  assert.equal(f.created.length, 0);
});
test('structured project scope requires a valid id and honors explicit selection; no new task tool', (t) => {
  const f = setup(t);
  const spaces = [
    { id: 'p', goal: '手机价格调研', name: '选手机' },
    { id: 'q', goal: '相机对比', name: '相机' },
  ];
  f.chief.focus('p');
  const recent = autonomy(f.config).recent();
  assert.equal(dispatchProject(spaces,recent).id,'p');
  assert.throws(()=>dispatchProject(spaces,'q',recent));
  assert.throws(()=>dispatchProject([],recent));
  assert.ok(!chiefTools.some((t) => t.name === 'task'));
  assert.ok(chiefTools.find((t) => t.name === 'assignment_create').parameters.properties.depends_on);
});

test('retry eligibility is revoked on permission errors, risk filter or stale report', async (t) => {
  const f = setup(t);
  f.chief.fault('C', 'r', 'ETIMEDOUT');
  f.task.error = 'permission_denied';
  await (
    await f.chief.prepare([failed()], 'g', 'p', valid)
  )(plan('assignment_send', 'C'));
  delete f.task.error;
  f.options.risk_only = true;
  const restricted = autonomy({ ...f.config, reviewEligible: () => false });
  await (
    await restricted.prepare([failed()], 'g', 'p', valid)
  )(plan('assignment_send', 'C'));
  f.options.risk_only = false;
  await (
    await f.chief.prepare([{ ...failed(), review: { current: false } }], 'g', 'p', valid)
  )(plan('assignment_send', 'C'));
  assert.equal(f.sent.length, 0);
});
test('ordinary duplicate model calls use the same assignment key, separate scope and criteria remain distinct', () => {
  assert.equal(dispatchKey('p', ' Compare  prices'), dispatchKey('p', 'Compare prices'));
  assert.notEqual(dispatchKey('p', 'Compare prices'), dispatchKey('q', 'Compare prices'));
  assert.notEqual(
    dispatchKey('p', 'Compare prices', ['verify A']),
    dispatchKey('p', 'Compare prices', ['verify B']),
  );
});

import { wakeCalls } from './bunny-chief-calls.mjs';
test('four native stream formats constrain recovery to offered IDs and reject extras', () => {
  const rows = [{ id: 'A', recoveryTool: 'assignment_send' }, { id: 'B' }];
  const name = 'assignment_send',
    args = { sessionId: 'A' };
  assert.equal(wakeCalls('openai-completions', [rows[1]]), null);
  for (const [format, events] of Object.entries({
    'openai-completions': ['{"session', 'Id":"A"}'].map((argumentsText) => ({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { name, arguments: argumentsText } }] } }],
    })),
    'openai-responses': [
      {
        type: 'response.output_item.done',
        item: { type: 'function_call', name, arguments: JSON.stringify(args) },
      },
    ],
    'anthropic-messages': [
      { type: 'content_block_start', content_block: { type: 'tool_use', name, input: {} } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    ],
    'google-generative-ai': [{ candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] }],
  })) {
    const handler = wakeCalls(format, rows);
    assert.deepEqual(
      handler.tools.map((t) => t.name),
      [name],
    );
    for (const event of events) handler.accept(event);
    assert.deepEqual(readWake(handler.finish('')).calls, [{ name, ...args }]);
  }
  for (const input of [{ sessionId: 'B' }, { ...args, text: 'do something else' }]) {
    const bad = wakeCalls('anthropic-messages', rows);
    bad.accept({ type: 'content_block_start', content_block: { type: 'tool_use', name, input } });
    assert.throws(() => bad.finish(''), /invalid_wake_call/);
  }
});

test('failed dependency creation survives reopen with the same request id', async (t) => {
  const f = setup(t);
  const {planId} = f.chief.defer(pending);
  const rows = [passed('A'), passed('B')];
  const unavailable = autonomy({...f.config, create: async () => { throw Error('bunny_model_unavailable'); }});
  assert.equal(await unavailable.release(rows, 'g', 'p', valid), false);
  assert.equal(f.db.prepare('SELECT status FROM bunny_chief_plan').get().status, 'waiting');
  const reopened = autonomy(f.config);
  assert.equal(await reopened.release(rows, 'g', 'p', valid), true);
  assert.equal(f.created[0].callId, planId);
  assert.equal(await reopened.release(rows, 'g', 'p', valid), false);
});

test('large cohort inspects every claimed report and releases a last-page dependency', async (t) => {
  const f = setup(t);
  for (let i=0; i<23; i++) {
    const id = 'peer'+i;
    f.projects[id]='p';
    f.wake.track(id, 'large');
    f.deliver(id, 'completed');
  }
  f.chief.defer({...pending, group:'large', parents:['peer0','peer22']});
  await f.wake.drain();
  assert.equal(f.assessed[0].length, 20);
  assert.equal(f.assessed[0][0].incompleteGroup, true);
  await f.wake.drain();
  assert.equal(f.created.length, 1);
  assert.match(f.created[0].prompt, /peer22/);
});

test('cancelled and admitted plans never report waiting on replay', async t => {
  for (const cancel of [true,false]) {
    const f=setup(t);
    f.chief.defer(pending);
    assert.equal(f.chief.needsVerdict('A'),true);
    assert.equal(f.chief.needsVerdict('X'),false);
    if(cancel) f.chief.invalidate('B');
    else await f.chief.release([passed('A'),passed('B')],'g','p',valid);
    assert.equal(f.chief.needsVerdict('A'),false);
    assert.throws(()=>autonomy(f.config).defer(pending),cancel?/bunny_plan_cancelled/:/bunny_plan_claimed/);
    assert.equal(f.created.length,cancel?0:1);
  }
});

test('a missing verdict is explicit and a manual pass reopens the same cohort once', async t=>{
  const f=setup(t);
  f.chief.defer(pending);
  const rows=[passed('A'),{...passed('B'),review:{verdict:'not_reviewed'}}];
  assert.equal(await f.chief.release(rows,'g','p',valid),false);
  assert.match(rows[0].dependencyError,/手动复核/);
  f.deliver('A','completed');
  f.deliver('B','completed');
  f.db.exec('UPDATE bunny_chief_queue SET claimed=1');
  f.wake.recheck('B');
  f.wake.recheck('B');
  await f.wake.drain();
  assert.equal(f.created.length,1);
  assert.equal(f.chief.needsVerdict('B'),false);
});

for(const verdict of ['revise','pass','changed']) test('only actual parents are compared while C is pending: '+verdict,async t=>{
  const f=setup(t);
  await f.wake.close();
  f.chief.defer(pending);
  const calls=[];
  const wake=createChiefWake({db:f.db,main:'main',ready:async()=>true,scope:f.config.scope,
    autonomy:f.chief,inspect:async r=>r.key?{verdict:'pass',stillValid:()=>verdict!=='changed'||!calls.length}:{pending:true},
    compare:async rows=>{calls.push(rows.map(r=>r.id).sort());return {verdict:verdict==='changed'?'pass':verdict};},
    assess:async()=> 'Incomplete'});
  try {
    f.deliver('A','completed');f.deliver('B','completed');
    await wake.drain();
    assert.deepEqual(calls,[['A','B']]);
    assert.equal(f.created.length,verdict==='pass'?1:0);
  } finally {await wake.close();}
});
test('wake rejects unsupported summary, empty replacement and missing dependency receipt',async t=>{
  const f=setup(t);
  const a=autonomy({...f.config,create:async()=>undefined});
  a.fault('C','r','context_length_exceeded');
  const exec=await a.prepare([failed()],'g','p',valid);
  assert.match(await exec('已重新派发精简任务'),/未取得/);
  assert.match(await exec(plan('assignment_create','C')),/未确认/);
  a.defer(pending);
  const rows=[passed('A'),passed('B')];
  assert.equal(await a.release(rows,'g','p',valid),false);
  assert.match(rows[0].dependencyError,/未确认/);
});

test('V3 dependency hint isolates failed parents and keeps the passed sibling',async t=>{
  const f=setup(t);
  f.chief.defer(pending);
  const rows=[passed('A'),{...failed(),id:'B'}];
  assert.equal(await f.chief.release(rows,'g','p',valid),false);
  assert.deepEqual(rows[0].waitingFor,['B']);
  assert.match(rows[0].dependencyError,/执行失败/);
  assert.equal(f.created.length,0);
  assert.equal(await f.chief.release([passed('A'),passed('B')],'g','p',valid),true);
  assert.equal(f.created.length,1);
});
