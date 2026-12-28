// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_search_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('Preview read-only search and browser visits do not reload the runtime', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(960, 850);
    addTearDown(t.view.reset);
    final client = FakeBunnyClient();
    const app = MethodChannel('dsh/app');
    final messenger = t.binding.defaultBinaryMessenger;
    final reads = <String>[];
    for (final channel in [app, BunnyBrowser.channel]) {
      messenger.setMockMethodCallHandler(channel, (call) async {
        switch (call.method) {
          case 'bunnySearchHost':
            reads.add(call.method);
            return 'search.example.org';
          case 'browserSettings':
            reads.add(call.method);
            return {'enabled': true, 'vision': false, 'publicAuto': false};
          case 'mmxState':
          case 'browserConfigure':
          case 'browserClear':
            reads.add(call.method);
        }
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    }
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    client.calls.clear();
    reads.clear();
    for (var i = 0; i < 3; i++) {
      await t.tap(find.byKey(const Key('bunny.preferences')).last);
      await t.pumpAndSettle();
      for (final id in ['searchBackend', 'browser']) {
        final tile = find.byKey(Key('bunny.models.$id'));
        await t.scrollUntilVisible(tile, 300, scrollable: find.byType(Scrollable).last);
        await t.pumpAndSettle();
        await t.tap(tile);
        await t.pumpAndSettle();
        if (id == 'browser') {
          expect(find.byType(BunnyBrowserSettings), findsOneWidget);
          expect(find.byKey(const Key('browser.enabled')), findsOneWidget);
        } else {
          expect(find.byType(BunnySearchSettings), findsOneWidget);
          expect(t.widget<TextField>(find.byType(TextField)).controller!.text, 'search.example.org');
        }
        await t.binding.handlePopRoute();
        await t.pumpAndSettle();
      }
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
    }
    expect(reads, [
      for (var i = 0; i < 3; i++) ...['bunnySearchHost', 'browserSettings'],
    ]);
    expect(client.calls.where((e) => ['ubuntu', 'tasks', 'state'].contains(e.$1)), isEmpty);
  }, skip: !const bool.fromEnvironment('BUNNY_PREVIEW'));
}
