// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('pending ask can be skipped, reopened with relative time, and answered', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {
        'id': 'q1',
        'role': 'assistant',
        'text': 'Which?',
        'ask': {
          'steps': [
            {
              'question': 'Which?',
              'multiple': false,
              'options': [
                {'label': 'One', 'description': 'first'},
                {'label': 'Two', 'description': 'second'},
              ],
            },
          ],
          'createdAt': DateTime.now().millisecondsSinceEpoch,
          'status': 'pending',
        },
      },
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byKey(const Key('bunny.ask.q1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.countdown.q1')), findsOneWidget);
    expect(find.text('Which?'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.skip.q1')));
    await tester.pump();
    await tester.pump();
    expect(client.calls.any((c) => c.$1 == 'skip' && c.$2?['askId'] == 'q1'), isTrue);
    expect(find.textContaining('已跳过 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.answer.q1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.answer.q1')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.ask.relative.q1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.countdown.q1')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.ask.option.q1.0.One')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.q1')));
    await tester.pump();
    expect(client.sentBodies.last, {'text': 'One', 'askId': 'q1'});
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
  });

  testWidgets('delivered file shows card and blue clickable link, viewer, rename/move, and library', (tester) async {
    final client = FakeBunnyClient();
    client.folders.add('工作');
    client.files['f1'] = {
      ...fileRow('f1', name: 'joke.txt'),
      'content': '文件内容',
    };
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '给我文件', 'read': true},
      {
        'id': 'a1',
        'role': 'assistant',
        'text': '已生成 joke.txt 文件',
        'files': [fileRow('f1', name: 'joke.txt')],
      },
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.filecard.f1')), findsOneWidget);
    expect(find.text('TXT · 120 B'), findsOneWidget);
    final link = find.descendant(
      of: find.byKey(const Key('bunny.bubble.a1')),
      matching: find.textContaining('joke.txt', findRichText: true),
    );
    expect(link, findsWidgets);
    await tester.tap(link.first);
    await tester.pumpAndSettle();
    expect(find.text('文件内容'), findsOneWidget);
    expect(find.byKey(const Key('bunny.viewer.menu')), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('bunny.filecard.open.f1')));
    await tester.pumpAndSettle();
    expect(find.text('文件内容'), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('bunny.filecard.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重命名').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.renameField')), 'renamed.txt');
    await tester.tap(find.byKey(const Key('bunny.files.renameConfirm')));
    await tester.pumpAndSettle();
    expect(client.fileOps.lastWhere((op) => op['op'] == 'renameFile'), {
      'op': 'renameFile',
      'id': 'f1',
      'name': 'renamed.txt',
      'version': 'file-version-f1',
    });
    await tester.tap(find.byKey(const Key('bunny.filecard.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('移动').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.folder.pick.工作')));
    await tester.pumpAndSettle();
    expect(client.fileOps.lastWhere((op) => op['op'] == 'moveFile'), {
      'op': 'moveFile',
      'id': 'f1',
      'folder': '工作',
      'version': 'file-version-f1',
    });

    await tester.tap(find.byKey(const Key('bunny.files')));
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('bunny.drawer.home')), matching: find.text('Bunny')), findsOneWidget);
    expect(find.text('定时任务'), findsOneWidget);
    expect(find.text('资料空间'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.drawer.library')));
    await tester.pumpAndSettle();
    expect(find.text('交付物空间'), findsOneWidget);
    expect(find.text('TXT · 120 B'), findsNothing);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
  });
}
