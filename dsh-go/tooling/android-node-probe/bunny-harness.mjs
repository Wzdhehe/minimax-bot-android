// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// Persist receipts, never prompts, tool arguments, results, images or permissions.
// Only the scheduler can admit a fresh continuation. Stored actions never replay.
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
  // PTC code and the legacy script alias can publish the same new file.
  // Preserve the legacy digest so upgrades still recognize old receipts.
  if (name === 'run_code' && typeof args?.code === 'string') {
    const {code, description, timeout_ms, ...rest} = args;
    args = {...rest,script:code};
  }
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
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_effect_v2(
    session TEXT NOT NULL,tool TEXT NOT NULL,digest TEXT NOT NULL,updated INTEGER NOT NULL,
    PRIMARY KEY(session,tool,digest))`);
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_commit_v2(
    session TEXT NOT NULL,tool TEXT NOT NULL,digest TEXT NOT NULL,updated INTEGER NOT NULL,
    versions TEXT NOT NULL,PRIMARY KEY(session,tool,digest))`);
  const commit = db.prepare('INSERT OR REPLACE INTO bunny_commit_v2 VALUES(?,?,?,?,?)');
  const lookup = db.prepare(
    'SELECT versions FROM bunny_commit_v2 WHERE session=? AND tool=? AND digest=? AND updated>?',
  );
  const remember = db.prepare('INSERT OR REPLACE INTO bunny_effect_v2 VALUES(?,?,?,?)');
  const forget = db.prepare('DELETE FROM bunny_effect_v2 WHERE session=? AND tool=? AND digest=?');
  const known = db.prepare(
    'SELECT 1 AS present FROM bunny_effect_v2 WHERE session=? AND tool=? AND digest=? AND updated>?',
  );
  const read = db.prepare('SELECT receipts FROM bunny_task_receipts WHERE session=? AND updated>?');
  const write = db.prepare('INSERT OR REPLACE INTO bunny_task_receipts VALUES(?,?,?)');
  const clear = db.prepare('DELETE FROM bunny_task_receipts WHERE session=?');
  const ttl = 7 * 86400000;
  db.prepare('DELETE FROM bunny_task_receipts WHERE updated<=?').run(now() - ttl);
  db.prepare('DELETE FROM bunny_effect_v2 WHERE updated<=?').run(now() - ttl);
  db.prepare('DELETE FROM bunny_commit_v2 WHERE updated<=?').run(now() - ttl);
  return (session) => {
    if (typeof session !== 'string' || !session) throw Error('invalid_request');
    let past;
    try { past = JSON.parse(read.get(session, now() - ttl)?.receipts ?? '[]'); }
    catch { throw Error('invalid_task_receipts'); }
    if (!Array.isArray(past) || past.length>24 || !past.every(r=>r &&
        typeof r.tool==='string' && typeof r.status==='string' &&
        (r.digest==null || /^[a-f0-9]{64}$/.test(r.digest)))) throw Error('invalid_task_receipts');
    const history = past.slice(-24);
    let artifactCount = 0;
    let active;
    // Called synchronously from INSIDE the file store transaction. Failure to
    // save a version fingerprint rolls back publication as well.
    const recordCommit = (rows) => {
      if (!active?.digest || !rows.length) return;
      commit.run(
        session,
        active.tool,
        active.digest,
        now(),
        JSON.stringify(rows.map(({ id, version }) => ({ id, version }))),
      );
    };
    function verified(store, tool, digest) {
      if (!digest || !store?.get) return [];
      const proof = lookup.get(session, tool, digest, now() - ttl);
      if (!proof) return [];
      try {
        const rows = JSON.parse(proof.versions);
        if (
          !Array.isArray(rows) ||
          !rows.length ||
          !rows.every(
            ({ id, version }) =>
              typeof id === 'string' &&
              /^file_[a-zA-Z0-9_-]{1,95}$/.test(id) &&
              typeof version === 'string' &&
              version === store.get(id)?.version,
          )
        )
          return [];
        return rows.map((row) => row.id);
      } catch {
        return [];
      }
    }

    const prior = history.map(({ tool, status, files }) => ({
      tool: nameOf(tool),
      status: nameOf(status),
      files: Array.isArray(files)
        ? files.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)).slice(-8)
        : [],
    }));
    const save = () => write.run(session, now(), JSON.stringify(history));
    return {
      track(store) {
        if (!store) return store;
        const bound = { ...store };
        for (const key of ['deliver', 'editFile', 'publishNew']) {
          if (typeof store[key] === 'function') bound[key] = (args) => store[key](args, recordCommit);
        }
        return bound;
      },
      verify(store, name, args) {
        return verified(store, name, signature(name, args));
      },
      evidence(store) {
        const rows = history
          .filter((r) => r.digest && r.status === 'unconfirmed')
          .map((r) => ({
            tool: nameOf(r.tool),
            files: verified(store, r.tool, r.digest),
          }))
          .filter((r) => r.files.length);
        return rows.length
          ? 'Verified committed file versions from the interrupted task. Inspect before using. ' +
              JSON.stringify(rows)
          : '';
      },
      hint: history.length
        ? 'Previous incomplete task execution. Receipts are evidence only. Check current files and unresolved effects first. Never replay a pending or completed operation automatically. Respect the latest user instruction. ' +
          JSON.stringify(prior)
        : '',
      conflict(name, args) {
        const digest = signature(name, args);
        return Boolean(
          digest &&
          (known.get(session, name, digest, now() - ttl) ||
            past.some(
              (r) =>
                r.tool === name && r.digest === digest && ['completed', 'unconfirmed'].includes(r.status),
            )),
        );
      },
      event(e) {
        if (e.phase === 'started') {
          if (history.length >= 24) history.shift();
          const digest = signature(e.name, e.args);
          if (digest) {
            remember.run(session, e.name, digest, now());
          }
          active = { tool: nameOf(e.name), status: 'unconfirmed', digest };
          history.push(active);
        } else if (e.phase === 'finished') {
          const last = history.at(-1);
          if (!last || last.tool !== nameOf(e.name)) return;
          active = undefined;
          last.status = ['completed', 'failed', 'awaiting_approval', 'awaiting_user', 'denied'].includes(
            e.status,
          )
            ? e.status
            : 'unconfirmed';
          if (last.digest && ['awaiting_approval', 'denied', 'awaiting_user', 'failed'].includes(last.status))
            forget.run(session, last.tool, last.digest);
        } else return;
        save();
      },
      artifacts(ids) {
        const last = history.at(-1);
        if (last && ids.length > artifactCount) {
          last.files = ids
            .slice(artifactCount)
            .filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id))
            .slice(-8);
          artifactCount = ids.length;
          save();
        }
      },
      finish() {
        clear.run(session);
        db.prepare('DELETE FROM bunny_commit_v2 WHERE session=?').run(session);
        db.prepare('DELETE FROM bunny_effect_v2 WHERE session=?').run(session);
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
        delete value.ptc; // Timing and byte savings are not evidence of progress.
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
      // Compaction can shorten the array. Anchor to the last observed message
      // and never carry a stall streak across a genuine user correction.
      const from=previous ? messages.lastIndexOf(previous) : -1;
      previous=messages.at(-1);
      const delta=messages.slice(from+1);
      if (from<0 || delta.some(m=>m.role==='user')) recent.length=0;
      else if (delta.some(m=>m.role==='tool')) {
        recent.push(fingerprint(delta));
        if (recent.length > 12) recent.shift();
        let warned=false;
        for (let width = 1; width <= 4; width++) {
          if (recent.length < 2 * width) break;
          if (!warned && recent.slice(-width).every((v,i)=>v===recent.at(i-2*width))) {
            warned=true;
            hint += ' Repeated tool results. Reassess the unmet requirement and change approach now. Inspect prior results or use a different permitted read. Never retry denied or uncertain writes. Explain blockers if no safe alternative.';
          }
          if (recent.length < 3 * width) continue;
          const tail = recent.slice(-3 * width);
          if (tail.every((v, i) => v === tail[i % width])) return 'stalled';
        }
      }

      return null;
    },
  };
}

// Drop complete assistant/tool pairs only, after the newest user input.
// Never compact the source instruction, pending calls, or the latest evidence.
// Only carry labels built here. Never parse arbitrary assistant text as prior evidence.
const priorLabels = new WeakMap();
export function compactSteps(messages) {
  const start = messages.findLastIndex((m) => m.role === 'user') + 1;
  const pairs = [];
  for (let i = start; i + 1 < messages.length; i += 2) {
    const a = messages[i],
      b = messages[i + 1];
    if (a.role !== 'assistant' || !a.toolCall || b.role !== 'tool' || b.toolCallId !== a.toolCall.id) break;
    let label = nameOf(a.toolCall.name);
    try {
      const value = JSON.parse(b.content);
      label += value?.ok === true ? '(ok)' : value?.ok === false ? '(failed)' : '';
      // Preserve only host-generated page handles, never arbitrary filenames,
      // free-form model prose or page content as an assistant instruction.
      if (value?.untrusted === true && /^[0-9a-f-]{36}$/.test(value.handle))
        label += '[read_tool_page ' + value.handle + ']';
    } catch {}
    pairs.push(label);
  }
  if (pairs.length <= 4) return false;
  const count = Math.min(8, pairs.length - 4);
  const retained = messages[start + count * 2];
  const prior = priorLabels.get(messages[start]);
  const retainedLabels = [...(prior?.labels ?? []),...pairs.slice(0,count)].slice(-32);
  const removed = (prior?.removed ?? 0) + count;
  const failed = (prior?.failed ?? 0) + pairs.slice(0,count).filter(x=>x.includes('(failed)')).length;
  priorLabels.set(retained,{labels:retainedLabels,removed,failed});
  retained.content =
    '[Older tool exchanges removed: ' +
    retainedLabels.join(', ') +
    '. Total removed: ' + removed + ', failed: ' + failed + '. Verify state before further work.]\n' +
    (retained.content || '');
  messages.splice(start, count * 2);
  return true;
}
