// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  for (final n in [100, 1000, 5000, 10000]) {
    testWidgets('worker timeline $n', (t) async {
      final old = debugOnRebuildDirtyWidget;
      var builds = 0;
      debugOnRebuildDirtyWidget = (e, b) {
        final key = e.widget.key;
        if (key is ValueKey<String> && key.value.startsWith('bunny.task.message.')) builds++;
        old?.call(e, b);
      };
      addTearDown(() => debugOnRebuildDirtyWidget = old);
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'job',
            call: (action, [body]) async => action != 'task'
                ? {}
                : {
                    'task': {'sessionId': 'job', 'title': 'Task', 'state': 'completed', 'latestSeq': n},
                    'events': [
                      for (int i = 1; i <= n; i++)
                        {
                          'sessionId': 'job',
                          'seq': i,
                          'type': i % 5 == 2 ? 'tool.started' : 'message.user',
                          'payload': {'text': 'step $i', 'toolName': 'read', 'toolCallId': 'tool$i'},
                        },
                    ],
                    'nextCursor': n,
                    'hasMore': false,
                  },
          ),
        ),
      );
      await t.pumpAndSettle();
      final list = t
          .widgetList<ListView>(find.byType(ListView))
          .firstWhere((l) => (l.childrenDelegate.estimatedChildCount ?? 0) >= n);
      final delegate = list.childrenDelegate;
      final eager = delegate is SliverChildListDelegate ? delegate.children.length : 0;
      debugPrint('WORKER n=$n rows=${delegate.estimatedChildCount} eager=$eager builds=$builds');
      expect(eager, 0);
      expect(list.reverse, isTrue);
      expect(list.controller!.offset, 0);
      expect(builds, inInclusiveRange(1, 40));
      expect(find.text('step $n'), findsOneWidget);
      list.controller!.jumpTo(1200);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('bunny.task.bottom')));
      await t.pumpAndSettle();
      expect(list.controller!.offset, 0);
      expect(find.text('step $n'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
  }

  testWidgets('reverse worker keeps a visible message in place when new events arrive', (t) async {
    int latest = 60;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (action, [body]) async {
            if (action != 'task') return {};
            final cursor = body?['afterSeq'] as int? ?? 0;
            return {
              'task': {'sessionId': 'job', 'title': 'Task', 'state': 'running', 'latestSeq': latest},
              'events': [
                for (int i = cursor + 1; i <= latest; i++)
                  {
                    'sessionId': 'job',
                    'seq': i,
                    'type': 'message.user',
                    'payload': {'text': 'step $i'},
                  },
              ],
              'nextCursor': latest,
              'hasMore': false,
            };
          },
        ),
      ),
    );
    await t.pump();
    await t.pump();
    final list = t.widget<ListView>(find.byType(ListView));
    expect(list.reverse, isTrue);
    final scroll = list.controller!;
    scroll.jumpTo(1300);
    await t.pump();
    final visible = find.byWidgetPredicate(
      (w) => w.key is ValueKey<String> && (w.key! as ValueKey<String>).value.startsWith('bunny.task.message.'),
    );
    final key = visible.evaluate().map((e) => e.widget.key!).firstWhere((key) {
      final dy = t.getTopLeft(find.byKey(key)).dy;
      return dy > 100 && dy < 380;
    });
    final top = t.getTopLeft(find.byKey(key));
    latest++;
    await t.pump(const Duration(seconds: 2));
    await t.pump();
    await t.pump();
    expect(t.getTopLeft(find.byKey(key)).dy, closeTo(top.dy, 1));
    expect(scroll.offset, greaterThan(1300));
    await t.tap(find.byKey(const Key('bunny.task.bottom')));
    await t.pump();
    await t.pump();
    expect(find.text('step 61'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });
}
