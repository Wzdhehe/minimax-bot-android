// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_attachments.dart';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/plugin_compat/composer_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../bots/bunny_test_support.dart';
import '../bots/bunny_tasks_test.dart' show detailResponse, taskDetail;

const skill = {'kind': 'skill', 'id': 'v11-demo', 'name': 'outline', 'revision': 'r1'};
const plugin = {'kind': 'plugin', 'id': 'echo-only', 'revision': 'r1'};
final rows = [
  {...skill, 'label': '大纲', 'description': '整理章节', 'source': '演示插件', 'body': 'excluded', 'path': 'excluded'},
  {...plugin, 'label': '无技能插件'},
  {'kind': 'plugin', 'id': 'v11-demo', 'revision': 'r1', 'label': '演示插件'},
  {...skill, 'id': 'builtin', 'label': '内置'},
  {...skill, 'id': 'standalone', 'label': '独立'},
];
Finder key(String s) => find.byKey(Key(s));
Future<void> tap(WidgetTester t, Finder f) async {
  await t.tap(f);
  await t.pumpAndSettle();
}

class Harness {
  final client = FakeBunnyClient();
  final picker = FakePicker();
  List<Map<String, String>> items = [...rows];
  String epoch = 'v1';
  final reads = <Map>[], appends = <Map>[];
  Completer<void>? pending;
  bool broken = false, failAppend = false;
  Future<void> mount(WidgetTester t, {bool task = false, bool dark = false}) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (c) async => {'epoch': epoch, 'active': 'test', 'authenticated': true});
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    client.handler = (action, body) async {
      if (action == 'composerCatalog') {
        reads.add(body!);
        final snapshot = items;
        if (broken) throw StateError('offline');
        if (pending != null) await pending!.future;
        return {'__handled__': true, 'items': snapshot};
      }
      if (action == 'task') return {'__handled__': true, ...detailResponse(taskDetail(), [])};
      if (action == 'task/append') {
        appends.add(body!);
        if (failAppend) throw StateError('offline');
        return {'__handled__': true, 'advanced': true};
      }
      return {};
    };
    final settings = await memorySettings();
    await t.pumpWidget(
      bunnyApp(
        task
            ? BunnyTaskDetailPage(sessionId: 'task-1', settings: settings, call: client.call, client: client)
            : BunnyHome(picker: picker, settings: settings, client: client),
        dark: dark,
      ),
    );
    await t.pumpAndSettle();
  }

  Future<void> plus(WidgetTester t, String kind) async {
    await tap(t, key('bunny.attach'));
    await tap(t, key('bunny.attach.$kind'));
  }
}

void main() {
  test('slash boundaries, URLs, date, path and composition', () {
    for (final text in ['https://a/b', '2026/01/01', 'x/a', '/tmp/path', 'a /b/c', '//host', '/a\\b']) {
      expect(
        slashToken(
          TextEditingValue(
            text: text,
            selection: TextSelection.collapsed(offset: text.length),
          ),
        ),
        isNull,
      );
    }
    expect(
      slashToken(
        const TextEditingValue(
          text: '/zh',
          selection: TextSelection.collapsed(offset: 3),
          composing: TextRange(start: 1, end: 3),
        ),
      ),
      isNull,
    );
  });
  for (final task in [false, true]) {
    final field = key(task ? 'bunny.task.append.field' : 'bunny.draft');
    final send = key(task ? 'bunny.task.append.send' : 'bunny.send');
    testWidgets('task=$task plus, remove, dedupe, slash mid-text and send', (t) async {
      final h = Harness();
      await h.mount(t, task: task, dark: task);
      expect(h.reads, isEmpty);
      await h.plus(t, 'plugin');
      await t.enterText(key('composer.search'), 'echo-only');
      await tap(t, find.text('无技能插件'));
      expect(find.byType(InputChip), findsOneWidget);
      await tap(t, find.byIcon(Icons.cancel).last);
      expect(find.byType(InputChip), findsNothing);
      await h.plus(t, 'plugin');
      await tap(t, find.text('无技能插件'));
      await h.plus(t, 'skill');
      await t.enterText(key('composer.search'), '整理章节');
      await tap(t, find.text('大纲'));
      await t.showKeyboard(field);
      t.testTextInput.updateEditingValue(
        const TextEditingValue(text: '请 /演示 保留', selection: TextSelection.collapsed(offset: 5)),
      );
      await t.pumpAndSettle();
      await tap(t, find.text('大纲'));
      final draft = t.widget<TextField>(field).controller!;
      expect(draft.text, '请  保留');
      expect(draft.selection.extentOffset, 2);
      expect(find.byType(InputChip), findsNWidgets(2));
      expect(h.reads.length, 4);
      expect(h.client.sentBodies, isEmpty);
      expect(h.appends, isEmpty);
      await t.tap(send);
      await t.pump(const Duration(milliseconds: 100));
      await t.pump();
      expect(h.reads.length, 5);
      for (final req in h.reads) {
        expect(req, task ? {'sessionId': 'task-1'} : {});
      }
      final body = task ? h.appends.single : h.client.sentBodies.single;
      expect(body['selections'], [plugin, skill]);
      expect(body['text'], '请  保留');
      expect(find.byType(InputChip), findsNothing);
      await t.pumpWidget(const SizedBox());
    });
  }
  testWidgets('local filter, back, literal path and legacy payload', (t) async {
    final h = Harness()
      ..items = [
        ...rows,
        for (int i = 0; i < 1000; i++) {...skill, 'id': 'id$i', 'label': 'row$i'},
      ];
    await h.mount(t);
    final field = key('bunny.draft');
    await t.enterText(field, '/');
    await t.pumpAndSettle();
    expect(find.byType(ListTile).evaluate().length, lessThan(30));
    expect(find.text('内置'), findsOneWidget);
    expect(find.text('独立'), findsOneWidget);
    await t.enterText(field, '/row999');
    await t.pumpAndSettle();
    expect(find.text('row999'), findsOneWidget);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.text('row999'), findsNothing);
    await t.enterText(field, '/tmp');
    await t.enterText(field, '/tmp/a');
    expect(h.reads.length, 1);
    await t.tap(key('bunny.send'));
    await t.pump();
    expect(h.client.sentBodies.single, {'text': '/tmp/a'});
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('retry preserves selection, checks owner, revision, eligibility and conflict', (t) async {
    final h = Harness();
    await h.mount(t);
    await t.enterText(key('bunny.draft'), '执行 /大纲');
    await t.pumpAndSettle();
    await tap(t, find.text('大纲'));
    h.client.failSend = 'offline';
    await tap(t, key('bunny.send'));
    expect(find.byType(InputChip), findsOneWidget);
    final retry = key('bunny.retry.local-1');
    h.epoch = 'v2';
    await tap(t, retry);
    expect(find.text(reselectMessage), findsOneWidget);
    h.epoch = 'v1';
    for (final items in <List<Map<String, String>>>[
      [],
      [...rows, skill],
      [
        {...skill, 'revision': 'r2'},
      ],
    ]) {
      h.items = items;
      await tap(t, retry);
    }
    expect(h.client.sentBodies.length, 1);
    h.items = rows;
    await t.tap(retry);
    await t.pump();
    await t.pump();
    expect(h.client.sentBodies.last['selections'], [skill]);
    expect(h.client.sentBodies.length, 2);
    expect(find.byType(InputChip), findsNothing);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('late response after cancel, unavailable retry and empty search', (t) async {
    final h = Harness()..pending = Completer<void>();
    await h.mount(t);
    await h.plus(t, 'skill');
    await tap(t, find.byTooltip('关闭选择'));
    h.pending!.complete();
    h.broken = true;
    await h.plus(t, 'plugin');
    h.broken = false;
    await tap(t, find.text('目录不可用，点击重试'));
    await t.enterText(key('composer.search'), 'missing');
    await t.pumpAndSettle();
    expect(find.textContaining('没有匹配项'), findsOneWidget);
    expect(h.reads.length, 3);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('quote and image survive picking and failed validation; IME commit opens once', (t) async {
    final h = Harness();
    h.client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': '原始引用'},
    ];
    h.picker.image = BunnyAttachment(
      name: 'pic.png',
      mime: 'image/png',
      kind: BunnyAttachmentKind.image,
      size: 3,
      bytes: Uint8List.fromList([1, 2, 3]),
    );
    await h.mount(t);
    await t.longPress(key('bunny.bubble.a1'));
    await t.pumpAndSettle();
    await tap(t, key('bunny.menu.reply.a1'));
    t.state<BunnyHomeState>(find.byType(BunnyHome)).quoteTask('task-1', '评测');
    await t.pumpAndSettle();
    await tap(t, key('bunny.attach'));
    await tap(t, key('bunny.attach.image'));
    await t.showKeyboard(key('bunny.draft'));
    const value = TextEditingValue(
      text: '原文 /da',
      selection: TextSelection.collapsed(offset: 6),
      composing: TextRange(start: 4, end: 6),
    );
    t.testTextInput.updateEditingValue(value);
    await t.pumpAndSettle();
    expect(h.reads, isEmpty);
    t.testTextInput.updateEditingValue(value.copyWith(text: '原文 /大纲', composing: TextRange.empty));
    await t.pumpAndSettle();
    await tap(t, find.text('大纲'));
    h.broken = true;
    await tap(t, key('bunny.send'));
    expect(h.client.sentBodies, isEmpty);
    expect(key('bunny.quote'), findsOneWidget);
    expect(key('bunny.attachment'), findsOneWidget);
    h.broken = false;
    await t.tap(key('bunny.send'));
    await t.pump();
    final body = h.client.sentBodies.single;
    expect(body['file']['base64'], 'AQID');
    expect(body['quote']['text'], '原始引用');
    expect(body['quote']['messageId'], 'a1');
    expect(body['taskRefs'], [{'sessionId': 'task-1'}]);
    expect(body['selections'], [skill]);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('switch session clears tags and prevents late catalogue commit on narrow keyboard', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 670);
    t.view.viewInsets = const FakeViewPadding(bottom: 280);
    addTearDown(t.view.reset);
    final controller = TextEditingController();
    addTearDown(controller.dispose);
    final messenger = t.binding.defaultBinaryMessenger;
    const channel = MethodChannel('minimax/bot-settings');
    messenger.setMockMethodCallHandler(channel, (c) async => {'epoch': 'one'});
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final k = GlobalKey<ComposerPickerState>();
    final gate = Completer<void>();
    bool hold = false;
    Future<void> open(String session) async {
      await t.pumpWidget(
        MaterialApp(
          theme: ThemeData.dark(),
          home: Scaffold(
            body: Align(
              alignment: Alignment.bottomCenter,
              child: MediaQuery(
                data: MediaQueryData.fromView(t.view).copyWith(textScaler: TextScaler.linear(1.6)),
                child: ComposerPicker(
                  key: k,
                  draft: controller,
                  session: session,
                  read: () async {
                    if (hold) await gate.future;
                    return {
                      'items': [
                        {...skill, 'label': '大纲', 'description': '很长的中文说明' * 40},
                      ],
                    };
                  },
                  child: TextField(controller: controller),
                ),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
    }

    await open('task1');
    await t.enterText(find.byType(TextField), '/');
    await t.pumpAndSettle();
    await tap(t, find.text('大纲'));
    expect(k.currentState!.selection, isNotNull);
    hold = true;
    await t.enterText(find.byType(TextField), '再次 /');
    await t.pump();
    await open('task2');
    gate.complete();
    await t.pumpAndSettle();
    expect(k.currentState!.selection, isNull);
    expect(find.text('大纲'), findsNothing);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('task retry revalidates and preserves original request id', (t) async {
    final h = Harness()..failAppend = true;
    await h.mount(t, task: true);
    await t.enterText(key('bunny.task.append.field'), '追加任务');
    await h.plus(t, 'skill');
    await tap(t, find.text('大纲'));
    expect(find.byType(InputChip), findsOneWidget);
    final send = key('bunny.task.append.send');
    await tap(t, send);
    expect(h.appends.first["selections"], [skill]);
    expect(find.byType(InputChip), findsOneWidget);
    expect(h.appends.length, 1);
    h.failAppend = false;
    h.items = [];
    await tap(t, send);
    expect(h.appends.length, 1);
    h.items = rows;
    await tap(t, send);
    expect(h.appends.length, 2);
    expect(h.appends.last['requestId'], h.appends.first['requestId']);
    expect(h.appends.last['selections'], [skill]);
    expect(h.reads.length, 4);
    expect(find.byType(InputChip), findsNothing);
    await t.pumpWidget(const SizedBox());
  });
}
