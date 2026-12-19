// SPDX-License-Identifier: AGPL-3.0-only
// Linux-only synthetic transport benchmark. No credentials, Android IPC or network.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createStreamPool } from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { streamNativeModelFd } from '../../runtime/minimax-bot-host/model-fd-client.mjs';

const chunks = 100;
const frame = (i, n) => `data: {"delta":"分片${i}-${n}"}\n\n`;
const header = 'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\n';
const clock = () => performance.now();

async function worker(width) {
  const pool = createStreamPool();
  const client = pool({ stream: streamNativeModelFd });
  const cpu = process.cpuUsage();
  const start = clock();
  const jobs = Array.from({length: width}, async (_, i) => {
    const arrivals = [];
    let queueMs;
    await client.stream({
      fd: i+3, timeoutMs: 20000,
      onAdmitted() { queueMs = clock()-start; },
      onEvent({delta}) {
        assert.equal(delta, '分片'+i+'-'+arrivals.length);
        arrivals.push(clock()-start);
      },
    });
    assert.equal(arrivals.length, chunks);
    return {queueMs, firstMs: arrivals[0], lastMs: arrivals.at(-1), closedMs: clock()-start,
      gapsMs: arrivals.slice(1).map((t,n) => t-arrivals[n])};
  });
  console.log('ready');
  const streams = await Promise.all(jobs);
  const elapsedMs = clock()-start;
  const usage = process.cpuUsage(cpu);
  console.log(JSON.stringify({width, streams, elapsedMs, eventsPerSecond: width*chunks*1000/elapsedMs,
    cpuPercentOneCore: (usage.user+usage.system)/(10*elapsedMs), peakRssKiB: process.resourceUsage().maxRSS}));
}

async function group(width) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'worker', String(width)],
    {stdio: ['ignore','pipe','inherit',...Array(width).fill('pipe')]});
  const done = once(child,'close');
  const pipes = child.stdio.slice(3);
  const watchdog = setTimeout(() => child.kill(), 25000);
  try {
    const [ready] = await Promise.race([once(child.stdout,'data'),done]);
    assert.equal(String(ready).trim(), 'ready');
    let result = '';
    child.stdout.on('data', bytes => { result += bytes; });
    for (const pipe of pipes) pipe.write(header);
    for (let n=0; n<chunks; n++) {
      await sleep(50);
      for (const [i,pipe] of pipes.entries()) {
        const bytes = Buffer.from(frame(i,n));
        const cut = bytes.indexOf('分')+1;
        pipe.write(bytes.subarray(0,cut));
        pipe.write(bytes.subarray(cut));
      }
    }
    for (const pipe of pipes) pipe.end('data: [DONE]\n\n');
    assert.equal((await done)[0],0);
    return JSON.parse(result);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}

if (process.argv[2] === 'worker') {
  await worker(Number(process.argv[3]));
} else {
  const rounds = Number(process.argv[2] ?? 1);
  assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 100);
  for (let round=1; round<=rounds; round++) {
    for (const width of [1,2,4]) {
      console.log(JSON.stringify({kind:'host-synthetic',round,...await group(width)}));
    }
  }
}
