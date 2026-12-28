// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  foldTaskActivity, resolveTranscriptDisplayMode, boundThinkingPreview,
  previewLineLimit, resolveOutgoingFold, createFoldMemory,
  buildPluginId, serializePluginMention, parsePluginMentions,
  detectPluginReferences, displayPluginMentions, taskHasUnread,
  advanceTaskSeenSeq, saveReadState, sessionObservedThrough,
} from '../model/experience.mjs';

test('task activity folding merges only contiguous thinking/tool items', () => {
  const items = [
    { kind: 'thinking', text: 'a' },
    { kind: 'tool', name: 'read', status: 'completed' },
    { kind: 'tool', name: 'bash', status: 'failed' },
    { kind: 'message', role: 'assistant' },
    { kind: 'thinking', text: 'b' },
    { kind: 'artifact', name: 'file.txt' },
  ];
  const groups = foldTaskActivity(items);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].type, 'activity');
  assert.equal(groups[0].thoughts, 1);
  assert.equal(groups[0].tools, 2);
  assert.equal(groups[0].failed, 1);
  assert.equal(groups[0].items.length, 3);
  assert.equal(groups[1].type, 'item');
  assert.equal(groups[1].item.kind, 'message');
  assert.equal(groups[2].type, 'activity');
  assert.equal(groups[2].thoughts, 1);
  assert.equal(groups[2].tools, 0);
  assert.equal(groups[3].type, 'item');
  assert.deepEqual(foldTaskActivity([]), []);
});

test('transcript display modes keep messages expanded and preview tools/thinking', () => {
  assert.equal(resolveTranscriptDisplayMode({ kind: 'user' }), 'expanded');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'assistant' }), 'expanded');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'thinking', content: 'reasoning' }), 'preview');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'thinking', content: '   ' }), 'collapsed');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'running' }), 'preview');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'failed' }), 'preview');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'succeeded', structuredPreview: true }), 'collapsed');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'succeeded', detail: 'out' }), 'preview');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'succeeded', detail: '  ' }), 'collapsed');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'tool', status: 'running', displayMode: 'collapsed' }), 'collapsed');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'thinking', content: 'x', expanded: true }), 'expanded');
  assert.equal(resolveTranscriptDisplayMode({ kind: 'thinking', content: 'x', expanded: false }), 'collapsed');
});

test('thinking preview bounds 2000 chars without splitting surrogate pairs', () => {
  const tail = boundThinkingPreview('a'.repeat(2500) + 'end');
  assert.equal(tail.length, 2000);
  assert.equal(tail.endsWith('end'), true);
  const head = boundThinkingPreview('start' + 'b'.repeat(2500), 'head');
  assert.equal(head.length, 2000);
  assert.equal(head.startsWith('start'), true);

  const headSplit = boundThinkingPreview('a'.repeat(1999) + '😀' + 'b', 'head');
  assert.equal(headSplit.length, 1999);
  const tailSplit = boundThinkingPreview('b' + '😀' + 'a'.repeat(1999), 'tail');
  assert.equal(tailSplit.length, 1999);
  assert.equal(boundThinkingPreview('short'), 'short');
});

test('preview line limits default to 8 failed and 3 otherwise', () => {
  assert.equal(previewLineLimit({ status: 'failed' }), 8);
  assert.equal(previewLineLimit({ status: 'running' }), 3);
  assert.equal(previewLineLimit({ status: 'succeeded' }), 3);
  const def = { running: 2, completed: 1, failed: 9 };
  assert.equal(previewLineLimit({ status: 'running', previewLines: def }), 2);
  assert.equal(previewLineLimit({ status: 'succeeded', previewLines: def }), 1);
  assert.equal(previewLineLimit({ status: 'failed', previewLines: def }), 9);
});

test('only outgoing user bubbles fold over 8 lines and fold state is memory-only', () => {
  assert.deepEqual(resolveOutgoingFold({ role: 'user', renderedLines: 9 }), { foldable: true, expanded: false });
  assert.deepEqual(resolveOutgoingFold({ role: 'user', renderedLines: 9, expanded: true }), { foldable: true, expanded: true });
  assert.deepEqual(resolveOutgoingFold({ role: 'user', renderedLines: 8 }), { foldable: false, expanded: true });
  assert.deepEqual(resolveOutgoingFold({ role: 'assistant', renderedLines: 100 }), { foldable: false, expanded: true });

  const memory = createFoldMemory();
  memory.toggle('m1');
  assert.equal(memory.isExpanded('m1'), true);
  assert.equal(memory.size(), 1);
  const rebuilt = createFoldMemory();
  assert.equal(rebuilt.isExpanded('m1'), false);
  memory.reset();
  assert.equal(memory.size(), 0);
});

test('plugin mention serialize/parse roundtrip preserves identity and sanitizes label', () => {
  assert.equal(buildPluginId(' MyPlugin ', 'local'), 'MyPlugin@local');
  assert.throws(() => buildPluginId('x', 'unknown'));
  assert.throws(() => buildPluginId(' ', 'local'));
  const serialized = serializePluginMention('my@local', '@My [Label]\nName');
  assert.equal(serialized.startsWith('[@My'), true);
  assert.equal(serialized.includes('plugin://my%40local'), true);
  assert.equal(serialized.includes('\n'), false);
  assert.equal(serialized.includes('['), true);
  const parsed = parsePluginMentions('prefix ' + serialized + ' suffix');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].pluginId, 'my@local');
  assert.equal(parsed[0].label.startsWith('@My'), true);
  assert.equal(parsed[0].label.includes('['), false);
  assert.equal(parsed[0].label.length <= 257, true);
  assert.equal(parsed[0].start, 7);
  assert.equal(parsed[0].end, 7 + serialized.length);
});

test('plugin mention parser skips malformed, control-char and oversized ids', () => {
  const text = [
    '[@A](plugin://a%40local)',
    '[@Bad](plugin://%E0%A4%A)',
    '[@Ctl](plugin://x%00y)',
    '[@Empty](plugin://)',
    '[@Long](plugin://' + 'a'.repeat(513) + ')',
    '[@Ok](plugin://ok%40builtin)',
  ].join(' ');
  const mentions = parsePluginMentions(text);
  assert.deepEqual(mentions.map((mention) => mention.pluginId), ['a@local', 'ok@builtin']);
  assert.deepEqual(parsePluginMentions('none'), []);
  assert.deepEqual(parsePluginMentions(null), []);
});

test('plugin reference detection prefers linked ids and plain names only when unique', () => {
  const plugins = [
    { pluginId: 'foo@local', name: 'Foo' },
    { pluginId: 'bar@local', name: 'Bar' },
    { pluginId: 'dup1@official', name: 'Dup' },
    { pluginId: 'dup2@official', name: 'Dup' },
  ];
  const text = 'please @foo and @Dup and [@Other](plugin://bar%40local)';
  const found = detectPluginReferences(text, plugins);
  assert.deepEqual(found.map((plugin) => plugin.pluginId), ['foo@local', 'bar@local']);

  assert.deepEqual(detectPluginReferences('x@foo', plugins), []);
  assert.deepEqual(detectPluginReferences('hi @FOO', plugins).map((plugin) => plugin.pluginId), ['foo@local']);
  assert.deepEqual(detectPluginReferences('[@Foo](plugin://missing%40local)', plugins), []);
  assert.deepEqual(detectPluginReferences('nothing here', plugins), []);
  assert.deepEqual(detectPluginReferences(text, []), []);
});

test('display plugin mentions shows labels while keeping original edit text', () => {
  const original = 'see [@My Label](plugin://x%40local)!';
  assert.equal(displayPluginMentions(original), 'see @My Label!');
  assert.equal(original, 'see [@My Label](plugin://x%40local)!');
  assert.equal(displayPluginMentions('plain'), 'plain');
});

test('task unread compares latestSeq to seenSeq and seen only increases', () => {
  assert.equal(taskHasUnread({ latestSeq: 10, seenSeq: 9 }), true);
  assert.equal(taskHasUnread({ latestSeq: 10, seenSeq: 10 }), false);
  assert.equal(taskHasUnread({ latestSeq: 0, seenSeq: 0 }), false);
  assert.equal(taskHasUnread({}), false);
  assert.equal(advanceTaskSeenSeq(5, 3), 5);
  assert.equal(advanceTaskSeenSeq(5, 9), 9);
  assert.equal(advanceTaskSeenSeq(undefined, 2), 2);
});

test('official read state resolves optimistic revision conflicts and first save lands', () => {
  const first = saveReadState(null, {
    userId: 'u1', sessionId: 's1', stateJson: '{"anchors":[]}', baseRevision: 0, observedThroughMs: 100, nowMs: 10,
  });
  assert.equal(first.conflict, false);
  assert.equal(first.state.revision, 1);
  assert.equal(first.state.observedThroughMs, 100);

  const stale = saveReadState(first.state, {
    userId: 'u1', sessionId: 's1', stateJson: '{"anchors":[1]}', baseRevision: 0, observedThroughMs: 200, nowMs: 20,
  });
  assert.equal(stale.conflict, true);
  assert.equal(stale.state, first.state);

  const retried = saveReadState(stale.state, {
    userId: 'u1', sessionId: 's1', stateJson: '{"anchors":[1]}', baseRevision: 1, observedThroughMs: 200, nowMs: 20,
  });
  assert.equal(retried.conflict, false);
  assert.equal(retried.state.revision, 2);
  assert.equal(retried.state.stateJson, '{"anchors":[1]}');

  const firstWithOddBase = saveReadState(null, {
    userId: 'u1', sessionId: 's2', stateJson: '{}', baseRevision: 5,
  });
  assert.equal(firstWithOddBase.conflict, false);
  assert.equal(firstWithOddBase.state.revision, 1);
  assert.equal(firstWithOddBase.state.observedThroughMs, 0);

  assert.throws(() => saveReadState(null, { userId: 'u', sessionId: 's', stateJson: '{}', baseRevision: -1 }));
  assert.throws(() => saveReadState(null, { userId: '', sessionId: 's', stateJson: '{}', baseRevision: 0 }));
  assert.throws(() => saveReadState(null, { userId: 'u', sessionId: 's', stateJson: '{}', baseRevision: 0, observedThroughMs: -1 }));
});

test('session observedThroughMs is the max across accounts', () => {
  assert.equal(sessionObservedThrough([
    { observedThroughMs: 100 }, { observedThroughMs: 250 }, { observedThroughMs: -1 }, null,
  ]), 250);
  assert.equal(sessionObservedThrough([]), 0);
});
