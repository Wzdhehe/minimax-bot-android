// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {wakeRuntime} from './bunny-wake-runtime.mjs';
import {createChief} from './bunny-chief.mjs';
import {handoffFiles,openHandoff,mainHelpers} from './bunny-evidence.mjs';

test('coalesced background pulses defer to user work, clock deadlines continue, close prevents replay',async()=>{
  let time=0,busy=true;
  const calls=[];
  const runtime=wakeRuntime({clock:()=>time,busy:()=>busy,handlers:{
    clock:()=>calls.push('clock'),peer:()=>calls.push('peer'),reports:()=>calls.push('reports')}});
  for(const name of ['clock','reports','peer','peer']) runtime.request(name);
  await runtime.pulse();
  assert.deepEqual(calls,['clock']);
  busy=false;
  time+=500;await runtime.pulse();
  time+=500;await runtime.pulse();
  await runtime.close();
  runtime.request('peer');await runtime.pulse();
  assert.deepEqual(calls,['clock','peer','reports']);
});
