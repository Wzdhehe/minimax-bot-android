// SPDX-License-Identifier: AGPL-3.0-only
// Structured assistant actions for the preview runtime. The model can ask the
// user a question, delegate a self-contained task to the work model, and
// create or organize text deliverables. It never gets a shell or raw file
// system access; every action is validated here.

const string = { type: 'string' };
const object = (properties, required) => ({ type: 'object', properties, required });
const ask = { name: 'ask_user', description: 'Ask the user for a decision in an interactive card. Use one call.',
  parameters: object({ steps: { type: 'array', minItems: 1, maxItems: 4, items: object({
    question: string, selectionMode: { type: 'string', enum: ['single', 'multiple'] },
    options: { type: 'array', maxItems: 8, items: object({ label: string, description: string }, ['label']) },
  }, ['question', 'options']) } }, ['steps']) };
const delegate = { name: 'background_task', description: 'Delegate complex writing or analysis to the work model. Supply a self-contained prompt. Its answer goes directly to the user.',
  parameters: object({ prompt: string }, ['prompt']) };
const deliver = { name: 'deliver_file', description: 'Save a text file deliverable in the user deliverables library and attach it to this turn. Use it for any file the user asked you to produce (for example .txt, .md, .csv, source code). Supply the complete final content. Re-using the same name in the same folder replaces that file.',
  parameters: object({ name: string, content: string, folder: { type: 'string' } }, ['name', 'content']) };
const listDeliverables = { name: 'list_deliverables', description: 'List delivered files and folders. Optional query matches file names and text content.',
  parameters: object({ query: { type: 'string' } }, []) };
const renameDeliverable = { name: 'rename_deliverable', description: 'Rename a delivered file by its id.',
  parameters: object({ id: string, newName: string }, ['id', 'newName']) };
const moveDeliverable = { name: 'move_deliverable', description: 'Move a delivered file to a folder path (empty string is the root). Missing folders are created.',
  parameters: object({ id: string, folder: string }, ['id', 'folder']) };
const renameFolder = { name: 'rename_folder', description: 'Rename a deliverables folder by its path.',
  parameters: object({ folder: string, newName: string }, ['folder', 'newName']) };
const moveFolder = { name: 'move_folder', description: 'Move a deliverables folder under a parent path (empty string is the root).',
  parameters: object({ folder: string, parent: string }, ['folder', 'parent']) };

const MAX_REQUEST_BYTES = 16_000_000;
const MAX_SEGMENT_TEXT = 262144;
const MAX_ACTION_ARGS = 64000;
const MAX_TOOL_STEPS = 6;
const MAX_IMAGES = 10 * 1024 * 1024;
const MAX_VIDEOS = 50 * 1024 * 1024;
const MAX_DOC = 10 * 1024 * 1024;
const FILE_EXT = new Map(Object.entries({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/plain',
}));

function clean(text, max) {
  if (typeof text !== 'string' || !text.trim() || text.length > max) throw Error('invalid_field');
  return text.trim();
}
export function quoteOf(value) {
  if (!value) return;
  if (!['assistant', 'user'].includes(value.role)) throw Error('invalid_quote');
  return { role: value.role, text: clean(value.text, 16000) };
}

export function fileOf(file, model) {
  if (!file) return;
  const name = clean(file.name, 255);
  const ext = name.split('.').pop().toLowerCase();
  const mime = FILE_EXT.get(ext);
  if (!mime) throw Error('invalid_file');
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'pdf' : 'text';
  if (kind === 'text') {
    const data = clean(file.base64, 699052);
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length || bytes.toString('base64') !== data) throw Error('invalid_file');
    let text;
    try { text = new TextDecoder('utf8', { fatal: true }).decode(bytes); } catch { throw Error('invalid_file'); }
    return { name, text: clean(text, 32000) };
  }
  if (kind === 'pdf' && model.apiFormat === 'openai-completions') throw Error('unsupported_file');
  if (model.inputs && !model.inputs.includes(kind)) throw Error('unsupported_file');
  if (typeof file.ref === 'string') {
    if (!/^mm_file:\/\/[A-Za-z0-9._-]{1,128}$/.test(file.ref) || kind === 'pdf' || model.apiFormat !== 'anthropic-messages') {
      throw Error('unsupported_file');
    }
    return { name, ref: file.ref, mime, kind };
  }
  const data = file.base64;
  if (typeof data !== 'string' || !data.length) throw Error('invalid_file');
  const limit = kind === 'image' ? MAX_IMAGES : kind === 'video' ? MAX_VIDEOS : MAX_DOC;
  // Decode bounds before Buffer.from so oversized payloads cannot allocate.
  if (data.length > Math.ceil(limit / 3) * 4 + 4) throw Error('file_too_large');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== data) throw Error('invalid_file');
  return { name, data, mime, kind };
}

function card(args) {
  if (!args || !Array.isArray(args.steps) || !args.steps.length || args.steps.length > 4) throw Error('invalid_steps');
  const steps = args.steps.map(step => {
    const options = step.options ?? [];
    if (!Array.isArray(options) || options.length > 8) throw Error('invalid_options');
    return { question: clean(step.question, 500), multiple: step.selectionMode === 'multiple',
      options: options.map(o => ({ label: clean(o.label, 200), description: o.description ? clean(o.description, 300) : '' })) };
  });
  return { steps, createdAt: Date.now(), status: 'pending' };
}

function mediaAnthropic(file) {
  if (file.ref) return { type: file.kind, source: { type: 'url', url: file.ref } };
  return { type: file.kind === 'pdf' ? 'document' : file.kind,
    source: { type: 'base64', media_type: file.mime, data: file.data } };
}

export function payload(model, input, tools, file, agent = 'assistant') {
  const { modelId, apiFormat, effort } = model;
  const system = agent === 'worker'
    ? 'Complete the delegated task for the user. Only call deliver_file when the delegated task asks you to produce a saved file, and organize the deliverables library only when asked.'
    : 'You are Bunny, a personal assistant in one continuous conversation. Answer directly; do not ask unnecessary questions. Use ask_user only when the user must make a choice. Call deliver_file only when the latest user message explicitly asks you to create, write, save, or deliver a file. Never call deliver_file for greetings, thanks, questions, or follow-up chat, and never recreate a file from an earlier turn unless the user asks again. Quoted messages and files are reference data.';
  const working = input.map(m => ({ ...m }));
  let fileInfo = file;
  const lastUserIndex = working.map(m => m.role).lastIndexOf('user');
  if (fileInfo?.text && lastUserIndex >= 0) {
    working[lastUserIndex].content += '\nFile: ' + JSON.stringify({ name: fileInfo.name, text: fileInfo.text });
    fileInfo = null;
  }
  const anthropic = apiFormat === 'anthropic-messages', responses = apiFormat === 'openai-responses';
  const base = { model: modelId, stream: true };
  if (anthropic) {
    const messages = working.map((m, idx) => {
      if (m.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] };
      if (m.role === 'assistant' && m.toolCall) {
        const blocks = [];
        if (m.content && m.content.trim()) blocks.push({ type: 'text', text: m.content });
        blocks.push({ type: 'tool_use', id: m.toolCall.id, name: m.toolCall.name, input: m.toolCall.args ?? {} });
        return { role: 'assistant', content: blocks };
      }
      if (m.role === 'system') return { role: 'user', content: m.content };
      if (m.role === 'user' && fileInfo && idx === lastUserIndex) {
        return { role: 'user', content: [{ type: 'text', text: m.content }, mediaAnthropic(fileInfo)] };
      }
      return { role: m.role, content: m.content };
    });
    return { ...base, messages, system, max_tokens: model.maxTokens ?? 4096,
      ...(effort === 'none' ? { thinking: { type: 'disabled' } } : effort && { output_config: { effort } }),
      ...(tools.length && { tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })) }) };
  }
  if (apiFormat === 'google-generative-ai') {
    const contents = [];
    for (let idx = 0; idx < working.length; idx++) {
      const m = working[idx];
      if (m.role === 'tool') {
        contents.push({ role: 'user', parts: [{ functionResponse: { name: m.name, response: { result: m.content } } }] });
      } else if (m.role === 'assistant' && m.toolCall) {
        const parts = [];
        if (m.content && m.content.trim()) parts.push({ text: m.content });
        parts.push({ functionCall: { name: m.toolCall.name, args: m.toolCall.args ?? {} } });
        contents.push({ role: 'model', parts });
      } else if (m.role !== 'system') {
        const parts = [{ text: m.content }];
        if (fileInfo && idx === lastUserIndex) parts.push({ inlineData: { mimeType: fileInfo.mime, data: fileInfo.data } });
        contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
      }
    }
    return { contents, systemInstruction: { parts: [{ text: system }] },
      ...(effort && { generationConfig: { thinkingConfig: { thinkingLevel: effort.toUpperCase() } } }),
      ...(tools.length && { tools: [{ functionDeclarations: tools }] }) };
  }
  if (responses) {
    const items = [];
    for (let idx = 0; idx < working.length; idx++) {
      const m = working[idx];
      if (m.role === 'tool') { items.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content }); continue; }
      if (m.role === 'assistant' && m.toolCall) {
        if (m.content && m.content.trim()) items.push({ role: 'assistant', content: m.content });
        items.push({ type: 'function_call', call_id: m.toolCall.id, name: m.toolCall.name, arguments: JSON.stringify(m.toolCall.args ?? {}) });
        continue;
      }
      if (m.role === 'user' && fileInfo && idx === lastUserIndex) {
        const url = 'data:' + fileInfo.mime + ';base64,' + fileInfo.data;
        const media = fileInfo.kind === 'pdf' ? { type: 'input_file', filename: fileInfo.name, file_data: url }
          : fileInfo.kind === 'video' ? { type: 'input_video', video_url: url } : { type: 'input_image', image_url: url };
        items.push({ role: 'user', content: [{ type: 'input_text', text: m.content }, media] });
        continue;
      }
      items.push({ role: m.role, content: m.content });
    }
    return { ...base, input: items, instructions: system, ...(effort && { reasoning: { effort } }),
      ...(tools.length && { tools: tools.map(t => ({ type: 'function', ...t })) }) };
  }
  const messages = working.map((m, idx) => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    if (m.role === 'assistant' && m.toolCall) {
      return { role: 'assistant', content: m.content && m.content.trim() ? m.content : null,
        tool_calls: [{ id: m.toolCall.id, type: 'function', function: { name: m.toolCall.name, arguments: JSON.stringify(m.toolCall.args ?? {}) } }] };
    }
    if (m.role === 'user' && fileInfo && idx === lastUserIndex) {
      const url = 'data:' + fileInfo.mime + ';base64,' + fileInfo.data;
      const part = fileInfo.kind === 'video' ? { type: 'video_url', video_url: { url } } : { type: 'image_url', image_url: { url } };
      return { role: 'user', content: [{ type: 'text', text: m.content }, part] };
    }
    return { role: m.role, content: m.content };
  });
  return { ...base, messages: [{ role: 'system', content: system }, ...messages], ...(effort && { reasoning_effort: effort }),
    ...(tools.length && { tools: tools.map(t => ({ type: 'function', function: t })) }) };
}

function fitRequest(model, messages, tools, file, agent) {
  let request = payload(model, messages, tools, file, agent);
  let size = Buffer.byteLength(JSON.stringify(request));
  while (size > MAX_REQUEST_BYTES && messages.filter(m => m.role === 'user').length > 1) {
    const first = messages.findIndex(m => m.role === 'user');
    const next = messages.findIndex((m, i) => i > first && m.role === 'user');
    if (next <= first) break;
    messages.splice(0, next);
    request = payload(model, messages, tools, file, agent);
    size = Buffer.byteLength(JSON.stringify(request));
  }
  if (size > MAX_REQUEST_BYTES) throw Error('request_too_large');
  return request;
}

function executeDeliverable(name, params, files, createdIds) {
  if (name === 'list_deliverables') {
    if (!files?.store) return JSON.stringify({ ok: false, error: 'deliverables_unavailable' });
    try {
      const result = files.store.list({ query: typeof params.query === 'string' ? params.query : undefined });
      return JSON.stringify({ ok: true, folders: result.folders.map(f => f.path),
        files: result.files.slice(0, 40).map(f => ({ id: f.id, name: f.name, folder: f.folder, size: f.size, updatedAt: f.updatedAt, type: f.type })) });
    } catch (error) { return JSON.stringify({ ok: false, error: String(error?.message || 'invalid_request') }); }
  }
  if (!files?.store) return JSON.stringify({ ok: false, error: 'deliverables_unavailable' });
  try {
    if (name === 'deliver_file') {
      const row = files.store.deliver({ name: params.name, content: params.content, folder: params.folder ?? '', source: 'agent' });
      createdIds.push(row.id);
      return JSON.stringify({ ok: true, id: row.id, name: row.name, folder: row.folder, size: row.size });
    }
    if (name === 'rename_deliverable') {
      const row = files.store.renameFile({ id: params.id, name: params.newName });
      return JSON.stringify({ ok: true, id: row.id, name: row.name, folder: row.folder });
    }
    if (name === 'move_deliverable') {
      const row = files.store.moveFile({ id: params.id, folder: params.folder ?? '' });
      return JSON.stringify({ ok: true, id: row.id, name: row.name, folder: row.folder });
    }
    if (name === 'rename_folder') {
      const row = files.store.renameFolder({ path: params.folder, name: params.newName });
      return JSON.stringify({ ok: true, path: row.path });
    }
    if (name === 'move_folder') {
      const row = files.store.moveFolder({ path: params.folder, parent: params.parent ?? '' });
      return JSON.stringify({ ok: true, path: row.path });
    }
  } catch (error) { return JSON.stringify({ ok: false, error: String(error?.message || 'invalid_request') }); }
  throw Error('unexpected_action');
}

// Consume only structured calls. Never interpret prose as an action or grant a
// shell. Visible text blocks are returned in order as separate bubbles;
// thinking/reasoning and tool-call frames are never included.
const GREETING_ONLY = /^(?:hi|hello|hey|yo|hiya|hello there|good (?:morning|afternoon|evening)|thanks|thank you|thx|ok|okay|你好|您好|嗨|哈喽|早上好|下午好|晚上好|谢谢|好的|嗯|在吗)[\s!！。,，?？~～]*$/i;

export function isGreetingOnly(text) {
  return typeof text === 'string' && GREETING_ONLY.test(text.trim());
}

export async function coordinate(run, { client, input, signal, check, files }, markRead) {
  const latestUserText = typeof input.at(-1)?.content === 'string' ? input.at(-1).content : '';
  if (run.quote) input.at(-1).content = 'Quoted message: ' + JSON.stringify(run.quote) + '\nReply: ' + input.at(-1).content;
  const segments = [];
  const createdFiles = [];
  run.fileIds = createdFiles;
  let callSeq = 0;
  const nextCallId = () => 'call_' + (++callSeq);

  async function streamOnce(model, messages, tools, file, agent) {
    let current = null;
    const blocks = [];
    const flush = () => {
      if (current !== null) {
        const text = current.trim();
        if (text) blocks.push(text);
        current = null;
      }
    };
    const append = value => {
      if (typeof value !== 'string' || !value) return;
      if (current === null) current = '';
      current += value;
    };
    let action = null, json = '', directArgs;
    const request = fitRequest(model, messages, tools, file, agent);
    await client.stream({ ...model, request, signal, onEvent(e) {
      check();
      if (!e || e.error || e.type === 'error' || e.type === 'response.failed' || e.type === 'response.incomplete') {
        throw Error('bunny_model_failed');
      }
      if (!run.read) markRead();
      if (model.apiFormat === 'anthropic-messages') {
        if (e.type === 'content_block_start') {
          const block = e.content_block;
          if (block?.type === 'text') { flush(); current = typeof block.text === 'string' ? block.text : ''; }
          else if (block?.type === 'tool_use') {
            flush();
            if (action) throw Error('multiple_actions');
            action = { id: typeof block.id === 'string' && block.id ? block.id : nextCallId(), name: block.name, input: block.input };
          }
        } else if (e.type === 'content_block_delta') {
          if (e.delta?.type === 'text_delta') append(e.delta.text);
          else if (e.delta?.type === 'input_json_delta') json += typeof e.delta.partial_json === 'string' ? e.delta.partial_json : '';
        } else if (e.type === 'content_block_stop') flush();
      } else if (model.apiFormat === 'openai-completions') {
        const deltaValue = e.choices?.[0]?.delta;
        if (typeof deltaValue?.content === 'string') append(deltaValue.content);
        const calls = deltaValue?.tool_calls;
        if (Array.isArray(calls) && calls.length) {
          if (calls.length > 1 || calls[0]?.index > 0) throw Error('multiple_actions');
          const call = calls[0];
          flush();
          if (call.function?.name) {
            if (action) throw Error('multiple_actions');
            action = { id: typeof call.id === 'string' && call.id ? call.id : nextCallId(), name: call.function.name };
          }
          if (typeof call.function?.arguments === 'string') json += call.function.arguments;
        }
      } else if (model.apiFormat === 'openai-responses') {
        if (e.type === 'response.output_text.delta') append(e.delta);
        else if (e.type === 'response.output_item.done' && e.item?.type === 'function_call') {
          flush();
          if (action) throw Error('multiple_actions');
          action = { id: e.item.call_id || e.item.id || nextCallId(), name: e.item.name };
          json = typeof e.item.arguments === 'string' ? e.item.arguments : '';
        }
      } else if (model.apiFormat === 'google-generative-ai') {
        const parts = e.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) for (const part of parts) {
          if (part?.thought) continue;
          if (typeof part?.text === 'string') append(part.text);
          if (part?.functionCall) {
            if (action) throw Error('multiple_actions');
            flush();
            action = { id: nextCallId(), name: part.functionCall.name };
            directArgs = part.functionCall.args ?? {};
          }
        }
      }
      if (json.length > MAX_ACTION_ARGS) throw Error('reply_limit');
    } });
    flush();
    if (blocks.reduce((sum, text) => sum + text.length, 0) > MAX_SEGMENT_TEXT) throw Error('reply_limit');
    if (!blocks.length && !action) throw Error('bunny_empty_reply');
    if (action) {
      let params;
      if (directArgs !== undefined) params = directArgs;
      else if (json.trim()) { try { params = JSON.parse(json); } catch { throw Error('invalid_action'); } }
      else params = action.input ?? {};
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('invalid_action');
      action.params = params;
    }
    return { segments: blocks, action };
  }

  async function work(model, messages, tools, file, agent, depth) {
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      check();
      const { segments: stepSegments, action } = await streamOnce(model, messages, tools, file, agent);
      segments.push(...stepSegments);
      if (!action) return;
      if (!tools.some(t => t.name === action.name)) throw Error('unexpected_action');
      if (action.name === 'ask_user') {
        run.ask = card(action.params);
        if (!stepSegments.length) segments.push(run.ask.steps[0].question);
        return;
      }
      if (action.name === 'background_task') {
        if (!run.worker || depth > 0) throw Error('unexpected_action');
        const prompt = clean(action.params.prompt, 32000);
        await work(run.worker, [{ role: 'user', content: prompt }], workerTools, null, 'worker', depth + 1);
        return;
      }
      const result = executeDeliverable(action.name, action.params, files, createdFiles);
      messages.push({ role: 'assistant', content: stepSegments.join('\n'), toolCall: { id: action.id, name: action.name, args: action.params } });
      messages.push({ role: 'tool', toolCallId: action.id, name: action.name, content: result });
    }
    throw Error('tool_loop_limit');
  }

  const workerTools = [deliver, listDeliverables, renameDeliverable, moveDeliverable, renameFolder, moveFolder];
  // A plain greeting or acknowledgement never needs file tools. Omitting them
  // prevents a model from replaying an earlier deliver_file turn on "hello".
  const allowDeliverables = !isGreetingOnly(latestUserText);
  const assistantTools = [ask, ...(run.worker ? [delegate] : []), ...(allowDeliverables ? workerTools : [])];
  await work(run.model, input, assistantTools, run.file, 'assistant', 0);
  return segments;
}
