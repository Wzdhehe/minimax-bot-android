// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_sidebar.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('project chip is explicit, removable and consumed once by a main chat send', (tester) async {
    final client = FakeBunnyClient();
    client.handler = (action, body) async => action == 'spaces'
        ? {
            '__handled__': true,
            'spaces': [
              <String, dynamic>{'id': 'a', 'name': '微机原理'},
              <String, dynamic>{'id': 'b', 'name': '内部空间'},
            ],
          }
        : {};
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pumpAndSettle();
    Future<void> choose() async {
      for (final key in ['bunny.attach', 'bunny.attach.project']) {
        await tester.tap(find.byKey(Key(key)));
        await tester.pumpAndSettle();
      }
      expect(find.text('内部空间'), findsNothing);
      await tester.tap(find.text('微机原理'));
      await tester.pumpAndSettle();
    }

    await choose();
    final chip = find.byKey(const Key('bunny.dispatch.project'));
    tester.widget<InputChip>(chip).onDeleted!();
    await tester.pumpAndSettle();
    expect(chip, findsNothing);
    await choose();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '请整理资料');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(client.sentBodies.single['dispatchProject'], 'a');
    expect(chip, findsNothing);
    expect(client.calls.any((it) => it.$2?['op'] == 'select'), isFalse);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('projects and unfiled chats expand independently and keep the footer pinned', (tester) async {
    final calls = <Map>[];
    final settings = await memorySettings();
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: SizedBox(
            width: 310,
            child: BunnyTaskSidebar(
              call: (action, [body]) async {
                calls.add(body!);
                final int projects = body['projectLimit'], tasks = body['taskLimit'];
                return {
                  'projects': [
                    for (int i = 0; i < projects; i++)
                      {
                        'id': 'p$i',
                        'name': ['微机原理', '旅行计划', 'html to video', '3D 能力测试'][i % 4],
                      },
                  ],
                  'moreProjects': projects < 9,
                  'tasks': [
                    for (int i = 0; i < tasks; i++)
                      {
                        'sessionId': 't$i',
                        'title': ['本周工作回顾', 'Bunny code review', '模型水平对比', '下一轮迭代计划'][i % 4],
                        'state': 'running',
                        'updatedAtMs': 100 - i,
                      },
                  ],
                  'hasMore': tasks < 15,
                };
              },
              settings: settings,
              onOpenTask: (_) async {},
              onOpenLibrary: () async {},
              onChat: () {},
              onSettings: () {},
              onPlugins: () {},
              onSchedules: () {},
              onCreate: () {},
            ),
          ),
        ),
        dark: true,
      ),
    );
    await tester.pumpAndSettle();
    expect(calls.single['sidebar'], isTrue);
    expect(find.byKey(const Key('bunny.project.p3')), findsOneWidget);
    expect(find.byKey(const Key('bunny.project.p4')), findsNothing);
    expect(find.byKey(const Key('bunny.task.t4')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.t5')), findsNothing);
    final chat = find.byKey(const Key('bunny.drawer.chat'));
    final position = tester.getCenter(chat);
    for (final id in ['projects', 'tasks']) {
      final more = find.byKey(Key('bunny.$id.more'));
      await tester.ensureVisible(more);
      await tester.pumpAndSettle();
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(more, findsNothing);
      expect(tester.getCenter(chat), position);
    }
    expect(calls.last['projectLimit'], 9);
    expect(calls.last['taskLimit'], 15);
    expect(find.byKey(const Key('bunny.task.t14')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.t0')), findsOneWidget);
  });
  testWidgets('browser switches read native state and clearing requires confirmation', (tester) async {
    final prefs = {'enabled': true, 'vision': true};
    var clears = 0;
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'browserConfigure') prefs[call.arguments['key']] = call.arguments['value'];
      if (call.method == 'browserClear') clears++;
      return prefs;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
    await tester.pumpWidget(bunnyApp(const BunnyBrowserSettings()));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('browser.vision')));
    await tester.pumpAndSettle();
    expect(prefs['vision'], isFalse);
    await tester.tap(find.byKey(const Key('browser.enabled')));
    await tester.pumpAndSettle();
    expect(prefs['enabled'], isFalse);
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.vision'))).onChanged, isNull);
    await tester.tap(find.text('清理浏览会话'));
    await tester.pumpAndSettle();
    expect(clears, 0);
    await tester.tap(find.byType(FilledButton));
    await tester.pumpAndSettle();
    expect(clears, 1);
  });
}
