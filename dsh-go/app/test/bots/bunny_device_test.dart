// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_diagnostics.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_model_sheet.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('closed navigation preserves the reason but never the URL path or a previous account', (t) async {
    BunnyBrowser.acceptState({
      'revision': 1,
      'task': 'main',
      'accountEpoch': 1,
      'failed': true,
      'phase': 'address_blocked',
      'pendingUrl': 'https://example.org/private',
    });
    BunnyBrowser.acceptState({'revision': 2, 'accountEpoch': 1});
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyBrowserCard(task: 'main', call: (_, [body]) async => fail('no retry')),
        ),
      ),
    );
    expect(find.textContaining('Restricted address'), findsOneWidget);
    expect(find.text('example.org'), findsOneWidget);
    expect(find.textContaining('private'), findsNothing);
    BunnyBrowser.acceptState({'revision': 3, 'accountEpoch': 2});
    expect(BunnyBrowser.summary('main'), isNull);
  });

  testWidgets('validation failures survive JSON export without raw payload', (t) async {
    for (final name in ['dsh/diagnostics', 'minimax/bot-runtime']) {
      t.binding.defaultBinaryMessenger.setMockMethodCallHandler(MethodChannel(name), (_) async => <String, dynamic>{});
    }
    final row = {
      'code': 'invalid_field',
      'stage': 'validation',
      'field': 'content[]',
      'reason': 'invalid_text',
      'tool': 'send_to_user',
      'turnId': 281474976710655,
      'arguments': 'private',
    };
    final report = await BunnyLog().report(
      runtimeTrace: () async => {
        'events': [row],
        'failures': [
          row,
          {...row, 'turnId': 'private', 'reason': 'private', 'field': 'private', 'tool': 'private'},
        ],
      },
    );
    final failure = jsonDecode(report)['runtimeTrace']['failures'][0];
    expect(failure, {...row}..remove('arguments'));
    expect(report, isNot(contains('private')));
  });

  testWidgets('settings enter from right, pop right, non-settings still enter left', (t) async {
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(MaterialApp(navigatorKey: nav, home: const Scaffold()));
    for (final settings in [true, false]) {
      Widget page(BuildContext c) => const Scaffold(key: Key('next'));
      nav.currentState!.push(
        settings ? BunnySlideRoute<void>.settings(builder: page) : BunnySlideRoute<void>(builder: page),
      );
      await t.pump();
      await t.pump(const Duration(milliseconds: 80));
      double x() => t.getTopLeft(find.byKey(const Key('next'))).dx;
      expect(x(), settings ? greaterThan(0) : lessThan(0));
      await t.pumpAndSettle();
      expect(x(), 0);
      nav.currentState!.pop();
      await t.pump();
      await t.pump(const Duration(milliseconds: 80));
      expect(x(), settings ? greaterThan(0) : lessThan(0));
      await t.pumpAndSettle();
    }
  });

  testWidgets('connected service reports explicit open failure', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (c) async => {'connected': true, 'enabled': true});
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: BunnySkyLaunch(
          open: () async => throw PlatformException(code: 'sky_busy'),
          settings: (_) async => fail('already connected'),
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('sky.launch.open')));
    await t.pumpAndSettle();
    expect(find.textContaining(RegExp('已有手机操作|Device control is busy')), findsOneWidget);
  });

  testWidgets('account change updates both pickers on same home without stopping tasks', (t) async {
    final client = FakeBunnyClient();
    final normal = client.state['models'] as List;
    client.handler = (op, body) async {
      if (op != 'subscriptionModels') return {};
      return {
        '__handled__': true,
        'assistant': client.state['assistant'],
        'task': null,
        'models': [
          ...normal,
          if (body!['visible'] == true)
            {...normal.first as Map, 'providerId': 'bunny-subscription', 'modelId': 'DeepSeek-Flash'},
        ],
      };
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (c) async => {'models': c.arguments['enabled']});
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    for (final visible in [true, false]) {
      await accountCall('models', {'enabled': visible});
      await t.pumpAndSettle();
      for (final role in ['assistant', 'task']) {
        await t.tap(find.byKey(const Key('bunny.models')));
        await t.pumpAndSettle();
        await t.tap(find.byKey(Key('bunny.models.$role')));
        await t.pumpAndSettle();
        final sheet = find.byType(BunnyModelSheet);
        expect(t.widget<BunnyModelSheet>(sheet).models.any((m) => m['providerId'] == 'bunny-subscription'), visible);
        Navigator.pop(t.element(sheet));
        await t.pumpAndSettle();
      }
    }
    expect(client.calls.any((call) => call.$1 == 'stop' || call.$1 == 'task/stop'), false);
    await t.pumpWidget(const SizedBox());
    expect(updateSubscriptionPicker, isNull);
  });
}
