// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {backgroundRequestId, createSchedules, nextDaily} from './bunny-schedules.mjs';

function fixture(dispatch = async () => ({sessionId:'worker-1'}), timeoutMs, options) {
  const db = new DatabaseSync(':memory:');
  const events = [];
  let time = Date.UTC(2026, 0, 1);
  const start = () => createSchedules({db, timeoutMs, now:() => time, notify:e => events.push(e), dispatch, ...options});
  const api = start();
  const add = patch => api.handle({op:'create', requestId:randomUUID(), kind:'task', timezone:'Asia/Shanghai',
    scheduleType:'once', runAtMs:time + 60000, prompt:'report', ...patch});
  const list = () => api.handle({op:'list'}).items;
  return {...api, db, add, list, schedulerStart:api.start, start, advance:ms => { time += ms; }, events};
}
test('official daily expression follows local time and advances past DST gaps and double runs', () => {
  const at = (iso,h,m) => new Date(nextDaily(Date.parse(iso),'America/New_York',h,m)).toISOString();
  assert.equal(at('2026-03-08T05:00Z',2,30),'2026-03-08T07:00:00.000Z');
  assert.equal(at('2026-11-01T05:30Z',1,30),'2026-11-02T06:30:00.000Z');
  assert.equal(at('2026-11-01T06:00Z',1,30),'2026-11-02T06:30:00.000Z');
});
test('pause, restart, edit and delete invalidate earlier revisions', async () => {
  const f = fixture();
  const job = f.add();
  f.handle({...job,op:'pause'});
  assert.throws(() => f.handle({...job,op:'delete'}));
  f.advance(60000);
  await f.tick();
  assert.equal(f.start().handle({op:'list'}).items[0].status,'paused');
  const edited = f.handle({...f.list()[0], op:'edit', scheduleType:'cron',hour:10,minutes:5});
  assert.equal(edited.schedule,'5 10 * * *');
  assert.equal(edited.status,'paused');
  assert.equal(edited.nextAtMs,null);
  assert.throws(()=>f.handle({...edited,op:'runNow'}),/invalid_schedule/);
  const resumed=f.handle({...edited,op:'resume'});
  assert.equal(resumed.nextAtMs,Date.UTC(2026,0,1,2,5));
  f.handle({...resumed,op:'delete'});
  assert.deepEqual(f.list(),[]);
});
test('reminder fires without a model and does not duplicate on restart', async () => {
  const f = fixture(() => assert.fail());
  f.add({kind:'reminder'});
  f.advance(60001);
  await f.tick();
  await f.start().tick();
  assert.equal(f.list()[0].status,'reminded');
  assert.equal(f.events.length,1);
  assert.equal(f.events[0].kind,'reminder');
});
test('dispatch claims once before await and links to the real session', async () => {
  let calls=0;
  const f = fixture(async (text, source) => {
    calls++;
    assert.equal(text,'report');
    assert.ok(source.startsWith(job.id+':'));
    assert.throws(() => f.handle({...f.list()[0], op:'pause'}));
    return {sessionId:'real-worker'};
  });
  const job=f.add();
  f.advance(60000);
  await Promise.all([f.tick(),f.tick()]);
  await f.tick();
  assert.equal(calls,1);
  assert.equal(f.list()[0].sessionId,'real-worker');
});
test('missed work never silently spends tokens, dispatch failure is visible', async () => {
  let calls=0;
  const f=fixture(async () => { calls++; throw Error('private'); });
  f.add();
  f.advance(120000);
  await f.tick();
  assert.equal(calls,0);
  assert.equal(f.list()[0].status,'missed');
  f.add();
  f.advance(60000);
  await f.tick();
  assert.equal(calls,1);
  assert.equal(f.list()[1].status,'failed');
  assert.ok(!JSON.stringify(f.list()).includes('private'));
});
test('invalid timezones and invalid expressions never reach storage', () => {
  const f=fixture();
  for (const invalid of [{timezone:'??'}, {runAtMs:1}, {scheduleType:'cron',hour:25,minutes:0},
      {kind:'shell'}, {prompt:' '}]) assert.throws(() => f.add(invalid));
  assert.deepEqual(f.list(),[]);
});

test('a create receipt survives restart, edit and deletion without a second charge',async()=>{
  let calls=0;
  const f=fixture(async()=>({sessionId:String(++calls)}));
  const body={op:'create',requestId:'original',kind:'task',scheduleType:'once',timezone:'UTC',
    runAtMs:Date.UTC(2026,0,1,0,1),prompt:'report'};
  const job=f.handle(body);
  assert.equal(f.start().handle(body).id,job.id);
  assert.throws(()=>f.handle({...body,prompt:'changed'}),/version_conflict/);
  f.advance(60000);
  await f.tick();
  assert.equal(f.handle(body).version,3);
  assert.throws(()=>f.handle({...job,version:2,op:'delete'}),/version_conflict/);
  f.handle({...f.list()[0],op:'delete'});
  assert.throws(()=>f.handle(body),/version_conflict/);
  assert.equal(calls,1);
});

test('hung dispatch cannot block reminders or later work, late completion cannot erase unknown', async()=>{
  let resolve;
  const f=fixture(text=>text==='hang'?new Promise(r=>resolve=r):{sessionId:'ok'},40);
  const job=f.add({prompt:'hang'});
  f.add();
  f.add({kind:'reminder'});
  f.advance(60000);
  const running=f.tick();
  assert.equal(f.events[0].kind,'reminder');
  f.add({kind:'reminder'});
  f.advance(60000);
  await f.tick();
  assert.equal(f.events.length,2);
  await running;
  const uncertain=f.list().find(x=>x.id===job.id);
  assert.equal(uncertain.status,'unknown');
  assert.ok(f.list().some(x=>x.sessionId==='ok'));
  for(const op of ['edit','pause','resume','delete']) assert.throws(()=>f.handle({...uncertain,op}),/schedule_uncertain/);
  resolve({sessionId:'late'});
  await new Promise(r=>setImmediate(r));
  assert.equal(f.handle({...uncertain,op:'acknowledge'}).status,'reviewed');
});

test('late daily work skips one occurrence and keeps the next day',async()=>{
  const f=fixture();
  f.add({scheduleType:'cron',hour:8,minutes:1});
  f.advance(120000);
  await f.tick();
  assert.equal(f.list()[0].nextAtMs,Date.UTC(2026,0,2,0,1));
  assert.equal(f.events[0].kind,'missed');
});

test('late dispatch reconciles only the durable assignment for this slot, even after deleting the plan', async () => {
  const work = Promise.withResolvers();
  const retired = [];
  let calls = 0;
  const f = fixture(() => { calls++; return work.promise; }, 15, {
    lookup: async key => key === request ? 'verified' : undefined,
    retire: id => retired.push(id),
  });
  const job = f.add();
  const source = job.id + ':' + job.runAtMs;
  const request = backgroundRequestId('scheduled', source);
  f.advance(60000);
  await f.tick();
  assert.equal(f.list()[0].reason, 'dispatch_timeout');
  work.resolve({sessionId:'untrusted'});
  await new Promise(setImmediate);
  const result = f.list()[0];
  assert.equal(result.sessionId, 'verified');
  assert.equal(result.status, 'submitted');
  assert.equal(result.reason, undefined);
  assert.deepEqual(retired, [source]);
  f.handle({...result, op:'delete'});
  assert.equal(f.origin(request).slot, job.runAtMs);
  assert.equal(calls, 1);
  await f.close();
});

test('restart checks uncertain requests without reissuing them or overwriting acknowledgement', async () => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const f = fixture(async () => { calls++; throw Error('bunny_assignment_outcome_unknown'); },
    1000, {lookup: () => gate.promise});
  f.add();
  f.add();
  f.advance(60000);
  await f.tick();
  assert.equal(f.list()[0].reason, 'assignment_uncertain');
  const restarted = f.start();
  restarted.start();
  const [first] = f.list();
  restarted.handle({...first, op:'acknowledge'});
  gate.resolve('found');
  await new Promise(setImmediate);
  await restarted.tick();
  assert.equal(f.list().find(j => j.id === first.id).status, 'reviewed');
  assert.equal(f.list().find(j => j.id !== first.id).sessionId, 'found');
  assert.equal(calls, 2);
  await restarted.close();
  await f.close();
});

test('failed queue wake keeps the created session accessible', async () => {
  const f = fixture(async () => ({sessionId:'queued', kickFailed:true}));
  f.add();
  f.advance(60000);
  await f.tick();
  assert.equal(f.list()[0].sessionId, 'queued');
  assert.equal(f.list()[0].reason, 'queue_start_unconfirmed');
  assert.equal(f.events[0].kind, 'scheduleFailed');
});

test('boot recovers a completed assignment from a legacy interrupted claim without replay', async () => {
  const retired = [];
  let dispatches = 0;
  const f = fixture(() => { dispatches++; }, 100, {
    lookup: async id => id === request ? 'existing' : undefined, retire: id => retired.push(id),
  });
  const job = f.add();
  const request = backgroundRequestId('scheduled', job.id + ':' + job.runAtMs);
  f.db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=?').run(JSON.stringify({
    ...job, status:'dispatching', lastSlotMs:job.runAtMs, nextAtMs:null, disabled:true,
  }), job.id);
  await f.close();
  const restarted = f.start();
  restarted.start();
  await new Promise(setImmediate);
  assert.equal(f.list()[0].sessionId, 'existing');
  assert.equal(restarted.origin(request).slot, job.runAtMs);
  assert.deepEqual(retired, [f.events[0].id]);
  assert.equal(dispatches, 0);
  await restarted.close();
});

test('each daily cron delivery owns one session, with no stale links after failure or a miss', async t => {
  const calls=[];
  const f=fixture(async (prompt, source, signal, run) => {
    calls.push(run);
    if(calls.length===3) throw Error('bunny_model_unavailable');
    return {sessionId:'cron-'+calls.length};
  });
  t.after(()=>f.close());
  const job=f.add({title:'Daily news',scheduleType:'cron',hour:8,minutes:1});
  f.advance(60000);
  await Promise.all([f.tick(), f.tick()]);
  f.advance(86400000);
  await f.tick();
  assert.equal(f.list()[0].sessionId, 'cron-2');
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].runId,calls[1].runId);
  assert.equal(calls[0].cronId,job.id);
  assert.equal(calls[0].cronName,job.title);
  assert.equal(f.runForSession('cron-1').scheduledFor,job.nextAtMs);
  f.advance(86400000);
  await f.tick();
  assert.equal(f.list()[0].status,'failed');
  assert.equal(f.list()[0].sessionId,undefined);
  f.advance(86460000);
  await f.tick();
  assert.equal(f.list()[0].status,'missed');
  assert.equal(f.list()[0].sessionId,undefined);
  assert.equal(f.list()[0].lastAtMs,undefined);
  const history=f.handle({op:'runs',id:job.id}).items;
  assert.deepEqual(history.map(r=>r.status),['missed','failed','delivered','delivered']);
  assert.equal(history[2].sessionId,'cron-2');
  assert.equal(calls.length,3);
  f.handle({...f.list()[0],op:'delete'});
  assert.equal(f.start().runForSession('cron-1').cronId,job.id);
});

test('changing a work schedule to a reminder detaches the old work link', async () => {
  const f=fixture();
  f.add({scheduleType:'cron',hour:8,minutes:1});
  f.advance(60000);
  await f.tick();
  f.handle({...f.list()[0],op:'edit',kind:'reminder',hour:9,minutes:0});
  assert.equal(f.list()[0].sessionId,undefined);
  await f.close();
});

test('cron provenance is bound before kick, without exposing prompts or mixing ordinary work', async t => {
  const {createBunnyTaskQuery}=await import('./bunny-task-events.mjs');
  let bound;
  const f=fixture(async (text,source,signal,run)=>{
    f.bindSession(run.runId,'worker');
    bound=f.runForSession('worker');
    return {sessionId:'worker'};
  });
  t.after(()=>f.close());
  const job=f.add();
  f.advance(60000);
  await f.tick();
  assert.equal(bound.status,'pending');
  assert.equal(f.runForSession('worker').status,'delivered');
  const query=createBunnyTaskQuery({
    mainSessionId:'root', scheduleOrigin:f.origin,
    tasks:{listTasks:async()=>[],getTask:async sessionId=>({
      sessionId,title:'Job',state:'completed',assignment:{requestId:sessionId==='worker'?bound.runId:'ordinary'},
    })},
    events:{latestSeq:()=>0,list:()=>({events:[],hasMore:false})},
  });
  const {task}=await query.getTask({sessionId:'worker'});
  assert.equal(task.scheduledAtMs,job.runAtMs);
  assert.deepEqual(task.provenance,{source:'cron',producerId:'cron:'+job.id,
    routingFingerprint:'cron:'+job.id+':'+bound.runId,sourceContext:{cronId:job.id,runId:bound.runId}});
  assert.equal((await query.getTask({sessionId:'other'})).task.provenance,undefined);
});

test('run now consumes a one-off and retains daily recurrence, rejecting stale taps', async () => {
  const calls=[];
  const f=fixture(async (prompt,source)=>{ calls.push(source); return {sessionId:'worker-'+calls.length}; });
  const job=f.add({});
  const run=()=>f.handle({op:'runNow',id:job.id,version:job.version});
  const pending=run();
  assert.throws(run,/version_conflict/);
  await pending;
  f.advance(60000);
  await f.tick();
  assert.equal(calls.length,1);
  const daily=f.add({scheduleType:'cron',hour:10,minutes:0});
  const result=await f.handle({...daily,op:'runNow'});
  assert.equal(result.nextAtMs,daily.nextAtMs);
  f.advance(daily.nextAtMs-f.now());
  await f.tick();
  assert.equal(new Set(calls).size,3);
  const reminder=f.add({kind:'reminder'});
  await f.handle({...reminder,op:'runNow'});
  assert.equal(f.events.at(-1).kind,'reminder');
  assert.equal(calls.length,3);
});

test('manual interval reuses its dedicated session and keeps report identity across restart', async () => {
  let n=0;
  const f=fixture(async (_,source,signal,run)=>{
    assert.equal(run.session.sessionId,n===0 ? undefined : 'worker');
    assert.equal(run.model.effort,'high');
    assert.equal(run.projectId,'p');
    f.bindSession(run.runId,'worker');
    f.completeSession('worker','result'+(++n));
    return {sessionId:'worker'};
  });
  const spec={scheduleType:'cron',hour:8,minutes:1,intervalMs:120000,
    model:{providerId:'a',modelId:'b',effort:'high',contextWindow:12000},
    projectId:'p',session:{mode:'dedicated'},requestId:randomUUID()};
  const job=f.add(spec);
  assert.throws(()=>f.add({...spec,model:{...spec.model,effort:'low'}}),/version_conflict/);
  f.advance(60000);
  await f.tick();
  assert.equal(f.list()[0].nextAtMs,job.nextAtMs+120000);
  f.advance(120000);
  await f.start().tick();
  assert.equal(n,2);
  assert.notEqual(f.runForReport('worker','result1').runId,f.runForReport('worker','result2').runId);
  assert.equal(f.runForReport('worker','unrelated'),undefined);
});
test('weekly and monthly calendars keep local time and skip nonexistent days',async()=>{
  const f=fixture();
  const cron={scheduleType:'cron',hour:9,minutes:30,kind:'reminder'};
  assert.equal(f.add({...cron,weekday:0}).nextAtMs,Date.UTC(2026,0,4,1,30));
  const job=f.add({...cron,monthDay:31});
  f.advance(job.nextAtMs-Date.UTC(2026,0,1));
  await f.tick();
  assert.equal(f.list().find(j=>j.id===job.id).nextAtMs,Date.UTC(2026,2,31,1,30));
  for(const bad of [{intervalMs:100},{weekday:7},{monthDay:0},{monthDay:1,weekday:0}])
    assert.throws(()=>f.add({...cron,...bad}),/invalid_schedule/);
});

test('upgrade preserves legacy runs and allows a second delivery to the same task',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bunny_cron_runs(runId TEXT PRIMARY KEY,cronId TEXT NOT NULL,
    scheduledFor INTEGER NOT NULL,status TEXT NOT NULL,sessionId TEXT UNIQUE,reason TEXT);
    INSERT INTO bunny_cron_runs VALUES('old','first',10,'delivered','old-task',NULL)`);
  const now=Date.UTC(2026,0,1);
  const api=createSchedules({db,now:()=>now,dispatch:async (_,source,signal,run)=>{
    api.bindSession(run.runId,'old-task');
    api.completeSession('old-task','second-report');
    return {sessionId:'old-task'};
  }});
  const job=api.handle({op:'create',requestId:'second',kind:'task',timezone:'UTC',prompt:'continue',
    scheduleType:'once',runAtMs:now+60000,session:{mode:'sessionId',sessionId:'old-task'}});
  const result=await api.handle({op:'runNow',id:job.id,version:job.version});
  assert.equal(result.status,'submitted');
  assert.equal(api.runForReport('old-task','second-report').cronId,job.id);
  assert.equal(api.runForReport('old-task','legacy').runId,'old');
  await api.close();
  db.close();
});

test('interrupted recurring work resumes only by choice and never replays the uncertain slot', async () => {
  for (const found of [true, false]) {
    let calls=0;
    const f=fixture(async()=>({sessionId:String(++calls)}),100,{lookup:async()=>found?'assigned':undefined});
    const job=f.add({scheduleType:'cron',hour:8,minutes:1,intervalMs:120000,session:{mode:'dedicated'}});
    f.advance(60000);
    f.db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=?').run(JSON.stringify({
      ...job,status:'dispatching',lastSlotMs:job.nextAtMs,
    }),job.id);
    const restarted=f.start();
    restarted.start();
    await new Promise(setImmediate);
    let current=f.list()[0];
    if (!found) {
      assert.throws(()=>restarted.handle({...current,op:'resume'}),/schedule_uncertain/);
      current=restarted.handle({...current,op:'acknowledge'});
    } else {
      assert.equal(current.session.sessionId,'assigned');
    }
    assert.equal(current.disabled,true);
    current=restarted.handle({...current,op:'edit',hour:8,minutes:1,prompt:'updated',disabled:false});
    assert.equal(current.status,'paused');
    assert.equal(current.nextAtMs,null);
    f.advance(240000);
    await restarted.tick();
    const active=restarted.handle({...current,op:'resume'});
    assert.equal(active.nextAtMs,job.nextAtMs+360000);
    assert.equal(calls,0);
    assert.throws(()=>restarted.handle({...active,op:'resume'}),/invalid_schedule/);
    f.advance(120000);
    await restarted.tick();
    assert.equal(calls,1);
    await restarted.close();
  }
});

test('a repeated completion on a reused chat cannot interrupt the next report',async()=>{
  const f=fixture(async(_prompt,_source,_signal,run)=>{
    f.bindSession(run.runId,'shared');
    return {sessionId:'shared'};
  });
  f.add({scheduleType:'cron',hour:8,minutes:1,intervalMs:60000});
  f.advance(60000);
  await f.tick();
  assert.equal(f.hasOpenDelivery('shared'),true);
  assert.equal(f.hasOpenDelivery('ordinary'),false);
  f.completeSession('shared','first');
  assert.equal(f.hasOpenDelivery('shared'),false);
  f.advance(60000);
  await f.tick();
  const restarted=f.start();
  restarted.completeSession('shared','first');
  assert.equal(restarted.hasOpenDelivery('shared'),true);
  restarted.completeSession('shared','second');
  assert.equal(restarted.hasOpenDelivery('shared'),false);
  assert.notEqual(f.runForReport('shared','first').runId,f.runForReport('shared','second').runId);
});

test('unresolved schedule notices survive restart until explicit review, without a second dispatch',async()=>{
  const retired=[];
  let calls=0;
  const f=fixture(async()=>{
    calls++;
    throw Error('bunny_assignment_outcome_unknown');
  },100,{retire:id=>retired.push(id)});
  const job=f.add();
  await f.handle({...job,op:'runNow'});
  assert.equal(f.events[0].kind,'scheduleUnknown');
  await f.close();
  const restarted=f.start();
  assert.deepEqual(f.events,[f.events[0],f.events[0]]);
  const uncertain=f.list()[0];
  assert.throws(()=>restarted.handle({...job,op:'acknowledge'}),/version_conflict/);
  assert.deepEqual(retired,[]);
  restarted.handle({...uncertain,op:'acknowledge'});
  assert.deepEqual(retired,[f.events[0].id]);
  await restarted.close();
  const again=f.start();
  await again.tick();
  assert.equal(f.events.length,2);
  assert.equal(calls,1);
});

test('cron run pages keep tied creation times stable, preserve interrupted status and isolate cursors',async()=>{
  const f=fixture(async()=>{throw Error('bunny_assignment_outcome_unknown');});
  const job=f.add({scheduleType:'cron',hour:8,minutes:1});
  const other=f.add({scheduleType:'cron',hour:9,minutes:0});
  await f.handle({...job,op:'runNow'});
  const query={cronId:job.id,limit:1};
  const [unknown]=f.listCronRuns(query).runs;
  assert.equal(unknown.status,0);
  assert.equal(unknown.errorCode,'needs_review');
  assert.equal(unknown.triggerSource,0);
  const current=f.list().find(row=>row.id===job.id);
  const checked=f.handle({...current,op:'acknowledge'});
  const ready=f.handle({...checked,op:'resume'});
  await f.handle({...ready,op:'runNow'});
  const page=f.listCronRuns(query);
  const cursor=page.nextCursor;
  const restarted=f.start();
  const last=restarted.listCronRuns({...query,cursor});
  assert.equal(last.hasMore,false);
  assert.equal(page.runs[0].createdAt,last.runs[0].createdAt);
  assert.ok(page.runs[0].runId>last.runs[0].runId);
  assert.throws(()=>restarted.listCronRuns({cronId:other.id,cursor}),/invalid_schedule/);
  await restarted.close();
  await f.close();
  f.db.close();
});

test('external clock sleeps through ten idle minutes, restarts on create and resume, and drains on delete', async () => {
  const f = fixture();
  let due = Infinity, elapsed = 0, reads = 0;
  const arm = delay => { due = Math.min(due, elapsed + delay); };
  const schedules = f.start();
  schedules.start({externalClock:true, requestClock:arm});
  assert.equal(due, 2500);
  async function run(ms) {
    for (const end = elapsed + ms; elapsed < end;) {
      const step = Math.min(end, due) - elapsed;
      f.advance(step);
      elapsed += step;
      if (elapsed === due) {
        due = Infinity;
        assert.ok(++reads < 200, 'unexpected hot loop');
        await schedules.tick();
      }
    }
  }
  await run(600000);
  assert.equal(reads, 1);
  const job = schedules.handle({op:'create', requestId:randomUUID(), kind:'task', timezone:'UTC',
    prompt:'test', scheduleType:'once', runAtMs:f.now()+60000});
  assert.ok(due <= elapsed + 10000);
  await run(20000);
  assert.equal(reads, 2); // startup and create only
  assert.equal(due, elapsed + 40000);
  const paused = schedules.handle({...job,op:'pause'});
  await run(10000);
  assert.equal(due, Infinity);
  schedules.handle({...paused,op:'resume'});
  await run(30000);
  assert.equal(f.list()[0].status, 'submitted');
  await run(10000);
  assert.equal(due, Infinity);
  const future = schedules.handle({op:'create', requestId:randomUUID(),kind:'reminder',timezone:'UTC',
    prompt:'later',scheduleType:'once',runAtMs:f.now()+60000});
  schedules.handle({...future,op:'delete'});
  await run(10000);
  assert.equal(due, Infinity);
  await schedules.close();
  await f.close();
  f.db.close();
});

test('a distant reminder sleeps between safety checks and fires once at its slot',async t=>{
  const f=fixture();
  t.after(async()=>{await f.close();f.db.close();});
  let due=Infinity;
  f.schedulerStart({externalClock:true,requestClock:delay=>{due=Math.min(due,f.now()+delay);}});
  const at=f.now()+8*3600000;
  f.add({kind:'reminder',runAtMs:at});
  let scans=0;
  while(due<=at){
    assert.ok(++scans<=3000);
    f.advance(due-f.now());
    due=Infinity;
    await f.tick();
    if(f.now()<at) assert.equal(f.events.length,0);
  }
  t.diagnostic('8h scheduler scans including initial and due: '+scans);
  assert.ok(scans<=33);
  assert.equal(f.now(),at);
  assert.equal(f.events.length,1);
  assert.equal(due,Infinity);
});

test('notification snapshots reuse timing metadata and invalidate on pause, resume, delivery and delete',async t=>{
  const f=fixture();
  t.after(async()=>{await f.close();f.db.close();});
  const job=f.add({kind:'reminder'});
  let reads=0;
  const original=JSON.parse;
  t.mock.method(JSON,'parse',(text,...rest)=>{
    if(typeof text==='string' && text.includes(job.id)) reads++;
    return original(text,...rest);
  });
  for(let i=0;i<120;i++){
    const state=f.wakeState();
    assert.equal(state.nextAtMs,job.nextAtMs);
    state.active=true;
  }
  t.diagnostic('120 unchanged notification queries, schedule row decodes: '+reads);
  assert.ok(reads<=1);
  assert.equal(f.wakeState().active,false);
  const paused=f.handle({...job,op:'pause'});
  assert.equal(f.wakeState().nextAtMs,null);
  f.handle({...paused,op:'resume'});
  assert.equal(f.wakeState().nextAtMs,job.nextAtMs);
  f.advance(60000);
  await f.tick();
  assert.equal(f.wakeState().nextAtMs,null);
  const later=f.add({});
  assert.equal(f.wakeState().networkAtMs,later.nextAtMs);
  f.handle({...later,op:'delete'});
  assert.equal(f.wakeState().networkAtMs,null);
});

test('earlier alarm preempts an overnight slot and offline work recovers exactly once',async t=>{
  let connected=false;
  const f=fixture(undefined,undefined,{online:()=>connected});
  t.after(async()=>{await f.close();f.db.close();});
  let due=Infinity;
  f.schedulerStart({externalClock:true,requestClock:ms=>{due=Math.min(due,ms);}});
  const tick=async()=>{due=Infinity;await f.tick();};
  f.add({kind:'reminder',runAtMs:f.now()+86400000});
  await tick();
  assert.equal(due,900000);
  const task=f.add({});
  assert.equal(due,0);
  await tick();
  assert.equal(due,60000);
  f.advance(60000);
  await tick();
  assert.equal(due,10000);
  assert.equal(f.wakeState().nextAtMs,task.nextAtMs+60000);
  connected=true;
  assert.equal(f.wakeState().nextAtMs,task.nextAtMs);
  await tick();
  await tick();
  assert.equal(f.listCronRuns({cronId:task.id}).runs.length,1);
  assert.equal(due,900000);
});

test('standalone scheduler has no idle interval and cancels the next timeout on close',async t=>{
  const f=fixture();
  t.after(async()=>{await f.close();f.db.close();});
  const intervals=t.mock.method(globalThis,'setInterval');
  const timers=t.mock.method(globalThis,'setTimeout');
  const clear=t.mock.method(globalThis,'clearTimeout');
  f.schedulerStart();
  f.schedulerStart();
  assert.equal(intervals.mock.callCount(),0);
  assert.equal(timers.mock.callCount(),0);
  f.add({kind:'reminder'});
  assert.equal(timers.mock.callCount(),1);
  const handle=timers.mock.calls[0].result;
  await f.close();
  assert.ok(clear.mock.calls.some(call=>call.arguments[0]===handle));
});
