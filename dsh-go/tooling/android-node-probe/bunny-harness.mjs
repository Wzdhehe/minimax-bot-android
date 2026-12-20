// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// Persist receipts, never prompts, tool arguments, results, images or permissions.
// The scheduler still owns admission. There is no replay on process start.
const nameOf = (s) => (typeof s === 'string' && /^[a-z_]{1,48}$/.test(s) ? s : 'tool');
const guarded = new Set([
  'write',
  'edit',
  'deliver_file',
  'edit_deliverable',
  'rename_deliverable',
  'move_deliverable',
  'delete_deliverable',
  'delete_folder',
  'move_folder',
  'rename_folder',
]);
const signature = (name, args) => {
  if (
    !guarded.has(name) &&
    !(name === 'run_code' && typeof args?.script === 'string' && args.script.includes('writeOutput'))
  )
    return null;
  const keys = Object.keys(args ?? {}).sort();
  return createHash('sha256')
    .update(JSON.stringify(keys.map((k) => [k, args[k]])))
    .digest('hex');
};
export function taskCheckpoints(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_task_receipts(
    session TEXT PRIMARY KEY, updated INTEGER NOT NULL, receipts TEXT NOT NULL)`);
  const read = db.prepare('SELECT receipts FROM bunny_task_receipts WHERE session=? AND updated>?');
  const write = db.prepare('INSERT OR REPLACE INTO bunny_task_receipts VALUES(?,?,?)');
  const clear = db.prepare('DELETE FROM bunny_task_receipts WHERE session=?');
  const ttl = 7 * 86400000;
  db.prepare('DELETE FROM bunny_task_receipts WHERE updated<=?').run(now() - ttl);
  return (session) => {
    if (typeof session !== 'string' || !session) throw Error('invalid_request');
    const past = JSON.parse(read.get(session, now() - ttl)?.receipts ?? '[]');
    if (!Array.isArray(past)) throw Error('invalid_task_receipts');
    const history = past.slice(-24);
    const prior = history.map(({ tool, status, files }) => ({
      tool: nameOf(tool),
      status: nameOf(status),
      files: Array.isArray(files)
        ? files.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)).slice(-8)
        : [],
    }));
    const save = () => write.run(session, now(), JSON.stringify(history));
    return {
      hint: history.length
        ? 'Previous incomplete task execution. Receipts are evidence only. Check current files and unresolved effects first. Never replay a pending or completed operation automatically. Respect the latest user instruction. ' +
          JSON.stringify(prior)
        : '',
      conflict(name, args) {
        const digest = signature(name, args);
        return Boolean(
          digest &&
          past.some(
            (r) => r.tool === name && r.digest === digest && ['completed', 'unconfirmed'].includes(r.status),
          ),
        );
      },
      event(e) {
        if (e.phase === 'started') {
          if (history.length >= 24) history.shift();
          history.push({ tool: nameOf(e.name), status: 'unconfirmed', digest: signature(e.name, e.args) });
        } else if (e.phase === 'finished') {
          const last = history.at(-1);
          if (!last || last.tool !== nameOf(e.name)) return;
          last.status = ['completed', 'failed', 'awaiting_approval', 'awaiting_user', 'denied'].includes(
            e.status,
          )
            ? e.status
            : 'unconfirmed';
        } else return;
        save();
      },
      artifacts(ids) {
        const last = history.at(-1);
        if (last && ids.length) {
          last.files = ids
            .filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id))
            .slice(-8);
          save();
        }
      },
      finish() {
        clear.run(session);
      },
    };
  };
}

// An unchanged observation is not progress. Ignore transport call IDs and
// volatile script measurements, but keep the result, errors and file versions.
function fingerprint(messages) {
  const hash = createHash('sha256');
  for (const m of messages) {
    if (m.toolCall) hash.update(JSON.stringify([m.toolCall.name, m.toolCall.args]));
    if (m.role !== 'tool') continue;
    let body = m.content;
    try {
      const value = JSON.parse(body);
      if (value?.runtime === 'javascript') {
        delete value.runId;
        delete value.usage;
        body = JSON.stringify(value);
      }
    } catch {}
    hash.update(String(body));
  }
  return hash.digest('hex');
}

export function executionWindow(role, now = Date.now) {
  const started = now(),
    child = role === 'child',
    duration = (child ? 5 : 15) * 60000;
  const recent = [];
  let previous,
    hint = '',
    level = 0;
  return {
    get hint() {
      return this.final ? 'Stop using tools. Summarize evidence and unresolved items now.' : hint;
    },
    before(messages) {
      hint = '';
      const elapsed = now() - started;
      if (elapsed >= duration) return 'time';
      const next = [0.5, 0.75, 0.9].filter((f) => elapsed >= f * duration).length;
      if (next > level) {
        level = next;
        hint =
          'About ' +
          Math.ceil((duration - elapsed) / 1000) +
          ' seconds left. Prioritize verification and report remaining work.';
      }
      if (previous !== undefined && previous < messages.length) {
        recent.push(fingerprint(messages.slice(previous)));
        if (recent.length > 12) recent.shift();
        for (let width = 1; width <= 4; width++) {
          if (recent.length < 3 * width) break;
          const tail = recent.slice(-3 * width);
          if (tail.every((v, i) => v === tail[i % width])) return 'stalled';
        }
      }
      previous = messages.length;
      return null;
    },
  };
}

// Drop complete assistant/tool pairs only, after the newest user input.
// Never compact the source instruction, pending calls, or the latest evidence.
export function compactSteps(messages) {
  const start = messages.findLastIndex((m) => m.role === 'user') + 1;
  const pairs = [];
  for (let i = start; i + 1 < messages.length; i += 2) {
    const a = messages[i],
      b = messages[i + 1];
    if (a.role !== 'assistant' || !a.toolCall || b.role !== 'tool' || b.toolCallId !== a.toolCall.id) break;
    pairs.push(nameOf(a.toolCall.name));
  }
  if (pairs.length <= 4) return false;
  const count = Math.min(8, pairs.length - 4);
  const retained = messages[start + count * 2];
  retained.content =
    '[Older tool exchanges removed: ' +
    pairs.slice(0, count).join(', ') +
    '. Verify state before further work.]\n' +
    (retained.content || '');
  messages.splice(start, count * 2);
  return true;
}
