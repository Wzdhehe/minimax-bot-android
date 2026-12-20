// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_schedules.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('cancel a read-only follow-up using the displayed version', (tester) async {
    final edits = <Map<String, dynamic>>[];
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(
      call: (action, [body]) async {
        if (body?['op'] == 'list') {
          return {
            'items': [
              if (edits.isEmpty)
                {
                  'selfReminder': true,
                  'id': 'ci',
                  'version': 3,
                  'status': 'ready',
                  'kind': 'reminder',
                  'prompt': 'CI',
                  'timezone': 'UTC',
                  'scheduleType': 'once',
                  'nextAtMs': 2000000000000,
                  'runAtMs': 2000000000000,
                }
            ],
          };
        }
        edits.add(body!);
        return {};
      },
      openTask: (_) async {},
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    expect(find.text('编辑与改期'), findsNothing);
    expect(find.text('暂停'), findsNothing);
    await tester.tap(find.text('回访改期'));
    await tester.pumpAndSettle();
    expect(find.byType(DatePickerDialog), findsOneWidget);
    Navigator.of(tester.element(find.byType(DatePickerDialog))).pop();
    await tester.pumpAndSettle();
    expect(edits, isEmpty);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('取消回访'));
    await tester.pumpAndSettle();
    expect(edits, isEmpty);
    await tester.tap(find.text('删除'));
    await tester.pumpAndSettle();
    expect(edits.single, {'op': 'delete', 'id': 'ci', 'version': 3});
    await tester.pumpWidget(const SizedBox());
  });
}
