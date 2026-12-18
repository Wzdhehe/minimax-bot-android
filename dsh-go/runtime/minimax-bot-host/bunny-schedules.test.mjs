// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSchedules, nextDaily} from './bunny-schedules.mjs';

function fixture(dispatch = async () => ({sessionId:'worker-1'})) {
  const db = new DatabaseSync(':memory:');
  const events = [];
  let time = Date.UTC(2026, 0, 1);
  const start = () => createSchedules({db, now:() => time, notify:e => events.push(e), dispatch});
  const api = start();
  const add = patch => api.handle({op:'create', kind:'task', timezone:'Asia/Shanghai',
    scheduleType:'once', runAtMs:time + 60000, prompt:'report', ...patch});
  const list = () => api.handle({op:'list'}).items;
  return {...api, add, list, start, advance:ms => { time += ms; }, events};
}
test('official daily expression follows local time and skips DST gaps and double runs', () => {
  const at = (iso,h,m) => new Date(nextDaily(Date.parse(iso),'America/New_York',h,m)).toISOString();
  assert.equal(at('2026-03-08T05:00Z',2,30),'2026-03-09T06:30:00.000Z');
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
  assert.equal(edited.nextAtMs,Date.UTC(2026,0,1,2,5));
  f.handle({...edited,op:'delete'});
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
