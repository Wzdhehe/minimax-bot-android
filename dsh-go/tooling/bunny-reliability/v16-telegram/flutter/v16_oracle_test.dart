// SPDX-License-Identifier: AGPL-3.0-only
// V16 timeline oracle: compares a fixture-only incremental candidate against
// the product full rebuild (bunnyBuildTaskTimeline) after every step. Covers
// random sequences, late edits to old cards, out-of-order/duplicate seq,
// old-page prepend, live-only build and permission decisions.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter_test/flutter_test.dart';

import 'v16_support.dart';

List<Map<String, dynamic>> _targetFixtureEvents() => [
  v16UserMessage(1, '开始处理任务', messageId: 'm1'),
  v16ToolStarted(3, 'call-x', name: 'read', description: '读取原始数据 '),
  for (var i = 4; i <= 50; i++) v16AssistantMessage(i, '填充事件 $i'),
  v16ToolFinished(51, 'call-x', name: 'read', status: 'completed', durationMs: 321, result: <String, dynamic>{'ok': true}),
  v16Event(52, 'artifact.delivered', {
    'artifactId': 'art-1',
    'name': 'report.md',
    'folder': 'files',
    'size': 12,
    'created': true,
    'toolCallId': 'call-x',
  }),
  v16Event(53, 'request.created', {
    'requestId': 'req-1',
    'kind': 'permission',
    'status': 'pending',
    'question': '允许执行脚本吗？',
    'permission': {
      'requestId': 'req-1',
      'action': 'run_code',
      'risk': 'high',
      'expiresAt': v16BaseMs + 600000,
    },
    'expiresAtMs': v16BaseMs + 600000,
  }),
  v16UserMessage(54, '允许执行脚本吗？', permission: true),
  v16Event(55, 'request.resolved', {
    'requestId': 'req-1',
    'status': 'answered',
    'decision': 'allow',
    'outcome': 'allowed',
  }),
  v16ToolStarted(56, 'call-y', name: 'run_code', description: '运行脚本', permissionRequestId: 'req-1'),
  v16Event(57, 'round.started', {'kind': 'start'}, roundId: 'r-1'),
  v16Event(58, 'round.ended', {'status': 'completed', 'outcome': 'ok'}, roundId: 'r-1'),
  v16Event(59, 'task.ended', {'state': 'completed', 'reason': 'done', 'outcome': 'ok'}),
  v16Event(60, 'debug.trace', {'ignored': true}),
];

void main() {
  test('incremental oracle matches full rebuild over random sequences and edge cases', () {
    final seeds = <int>[1, 7, 20261230, 424242, 99991];
    var totalSteps = 0;
    var totalFallbacks = 0;
    var totalOldCardChanges = 0;
    var totalDropped = 0;
    final examples = <Map<String, dynamic>>[];
    final mismatches = <String>[];

    for (final seed in seeds) {
      final gen = V16RandomSequence(seed, startSeq: 1000);
      final olderGen = V16RandomSequence(seed + 777);
      final inc = V16IncrementalTimeline();
      final all = <Map<String, dynamic>>[];
      final rng = V16Rng(seed * 31 + 5);
      var steps = 0;
      var oldCardChanges = 0;
      var lastAheadSeq = 0;

      String? checkStep(String label) {
        totalSteps++;
        steps++;
        final full = bunnyBuildTaskTimeline([...all]);
        final diff = v16FirstDiff(full, inc.items);
        if (diff != null) mismatches.add('seed=$seed step=$steps $label: $diff');
        return diff;
      }

      void addBatch(List<Map<String, dynamic>> batch) {
        if (batch.isEmpty) return;
        final before = <String, String>{
          for (final item in inc.items)
            '${item.kind.name}:${item.id}:${item.seq}': jsonEncode(v16ItemSnapshot(item)),
        };
        all.addAll(batch);
        inc.append(batch);
        for (final item in inc.items) {
          final key = '${item.kind.name}:${item.id}:${item.seq}';
          final prev = before[key];
          if (prev != null && prev != jsonEncode(v16ItemSnapshot(item))) {
            oldCardChanges++;
            if (examples.length < 8) {
              examples.add({'seed': seed, 'step': steps + 1, 'key': key, 'kind': item.kind.name});
            }
          }
        }
      }

      addBatch(gen.take(24));
      checkStep('initial-24');

      for (var i = 0; i < 80; i++) {
        if (i == 18) {
          // Out-of-order: append a far-ahead event, then later append smaller seqs.
          lastAheadSeq = gen.lastSeq + 500;
          addBatch([v16AssistantMessage(lastAheadSeq, 'ahead event')]);
          checkStep('ahead-event');
        } else if (i == 37) {
          // Old page prepend: seqs far below the current minimum.
          addBatch(olderGen.take(12));
          checkStep('old-page-prepend');
        } else if (i == 55) {
          // Duplicate seq: exact copy (stable under equal-seq sort ambiguity).
          addBatch([Map<String, dynamic>.from(all[2])]);
          checkStep('duplicate-seq');
        } else if (i == 70) {
          // Old-page prepend again after ahead event was inserted.
          addBatch(olderGen.take(8));
          checkStep('second-prepend');
        }
        final size = rng.range(1, 4);
        final batch = gen.take(size);
        if (lastAheadSeq > 0 && batch.isNotEmpty && (batch.first['seq'] as int) < lastAheadSeq) {
          // Expected fast-path fallback: the batch is lower than the ahead event.
        }
        addBatch(batch);
        checkStep('random-batch');
      }
      totalFallbacks += inc.fullRebuildFallbacks;
      totalOldCardChanges += oldCardChanges;
      totalDropped += inc.droppedEvents;
      expect(inc.items, isNotEmpty);
    }

    expect(mismatches, isEmpty, reason: mismatches.take(3).join('\n'));
    expect(totalFallbacks, greaterThan(0));
    expect(totalOldCardChanges, greaterThan(0));

    // ignore: avoid_print
    print('V16TG|ORACLE|${jsonEncode({
      'schema': 'bunny-v16-telegram-oracle/v1',
      'mode': 'random-step-compare',
      'seeds': seeds,
      'stepsCompared': totalSteps,
      'mismatches': mismatches.length,
      'fallbacks': totalFallbacks,
      'oldCardChangesObserved': totalOldCardChanges,
      'droppedEventsObserved': totalDropped,
      'mutationExamples': examples,
    })}');
  }, timeout: const Timeout(Duration(minutes: 10)));

  test('targeted fixtures: default 50, cross-page tool merge, permission, live-only, out-of-order, prepend', () {
    final results = <String, dynamic>{};

    // 1. Cross-page tool start/finish + artifact + request decision + stage + terminal.
    final fixture = _targetFixtureEvents();
    final full = bunnyBuildTaskTimeline(fixture);
    final inc = V16IncrementalTimeline();
    inc.append(fixture.sublist(0, 30));
    final items = inc.append(fixture.sublist(30));
    expect(v16FirstDiff(full, items), isNull);
    expect(inc.fullRebuildFallbacks, 0);
    final tools = items.where((i) => i.kind == BunnyTaskItemKind.tool).toList();
    expect(tools.length, 2);
    final x = tools.firstWhere((t) => t.tool!.toolCallId == 'call-x');
    expect(x.seq, 3);
    expect(x.tool!.status, 'completed');
    expect(x.tool!.finishedAtMs, v16BaseMs + 51 * 13);
    expect(x.tool!.durationMs, 321);
    expect(x.tool!.artifacts.length, 1);
    expect(x.tool!.artifacts.single.name, 'report.md');
    expect(x.tool!.artifacts.single.artifactId, 'art-1');
    final permissionBubbles = items.where((i) => i.kind == BunnyTaskItemKind.message && i.text == '允许执行脚本吗？');
    expect(permissionBubbles, isEmpty);
    final requests = items.where((i) => i.kind == BunnyTaskItemKind.request).toList();
    expect(requests.length, 1);
    final req = requests.single.request!;
    expect(requests.single.seq, 53);
    expect(req.requestId, 'req-1');
    expect(req.status, 'answered');
    expect(req.decision, 'allow');
    expect(req.outcome, 'allowed');
    expect(req.resolvedAtMs, v16BaseMs + 55 * 13);
    final y = tools.firstWhere((t) => t.tool!.toolCallId == 'call-y');
    expect(y.tool!.permissionRequestId, 'req-1');
    final stage = items.singleWhere((i) => i.kind == BunnyTaskItemKind.stage);
    expect(stage.seq, 57);
    expect(stage.stage!.roundId, 'r-1');
    expect(stage.stage!.status, 'completed');
    expect(stage.stage!.durationMs, 13);
    final terminal = items.singleWhere((i) => i.kind == BunnyTaskItemKind.terminal);
    expect(terminal.seq, 59);
    expect(terminal.terminal!.state, 'completed');
    results['targetFixture'] = {
      'items': items.length,
      'tools': tools.length,
      'requests': requests.length,
      'mergeMatchesFull': true,
    };

    // 2. Default 50-event page.
    final fifty = V16EventStream(seed: 20261230).take(50);
    final inc50 = V16IncrementalTimeline();
    final items50 = inc50.append(fifty);
    expect(v16FirstDiff(bunnyBuildTaskTimeline(fifty), items50), isNull);
    results['default50'] = {
      'events': fifty.length,
      'items': items50.length,
      'fallbacks': inc50.fullRebuildFallbacks,
    };

    // 3. Live-only build: a transient thinking item never enters persisted events.
    final events = [v16UserMessage(1, '开始'), v16ToolStarted(2, 'call-1')];
    final before = v16SnapshotJson(bunnyBuildTaskTimeline(events));
    final live = <String, dynamic>{
      'seq': 3,
      'type': 'thinking.summary',
      'roundId': 'r-live',
      'payload': {'roundId': 'r-live', 'step': 2, 'text': '正在生成回答…', 'truncated': false},
    };
    final liveItem = bunnyBuildTaskTimeline([live]).single;
    expect(liveItem.kind, BunnyTaskItemKind.thinking);
    expect(liveItem.id, 'thinking:r-live:2');
    expect(liveItem.thinking!.text, '正在生成回答…');
    expect(v16SnapshotJson(bunnyBuildTaskTimeline(events)), before);
    results['liveOnly'] = {'items': 1, 'id': liveItem.id, 'persistedEventsUnchanged': true};

    // 4. Old-page prepend (fallback) and out-of-order append (fallback).
    final mainStream = V16EventStream(seed: 5, startSeq: 1000);
    final mainEvents = mainStream.take(40);
    final incEdge = V16IncrementalTimeline();
    incEdge.append(mainEvents);
    final older = V16EventStream(seed: 6, startSeq: 900).take(10);
    final afterPrepend = incEdge.append(older);
    expect(incEdge.fullRebuildFallbacks, 1);
    expect(v16FirstDiff(bunnyBuildTaskTimeline([...mainEvents, ...older]), afterPrepend), isNull);
    expect(afterPrepend.first.seq, 901);
    final ahead = v16AssistantMessage(2000, 'ahead');
    incEdge.append([ahead]);
    final lower = V16EventStream(seed: 7, startSeq: 1044).take(4);
    final afterOutOfOrder = incEdge.append(lower);
    expect(incEdge.fullRebuildFallbacks, 2);
    final allEdge = [...mainEvents, ...older, ahead, ...lower];
    expect(v16FirstDiff(bunnyBuildTaskTimeline(allEdge), afterOutOfOrder), isNull);
    expect(afterOutOfOrder.last.seq, 2000);
    results['outOfOrderAndPrepend'] = {
      'fallbacks': incEdge.fullRebuildFallbacks,
      'firstSeqAfterPrepend': afterPrepend.first.seq,
      'lastSeqAfterOutOfOrder': afterOutOfOrder.last.seq,
      'matchesFull': true,
    };

    // 5. Activity scan keeps the bounded tail and ignores barriers.
    final activityEvents = [
      v16ToolStarted(1, 'old', description: '旧描述'),
      v16AssistantMessage(2, '屏障消息'),
      v16ToolStarted(3, 'c1', description: '读取列名'),
      v16ToolFinished(4, 'c1'),
      v16ToolStarted(5, 'c2', name: 'run_code', description: '运行脚本'),
    ];
    final activity = bunnyTaskActivity(activityEvents);
    expect(activity, ('运行脚本', '运行脚本'));
    results['activity'] = {
      'scanned': v16ActivityScanned(activityEvents),
      'text': activity?.$1,
    };

    // ignore: avoid_print
    print('V16TG|ORACLE|${jsonEncode({
      'schema': 'bunny-v16-telegram-oracle/v1',
      'mode': 'targeted-fixtures',
      ...results,
    })}');
  }, timeout: const Timeout(Duration(minutes: 5)));
}
