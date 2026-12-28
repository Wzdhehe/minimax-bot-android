// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_frame_window.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/bunny/bunny_performance.dart' show BunnyPerformance, PerformancePage;
import 'package:mbot_settings/mbot_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  test('separate refresh budgets by scene without counting unknown rates', () {
    final w = FrameWindow(0, 100000);
    for (final (i, hz) in <double?>[60, 90, 120, null].indexed) {
      w.mark(100 * i, Scene.settings.bit, hz);
      w.add(100 * i, 11000, 12000, 19000);
    }
    final stats = (summarizeFrames(w.snapshot(), 0)['scenes'] as Map)['settings'] as Map;
    expect(stats['overBudgetPercent'], 66.67);
    final grouped = stats['byRefreshHz'] as Map;
    expect(grouped['60']['overBudget'], 0);
    expect(grouped['90']['rasterOver'], 1);
    expect(grouped['120']['uiOver'], 1);
    expect(grouped['120']['buildUs']['p99'], 11000);
    expect(grouped['unknown']['overBudgetPercent'], isNull);
  });
  testWidgets('three settings and provider round trips do no read-only reloads', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(960, 850);
    addTearDown(t.view.reset);
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    var mmx = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'providers' || call.method == 'deleteProvider') return {'providers': []};
      if (call.method == 'mmxState') {
        mmx++;
        return {'ready': false};
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final client = FakeBunnyClient();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    client.calls.clear();
    mmx = 0;
    for (var i = 0; i < 3; i++) {
      await t.tap(find.byKey(const Key('bunny.preferences')).last);
      await t.pumpAndSettle();
      final tile = find.byKey(const Key('bunny.models.providers'));
      final original = t.widget(tile);
      await t.tap(tile);
      await t.pumpAndSettle();
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(t.widget(tile), same(original));
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
    }
    final counts = {
      for (final action in ['tasks', 'state', 'ubuntu']) action: client.calls.where((e) => e.$1 == action).length,
      'mmx': mmx,
    };
    debugPrint('V8 visits $counts');
    expect(counts.values, everyElement(0));
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.models.providers')));
    await t.pumpAndSettle();
    final port = t.widget<MbotProviderSettingsPage>(find.byType(MbotProviderSettingsPage)).port;
    await port.delete('mock');
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(client.calls.where((e) => e.$1 == 'state'), hasLength(1));
    expect(mmx, 1);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
  });
  testWidgets('reverse scroll reuses the same thumbnail bytes after tile recycling', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = List.generate(
      500,
      (i) => <String, dynamic>{
        'id': 't$i',
        'role': 'user',
        'text': 'message $i',
        if (i == 499) ...{
          'file': 'a.png',
          'fileKind': 'local',
          'fileThumb': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        },
      },
    );
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final thumb = find.byKey(const Key('bunny.user.thumb.t499'));
    ImageProvider image() => t.widget<Image>(find.descendant(of: thumb, matching: find.byType(Image))).image;
    final original = image();
    final dynamic home = t.state(find.byType(BunnyHome));
    final scroll = home.scroll as ScrollController;
    var hits = 0;
    for (int i = 0; i < 5; i++) {
      scroll.jumpTo(3200);
      await t.pumpAndSettle();
      expect(thumb, findsNothing);
      scroll.jumpTo(0);
      await t.pumpAndSettle();
      if (image() == original) hits++;
    }
    debugPrint('V8 thumbnail hits $hits/5');
    expect(hits, 5);
    scroll.jumpTo(3200);
    await t.pumpAndSettle();
    t.binding.handleMemoryPressure();
    scroll.jumpTo(0);
    await t.pumpAndSettle();
    expect(image(), isNot(original));
  });
  testWidgets('settings owns a stable slide and releases detail and transition signals', (t) async {
    int us = 0;
    final p = BunnyPerformance(clock: () => us++);
    final key = GlobalKey<NavigatorState>();
    await t.pumpWidget(
      MaterialApp(
        navigatorKey: key,
        home: PerformancePage(p, Scene.mainChat.bit, child: const SizedBox()),
      ),
    );
    p.start(() {});
    addTearDown(() => p.stop(disposing: true));
    List scenes() => (p.snapshot()['sceneTimeline'] as List).last['scenes'] as List;
    final nav = key.currentState!;
    final route = BunnySlideRoute<void>(
      builder: (_) => PerformancePage(p, Scene.settings.bit, child: const Scaffold()),
    );
    nav.push(route);
    await t.pump();
    await t.pump(const Duration(milliseconds: 40));
    expect(scenes(), containsAll(['opening', 'settings']));
    final pos = t.widget<SlideTransition>(find.byType(SlideTransition).last).position;
    await t.pump(const Duration(milliseconds: 60));
    expect(t.widget<SlideTransition>(find.byType(SlideTransition).last).position, same(pos));
    await t.pumpAndSettle();
    nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold()));
    await t.pump();
    await t.pump(const Duration(milliseconds: 60));
    expect(scenes(), containsAll(['settingsDetail', 'opening']));
    await t.pumpAndSettle();
    nav.pop();
    await t.pump();
    await t.pump(const Duration(milliseconds: 50));
    expect(scenes(), contains('returning'));
    await t.pumpAndSettle();
    expect(scenes(), ['settings']);
    route.handleStartBackGesture(progress: 1);
    route.handleUpdateBackGestureProgress(progress: 0.55);
    await t.pump();
    expect(scenes(), containsAll(['settings', 'returning', 'transition', 'backGesture']));
    expect(scenes(), isNot(contains('opening')));
    route.handleCancelBackGesture();
    await t.pumpAndSettle();
    expect(scenes(), ['settings']);
    route.handleStartBackGesture(progress: 1);
    route.handleUpdateBackGestureProgress(progress: 0.4);
    await t.pump();
    route.handleCommitBackGesture();
    await t.pump();
    await t.pump(const Duration(milliseconds: 50));
    expect(scenes(), contains('returning'));
    await t.pumpAndSettle();
    expect(scenes(), containsAll(['mainChat', 'idle']));
    p.stop(disposing: true);
  });
  testWidgets('ten background cycles leave one sample tick then none on disposal', (t) async {
    final p = BunnyPerformance(clock: () => 0);
    int requests = 0;
    p.start(() => requests++);
    for (int i = 0; i < 10; i++) {
      p.didChangeAppLifecycleState(AppLifecycleState.hidden);
      p.didChangeAppLifecycleState(AppLifecycleState.paused);
      await t.pump(const Duration(seconds: 1));
      p.didChangeAppLifecycleState(AppLifecycleState.resumed);
    }
    expect(requests, 1);
    await t.pump(const Duration(seconds: 10));
    expect(requests, 2);
    p.stop(disposing: true);
    await t.pump(const Duration(seconds: 70));
    expect(requests, 2);
  });
  testWidgets('fast reversal through mixed history preserves settings return offset', (t) async {
    const chart = '''<mavis-widget version="1" kind="chart" title="Sample plot" streaming="complete" theme="app" capabilities="resize,download" policy="local-only">
<mavis-data name="bunny" type="application/json">{"mode":"line","series":[{"name":"data","values":[1,3,1,4]}]}</mavis-data>
<mavis-fallback>plot</mavis-fallback>
</mavis-widget>''';
    final c = FakeBunnyClient();
    c.state['widgetsEnabled'] = true;
    c.state['messages'] = List.generate(
      1000,
      (i) => <String, dynamic>{
        'id': 'mixed$i',
        'role': i % 7 == 0 ? 'user' : 'assistant',
        'text': switch (i % 7) {
          1 => '## Notes\n\n${'**text** ' * 100}',
          2 => '```dart\nvoid main() {}\n```',
          5 => chart,
          _ => 'row $i',
        },
        if (i % 7 == 0) ...{
          'file': 'test.png',
          'fileKind': 'local',
          'fileThumb': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        },
        if (i % 7 == 3)
          'ask': {
            'status': 'answered',
            'permission': {'requestId': 'p$i', 'decision': 'allow'},
          },
        if (i % 7 == 4) 'taskReport': {'taskId': 'job$i', 'state': 'completed', 'title': 'Job $i'},
      },
    );
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    expect(find.text('Sample plot'), findsWidgets);
    final dynamic home = t.state(find.byType(BunnyHome));
    final scroll = home.scroll as ScrollController;
    final list = find.byWidgetPredicate((w) => w is ListView && w.controller == scroll);
    scroll.jumpTo(4000);
    await t.pumpAndSettle();
    await t.fling(list, const Offset(0, 250), 4000);
    await t.pump(const Duration(milliseconds: 50));
    final peak = scroll.offset;
    await t.fling(list, const Offset(0, -150), 1600);
    await t.pumpAndSettle();
    final y = scroll.offset;
    expect(y, inExclusiveRange(1, peak));
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(scroll.offset, closeTo(y, 1));
  });
}
