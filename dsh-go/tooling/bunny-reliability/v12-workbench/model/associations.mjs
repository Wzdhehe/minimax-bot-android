// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype: task / main-chat message associations.
// Model only; no database, no product imports.

import { bunnyLinksInText } from './quotes.mjs';

export const TASK_PURPOSE_PREFIX = 'bunny-assignment:';
export const TERMINAL_TASK_STATES = new Set(['completed', 'failed', 'stopped', 'cancelled']);

function invalid(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function requireId(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('invalid_task', field + ' is required');
  return value.trim();
}

function optionalId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function assignmentPurpose(assignerSessionId) {
  return TASK_PURPOSE_PREFIX + requireId(assignerSessionId, 'assignerSessionId');
}

export function parseAssignmentPurpose(purpose) {
  if (typeof purpose !== 'string' || !purpose.startsWith(TASK_PURPOSE_PREFIX)) return undefined;
  const assigner = purpose.slice(TASK_PURPOSE_PREFIX.length);
  return assigner || undefined;
}

export function createAssignmentIndex() {
  return { byId: new Map(), byRequest: new Map() };
}

// Official assignment.service.ts creates one task session per caller/requestId.
// sourceMessageId/sourceTurnId are the proposed explicit main-chat extension
// (the current mobile and official records do not carry them).
export function createOrReuseTask(index, input) {
  if (!input || typeof input !== 'object') throw invalid('invalid_task', 'task input is required');
  const mainSessionId = requireId(input.mainSessionId, 'mainSessionId');
  const assignerSessionId = requireId(input.assignerSessionId, 'assignerSessionId');
  const requestId = requireId(input.requestId, 'requestId');
  const requestKey = assignerSessionId + '\u0000' + requestId;
  const existing = index.byRequest.get(requestKey);
  if (existing) {
    if (existing.mainSessionId !== mainSessionId) {
      throw invalid('request_id_conflict', 'requestId already used for another main session');
    }
    return { task: existing, reused: true };
  }
  const taskId = requireId(input.taskId, 'taskId');
  if (index.byId.has(taskId)) throw invalid('task_id_conflict', 'taskId already exists');
  const sourceMessageId = optionalId(input.sourceMessageId);
  const sourceTurnId = sourceMessageId ? optionalId(input.sourceTurnId) : null;
  const createdAtMs = finiteOr(input.createdAtMs, 0);
  const task = Object.freeze({
    taskId,
    mainSessionId,
    assignerSessionId,
    assignerAgentName: optionalId(input.assignerAgentName),
    assignerWasRoot: input.assignerWasRoot !== false,
    requestId,
    sessionKind: 'conversation',
    parentSessionId: null,
    purpose: input.purpose ?? assignmentPurpose(assignerSessionId),
    originChannel: input.originChannel && typeof input.originChannel === 'object' ? { ...input.originChannel } : null,
    sourceMessageId,
    sourceTurnId,
    title: typeof input.title === 'string' ? input.title : '',
    goal: typeof input.goal === 'string' ? input.goal : '',
    doneWhen: typeof input.doneWhen === 'string' ? input.doneWhen : '',
    state: typeof input.state === 'string' ? input.state : 'queued',
    createdAtMs,
    updatedAtMs: finiteOr(input.updatedAtMs, createdAtMs),
    revision: 1,
  });
  index.byId.set(taskId, task);
  index.byRequest.set(requestKey, task);
  return { task, reused: false };
}

export function createTaskFromMainMessage(index, message, input) {
  if (!message || typeof message !== 'object') throw invalid('invalid_source_message', 'message is required');
  if (!['user', 'assistant'].includes(message.role)) throw invalid('invalid_source_message', 'only user/assistant messages can source a task');
  const messageId = requireId(message.id, 'message.id');
  const turnId = optionalId(message.turnId ?? message.meta?.turnId);
  return createOrReuseTask(index, {
    ...input,
    sourceMessageId: messageId,
    sourceTurnId: turnId,
  });
}

// Never overwrite an existing link: an explicit source is immutable evidence.
export function attachSourceMessage(index, taskId, message, options = {}) {
  const task = index.byId.get(taskId);
  if (!task) throw invalid('task_not_found', 'unknown taskId');
  if (!message || !['user', 'assistant'].includes(message.role)) throw invalid('invalid_source_message', 'message must be user/assistant');
  const messageId = requireId(message.id, 'message.id');
  if (task.sourceMessageId === messageId) return { task, changed: false };
  if (task.sourceMessageId && task.sourceMessageId !== messageId) {
    throw invalid('source_conflict', 'task already links another source message');
  }
  const updated = Object.freeze({
    ...task,
    sourceMessageId: messageId,
    sourceTurnId: optionalId(message.turnId ?? message.meta?.turnId),
    updatedAtMs: finiteOr(options.nowMs, task.updatedAtMs),
    revision: task.revision + 1,
  });
  index.byId.set(taskId, updated);
  index.byRequest.set(updated.assignerSessionId + '\u0000' + updated.requestId, updated);
  return { task: updated, changed: true };
}

function dedupeLinks(links) {
  const seen = new Set();
  const result = [];
  for (const link of links) {
    const key = link.kind + '\u0000' + link.taskId;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(link);
  }
  return result;
}

export function taskReportLinksOfMessage(row) {
  const found = [];
  for (const candidate of [row?.meta?.taskReport, row?.taskReport]) {
    if (candidate && typeof candidate.taskId === 'string' && candidate.taskId) {
      found.push({ kind: 'report', taskId: candidate.taskId });
    }
  }
  return dedupeLinks(found);
}

function messageTexts(row) {
  if (!row || typeof row !== 'object') return [];
  return ['text', 'content', 'body']
    .map((field) => row[field])
    .filter((value) => typeof value === 'string');
}

export function taskMentionLinksOfMessage(row) {
  const found = [];
  for (const text of messageTexts(row)) {
    for (const target of bunnyLinksInText(text)) {
      if (target.kind === 'task') found.push({ kind: 'mention', taskId: target.id });
    }
  }
  return dedupeLinks(found);
}

export function linksFromMainMessage(row) {
  const messageId = row?.id ?? null;
  return dedupeLinks([...taskReportLinksOfMessage(row), ...taskMentionLinksOfMessage(row)])
    .map((link) => ({ ...link, messageId }));
}

export function mainMessagesForTask(task, rows) {
  const matches = [];
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object') return;
    if (row.sessionId !== undefined && task.mainSessionId && row.sessionId !== task.mainSessionId) return;
    const kinds = [];
    if (task.sourceMessageId && row.id === task.sourceMessageId) kinds.push('source');
    if (taskReportLinksOfMessage(row).some((link) => link.taskId === task.taskId)) kinds.push('report');
    if (taskMentionLinksOfMessage(row).some((link) => link.taskId === task.taskId)) kinds.push('mention');
    if (kinds.length) matches.push({ messageId: row.id ?? null, kinds, row, index });
  });
  return matches;
}

export function locateTaskFromMainMessage(row, index) {
  const grouped = new Map();
  const add = (kind, taskId) => {
    if (!taskId) return;
    let entry = grouped.get(taskId);
    if (!entry) { entry = { taskId, kinds: new Set(), known: index.byId.has(taskId), task: index.byId.get(taskId) ?? null }; grouped.set(taskId, entry); }
    entry.kinds.add(kind);
  };
  for (const link of linksFromMainMessage(row)) add(link.kind, link.taskId);
  if (row?.id) {
    for (const task of index.byId.values()) {
      if (task.sourceMessageId === row.id) add('source', task.taskId);
    }
  }
  return [...grouped.values()].map((entry) => ({ ...entry, kinds: [...entry.kinds] }));
}

export function provenanceOfTask(task, mainRows) {
  const hits = mainMessagesForTask(task, mainRows);
  const sourceHit = hits.some((hit) => hit.kinds.includes('source'));
  const reportIds = hits.filter((hit) => hit.kinds.includes('report')).map((hit) => hit.messageId);
  const mentionIds = hits.filter((hit) => hit.kinds.includes('mention')).map((hit) => hit.messageId);
  const resolution = sourceHit ? 'explicit-source' : (reportIds.length || mentionIds.length) ? 'report-or-mention' : 'main-session-only';
  return {
    taskId: task.taskId,
    sourceMessageId: task.sourceMessageId,
    sourceFound: sourceHit,
    reportMessageIds: [...new Set(reportIds)],
    mentionMessageIds: [...new Set(mentionIds)],
    resolution,
    jumpableFromMain: resolution !== 'main-session-only',
  };
}

export function auditTaskLinks(index, mainRows) {
  const tasks = [...index.byId.values()];
  const result = { explicitSource: [], reportOrMentionOnly: [], mainSessionOnly: [] };
  for (const task of tasks) {
    const provenance = provenanceOfTask(task, mainRows);
    if (provenance.resolution === 'explicit-source') result.explicitSource.push(provenance);
    else if (provenance.resolution === 'report-or-mention') result.reportOrMentionOnly.push(provenance);
    else result.mainSessionOnly.push(provenance);
  }
  return result;
}
