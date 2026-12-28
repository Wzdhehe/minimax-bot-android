// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeQuote, buildReplyQuote, quoteFingerprint, markQuoteDeleted,
  cleanQuoteOnRetry, formatQuotedForModel, serializeSessionReference,
  parseSessionReference, formatBunnyLink, parseBunnyLink, stripBunnyLinks,
  bunnyLinksInText, splitMarkdownProtectedSegments,
} from '../model/quotes.mjs';

test('normalizeQuote mirrors mobile quoteOf bounds and trimming', () => {
  assert.equal(normalizeQuote(undefined), undefined);
  assert.equal(normalizeQuote(null), undefined);
  assert.deepEqual(normalizeQuote({ role: 'user', text: '  hi  ', messageId: 'm1' }), { role: 'user', text: 'hi' });
  assert.deepEqual(normalizeQuote({ role: 'assistant', text: 'a'.repeat(16000) }), { role: 'assistant', text: 'a'.repeat(16000) });
  assert.throws(() => normalizeQuote({ role: 'system', text: 'x' }), (error) => error.code === 'invalid_quote');
  assert.throws(() => normalizeQuote({ role: 'user', text: '   ' }), (error) => error.code === 'invalid_field');
  assert.throws(() => normalizeQuote({ role: 'user', text: 'a'.repeat(16001) }), (error) => error.code === 'invalid_field');
  assert.throws(() => normalizeQuote('text'), (error) => error.code === 'invalid_quote');
});

test('buildReplyQuote stores only role/text and retry strips extra fields', () => {
  const built = buildReplyQuote({ role: 'user', text: '  keep spacing ', messageId: 'm1', extra: 1 });
  assert.deepEqual(built, { role: 'user', text: '  keep spacing ' });
  assert.throws(() => buildReplyQuote({ role: 'tool', text: 'x' }), (error) => error.code === 'invalid_quote');
  assert.throws(() => buildReplyQuote({ role: 'user', text: '' }), (error) => error.code === 'invalid_field');

  const cleaned = cleanQuoteOnRetry({ role: 'user', text: ' hi ', quoteDeleted: true, messageId: 'm1' });
  assert.deepEqual(cleaned, { role: 'user', text: ' hi ' });
  assert.equal(normalizeQuote(cleaned).text, 'hi');
  assert.equal(cleanQuoteOnRetry(undefined), undefined);
});

test('quoteFingerprint cleanup marks matching copies but not the deleted row', () => {
  assert.equal(quoteFingerprint({ role: 'user', text: '  hi ' }), 'user\nhi');
  const target = { role: 'user', text: 'hi' };
  const rows = [
    { id: 'm1', quote: { role: 'user', text: ' hi ' } },
    { id: 'm2', quote: { role: 'assistant', text: 'hi' } },
    { id: 'm3', meta: { quote: { role: 'user', text: 'hi' } } },
    { id: 'm4', quote: { role: 'user', text: 'other' } },
    { id: 'm5', quote: { role: 'user', text: 'hi' }, quoteDeleted: true },
  ];
  const { rows: next, changedIds } = markQuoteDeleted(rows, target, 'm1');
  assert.deepEqual(changedIds, ['m3']);
  assert.equal(next[0].quoteDeleted, undefined);
  assert.equal(next[1].quoteDeleted, undefined);
  assert.equal(next[2].quoteDeleted, true);
  assert.equal(next[3].quoteDeleted, undefined);
  assert.equal(next[4].quoteDeleted, true);
});

test('formatQuotedForModel embeds JSON quote with reply marker', () => {
  assert.equal(formatQuotedForModel(undefined), '');
  const text = formatQuotedForModel({ role: 'assistant', text: 'answer' });
  assert.match(text, /^Quoted message: \{"role":"assistant","text":"answer"\}/);
  assert.match(text, /\nReply: \.\.\.$/);
});

test('session reference parses first valid single-line JSON id and ignores other fields', () => {
  assert.deepEqual(parseSessionReference('x <session-reference>{"id":"s1","title":"ignored"}</session-reference> y'), { sessionId: 's1' });
  assert.deepEqual(
    parseSessionReference('<session-reference>{bad json}</session-reference><session-reference>{"id":"s2"}</session-reference>'),
    { sessionId: 's2' },
  );
  assert.deepEqual(parseSessionReference(serializeSessionReference('mvs_abc')), { sessionId: 'mvs_abc' });
  assert.throws(() => serializeSessionReference('a\nb'));
  assert.throws(() => serializeSessionReference(''));
});

test('session reference rejects multiline, non-object, empty or missing id', () => {
  assert.equal(parseSessionReference('prefix <session-reference>{"id":"s1"}\n</session-reference>'), undefined);
  assert.equal(parseSessionReference('<session-reference>[]</session-reference>'), undefined);
  assert.equal(parseSessionReference('<session-reference>"s1"</session-reference>'), undefined);
  assert.equal(parseSessionReference('<session-reference>{"id":""}</session-reference>'), undefined);
  assert.equal(parseSessionReference('<session-reference>{"id":123}</session-reference>'), undefined);
  assert.equal(parseSessionReference('no ref here'), undefined);
  assert.equal(parseSessionReference(null), undefined);
});

test('bunny links parse and format only task|space|cron with safe ids', () => {
  assert.equal(formatBunnyLink({ kind: 'task', id: 'mvs_1-a' }), '#bunny/task/mvs_1-a');
  assert.deepEqual(parseBunnyLink('#bunny/space/sp_1'), { kind: 'space', id: 'sp_1' });
  assert.deepEqual(parseBunnyLink('#bunny/cron/cr1'), { kind: 'cron', id: 'cr1' });
  assert.equal(parseBunnyLink('#bunny/other/x'), undefined);
  assert.equal(parseBunnyLink('#bunny/task/'), undefined);
  assert.equal(parseBunnyLink('#bunny/task/a b'), undefined);
  assert.throws(() => formatBunnyLink({ kind: 'other', id: 'x' }));
  assert.throws(() => formatBunnyLink({ kind: 'task', id: 'bad id' }));
});

test('stripBunnyLinks removes targets only outside fenced and inline code', () => {
  const source = [
    'before [任务](#bunny/task/mvs_1) `[x](#bunny/space/sp_1)` after',
    '```md',
    '[block](#bunny/cron/cr_1)',
    '```',
  ].join('\n');
  const stripped = stripBunnyLinks(source);
  assert.match(stripped, /^before 任务 `\[x\]\(#bunny\/space\/sp_1\)` after\n/);
  assert.match(stripped, /\[block\]\(#bunny\/cron\/cr_1\)/);
  assert.equal(stripBunnyLinks('no links'), 'no links');
  assert.equal(stripBunnyLinks('[a \\[b\\]](#bunny/task/t2)'), 'a [b]');
  assert.equal(stripBunnyLinks('[bad](#bunny/other/x)'), '[bad](#bunny/other/x)');
});

test('bunnyLinksInText ignores protected code and preserves order', () => {
  const source = [
    '[one](#bunny/task/t1) `[code](#bunny/task/t2)`',
    '```',
    '[fenced](#bunny/space/s3)',
    '```',
    '[two](#bunny/space/s4) [not](#bunny/task/bad id)',
  ].join('\n');
  assert.deepEqual(bunnyLinksInText(source), [
    { kind: 'task', id: 't1' },
    { kind: 'space', id: 's4' },
  ]);
  assert.deepEqual(bunnyLinksInText('plain'), []);
  assert.deepEqual(bunnyLinksInText(null), []);
  const segments = splitMarkdownProtectedSegments('a `b` c');
  assert.deepEqual(segments.map((segment) => segment.type), ['text', 'protected', 'text']);
});
