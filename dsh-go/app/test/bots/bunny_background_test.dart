// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_background.dart';

void main() {
  testWidgets('background guidance surfaces restrictions and routes to system settings', (tester) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final ops = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'bunnyBackground');
      ops.add(call.arguments['op']);
      return {
        'brand': 'Xiaomi',
        'restricted': true,
        'enabled': true,
        'exact': false,
        'online': false,
        'optimized': true,
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(const MaterialApp(home: Scaffold(body: BunnyBackgroundPanel())));
    await tester.pumpAndSettle();
    expect(find.textContaining('Restricted'), findsOneWidget);
    expect(find.textContaining('Offline'), findsOneWidget);
    expect(find.textContaining('auto-start'), findsOneWidget);
    for (final label in ['Exact alarms', 'Battery limits', 'Xiaomi · App settings']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    expect(ops, ['status', 'exact', 'battery', 'app']);
  });
}
