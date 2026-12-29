import {resolveRoot, loadProduct} from '../lib/source.mjs';
import {createVirtualClock} from '../lib/virtual-clock.mjs';
import {createWorld} from '../lib/fixture.mjs';
import {mkdtempSync, rmSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const rootArg = args.includes('--root') ? args[args.indexOf('--root') + 1] : join(here, '../../../../..');
const root = resolveRoot(rootArg);
const mods = await loadProduct(root);
const dir = mkdtempSync(join(here, '.smoke-'));
const clock = createVirtualClock();
clock.install();
try {
  const world = await createWorld({mods, clock, dir, mainSessionId: 'main-1', autoWake: true});
  const r1 = await world.deliver({sessionId: 't1', dedupeKey: 'round-1'});
  const r2 = await world.deliver({sessionId: 't2', dedupeKey: 'round-1', state: 'failed', error: 'task_failed'});
  console.log('delivered', r1.reportKey, r2.reportKey, 'calls before', world.modelCalls.length);
  await clock.advance(1999);
  console.log('at1999 calls', world.modelCalls.length, 'pending', clock.pending(), 'next', clock.nextAt());
  await clock.advance(1);
  console.log('at2000 calls', world.modelCalls.length, world.modelCalls.map(c=>c.rows.map(r=>r.id)), 'replies', world.chiefWake.reply(r1.reportKey), world.chiefWake.reply(r2.reportKey));
  console.log('view', JSON.stringify(world.reportView(r2.reportKey)));
  console.log('queue', JSON.stringify(world.queueRows()));
  console.log('log', world.log.map(e=>e.at+':'+e.type).join(' | '));
  await world.close();
} finally {
  clock.restore();
  rmSync(dir, {recursive: true, force: true});
}
