// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_diagnostics.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

class _Disconnected extends FakeBunnyClient {
  @override
  Future<void> connect() async => throw const FormatException();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      const MethodChannel('dsh/diagnostics'),
      (call) async => {
        'app': {'versionName': '1.0', 'token': 'secret'},
        'device': {'model': 'test', 'id': 'secret'},
      },
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('minimax/bot-runtime'),
      (call) async => {'phase': 'failed', 'code': 'bot_bootstrap_failed', 'token': 'secret'},
    );
  });
  testWidgets('only explicit reports request storage and export numeric categories', (tester) async {
    final log = BunnyLog();
    var scans = 0;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('dsh/diagnostics'),
      (call) async {
        if (call.method != 'bunnyStorage') return {};
        scans++;
        return {
          'complete': false, 'visited': 5, 'secret': '/private',
          'androidUid': {'appBytes': 100, 'dataBytesIncludingCache': 60, 'cacheBytes': 10, 'path': '/private'},
          'total': {'logicalBytes': 123, 'allocatedBytes': 512},
          'groups': {
            'secret': {'files': 8},
            'wal': {'files': 1, 'path': '/private', 'logicalBytes': 'secret'},
          },
        };
      },
    );
    await log.sample(force: true);
    expect(scans, 0);
    final data = jsonDecode(await log.report())['storage'];
    expect(scans, 1);
    expect(data['complete'], isFalse);
    expect(data['groups'], {'wal': {'files': 1}});
    expect(data['total']['allocatedBytes'], 512);
    expect(data['androidUid'], {'appBytes': 100, 'dataBytesIncludingCache': 60, 'cacheBytes': 10});
    expect(jsonEncode(data), isNot(contains('/private')));
  });


  testWidgets('context metrics export only bounded counters and known labels', (tester) async {
    final log = BunnyLog();
    log.observeContext({
      'count': 2,
      'secret': 'secret',
      'samples': List.filled(30, {
        'role': 'task',
        'change': 'secret',
        'input': 30,
        'output': -1,
        'cacheRead': 'secret',
        'body': 'secret',
        'elapsedMs': 7,
      }),
    });
    final text = await log.report();
    expect(text, isNot(contains('secret')));
    final data = jsonDecode(text)['contextMetrics'];
    expect(data['count'], 2);
    expect(data['samples'], hasLength(16));
    expect(data['samples'][0]['input'], 30);
    expect(data['samples'][0]['output'], isNull);
    expect(data['samples'][0]['role'], 'task');
  });

  testWidgets('failed startup still allows local export', (tester) async {
    await tester.pumpWidget(bunnyApp(BunnyHome(client: _Disconnected(), settings: await memorySettings())));
    await tester.pumpAndSettle();
    await tester.tap(find.text('导出诊断日志'));
    await tester.pumpAndSettle();
    expect(tester.widget<SelectableText>(find.byType(SelectableText)).data, contains('bot_bootstrap_failed'));
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
  });

  testWidgets('bounded diagnostics omit arbitrary input, errors and tool data', (tester) async {
    final log = BunnyLog();
    for (int i = 0; i < 230; i++) {
      log.record(i.isEven ? 'send' : 'task', 'ok');
    }
    log.record('secret/path', 'secret');
    log.record('secret/path', 'secret');
    final events = [
      for (int i = 0; i < 65; i++)
        {
          'type': 'tool.finished',
          'seq': i,
          'createdAtMs': i,
          'payload': {
            'name': 'python',
            'durationMs': 250,
            'status': 'failed',
            'args': 'secret',
            'result': 'secret',
            'error': 'secret',
            'toolCallId': 'secret',
          },
        },
    ];
    log.observeTools(events);
    log.observeTools([events.last]);
    final text = await log.report();
    expect(text, isNot(contains('secret')));
    final data = jsonDecode(text);
    expect(data['events'], hasLength(200));
    expect(data['events'].last['count'], 2);
    expect(data['observedTaskTools'], hasLength(60));
    expect(data['observedTaskTools'].last['durationMs'], 250);
    expect(data['observedTaskTools'].last['tool'], 'python');
  });

  testWidgets('review before saving, cancel has no effect, only previewed bytes saved', (tester) async {
    String? saved;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => exportBunnyLog(
                context,
                saveFile: (name, bytes) async {
                  saved = utf8.decode(bytes);
                  return Uri.parse('content://local/test');
                },
              ),
              child: const Text('Export'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Export'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(saved, isNull);
    await tester.tap(find.text('Export'));
    await tester.pumpAndSettle();
    final preview = tester.widget<SelectableText>(find.byType(SelectableText)).data;
    await tester.tap(find.text('Save file'));
    await tester.pumpAndSettle();
    expect(saved, preview);
    expect(saved, contains('bunny-diagnostics-v1'));
  });

  testWidgets('settings opens diagnostics', (tester) async {
    await tester.pumpWidget(bunnyApp(BunnyHome(client: FakeBunnyClient(), settings: await memorySettings())));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.preferences')));
    await tester.pumpAndSettle();
    final support = find.byKey(const Key('bunny.models.support'));
    await tester.scrollUntilVisible(support, 300, scrollable: find.byType(Scrollable).last);
    await tester.pumpAndSettle();
    await tester.tap(support);
    await tester.pumpAndSettle();
    final tile = find.byKey(const Key('bunny.models.diagnostics'));
    await tester.scrollUntilVisible(
      tile, 350,
      scrollable: find.descendant(of: find.byKey(const Key('bunny.preferences.sections')), matching: find.byType(Scrollable)).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(tile);
    await tester.pumpAndSettle();
    expect(find.text('保存文件'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
  });

  testWidgets('separate failures, bounded trace and performance counters survive polling', (tester) async {
    final log = BunnyLog();
    log.observeState({
      'terminal': 'failed',
      'messages': [
        {'role': 'user', 'failure': 'provider_timeout'},
      ],
    });
    log.browser({'phase': 'network', 'url': 'secret'});
    for (var i = 0; i < 230; i++) {
      log.record(i.isEven ? 'state' : 'task', 'ok');
    }
    log.request('state', 22, failed: true);
    log.request('diagnostics', 12);
    log.frameSample(20000, 300);
    final row = {
      'stage': 'model',
      'code': 'provider_timeout',
      'status': 'failed',
      'role': 'assistant',
      'mode': 'secret',
      'args': 'secret',
      'tool': 'secret',
      'step': -1,
      'ms': 12,
    };
    final text = await log.report(
      runtimeTrace: () async => {
        'events': List.filled(105, row),
        'failures': [row],
        'samples': [
          {'cpuMs': 2, 'raw': 'secret'},
        ],
      },
    );
    expect(text, isNot(contains('secret')));
    final data = jsonDecode(text);
    expect(data['recentFailures'][0]['result'], 'provider_timeout');
    expect(data['recentFailures'][1]['result'], 'network');
    expect(data['runtimeTrace']['events'], hasLength(96));
    expect(data['runtimeTrace']['failures'][0]['code'], 'provider_timeout');
    expect(data['runtimeTrace']['failures'][0]['step'], isNull);
    expect(data['runtimeTrace']['samples'][0]['cpuMs'], 2);
    expect(data['requests']['state']['exceptions'], 1);
    expect(data['requests']['diagnostics']['count'], 1);
    expect(data['frameStages']['over16667Us'], 1);
  });

  testWidgets('runtime trace failure does not prevent export', (tester) async {
    final text = await BunnyLog().report(runtimeTrace: () async => throw Exception('secret'));
    expect(text, isNot(contains('secret')));
    expect(jsonDecode(text)['runtimeTrace']['available'], false);
  });
}
