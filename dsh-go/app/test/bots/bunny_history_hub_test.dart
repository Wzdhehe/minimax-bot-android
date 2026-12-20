// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_history.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('hub scopes cleanup, requires confirmation and never resets chat for task deletion', (tester) async {
    final calls = <Map<String, dynamic>>[];
    var reloads = 0;
    await tester.pumpWidget(
      bunnyApp(
        BunnyHistoryHub(
          settings: await memorySettings(),
          onDeleted: () async {
            reloads++;
          },
          openNotes: () async {},
          call: (action, [body]) async {
            calls.add(body!);
            if (body['op'] == 'directory')
              return {
                'policy': {'expiry': 0},
                'tasks': [
                  {'title': 'Report', 'id': 'job', 'ended': true, 'updated': 1, 'expires': 0},
                ],
              };
            return {'messages': 2, 'token': 'ticket'};
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    Future<void> tap(Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.tap(finder);
      await tester.pumpAndSettle();
    }

    expect(find.text('Report'), findsOneWidget);
    await tap(find.text('清理上下文外的消息'));
    await tap(find.text('取消'));
    expect(calls.last['op'], 'outsidePreview');
    await tap(find.byType(PopupMenuButton<String>));
    await tap(find.text('清理此任务会话记录'));
    await tap(find.text('确认清理'));
    expect(calls[calls.length - 2], {'op': 'clearHistory', 'scope': 'task', 'task': 'job', 'token': 'ticket'});
    expect(reloads, 0);
    await tap(find.text('清理上下文外的消息'));
    await tap(find.text('确认清理'));
    expect(calls[calls.length - 2], {'op': 'delete', 'token': 'ticket'});
    expect(reloads, 1);
  });
}
