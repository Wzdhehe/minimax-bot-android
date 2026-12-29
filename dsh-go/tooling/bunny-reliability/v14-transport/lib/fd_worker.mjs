// SPDX-License-Identifier: AGPL-3.0-only
// Child helper: actual product FD transport + ingress over Python-created socketpairs.
import http from 'node:http';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const args = process.argv.slice(2);
const root = args[0];
const fds = args.slice(1).map(Number);
const load = async file => import(pathToFileURL(join(root, 'dsh-go/runtime/minimax-bot-host', file)).href);
const {createBotFdTransport} = await load('bot-fd-transport.mjs');
const {startBotFdIngress} = await load('bot-fd-ingress.mjs');

const transport = createBotFdTransport();
let active = 0, peak = 0, served = 0;
const server = http.createServer(async (req, res) => {
  active += 1; peak = Math.max(peak, active);
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const delay = Number(url.searchParams.get('delay') || 15);
    if (delay > 0) await new Promise(r => setTimeout(r, Math.min(delay, 500)));
    const body = url.pathname === '/bunny/progress'
      ? {active: {id: 'turn-1', read: false, widgetDraft: null, progress: 0, projectCreated: false}}
      : url.pathname === '/bunny/task/inbox'
        ? {mainSessionId: 'main', active: false, requests: [], reports: {total: 0, latestAtMs: 0, pending: 0, replies: 0}}
        : url.pathname === '/bunny/notifications'
          ? {events: [], pending: [], wake: {active: false, at: 0, nextAtMs: 0, networkAtMs: 0}}
          : {error: 'not_found'};
    served += 1;
    res.writeHead(url.pathname === '/__stats' ? 200 : 200, {'Content-Type': 'application/json', Connection: 'close'});
    res.end(JSON.stringify(url.pathname === '/__stats' ? {served, active, peak, fds: fds.length} : body));
  } finally {
    active -= 1;
  }
});
await transport.listenServer(server);

let index = 0;
let ingressCode = null;
const queued = () => {
  if (index < fds.length) return Promise.resolve(fds[index++]);
  return new Promise(() => {});
};
const ingress = startBotFdIngress({transport, next: queued});
ingress.done.catch(error => {
  ingressCode = error?.code || 'ingress_failed';
  process.stdout.write(JSON.stringify({event: 'ingress_error', code: ingressCode}) + '\n');
});
process.stdout.write(JSON.stringify({event: 'ready', fds: fds.length}) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  if (String(chunk).includes('stats')) {
    process.stdout.write(JSON.stringify({event: 'stats', served, active, peak, ingressCode}) + '\n');
  }
  if (String(chunk).includes('close')) {
    ingress.close().catch(() => {});
    transport.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 100).unref();
  }
});
setTimeout(() => process.exit(0), 60000).unref();
