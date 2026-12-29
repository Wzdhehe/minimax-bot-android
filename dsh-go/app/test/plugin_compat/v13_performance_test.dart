// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const channel = MethodChannel('minimax/bot-settings');
  testWidgets('cache and identical live head reuse presentation but recheck installation', (t) async {
    final raw = {
      'plugins': [
        {
          'name': 'sample',
          'version': '1.0.0',
          'capabilities': {'skill_count': 1},
          'private': 'ignored',
        },
      ],
    };
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => call.arguments['op'] == 'catalog' ? jsonEncode(raw) : {'authenticated': true},
    );
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final calls = <String>[];
    var action = 'install';
    final admin = MobileAdmin((_, [args]) async {
      calls.add(args!['op']);
      if (args['op'] == 'marketPage') return {'page': raw};
      if (args['publicPage'] != null) expect(jsonEncode(args['publicPage']), isNot(contains('private')));
      return {
        'items': [
          {'action': action},
        ],
      };
    });
    final saved = await admin.page('', cached: true);
    final live = await admin.catalog();
    expect(live['plugins'], same(saved['plugins']));
    action = 'installed';
    final changed = await admin.catalog();
    expect(changed['plugins'].single['action'], 'installed');
    expect(calls, ['marketPage', 'versions', 'versions', 'versions']);
  });
  testWidgets('20 saved pages recheck in one host batch without importing any former state', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async => {'authenticated': true});
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    var calls = 0;
    final admin = MobileAdmin((_, [args]) async {
      calls++;
      expect(args!['op'], 'versions');
      expect(args['entries'], hasLength(1000));
      return {
        'items': List.generate(1000, (_) => {'action': 'install'}),
      };
    });
    final result = await admin.recheck(
      List.generate(
        1000,
        (i) => {
          'name': 'p$i',
          'version': '1.0.0',
          'action': 'update',
          'previous': 'old',
          'enabled': true,
          'capabilityLabels': ['Skills'],
        },
      ),
    );
    expect(calls, 1);
    expect(result.last['action'], 'install');
    expect(result.first.containsKey('enabled'), isFalse);
    expect(result.first.containsKey('previous'), isFalse);
  });
  testWidgets('1000 connector declarations build visible rows only and dispose without polling', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var reads = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      reads++;
      return {'owner': 'test', 'services': []};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final admin = MobileAdmin((_, [args]) async {
      reads++;
      return {
        'items': List.generate(1000, (i) => <String, dynamic>{'id': 'service-$i', 'url': 'https://example.org/mcp'}),
      };
    });
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileMcpPage(admin: admin)),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('service-0'), findsOneWidget);
    expect(find.byType(Card, skipOffstage: false).evaluate().length, lessThan(30));
    expect(find.text('service-999', skipOffstage: false), findsNothing);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(minutes: 1));
    expect(reads, 2);
    expect(t.binding.hasScheduledFrame, isFalse);
  });
}
