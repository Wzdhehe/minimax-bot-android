// SPDX-License-Identifier: AGPL-3.0-only
// V16 retest oracle: compares the actual joint product projection
// (BunnyTaskProjection) against the full product timeline build
// (bunnyBuildTaskTimeline) after every step. Synthetic data only.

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

void _record(Map<String, dynamic> value) {
  // ignore: avoid_print
  print('V16TG|RETEST|${jsonEncode(value)}');
}

void main() {
  test('actual product projection matches full rebuild over random sequences', () {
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
      final inc = BunnyTaskProjection();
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
          lastAheadSeq = gen.lastSeq + 500;
          addBatch([v16AssistantMessage(lastAheadSeq, 'ahead event')]);
          checkStep('ahead-event');
        } else if (i == 37) {
          addBatch(olderGen.take(12));
          checkStep('old-page-prepend');
        } else if (i == 55) {
          addBatch([Map<String, dynamic>.from(all[2])]);
          checkStep('duplicate-seq');
        } else if (i == 70) {
          addBatch(olderGen.take(8));
          checkStep('second-prepend');
        }
        final size = rng.range(1, 4);
        final batch = gen.take(size);
        if (lastAheadSeq > 0 && batch.isNotEmpty && (batch.first['seq'] as int) < lastAheadSeq) {
          // Expected fallback: the batch is lower than the ahead event.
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
    _record({
      'schema': 'bunny-v16-telegram-retest-oracle/v1',
      'mode': 'random-step-compare',
      'projection': 'BunnyTaskProjection',
      'oracle': 'bunnyBuildTaskTimeline(full)',
      'seeds': seeds,
      'stepsCompared': totalSteps,
      'mismatches': mismatches.length,
      'fallbacks': totalFallbacks,
      'oldCardChangesObserved': totalOldCardChanges,
      'droppedEventsObserved': totalDropped,
      'mutationExamples': examples,
    });
  }, timeout: const Timeout(Duration(minutes: 10)));

  test('actual product targeted: late tool, cross-page approval, correction rollback, live persistence, prepend', () {
    final results = <String, dynamic>{};

    // 1. Cross-page tool start/finish + artifact + request decision + stage + terminal.
    final fixture = _targetFixtureEvents();
    final full = bunnyBuildTaskTimeline(fixture);
    final inc = BunnyTaskProjection();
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
    final permissionBubbles = items.where((i) => i.kind == BunnyTaskItemKind.message && i.text == '允许执行脚本吗？');
    expect(permissionBubbles, isEmpty);
    final requests = items.where((i) => i.kind == BunnyTaskItemKind.request).toList();
    expect(requests.length, 1);
    final req = requests.single.request!;
    expect(requests.single.seq, 53);
    expect(req.status, 'answered');
    expect(req.decision, 'allow');
    expect(req.resolvedAtMs, v16BaseMs + 55 * 13);
    results['targetFixture'] = {'items': items.length, 'tools': tools.length, 'requests': requests.length, 'mergeMatchesFull': true};

    // 2. Dedicated cross-page permission: created/answered across a 50-event page boundary,
    //    permission bubble skipped, late tool finish and artifact on old cards.
    final p = BunnyTaskProjection();
    final page1 = [
      v16UserMessage(1, '开始', messageId: 'm1'),
      v16ToolStarted(2, 'late-tool', name: 'read', description: '读取'),
      for (var i = 3; i <= 48; i++) v16AssistantMessage(i, '填充 $i'),
      v16Event(49, 'request.created', {
        'requestId': 'req-cross',
        'kind': 'permission',
        'status': 'pending',
        'question': '允许跨页操作吗？',
        'permission': {'requestId': 'req-cross', 'action': 'run_code', 'risk': 'high'},
        'expiresAtMs': v16BaseMs + 999999,
      }),
      v16UserMessage(50, '允许跨页操作吗？', permission: true),
    ];
    final page2 = [
      v16ToolStarted(51, 'perm-tool', name: 'run_code', description: '执行跨页审批工具', permissionRequestId: 'req-cross'),
      v16Event(52, 'artifact.delivered', {
        'artifactId': 'art-cross',
        'name': 'cross.md',
        'folder': 'files',
        'size': 7,
        'created': true,
        'toolCallId': 'late-tool',
      }),
      v16ToolFinished(53, 'late-tool', name: 'read', status: 'completed', durationMs: 777),
      v16Event(54, 'request.resolved', {'requestId': 'req-cross', 'status': 'answered', 'decision': 'allow', 'outcome': 'allowed'}),
      v16AssistantMessage(55, '完成'),
    ];
    final page1Items = p.append(page1);
    final page1Req = page1Items.singleWhere((i) => i.kind == BunnyTaskItemKind.request).request!;
    final page1Tool = page1Items.singleWhere((i) => i.kind == BunnyTaskItemKind.tool).tool!;
    expect(page1Req.status, 'pending');
    expect(page1Tool.artifacts, isEmpty);
    final page2Items = p.append(page2);
    expect(p.fullRebuildFallbacks, 0);
    expect(v16FirstDiff(bunnyBuildTaskTimeline([...page1, ...page2]), page2Items), isNull);
    expect(p.requests.contains('req-cross'), isTrue);
    final crossReq = page2Items.singleWhere((i) => i.kind == BunnyTaskItemKind.request).request!;
    expect(crossReq.status, 'answered');
    expect(crossReq.resolvedAtMs, v16BaseMs + 54 * 13);
    expect(page2Items.where((i) => i.kind == BunnyTaskItemKind.message && i.text == '允许跨页操作吗？'), isEmpty);
    final lateTool = page2Items.singleWhere((i) => i.kind == BunnyTaskItemKind.tool && i.tool!.toolCallId == 'late-tool').tool!;
    expect(lateTool.status, 'completed');
    expect(lateTool.durationMs, 777);
    expect(lateTool.artifacts.single.seq, 52);
    final permTool = page2Items.singleWhere((i) => i.kind == BunnyTaskItemKind.tool && i.tool!.toolCallId == 'perm-tool').tool!;
    expect(permTool.permissionRequestId, 'req-cross');
    // Published snapshots from page 1 stay immutable after page 2.
    expect(page1Req.status, 'pending');
    expect(page1Tool.status, 'running');
    expect(page1Tool.artifacts, isEmpty);
    expect(p.changed.any((i) => i.kind == BunnyTaskItemKind.request && i.request?.status == 'answered'), isTrue);
    expect(p.changed.any((i) => i.kind == BunnyTaskItemKind.tool && i.tool?.toolCallId == 'late-tool' && i.tool?.status == 'completed'), isTrue);
    results['crossPageApproval'] = {
      'requestId': 'req-cross',
      'requestStatus': crossReq.status,
      'permissionMessageSkipped': true,
      'permissionRequestIdOnTool': permTool.permissionRequestId,
      'lateToolStatus': lateTool.status,
      'lateToolArtifacts': lateTool.artifacts.length,
      'fallbacks': p.fullRebuildFallbacks,
      'changedCount': p.changed.length,
      'matchesFull': true,
    };

    // 3. Explicit correction rollback: replace a persisted event in the replay
    //    buffer and rebuild; old published snapshots must not mutate, and the
    //    fast path must recover on the next strictly increasing append.
    final correction = BunnyTaskProjection();
    final history = V16EventStream(seed: 20261230).take(120);
    final beforeCorrection = correction.append(history);
    final targetIndex = history.indexWhere((e) => e['type'] == 'message.assistant');
    final targetSeq = history[targetIndex]['seq'] as int;
    final oldItem = beforeCorrection.firstWhere((i) => i.seq == targetSeq);
    final oldText = oldItem.text;
    final oldItemJson = jsonEncode(v16ItemSnapshot(oldItem));
    final correctedPayload = Map<String, dynamic>.from(history[targetIndex]['payload'] as Map);
    correctedPayload['text'] = '更正后的内容';
    correction.events[targetIndex] = {...history[targetIndex], 'payload': correctedPayload};
    correction.rebuild();
    expect(correction.fullRebuildFallbacks, 1);
    expect(correction.rebuilt, isTrue);
    expect(v16FirstDiff(bunnyBuildTaskTimeline([...correction.events]), correction.items), isNull);
    final correctedItem = correction.items.firstWhere((i) => i.seq == targetSeq);
    expect(correctedItem.text, '更正后的内容');
    expect(oldItem.text, oldText);
    expect(jsonEncode(v16ItemSnapshot(oldItem)), oldItemJson);
    correction.append([v16AssistantMessage(121, '后续')]);
    expect(correction.fullRebuildFallbacks, 1);
    expect(correction.rebuilt, isFalse);
    results['correctionRollback'] = {
      'targetSeq': targetSeq,
      'fallbackDelta': 1,
      'fullMatchesAfterRebuild': true,
      'oldPublishedSnapshotUnchanged': oldItem.text == oldText && jsonEncode(v16ItemSnapshot(oldItem)) == oldItemJson,
      'fastPathRecovered': correction.fullRebuildFallbacks == 1 && !correction.rebuilt,
      'itemsAfterCorrection': correction.items.length,
    };

    // 4. Live first appearance is transient and never enters persisted events;
    //    when the same thinking item is persisted at the same seq, it lands once.
    final liveProjection = BunnyTaskProjection();
    final baseEvents = [v16UserMessage(1, '开始', messageId: 'm1'), v16AssistantMessage(2, '处理中', messageId: 'a2')];
    liveProjection.append(baseEvents);
    final persistedBefore = liveProjection.events.length;
    final liveEvent = <String, dynamic>{
      'seq': 61,
      'type': 'thinking.summary',
      'roundId': 'r-live',
      'payload': {'roundId': 'r-live', 'step': 1, 'text': '正在生成回答…'},
    };
    final liveItem = bunnyBuildTaskTimeline([liveEvent]).single;
    expect(liveItem.id, 'thinking:r-live:1');
    expect(liveItem.seq, 61);
    expect(liveProjection.events.length, persistedBefore);
    expect(liveProjection.items.where((i) => i.id == 'thinking:r-live:1'), isEmpty);
    liveProjection.append([
      for (var i = 3; i <= 60; i++) v16AssistantMessage(i, '填充 $i'),
      v16Event(61, 'thinking.summary', {'text': '落盘后的思考', 'step': 1}, roundId: 'r-live'),
    ]);
    expect(liveProjection.fullRebuildFallbacks, 0);
    expect(v16FirstDiff(bunnyBuildTaskTimeline([...liveProjection.events]), liveProjection.items), isNull);
    final persistedItems = liveProjection.items.where((i) => i.id == 'thinking:r-live:1').toList();
    expect(persistedItems.length, 1);
    expect(persistedItems.single.thinking!.text, '落盘后的思考');
    expect(persistedItems.single.createdAtMs, v16BaseMs + 61 * 13);
    expect(liveProjection.events.length, 61);
    expect(liveProjection.events.any((e) => e['type'] == 'thinking.summary' && (e['payload'] as Map)['text'] == '正在生成回答…'), isFalse);
    results['livePersistence'] = {
      'liveItemId': liveItem.id,
      'liveSeq': liveItem.seq,
      'transientNotInPersistedEvents': persistedBefore == 2,
      'persistedItemId': persistedItems.single.id,
      'persistedText': persistedItems.single.thinking!.text,
      'persistedCreatedAtMs': persistedItems.single.createdAtMs,
      'duplicateIdsAfterPersist': liveProjection.items.where((i) => i.id == 'thinking:r-live:1').length - 1,
      'fallbacks': liveProjection.fullRebuildFallbacks,
      'matchesFull': true,
    };

    // 5. Default 50-event page.
    final fifty = V16EventStream(seed: 20261230).take(50);
    final inc50 = BunnyTaskProjection();
    final items50 = inc50.append(fifty);
    expect(v16FirstDiff(bunnyBuildTaskTimeline(fifty), items50), isNull);
    results['default50'] = {'events': fifty.length, 'items': items50.length, 'fallbacks': inc50.fullRebuildFallbacks};

    // 6. Old-page prepend (fallback) and out-of-order append (fallback).
    final mainStream = V16EventStream(seed: 5, startSeq: 1000);
    final mainEvents = mainStream.take(40);
    final incEdge = BunnyTaskProjection();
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

    // 7. Activity scan keeps the bounded tail and ignores barriers.
    final activityEvents = [
      v16ToolStarted(1, 'old', description: '旧描述'),
      v16AssistantMessage(2, '屏障消息'),
      v16ToolStarted(3, 'c1', description: '读取列名'),
      v16ToolFinished(4, 'c1'),
      v16ToolStarted(5, 'c2', name: 'run_code', description: '运行脚本'),
    ];
    final activity = bunnyTaskActivity(activityEvents);
    expect(activity, ('运行脚本', '运行脚本'));
    results['activity'] = {'scanned': v16ActivityScanned(activityEvents), 'text': activity?.$1};

    _record({
      'schema': 'bunny-v16-telegram-retest-oracle/v1',
      'mode': 'targeted-fixtures',
      'projection': 'BunnyTaskProjection',
      'oracle': 'bunnyBuildTaskTimeline(full)',
      ...results,
    });
  }, timeout: const Timeout(Duration(minutes: 5)));
}
