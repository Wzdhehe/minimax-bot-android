// SPDX-License-Identifier: AGPL-3.0-only
// Crash fixture for S4-20: creates a due one-shot schedule and enters the real
// dispatch path with an that never resolves; after the persisted dispatching
// claim is committed and dispatch is invoked it prints "dispatching" and waits
// for the parent to SIGKILL it.
import { DatabaseSync } from 'node:sqlite';
import { createSchedules } from '../../../../runtime/minimax-bot-host/bunny-schedules.mjs';

const [dbFile] = process.argv.slice(2);
if (!dbFile) throw Error('db path required');
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode=WAL');
db.exec('PRAGMA synchronous=NORMAL');
let now = Date.now();
const start = now + 5000;
const sched = createSchedules({
  db, now: () => now, online: () => true,
  dispatch: async () => { process.stdout.write('dispatching\n'); return new Promise(() => {}); },
  lookup: async () => undefined, followup: { valid: () => false }, notify: () => {},
});
sched.handle({ op: 'create', requestId: 'req-child-1', kind: 'task', timezone: 'Asia/Shanghai',
  scheduleType: 'once', runAtMs: start, prompt: '合成定时任务' });
now = start + 1000;
await sched.tick();
