// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('V14 settings navigation (5 samples of 30)', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    var status = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'bunnyAccount') {
        status++;
        return {'authenticated': true, 'activeName': 'Fixture'};
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final client = FakeBunnyClient();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    for (int sample = -1; sample < 5; sample++) {
      final previous = debugOnRebuildDirtyWidget;
      var builds = 0;
      debugOnRebuildDirtyWidget = (e, b) {
        builds++;
        previous?.call(e, b);
      };
      final start = t.binding.clock.now();
      final watch = Stopwatch()..start();
      client.calls.clear();
      status = 0;
      try {
        for (int i = 0; i < (sample < 0 ? 2 : 30); i++) {
          await t.tap(find.byKey(const Key('bunny.preferences')).last);
          await t.pumpAndSettle();
          expect(find.byKey(const Key('bunny.models.account')), findsOneWidget);
          await t.binding.handlePopRoute();
          await t.pumpAndSettle();
        }
      } finally {
        debugOnRebuildDirtyWidget = previous;
      }
      final counts = <String, int>{};
      for (final (action, body) in client.calls) {
        final key = "$action.${body?['op']}";
        counts[key] = (counts[key] ?? 0) + 1;
      }
      debugPrint(
        'V14 sample=$sample builds=$builds ms=${watch.elapsedMilliseconds} virtual=${t.binding.clock.now().difference(start).inMilliseconds} status=$status calls=$counts',
      );
    }
    await t.pumpWidget(const SizedBox());
  });
}
