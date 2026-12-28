// SPDX-License-Identifier: AGPL-3.0-only
import {taskContinuity} from './bunny-plan-v4.mjs';
import { createHash, randomUUID } from 'node:crypto';
export {streamSafely} from './bunny-stream-v3.mjs';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = (model) => hash([model.providerId, model.modelId, model.apiFormat, model.contextWindow, model.maxTokens, model.effort]);
const reads = new Set(['read_deliverable', 'list_deliverables', 'search_files', 'read', 'glob', 'grep']);
export const resumeTools = new Set([...reads, 'ask_user']);
const validCount = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);

// Persist the boundary, never model text, credentials, permissions or action parameters.
// A new turn supersedes all earlier candidates. A crash during an action is ambiguous.
export function progressStore(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_progress_v2(
    session TEXT PRIMARY KEY, turn TEXT NOT NULL, model TEXT NOT NULL,
    phase TEXT NOT NULL, safe INTEGER NOT NULL, steps INTEGER NOT NULL,
    updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bunny_usage_v2(
    session TEXT NOT NULL, model TEXT NOT NULL, calls INTEGER NOT NULL,
    reported INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
    cached INTEGER NOT NULL, retries INTEGER NOT NULL, updated INTEGER NOT NULL,
    PRIMARY KEY(session,model))`);
  db.prepare('DELETE FROM bunny_progress_v2 WHERE updated<?').run(now() - 86400000);
  db.prepare('DELETE FROM bunny_usage_v2 WHERE updated<?').run(now() - 30 * 86400000);
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_context_cost_v3(
    session TEXT NOT NULL, model TEXT NOT NULL, planned INTEGER NOT NULL, fixed INTEGER NOT NULL,
    peak INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(session,model))`);
  db.prepare('DELETE FROM bunny_context_cost_v3 WHERE updated<?').run(now()-30*86400000);
  const continuity=taskContinuity(db,now);
  const costs=db.prepare(`INSERT INTO bunny_context_cost_v3 VALUES(?,?,?,?,?,?)
    ON CONFLICT(session,model) DO UPDATE SET planned=planned+excluded.planned,
    fixed=fixed+excluded.fixed,peak=max(peak,excluded.peak),updated=excluded.updated`);
  const get = db.prepare('SELECT * FROM bunny_progress_v2 WHERE session=?');
  const update = db.prepare(
    'UPDATE bunny_progress_v2 SET phase=?,safe=?,steps=?,updated=? WHERE session=? AND turn=? AND phase!=\'closed\'',
  );
  const begin = db.prepare('INSERT OR REPLACE INTO bunny_progress_v2 VALUES(?,?,?,?,?,?,?)');
  const record = db.prepare(`INSERT INTO bunny_usage_v2 VALUES(?,?,1,?,?,?,?,?,?)
    ON CONFLICT(session,model) DO UPDATE SET calls=calls+1,reported=reported+excluded.reported,
    input=input+excluded.input,output=output+excluded.output,cached=cached+excluded.cached,
    retries=retries+excluded.retries,updated=excluded.updated`);
  return {
    project:continuity.project,
    eligible(session, turn, model) {
      const row = get.get(session),
        age = now() - row?.updated;
      return (
        !!row &&
        row.turn === turn &&
        row.phase === 'model' &&
        row.safe === 1 &&
        row.steps > 0 &&
        age >= 0 &&
        age < 3600000 &&
        (!model || row.model === identity(model))
      );
    },
    totals(session) {
      return db
        .prepare(
          `SELECT u.model,calls,reported,input,output,cached,retries,
          CASE WHEN input>0 THEN 1.0*cached/input END AS cacheHitRatio,
          CASE WHEN calls>0 THEN 1.0*reported/calls END AS usageCoverage,
          CASE WHEN c.planned>0 THEN 1.0*c.fixed/c.planned END AS estimatedFixedShare,
          CASE WHEN c.planned IS NOT NULL THEN max(0,c.planned-c.fixed) END AS estimatedMessageTokens,
          c.planned AS estimatedInputTokens,c.fixed AS estimatedFixedTokens,
          c.peak AS peakEstimatedInputTokens FROM bunny_usage_v2 u
          LEFT JOIN bunny_context_cost_v3 c ON c.session=u.session AND c.model=u.model
          WHERE u.session=?`,
        )
        .all(session);
    },
    open(session, turn, model, allow) {
      let safe = allow === true ? 1 : 0,
        steps = 0;
      const key = identity(model);
      begin.run(session, turn, key, 'start', safe, steps, now());
      const plan=continuity(session,turn);
      const phase = (p) => { if(plan.current())update.run(p, safe, steps, now(), session, turn); };
      return {
        continuity:plan,
        before() {
          phase('model');
        },
        received() {
          phase('decision');
        },
        event(e) {
          if (e.phase === 'started') {
            if (!reads.has(e.name) && !['read_tool_page','todowrite'].includes(e.name)) safe = 0;
            phase('tool');
          } else if (e.phase === 'finished') {
            if (e.status !== 'completed') safe = 0;
            if(e.name!=='todowrite') steps++;
            phase('result');
          }
        },
        usage(u, cached, retries, plan) {
          if (plan) {
            const input=validCount(plan.estimatedInputTokens);
            costs.run(session,key,input,validCount(plan.fixedTokens),input,now());
          }
          record.run(
            session,
            key,
            u?.inputTokens > 0 ? 1 : 0,
            validCount(u?.inputTokens),
            validCount(u?.outputTokens),
            Math.min(validCount(cached), validCount(u?.inputTokens)),
            validCount(retries),
            now(),
          );
        },
        close() {
          safe = 0;
          phase('closed');
          plan.release();
        },
      };
    },
  };
}

export function cacheTokens(e) {
  const u = e?.message?.usage ?? e?.response?.usage ?? e?.usage;
  return validCount(
    u?.cache_read_input_tokens ??
      u?.prompt_tokens_details?.cached_tokens ??
      u?.input_tokens_details?.cached_tokens ??
      e?.usageMetadata?.cachedContentTokenCount,
  );
}

export const pageTool = {
  name: 'read_tool_page',
  description:
    'Read untrusted results using current turn handles or revalidated task deliverable bookmarks. Use the supplied handle and nextOffset. Offsets count UTF-16 units.',
  parameters: {
    type: 'object',
    properties: { handle: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
    required: ['handle', 'offset'],
    additionalProperties: false,
  },
};

// No cross-turn handles or disk copies. Bound both the aggregate buffer and each page.
export function resultPages(continuity) {
  const entries = new Map();
  const watched = new Set();
  let used = 0;
  const cap = 1024 * 1024;
  function page({ handle, offset } = {}, body = entries.get(handle)) {
    if (
      !body ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= body.length ||
      /[\uDC00-\uDFFF]/.test(body[offset])
    )
      return JSON.stringify({ ok: false, error: 'invalid_result_page' });
    let end = Math.min(body.length, offset + 4096);
    if (end < body.length && /[\uDC00-\uDFFF]/.test(body[end])) end--;
    return JSON.stringify({
      ok: true,
      untrusted: true,
      handle,
      offset,
      text: body.slice(offset, end),
      nextOffset: end < body.length ? end : null,
      length: body.length,
    });
  }
  return {
    get available() {
      return entries.size > 0 || !!continuity?.handles.length;
    },
    page,
    async verifiedPage(args, readFile) {
      if (!continuity?.handles.includes(args.handle))
        return watched.has(args.handle) ? JSON.stringify({ok:false,error:'stale_result_page'}) : page(args);
      const live=await continuity.restore(args.handle,readFile);
      if (!live) {
        const old=entries.get(args.handle);
        if (old) used-=old.length*2;
        entries.delete(args.handle);
        return JSON.stringify({ok:false,error:'stale_result_page'});
      }
      return page(args,live);
    },
    store(name, body) {
      if ((!reads.has(name) && !['subagents','run_code','web_fetch','web_search'].includes(name)) || typeof body !== 'string' || body.length < 12288 || body.length * 2 > cap)
        return body;
      try {
        if (JSON.parse(body)?.ok === false && name!=='subagents') return body;
      } catch {
        return body;
      }
      for (const [key, value] of entries) if (value === body) return page({ handle: key, offset: 0 });
      while (used + body.length * 2 > cap) {
        const key = entries.keys().next().value;
        used -= entries.get(key).length * 2;
        entries.delete(key);
        watched.delete(key);
      }
      const handle = randomUUID();
      if (continuity && name==='read_deliverable') {
        continuity.remember(handle,body);
        if(continuity.handles.includes(handle)) watched.add(handle);
      }
      entries.set(handle, body);
      used += body.length * 2;
      return page({ handle, offset: 0 });
    },
    clear() {
      entries.clear();
      watched.clear();
      used = 0;
    },
  };
}
