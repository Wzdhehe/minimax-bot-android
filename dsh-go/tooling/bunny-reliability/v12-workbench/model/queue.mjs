// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype: task queue, steering, interrupt/cancel,
// restart recovery and concurrency rules. Model only; not product scheduler.

import { normalizeQuote } from './quotes.mjs';

export const TASK_STATES = Object.freeze({
  queued: 'queued',
  running: 'running',
  waiting_approval: 'waiting_approval',
  waiting_answer: 'waiting_answer',
  completed: 'completed',
  failed: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
});

export const WAITING_TASK_STATES = new Set(['waiting_approval', 'waiting_answer']);
export const TERMINAL_TASK_STATES = new Set(['completed', 'failed', 'stopped', 'cancelled']);
export const TASK_INPUT_KINDS = Object.freeze({ append: 'append', answer: 'answer', permission: 'permission' });
export const TASK_LIMITS = Object.freeze({ text: 16000, requestId: 128, pendingInputs: 32 });
export const WORKBENCH_SLOT_VALUES = Object.freeze([0, 2, 3]);
export const MAX_ACTIVE_ASSIGNMENTS = 20;

export function failure(code, detail) {
  const error = new Error(detail ? code + ': ' + detail : code);
  error.code = code;
  return error;
}

// bunny-task-scheduler.mjs capacity(): 0 -> Infinity; 1..4 -> itself; else 1.
export function mobileTaskCapacity(setting) {
  if (setting === Infinity || setting === 0) return Infinity;
  return Number.isInteger(setting) && setting >= 1 && setting <= 4 ? setting : 1;
}

// bunny-workbench.mjs: slots default 2, only [0, 2, 3] accepted.
export function resolveWorkbenchSlots(value) {
  return WORKBENCH_SLOT_VALUES.includes(value) ? value : 2;
}

// Official assignment contracts: EXECUTING_ASSIGNMENT_STATES = queued|running
// hold a user-wide slot; WAITING (waiting_approval/waiting_answer) hold none.
export function holdsSlot(state) {
  return state === 'queued' || state === 'running';
}

// The mobile scheduler sizes capacity from in-memory rounds (bunny-task-scheduler.mjs
// 778/995/997) and releases a round's slot in finishRound before pumping
// (bunny-task-scheduler.mjs 1030-1162), including when the round ends in a
// waiting state. Only an active running round holds a slot; queued and waiting
// tasks hold none, matching the official "waiting holds no slot" rule.
export function mobileRoundHoldsSlot(state) {
  return state === 'running';
}

// Official status.service.ts priority:
// stop > waiting_approval > waiting_answer > running (incl. background) > queued > terminal.
export function resolveAssignmentStatus(facts = {}) {
  if (facts.stopped) return 'stopped';
  if (facts.waitingApproval) return 'waiting_approval';
  if (facts.waitingAnswer) return 'waiting_answer';
  if (facts.running || facts.backgroundRunning) return 'running';
  if (facts.queued) return 'queued';
  return facts.terminal ?? 'completed';
}

export function canStartAssignment(activeCount, capacity = MAX_ACTIVE_ASSIGNMENTS) {
  return activeCount < capacity;
}

// queue-pause-on-abort.ts: only user_stop/session_leave pause queue draining.
export function shouldPauseQueueOnAbort(cause) {
  return cause === 'user_stop' || cause === 'session_leave';
}

// closed-task-background.service.ts: late results are recorded + wake main;
// only an explicit passing review may reopen a closed task.
export function handleLateTaskResult(task, { reviewPassed = false } = {}) {
  const closed = !task || TERMINAL_TASK_STATES.has(task.state);
  return { recorded: true, wakeMain: true, reopened: Boolean(closed && reviewPassed) };
}

// report.service.ts recoverRound: truncated report turns report failure, never rerun.
export function reportRoundAfterRestart(turnStatus) {
  return { state: turnStatus === 'completed' ? 'completed' : 'failed', rerun: false };
}

export class QueueController {
  constructor({ capacity = 1, maxPendingInputs = TASK_LIMITS.pendingInputs, liveSteering = true } = {}) {
    this.capacity = capacity === Infinity ? Infinity : mobileTaskCapacity(capacity);
    this.maxPendingInputs = maxPendingInputs;
    this.liveSteering = liveSteering;
    this.tasks = new Map();
    this.events = [];
    this._seq = 0;
    this._inputSeq = 0;
    this._roundSeq = 0;
    this._requestSeq = 0;
    this._requestIndex = new Map();
  }

  _task(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) throw failure('bunny_task_invalid', 'unknown task');
    return task;
  }

  _event(event) {
    this.events.push(event);
  }

  addTask({ taskId, orderMs = 0 } = {}) {
    if (typeof taskId !== 'string' || !taskId) throw failure('bunny_task_invalid', 'taskId required');
    if (this.tasks.has(taskId)) throw failure('bunny_task_invalid', 'duplicate taskId');
    const task = {
      taskId,
      orderMs: Number.isFinite(orderMs) ? orderMs : 0,
      state: 'queued',
      error: null,
      pendingStart: true,
      completion: null,
      requestId: null,
      request: null,
      currentRound: null,
      roundInputId: null,
      inputs: [],
    };
    this.tasks.set(taskId, task);
    return task;
  }

  // Mobile controlSnapshot().interruptVersion hashes state/turn/request/input
  // states. The prototype uses an equivalent opaque string.
  version(taskId) {
    const task = this._task(taskId);
    return [
      'v', task.state, task.currentRound?.turnId ?? '', task.requestId ?? '',
      task.pendingStart ? '1' : '0',
      ...task.inputs.map((input) => input.state + ':' + input.inputId),
    ].join('|');
  }

  activeCount() {
    let count = 0;
    for (const task of this.tasks.values()) if (mobileRoundHoldsSlot(task.state)) count += 1;
    return count;
  }

  pendingInputs(task) {
    return task.inputs.filter((input) => input.state === 'pending');
  }

  heldInputs(task) {
    return task.inputs.filter((input) => input.state === 'held');
  }

  pendingCount(task) {
    return task.inputs.filter((input) => ['pending', 'held', 'submitting'].includes(input.state)).length;
  }

  pump() {
    while (this.activeCount() < this.capacity) {
      const next = [...this.tasks.values()]
        .filter((task) => task.state === 'queued' && !['cancelled', 'taken_over'].includes(task.completion?.state))
        .sort((left, right) => left.orderMs - right.orderMs || left.taskId.localeCompare(right.taskId))[0];
      if (!next) break;
      this._startTask(next);
    }
  }

  _startTask(task) {
    if (task.pendingStart) {
      this._startRound(task, null);
      return;
    }
    this._startRound(task, this.pendingInputs(task)[0] ?? null);
  }

  _startRound(task, initialInput) {
    const seq = ++this._roundSeq;
    const round = {
      roundId: 'round-' + seq,
      turnId: 'turn-' + seq,
      status: 'running',
      steerIds: new Set(),
      inTool: false,
      permission: false,
      extras: Boolean(initialInput?.extras),
      cancelRequested: false,
      interrupting: false,
      finished: false,
      queueRequestId: initialInput?.queueRequestId ?? 'task-start',
    };
    task.currentRound = round;
    task.roundInputId = null;
    task.state = 'running';
    task.error = null;
    task.pendingStart = false;
    if (initialInput) {
      initialInput.state = 'submitted';
      initialInput.turnId = round.turnId;
      initialInput.queueItemId = 'queue-' + initialInput.inputId;
      task.roundInputId = initialInput.inputId;
      this._event({
        type: 'message.user', taskId: task.taskId, roundId: round.roundId, kind: 'user',
        turnId: round.turnId, messageId: 'user-' + round.turnId, text: initialInput.content,
      });
    }
    this._event({ type: 'round.started', taskId: task.taskId, roundId: round.roundId, turnId: round.turnId });
  }

  _canSteer(task, round, input) {
    return Boolean(
      round && task.state === 'running' && this.liveSteering && round.turnId &&
      !round.permission && !round.extras && !round.cancelRequested && !round.interrupting && !round.finished &&
      !round.queueRequestId.startsWith('resume-read-') && !round.queueRequestId.startsWith('peer-wake-') &&
      input && !input.extras && input.queueRequestId.startsWith('task-append-'),
    );
  }

  append({ taskId, requestId, text, quote, file, interruptVersion, preferSteering = false, expectedVersion } = {}) {
    const task = this._task(taskId);
    const id = requestId === undefined || requestId === null || requestId === ''
      ? 'auto-' + (++this._requestSeq)
      : requestId;
    if (typeof id !== 'string' || !id || id.length > TASK_LIMITS.requestId) {
      throw failure('bunny_task_invalid', 'bad requestId');
    }
    if (typeof text !== 'string' || !text.trim() || text.length > TASK_LIMITS.text) {
      throw failure('invalid_field', 'bad text');
    }
    const content = text.trim();
    const normalizedQuote = normalizeQuote(quote);
    const normalizedFile = file && typeof file === 'object' ? { ...file } : (file ?? null);
    const extras = Boolean(normalizedQuote || normalizedFile);
    const payloadKey = JSON.stringify({ content, quote: normalizedQuote ?? null, file: normalizedFile });
    const key = taskId + '\u0000' + id;
    const existing = this._requestIndex.get(key);
    if (existing) {
      if (existing.payloadKey === payloadKey) return { ...existing.result, reused: true };
      throw failure('bunny_task_invalid', 'requestId payload mismatch');
    }
    if (task.state === 'cancelled' || ['cancelled', 'taken_over'].includes(task.completion?.state)) {
      throw failure('bunny_task_cancelled');
    }
    if (this.pendingCount(task) >= this.maxPendingInputs) throw failure('bunny_task_busy');

    const activeHere = Boolean(task.currentRound);
    const running = task.state === 'running';
    const immediate = Boolean(interruptVersion) && activeHere && running && this.version(taskId) === interruptVersion;
    const soft = preferSteering === true && Boolean(expectedVersion) && activeHere && running;

    const input = {
      inputId: 'in-' + (++this._inputSeq),
      requestId: id,
      kind: 'append',
      content,
      quote: normalizedQuote ?? null,
      file: normalizedFile,
      extras,
      state: 'pending',
      queueRequestId: 'task-append-' + id,
      queueItemId: null,
      createdAtMs: this.events.length,
    };
    task.inputs.push(input);
    if (!WAITING_TASK_STATES.has(task.state)) {
      task.state = activeHere ? 'running' : 'queued';
      task.error = null;
    }

    const base = { ok: true, requestId: id, inputId: input.inputId, kind: 'append', reused: false };
    const store = (result) => {
      this._requestIndex.set(key, { payloadKey, result });
      return result;
    };

    if (immediate || soft) {
      const round = task.currentRound;
      if (this._canSteer(task, round, input)) {
        round.steerIds.add(input.inputId);
        return store({ ...base, advanced: true, steering: 'pending' });
      }
      if (!immediate || round.permission) {
        return store({ ...base, advanced: false, steering: false });
      }
      const snapshotVersion = this.version(taskId);
      const pending = this.pendingInputs(task);
      const index = pending.findIndex((candidate) => candidate.inputId === input.inputId);
      try {
        this.interrupt({ taskId, version: snapshotVersion, advance: true, index });
        return store({ ...base, advanced: true });
      } catch {
        return store({ ...base, advanced: false });
      }
    }

    this.pump();
    return store({ ...base, advanced: false, steering: false });
  }

  takeSteering(taskId) {
    const task = this._task(taskId);
    const round = task.currentRound;
    if (!round?.steerIds?.size || !round.turnId || task.state !== 'running' ||
        round.finished || round.cancelRequested || round.interrupting || round.inTool) {
      return [];
    }
    const items = this.pendingInputs(task).filter((input) => round.steerIds.has(input.inputId));
    for (const item of items) {
      item.state = 'submitted';
      item.turnId = round.turnId;
      item.queueItemId = 'queue-' + item.inputId;
      item.steeringTurnId = round.turnId;
      this._event({
        type: 'message.user', taskId: task.taskId, roundId: round.roundId, kind: 'steering',
        turnId: round.turnId, messageId: 'steering-' + item.inputId, text: item.content,
      });
    }
    round.steerIds.clear();
    return items.map((item) => item.content);
  }

  beginTool(taskId) {
    const round = this._task(taskId).currentRound;
    if (round) round.inTool = true;
  }

  endTool(taskId) {
    const round = this._task(taskId).currentRound;
    if (round) round.inTool = false;
  }

  finishRound(taskId, { status = 'completed' } = {}) {
    const task = this._task(taskId);
    const round = task.currentRound;
    if (task.state !== 'running' || !round || round.finished) throw failure('bunny_task_invalid', 'no active round');
    round.finished = true;
    round.status = status === 'completed' ? 'completed' : status;
    for (const input of task.inputs) {
      if (input.state === 'submitted' && input.turnId === round.turnId) input.state = 'done';
    }
    this._event({ type: 'round.ended', taskId, roundId: round.roundId, turnId: round.turnId, status });
    if (status !== 'completed') {
      task.state = 'failed';
      task.error = 'model_failed';
      task.currentRound = null;
      task.roundInputId = null;
      this._event({ type: 'task.ended', taskId, state: 'failed', error: task.error });
      this.pump();
      return { ok: true, state: task.state };
    }
    const next = this.pendingInputs(task)[0] ?? null;
    if (next) {
      this._startRound(task, next);
      return { ok: true, state: task.state, nextRound: task.currentRound.roundId };
    }
    task.state = 'completed';
    task.error = null;
    task.currentRound = null;
    task.roundInputId = null;
    this._event({ type: 'task.ended', taskId, state: 'completed' });
    this.pump();
    return { ok: true, state: task.state };
  }

  // Mirrors mobile finishRound when a completed run carries an ask/permission:
  // the round ends (state -> waiting_*), releaseSlot() drops it from rounds and
  // pumpLocked() starts the next queued task; the waiting task keeps no round.
  setWaiting(taskId, { kind = 'ask', requestId } = {}) {
    const task = this._task(taskId);
    const round = task.currentRound;
    if (task.state !== 'running' || !round) throw failure('bunny_task_invalid', 'no active round');
    const reqId = requestId ?? 'req-' + (++this._requestSeq);
    round.finished = true;
    round.status = 'completed';
    for (const input of task.inputs) {
      if (input.state === 'submitted' && input.turnId === round.turnId) input.state = 'done';
    }
    task.request = { requestId: reqId, kind, status: 'pending' };
    task.requestId = reqId;
    task.state = kind === 'permission' ? 'waiting_approval' : 'waiting_answer';
    task.currentRound = null;
    task.roundInputId = null;
    this._event({ type: 'round.ended', taskId, roundId: round.roundId, turnId: round.turnId, status: 'completed' });
    this._event({ type: 'request.created', taskId, requestId: reqId, kind });
    this.pump();
    return task;
  }

  // Mirrors resolveAnswer/resolvePermission: insert a pending input, set state
  // queued, then pumpLocked() starts a new round only when a slot is free.
  resolveWaiting(taskId, outcome = 'answered', { text = '已答复' } = {}) {
    const task = this._task(taskId);
    if (!WAITING_TASK_STATES.has(task.state)) throw failure('bunny_task_invalid', 'task not waiting');
    const request = task.request;
    const kind = request?.kind ?? 'ask';
    if (request) request.status = outcome;
    this._event({ type: 'request.resolved', taskId, requestId: task.requestId, status: outcome });
    if (outcome === 'answered') {
      const input = {
        inputId: 'in-' + (++this._inputSeq),
        requestId: null,
        kind: kind === 'permission' ? 'permission' : 'answer',
        content: kind === 'permission' ? '允许该操作，请继续。' : String(text),
        quote: null,
        file: null,
        extras: false,
        state: 'pending',
        queueRequestId: 'task-' + (kind === 'permission' ? 'permission' : 'answer') + '-' + (task.requestId ?? 'req'),
        queueItemId: null,
        requestRef: task.requestId,
        createdAtMs: this.events.length,
      };
      if (kind === 'permission') input.permissionJson = JSON.stringify({ requestId: task.requestId, allow: true });
      task.inputs.push(input);
      task.state = 'queued';
      task.error = null;
      task.requestId = null;
      task.currentRound = null;
      task.roundInputId = null;
      this.pump();
      return { ok: true, state: task.state };
    }
    task.state = 'failed';
    task.error = outcome === 'expired' ? 'permission_expired' : 'bunny_task_request_unavailable';
    task.currentRound = null;
    task.roundInputId = null;
    task.requestId = null;
    this._event({ type: 'task.ended', taskId, state: 'failed', error: task.error });
    this.pump();
    return { ok: true, state: task.state };
  }

  _holdAppends(task) {
    for (const input of task.inputs) {
      if (input.state === 'pending' && input.kind === 'append') input.state = 'held';
    }
  }

  _cancelPendingInputs(task) {
    let count = 0;
    for (const input of task.inputs) {
      if (input.state === 'pending') {
        input.state = 'cancelled';
        count += 1;
      }
    }
    return count;
  }

  _abortRunningRound(task, round, reason) {
    round.finished = true;
    round.status = 'aborted';
    round.abortedReason = reason;
    for (const input of task.inputs) {
      if (input.state === 'submitted' && input.turnId === round.turnId) input.state = 'failed';
    }
    task.currentRound = null;
    task.roundInputId = null;
    this._event({
      type: 'round.aborted', taskId: task.taskId, roundId: round.roundId,
      turnId: round.turnId, reason,
    });
  }

  interrupt({ taskId, version, advance = false, index = 0 } = {}) {
    const task = this._task(taskId);
    if (typeof version !== 'string' || !version || typeof advance !== 'boolean') {
      throw failure('bunny_task_invalid', 'bad interrupt input');
    }
    if (version !== this.version(taskId)) throw failure('version_conflict');
    if (!advance && ['failed', 'stopped', 'completed', 'cancelled'].includes(task.state)) {
      throw failure('version_conflict');
    }

    if (advance) {
      const combined = [...this.pendingInputs(task), ...this.heldInputs(task)];
      const candidate = combined[index];
      if (candidate && candidate.state === 'held') {
        if (!['failed', 'stopped', 'completed'].includes(task.state) || task.currentRound) {
          throw failure('version_conflict');
        }
        candidate.state = 'pending';
        task.state = 'queued';
        task.error = null;
        this.pump();
        return { ok: true, state: task.state, resumed: 'held' };
      }
    }

    if (task.state === 'running' && task.currentRound) {
      const round = task.currentRound;
      if (!round.turnId || round.finished || round.interrupting) throw failure('version_conflict');
      const pending = this.pendingInputs(task);
      const target = advance ? pending[index] : null;
      if (advance && (!target || round.permission || pending.length === 0)) {
        throw failure('version_conflict');
      }
      if (target && !target.extras && target.queueRequestId.startsWith('task-append-') &&
          this._canSteer(task, round, target)) {
        round.steerIds.add(target.inputId);
        return { ok: true, state: task.state, steering: 'pending' };
      }
      this._abortRunningRound(task, round, 'user_stop');
      if (!advance) {
        task.state = 'stopped';
        task.error = null;
        this._holdAppends(task);
        this._cancelPendingInputs(task);
        this._event({ type: 'task.ended', taskId, state: 'stopped', reason: 'stop' });
        this.pump();
        return { ok: true, state: 'stopped' };
      }
      if (index !== 0) {
        const position = task.inputs.indexOf(target);
        if (position > 0) {
          task.inputs.splice(position, 1);
          task.inputs.unshift(target);
        }
      }
      task.state = 'queued';
      task.error = null;
      this._event({ type: 'round.advanced', taskId, roundId: round.roundId });
      this.pump();
      return { ok: true, state: task.state, advanced: true };
    }

    if (advance) throw failure('version_conflict');
    task.pendingStart = false;
    if (task.request && ['pending', 'skipped'].includes(task.request.status)) {
      task.request.status = 'cancelled';
      this._event({ type: 'request.resolved', taskId, requestId: task.request.requestId, status: 'cancelled' });
    }
    task.requestId = null;
    this._holdAppends(task);
    this._cancelPendingInputs(task);
    task.state = 'stopped';
    task.error = null;
    task.currentRound = null;
    task.roundInputId = null;
    this._event({ type: 'task.ended', taskId, state: 'stopped' });
    this.pump();
    return { ok: true, state: 'stopped' };
  }

  cancelTask(taskId) {
    const task = this._task(taskId);
    if (task.state === 'cancelled') {
      if (!['cancelled', 'taken_over'].includes(task.completion?.state)) {
        task.completion = { state: 'cancelled', by: 'user', at: 0, reason: 'cancelled' };
      }
      return { ok: true, state: 'cancelled', reused: true, stop: 'none' };
    }
    if (['completed', 'failed', 'stopped'].includes(task.state)) {
      return { ok: true, state: task.state, reused: true, stop: 'none' };
    }
    const round = task.currentRound;
    const cancelledInputs = this._cancelPendingInputs(task);
    if (task.request && ['pending', 'skipped'].includes(task.request.status)) {
      task.request.status = 'cancelled';
      this._event({ type: 'request.resolved', taskId, requestId: task.request.requestId, status: 'cancelled' });
    }
    task.requestId = null;
    task.state = 'cancelled';
    task.error = null;
    if (!['cancelled', 'taken_over'].includes(task.completion?.state)) {
      task.completion = { state: 'cancelled', by: 'user', at: 0, reason: 'cancelled' };
    }
    this._event({ type: 'task.ended', taskId, state: 'cancelled', reason: 'user' });
    let stop = 'none';
    if (round) {
      round.cancelRequested = true;
      this._abortRunningRound(task, round, 'user_stop');
      stop = 'aborted';
    }
    this.pump();
    return { ok: true, state: 'cancelled', reused: false, stop, cancelledInputs };
  }

  // Mirrors bunny-task-scheduler.mjs recover(). Called on a controller
  // restored from exportState(); no live model/tool request is replayed.
  restoreAfterRestart({ turnStatus = {}, resumeReadOnly = () => false } = {}) {
    const summary = { completed: 0, failed: 0, stopped: 0, waiting: 0, cleanedQueue: 0, resumed: 0 };
    for (const task of this.tasks.values()) {
      for (const input of task.inputs) {
        if (input.state === 'submitting') input.state = 'pending';
      }
    }

    for (const task of [...this.tasks.values()]) {
      if (task.state !== 'running') continue;
      const round = task.currentRound;
      if (!round) {
        task.state = 'failed';
        task.error = 'bunny_task_interrupted';
        summary.failed += 1;
        this._event({ type: 'task.ended', taskId: task.taskId, state: 'failed', error: task.error, recovered: true });
        continue;
      }
      const turnId = round.turnId;
      const actual = turnStatus[turnId];
      let steered = 0;
      for (const input of task.inputs) {
        if (input.state === 'submitted' && input.steeringTurnId === turnId) {
          input.state = actual === 'completed' ? 'done' : 'failed';
          steered += 1;
        }
      }
      const input = task.inputs.find((item) => item.inputId === task.roundInputId);
      if (input && input.queueItemId && actual !== 'completed') summary.cleanedQueue += 1;
      if (input) input.state = actual === 'completed' ? 'done' : 'failed';
      const pendingNow = this.pendingInputs(task).length;
      const canResume = steered === 0 && actual === 'failed' && turnId && !task.requestId &&
        !task.pendingStart && !task.completion && !input?.extras && !input?.permissionJson &&
        (!input || input.kind === 'append') && pendingNow === 0 && resumeReadOnly(task.taskId, turnId);
      if (canResume) {
        const queueRequestId = 'resume-read-' + task.taskId + '-' + turnId;
        const exists = task.inputs.some((item) => item.queueRequestId === queueRequestId);
        if (!exists) {
          task.inputs.push({
            inputId: 'in-' + (++this._inputSeq),
            requestId: null,
            kind: 'append',
            content: '[系统恢复] 上轮在只读分析时中断。根据原任务核对已有结果并汇报。需要新操作时请询问用户。本条不是用户授权。',
            quote: null,
            file: null,
            extras: false,
            state: 'pending',
            queueRequestId,
            queueItemId: null,
            requestRef: turnId,
            createdAtMs: 0,
          });
          task.state = 'queued';
          task.error = null;
          task.requestId = null;
          task.currentRound = null;
          task.roundInputId = null;
          task.pendingStart = false;
          summary.resumed += 1;
          continue;
        }
      }
      let next;
      if (actual === 'completed') {
        next = { state: 'completed', error: null };
        summary.completed += 1;
      } else if (actual === 'aborted') {
        next = { state: 'stopped', error: null };
        summary.stopped += 1;
      } else {
        next = { state: 'failed', error: 'bunny_task_interrupted' };
        summary.failed += 1;
      }
      if (actual !== 'completed') this._holdAppends(task);
      task.state = next.state;
      task.error = next.error;
      task.requestId = null;
      task.currentRound = null;
      task.roundInputId = null;
      task.pendingStart = false;
      this._event({
        type: 'task.ended', taskId: task.taskId, state: next.state,
        ...(next.error ? { error: next.error } : {}), recovered: true, turnId,
      });
    }

    for (const task of [...this.tasks.values()]) {
      if (!WAITING_TASK_STATES.has(task.state)) continue;
      const request = task.request;
      const pending = this.pendingInputs(task);
      const failLost = (error) => {
        this._holdAppends(task);
        summary.failed += 1;
        task.state = 'failed';
        task.error = error;
        task.requestId = null;
        task.currentRound = null;
        task.roundInputId = null;
        this._event({ type: 'task.ended', taskId: task.taskId, state: 'failed', error, recovered: true });
      };
      if (!request) {
        if (pending.length) {
          task.state = 'queued';
          task.error = null;
          task.requestId = null;
          task.currentRound = null;
          task.roundInputId = null;
        } else {
          failLost('bunny_task_request_unavailable');
        }
        continue;
      }
      if ((request.kind === 'ask' && (request.status === 'pending' || request.status === 'skipped')) ||
          (request.kind === 'permission' && request.status === 'pending')) {
        summary.waiting += 1;
        task.currentRound = null;
        task.roundInputId = null;
        continue;
      }
      if (request.status === 'answered' && pending.length > 0) {
        task.state = 'queued';
        task.error = null;
        task.requestId = null;
        task.currentRound = null;
        task.roundInputId = null;
        continue;
      }
      if (request.kind === 'permission' && request.status === 'expired') {
        failLost('permission_expired');
        continue;
      }
      failLost('bunny_task_request_unavailable');
    }

    this.pump();
    return summary;
  }

  exportState() {
    return {
      capacity: this.capacity === Infinity ? null : this.capacity,
      maxPendingInputs: this.maxPendingInputs,
      liveSteering: this.liveSteering,
      seq: this._requestSeq,
      inputSeq: this._inputSeq,
      roundSeq: this._roundSeq,
      tasks: [...this.tasks.values()].map((task) => ({
        taskId: task.taskId,
        orderMs: task.orderMs,
        state: task.state,
        error: task.error,
        pendingStart: task.pendingStart,
        completion: task.completion ? { ...task.completion } : null,
        requestId: task.requestId,
        request: task.request ? { ...task.request } : null,
        roundInputId: task.roundInputId,
        currentRound: task.currentRound ? {
          roundId: task.currentRound.roundId,
          turnId: task.currentRound.turnId,
          status: task.currentRound.status,
          inTool: task.currentRound.inTool,
          permission: task.currentRound.permission,
          extras: task.currentRound.extras,
          cancelRequested: task.currentRound.cancelRequested,
          interrupting: task.currentRound.interrupting,
          finished: task.currentRound.finished,
          queueRequestId: task.currentRound.queueRequestId,
        } : null,
        inputs: task.inputs.map((input) => ({ ...input })),
      })),
    };
  }

  static fromState(state) {
    const controller = new QueueController({
      capacity: state.capacity === null || state.capacity === undefined ? Infinity : state.capacity,
      maxPendingInputs: state.maxPendingInputs,
      liveSteering: state.liveSteering,
    });
    controller._requestSeq = state.seq ?? 0;
    controller._inputSeq = state.inputSeq ?? 0;
    controller._roundSeq = state.roundSeq ?? 0;
    for (const task of state.tasks ?? []) {
      const copy = JSON.parse(JSON.stringify(task));
      if (copy.currentRound) copy.currentRound.steerIds = new Set();
      controller.tasks.set(copy.taskId, copy);
    }
    return controller;
  }
}
