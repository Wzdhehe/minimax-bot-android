// SPDX-License-Identifier: AGPL-3.0-only
// CONTROL (safety contract): pause during an attempted step records the unknown
// step and Node refuses resume (no replay). This rejection is expected safety
// behavior; the cross-layer UI/controller defect is tested in Flutter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, say, emitTool, fixture} from './helpers.mjs';

test('CONTROL: unknown attempted step blocks resume replay', async (t) => {
  const gate = Promise.withResolvers();
  const f = fixture({
    answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done')),
    step: async () => { await gate.promise; throw new Error('synthetic_step_in_flight'); },
  });
  t.after(() => {
    gate.resolve();
    f.close();
  });
  await f.open();
  await f.input(f.nextOrder(), 'synthetic in-flight task');
  await f.waitFor((s) => !!s.approval);
  await f.commit('stopped');
  for (let i = 0; i < 100 && f.steps.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(f.steps.length, 1, 'synthetic step must be in flight');
  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'stopping');
  gate.resolve();
  const settled = await f.waitFor((s) => s.phase === 'paused' && !s.pending);
  assert.equal(settled.phase, 'paused');
  assert.equal(settled.unknown, 1, 'unknown step receipt recorded');
  const back = {app: APP, targetId: 'qa:return', pageId: 'page-return'};
  await f.foreground(back);
  const requestsBeforeResume = f.requests.length;
  await assert.rejects(() => f.resume(f.nextOrder(), back), /expired/);
  assert.equal(f.requests.length, requestsBeforeResume, 'resume rejection makes no new model request');
});
