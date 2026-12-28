// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_search_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('backend settings only read, save and clear a hostname', (tester) async {
    const channel = MethodChannel('dsh/app');
    final calls = <Object?>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'bunnySearchHost');
      calls.add(call.arguments);
      if (call.arguments == 'localhost') throw PlatformException(code: 'invalid');
      return call.arguments ?? 'old.example.org';
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(const MaterialApp(home: BunnySearchSettings()));
    await tester.pumpAndSettle();
    expect(find.text('old.example.org'), findsOneWidget);
    for (final value in ['localhost', 'search.example.org']) {
      await tester.enterText(find.byType(TextField), value);
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Check hostname and retry'), value == 'localhost' ? findsOneWidget : findsNothing);
    }
    await tester.tap(find.text('Clear'));
    await tester.pumpAndSettle();
    expect(calls, [null, 'localhost', 'search.example.org', '']);
  });
}
