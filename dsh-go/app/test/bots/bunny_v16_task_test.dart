// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';

import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_tasks_test.dart' show taskEvent, taskDetail, detailResponse;
import 'bunny_test_support.dart';

class _Event extends MapView<String, dynamic> {
  _Event(int seq)
    : super({
        'seq': seq,
        'type': 'message.assistant',
        'payload': {'text': 'sample $seq'},
      });
  int reads = 0;
  @override
  dynamic operator [](Object? key) {
    reads++;
    return super[key];
  }
}

void main() {
  test('append does not read old event maps or replace untouched items', () {
    final history = List.generate(1000, (i) => _Event(i + 1));
    final projection = BunnyTaskProjection();
    final before = projection.append(history);
    for (final event in history) {
      event.reads = 0;
    }
    final after = projection.append([_Event(1001)]);
    expect(history.fold<int>(0, (n, e) => n + e.reads), 0);
    expect(identical(after.first, before.first), isTrue);
    expect(before.length, 1000);
    expect(after.length, 1001);
  });
  test('late files, decisions, cancelled round and retry preserve old snapshots', () {
    final p = BunnyTaskProjection();
    final before = p.append([
      taskEvent(seq: 1, type: 'round.started', roundId: 'one'),
      taskEvent(seq: 2, type: 'tool.started', payload: {'toolCallId': 't'}),
      taskEvent(seq: 3, type: 'request.created', payload: {'kind': 'ask', 'requestId': 'q', 'question': 'continue?'}),
      for (int i = 4; i <= 100; i++) _Event(i),
    ]);
    final after = p.append([
      taskEvent(seq: 101, type: 'request.resolved', payload: {'requestId': 'q', 'status': 'cancelled'}),
      taskEvent(seq: 102, type: 'tool.finished', payload: {'toolCallId': 't', 'status': 'failed'}),
      taskEvent(seq: 103, type: 'artifact.delivered', payload: {'toolCallId': 't', 'name': 'output'}),
      taskEvent(seq: 104, type: 'round.ended', roundId: 'one', payload: {'state': 'cancelled'}),
      taskEvent(seq: 105, type: 'round.started', roundId: 'retry'),
    ]);
    expect(before[1].tool!.artifacts, isEmpty);
    expect(after[1].tool!.artifacts.single.seq, 103);
    expect(after[1].tool!.status, 'failed');
    expect(after[2].request!.status, 'cancelled');
    expect(after.first.stage!.state, 'cancelled');
    expect(after.last.id, 'retry');
    expect(p.changed.length, 4);
    expect(p.fullRebuildFallbacks, 0);
    expect(identical(before.last, after[99]), true);
    expect(() => before[1] = after[1], throwsUnsupportedError);
    p.events[3] = taskEvent(seq: 4, type: 'message.assistant', payload: {'text': 'corrected'});
    p.rebuild();
    expect(p.fullRebuildFallbacks, 1);
    expect(p.items.length, 101);
    expect(p.items[3].text, 'corrected');
  });

  test('exact duplicate replays once, later appends recover the fast path', () {
    final p = BunnyTaskProjection();
    final first = _Event(1);
    p.append([first]);
    p.append([Map.of(first)]);
    expect(p.fullRebuildFallbacks, 1);
    p.append([_Event(2)]);
    expect(p.fullRebuildFallbacks, 1);
    expect(p.items.length, 2);
  });

  testWidgets('reader keeps visible message and offset when a poll appends ten', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 840);
    addTearDown(tester.view.reset);
    int latest = 50, served = 0;
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          call: (action, [body]) async {
            if (action != 'task') return {};
            final after = body?['afterSeq'] as int? ?? 0;
            served = latest;
            return detailResponse(taskDetail(state: 'running', latestSeq: latest), [
              for (int i = after + 1; i <= latest; i++)
                taskEvent(seq: i, type: 'message.assistant', payload: {'text': 'sample $i', 'messageId': 'm$i'}),
            ], nextCursor: latest);
          },
        ),
      ),
    );
    for (int i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 30));
    }
    final scroll = tester.widget<ListView>(find.byType(ListView).first).controller!;
    scroll.jumpTo(100);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final anchor = find.byKey(const Key('bunny.task.message.5'));
    expect(anchor, findsOneWidget);
    final before = tester.getTopLeft(anchor);
    latest = 60;
    await tester.pump(const Duration(milliseconds: 1100));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(served, 60);
    expect(scroll.offset, 100);
    expect(tester.getTopLeft(anchor), before);
    await tester.pumpWidget(const SizedBox());
  });
}
