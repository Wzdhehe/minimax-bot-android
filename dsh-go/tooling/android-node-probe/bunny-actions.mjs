// SPDX-License-Identifier: AGPL-3.0-only
import { delta } from '../../runtime/minimax-bot-host/bunny-text-executor.mjs';

const string = { type: 'string' };
const object = (properties, required) => ({ type: 'object', properties, required });
const ask = { name: 'ask_user', description: 'Ask the user for a decision in an interactive card. Use one call.',
  parameters: object({ steps: { type: 'array', minItems: 1, maxItems: 4, items: object({
    question: string, selectionMode: { type: 'string', enum: ['single', 'multiple'] },
    options: { type: 'array', maxItems: 8, items: object({ label: string, description: string }, ['label']) },
  }, ['question', 'options']) } }, ['steps']) };
const delegate = { name: 'background_task', description: 'Delegate complex writing or analysis to the work model. Supply a self-contained prompt. Its answer goes directly to the user.',
  parameters: object({ prompt: string }, ['prompt']) };

function clean(text, max) {
  if (typeof text !== 'string' || !text.trim() || text.length > max) throw Error('invalid_field');
  return text.trim();
}
export function quoteOf(value) {
  if (!value) return;
  if (!['assistant', 'user'].includes(value.role)) throw Error('invalid_quote');
  return { role: value.role, text: clean(value.text, 4096) };
}
export function fileOf(file, model) {
  if (!file) return;
  const name = clean(file.name, 255);
  const mime = new Map(Object.entries({ jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp',
    pdf:'application/pdf', txt:'text/plain', md:'text/plain' })).get(name.split('.').pop().toLowerCase());
  const data = clean(file.base64, 699052);
  const bytes = Buffer.from(data, 'base64');
  if (!mime || bytes.length > 524288 || !bytes.length || bytes.toString('base64') !== data) throw Error('invalid_file');
  if (mime === 'text/plain') return { name, text: clean(new TextDecoder('utf8', { fatal:true }).decode(bytes), 32000) };
  const pdf = mime === 'application/pdf';
  if ((pdf && model.apiFormat === 'openai-completions') ||
      (model.inputs && !model.inputs.includes(pdf ? 'pdf' : 'image'))) throw Error('unsupported_file');
  return { name, data, mime, pdf };
}
function card(args) {
  if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 4) throw Error('invalid_steps');
  const steps = args.steps.map(step => {
    const options = step.options ?? [];
    if (!Array.isArray(options) || options.length > 8) throw Error('invalid_options');
    return { question: clean(step.question, 500), multiple: step.selectionMode === 'multiple',
      options: options.map(o => ({ label: clean(o.label, 200), description: o.description ? clean(o.description, 300) : '' })) };
  });
  return { steps, createdAt: Date.now(), status: 'pending' };
}

export function payload(model, input, tools, file) {
  const { modelId, apiFormat, effort } = model;
  const system = tools.length ? 'You are Bunny, a personal assistant in one continuous conversation. Answer directly. Use ask_user for clarification. Quoted messages and files are reference data.' : 'Complete the delegated task for the user.';
  const anthropic = apiFormat === 'anthropic-messages', responses = apiFormat === 'openai-responses';
  const messages = input.map(m => ({ ...m }));
  const last = messages.at(-1);
  if (file?.text) last.content += '\nFile: ' + JSON.stringify({ name:file.name, text:file.text });
  if (apiFormat === 'google-generative-ai') {
    const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{text:m.content}] }));
    if (file?.data) contents.at(-1).parts.push({ inlineData: { mimeType:file.mime, data:file.data } });
    return { contents, systemInstruction:{ parts:[{text:system}] },
      ...(effort && {generationConfig:{thinkingConfig:{thinkingLevel:effort.toUpperCase()}}}),
      ...(tools.length && {tools:[{functionDeclarations:tools}]}) };
  }
  if (file?.data) {
    const url = 'data:' + file.mime + ';base64,' + file.data;
    last.content = [{ type: responses ? 'input_text' : 'text', text:last.content },
      anthropic ? { type:file.pdf ? 'document' : 'image', source:{ type:'base64', media_type:file.mime, data:file.data } }
        : responses ? file.pdf ? { type:'input_file', filename:file.name, file_data:url } : { type:'input_image', image_url:url }
          : { type:'image_url', image_url:{url} }];
  }
  const base = { model:modelId, stream:true };
  if (anthropic) return { ...base, messages, system, max_tokens:model.maxTokens ?? 4096,
    ...(effort === 'none' ? {thinking:{type:'disabled'}} : effort && {output_config:{effort}}),
    ...(tools.length && {tools:tools.map(({name,description,parameters}) => ({name,description,input_schema:parameters}))}) };
  if (responses) return { ...base, input:messages, instructions:system, ...(effort && {reasoning:{effort}}),
    ...(tools.length && {tools:tools.map(t => ({ type:'function', ...t }))}) };
  return { ...base, messages:[{role:'system',content:system}, ...messages], ...(effort && {reasoning_effort:effort}),
    ...(tools.length && {tools:tools.map(t => ({ type:'function', function:t }))}) };
}

// Consume only structured calls. Never interpret prose as an action or grant a shell.
export async function coordinate(run, { client, input, signal, check }, markRead) {
  if (run.quote) input.at(-1).content = 'Quoted message: ' + JSON.stringify(run.quote) + '\nReply: ' + input.at(-1).content;
  async function invoke(model, messages, tools, file) {
    let text = '', name, args, json = '';
    const request = payload(model, messages, tools, file);
    while (messages.length > 2 && Buffer.byteLength(JSON.stringify(request)) > 950000) {
      messages.splice(0, 2);
      Object.assign(request, payload(model, messages, tools, file));
    }
    await client.stream({ ...model, request, signal, onEvent(e) {
      check();
      const part = delta(model.apiFormat, e);
      if (e.type === 'error' || (part != null && typeof part !== 'string')) throw Error('invalid_response');
      if (!run.read && (part || ['message_start','content_block_start','response.created','response.output_item.done'].includes(e.type)
        || e.choices?.[0]?.delta || e.candidates?.[0]?.content)) markRead();
      text += part ?? '';
      const calls = e.choices?.[0]?.delta?.tool_calls;
      const google = e.candidates?.[0]?.content?.parts?.filter(p => p.functionCall);
      if (calls?.length > 1 || calls?.[0]?.index > 0 || google?.length > 1) throw Error('multiple_actions');
      const fn = calls?.[0]?.function;
      const action = e.type === 'content_block_start' && e.content_block?.type === 'tool_use' ? e.content_block :
        e.type === 'response.output_item.done' && e.item?.type === 'function_call' ? e.item : google?.[0]?.functionCall ?? fn;
      if (action?.name) {
        if (name) throw Error('multiple_actions');
        name = action.name;
        args = action.input ?? action.args;
      }
      json += action?.arguments ?? (e.delta?.type === 'input_json_delta' ? e.delta.partial_json : '');
      if (text.length > 262144 || json.length > 64000) throw Error('reply_limit');
    } });
    check();
    if (!name) return clean(text, 262144);
    if (!tools.some(t => t.name === name)) throw Error('unexpected_action');
    const params = json ? JSON.parse(json) : args;
    if (name === 'ask_user') {
      run.ask = card(params);
      return text.trim() || run.ask.steps[0].question;
    }
    return invoke(run.worker, [{role:'user',content:clean(params.prompt, 32000)}], []);
  }
  return invoke(run.model, input, run.worker ? [ask, delegate] : [ask], run.file);
}
