// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';
import 'dart:convert';
import 'dart:math' as math;

import 'package:dsh_app/bunny/widgets/message.dart';
import 'package:dsh_app/bunny/widgets/protocol.dart';
import 'package:dsh_app/bunny/widgets/plots.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../bunny_test_support.dart';
import '../bunny_tasks_test.dart' show taskEvent, taskDetail, detailResponse;

final examples = (jsonDecode(File('../tooling/bunny-widgets/examples.json').readAsStringSync()) as List).cast<String>();
Widget demo(String text, {bool enabled = true, bool stream = false, bool Function(String)? fill}) => WidgetMessage(
  text: text,
  eligible: true,
  enabled: enabled,
  streaming: stream,
  valid: () => enabled,
  fill: fill ?? (_) => false,
  markdown: (s) => Text(s),
);
Widget page(Widget content, {bool dark = false, double scale = 1}) => MaterialApp(
  theme: dark ? ThemeData.dark() : ThemeData.light(),
  home: Scaffold(
    body: MediaQuery(
      data: MediaQueryData(size: const Size(320, 800), textScaler: TextScaler.linear(scale)),
      child: SingleChildScrollView(child: content),
    ),
  ),
);
void main() {
  test('stream resumes closed widgets with the same limits and output as full replay', () {
    final stream = MavisStreamCursor();
    final first = examples.first;
    final card = stream.append(first).firstWhere((part) => part.envelope != null);
    final more = stream.append('$first\ntail');
    expect(identical(card, more.firstWhere((part) => part.envelope != null)), isTrue);
    List<Object> snapshot(List<MavisPart> parts) => [
      for (final p in parts) (p.text, p.pending, p.plain, p.envelope?.data.single.content),
    ];
    for (final text in [
      '$first\n$first',
      '$first\n```\n$first\n```',
      '$first\n<mavis-widget',
      examples.take(10).join('\n'),
      'edit\n${examples[1]}',
      '${examples[1]}\n${'x' * 131072}',
      'plain',
    ]) {
      expect(snapshot(stream.append(text)), snapshot(splitMavis(text, streaming: true)));
    }
  });
  test('mixed, duplicate, fenced, inline, unsupported, malformed and interrupted', () {
    final first = examples.first;
    expect(splitMavis('plain').single.text, 'plain');
    expect(splitMavis(examples.last).where((p) => p.envelope != null).length, 2);
    expect(splitMavis('$first\n$first').where((p) => p.envelope != null).length, 1);
    for (final s in ['```html\n$first\n```', '~~~\n$first\n~~~', '`\n$first\n`', '    $first', '> $first']) {
      expect(splitMavis(s).every((p) => p.envelope == null), true);
    }
    for (final s in [
      first.replaceFirst('version="1"', 'version="2"'),
      first.replaceFirst('application/json', 'text/html'),
      first.replaceFirst('theme="app"', 'policy="trusted-cdn"'),
      first.replaceFirst('{', '{['),
      first * 1000,
    ]) {
      expect(splitMavis(s).first.envelope, isNull);
    }
    for (int i = 1; i < first.length; i++) {
      final chunk = first.substring(0, i);
      expect(splitMavis(chunk, streaming: true).last.pending, true, reason: 'offset $i');
      expect(splitMavis(chunk).last.pending, false);
    }
    final nested = first.replaceFirst('"sine"', '"sine","prompt":"</mavis-widget> & 中文"');
    expect(splitMavis(nested).single.envelope, isNotNull);
    final script = first.replaceFirst('<mavis-data', '<script>while(true){}\n$first\n</script><mavis-data');
    expect(splitMavis(script).every((e) => e.envelope == null), true);
  });
  test('bounded input and public URL policy', () {
    for (final url in [
      'javascript:1',
      'http://example.com',
      'https://127.0.0.1',
      'https://localhost',
      'https://user@example.com',
      'https://box.local',
      'file:///secret',
      'content://x',
    ]) {
      expect(visualLink(url), isNull);
    }
    expect(visualLink('https://example.com/a'), isNotNull);
    for (final v in [double.nan, double.infinity, 1e20]) {
      expect(() => value(v), throwsFormatException);
    }
    expect(
      () => Scene({
        'mode': 'line',
        'series': [
          {'name': 'a', 'values': List.filled(300, 1)},
        ],
      }),
      throwsFormatException,
    );
  });
  test('analytic cases and numerical bounds', () {
    expect(simulation('sine', [2, 1, 0]).lines.first[30].dy, closeTo(2, 1e-6));
    expect(simulation('rc', [1, 100, 5]).lines[1][48].dy, closeTo(5 / math.e, 1e-6));
    final ac = simulation('ac', [50, 220, 0]);
    for (int i = 0; i < 240; i++) {
      expect(ac.lines.fold<double>(0, (sum, l) => sum + l[i].dy), closeTo(0, 1e-8));
    }
    expect(simulation('projectile', [20, 45, 10]).lines.first.last.dx, closeTo(40, 1e-8));
    expect(simulation('spring', [1, 0, 1]).lines.first.last.dy, closeTo(math.cos(10), 1e-8));
    expect(simulation('interest', [100, 10, 2]).lines.first.last.dy, closeTo(121, 1e-8));
    expect(simulation('pid', [0, 0, 0]).lines.first.last.dy, 0);
    expect(simulation('pid', [3, 1, .4]).lines.first.last.dy, closeTo(1, .05));
    expect(simulation('matrix', [1, 2, 3, 4]).lines.last[2], const Offset(3, 7));
    expect(simulation('force', [10, 2]).lines.first.last.dy, 62.5);
  });
  testWidgets('real main and task bubbles restore same definition', (tester) async {
    // The host sample has a one-second timeout. This test deliberately
    // disposes both pages sooner, so provide the platform response.
    const channel = MethodChannel('dsh/diagnostics');
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'bunnySample');
      return <String, dynamic>{};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 1100);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['widgetsEnabled'] = true;
    client.state['messages'] = [
      {'id': 'w', 'role': 'assistant', 'text': examples[0]},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byType(Slider), findsNWidgets(3));
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: settings,
          call: (action, [body]) async => {
            ...detailResponse(taskDetail(latestSeq: 1), [
              taskEvent(
                seq: 1,
                type: 'message.assistant',
                payload: {'text': examples[0], 'messageId': 'm1', 'turnId': 't'},
              ),
            ]),
            'widgetsEnabled': true,
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(Slider), findsNWidgets(3));
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('all 12 scenes narrow, enlarged text, light/dark, disabled, stream and reload', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(264, 850);
    addTearDown(tester.view.reset);
    for (final (i, text) in examples.indexed) {
      await tester.pumpWidget(page(demo(text), dark: i.isOdd, scale: 1.45));
      await tester.pumpAndSettle();
      expect(find.byIcon(Icons.fullscreen), findsNWidgets(i == 11 ? 2 : 1));
      expect(tester.takeException(), isNull);
    }
    await tester.pumpWidget(page(demo(examples.first, enabled: false)));
    expect(find.byType(Slider), findsNothing);
    expect(find.textContaining('离线演示'), findsOneWidget);
    await tester.pumpWidget(page(demo('<mavis-widget ', stream: true)));
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    await tester.pumpWidget(page(demo(examples.first.replaceFirst('sine', 'unknown'))));
    expect(find.textContaining('离线演示'), findsOneWidget);
    await tester.pumpWidget(page(demo(examples.first)));
    await tester.pumpAndSettle();
    tester.binding.handleMemoryPressure();
    await tester.pump();
    expect(find.byType(Slider), findsNothing);
    await tester.tap(find.text('Reload'));
    await tester.pumpAndSettle();
    expect(find.byType(Slider), findsNWidgets(3));
  });
  testWidgets('local change, resize, fullscreen back and reset', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpWidget(page(demo(examples.first)));
    final height = tester.getSize(find.byType(WidgetMessage)).height;
    await tester.tap(find.byIcon(Icons.height));
    await tester.pump();
    expect(tester.getSize(find.byType(WidgetMessage)).height, greaterThan(height));
    await tester.pump(const Duration(milliseconds: 350));
    await tester.tap(find.byIcon(Icons.height));
    await tester.pump();
    await tester.drag(find.byType(Slider).first, const Offset(120, 0));
    await tester.pumpAndSettle();
    expect(tester.widget<Slider>(find.byType(Slider).first).value, greaterThan(1));
    await tester.tap(find.byIcon(Icons.fullscreen));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.screen_rotation), findsOneWidget);
    await tester.tap(find.byIcon(Icons.screen_rotation));
    await tester.pumpAndSettle();
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(tester.widget<Slider>(find.byType(Slider).first).value, greaterThan(1));
    await tester.tap(find.byIcon(Icons.restart_alt));
    await tester.pumpAndSettle();
    expect(tester.widget<Slider>(find.byType(Slider).first).value, 1);
  });
  testWidgets('forms only hand off after preview confirmation', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    String? draft;
    await tester.pumpWidget(
      page(
        demo(
          examples[10],
          fill: (v) {
            draft = v;
            return true;
          },
        ),
      ),
    );
    await tester.enterText(find.byType(TextField).first, 'hello');
    await tester.tap(find.text('Preview submission'));
    await tester.pumpAndSettle();
    expect(draft, isNull);
    await tester.tap(find.text('Confirm'));
    await tester.pumpAndSettle();
    expect(draft, contains('hello'));
  });
  testWidgets('bounded viewport and scroll disposal', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    for (final n in [1, 5, 20, 100]) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ListView.builder(key: ValueKey(n), itemCount: n, itemBuilder: (_, i) => demo(examples[4])),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.fling(find.byType(ListView), const Offset(0, -1200), 5000);
      await tester.pumpAndSettle();
      expect(find.byType(Slider).evaluate().length, lessThan(24));
    }
  });
  testWidgets('persistent setting toggles off in actual settings and shows fallback', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final client = FakeBunnyClient();
    client.state['widgetsEnabled'] = true;
    client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': examples.first},
    ];
    client.handler = (action, body) async {
      if (action == 'widgets') {
        client.state['widgetsEnabled'] = body!['enabled'];
        return {'__handled__': true, 'widgetsEnabled': body['enabled']};
      }
      return {};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.preferences')));
    await tester.pumpAndSettle();
    final tile = find.byKey(const Key('bunny.preferences.widgets'));
    await tester.ensureVisible(tile);
    await tester.pumpAndSettle();
    await tester.tap(tile);
    await tester.pumpAndSettle();
    expect(client.state['widgetsEnabled'], false);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.textContaining('离线演示'), findsOneWidget);
    expect(find.byType(Slider), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('foreground animation stops on pause and does not auto-restart', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpWidget(page(demo(examples[4])));
    await tester.tap(find.byIcon(Icons.play_arrow_rounded));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byIcon(Icons.pause), findsOneWidget);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
  });
  testWidgets('public controls require both capability and live message', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final raw = examples[9];
    var live = true;
    String? draft;
    await tester.pumpWidget(
      page(
        WidgetMessage(
          text: raw,
          eligible: true,
          enabled: true,
          streaming: false,
          valid: () => live,
          fill: (v) {
            draft = v;
            return true;
          },
          markdown: (v) => Text(v),
        ),
      ),
    );
    await tester.tap(find.text('Draft'));
    await tester.pumpAndSettle();
    live = false;
    await tester.tap(find.text('Confirm'));
    await tester.pumpAndSettle();
    expect(draft, isNull);
    await tester.pumpWidget(page(demo(raw.replaceFirst('sendPrompt', 'resize'))));
    expect(find.text('Draft'), findsNothing);
  });
  testWidgets('all chart types paint and remain bounded under zoom', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    for (final type in ['line', 'area', 'bar', 'scatter', 'radar', 'pie']) {
      final base = examples[0]
          .replaceFirst('interactive', 'chart')
          .replaceFirst(
            '{"mode": "sine"}',
            jsonEncode({
              'mode': type,
              'series': [
                {
                  'name': 'test',
                  'values': [1, 3, 1, 4],
                },
              ],
            }),
          );
      await tester.pumpWidget(page(demo(base)));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.zoom_in));
      await tester.pump();
      expect(tester.takeException(), isNull);
    }
  });
}
