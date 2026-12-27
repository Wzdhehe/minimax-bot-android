// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveBunnyModel} from '../../runtime/minimax-bot-host/bunny-access.mjs';
import {payload} from './bunny-actions.mjs';
import {createNativeProbeClient} from '../../runtime/minimax-bot-host/native-probe-client.mjs';

const providerId = 'bunny-subscription';
const modelId = 'ds1214';
const descriptor = {
  entryPath: '/runtime/main.mjs', port: 8888, pinCommit: '0'.repeat(40), token: '1'.repeat(64),
  catalog: {providers: [{providerId, name:'Subscription', enabled:true,
    models:[modelId], apiFormat:'anthropic-messages'}]},
};
for (const role of ['assistant', 'task']) {
  test(role+' sends ds1214 through the current native bridge', async () => {
    const model = resolveBunnyModel(descriptor, {providerId, modelId});
    assert.throws(() => resolveBunnyModel(descriptor, {providerId, modelId:'DeepSeek-Flash'}));
    const request = payload(model, [{role:'user', content:'fixture'}], [], undefined, role);
    let sent;
    const client = createNativeProbeClient({
      open(_id, data) { sent = JSON.parse(data); throw Error('offline'); },
      cancel() {},
    });
    await assert.rejects(client.stream({providerId, modelId, request, onEvent() {}}));
    assert.equal(sent.providerId, providerId);
    assert.equal(sent.modelId, modelId);
    assert.equal(sent.request.model, modelId);
  });
}
