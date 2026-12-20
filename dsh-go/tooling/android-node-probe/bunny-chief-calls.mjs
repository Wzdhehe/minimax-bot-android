// SPDX-License-Identifier: AGPL-3.0-only
// Report turns expose only pre-authorized recovery choices. No arbitrary
// prompt, path, tool name, approval token, model or project can be supplied.
export function wakeCalls(format, rows) {
  const tools = [];
  for (const name of ['assignment_send', 'assignment_create']) {
    const ids = rows.filter((r) => r.recoveryTool === name).map((r) => r.id);
    if (ids.length)
      tools.push({
        name,
        description:
          name === 'assignment_send'
            ? 'Resume the offered original task after a transient error.'
            : 'Start an offered replacement for a context failure with the same requirements.',
        parameters: {
          type: 'object',
          properties: { sessionId: { type: 'string', enum: ids } },
          required: ['sessionId'],
          additionalProperties: false,
        },
      });
  }
  if (!tools.length) return null;
  const slots = new Map();
  let current = 0;
  function begin(index, name, args) {
    if (slots.has(index) || slots.size >= rows.length) throw Error('invalid_wake_call');
    slots.set(index, { name, args, raw: '' });
  }
  function add(index, part) {
    const call = slots.get(index);
    if (!call || typeof part !== 'string' || call.raw.length + part.length > 1024)
      throw Error('invalid_wake_call');
    call.raw += part;
  }
  return {
    tools,
    accept(e) {
      if (format === 'anthropic-messages') {
        if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
          current = e.index ?? slots.size;
          begin(current, e.content_block.name, e.content_block.input);
        } else if (e.type === 'content_block_delta' && e.delta?.type === 'input_json_delta')
          add(e.index ?? current, e.delta.partial_json);
      } else if (format === 'openai-completions') {
        for (const c of e.choices?.[0]?.delta?.tool_calls ?? []) {
          const i = c.index ?? 0;
          if (!slots.has(i)) begin(i, c.function?.name);
          else if (c.function?.name && c.function.name !== slots.get(i).name) throw Error('invalid_wake_call');
          add(i, c.function?.arguments ?? '');
        }
      } else if (
        format === 'openai-responses' &&
        e.type === 'response.output_item.done' &&
        e.item?.type === 'function_call'
      ) {
        begin(slots.size, e.item.name);
        add(slots.size - 1, e.item.arguments);
      } else if (format === 'google-generative-ai') {
        for (const part of e.candidates?.[0]?.content?.parts ?? []) {
          if (part.functionCall && !part.thought)
            begin(slots.size, part.functionCall.name, part.functionCall.args);
        }
      }
    },
    finish(summary) {
      if (!slots.size) return summary;
      const calls = [];
      for (const { name, args, raw } of slots.values()) {
        const params = raw ? JSON.parse(raw) : args;
        if (
          (raw && args && Object.keys(args).length) ||
          !params ||
          Object.keys(params).join() !== 'sessionId' ||
          !rows.some((r) => r.recoveryTool === name && r.id === params.sessionId)
        )
          throw Error('invalid_wake_call');
        calls.push({ name, sessionId: params.sessionId });
      }
      return JSON.stringify({ calls, summary });
    },
  };
}
