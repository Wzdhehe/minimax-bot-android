// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/ubuntu/ubuntu.dart';
import 'package:dsh_app/bunny/ubuntu/inputs.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  const channel = MethodChannel('bunny/ubuntu');
  testWidgets('toggle persists on page reopen and invalidates mounted file actions', (tester) async {
    var enabled = true;
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'disable') enabled = false;
      if (call.method == 'enable') enabled = true;
      return {'enabled': enabled, 'available': true};
    });
    await tester.pumpWidget(bunnyApp(Scaffold(
      appBar: AppBar(actions: [TaskFilesAction(session: 's', call: (_, [body]) async => {})]),
      body: const UbuntuSettingsTile(),
    )));
    await tester.pumpAndSettle();
    final files = find.byKey(const Key('bunny.task.ubuntuInputs'));
    expect(files, findsOneWidget);
    for (final before in [true, false]) {
      await tester.tap(find.byType(UbuntuSettingsTile));
      await tester.pumpAndSettle();
      final toggle = find.byKey(const Key('bunny.ubuntu.enabled'));
      expect(tester.widget<SwitchListTile>(toggle).value, before);
      await tester.tap(toggle);
      await tester.pumpAndSettle();
      expect(enabled, !before);
      Navigator.of(tester.element(toggle)).pop();
      await tester.pumpAndSettle();
      expect(files, enabled ? findsOneWidget : findsNothing);
    }
    expect(calls.where((op) => op == 'capability'), hasLength(3));
    expect(calls, isNot(contains('release')));
  });
  testWidgets('no image: explains disabled state', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      channel,
      (call) async => {'available': false, 'error': 'not_bundled'},
    );
    await tester.pumpWidget(bunnyApp(const UbuntuPage()));
    await tester.pumpAndSettle();
    expect(find.text('not_bundled'), findsOneWidget);
    expect(find.text('清理镜像缓存'), findsNothing);
  });
  testWidgets('busy lease disables clear, release requires confirmation', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      return {
        'available': true,
        'ubuntu': '24.04.5',
        'python': '3.12.15',
        'running': calls.length == 1,
        'occupied': calls.length == 1,
        'bytes': 1048576,
      };
    });
    await tester.pumpWidget(bunnyApp(const UbuntuPage()));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged, isNull);
    expect(find.text('1.0 MiB'), findsOneWidget);
    await tester.tap(find.text('清理镜像缓存'));
    expect(calls, ['status']);
    await tester.tap(find.text('释放环境'));
    await tester.pumpAndSettle();
    expect(calls, ['status']);
    await tester.tap(find.text('释放环境').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('清理镜像缓存'));
    await tester.pumpAndSettle();
    expect(calls, ['status', 'release', 'clear']);
  });
  testWidgets('review full native command before approving', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'approve') expect(call.arguments['proof'], 'one-shot');
      return {'text': 'print(42)', 'proof': 'one-shot'};
    });
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => approveUbuntu(context, 'task', 'id', () => true, () async {
                calls.add('submit');
              }),
              child: const Text('review'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('review'));
    await tester.pumpAndSettle();
    expect(find.text('print(42)'), findsOneWidget);
    expect(calls, ['review']);
    await tester.tap(find.text('允许一次'));
    await tester.pumpAndSettle();
    expect(calls, ['review', 'approve', 'submit']);
  });

  test('mode scope never auto-approves skill or publish', () {
    for (final mode in ['default', 'auto', 'bypassPermissions']) {
      expect(ubuntuCanRemember(mode, 'export'), isFalse);
      expect(ubuntuCanRemember(mode, 'skill'), isFalse);
      expect(ubuntuCanRemember(mode, 'python'), mode != 'default');
      expect(ubuntuCanRemember(mode, 'bash'), mode == 'bypassPermissions');
    }
  });
  testWidgets('task consent is separate from approve once', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'grantTask') expect(call.arguments['mode'], 'auto');
      return {'policy': 'auto', 'operation': 'python', 'text': 'print(42)', 'proof': 'once'};
    });
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => approveUbuntu(context, 's', 'id', () => true, () async {
                calls.add('submit');
              }, mode: 'auto'),
              child: const Text('review'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('review'));
    await tester.pumpAndSettle();
    expect(find.text('允许一次'), findsOneWidget);
    await tester.tap(find.text('本任务允许'));
    await tester.pumpAndSettle();
    expect(calls, ['review', 'grantTask', 'submit']);
  });
  for (final append in [false, true]) {
    testWidgets('library selection sends version and id only, append=$append', (tester) async {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async => {'available': true});
      Map<String, dynamic>? saved;
      await tester.pumpWidget(
        bunnyApp(
          UbuntuInputs(
            session: 'one',
            call: (path, [body]) async {
              if (body?['op'] == 'list') {
                return {
                  'files': [
                    {'id': 'f', 'path': 'a.csv', 'size': 3, 'version': 'v1'},
                  ],
                };
              }
              if (body?['items'] != null) saved = body;
              return {
                'items': [],
                if (append)
                  'fixed': [
                    {'name': 'old.csv', 'alias': 'old.csv', 'id': 'old', 'size': 42},
                  ],
              };
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      if (append) expect(find.text('old.csv'), findsOneWidget);
      await tester.tap(find.text('a.csv'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('保存'));
      await tester.pumpAndSettle();
      expect(saved?['items'], [
        {'kind': 'library', 'id': 'f', 'version': 'v1'},
      ]);
      expect(saved?['sessionId'], 'one');
    });
  }

  testWidgets('no local processing action without a bundled environment', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (_) async => {'available': false});
    await tester.pumpWidget(bunnyApp(TaskFilesAction(session: 's', call: (_, [body]) async => {})));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.ubuntuInputs')), findsNothing);
  });

  testWidgets('show fixed inputs without loading the library or suggesting setup', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (_) async => {'available': true});
    final ops = <String>[];
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: TaskFilesAction(
            session: 's',
            call: (_, [body]) async {
              ops.add(body!['op'] as String);
              return {
                'locked': true,
                'items': [
                  {'name': '价格.csv', 'alias': 'attachment.csv', 'size': 32},
                ],
              };
            },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.ubuntuInputs')));
    await tester.pumpAndSettle();
    expect(find.text('任务文件'), findsOneWidget);
    expect(find.text('价格.csv'), findsOneWidget);
    expect(find.text('保存'), findsNothing);
    expect(ops, ['ubuntuInputs']);
  });
}
