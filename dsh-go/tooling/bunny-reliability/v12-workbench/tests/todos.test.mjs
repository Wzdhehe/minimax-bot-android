// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeTodos, normalizeProjectionTodo, createTodoProjectionState,
  applyTodoProjection, clearSettledTodos, clearTodosForTurn,
  isTodoReminderDue, mobileTodoReminder, validateMobileTodoWrite,
  buildTodoUpdatedEvent, emitTodoEventBestEffort, selectVisibleTodos,
  resolveTodoPanel, toggleTodoPanelExpanded, nextExpandedOnItemsChange,
  COMPACT_TODO_LIMIT, TODO_REMINDER_INTERVAL, TODO_STALE_USER_MESSAGES,
} from '../model/todos.mjs';

test('official reminder is due only when active>0, stale users<3, both counters>=10', () => {
  assert.equal(TODO_REMINDER_INTERVAL, 10);
  assert.equal(TODO_STALE_USER_MESSAGES, 3);
  const base = { active: 1, userMessagesSinceTodoWrite: 0, assistantIterationsSinceTodoWrite: 10, assistantIterationsSinceReminder: 10 };
  assert.equal(isTodoReminderDue(base), true);
  assert.equal(isTodoReminderDue({ ...base, active: 0 }), false);
  assert.equal(isTodoReminderDue({ ...base, userMessagesSinceTodoWrite: 2 }), true);
  assert.equal(isTodoReminderDue({ ...base, userMessagesSinceTodoWrite: 3 }), false);
  assert.equal(isTodoReminderDue({ ...base, assistantIterationsSinceTodoWrite: 9 }), false);
  assert.equal(isTodoReminderDue({ ...base, assistantIterationsSinceReminder: 9 }), false);
});

test('TUI projection normalizes items, clears on empty and dedupes identical lists', () => {
  assert.deepEqual(normalizeProjectionTodo({ content: '  step  ', status: 'weird' }), [{ content: 'step', status: 'pending' }]);
  assert.deepEqual(normalizeProjectionTodo({ content: '   ', status: 'pending' }), []);
  assert.deepEqual(normalizeProjectionTodo(null), []);

  const empty = createTodoProjectionState();
  const first = applyTodoProjection(empty, 't1', { todos: [{ content: 'a', status: 'in_progress' }, { content: '', status: 'pending' }] });
  assert.equal(first.changed, true);
  assert.deepEqual(first.state.items, [{ content: 'a', status: 'in_progress' }]);
  assert.equal(first.state.turnId, 't1');

  const same = applyTodoProjection(first.state, 't2', { todos: [{ content: 'a', status: 'in_progress' }] });
  assert.equal(same.changed, false);
  assert.equal(same.state, first.state);

  const ignored = applyTodoProjection(first.state, 't2', { todos: [{ content: ' ', status: 'pending' }] });
  assert.equal(ignored.changed, false);

  const cleared = applyTodoProjection(first.state, 't2', { todos: [] });
  assert.equal(cleared.changed, true);
  assert.deepEqual(cleared.state.items, []);

  const notArray = applyTodoProjection(first.state, 't2', { todos: 'x' });
  assert.equal(notArray.changed, false);
});

test('clearSettled and clearForTurn only fire on their conditions', () => {
  const active = { turnId: 't1', items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'completed' }] };
  assert.equal(clearSettledTodos(active).changed, false);
  const settled = { turnId: 't1', items: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'cancelled' }] };
  assert.equal(clearSettledTodos(settled).changed, true);
  assert.deepEqual(clearSettledTodos(settled).state.items, []);
  assert.equal(clearTodosForTurn(active, 't1').changed, true);
  assert.equal(clearTodosForTurn(active, 't2').changed, false);
});

test('mobile reminder cadence uses 15 iterations/corrected/reconcile with active items', () => {
  const items = [{ content: 'a', status: 'pending' }];
  assert.match(mobileTodoReminder({ iteration: 0, items }), /^Untrusted previous checklist/);
  assert.equal(mobileTodoReminder({ iteration: 1, items }), '');
  assert.match(mobileTodoReminder({ iteration: 1, corrected: true, items }), /Untrusted/);
  assert.match(mobileTodoReminder({ iteration: 1, reconcile: true, items }), /Untrusted/);
  assert.equal(mobileTodoReminder({ iteration: 15, items: [{ content: 'a', status: 'completed' }] }), '');
  assert.match(mobileTodoReminder({ iteration: 15, items }), /Untrusted/);
});

test('mobile validation enforces exact shape, limits, priorities and single in_progress', () => {
  const good = {
    todos: [
      { content: '  step one ', status: 'in_progress', priority: 'high' },
      { content: 'step two', status: 'pending', priority: 'low' },
    ],
  };
  const ok = validateMobileTodoWrite(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.total, 2);
  assert.equal(ok.active, 2);
  assert.equal(ok.todos[0].content, 'step one');

  assert.equal(validateMobileTodoWrite({ todos: [] }).ok, true);
  assert.equal(validateMobileTodoWrite({ todos: [], extra: true }).ok, false);
  assert.equal(validateMobileTodoWrite({ todos: [{ content: 'a', status: 'pending' }] }).ok, false);
  assert.equal(validateMobileTodoWrite({ todos: [{ content: 'a', status: 'pending', priority: 'urgent' }] }).ok, false);
  assert.equal(validateMobileTodoWrite({ todos: [{ content: ' ', status: 'pending', priority: 'low' }] }).ok, false);
  assert.equal(validateMobileTodoWrite({ todos: [{ content: 'a'.repeat(321), status: 'pending', priority: 'low' }] }).ok, false);
  assert.equal(validateMobileTodoWrite({
    todos: [
      { content: 'a', status: 'in_progress', priority: 'high' },
      { content: 'b', status: 'in_progress', priority: 'low' },
    ],
  }).ok, false);
  assert.equal(validateMobileTodoWrite({
    todos: Array.from({ length: 33 }, (_, i) => ({ content: 's' + i, status: 'pending', priority: 'low' })),
  }).ok, false);
  const tooMuchText = Array.from({ length: 13 }, () => ({ content: 'x'.repeat(320), status: 'pending', priority: 'low' }));
  assert.equal(validateMobileTodoWrite({ todos: tooMuchText }).ok, false);
  const maxItems = Array.from({ length: 32 }, (_, i) => ({ content: 's' + i, status: 'pending', priority: 'low' }));
  assert.equal(validateMobileTodoWrite({ todos: maxItems }).ok, true);
});

test('todowrite event envelope uses todo_timestamp_seq and JSON eventType', () => {
  const event = buildTodoUpdatedEvent(1700, 3, [{ content: 'a', status: 'pending', priority: 'high' }]);
  assert.equal(event.msgId, 'todo_1700_3');
  assert.equal(event.msgType, 'SystemEvent');
  assert.deepEqual(JSON.parse(event.content), {
    eventType: 'todo_updated',
    todos: [{ content: 'a', status: 'pending', priority: 'high' }],
  });
});

test('todo side-stream sink failure is best-effort and never throws', async () => {
  const noSink = await emitTodoEventBestEffort(undefined, {});
  assert.equal(noSink.emitted, false);
  const ok = await emitTodoEventBestEffort({ emitTodoUpdated: async () => true }, {});
  assert.equal(ok.emitted, true);
  const soft = await emitTodoEventBestEffort({ emitTodoUpdated: async () => false }, {});
  assert.equal(soft.emitted, false);
  const failed = await emitTodoEventBestEffort({ emitTodoUpdated: async () => { throw new Error('disk full'); } }, {});
  assert.deepEqual(failed, { emitted: false, error: 'disk full' });
});

test('panel selection keeps focus item, recent settled and hides overflow', () => {
  assert.equal(COMPACT_TODO_LIMIT, 3);
  const items = [
    { content: 'A', status: 'completed' },
    { content: 'B', status: 'pending' },
    { content: 'C', status: 'in_progress' },
    { content: 'D', status: 'cancelled' },
    { content: 'E', status: 'pending' },
  ];
  const selected = selectVisibleTodos(items, 3);
  assert.deepEqual(selected.rows.map((item) => item.content), ['A', 'C', 'E']);
  assert.equal(selected.hidden, 2);
  assert.deepEqual(selectVisibleTodos(items, 5), { rows: items, hidden: 0 });

  const compact = resolveTodoPanel(items);
  assert.equal(compact.mode, 'compact');
  assert.equal(compact.hidden, 2);
  const expanded = resolveTodoPanel(items, { expanded: true });
  assert.equal(expanded.mode, 'expanded');
  assert.equal(expanded.rows.length, 5);
});

test('completed panel is a single line and expansion resets on new/completed plans', () => {
  const done = [{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }];
  const panel = resolveTodoPanel(done, { expanded: true });
  assert.equal(panel.mode, 'completed');
  assert.equal(panel.line, '✓ Todo list 2/2 completed');
  assert.equal(resolveTodoPanel([]).mode, 'empty');

  const active = [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }, { content: 'c', status: 'pending' }, { content: 'd', status: 'pending' }];
  assert.equal(resolveTodoPanel(active.slice(0, 3), { expanded: true }).mode, 'compact');
  assert.equal(resolveTodoPanel(active, { expanded: true }).mode, 'expanded');

  assert.equal(toggleTodoPanelExpanded([], false), false);
  assert.equal(toggleTodoPanelExpanded(done, true), false);
  assert.equal(toggleTodoPanelExpanded(active.slice(0, 3), false), false);
  assert.equal(toggleTodoPanelExpanded(active, false), true);
  assert.equal(toggleTodoPanelExpanded(active, true), false);

  const previous = [{ content: 'a', status: 'in_progress' }];
  const next = [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }];
  assert.equal(nextExpandedOnItemsChange(previous, next, true), true);
  assert.equal(nextExpandedOnItemsChange(previous, [{ content: 'x', status: 'pending' }], true), false);
  assert.equal(nextExpandedOnItemsChange(previous, [{ content: 'a', status: 'completed' }], true), false);
  assert.equal(nextExpandedOnItemsChange(previous, [], true), false);
});

test('summarizeTodos counts active as non-settled', () => {
  assert.deepEqual(summarizeTodos([
    { status: 'pending' }, { status: 'in_progress' }, { status: 'completed' }, { status: 'cancelled' },
  ]), { total: 4, active: 2, completed: 1, cancelled: 1 });
});
