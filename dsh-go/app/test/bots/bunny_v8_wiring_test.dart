// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_search_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('Preview opens search from settings without starting a guest or refreshing chats', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(960, 850);
    addTearDown(t.view.reset);
    final client = FakeBunnyClient();
    const channel = MethodChannel('dsh/app');
    final messenger = t.binding.defaultBinaryMessenger;
    final requests = <Object?>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method != 'bunnySearchHost') return null;
      requests.add(call.arguments);
      return 'search.example.org';
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    client.calls.clear();
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    final search = find.byKey(const Key('bunny.models.searchBackend'));
    if (!const bool.fromEnvironment('BUNNY_PREVIEW')) {
      expect(search, findsNothing);
      expect(requests, isEmpty);
      return;
    }
    await t.scrollUntilVisible(search, 350, scrollable: find.byType(Scrollable).last);
    await t.pumpAndSettle();
    await t.tap(search);
    await t.pumpAndSettle();
    expect(find.byType(BunnySearchSettings), findsOneWidget);
    expect(t.widget<TextField>(find.byType(TextField)).controller!.text, 'search.example.org');
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(requests, [null]);
    expect(client.calls.where((e) => ['ubuntu', 'tasks', 'state'].contains(e.$1)), isEmpty);
  });
}
