// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:ui' show FrameTiming;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_diagnostics.dart';
import 'package:dsh_app/bunny/bunny_performance.dart';
import 'package:dsh_app/bunny/bunny_frame_window.dart' show FrameRow;
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_ask_card.dart';

import 'bunny_test_support.dart';

FrameTiming frame(int t) => FrameTiming(
  vsyncStart: t,
  buildStart: t,
  buildFinish: t + 20000,
  rasterStart: t + 21000,
  rasterFinish: t + 26000,
  rasterFinishWallTime: 0,
);
void main() {
  testWidgets('display switch during a delayed batch uses the historical rate', (t) async {
    int now = 0;
    final p = BunnyPerformance(clock: () => now);
    t.view.display.refreshRate = 60;
    addTearDown(t.view.display.resetRefreshRate);
    p.start(() {});
    now = 40000;
    t.view.display.refreshRate = 120;
    p.didChangeMetrics();
    now = 100000;
    p.timing([frame(1), frame(50000)]);
    final rows = p.snapshot()['_rows'] as List<FrameRow>;
    expect(rows.map((r) => r.hz), [60, 120]);
    p.stop(disposing: true);
  });
  testWidgets('batch after stop preserves earlier scene and excludes next turn', (t) async {
    int now = 1;
    final p = BunnyPerformance(clock: () => now);
    final page = Object();
    p.page(page, Scene.mainChat.bit);
    p.start(() {});
    now = 100000;
    p.page(page, Scene.settings.bit);
    now = 200000;
    p.stop();
    p.timing([frame(0), frame(100), frame(110000), frame(210000)]);
    final rows = p.snapshot()['_rows'] as List<FrameRow>;
    expect(rows.length, 2);
    expect(rows.first.tags & Scene.mainChat.bit, isNot(0));
    expect(rows.last.tags, Scene.settings.bit);
    await t.pump(const Duration(seconds: 2));
    p.timing([frame(120000)]);
    expect(p.count, 2);
  });
  testWidgets('no frame request, hidden poll cancellation, auto stop and restart', (t) async {
    var now = 0, reads = 0;
    final p = BunnyPerformance(clock: () => now);
    expect(p.snapshot()['state'], 'off');
    await t.pump();
    p.start(() {
      reads++;
    });
    p.start(() {
      reads++;
    });
    expect(t.binding.hasScheduledFrame, false);
    expect(reads, 1);
    p.didChangeAppLifecycleState(AppLifecycleState.paused);
    await t.pump(const Duration(seconds: 30));
    expect(reads, 1);
    p.didChangeAppLifecycleState(AppLifecycleState.resumed);
    now = 40000000;
    await t.pump(const Duration(seconds: 10));
    expect(reads, 2);
    now = 60000000;
    await t.pump(const Duration(seconds: 20));
    expect(p.active, false);
    final old = p.epoch;
    p.start(() {});
    p.resource(old, now, {'cpuMs': 3});
    expect(p.snapshot()['resources'], isEmpty);
    p.stop(disposing: true);
    expect(p.collecting, false);
    await t.pump(const Duration(minutes: 5));
  });
  testWidgets('CPU delta, device temperature, missing API, no free text or ids', (t) async {
    var now = 0;
    final p = BunnyPerformance(clock: () => now);
    p.start(() {});
    p.resource(p.epoch, 0, {
      'uptimeMs': 10,
      'cpuMs': 20,
      'batteryPercent': 70,
      'url': 'https://secret',
      'rssBytes': 'secret',
    });
    now = 1000000;
    p.resource(p.epoch, now, {
      'uptimeMs': 1010,
      'cpuMs': 1520,
      'batteryPercent': 69,
      'batteryDeciC': -10,
      'token': 'secret',
    });
    p.resource(p.epoch, now, {});
    final rows = p.snapshot()['resources'] as List;
    expect(rows[1]['cpuOneCorePercent'], 150);
    expect(rows[1]['deviceBatteryDeltaPoints'], -1);
    expect(rows[2]['cpuOneCorePercent'], isNull);
    expect(jsonEncode(rows), isNot(contains('secret')));
    p.stop(disposing: true);
  });
  testWidgets('slow drag and fast fling end without pixel logging', (t) async {
    final p = BunnyPerformance();
    await t.pumpWidget(
      MaterialApp(
        home: PerformancePage(
          p,
          Scene.mainChat.bit,
          child: ListView.builder(itemCount: 400, itemBuilder: (_, i) => const SizedBox(height: 90)),
        ),
      ),
    );
    p.start(() {});
    await t.drag(find.byType(ListView), const Offset(0, -100));
    await t.pumpAndSettle();
    await t.fling(find.byType(ListView), const Offset(0, -650), 5000);
    await t.pumpAndSettle();
    final marks = p.snapshot()['sceneTimeline'] as List;
    expect(marks.length, lessThan(16));
    expect(marks.toString(), contains('scroll'));
    expect(marks.toString(), contains('fling'));
    expect(marks.last['scenes'], contains('idle'));
    p.stop(disposing: true);
  });
  testWidgets('disposal cancels an unresolved native sample deadline', (t) async {
    final log = BunnyLog();
    const channel = MethodChannel('dsh/diagnostics');
    final pending = Completer<Object?>();
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (_) => pending.future);
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    log.watchFrames();
    log.unwatchFrames();
    await t.pump();
    pending.complete({'token': 'secret'});
    await t.pump();
  });
  testWidgets('parallel export, unknown platform data and lifecycle teardown', (t) async {
    const ch = MethodChannel('dsh/diagnostics');
    final messenger = t.binding.defaultBinaryMessenger;
    const runtime = MethodChannel('minimax/bot-runtime');
    messenger.setMockMethodCallHandler(runtime, (call) async => {'phase': 'running', 'id': 'secret'});
    addTearDown(() => messenger.setMockMethodCallHandler(runtime, null));
    messenger.setMockMethodCallHandler(ch, (call) async {
      if (call.method == 'bunnySample') return {'token': 'secret', 'cpuMs': 'secret', 'powerSave': false};
      throw PlatformException(code: 'unavailable');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(ch, null));
    final log = BunnyLog();
    log.watchFrames();
    log.watchFrames();
    log.performance.start(() {});
    final id = log.performance.clock();
    log.performance.timing([frame(id)]);
    final files = await Future.wait([log.report(), log.report()]);
    for (final text in files) {
      expect(text, isNot(contains('secret')));
      final out = jsonDecode(text)['performance'];
      expect(out['frames']['count'], 1);
      expect(out['_rows'], isNull);
      expect(out['build']['model'], 'UNKNOWN');
    }
    log.unwatchFrames();
    expect(log.performance.active, true);
    log.unwatchFrames();
    expect(log.performance.collecting, false);
    log.watchFrames();
    log.unwatchFrames();
  });
  testWidgets('real Bunny settings tile start, stop and dispose', (t) async {
    await t.pumpWidget(bunnyApp(BunnyHome(client: FakeBunnyClient(), settings: await memorySettings())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.preferences')));
    await t.pumpAndSettle();
    final support = find.byKey(const Key('bunny.models.support'));
    await t.scrollUntilVisible(support, 300, scrollable: find.byType(Scrollable).last);
    await t.pumpAndSettle();
    await t.tap(support);
    await t.pumpAndSettle();
    final tile = find.byKey(const Key('bunny.performance'));
    await t.ensureVisible(tile);
    await t.pumpAndSettle();
    await t.tap(tile);
    await t.pump();
    expect(bunnyLog.performance.active, true);
    await t.tap(tile);
    await t.pump(const Duration(seconds: 2));
    expect(bunnyLog.performance.collecting, false);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('hidden countdown keeps one expiry and no second ticks', (t) async {
    var now = DateTime.utc(2026);
    final then = now;
    int checks = 0, skips = 0;
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TickerMode(
            enabled: false,
            child: BunnyAskCard(
              messageId: 'id',
              ask: {'status': 'pending', 'createdAt': then.millisecondsSinceEpoch},
              now: () {
                checks++;
                return now;
              },
              onAnswer: (_, answer) async {},
              onSkip: (_) async {
                skips++;
              },
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    final before = checks;
    for (var i = 0; i < 59; i++) {
      now = now.add(const Duration(seconds: 1));
      await t.pump(const Duration(seconds: 1));
    }
    expect(checks, before);
    expect(skips, 0);
    now = now.add(const Duration(seconds: 1));
    await t.pump(const Duration(seconds: 1));
    expect(skips, 1);
    await t.pump(const Duration(seconds: 90));
    expect(skips, 1);
  });
}
