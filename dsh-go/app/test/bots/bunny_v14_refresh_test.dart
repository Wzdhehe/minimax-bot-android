// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/performance/bunny_refresh.dart';
import 'package:dsh_app/performance/performance_policy.dart';
import 'package:dsh_app/performance/refresh_rate.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('auto follows touch and fling but releases during passive frames, resume and mode changes', (
    tester,
  ) async {
    final service = RefreshRateService.instance;
    final active = <bool>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(RefreshRateService.channel, (call) async {
      if (call.method == 'setFrameActive') active.add(call.arguments['active'] as bool);
      return null;
    });
    service.start(interactionOnly: true);
    addTearDown(service.resetForTest);
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: BunnyRefresh(
          child: ListView.builder(itemExtent: 50, itemCount: 1000, itemBuilder: (_, i) => Text('row $i')),
        ),
      ),
    );
    await tester.tap(find.text('row 2'));
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(active, [true, false]);
    await tester.fling(find.byType(ListView), const Offset(0, -300), 5000);
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(active, [true, false, true]);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    expect(active.last, false);
    await tester.tap(find.byType(ListView));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    expect(active.last, false);
    await tester.tap(find.byType(ListView));
    await service.setMode(RefreshRateMode.max);
    await service.setMode(RefreshRateMode.auto);
    expect(active.last, false);
    await tester.pumpWidget(const SizedBox());
  });
}
