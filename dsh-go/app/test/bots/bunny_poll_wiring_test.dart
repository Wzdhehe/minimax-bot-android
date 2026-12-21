// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void _visibility(WidgetTester tester, bool visible) {
  for (final state
      in visible
          ? [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]
          : [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
    tester.binding.handleAppLifecycleStateChanged(state);
  }
}

void main() {
  testWidgets('unchanged inbox keeps four second cadence without repainting home', (tester) async {
    final client = FakeBunnyClient();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pumpAndSettle();
    final before = client.calls.where((c) => c.$1 == 'task/inbox').length;
    var builds = 0;
    final original = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (element, built) {
      if (element.widget is BunnyHome) builds++;
      original?.call(element, built);
    };
    try {
      for (var i = 0; i < 15; i++) {
        await tester.pump(const Duration(seconds: 4));
        await tester.pump();
      }
    } finally {
      debugOnRebuildDirtyWidget = original;
    }
    final calls = client.calls.where((c) => c.$1 == 'task/inbox').length - before;
    debugPrint('inbox=$calls homeBuilds=$builds');
    expect(calls, 15);
    expect(builds, 0);
  });

  testWidgets('idle inbox backs off, skips covered home and restores active cadence', (tester) async {
    final client = FakeBunnyClient();
    client.state['inbox']['active'] = false;
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pumpAndSettle();
    int count() => client.calls.where((c) => c.$1 == 'task/inbox').length;
    Future<void> ticks(int n) async {
      for (var i = 0; i < n; i++) {
        await tester.pump(const Duration(seconds: 4));
        await tester.pump();
      }
    }
    final start = count();
    await ticks(15);
    expect(count() - start, 5); // 4, 12, 28, 44, 60
    final navigator = Navigator.of(tester.element(find.byType(BunnyHome)));
    unawaited(navigator.push(PageRouteBuilder<void>(pageBuilder: (_, _, _) => const SizedBox())));
    await tester.pumpAndSettle();
    final covered = count();
    await ticks(8);
    expect(count(), covered);
    client.state['inbox']['active'] = true;
    navigator.pop();
    await tester.pumpAndSettle();
    await ticks(3);
    expect(count() - covered, 3);
  });

  testWidgets('unchanged chat backs off and catches terminal state on resume', (tester) async {
    final client = FakeBunnyClient();
    client.state['active'] = {'id': 'run-1', 'read': true, 'progress': 0};
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pump();
    int count() => client.calls.where((c) => c.$1 == 'progress').length;
    for (var i = 0; i < 60; i++) {
      await tester.pump(const Duration(seconds: 1));
    }
    final foreground = count();
    _visibility(tester, false);
    await tester.pump(const Duration(seconds: 30));
    final background = count() - foreground;
    client.state['active'] = null;
    _visibility(tester, true);
    await tester.pump();
    final resumed = count();
    await tester.pump(const Duration(seconds: 2));
    debugPrint('progress=$foreground background=$background');
    expect(foreground, inInclusiveRange(85, 95));
    expect(background, 0);
    expect(count(), resumed);
  });

  testWidgets('stable live tail skips rebuilds, resumes and stops on metadata change', (tester) async {
    var calls = 0;
    var done = false;
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          call: (action, [body]) async {
            if (action != 'task') return {};
            calls++;
            return {
              'task': {'sessionId': 'task-1', 'title': '任务', 'state': done ? 'completed' : 'running'},
              'events': [],
              'nextCursor': 0,
              'hasMore': false,
              if (!done) 'liveThinking': {'roundId': 'r1', 'step': 1, 'text': '等待'},
            };
          },
        ),
      ),
    );
    await tester.pump();
    final initial = calls;
    final original = debugOnRebuildDirtyWidget;
    var builds = 0;
    debugOnRebuildDirtyWidget = (element, built) {
      if (element.widget is BunnyTaskDetailPage) builds++;
      original?.call(element, built);
    };
    try {
      for (var i = 0; i < 240; i++) {
        await tester.pump(const Duration(milliseconds: 250));
      }
    } finally {
      debugOnRebuildDirtyWidget = original;
    }
    final foreground = calls - initial;
    _visibility(tester, false);
    await tester.pump(const Duration(seconds: 30));
    final background = calls - initial - foreground;
    done = true;
    _visibility(tester, true);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1));
    final resumed = calls;
    await tester.pump(const Duration(seconds: 4));
    debugPrint('tail=$foreground builds=$builds background=$background');
    expect(foreground, inInclusiveRange(60, 68));
    expect(builds, 0);
    expect(background, 0);
    expect(resumed, initial + foreground + 1);
    expect(calls, resumed);
  });

  testWidgets('response arriving after pause cannot restart polling or lose the cursor', (tester) async {
    final blocked = Completer<Map<String, dynamic>>();
    final cursors = <int>[];
    Map<String, dynamic> page(String state) => {
      'task': {'sessionId': 'task-1', 'title': '任务', 'state': state, 'latestSeq': 1},
      'events': [],
      'nextCursor': 1,
      'hasMore': false,
    };
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          call: (action, [body]) async {
            if (action != 'task') return {};
            cursors.add(body?['afterSeq'] as int? ?? 0);
            if (cursors.length == 1) {
              return {
                ...page('running'),
                'events': [
                  {
                    'seq': 1,
                    'sessionId': 'task-1',
                    'type': 'message.user',
                    'payload': {'text': '开始'},
                  },
                ],
              };
            }
            if (cursors.length == 2) return blocked.future;
            return page('completed');
          },
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 650));
    expect(cursors, [0, 1]);
    _visibility(tester, false);
    blocked.complete(page('running'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 10));
    expect(cursors, [0, 1]);
    _visibility(tester, true);
    await tester.pump(const Duration(milliseconds: 1));
    expect(cursors, [0, 1, 1]);
    await tester.pump(const Duration(seconds: 5));
    expect(cursors, [0, 1, 1]);
  });
}
