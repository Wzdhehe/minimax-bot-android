// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  for (final n in [100, 1000, 5000, 10000]) {
    testWidgets('worker timeline $n', (t) async {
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
      final chat = find.byType(BunnyChatList);
      expect(t.widget<BunnyChatList>(chat).itemCount, greaterThanOrEqualTo(n));
      final lists = t.widgetList<SliverList>(find.descendant(of: chat, matching: find.byType(SliverList)));
      expect(lists, isNotEmpty);
      for (final list in lists) {
        expect(list.delegate, isA<SliverChildBuilderDelegate>());
      }
      expect(find.text('step $n'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
  }
}
