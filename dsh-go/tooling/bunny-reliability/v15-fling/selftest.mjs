#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText, extractJsonLines, stats, aggregateRuns, summarizeAcceptance } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
assert.equal(stats([3, 1, 2, 4, 5]).median, 3);
assert.deepEqual(stats([3, 1, 2, 4]).median, 2.5);
assert.equal(stats([]).n, 0);
const red = redactText('token=abc123 secret: xyz Bearer abcdefgh1234 sk-testtesttest file=/tmp/abc', { '/tmp/abc': '<TEMP>/abc' });
assert(!/abc123|xyz|abcdefgh1234|sk-testtesttest|\/tmp\/abc/.test(red), 'redaction must remove values and temp paths: ' + red);
const parsed = extractJsonLines('log line\nV15FLING {"kind":"run","scale":1000,"warmup":false,"values":[1]}\nV15FLING {"kind":"run","scale":1000,"warmup":true}\nV15FLING {broken');
assert.equal(parsed.rows.length, 2);
assert.equal(parsed.errors.length, 1);
const agg = aggregateRuns([
  { kind: 'run', scenario: 'main', page: 'main', variant: 'mixed', scale: 1000, warmup: true, coldHostMs: 99 },
  { kind: 'run', scenario: 'main', page: 'main', variant: 'mixed', scale: 1000, warmup: false, repeat: 0, coldHostMs: 10, phases: { slow: { wallMs: 1, simMs: 640, gptMarkdownBuilds: 2 } }, total: { gptMarkdownBuilds: 5 } },
  { kind: 'run', scenario: 'main', page: 'main', variant: 'mixed', scale: 1000, warmup: false, repeat: 1, coldHostMs: 20, phases: { slow: { wallMs: 3, simMs: 640, gptMarkdownBuilds: 4 } }, total: { gptMarkdownBuilds: 7 } },
]);
assert.equal(agg.measuredRows, 2);
assert.equal(agg.groups[0].samples, 2);
assert.equal(agg.groups[0].metrics.coldHostMs.median, 15);
assert.equal(agg.groups[0].metrics.coldHostMs.min, 10);
assert.equal(agg.groups[0].metrics.coldHostMs.max, 20);
assert.equal(agg.groups[0].metrics['slow.simMs'].median, 640);
assert.equal(summarizeAcceptance([{ status: 'PASS' }, { status: 'BLOCKED' }, { status: 'BLOCKED' }]).BLOCKED, 2);
// Product seed and key source anchors must stay present in the tested root.
const fixture = readFileSync(join(here, 'flutter/bunny_v15_fling_fixture.dart'), 'utf8');
assert.match(fixture, /const int v15Seed = 150314;/);
const markdown = readFileSync(join(root, 'dsh-go/app/lib/bunny/bunny_markdown.dart'), 'utf8');
assert.match(markdown, /_plain = RegExp/);
assert.match(markdown, /widget\.text\.length <= 512/);
console.log('V15FLING selftest PASS (median/stats, redaction, raw JSON extraction, warmup exclusion, seed=150314, product anchors)');
