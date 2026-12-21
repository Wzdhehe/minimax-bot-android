// SPDX-License-Identifier: AGPL-3.0-only
// Persistent Bunny context state (compaction summaries and the minimal ledger).
// Only this file touches the derived tables; chat history stays in the official
// message repository and is never rewritten by compaction.
import { createHash, randomUUID } from 'node:crypto';

export const NOTE_KINDS = Object.freeze(['constraint', 'correction', 'open_question', 'decision', 'artifact_ref']);
export const NOTE_CLOSE_REASONS = Object.freeze(['done', 'answered', 'withdrawn']);

const MAX_TEXT_CHARS = 4000;
const MAX_SUMMARY_CHARS = 32768;
const MAX_COVERED_TURNS = 5000;
const MAX_SOURCE_IDS = 50;

function fail(code) {
  throw Error(code);
}

function validSessionId(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 200 &&
    !/[\u0000-\u001f]/.test(sessionId);
}

function validStringArray(value, maxItems, maxChars) {
  if (!Array.isArray(value) || value.length > maxItems) return false;
  for (const item of value) {
    if (typeof item !== 'string' || !item || item.length > maxChars) return false;
  }
  return true;
}

function parseJsonArray(text, code) {
  try {
    const value = JSON.parse(text);
    if (!Array.isArray(value)) fail(code);
    return value;
  } catch {
    fail(code);
  }
}

function transaction(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(fn).immediate();
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export function createContextStore({
  db, now = Date.now, createId = () => 'note_' + randomUUID(), sessionExists,
} = {}) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') fail('context_store_invalid');
  if (sessionExists !== undefined && typeof sessionExists !== 'function') fail('context_store_invalid');
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_context_summaries (
    session_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    cutoff_msg_id TEXT,
    cutoff_turn_id TEXT,
    covered_turns_json TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    source_fingerprint TEXT NOT NULL,
    summary_model TEXT NOT NULL,
    summary_budget_tokens INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_context_notes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    source_msg_ids_json TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    closed_at_ms INTEGER,
    close_reason TEXT,
    close_note TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS bunny_context_notes_session ON bunny_context_notes(session_id, status, created_at_ms)');

  // The summary version can restart at one after history deletion. Keep a
  // separate revision so even a delayed first summary cannot resurrect text.
  db.exec('CREATE TABLE IF NOT EXISTS bunny_context_generations (session_id TEXT PRIMARY KEY, generation INTEGER NOT NULL)');
  // One redundant, same-generation copy per session. Never restore an
  // earlier ledger after a correction, note closure or history deletion.
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_context_checkpoints(
    session_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, version INTEGER NOT NULL,
    digest TEXT NOT NULL, payload TEXT NOT NULL)`);
  const readSeal = db.prepare('SELECT generation,digest FROM bunny_context_checkpoints WHERE session_id=?');
  const readBackup = db.prepare('SELECT * FROM bunny_context_checkpoints WHERE session_id=?');
  const writeBackup = db.prepare('INSERT OR REPLACE INTO bunny_context_checkpoints VALUES(?,?,?,?,?)');
  const readActive = db.prepare("SELECT * FROM bunny_context_notes WHERE session_id=? AND status='active' ORDER BY id");
  const digest = text => createHash('sha256').update(text).digest('hex');
  const readGeneration = db.prepare('SELECT generation FROM bunny_context_generations WHERE session_id=?');
  function generation(sessionId) {
    return readGeneration.get(sessionId)?.generation ?? 0;
  }

  // The history owner holds BEGIN IMMEDIATE on this connection. Removing
  // derived notes never touches independently curated bunny_mobile_notes.
  function invalidateHistory(sessionId, expectedGeneration, resetSummary) {
    if (!validSessionId(sessionId) || generation(sessionId) !== expectedGeneration ||
        (sessionExists && !sessionExists(sessionId))) fail('version_conflict');
    db.exec('SAVEPOINT bunny_reset_context');
    try {
      db.prepare('INSERT OR REPLACE INTO bunny_context_generations VALUES(?,?)').run(sessionId, expectedGeneration + 1);
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bunny_child_context'").get())
        db.prepare('DELETE FROM bunny_child_context WHERE owner=?').run(sessionId);
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bunny_child_rounds'").get())
        db.prepare('DELETE FROM bunny_child_rounds WHERE owner=?').run(sessionId);
      db.prepare('DELETE FROM bunny_context_checkpoints WHERE session_id=?').run(sessionId);
      if (resetSummary) {
        db.prepare('DELETE FROM bunny_context_notes WHERE session_id=?').run(sessionId);
        db.prepare('DELETE FROM bunny_context_summaries WHERE session_id=?').run(sessionId);
      }
      db.exec('RELEASE bunny_reset_context');
    } catch (error) {
      db.exec('ROLLBACK TO bunny_reset_context; RELEASE bunny_reset_context');
      throw error;
    }
  }

  const selectSummary = db.prepare('SELECT * FROM bunny_context_summaries WHERE session_id=?');
  const insertSummary = db.prepare(`INSERT INTO bunny_context_summaries
    (session_id,version,cutoff_msg_id,cutoff_turn_id,covered_turns_json,summary_text,source_fingerprint,
     summary_model,summary_budget_tokens,created_at_ms,updated_at_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const updateSummary = db.prepare(`UPDATE bunny_context_summaries SET
    version=?, cutoff_msg_id=?, cutoff_turn_id=?, covered_turns_json=?, summary_text=?,
    source_fingerprint=?, summary_model=?, summary_budget_tokens=?, updated_at_ms=?
    WHERE session_id=? AND version=?`);
  const selectAllNotes = db.prepare('SELECT * FROM bunny_context_notes WHERE session_id=? ORDER BY created_at_ms ASC, id ASC');
  const selectNote = db.prepare('SELECT * FROM bunny_context_notes WHERE id=?');
  const insertNote = db.prepare(`INSERT INTO bunny_context_notes
    (id,session_id,kind,text,status,source_msg_ids_json,created_at_ms,updated_at_ms,closed_at_ms,close_reason,close_note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const updateNote = db.prepare(`UPDATE bunny_context_notes
    SET text=?, source_msg_ids_json=?, updated_at_ms=? WHERE id=? AND session_id=? AND status='active'`);
  const closeNote = db.prepare(`UPDATE bunny_context_notes
    SET status='closed', source_msg_ids_json=?, updated_at_ms=?, closed_at_ms=?, close_reason=?, close_note=?
    WHERE id=? AND session_id=? AND status='active'`);

  function rowToSummary(row) {
    if (!row) return null;
    let coveredTurns;
    try { coveredTurns = JSON.parse(row.covered_turns_json); } catch { fail('context_state_invalid'); }
    if (!validStringArray(coveredTurns, MAX_COVERED_TURNS, 256)) fail('context_state_invalid');
    if (typeof row.summary_text !== 'string' || !row.summary_text || row.summary_text.length > MAX_SUMMARY_CHARS) {
      fail('context_state_invalid');
    }
    if (!Number.isSafeInteger(row.version) || row.version < 1 ||
        !Number.isSafeInteger(row.summary_budget_tokens) || row.summary_budget_tokens < 1 ||
        typeof row.source_fingerprint !== 'string' || !row.source_fingerprint ||
        typeof row.summary_model !== 'string' || !row.summary_model ||
        (row.cutoff_msg_id !== null && typeof row.cutoff_msg_id !== 'string') ||
        (row.cutoff_turn_id !== null && typeof row.cutoff_turn_id !== 'string')) fail('context_state_invalid');
    return Object.freeze({
      sessionId: row.session_id,
      version: row.version,
      cutoffMsgId: row.cutoff_msg_id,
      cutoffTurnId: row.cutoff_turn_id,
      coveredTurns: Object.freeze([...coveredTurns]),
      summaryText: row.summary_text,
      sourceFingerprint: row.source_fingerprint,
      summaryModel: row.summary_model,
      summaryBudgetTokens: row.summary_budget_tokens,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    });
  }

  function rowToNote(row) {
    if (!row) return null;
    let sourceMsgIds;
    try { sourceMsgIds = JSON.parse(row.source_msg_ids_json); } catch { fail('context_state_invalid'); }
    if (!validStringArray(sourceMsgIds, MAX_SOURCE_IDS, 256)) fail('context_state_invalid');
    if (typeof row.id !== 'string' || !row.id || typeof row.session_id !== 'string' ||
        !NOTE_KINDS.includes(row.kind) || typeof row.text !== 'string' || !row.text ||
        row.text.length > MAX_TEXT_CHARS || (row.status !== 'active' && row.status !== 'closed')) {
      fail('context_state_invalid');
    }
    return Object.freeze({
      id: row.id,
      sessionId: row.session_id,
      kind: row.kind,
      text: row.text,
      status: row.status,
      sourceMsgIds: Object.freeze([...sourceMsgIds]),
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
      closedAtMs: row.closed_at_ms ?? null,
      closeReason: row.close_reason ?? null,
      closeNote: row.close_note ?? null,
    });
  }

  function snapshot(sessionId, row, epoch) {
    return JSON.stringify({epoch, summary:row, active:readActive.all(sessionId)});
  }

  function recover(sessionId) {
    // History cleanup may already own a transaction on this connection.
    db.exec('SAVEPOINT bunny_repair_context');
    try {
      const copy = readBackup.get(sessionId);
      const current = selectSummary.get(sessionId);
      if (!copy || copy.generation !== generation(sessionId) || (sessionExists && !sessionExists(sessionId)) ||
          (current && current.version !== copy.version) || digest(copy.payload) !== copy.digest) {
        fail('context_state_invalid');
      }
      const {epoch,summary,active} = JSON.parse(copy.payload);
      if (epoch !== copy.generation || summary?.session_id !== sessionId || summary.version !== copy.version ||
          !Array.isArray(active)) fail('context_state_invalid');
      const valid = rowToSummary(summary);
      db.prepare('DELETE FROM bunny_context_summaries WHERE session_id=?').run(sessionId);
      insertSummary.run(sessionId,valid.version,valid.cutoffMsgId,valid.cutoffTurnId,summary.covered_turns_json,
        valid.summaryText,valid.sourceFingerprint,valid.summaryModel,valid.summaryBudgetTokens,valid.createdAtMs,valid.updatedAtMs);
      db.prepare("DELETE FROM bunny_context_notes WHERE session_id=? AND status='active'").run(sessionId);
      for (const row of active) {
        const note = rowToNote(row);
        if (note.sessionId !== sessionId || note.status !== 'active' || selectNote.get(note.id)) fail('context_state_invalid');
        insertNote.run(note.id,sessionId,note.kind,note.text,note.status,row.source_msg_ids_json,
          note.createdAtMs,note.updatedAtMs,null,null,null);
      }
      db.exec('RELEASE bunny_repair_context');
      return valid;
    } catch (error) {
      db.exec('ROLLBACK TO bunny_repair_context; RELEASE bunny_repair_context');
      throw error;
    }
  }

  function getSummary(sessionId) {
    if (!validSessionId(sessionId)) return null;
    const row = selectSummary.get(sessionId);
    const backup = readSeal.get(sessionId);
    if (backup && digest(snapshot(sessionId,row,backup.generation)) !== backup.digest) {
      return recover(sessionId);
    }
    return rowToSummary(row);
  }

  function listNotes(sessionId, { includeClosed = false } = {}) {
    if (!validSessionId(sessionId)) return [];
    const rows = selectAllNotes.all(sessionId);
    const notes = rows.map(rowToNote);
    return includeClosed ? notes : notes.filter(note => note.status === 'active');
  }

  function validateSourceIds(sourceMsgIds) {
    if (sourceMsgIds === undefined) return [];
    if (!validStringArray(sourceMsgIds, MAX_SOURCE_IDS, 256)) fail('context_notes_invalid');
    return [...new Set(sourceMsgIds)];
  }

  function mergeSourceIds(existing, added) {
    const merged = [...new Set([...(existing ?? []), ...(added ?? [])])];
    if (merged.length > MAX_SOURCE_IDS) fail('context_notes_invalid');
    return merged;
  }

  function commitCompaction(input = {}) {
    const {
      sessionId, expectedVersion, expectedCutoffMsgId = null, cutoffMsgId = null, cutoffTurnId = null,
      coveredTurns, summaryText, sourceFingerprint, summaryModel, summaryBudgetTokens, notes = [],
      nowMs = now(),
    } = input;
    if (!validSessionId(sessionId)) fail('context_state_invalid');
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) fail('context_state_invalid');
    if (!Number.isSafeInteger(nowMs) || nowMs <= 0) fail('context_state_invalid');
    if (!validStringArray(coveredTurns, MAX_COVERED_TURNS, 256)) fail('context_state_invalid');
    if (typeof summaryText !== 'string' || !summaryText || summaryText.length > MAX_SUMMARY_CHARS) {
      fail('context_state_invalid');
    }
    if (typeof sourceFingerprint !== 'string' || !sourceFingerprint || sourceFingerprint.length > 256 ||
        typeof summaryModel !== 'string' || !summaryModel || summaryModel.length > 256 ||
        !Number.isSafeInteger(summaryBudgetTokens) || summaryBudgetTokens < 1 ||
        (cutoffMsgId !== null && (typeof cutoffMsgId !== 'string' || !cutoffMsgId || cutoffMsgId.length > 256)) ||
        (cutoffTurnId !== null && (typeof cutoffTurnId !== 'string' || !cutoffTurnId || cutoffTurnId.length > 256))) {
      fail('context_state_invalid');
    }
    if (!Array.isArray(notes) || notes.length > 50) fail('context_notes_invalid');
    for (const operation of notes) {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) fail('context_notes_invalid');
      if (operation.op === 'add') {
        if (!NOTE_KINDS.includes(operation.kind) || typeof operation.text !== 'string' ||
            !operation.text.trim() || operation.text.length > MAX_TEXT_CHARS) fail('context_notes_invalid');
        validateSourceIds(operation.sourceMsgIds);
      } else if (operation.op === 'update') {
        if (typeof operation.id !== 'string' || !operation.id || typeof operation.text !== 'string' ||
            !operation.text.trim() || operation.text.length > MAX_TEXT_CHARS) fail('context_notes_invalid');
        validateSourceIds(operation.sourceMsgIds);
      } else if (operation.op === 'close') {
        if (typeof operation.id !== 'string' || !operation.id) fail('context_notes_invalid');
        if (operation.reason !== undefined && !NOTE_CLOSE_REASONS.includes(operation.reason)) {
          fail('context_notes_invalid');
        }
        if (operation.note !== undefined && (typeof operation.note !== 'string' ||
            operation.note.length > 1000)) fail('context_notes_invalid');
        validateSourceIds(operation.sourceMsgIds);
      } else fail('context_notes_invalid');
    }
    return transaction(db, () => {
      // A deleted session must never receive a new or updated summary. The
      // predicate runs on the same connection inside BEGIN IMMEDIATE.
      if (sessionExists && !sessionExists(sessionId)) return { status: 'conflict' };
      if ((input.expectedGeneration ?? 0) !== generation(sessionId)) return { status: 'conflict' };
      const existingRow = selectSummary.get(sessionId);
      const existing = rowToSummary(existingRow);
      if (expectedVersion === 0) {
        if (existingRow) return { status: 'conflict' };
      } else {
        if (!existing || existing.version !== expectedVersion ||
            (existing.cutoffMsgId ?? null) !== (expectedCutoffMsgId ?? null)) return { status: 'conflict' };
      }
      // Only retire orphaned entries in the same CAS transaction as the
      // replacement checkpoint. Failed or racing summaries keep the old data.
      if (input.resetLedger === true && existing) {
        db.prepare(`UPDATE bunny_context_notes SET status='closed',closed_at_ms=?,updated_at_ms=?,
          close_reason='withdrawn',close_note='checkpoint source no longer present'
          WHERE session_id=? AND status='active'`).run(nowMs,nowMs,sessionId);
      }
      const applied = [];
      for (const operation of notes) {
        const sourceMsgIds = validateSourceIds(operation.sourceMsgIds);
        if (operation.op === 'add') {
          const id = typeof operation.id === 'string' && operation.id ? operation.id : createId();
          if (typeof id !== 'string' || !id || id.length > 128 || selectNote.get(id)) fail('context_notes_invalid');
          insertNote.run(id, sessionId, operation.kind, operation.text.trim(), 'active',
            JSON.stringify(sourceMsgIds), nowMs, nowMs, null, null, null);
          applied.push({ op: 'add', id });
        } else if (operation.op === 'update') {
          const row = selectNote.get(operation.id);
          if (!row || row.session_id !== sessionId || row.status !== 'active') fail('context_notes_invalid');
          const merged = mergeSourceIds(JSON.parse(row.source_msg_ids_json), sourceMsgIds);
          const changed = updateNote.run(operation.text.trim(), JSON.stringify(merged), nowMs, operation.id, sessionId);
          if (changed.changes !== 1) fail('context_notes_invalid');
          applied.push({ op: 'update', id: operation.id });
        } else {
          const row = selectNote.get(operation.id);
          if (!row || row.session_id !== sessionId || row.status !== 'active') fail('context_notes_invalid');
          const merged = mergeSourceIds(JSON.parse(row.source_msg_ids_json), sourceMsgIds);
          const changed = closeNote.run(JSON.stringify(merged), nowMs, nowMs, operation.reason ?? 'done',
            operation.note ?? null, operation.id, sessionId);
          if (changed.changes !== 1) fail('context_notes_invalid');
          applied.push({ op: 'close', id: operation.id });
        }
      }
      const version = expectedVersion + 1;
      if (expectedVersion === 0) {
        insertSummary.run(sessionId, version, cutoffMsgId, cutoffTurnId, JSON.stringify(coveredTurns),
          summaryText, sourceFingerprint, summaryModel, summaryBudgetTokens, nowMs, nowMs);
      } else {
        const changed = updateSummary.run(version, cutoffMsgId, cutoffTurnId, JSON.stringify(coveredTurns),
          summaryText, sourceFingerprint, summaryModel, summaryBudgetTokens, nowMs, sessionId, expectedVersion);
        if (changed.changes !== 1) return { status: 'conflict' };
      }
      const committed = selectSummary.get(sessionId);
      const epoch = generation(sessionId);
      const payload = snapshot(sessionId,committed,epoch);
      writeBackup.run(sessionId,epoch,version,digest(payload),payload);
      return { status: 'committed', summary: rowToSummary(committed), applied };
    });
  }

  return Object.freeze({
    getSummary,
    generation,
    invalidateHistory,
    listNotes,
    commitCompaction,
  });
}
