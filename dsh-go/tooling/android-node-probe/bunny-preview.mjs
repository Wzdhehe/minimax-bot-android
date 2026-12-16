// SPDX-License-Identifier: AGPL-3.0-only
// Separate debug application only. This development profile cannot open
// mbot's database and does not represent a signed-in MiniMax account.
import { coordinate, quoteOf, fileOf, permissionAnswerAllows } from './bunny-actions.mjs';
import { createDeliverableStore } from './bunny-files.mjs';
import { createAttachmentStore } from './bunny-attachments.mjs';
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
// Mirrors official packages/shared/src/thinking-effort.ts.
const EFFORT_RANKS = new Map(Object.entries({
  off: 1, none: 1, on: 2, minimal: 3, min: 3, low: 4, light: 4, medium: 5,
  med: 5, normal: 5, standard: 5, high: 6, xhigh: 7, 'x-high': 7, max: 8,
  maximum: 8, ultra: 9,
}));
function sortEfforts(values) {
  const options = [];
  if (!Array.isArray(values)) return options;
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (value && !options.includes(value)) options.push(value);
  }
  const slots = [], known = [];
  options.forEach((option, index) => {
    const rank = EFFORT_RANKS.get(option.toLowerCase());
    if (rank === undefined) return;
    slots.push(index);
    known.push({ option, rank, order: index });
  });
  if (known.length < 2) return options;
  known.sort((a, b) => a.rank - b.rank || a.order - b.order);
  const sorted = [...options];
  slots.forEach((slot, i) => { sorted[slot] = known[i].option; });
  return sorted;
}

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
  const files = createDeliverableStore({ db: main.rawDb });
  const attachments = createAttachmentStore({ db: main.rawDb });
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
  const ASK_TIMEOUT_MS = 60_000;
  const PERMISSIONS = ['default', 'auto', 'bypassPermissions'];
  const MAX_CONTEXT_WINDOW = 2_147_483_647;
  const meta = id => {
    const value = JSON.parse(read.get(id)?.meta ?? '{}');
    const ask = value.ask;
    if (ask && ask.status === 'pending' && typeof ask.createdAt === 'number' &&
        Date.now() >= ask.createdAt + ASK_TIMEOUT_MS) {
      value.ask = { ...ask, status: 'skipped', skippedAt: ask.createdAt + ASK_TIMEOUT_MS };
      write.run(id, JSON.stringify(value));
    }
    return value;
  };
  const save = (id, value) => write.run(id, JSON.stringify(value));
  const patch = (id, fields) => {
    const value = { ...meta(id) };
    for (const [key, item] of Object.entries(fields)) {
      if (item === undefined) delete value[key]; else value[key] = item;
    }
    save(id, value);
    return value;
  };
  const executor = createBunnyTextExecutor({ binding: models, acceptance, messages, enabled,
    async coordinate(ctx) {
      const run = current;
      run.userId = ctx.userId;
      const record = () => patch(ctx.userId, {
        read: run.read,
        quote: run.quote,
        file: run.file?.name,
        fileThumb: run.file?.thumb,
        fileMime: run.file?.mime,
        fileKind: run.file?.local ? 'local' : run.file?.kind,
        fileSize: run.file?.size,
        fileId: run.file?.assetId,
        filePath: run.file?.path,
      });
      record();
      return coordinate(run, { ...ctx, files: { store: files, attachments: { store: attachments, items: run.attachments ?? [] } } }, () => { run.read = true; record(); });
    },
    onReply(ids) {
      const id = Array.isArray(ids) ? ids.at(-1) : ids;
      if (!id || !current) return;
      const fields = {};
      if (current.ask) fields.ask = current.ask;
      // Always rewrite files, clearing it to undefined when this turn created
      // none, so an attachment card can never leak from an earlier turn.
      fields.files = current.fileIds?.length ? [...new Set(current.fileIds)] : undefined;
      patch(id, fields);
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
      const officialContext = /^MiniMax-M4(-Highspeed)?$/i.test(modelId) ? 400000 : (mini ? 512000 : undefined);
      const officialOutput = mini ? 128000 : undefined;
      return { providerId: row.providerId, modelId, apiFormat:row.apiFormat,
        inputs:settings?.modalities?.input, maxTokens:settings?.limit?.output ?? officialOutput,
        contextWindow:settings?.limit?.context ?? officialContext,
        efforts:settings?.reasoning === false ? [] : sortEfforts(settings?.effortOptions ?? (mini ? ['low','medium','high','xhigh','max'] : [])),
        name: descriptor.catalog.providers.find(p => p.providerId === row.providerId).name };
    }));
  function resolve(saved) {
    const {providerId,modelId} = resolveBunnyModel(descriptor, saved);
    const model = available.find(m => m.providerId === providerId && m.modelId === modelId);
    const override = Number.isSafeInteger(saved?.contextWindow) && saved.contextWindow > 0 && saved.contextWindow <= MAX_CONTEXT_WINDOW
      ? saved.contextWindow : undefined;
    return {...model, effort:model.efforts.includes(saved?.effort) ? saved.effort : undefined,
      contextWindow:override ?? model.contextWindow};
  }
  const probe = createProviderBroker({ modelBroker: createNativeProbeClient(models) });
  const key = 'preview.coordinator';
  async function selection(role) {
    const saved = role === 'task' ? await coordinator.taskModel() : api.readBunnySetting(store.db, key);
    try {
      return saved ? resolve(role === 'task' ? {...saved,
        effort:api.readBunnySetting(store.db, key+'.taskEffort')?.value,
        contextWindow:api.readBunnySetting(store.db, key+'.taskContextWindow')?.value} : saved) : null;
    } catch { return null; }
  }
  let terminal;
  const hydrate = m => {
    const value = { ...m, ...meta(m.id) };
    if (value.files) {
      const resolved = files.filesMeta(value.files);
      if (resolved.length) value.files = resolved; else delete value.files;
    }
    return value;
  };
  async function history(before) {
    const {messages, nextCursor} = await session.history({ limit:30, before });
    return {messages: messages.map(hydrate), nextCursor};
  }
  const active = () => current ? {id:current.id,read:current.read} : null;
  const permission = () => {
    const saved = api.readBunnySetting(store.db, 'preview.permission')?.value;
    return PERMISSIONS.includes(saved) ? saved : 'default';
  };
  async function state() {
    return { preview:true, models:available, assistant:await selection('assistant'), task:await selection('task'),
      permission: permission(), ...await history(), active:active(), terminal };
  }
  async function mutate(path, body) {
    if (path === '/history') return history(body.before);
    if (path === '/files') return files.handle(body);
    if (path === '/permission') {
      if (!PERMISSIONS.includes(body?.mode)) throw Error();
      api.writeBunnySetting(store.db, 'preview.permission', { value: body.mode });
      return { mode: body.mode };
    }
    if (path === '/stop') {
      const turn = current;
      if (!turn?.receipt || body.id !== turn.id) throw Error();
      if (await turn.receipt.stop() !== 'accepted' && current === turn) throw Error();
      return {};
    }
    if (path === '/attachment') {
      if (body?.op === 'begin') return attachments.begin(body);
      if (body?.op === 'chunk') return attachments.chunk(body);
      if (body?.op === 'finish') return attachments.finish(body);
      if (body?.op === 'cancel') return attachments.cancel(body);
      throw Error();
    }
    if (saving || current) throw Error();
    saving = true;
    try {
      if (path === '/test') {
        const { providerId, modelId } = resolveBunnyModel(descriptor, body);
        return await probe.testProvider(providerId, modelId);
      }
      if (path === '/model') {
        const rawContext = body.contextWindow;
        if (rawContext !== undefined && rawContext !== null &&
            (!Number.isSafeInteger(rawContext) || rawContext <= 0 || rawContext > MAX_CONTEXT_WINDOW)) throw Error();
        const contextWindow = Number.isSafeInteger(rawContext) ? rawContext : undefined;
        const {providerId, modelId, effort} = resolve({...body, contextWindow});
        if (body.effort && body.effort !== effort) throw Error();
        if (body.role === 'task') {
          await coordinator.setTaskModel({ providerId, modelId });
          api.writeBunnySetting(store.db, key+'.taskEffort', {value:effort ?? null});
          api.writeBunnySetting(store.db, key+'.taskContextWindow', {value:contextWindow ?? null});
        } else if (body.role === 'assistant') api.writeBunnySetting(store.db, key, {
          providerId, modelId, effort, ...(contextWindow !== undefined && {contextWindow}) });
        else throw Error();
        return {};
      }
      const ask = body.askId ? meta(body.askId).ask : undefined;
      if (body.askId && !ask) throw Error();
      if (path === '/skip') {
        if (!ask || ask.status === 'answered') throw Error();
        if (ask.status !== 'skipped') patch(body.askId, {ask:{...ask,status:'skipped',skippedAt:ask.skippedAt ?? Date.now()}});
        return {};
      }
      if (path !== '/send' || body.role || body.spaceId || typeof body.text !== 'string' ||
          !body.text.trim() || body.text.length > 16000) throw Error();
      if (ask && ask.status === 'answered') throw Error();
      const model = await selection('assistant');
      if (!model) throw Error();
      let fileInput = body.file;
      const runAttachments = [];
      if (fileInput && typeof fileInput === 'object' && typeof fileInput.attachmentId === 'string') {
        const asset = attachments.get(fileInput.attachmentId);
        if (!asset) throw Error();
        if (fileInput.name !== undefined && fileInput.name !== asset.name) throw Error();
        fileInput = { name: asset.name, mime: asset.mime, local: true, size: asset.size,
          assetId: asset.id, path: asset.path };
        runAttachments.push(asset);
      }
      const pendingPermission = ask?.permission && typeof ask.permission === 'object' ? ask.permission : undefined;
      const run = { id:randomUUID(), read:false, model, worker:await selection('task'),
        quote:quoteOf(body.quote), file:fileOf(fileInput, model), attachments: runAttachments,
        permissionMode: permission(),
        permission: pendingPermission && typeof pendingPermission.action === 'string' ? {
          action: pendingPermission.action,
          params: pendingPermission.params && typeof pendingPermission.params === 'object' ? pendingPermission.params : {},
          allow: permissionAnswerAllows(body.text),
        } : undefined };
      current = run;
      terminal = undefined;
      const finish = status => {
        if (current === run) { terminal = status; current = undefined; }
        if (run.userId) patch(run.userId, { turn: status });
      };
      try {
        run.receipt = await session.submitText(null, body.text.trim(), run.id);
        if (ask) patch(body.askId, {ask:{...ask,status:'answered',answeredAt:Date.now(),answer:body.text.trim()}});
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
      if (req.method !== 'POST' || !/^\/bunny\/(send|stop|model|history|skip|test|permission|files|attachment)$/.test(req.url) ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(404, {});
      const bytes = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 20_000_000) throw Error();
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
