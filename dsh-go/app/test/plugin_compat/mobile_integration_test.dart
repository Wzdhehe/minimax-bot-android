// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const channel = MethodChannel('minimax/bot-settings');
  testWidgets('MCP readiness follows enabled service, revision and OAuth status', (tester) async {
    final source = {
      'id': 'sample.api',
      'plugin': 'sample',
      'url': 'https://example.org/',
      'transport': 'sse',
      'revision': 'r1',
    };
    final service = <String, dynamic>{...source, 'enabled': true, 'requiresLogin': true, 'connected': false};
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => {
        'services': [service],
      },
    );
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final admin = MobileAdmin(
      (op, [args]) async => {
        'remote': true,
        'items': <Map<String, dynamic>>[
          if (args?['op'] == 'mcpSources')
            source
          else
            {
              'name': 'sample',
              'enabled': true,
              'revision': 'r1',
              'skills': [],
              'servers': ['api'],
              'unsupported': [],
            },
        ],
      },
    );
    Future<dynamic> connected() async => (await admin.list()).single['connected'];
    expect(await connected(), isEmpty);
    service['connected'] = true;
    expect(await connected(), ['api']);
    service['revision'] = 'stale';
    expect(await connected(), isEmpty);
    service['revision'] = 'r1';
    service['enabled'] = false;
    expect(await connected(), isEmpty);
  });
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
        locale: const Locale('zh'),
        supportedLocales: const [Locale('zh')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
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
  testWidgets('Phone authorization keeps polling the same device request', (tester) async {
    final messenger = tester.binding.defaultBinaryMessenger;
    final pending = {'pending': true, 'userCode': 'TEST-123', 'epoch': 'one'};
    var polls = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final op = call.arguments['op'];
      if (op == 'status') return {'authenticated': false, 'epoch': 'one'};
      if (op == 'login') return pending;
      expect(call.arguments['userCode'], 'TEST-123');
      expect(call.arguments['epoch'], 'one');
      if (op == 'verificationImage') {
        return base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        );
      }
      expect(op, 'poll');
      if (++polls == 1) return pending;
      return {'authenticated': true};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> nop() async {}
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        supportedLocales: const [Locale('zh')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: MobileAccountPage(providers: nop, media: nop, asr: nop),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('登录 MiniMax'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('用手机扫码登录'));
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(polls, 1);
    expect(find.byType(Image), findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsNothing);
    expect(find.text('退出并清除本机登录'), findsOneWidget);
  });
  testWidgets('Catalog pages use explicit cursors and project version metadata', (tester) async {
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
      if (args?['op'] == 'marketPage') return {};
      expect(args!['op'], 'versions');
      expect(args['entries'][0].keys, unorderedEquals(['name', 'version']));
      return {
        'items': [
          {'action': 'install'},
        ],
      };
    });
    final first = await admin.catalog();
    expect(first['plugins'].single['action'], 'install');
    expect(first['next'], 'next');
    final second = await admin.page(first['next']);
    expect(second['plugins'].single['action'], 'unavailable');
    expect(second['next'], isEmpty);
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
