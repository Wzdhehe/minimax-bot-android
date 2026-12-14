// SPDX-License-Identifier: AGPL-3.0-only
// Separate debug application only. This development profile cannot open
// mbot's database and does not represent a signed-in MiniMax account.
import fs from 'node:fs';
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { probeSchema, probeRoot, probeQueue, probeIngress } from './bunny-probe-parts.mjs';
import { createBunnyStoreSession } from '../../runtime/minimax-bot-host/bunny-store-session.mjs';
import { createNativeProbeClient } from '../../runtime/minimax-bot-host/native-probe-client.mjs';
import { createProviderBroker } from '../../runtime/minimax-bot-host/provider-broker.mjs';
import { createBunnyTextExecutor } from '../../runtime/minimax-bot-host/bunny-text-executor.mjs';
import { resolveBunnyModel } from '../../runtime/minimax-bot-host/bunny-access.mjs';
import { projectNativeCatalog } from '../../runtime/minimax-bot-host/model-catalog-projection.mjs';
import { readRuntimeDescriptorFd } from '../../runtime/minimax-bot-host/runtime-descriptor.mjs';
import { createBotFdTransport } from '../../runtime/minimax-bot-host/bot-fd-transport.mjs';
import { startBotFdIngress } from '../../runtime/minimax-bot-host/bot-fd-ingress.mjs';

const pin = '787f87af8420e55fb7f3c51e254db696e6eb3ab2';

export async function startPreview(api, { descriptorFd, ownerUid, dataFds, addon, Database, filesystem,
  connections, models, signal, onReady }) {
  const descriptor = readRuntimeDescriptorFd({ fd: descriptorFd, expectedOwnerUid: ownerUid });
  if (descriptor.pinCommit !== pin || dataFds.length !== 8 || new Set(dataFds).size !== 8 ||
      dataFds.some(fd => !Number.isSafeInteger(fd) || fd < 3 || fd === descriptorFd)) throw Error('preview_invalid');
  addon.setFdVfs(...dataFds);
  dataFds.forEach(fd => fs.closeSync(fd));
  const dataDir = filesystem.runtimeRoot;
  const open = name => options => new Database(name, { ...options, nativeBinding: addon });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata: addon.fdVfsMetadata,
    bunny: { open: open('bunny.db'), metadata: addon.bunnyFdVfsMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: Date.now });
  const main = new api.DatabaseClient({ dataDir });
  const version = main.rawDb.pragma('user_version', { simple: true });
  if (version === 0) main.rawDb.transaction(() => {
    probeSchema(api, main);
    main.rawDb.pragma('user_version = 1');
  })();
  else if (version !== 1) throw Error('preview_schema_unknown');
  const review = { async assertWritable(value) {
    if (typeof value !== 'string' || value.length > 10000 || value.includes('\0')) throw Error('invalid_space');
  } };
  const catalog = new api.ArtifactLibraryService(main.db, store.db, dataDir,
    { rootAgents: ['bunny'], itemReview: { name: review, goal: review } });
  const worklines = new api.BunnyWorklineService(catalog, () => {});
  const sessions = api.createSessionRepository({ db: main.db });
  const { coordinator, messages } = probeRoot(api, main, dataDir, store, sessions, [], {});
  const { queue, completions, acceptance, capability } = probeQueue(api, main, sessions);
  let current, closed = false, saving = false;
  const enabled = () => !closed && !signal.aborted;
  const executor = createBunnyTextExecutor({ binding: models, acceptance, messages, enabled,
    onDelta(event) {
      if (!current || (current.receipt && event.turnId !== current.receipt.turnId)) throw Error('retired');
      current.partial += event.text;
    },
    wake: id => dispatcher.dispatch(id),
  });
  const processStartedAtMs = Date.now();
  const dispatcher = api.createQueueDispatcher({ queue: capability, executor,
    async recoverState() { await acceptance.recoverProcessRestart({ processStartedAtMs }); },
    classifyQueuedItem: () => current ? 'ready' : 'defer',
    onPreparing: completions.prepareExecution, onExecution: completions.observe });
  const turns = api.createTurnSubmissionService({ queue, completions, dispatcher, activeTurnId: () => undefined });
  const ports = probeIngress(api, sessions, messages, { turns, queue, abort: executor.abort });
  const session = createBunnyStoreSession({ store, worklines, coordinator, ...ports, enabled,
    readWorklines: api.readBunnyWorklines, textExecutor: executor, resolveModel: () => current.model });
  await session.enterMain(null);
  const available = projectNativeCatalog(descriptor.catalog ?? { providers: [] }).upserts.flatMap(row =>
    row.models.map(modelId => ({ providerId: row.providerId, modelId,
      name: descriptor.catalog.providers.find(p => p.providerId === row.providerId).name })));
  const probe = createProviderBroker({ modelBroker: createNativeProbeClient(models) });
  const key = 'preview.coordinator';
  async function selection(role) {
    const saved = role === 'task' ? await coordinator.taskModel() : api.readBunnySetting(store.db, key);
    try {
      const { providerId, modelId } = resolveBunnyModel(descriptor, saved);
      return { providerId, modelId };
    } catch { return null; }
  }
  let terminal;
  async function state() {
    const page = await session.history({ limit: 80 });
    return { preview: true, models: available, assistant: await selection('assistant'), task: await selection('task'),
      spaces: (await session.listSpaces()).map(({ id, name }) => ({ id, name })),
      messages: page.messages, active: current ? { id: current.id, partial: current.partial } : null, terminal };
  }
  async function mutate(path, body) {
    if (path === '/stop') {
      const turn = current;
      if (!turn?.receipt || body.id !== turn.id) throw Error();
      if (await turn.receipt.stop() !== 'accepted' && current === turn) throw Error();
      return {};
    }
    if (saving || current) throw Error();
    saving = true;
    try {
      if (path === '/test') {
        const { providerId, modelId } = resolveBunnyModel(descriptor, body);
        return await probe.testProvider(providerId, modelId);
      }
      if (path === '/space') {
        const { id } = await session.createSpace({ name: body.name, goal: body.goal ?? '' });
        return { id };
      }
      if (!['assistant','task'].includes(body.role)) throw Error();
      if (path === '/model') {
        const { providerId, modelId } = resolveBunnyModel(descriptor, body);
        if (body.role === 'task') await coordinator.setTaskModel({ providerId, modelId });
        else api.writeBunnySetting(store.db, key, { providerId, modelId });
        return {};
      }
      if (path !== '/send' || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 16000) throw Error();
      const model = resolveBunnyModel(descriptor, await selection(body.role));
      const run = { id: randomUUID(), partial: '', model };
      current = run;
      terminal = undefined;
      const finish = status => {
        if (current === run) { terminal = status; current = undefined; }
      };
      try {
        run.receipt = await session.submitText(body.spaceId ?? null, body.text.trim(), run.id);
        run.receipt.completion.then(result => finish(result.status), () => finish('unknown'));
      } catch { finish('unknown'); throw Error(); }
      return { id: run.id };
    } finally { saving = false; }
  }
  const transport = createBotFdTransport();
  const auth = Buffer.from('Bearer ' + descriptor.token);
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify(value));
    };
    try {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      if (req.headers.host !== '127.0.0.1:' + descriptor.port || req.headers.origin ||
          supplied.length !== auth.length || !timingSafeEqual(auth, supplied)) return reply(403, {});
      if (req.method === 'GET' && req.url === '/api/state') return reply(200, { preview: true });
      if (req.method === 'GET' && req.url === '/bunny/state') return reply(200, await state());
      if (req.method === 'GET' && req.url === '/bunny/progress') {
        return reply(200, { active: current ? { id: current.id, partial: current.partial } : null });
      }
      if (req.method !== 'POST' || !/^\/bunny\/(send|stop|model|space|test)$/.test(req.url) ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(404, {});
      const bytes = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) throw Error();
        bytes.push(chunk);
      }
      reply(200, await mutate(req.url.slice(6), JSON.parse(Buffer.concat(bytes).toString('utf8'))));
    } catch { reply(409, { error: 'preview_unavailable' }); }
  });
  await transport.listenServer(server);
  const pump = startBotFdIngress({ transport, next: connections.next, signal });
  onReady();
  return { done: pump.done, async close() {
    closed = true;
    connections.cancel();
    await pump.close().catch(() => {});
    transport.close();
    await executor.close();
    await dispatcher.close();
    completions.close();
    session.close();
    main.close();
    lease.finish(true);
    filesystem.close();
  } };
}
