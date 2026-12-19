// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const channel = MethodChannel('minimax/bot-settings');
  testWidgets('Device prompt, open, poll and local sign-out', (tester) async {
    final ops = <String>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final op = call.arguments['op'] as String;
      ops.add(op);
      return switch (op) {
        'status' => {'authenticated': false},
        'login' => {'pending': true, 'userCode': 'TEST-123'},
        'poll' => {'authenticated': true},
        _ => true,
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> nop() async {}
    await tester.pumpWidget(
      MaterialApp(
        home: MobileAccountPage(providers: nop, media: nop, asr: nop),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('登录 MiniMax'));
    await tester.pumpAndSettle();
    expect(find.text('TEST-123'), findsOneWidget);
    await tester.tap(find.text('打开官方授权网页'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    await tester.tap(find.text('退出并清除本机登录'));
    await tester.pumpAndSettle();
    expect(ops, ['status', 'login', 'open', 'poll', 'logout']);
  });
  testWidgets('Public pages are merged; only version metadata reaches Node', (tester) async {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final next = call.arguments['cursor'] == '';
      return jsonEncode({
        'plugins': [
          {
            'name': next ? 'demo' : 'demo2',
            'version': '1.2.3',
            'capabilities': {'skill_count': next ? 1 : 0},
          },
        ],
        'has_more': next,
        'next_cursor': 'next',
      });
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final admin = MobileAdmin((action, [args]) async {
      expect(action, 'plugins');
      expect(args!['op'], 'versions');
      expect(args['entries'][0].keys, unorderedEquals(['name', 'version']));
      return {
        'items': [
          {'action': 'install'},
          {'action': 'install'},
        ],
      };
    });
    final list = (await admin.catalog())['plugins'];
    expect(list[0]['action'], 'install');
    expect(list[1]['action'], 'unavailable');
  });
  testWidgets('Skill listing and switching do not load the body', (tester) async {
    var enabled = false;
    final admin = MobileAdmin((action, [args]) async {
      expect(action, 'plugins');
      if (args!['op'] == 'enable') {
        enabled = args['enabled'];
        return {};
      }
      expect(args['op'], 'skills');
      return {
        'items': [
          {'id': 'skill:demo', 'source': 'user', 'description': 'Read', 'name': 'demo', 'enabled': enabled},
        ],
        'broken': [],
      };
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileSkills(admin: admin)),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(enabled, isTrue);
  });
}
