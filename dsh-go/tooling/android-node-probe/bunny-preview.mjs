// SPDX-License-Identifier: AGPL-3.0-only
// Separate debug application only. This development profile cannot open
// mbot's database and does not represent a signed-in MiniMax account.
import { coordinate, quoteOf, fileOf } from './bunny-actions.mjs';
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
  main.rawDb.exec('CREATE TABLE IF NOT EXISTS preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)');
  const read = main.rawDb.prepare('SELECT meta FROM preview_messages WHERE id=?');
  const write = main.rawDb.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)');
  const meta = id => JSON.parse(read.get(id)?.meta ?? '{}');
  const save = (id, value) => write.run(id, JSON.stringify(value));
  const executor = createBunnyTextExecutor({ binding: models, acceptance, messages, enabled,
    async coordinate(ctx) {
      const run = current;
      run.userId = ctx.userId;
      const record = () => save(ctx.userId, {read:run.read, quote:run.quote, file:run.file?.name});
      record();
      return coordinate(run, ctx, () => { run.read = true; record(); });
    },
    onReply(id) {
      if (current.ask) save(id, { ask:current.ask });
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
    row.models.map(modelId => {
      const settings = row.modelSettings?.find(s => s.modelId === modelId);
      const mini = /^MiniMax-(M3\.1-Flash|M4(-Highspeed)?|Internal-Model)$/i.test(modelId);
      return { providerId: row.providerId, modelId, apiFormat:row.apiFormat,
        inputs:settings?.modalities?.input, maxTokens:settings?.limit?.output,
        efforts:settings?.reasoning === false ? [] : settings?.effortOptions ?? (mini ? ['low','medium','high','xhigh','max'] : []),
        name: descriptor.catalog.providers.find(p => p.providerId === row.providerId).name };
    }));
  function resolve(saved) {
    const {providerId,modelId} = resolveBunnyModel(descriptor, saved);
    const model = available.find(m => m.providerId === providerId && m.modelId === modelId);
    return {...model, effort:model.efforts.includes(saved?.effort) ? saved.effort : undefined};
  }
  const probe = createProviderBroker({ modelBroker: createNativeProbeClient(models) });
  const key = 'preview.coordinator';
  async function selection(role) {
    const saved = role === 'task' ? await coordinator.taskModel() : api.readBunnySetting(store.db, key);
    try {
      return saved ? resolve(role === 'task' ? {...saved, effort:api.readBunnySetting(store.db, key+'.taskEffort')?.value} : saved) : null;
    } catch { return null; }
  }
  let terminal;
  async function history(before) {
    const {messages, nextCursor} = await session.history({ limit:30, before });
    return {messages:messages.map(m => ({...m, ...meta(m.id)})), nextCursor};
  }
  const active = () => current ? {id:current.id,read:current.read} : null;
  async function state() {
    return { preview:true, models:available, assistant:await selection('assistant'), task:await selection('task'),
      ...await history(), active:active(), terminal };
  }
  async function mutate(path, body) {
    if (path === '/history') return history(body.before);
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
      if (path === '/model') {
        const {providerId, modelId, effort} = resolve(body);
        if (body.effort && body.effort !== effort) throw Error();
        if (body.role === 'task') {
          await coordinator.setTaskModel({ providerId, modelId });
          api.writeBunnySetting(store.db, key+'.taskEffort', {value:effort ?? null});
        } else if (body.role === 'assistant') api.writeBunnySetting(store.db, key, { providerId, modelId, effort });
        else throw Error();
        return {};
      }
      const ask = body.askId && meta(body.askId).ask;
      if (body.askId && (!ask || ask.status === 'answered')) throw Error();
      if (path === '/skip') {
        if (!ask) throw Error();
        save(body.askId, {ask:{...ask,status:'skipped'}});
        return {};
      }
      if (path !== '/send' || body.role || body.spaceId || typeof body.text !== 'string' ||
          !body.text.trim() || body.text.length > 16000) throw Error();
      const model = await selection('assistant');
      if (!model) throw Error();
      const run = { id:randomUUID(), read:false, model, worker:await selection('task'),
        quote:quoteOf(body.quote), file:fileOf(body.file, model) };
      current = run;
      terminal = undefined;
      const finish = status => {
        if (current === run) { terminal = status; current = undefined; }
      };
      try {
        run.receipt = await session.submitText(null, body.text.trim(), run.id);
        if (ask) save(body.askId, {ask:{...ask,status:'answered'}});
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
        return reply(200, { active: active() });
      }
      if (req.method !== 'POST' || !/^\/bunny\/(send|stop|model|history|skip|test)$/.test(req.url) ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(404, {});
      const bytes = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 800000) throw Error();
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
