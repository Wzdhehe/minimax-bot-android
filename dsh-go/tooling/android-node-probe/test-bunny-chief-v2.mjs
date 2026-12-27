// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chiefLinks } from './bunny-chief-links.mjs';
import { createChief } from './bunny-chief.mjs';
import { autonomy } from './bunny-chief-autonomy.mjs';
import { crossCheck, mediaLookup } from './bunny-chief-knowledge.mjs';
import { coordinate } from './bunny-actions.mjs';
import { validatePermissionCard } from './bunny-permissions.mjs';
import { mainHelpers } from './bunny-evidence.mjs';

function world(t,notifyPeer) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE bunny_chief_groups(owner,session,dispatch,project,PRIMARY KEY(owner,session));
    INSERT INTO bunny_chief_groups VALUES('root','a','g','p'),('root','b','g','p'),('root','x','g','q');
    CREATE TABLE bunny_assignment_creates(caller_session_id,request_id,session_id);`);
  const model = {
    providerId: 'p',
    modelId: 'm',
    apiFormat: 'openai-completions',
    contextWindow: 200000,
    maxTokens: 1000,
  };
  const f = {
    db,
    model,
    selected: model,
    created: [],
    steps: [],
    active: true,
    scope: { a: 'p', b: 'p', x: 'q', child: 'p' },
  };
  const scope = (id) => f.scope[id];
  const tasks = {};
  for (const sessionId of ['a', 'b', 'x']) {
    tasks[sessionId] = {
      sessionId,
      title: sessionId,
      state: 'failed',
      updatedAtMs: 1,
      assignment: {
        assignerSessionId: 'root',
        goal: 'report',
        userWords: 'goal',
        doneWhen: ['check'],
        permission: 'must not copy',
      },
    };
  }
  const read = async (id) => tasks[id];
  const repo = {
    get: async (id) => tasks[id]?.assignment,
    close: async (id, c) => {
      f.steps.push('close ' + id);
      tasks[id].assignment.completion = c;
      return tasks[id].assignment;
    },
  };
  const options = {notifyPeer,
    autoWake:()=>f.autoWake??Boolean(notifyPeer),
    wake:args=>f.wake(args),
    db,
    main: 'root',
    scope,
    read,
    repo,
    selected: async () => f.selected,
    async admit(args) {
      assert.equal(f.links.held(args.key), true);
      f.created.push(args);
      f.steps.push('admit');
      if (f.fail) throw Error('failed');
      tasks.child = {
        assignment: { requestId: args.key, pendingStart: { content: args.goal }, assignerSessionId: 'root' },
      };
      await f.wait?.();
      return { status: 'accepted', sessionId: 'child' };
    },
    async finish(old, version, child, valid) {
      if (!valid() || tasks[old].state !== 'failed' || version !== 'failed::1') throw Error('version_conflict');
      await repo.close(old, { state: 'taken_over', successorSessionId: child });
    },
    kick() {
      f.steps.push('kick');
    },
  };
  f.tasks = tasks;
  f.restart = () => (f.links = chiefLinks(options));
  f.restart();
  const plans = (f.plans = autonomy({
    db,
    scope,
    main: 'root',
    settings: () => ({ auto_wake: true, auto_review: true }),
    events: { latestSeq: () => 1 },
  }));
  f.plan = plans.defer({ group: 'g', project: 'p', parents: ['a'], prompt: 'summarize', latestUserText: 'hi' });
  f.chief = createChief({
    tasks: { getTask: read },
    links: f.links,
    plans,
    check() {
      assert(f.active);
    },
    inScope: (id) => scope(id) === 'p',
    review: async () => null,
  });
  f.propose = (name = 'assignment_create', args = { takes_over: 'a', prompt: 'remaining' }) =>
    f.chief.invoke(name, args);
  f.apply = (p, action = 'assignment_create', more = {}) =>
    f.chief.invoke(action, p.body, {
      action,
      allow: true,
      requestId: 'perm_one',
      source: { sessionId: 'root', kind: 'main' },
      targetVersion: p.body.version,
      ...more,
    });
  return f;
}
test('competing handoffs admit one successor, transfer dependency and expose both directions', async (t) => {
  const f = world(t),
    p = await f.propose();
  const result = await Promise.all([f.apply(p), f.apply(p)]);
  assert.equal(result.filter((r) => r.ok).length, 1);
  assert.equal(f.created.length, 1);
  assert.deepEqual(f.steps, ['admit', 'close a', 'kick']);
  assert.equal(f.links.held(f.created[0].key), false);
  assert.equal(f.links.trace('a').successor, 'child');
  assert.equal(f.restart().trace('child').takes_over, 'a');
  assert.deepEqual(f.plans.waiting(() => true)[0].depends_on, ['child']);
  assert(!JSON.stringify(f.created).includes('must not copy'));
  assert.equal((await f.apply(p)).ok, false);
  f.scope.child = 'q';
  assert.deepEqual(f.links.trace('a'), {});
});
for (const kind of ['failure', 'cancel', 'move', 'model', 'interruption'])
  test('no successor execution on ' + kind, async (t) => {
    const f = world(t),
      p = await f.propose();
    f.fail = kind === 'failure';
    f.wait = () => {
      if (kind === 'cancel') f.tasks.a.state = 'cancelled';
      if (kind === 'move') f.scope.a = 'q';
      if (kind === 'model') f.selected = null;
      if (kind === 'interruption') f.active = false;
    };
    assert.equal((await f.apply(p)).ok, false);
    assert(!f.steps.includes('kick') && !f.steps.includes('close a'));
    if (!f.fail) assert.equal(f.tasks.child.assignment.completion.state, 'cancelled');
    assert.equal(f.db.prepare('SELECT count(*) n FROM bunny_chief_links').get().n, 0);
  });
test('restart after official close repairs dependency without opening or replaying a turn', async (t) => {
  const f = world(t);
  f.db.exec("INSERT INTO bunny_chief_links VALUES('root','a','req','child','p','g','opening')");
  f.tasks.a.assignment.completion = { state: 'taken_over', successorSessionId: 'child' };
  f.tasks.child = { assignment: { requestId: 'req', assignerSessionId: 'root', pendingStart: {} } };
  assert(f.links.held('req'));
  await f.restart().recover();
  await f.restart().recover();
  assert.equal(f.links.held('req'), false);
  assert.deepEqual(f.steps, []);
  assert.deepEqual(f.plans.waiting(() => true)[0].depends_on, ['child']);
});
test('unavailable model, report as grant, self and foreign targets are rejected', async (t) => {
  const f = world(t),
    p = await f.propose();
  for (const kind of ['peer', 'task_report'])
    assert.equal((await f.apply(p, 'assignment_create', { source: { kind, sessionId: 'root' } })).ok, false);
  for (const takes_over of ['root', 'x'])
    assert.equal((await f.propose('assignment_create', { takes_over, prompt: 'test' })).ok, false);
  f.selected = null;
  assert.equal((await f.propose()).error, 'bunny_model_unavailable');
  assert.equal(f.created.length, 0);
});
test('peer content is inert, approval-bound, scoped and idempotent', async (t) => {
  const f = world(t),
    name = 'session_send';
  const p = await f.propose(name, { session_id: 'a', content: 'reference' });
  assert.deepEqual(f.links.inbox('a'), []);
  assert.equal((await f.apply(p, name, { allow: false })).ok, false);
  assert.equal((await f.apply(p, name)).ok, true);
  assert.equal((await f.apply(p, name)).ok, false);
  assert.equal(f.restart().inbox('a').length, 1);
  f.scope.a = 'q';
  assert.deepEqual(f.links.inbox('a'), []);
  assert.deepEqual(f.steps, []);
});
test('waiting plan may only switch to real siblings after fresh approval', async (t) => {
  const f = world(t),
    n = 'assignment_replan',
    plan_id = f.plan.planId;
  for (const parent of [plan_id, 'x'])
    assert.equal((await f.propose(n, { plan_id, depends_on: [parent] })).ok, false);
  const p = await f.propose(n, { plan_id, depends_on: ['b'] });
  assert.equal((await f.apply(p, n)).ok, true);
  assert.equal((await f.apply(p, n)).ok, false);
  assert.deepEqual(f.plans.waiting(() => true)[0].depends_on, ['b']);
});
test('real coordinate path returns a high-risk card even in full access', async (t) => {
  const f = world(t);
  for (const [name, args] of [
    ['assignment_create', { takes_over: 'a', prompt: 'remaining' }],
    ['session_send', { session_id: 'a', content: 'ref' }],
  ]) {
    const run = {
      id: 'root',
      model: f.model,
      worker: f.model,
      permissionMode: 'bypassPermissions',
      spaceId: 'p',
      source: { kind: 'main', sessionId: 'root' },
    };
    await coordinate(
      run,
      {
        input: [{ role: 'user', content: '请检查' }],
        chief: f.chief,
        check() {},
        client: {
          stream({ onEvent }) {
            onEvent({
              choices: [
                { delta: { tool_calls: [{ id: 't', function: { name, arguments: JSON.stringify(args) } }] } },
              ],
            });
          },
        },
        createTask: () => assert.fail('unapproved create'),
      },
      () => {},
    );
    const card = validatePermissionCard(run.ask.permission);
    assert.equal(card.risk, 'high');
    assert.equal(card.action, name);
  }
  assert.deepEqual(f.created, []);
});
test('cross review uses verifier envelope without a web grant, revoked work discarded', async () => {
  const rows = ['one', 'two'].map((report) => ({
    report,
    id: report,
    state: 'completed',
    review: { verdict: 'pass' },
  }));
  const signal = new AbortController().signal;
  let valid = true;
  const helper = mainHelpers({
    model: {},
    limit: 2,
    ctx: { check() {}, signal },
    execute: async ({ grant }) => {
      assert.equal(grant.role, 'verifier');
      assert(!grant.web);
      return JSON.stringify({ verdict: 'revise', reason: 'conflict' });
    },
  });
  assert.equal((await crossCheck(rows, helper, signal, () => valid)).verdict, 'revise');
  await assert.rejects(
    crossCheck(
      rows,
      async () => {
        valid = false;
      },
      signal,
      () => valid,
    ),
    /review_cancelled/,
  );
});
test('media retrieval requires explicit executed receipt, live message and current scope', (t) => {
  const f = world(t);
  f.db.exec(`CREATE TABLE preview_messages(id);
    CREATE TABLE preview_permission_requests(message_id,action,decision,status,outcome,params_json,result_json,source_json,completed_at);
    INSERT INTO preview_messages VALUES('approved'),('denied'),('other')`);
  for (const id of ['approved', 'denied', 'other', 'gone']) {
    f.db
      .prepare("INSERT INTO preview_permission_requests VALUES(?,'mmx',?,'completed','executed',?,?,?,1)")
      .run(
        id,
        id === 'denied' ? 'deny' : 'allow',
        JSON.stringify({ command: 'vision describe' }),
        JSON.stringify({ ok: true, untrusted: true, command: 'vision describe', text: 'blue car' }),
        JSON.stringify({ kind: 'main', sessionId: 'root', userMessageId: id }),
      );
  }
  const r = mediaLookup(f.db, 'root', 'p', (id) => id !== 'other', 'blue');
  assert.deepEqual(
    r.items.map((x) => x.source),
    ['approved'],
  );
});
test('relay requires exact sibling evidence and forbids cross-project or invented origin', async (t) => {
  const f = world(t),
    name = 'session_send';
  f.db.exec(`CREATE TABLE bunny_task_events(session_id,seq,type,payload_json);
    INSERT INTO bunny_task_events VALUES('b',1,'message.assistant','{"text":"stock is 42"}')`);
  f.tasks.b.state = 'completed';
  const args = { session_id: 'a', from_session_id: 'b', content: 'stock is 42' };
  for (const extra of [{ from_session_id: 'x' }, { from_session_id: 'a' }, { content: 'invented' }])
    assert.equal((await f.propose(name, { ...args, ...extra })).ok, false);
  const card = await f.propose(name, args);
  assert((await f.apply(card, name)).ok);
  assert.equal(f.links.inbox('a')[0].from, 'b');
  f.scope.b = 'q';
  assert.deepEqual(f.links.inbox('a'), []);
});

test('user stop during admission revokes ownership even if runtime is already stopped', async (t) => {
  const f = world(t),
    p = await f.propose();
  f.wait = () => f.links.invalidate('a');
  assert.equal((await f.apply(p)).ok, false);
  assert(!f.steps.includes('kick'));
  assert.equal(f.tasks.a.assignment.completion, undefined);
});
test('peer is consumed at most once across restarts; approval receipt stays spent', async (t) => {
  const f = world(t),
    name = 'session_send';
  const p = await f.propose(name, { session_id: 'a', content: 'reference' });
  assert((await f.apply(p, name)).ok);
  assert.equal(f.links.inbox('a','r1').length,1);
  assert.equal(f.restart().inbox('a','r2').length,1);
  f.links.acknowledge('a','r1');
  assert.equal(f.links.inbox('a').length,1);
  f.links.acknowledge('a','r2');
  assert.deepEqual(f.restart().inbox('a'), []);
  assert.equal((await f.apply(p, name)).ok, false);
});

import { helperControls } from './bunny-evidence.mjs';
import { createChiefMeter } from './bunny-chief-policy.mjs';
import { webResult } from './bunny-web-tools.mjs';

test('parallel main helpers finish out of order, preserve tool IDs, and never create assignments',async t=>{
  const {model}=world(t);
  let peak=0,active=0,n=0,history;
  const controls=helperControls();
  const meter=createChiefMeter(new DatabaseSync(':memory:'),()=>({}));
  const helpers=mainHelpers({model,limit:2,controls,ctx:{check(){}},onUsage:meter.helperUsage,
    async execute({grant,onUsage}){
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setTimeout(resolve,grant.role==='explore'?12:1));
      active--;
      onUsage({inputTokens:12,outputTokens:3},4,0);
      return grant.role+' evidence';
    }});
  const tool_calls=['explore','verifier','explore'].map((agent_name,index)=>({
    id:'call'+index,index,function:{name:'task',arguments:JSON.stringify({agent_name,prompt:'compare',description:'cite'})}
  }));
  await coordinate({model,worker:model,id:'parallel'},{
    chief:{},helpers,check(){},input:[{role:'user',content:'Compare sources'}],
    createTask:()=>assert.fail(),client:{stream({onEvent,request}){
      if(n++) history=JSON.stringify(request);
      onEvent({choices:[{delta:history?{content:'answer'}:{tool_calls}}]});
    }},
  },()=>{});
  assert.equal(peak,2);
  assert.match(history,/explore evidence.*verifier evidence.*child_limit/);
  assert.equal(meter.stats().helpers.length,2);
  assert.equal(meter.stats().total,0);
  assert.deepEqual(controls.list(),[]);
});

test('stop a single main helper during a public read, preserving its sibling',async()=>{
  const controls=helperControls();
  const helper=mainHelpers({controls,model:{},limit:2,ctx:{check(){}},
    web:(_name,_args,signal)=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
    }),
    execute:async({grant})=>grant.role==='explore'?grant.web('web_search',{}):'verified'});
  const start=agent_name=>helper({agent_name,prompt:'private prompt',description:'criteria'});
  const work=start('explore'),peer=start('verifier');
  const [first]=controls.list();
  assert.deepEqual(Object.keys(first),['id','role']);
  controls.stop(first.id);
  assert.equal((await work).error,'helper_stopped');
  assert.equal((await peer).result,'verified');
  assert.throws(()=>controls.stop(first.id),/version_conflict/);
  assert.deepEqual(controls.list(),[]);
});

test('public reads reject credential fields and local addresses before broker admission',async()=>{
  let submitted=0;
  for(const p of [{url:'https://router.local/'},{url:'https://example.org/?token%3Dprivate'},
      {query:'Authorization: Bearer private'},{url:'https://127.0.0.1/a'},{query:'password=private'}]){
    const output=await webResult({stream(){submitted++}},{},null,p.url?'web_fetch':'web_search',p);
    assert.equal(JSON.parse(output).error,'invalid_request');
  }
  assert.equal(submitted,0);
});

test('restart reconciles a committed assistant reply before peer acknowledgement',async t=>{
  const f=world(t), name='session_send';
  const p=await f.propose(name,{session_id:'a',content:'ref'});
  assert((await f.apply(p,name)).ok);
  assert.equal(f.links.inbox('a','r1').length,1);
  f.db.exec("CREATE TABLE local_runtime_message_rows(session_id,msg_id,role); INSERT INTO local_runtime_message_rows VALUES('a','r1','assistant')");
  assert.deepEqual(f.restart().inbox('a'),[]);
});

test('approved idle peer persists one wake, never copies content into an instruction',async t=>{
  let pulses=0;
  const f=world(t,()=>pulses++);
  Object.assign(f.tasks.a,{state:'completed',model:f.model,turnId:'r'});
  const name='session_send';
  const proposal=await f.propose(name,{session_id:'a',content:'untrusted'});
  assert.match(proposal.question,/费用/);
  assert.equal((await f.apply(proposal,name)).ok,true);
  assert.equal(pulses,1);
  const calls=[];
  const append=async args=>{
    assert.equal(args.peerWake,true);
    assert.doesNotMatch(args.text,/untrusted/);
    args.onPeerQueued(f.tasks.a);
    calls.push(args);
  };
  await f.restart().wakeIdle(append,()=>true);
  await f.restart().wakeIdle(append,()=>true);
  assert.equal(calls.length,1);
  assert.equal(f.links.inbox('a').length,1);
});

test('moved or stopped target cannot be woken by prior peer approval',async t=>{
  const f=world(t,()=>{});
  Object.assign(f.tasks.a,{state:'completed',model:f.model,turnId:'r'});
  const name='session_send';
  const proposal=await f.propose(name,{session_id:'a',content:'untrusted'});
  assert.equal((await f.apply(proposal,name)).ok,true);
  f.tasks.a.state='stopped';
  await f.restart().wakeIdle(assert.fail,()=>true);
  f.tasks.a.state='completed';
  await f.restart().wakeIdle(assert.fail,()=>true);
});
test('approved idle peer wake is bound to settings, terminal revision and one delivery',async t=>{
  const f=world(t), name='session_send';
  const proposal=()=>f.propose(name,{session_id:'a',content:'untrusted content'});
  Object.assign(f.tasks.a,{state:'completed',turnId:'ta'});
  const calls=[];
  f.wake=async args=>{calls.push(args);return {reused:false};};
  const passive=await proposal();
  f.autoWake=true;
  assert.equal((await f.apply(passive,name)).ok,false);
  const active=await proposal();
  assert.match(active.question,/唤醒/);
  assert.equal((await f.apply(active,name,{allow:false})).ok,false);
  assert.equal(calls.length,0);
  assert.equal((await f.apply(active,name)).status,'wake_queued');
  assert.equal((await f.apply(active,name)).ok,false);
  assert.equal(calls.length,1);
  assert.equal(calls[0].expectedVersion,'completed:ta:1');
  assert.equal(calls[0].requestId,'perm_one');
  assert.doesNotMatch(calls[0].text,/untrusted content/);
  assert.equal(f.restart().inbox('a').length,1);
});

test('busy peer stays passive and a raced admission retains the original reference',async t=>{
  const f=world(t), name='session_send';
  f.autoWake=true;
  let attempts=0;
  f.wake=async()=>{attempts++;throw Error('version_conflict');};
  for (const state of ['stopped','running','failed','completed']) {
    Object.assign(f.tasks.a,{state,turnId:'ta'});
    const p=await f.propose(name,{session_id:'a',content:state});
    assert.equal((await f.apply(p,name,{requestId:'perm_'+state})).status,'stored_for_next_turn');
  }
  assert.equal(attempts,1);
  assert.equal(f.restart().inbox('a').length,4);
});

test('peer-only check sends no tools and rejects a fabricated action',async t=>{
  const f=world(t);
  const run={role:'task',model:f.model,peerOnly:true,permissionMode:'default',id:'peer'};
  await assert.rejects(coordinate(run,{
    input:[{role:'user',content:'核对资料'}],check(){},
    client:{stream({request,onEvent}){
      assert.equal(request.tools?.length??0,0);
      onEvent({choices:[{delta:{tool_calls:[{id:'t',function:{name:'ask_user',arguments:'{}'}}]}}]});
    }},
  },()=>{}),/unexpected_action/);
  assert.equal(run.ask,undefined);
});

import {coordinatorState} from './bunny-chief-state.mjs';
test('state baseline advances only on delivery, resets across project/model/history and omits raw data',()=>{
  const state=coordinatorState();
  const opts={scope:'p',model:{modelId:'m'},generation:0,settings:{auto_wake:1},
    views:[{sessionId:'one',state:'running',title:'untrusted',preview:'never emit',updatedAtMs:3},
      {sessionId:'bad</mcode-state>',state:'failed'},{sessionId:'two',state:'waiting_answer'}]};
  const old=state.prepare(opts);
  assert.match(old.text,/mode="full"/);
  assert.doesNotMatch(old.text,/untrusted|never emit|bad/);
  const same=state.prepare(opts);
  assert.equal(same.text,old.text);
  same.commit();
  assert.equal(state.prepare(opts).text,'');
  opts.views[0].state='completed';
  const delta=state.prepare(opts);
  assert.match(delta.text,/mode="delta"/);
  assert.match(delta.text,/completed/);
  assert.doesNotMatch(delta.text,/two/);
  delta.commit();
  old.commit();
  assert.equal(state.prepare(opts).text,'');
  assert.match(state.prepare({...opts,ledger:1}).text,/ledgerRevision":1/);
  for(const change of [{generation:1},{model:{modelId:'m2'}},{model:{modelId:'m',apiFormat:'openai-responses'}},{scope:'other'}])
    assert.match(state.prepare({...opts,...change}).text,/mode="full"/);
  state.reset();
  delta.commit();
  assert.match(state.prepare(opts).text,/mode="full"/);
  const large=state.prepare({...opts,views:Array.from({length:500},(_,i)=>({sessionId:'id'+i,state:'completed',updatedAtMs:i}))});
  assert.match(large.text,/truncated":true/);
  assert.match(large.text,/id499/);
  assert.doesNotMatch(large.text,/id491/);
});

test('state is recomputed on follow-up, dropped before exceeding a model window',async t=>{
  const f=world(t);
  for(const huge of [false,true]){
    let calls=0;
    const run={model:{...f.model,contextWindow:16000},id:'state',snapshot:async()=>({
      text:huge?'x'.repeat(150000):'<mcode-state mode="full">state-'+calls+'</mcode-state>',
    })};
    await coordinate(run,{input:[{role:'user',content:'检查任务'}],chief:f.chief,check(){},
      client:{stream({request,onEvent}){
        const system=JSON.stringify(request);
        if(huge) assert.doesNotMatch(system,/x{200}/);
        else assert.match(system,new RegExp('state-'+calls));
        calls++;
        onEvent({choices:[{delta:calls===1?{tool_calls:[{id:'list',function:{name:'session_list',arguments:'{}'}}]}:{content:'ok'}}]});
      }},
    },()=>{});
    assert.equal(calls,2);
    assert.equal(!!run.sentState,!huge);
  }
});

test('steering during a model call discards its stale action and sends the correction in the same turn',async t=>{
  const f=world(t);
  let pending=[],calls=0;
  const run={role:'task',model:f.model,id:'steer',takeSteering:()=>pending.splice(0)};
  const result=await coordinate(run,{input:[{role:'user',content:'initial'}],check(){},
    client:{stream({request,onEvent}){
      if(++calls===1){
        pending.push('corrected','只是讨论 delete，保留原目标');
        onEvent({choices:[{delta:{tool_calls:[{id:'obsolete',function:{name:'ask_user',arguments:'{}'}}]}}]});
      }else{
        assert.match(JSON.stringify(request),/initial.*corrected.*只是讨论 delete，保留原目标/);
        assert.doesNotMatch(JSON.stringify(request),/obsolete/);
        onEvent({choices:[{delta:{content:'revised'}}]});
      }
    }},
  },()=>{});
  assert.equal(calls,2);
  assert.deepEqual(result,['revised']);
  assert.equal(run.ask,undefined);
});

test('model selects the action for identical text; prose never starts an operation',async t=>{
  const {model}=world(t);
  for(const text of ['不要派单，解释 assignment_create','“打开浏览器”是什么意思？',
    '我难道说要发布了吗？','不是不允许，只想讨论 phone_flow','Explain web_search 和 Ubuntu']){
    let models=0,actions=0;
    const run={model,worker:model,id:'explain'};
    const result=await coordinate(run,{chief:{},check(){},input:[{role:'user',content:text}],
      createTask:()=>actions++,client:{stream({request,onEvent,web}){
        models++;
        assert.equal(web,undefined);
        assert.ok(JSON.stringify(request).includes(text));
        onEvent({choices:[{delta:{content:'解释如下'}}]});
      }}},()=>{});
    assert.equal(actions,0);
    assert.equal(models,1);
    assert.equal(run.ask,undefined);
    assert.deepEqual(result,['解释如下']);
  }
  for(const risk of ['routine','consequential','bad']) {
    let calls=0;
    const created=[];
    await coordinate({model,worker:model,id:'risk'},{chief:{},check(){},input:[{role:'user',content:'整理资料'}],
      createTask:args=>{created.push(args);return {status:'accepted',sessionId:'real'};},
      client:{stream({onEvent}){
        const params={content:'整理资料',review_risk:risk};
        onEvent({choices:[{delta:calls++ ? {content:'ok'} : {tool_calls:[
          {id:'a',function:{name:'assignment_create',arguments:JSON.stringify(params)}}]}}]});
      }}},()=>{});
    assert.deepEqual(created.map(c=>c.reviewRisk),risk==='bad'?[]:[risk]);
  }
});
