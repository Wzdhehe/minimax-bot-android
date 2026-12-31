// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

Finder row(String id) => find.byKey(Key('bunny.models.$id'));
Finder get list =>
    find.descendant(of: find.byKey(const Key('bunny.preferences.sections')), matching: find.byType(Scrollable)).first;

Future<void> tap(WidgetTester t, String id) async {
  await t.scrollUntilVisible(row(id), 240, scrollable: list);
  await t.pumpAndSettle();
  await t.tap(row(id));
  await t.pumpAndSettle();
}

Future<void> back(WidgetTester t) async {
  await t.binding.handlePopRoute();
  await t.pumpAndSettle();
}

Future<void> start(WidgetTester t, FakeBunnyClient client, {bool small = false, bool en = false}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = small ? const Size(320, 620) : const Size(390, 800);
  addTearDown(t.view.reset);
  if (small) {
    t.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
  }
  final home = BunnyHome(client: client, settings: await memorySettings());
  await t.pumpWidget(
    en
        ? MaterialApp(
            locale: const Locale('en'),
            localizationsDelegates: L10n.localizationsDelegates,
            supportedLocales: L10n.supportedLocales,
            home: home,
          )
        : bunnyApp(home, dark: small),
  );
  await t.pumpAndSettle();
  client.calls.clear();
  await t.tap(find.byKey(const Key('bunny.preferences')).last);
  await t.pumpAndSettle();
  expect(client.calls, isEmpty);
}

void main() {
  testWidgets('Drawer and top settings share the same clean root', (t) async {
    final client = FakeBunnyClient();
    await start(t, client);
    void checkRoot() {
      expect(row('account'), findsOneWidget);
      expect(row('models'), findsOneWidget);
      expect(row('chat'), findsOneWidget);
      expect(row('execution'), findsOneWidget);
      expect(row('archive'), findsNothing);
      expect(row('retention'), findsNothing);
    }

    checkRoot();
    await back(t);
    t.state<ScaffoldState>(find.byType(Scaffold).first).openDrawer();
    await t.pumpAndSettle();
    client.calls.clear();
    await t.tap(find.byKey(const Key('bunny.drawer.settings')));
    await t.pumpAndSettle();
    checkRoot();
    expect(client.calls.where((call) => const {'ptc', 'skydive', 'retention'}.contains(call.$2?['op'])), isEmpty);
    await back(t);
  });

  testWidgets('Storage discards late response and preserves settings position on small dark screen', (t) async {
    final client = FakeBunnyClient();
    final pending = Completer<Map<String, dynamic>>();
    var reads = 0;
    client.handler = (action, body) async {
      if (action == 'files' && body?['op'] == 'retention') {
        if (++reads == 1) return pending.future;
        return {'__handled__': true, 'days': 14};
      }
      return {};
    };
    const guest = MethodChannel('bunny/ubuntu');
    final messenger = t.binding.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(guest, (c) async {
      calls.add(c.method);
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(guest, null));
    await start(t, client, small: true);
    await t.scrollUntilVisible(row('storage'), 240, scrollable: list);
    await t.pumpAndSettle();
    double offset() => t.state<ScrollableState>(list).position.pixels;
    final saved = offset();
    expect(saved, greaterThan(0));
    await t.tap(row('storage'));
    await t.pumpAndSettle();
    await back(t);
    expect(offset(), saved);
    await tap(t, 'storage');
    pending.complete({'__handled__': true, 'days': 7});
    await t.pumpAndSettle();
    expect(find.text('14 天'), findsOneWidget);
    expect(reads, 2);
    expect(calls, isEmpty);
    await back(t);
  });
  testWidgets('PTC retry only repeats PTC, never Skydive', (t) async {
    final client = FakeBunnyClient();
    var ptc = 0, sky = 0;
    client.handler = (action, body) async {
      if (action == 'spaces') {
        if (body?['op'] == 'ptc') {
          if (++ptc == 1) throw StateError('offline');
          return {'__handled__': true, 'ptc': true};
        }
        if (body?['op'] == 'skydive') {
          sky++;
          return {'__handled__': true, 'skydive': true};
        }
      }
      return {};
    };
    await start(t, client);
    await tap(t, 'execution');
    await t.tap(find.text('读取失败，点按重试'));
    await t.pumpAndSettle();
    expect((sky, ptc), (const bool.fromEnvironment('BUNNY_PREVIEW') ? 0 : 1, 2));
    expect(t.widget<SwitchListTile>(find.byKey(const Key('bunny.preferences.ptc'))).value, isTrue);
    await back(t);
    if (const bool.fromEnvironment('BUNNY_PREVIEW')) {
      await tap(t, 'skydiveSettings');
      expect((sky, ptc), (1, 2));
      await back(t);
    }
  });
  testWidgets('permission summary updates after sheet, persists on reopen', (t) async {
    await start(t, FakeBunnyClient());
    await tap(t, 'permission');
    await t.tap(find.byKey(const Key('bunny.permission.option.auto')));
    await t.pumpAndSettle();
    for (var i = 0; i < 2; i++) {
      if (i == 1) {
        await back(t);
        await t.tap(find.byKey(const Key('bunny.preferences')).last);
        await t.pumpAndSettle();
        await t.scrollUntilVisible(row('permission'), 240, scrollable: list);
      }
      expect(find.descendant(of: row('permission'), matching: find.text('自动')), findsOneWidget);
    }
  });
  testWidgets('cancel device grant and reload authenticated name on return', (t) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    final ops = <String>[];
    var signedIn = false;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method != 'bunnyAccount') return null;
      final op = call.arguments['op'] as String;
      ops.add(op);
      if (op == 'login') return {'pending': true, 'userCode': 'TEST-123', 'epoch': 'one'};
      return {'authenticated': signedIn, 'activeName': signedIn ? 'Fixture' : 'Stale'};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await start(t, FakeBunnyClient());
    expect(find.text('Stale'), findsNothing);
    await tap(t, 'account');
    await t.tap(find.text('登录 MiniMax'));
    await t.pumpAndSettle();
    await back(t);
    expect(ops.where((op) => op == 'cancel'), hasLength(1));
    signedIn = true;
    await back(t);
    expect(find.text('Fixture'), findsOneWidget);
    final count = ops.length;
    await t.pump(const Duration(seconds: 5));
    expect(ops, hasLength(count));
  });
  testWidgets('English chat route and back', (t) async {
    await start(t, FakeBunnyClient(), en: true);
    await tap(t, 'chat');
    expect(find.byKey(const Key('bunny.preferences.widgets')), findsOneWidget);
    await back(t);
    expect(find.text('Chat preferences'), findsOneWidget);
  });
}
