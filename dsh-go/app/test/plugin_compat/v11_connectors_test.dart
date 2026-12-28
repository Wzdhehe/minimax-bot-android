// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dsh_app/bunny/plugin_compat/market_page.dart';

import 'v10_plugin_ui_test.dart' show Store;
import '../bots/bunny_test_support.dart';

const channel = MethodChannel('minimax/bot-settings');
const source = {
  'id': 'v11-demo.echo',
  'plugin': 'v11-demo',
  'url': 'https://demo.invalid/mcp',
  'revision': 'r1',
  'transport': 'sse',
};

class Demo {
  bool enabled = false, connected = false;
  int calls = 0, network = 0, lists = 0;
  final actions = <String>[];
  Future<Map<String, dynamic>> bridge(String action, [Map<String, dynamic>? body]) async {
    expect(action, 'plugins');
    switch (body!['op']) {
      case 'enable':
        expect(body['id'], 'plugin:v11-demo');
        enabled = body['enabled'];
        return {};
      case 'marketPage':
        return {};
      case 'mcpSources':
        return {
          'items': <Map<String, dynamic>>[if (enabled) source],
        };
      case 'list':
        lists++;
        return {
          'remote': true,
          'items': <Map<String, dynamic>>[
            {
              'name': 'v11-demo',
              'title': '演示插件',
              'version': '1.0',
              'revision': 'r1',
              'enabled': enabled,
              'skills': ['outline'],
              'servers': ['echo'],
              'unsupported': [],
            },
          ],
        };
      default:
        throw StateError('unexpected bridge call');
    }
  }

  Future<dynamic> native(MethodCall call) async {
    final op = call.arguments['op'];
    if (call.method == 'bunnyAccount') {
      if (op == 'catalog') {
        network++;
        return '{"plugins":[]}';
      }
      return {'authenticated': false};
    }
    actions.add(op);
    if (op == 'login') {
      expect(call.arguments['owner'], 'test');
      expect(call.arguments['generation'], 'g1');
      connected = true;
    }
    return {
      'owner': 'test',
      'services': [
        {...source, 'generation': 'g1', 'enabled': true, 'requiresLogin': true, 'connected': connected},
        {'id': 'other', 'url': 'https://other.invalid', 'enabled': false, 'transport': 'sse'},
      ],
    };
  }

  String? simulateEcho(String text, {required bool approved}) {
    if (!enabled || !connected || !approved) return null;
    calls++;
    return text;
  }
}

Future<void> click(WidgetTester t, String text) async {
  await t.ensureVisible(find.text(text).last);
  await t.pumpAndSettle();
  await t.tap(find.text(text).last);
  await t.pumpAndSettle();
}

void main() {
  testWidgets('v11-demo local discovery, disabled, enable, mock echo, three round trips, disable and remount', (
    t,
  ) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final demo = Demo();
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, demo.native);
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> installed() async {
      await t.pumpWidget(bunnyApp(mobileMarket(MobileAdmin(demo.bridge))));
      await t.pumpAndSettle();
      expect(find.text('联网加载插件目录'), findsOneWidget);
      await click(t, '已安装');
      expect(find.text('outline'), findsOneWidget);
      expect(find.textContaining('已停用'), findsOneWidget);
      expect(demo.simulateEcho('off', approved: true), isNull);
    }

    await installed();
    await click(t, '演示插件');
    expect(demo.enabled, isTrue);
    for (int i = 0; i < 3; i++) {
      await click(t, i == 0 ? '连接' : '重新连接');
      expect(find.text('v11-demo.echo'), findsOneWidget);
      expect(find.text('other'), findsNothing);
      if (i == 0) await click(t, '登录授权');
      expect(find.textContaining('调用时仍需审批'), findsOneWidget);
      final previous = demo.lists;
      final reads = demo.actions.length;
      await t.pump(const Duration(seconds: 60));
      expect(demo.lists, previous);
      expect(demo.actions.length, reads);
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(demo.lists, previous + 1);
      expect(find.textContaining('已配置，工具调用仍需审批'), findsOneWidget);
    }
    expect(demo.simulateEcho('blocked', approved: false), isNull);
    expect(demo.simulateEcho('demo', approved: true), 'demo');
    await click(t, '演示插件');
    expect(demo.enabled, isFalse);
    await t.pumpWidget(const SizedBox());
    await installed();
    expect(demo.network, 0);
    expect(demo.calls, 1);
    expect(demo.actions.where((a) => a != 'list'), ['login']);
    await click(t, '发现');
    expect(demo.network, 1);
  });
  testWidgets('deny, grant, revoke, resume with switched owner while stale read pending', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    bool grant = false;
    String owner = 'a';
    final ops = <String>[];
    Completer<void>? pending;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final op = call.arguments['op'];
      ops.add(op);
      final snapshot = {
        'owner': owner,
        'services': [],
        'calendar': {'granted': grant, 'generation': ''},
        'clock': {'granted': true, 'generation': ''},
        'location': {'granted': grant, 'generation': ''},
      };
      if (op != 'list') expect(call.arguments['owner'], owner);
      if (pending != null) await pending.future;
      return snapshot;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileMcpPage(admin: MobileAdmin((_, [b]) async => {'items': []}))),
      ),
    );
    await t.pumpAndSettle();
    await click(t, '申请日历读取权限');
    await click(t, '申请位置权限');
    expect(find.byType(Switch), findsOneWidget);
    Future<void> resume() async {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pump();
      await t.pump();
    }

    grant = true;
    await resume();
    expect(find.byType(Switch), findsNWidgets(3));
    pending = Completer<void>();
    await resume();
    owner = 'b';
    grant = false;
    await resume();
    pending.complete();
    pending = null;
    await t.pump();
    await t.pump(const Duration(milliseconds: 200));
    await t.pumpAndSettle();
    expect(find.byType(Switch), findsOneWidget);
    await click(t, '申请日历读取权限');
    expect(ops, ['list', 'calendarPermission', 'locationPermission', 'list', 'list', 'list', 'calendarPermission']);
  });
  testWidgets('stalled permission times out and late response cannot override fresh status', (t) async {
    final gate = Completer<void>();
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final ask = call.arguments['op'] == 'calendarPermission';
      if (ask) await gate.future;
      return {
        'owner': 'test',
        'services': [],
        'calendar': {'granted': ask, 'generation': ''},
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileMcpPage(admin: MobileAdmin((_, [b]) async => {'items': []}))),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('申请日历读取权限'));
    await t.pump(const Duration(seconds: 31));
    await t.pumpAndSettle();
    expect(find.textContaining('操作未完成'), findsOneWidget);
    await t.tap(find.byTooltip('刷新'));
    await t.pumpAndSettle();
    gate.complete();
    await t.pumpAndSettle();
    expect(find.text('申请日历读取权限'), findsOneWidget);
  });

  testWidgets('cached discovery opens account, cancel and return never install', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final store = Store();
    await t.pumpWidget(
      bunnyApp(
        BunnyMarketPage(
          admin: store,
          localFirst: true,
          accountPage: (_) => const Scaffold(body: Text('测试登录')),
        ),
      ),
    );
    await t.pumpAndSettle();
    for (final signed in [false, true]) {
      await click(t, 'Sample');
      await click(t, '前往账号登录');
      expect(find.text('测试登录'), findsOneWidget);
      store.signed = signed;
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(find.text('测试登录'), findsNothing);
      expect(store.writes, 0);
      expect(store.reads, 0);
    }
    await click(t, 'Sample');
    expect(t.widget<FilledButton>(find.widgetWithText(FilledButton, '安装')).onPressed, isNotNull);
    expect(store.writes, 0);
  });
  testWidgets('same id from a different service cannot inherit a login action', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => {
        'owner': 'test',
        'services': [
          {...source, 'plugin': 'other', 'enabled': true, 'requiresLogin': true},
        ],
      },
    );
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MobileMcpPage(
            plugin: 'v11-demo',
            serviceId: 'v11-demo.echo',
            admin: MobileAdmin(
              (_, [b]) async => {
                'items': [source],
              },
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('冲突'), findsOneWidget);
    expect(find.text('登录授权'), findsNothing);
    expect(find.text('配置'), findsNothing);
  });
}
