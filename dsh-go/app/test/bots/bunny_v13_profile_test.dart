// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_tasks_test.dart' show taskEvent, taskDetail, detailResponse;
import 'bunny_test_support.dart';

Future<({int messages, int pages})> measure(String name, Future<void> Function() run) async {
  final build = debugOnRebuildDirtyWidget, paint = debugOnProfilePaint;
  var builds = 0, messages = 0, pages = 0, paints = 0;
  final watch = Stopwatch()..start();
  debugOnRebuildDirtyWidget = (e, b) {
    builds++;
    if (e.widget is BunnyTaskDetailPage || e.widget is BunnyHome) pages++;
    if (e.widget.key.toString().contains('bunny.bubble.')) messages++;
    build?.call(e, b);
  };
  debugOnProfilePaint = (r) {
    paints++;
    paint?.call(r);
  };
  try {
    await run();
  } finally {
    debugOnRebuildDirtyWidget = build;
    debugOnProfilePaint = paint;
  }
  debugPrint(
    'V13 $name builds=$builds paints=$paints messages=$messages pages=$pages hostMs=${watch.elapsedMilliseconds}',
  );
  return (messages: messages, pages: pages);
}

void main() {
  testWidgets('long task mounts the tail lazily and isolates live thinking deltas', (t) async {
    const n = 1000;
    var calls = 0;
    final events = [
      for (var i = 1; i <= n; i++)
        taskEvent(
          seq: i,
          type: i % 5 == 0 ? 'tool.started' : 'message.user',
          payload: {'text': 'item $i', 'toolCallId': 'id$i', 'name': 'read'},
        ),
    ];
    final mount = await measure('task1000', () async {
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'task-1',
            settings: await memorySettings(),
            call: (action, [body]) async {
              if (action != 'task') return {};
              return {
                ...detailResponse(
                  taskDetail(state: 'running', latestSeq: n),
                  body?['afterSeq'] == null ? events : [],
                  nextCursor: n,
                ),
                'liveThinking': {'roundId': 'r', 'step': 1, 'text': 'part ${++calls}'},
              };
            },
          ),
        ),
      );
      for (int i = 0; i < 8; i++) {
        await t.pump(const Duration(milliseconds: 16));
      }
    });
    final before = calls;
    final live = await measure('thinking10', () async {
      for (int i = 0; i < 10; i++) {
        await t.pump(const Duration(milliseconds: 280));
        await t.pump();
      }
    });
    expect(calls - before, 10);
    expect(find.text('item 999'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    expect(mount.messages, lessThan(50));
    expect(live.pages, 0);
  });

  testWidgets('settings round trips preserve a ten thousand row chat', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = List.generate(
      10000,
      (i) => <String, dynamic>{'id': 'm$i', 'role': 'user', 'text': 'row $i'},
    );
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final navigation = await measure('settings3', () async {
      for (var i = 0; i < 3; i++) {
        await t.tap(find.byKey(const Key('bunny.preferences')).last);
        await t.pumpAndSettle();
        await t.tap(find.byKey(const Key('bunny.models.models')));
        await t.pumpAndSettle();
        expect(find.byKey(const Key('bunny.models.assistant')), findsOneWidget);
        for (var j = 0; j < 2; j++) {
          await t.binding.handlePopRoute();
          await t.pumpAndSettle();
        }
      }
    });
    expect(navigation.messages, 0);
    expect(find.text('row 9999'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });
}
