// SPDX-License-Identifier: AGPL-3.0-only
// High-refresh interaction wiring on the real mixed chat list. This is widget
// channel timing only; it is not device FPS or energy measurement.
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/performance/bunny_refresh.dart';
import 'package:dsh_app/performance/performance_policy.dart';
import 'package:dsh_app/performance/refresh_rate.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_v15_fling_fixture.dart';
import 'bunny_v15_fling_harness.dart';

void main() {
  setUpAll(v15LoadFonts);

  testWidgets('long fast fling renews high-refresh interaction and releases after idle', (t) async {
    await v15PrepareView(t);
    final service = RefreshRateService.instance;
    final calls = <Map<String, Object?>>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(RefreshRateService.channel, (call) async {
      calls.add({'method': call.method, 'args': call.arguments});
      return null;
    });
    service.resetForTest();
    service.start(interactionOnly: true);
    addTearDown(service.resetForTest);
    final c = FakeBunnyClient();
    c.state['messages'] = buildMainMessages(1000, variant: V15Variant.mixed);
    await t.pumpWidget(
      bunnyApp(BunnyRefresh(child: BunnyHome(client: c, settings: await memorySettings()))),
    );
    await t.pump();
    await t.pump();
    final pos = v15Position(t)!;
    final hooks = V15Hooks()..start();
    final sw = Stopwatch()..start();
    var simMs = 0;
    await t.flingFrom(v15Center, const Offset(0, 220), 5600);
    bool? lastActiveValue() {
      final activeCalls = calls.where((c) => c['method'] == 'setFrameActive').toList();
      if (activeCalls.isEmpty) return null;
      final args = activeCalls.last['args'];
      return args is Map ? args['active'] as bool? : null;
    }
    int activeTruthyCount() => calls
        .where((c) => c['method'] == 'setFrameActive' && (c['args'] is Map && (c['args'] as Map)['active'] == true))
        .length;
    final activeAfterFlingStart = activeTruthyCount();
    var releasedDuringFling = false;
    for (var i = 0; i < 160; i++) {
      await t.pump(const Duration(milliseconds: 16));
      simMs += 16;
      if (!pos.isScrollingNotifier.value) break;
      if (lastActiveValue() == false) releasedDuringFling = true;
    }
    final activeValuesAtFlingEnd = calls
        .where((c) => c['method'] == 'setFrameActive')
        .map((c) => (c['args'] as Map)['active'])
        .toList();
    for (var i = 0; i < 60; i++) {
      await t.pump(const Duration(milliseconds: 100));
      simMs += 100;
    }
    final activeFinal = lastActiveValue();
    await service.setMode(RefreshRateMode.max);
    await service.setMode(RefreshRateMode.auto);
    final lastAfterMode = lastActiveValue();
    hooks.stop();
    final row = <String, Object?>{
      'kind': 'refresh',
      'simMs': simMs,
      'hostMs': sw.elapsedMicroseconds / 1000,
      'activeAfterFlingStart': activeAfterFlingStart,
      'releasedDuringFling': releasedDuringFling,
      'setFrameActiveSequence': activeValuesAtFlingEnd,
      'activeFinalAfterIdle': activeFinal,
      'activeAfterModeSwitch': lastAfterMode,
      'calls': calls,
      'scrollEnd': pos.pixels,
      'touched': hooks.touched.length,
    };
    v15Emit(row);
    expect(activeAfterFlingStart, greaterThanOrEqualTo(1));
    expect(releasedDuringFling, isFalse, reason: 'ballistic scroll updates must renew the 700ms lease');
    expect(activeFinal, isFalse, reason: 'idle release after 700ms');
    expect(lastAfterMode, isFalse);
    hooks.stop();
    await v15Unmount(t);
  });

  testWidgets('background ends interaction even during drag', (t) async {
    await v15PrepareView(t);
    final service = RefreshRateService.instance;
    final calls = <bool>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(RefreshRateService.channel, (call) async {
      if (call.method == 'setFrameActive') calls.add(call.arguments['active'] as bool);
      return null;
    });
    service.resetForTest();
    service.start(interactionOnly: true);
    addTearDown(service.resetForTest);
    final c = FakeBunnyClient();
    c.state['messages'] = buildMainMessages(50, variant: V15Variant.mixed);
    await t.pumpWidget(bunnyApp(BunnyRefresh(child: BunnyHome(client: c, settings: await memorySettings()))));
    await t.pump();
    await t.pump();
    await t.tap(find.byType(Scaffold).first);
    final g = await t.startGesture(v15Center);
    await g.moveBy(const Offset(0, 24));
    await t.pump(const Duration(milliseconds: 16));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    final afterBackground = calls.isEmpty ? null : calls.last;
    await g.up();
    await t.pump(const Duration(seconds: 1));
    final row = <String, Object?>{
      'kind': 'refresh_background',
      'sequence': calls,
      'activeAfterBackground': afterBackground,
    };
    v15Emit(row);
    expect(afterBackground, isFalse);
    await v15Unmount(t);
  });
}
