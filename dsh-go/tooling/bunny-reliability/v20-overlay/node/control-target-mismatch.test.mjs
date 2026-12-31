// SPDX-License-Identifier: AGPL-3.0-only
// CONTROL: production Node records the target identity from the first input
// (or resume). Later input carrying a different target closes the session
// (bunny-skydive.mjs:358). This mirrors the failure path exercised by the
// Flutter red input-switch test when the overlay already had a target.
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, APP2, say, fixture} from './helpers.mjs';

test('CONTROL: input with a different target closes the session', async (t) => {
  const f = fixture({answer: (n, emit) => emit(say('synthetic ready'))});
  t.after(() => f.close());
  const start = await f.open();
  assert.equal(start.phase, 'ready');
  await f.input(f.nextOrder(), 'synthetic first message on A');
  const requests = f.requests.length;
  await assert.rejects(
    () => f.send('input', {
      order: f.nextOrder(), text: 'synthetic mismatched input',
      targetId: 'qa:2', app: APP2, pageId: 'page-2',
    }),
    /target_required/,
  );
  assert.equal(f.ctrl.busy(), false, 'mismatched target must close the Node session');
  assert.ok(f.requests.length >= requests, 'no phantom success');
  await assert.rejects(() => f.watch(), /expired/);
});
