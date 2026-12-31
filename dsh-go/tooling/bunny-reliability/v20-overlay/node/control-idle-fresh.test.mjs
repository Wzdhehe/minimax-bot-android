// SPDX-License-Identifier: AGPL-3.0-only
// CONTROL: fresh idle session returns from a blocked app to ready without any
// offer/model call. Contrast with red-idle-return (completed task keeps goal).
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, fixture} from './helpers.mjs';

test('CONTROL: fresh idle return is ready with no offer or model request', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const start = await f.open();
  assert.equal(start.phase, 'ready');
  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'paused');
  const back = {app: APP, targetId: 'qa:return', pageId: 'page-return'};
  const afterForeground = await f.foreground(back);
  assert.equal(afterForeground.phase, 'paused');
  assert.equal(afterForeground.approval, undefined);
  const resumed = await f.resume(f.nextOrder(), back);
  assert.equal(resumed.sessionId, start.sessionId);
  assert.equal(resumed.phase, 'ready');
  assert.equal(resumed.approval, undefined);
  assert.equal(resumed.pending ?? false, false);
  assert.equal(f.requests.length, 0);
});
