// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

const channel = MethodChannel('minimax/bot-settings');
const callback = 'io.github.bunny.mobile://oauth/mcp';

MobileAdmin admin({
  required Map<String, dynamic> Function() plugins,
  required List<Map<String, dynamic>> Function() sources,
}) => MobileAdmin((action, [body]) async {
  expect(action, 'plugins');
  final op = body?['op'];
  if (op == 'list') return plugins();
  if (op == 'mcpSources') return {'items': sources()};
  throw StateError('unexpected bridge op $op');
});

Map<String, dynamic> pluginRow({String name = 'demo', List<String> servers = const ['api']}) => {
  'name': name,
  'title': 'Demo',
  'version': '2.0',
  'revision': 'r2',
  'enabled': true,
  'skills': <String>[],
  'servers': servers,
  'unsupported': <String>[],
};

Map<String, dynamic> source({
  String id = 'demo.api',
  String plugin = 'demo',
  String revision = 'r2',
  String url = 'https://demo.example/mcp',
  String transport = 'streamable-http',
}) => {
  'id': id,
  'plugin': plugin,
  'revision': revision,
  'url': url,
  'transport': transport,
};

Map<String, dynamic> row({
  String id = 'demo.api',
  String plugin = 'demo',
  String revision = 'r1',
  String url = 'https://demo.example/mcp',
  String transport = 'streamable-http',
  String generation = 'g1',
  bool enabled = true,
  bool requiresLogin = false,
  bool connected = false,
  bool canRevoke = false,
  Map<String, dynamic> extra = const {},
}) => {
  'id': id,
  'plugin': plugin,
  'revision': revision,
  'url': url,
  'transport': transport,
  'generation': generation,
  'enabled': enabled,
  'requiresLogin': requiresLogin,
  'connected': connected,
  'canRevoke': canRevoke,
  ...extra,
};

Widget zhApp(Widget child) => MaterialApp(
  locale: const Locale('zh'),
  supportedLocales: const [Locale('zh')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: child),
);

void main() {
  testWidgets('list marks stale declaration for reconnect and connect rejects stale unless old host', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    final current = row();
    final nativeCalls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      nativeCalls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'enable') return {'owner': 'local', 'services': [{...current, 'enabled': true}]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    var sources = [source()];
    final a = admin(plugins: () => {'remote': true, 'items': [pluginRow()]}, sources: () => sources);
    final listed = await a.list();
    expect(listed.single['connected'], isEmpty);
    expect(listed.single['reconnect'], ['api']);
    await expectLater(
      a.connect('demo', 'api'),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_reconnect_required')),
    );
    sources = [];
    await expectLater(
      a.connect('demo', 'api'),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_source_unavailable')),
    );
    final oldHost = MobileAdmin((action, [body]) async {
      if (body?['op'] == 'list') return {'remote': true, 'items': <dynamic>[]};
      throw StateError('unsupported');
    });
    await oldHost.connect('demo', 'api');
    expect(nativeCalls.last['op'], 'enable');
    expect(nativeCalls.last['generation'], 'g1');
  });

  testWidgets('reconnect plan pins owner generation old values and applies atomically', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row(
      url: 'https://old.example/mcp',
      requiresLogin: true,
      connected: true,
      canRevoke: true,
      extra: {'canRefresh': true, 'state': 'authorized'},
    );
    var sources = [source(url: 'https://new.example/mcp', revision: 'r2', transport: 'sse')];
    Map<String, dynamic>? rebindArgs;
    String? reject;
    String responseOwner = 'local';
    var responseGeneration = 'g2';
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': responseOwner, 'services': [current]};
      if (m['op'] == 'rebind') {
        rebindArgs = m;
        if (reject != null) return {'owner': responseOwner, 'services': [current], 'rebindError': reject};
        current = {
          ...current,
          'revision': m['revision'],
          'url': m['url'],
          'transport': m['transport'],
          'generation': responseGeneration,
          'enabled': true,
          'connected': false,
          'canRevoke': false,
          'state': 'login_required',
        };
        return {'owner': responseOwner, 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': [pluginRow()]}, sources: () => sources);
    final plan = await a.reconnectPlan('demo', 'api');
    expect(plan['owner'], 'local');
    expect(plan['generation'], 'g1');
    expect(plan['id'], 'demo.api');
    expect(plan['plugin'], 'demo');
    expect(plan['fromRevision'], 'r1');
    expect(plan['revision'], 'r2');
    expect(plan['fromUrl'], 'https://old.example/mcp');
    expect(plan['url'], 'https://new.example/mcp');
    expect(plan['fromTransport'], 'streamable-http');
    expect(plan['transport'], 'sse');
    expect(plan['clearsAuthorization'], isTrue);
    expect(await a.reconnect('demo', 'api', (p) async => false), isNull);
    expect(rebindArgs, isNull);
    final pending = await a.reconnectPlan('demo', 'api');
    sources = [source(url: 'https://new.example/mcp', revision: 'r3', transport: 'sse')];
    await expectLater(
      a.rebind(pending),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_changed')),
    );
    expect(rebindArgs, isNull);
    sources = [source(url: 'https://new.example/mcp', revision: 'r2', transport: 'sse')];
    final again = await a.reconnectPlan('demo', 'api');
    reject = 'stale';
    await expectLater(
      a.rebind(again),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_stale')),
    );
    expect(rebindArgs, {
      'op': 'rebind',
      'owner': 'local',
      'id': 'demo.api',
      'generation': 'g1',
      'plugin': 'demo',
      'revision': 'r2',
      'url': 'https://new.example/mcp',
      'transport': 'sse',
      'fromRevision': 'r1',
      'fromUrl': 'https://old.example/mcp',
      'fromTransport': 'streamable-http',
    });
    reject = null;
    final connected = await a.reconnect('demo', 'api', (p) async => true);
    expect(connected?['revocationIncomplete'], isFalse);
    expect(current['revision'], 'r2');
    expect(current['url'], 'https://new.example/mcp');
    expect(current['connected'], isFalse);
    sources = [];
    await expectLater(
      a.reconnectPlan('demo', 'api'),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_source_unavailable')),
    );
    sources = [source(url: 'https://new.example/mcp', revision: 'r2', transport: 'sse')];
    final switched = await a.reconnectPlan('demo', 'api');
    responseOwner = 'other';
    await expectLater(
      a.rebind(switched),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_owner_changed')),
    );
    responseOwner = 'local';
    responseGeneration = 'g1';
    current = row(revision: 'r2', url: 'https://new.example/mcp', transport: 'sse', generation: 'g1');
    final unchanged = await a.reconnectPlan('demo', 'api');
    await expectLater(
      a.rebind(unchanged),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'mcp_rebind_unverified')),
    );
  });

  testWidgets('mcp page shows stale declaration confirms changes rebinds and refreshes', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row();
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        current = {
          ...current,
          'revision': m['revision'],
          'url': m['url'],
          'transport': m['transport'],
          'generation': 'g2',
          'enabled': true,
        };
        return {'owner': 'local', 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    expect(find.textContaining('插件声明已更新'), findsOneWidget);
    expect(find.text('重新连接'), findsOneWidget);
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('插件版本：r1 → r2'), findsOneWidget);
    expect(find.textContaining('确认后将原子更新'), findsOneWidget);
    expect(calls.where((m) => m['op'] == 'rebind'), isEmpty);
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    final rebind = calls.singleWhere((m) => m['op'] == 'rebind');
    expect(rebind, {
      'op': 'rebind',
      'owner': 'local',
      'id': 'demo.api',
      'generation': 'g1',
      'plugin': 'demo',
      'revision': 'r2',
      'url': 'https://demo.example/mcp',
      'transport': 'streamable-http',
      'fromRevision': 'r1',
      'fromUrl': 'https://demo.example/mcp',
      'fromTransport': 'streamable-http',
    });
    expect(find.textContaining('插件声明已更新'), findsNothing);
    expect(find.text('重新连接'), findsNothing);
    expect(find.textContaining('调用时仍需审批'), findsOneWidget);
  });

  testWidgets('endpoint change warns about authorization and cancel keeps the old binding', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row(
      url: 'https://old.example/mcp',
      transport: 'sse',
      requiresLogin: true,
      connected: true,
      canRevoke: true,
      extra: {'canRefresh': true, 'state': 'authorized'},
    );
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        current = {
          ...current,
          'revision': m['revision'],
          'url': m['url'],
          'transport': m['transport'],
          'generation': 'g2',
          'enabled': true,
          'connected': false,
          'canRevoke': false,
          'canRefresh': false,
          'state': 'login_required',
        };
        return {'owner': 'local', 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source(url: 'https://new.example/mcp', transport: 'streamable-http')]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('服务端点：https://old.example/mcp → https://new.example/mcp'), findsOneWidget);
    expect(find.textContaining('传输方式：sse → streamable-http'), findsOneWidget);
    expect(find.textContaining('端点已变更，旧授权与凭据会从本机清除'), findsOneWidget);
    await t.tap(find.text('取消'));
    await t.pumpAndSettle();
    expect(calls.where((m) => m['op'] == 'rebind'), isEmpty);
    expect(find.text('重新连接'), findsOneWidget);
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    final rebind = calls.singleWhere((m) => m['op'] == 'rebind');
    expect(rebind['url'], 'https://new.example/mcp');
    expect(rebind['transport'], 'streamable-http');
    expect(rebind['fromUrl'], 'https://old.example/mcp');
    expect(rebind['fromTransport'], 'sse');
    expect(find.textContaining('插件声明已更新'), findsNothing);
    expect(find.textContaining('未连接，请登录授权'), findsOneWidget);
    expect(find.text('登录授权'), findsOneWidget);
    expect(find.text('刷新授权'), findsNothing);
  });

  testWidgets('disabled or uninstalled declaration hides reconnect entry', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => []);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    expect(find.textContaining('插件已停用、卸载或不再提供此服务'), findsOneWidget);
    expect(find.text('重新连接'), findsNothing);
    expect(find.text('删除'), findsOneWidget);
  });

  testWidgets('rejected rebind keeps binding and can be retried; old host failure falls back safely', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row();
    var failNext = true;
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        if (failNext) {
          failNext = false;
          return {'owner': 'local', 'services': [current], 'rebindError': 'failed'};
        }
        current = {
          ...current,
          'revision': m['revision'],
          'generation': 'g2',
        };
        return {'owner': 'local', 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('操作未完成'), findsOneWidget);
    expect(find.text('重新连接'), findsOneWidget);
    expect(current['revision'], 'r1');
    expect(calls.where((m) => m['op'] == 'remove' || m['op'] == 'add'), isEmpty);
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    expect(current['revision'], 'r2');
    expect(find.textContaining('插件版本：r1 → r2'), findsNothing);
    expect(find.textContaining('操作未完成'), findsNothing);
    expect(calls.where((m) => m['op'] == 'rebind').length, 2);
  });

  testWidgets('old host rebind failure keeps row and remove action', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('操作未完成'), findsOneWidget);
    expect(find.text('删除'), findsOneWidget);
    expect(calls.where((m) => m['op'] == 'remove' || m['op'] == 'add' || m['op'] == 'enable'), isEmpty);
  });

  testWidgets('refresh reloads the current declaration before reconnect confirmation', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var sources = [source(revision: 'r2')];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => sources);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    sources = [source(revision: 'r3')];
    await t.tap(find.byTooltip('刷新'));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('插件版本：r1 → r3'), findsOneWidget);
  });

  testWidgets('duplicate taps during reconnect planning open one confirmation and apply once', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row();
    final gate = Completer<void>();
    var hold = false;
    var rebindCalls = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') {
        if (hold) await gate.future;
        return {'owner': 'local', 'services': [current]};
      }
      if (m['op'] == 'rebind') {
        rebindCalls++;
        current = {...current, 'revision': m['revision'], 'generation': 'g2'};
        return {'owner': 'local', 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    hold = true;
    await t.tap(find.text('重新连接'));
    await t.tap(find.text('重新连接'), warnIfMissed: false);
    await t.pump();
    gate.complete();
    await t.pumpAndSettle();
    expect(find.textContaining('重新连接 · demo.api'), findsOneWidget);
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    expect(rebindCalls, 1);
    expect(current['revision'], 'r2');
  });

  testWidgets('reconnect timeout leaves the old binding and page usable', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    final never = Completer<Map<String, dynamic>>();
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      if (m['op'] == 'rebind') return never.future;
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pump(const Duration(seconds: 31));
    await t.pumpAndSettle();
    expect(find.textContaining('操作未完成'), findsOneWidget);
    expect(find.text('重新连接'), findsOneWidget);
    expect(find.text('删除'), findsOneWidget);
  });

  testWidgets('disposing during pending rebind does not touch unmounted state', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    final gate = Completer<Map<String, dynamic>>();
    var rebindCalls = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      if (m['op'] == 'rebind') {
        rebindCalls++;
        return gate.future;
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    await t.tap(find.text('确认重新连接'));
    await t.pump();
    expect(rebindCalls, 1);
    await t.pumpWidget(const SizedBox());
    gate.complete({'owner': 'local', 'services': [row(revision: 'r2', generation: 'g2')]});
    await t.pump();
    expect(t.takeException(), isNull);
  });

  testWidgets('account switch while confirmation is open reloads new owner and rejects old rebind', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var owner = 'a';
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': owner, 'services': owner == 'a' ? [row()] : <dynamic>[]};
      if (m['op'] == 'rebind') return {'owner': owner, 'services': owner == 'a' ? [row()] : <dynamic>[]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    expect(find.text('demo.api'), findsOneWidget);
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    owner = 'b';
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    await t.pump();
    await t.pumpAndSettle();
    final rebind = calls.singleWhere((m) => m['op'] == 'rebind');
    expect(rebind['owner'], 'a');
    expect(find.textContaining('账号已切换'), findsOneWidget);
    expect(find.text('重新连接'), findsNothing);
    expect(find.text('删除'), findsNothing);
    expect(find.text('配置'), findsOneWidget);
  });

  testWidgets('owner switch before reconnect plan returns discards old plan without dialog', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var owner = 'a';
    final gate = Completer<void>();
    var hold = false;
    var rebindCalls = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') {
        if (hold) await gate.future;
        return {'owner': owner, 'services': owner == 'a' ? [row()] : <dynamic>[]};
      }
      if (m['op'] == 'rebind') {
        rebindCalls++;
        return {'owner': owner, 'services': <dynamic>[]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': <dynamic>[]}, sources: () => [source()]);
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    hold = true;
    await t.tap(find.text('重新连接'));
    await t.pump();
    owner = 'b';
    gate.complete();
    await t.pumpAndSettle();
    await t.pump();
    await t.pumpAndSettle();
    expect(rebindCalls, 0);
    expect(find.textContaining('重新连接 ·'), findsNothing);
    expect(find.text('重新连接'), findsNothing);
    expect(find.textContaining('插件声明已更新'), findsNothing);
    expect(find.text('配置'), findsOneWidget);
  });

  testWidgets('plugin page reconnect confirms change, cancels cleanly and refreshes connected state', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row();
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        current = {...current, 'revision': m['revision'], 'generation': 'g2', 'connected': true};
        return {'owner': 'local', 'services': [current]};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': [pluginRow()]}, sources: () => [source()]);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: BunnyPluginsPage(admin: a))));
    await t.pumpAndSettle();
    expect(find.text('Plugin declaration changed. Confirm to reconnect.'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'Reconnect'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Reconnect'));
    await t.pumpAndSettle();
    expect(find.textContaining('Plugin revision: r1 → r2'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Cancel'));
    await t.pumpAndSettle();
    expect(calls.where((m) => m['op'] == 'rebind'), isEmpty);
    expect(find.widgetWithText(TextButton, 'Reconnect'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Reconnect'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Reconnect'));
    await t.pumpAndSettle();
    final rebind = calls.singleWhere((m) => m['op'] == 'rebind');
    expect(rebind['fromRevision'], 'r1');
    expect(rebind['revision'], 'r2');
    expect(rebind['generation'], 'g1');
    expect(find.text('Configured. Tool calls require approval.'), findsOneWidget);
  });

  testWidgets('plugin page maps reconnect rejection and allows reload', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      if (m['op'] == 'rebind') return {'owner': 'local', 'services': [row()], 'rebindError': 'stale'};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': [pluginRow()]}, sources: () => [source()]);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: BunnyPluginsPage(admin: a))));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(TextButton, 'Reconnect'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Reconnect'));
    await t.pumpAndSettle();
    expect(find.text('The service configuration changed. Refresh and retry.'), findsOneWidget);
    expect(calls.where((m) => m['op'] == 'remove' || m['op'] == 'add'), isEmpty);
    await t.tap(find.widgetWithText(TextButton, 'Reload'));
    await t.pumpAndSettle();
    expect(find.widgetWithText(TextButton, 'Reconnect'), findsOneWidget);
  });

  testWidgets('plugin page connect rejects disabled or uninstalled declaration without enabling', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [row()]};
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(plugins: () => {'remote': true, 'items': [pluginRow()]}, sources: () => []);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: BunnyPluginsPage(admin: a))));
    await t.pumpAndSettle();
    expect(find.widgetWithText(TextButton, 'Connect'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Connect'));
    await t.pumpAndSettle();
    expect(
      find.text('Plugin disabled, uninstalled, or no longer declares this service. Enable or reinstall it first.'),
      findsOneWidget,
    );
    expect(calls.where((m) => m['op'] == 'enable'), isEmpty);
  });

  testWidgets('rebind with unconfirmed remote revocation warns while applying local change', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row(
      url: 'https://old.example/mcp',
      requiresLogin: true,
      connected: true,
      canRevoke: true,
    );
    final calls = <Map<String, dynamic>>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      calls.add(m);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        current = {
          ...current,
          'revision': m['revision'],
          'url': m['url'],
          'transport': m['transport'],
          'generation': 'g2',
          'enabled': true,
          'connected': false,
          'canRevoke': false,
          'state': 'login_required',
        };
        return {'owner': 'local', 'services': [current], 'revocationIncomplete': true};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(
      plugins: () => {'remote': true, 'items': <dynamic>[]},
      sources: () => [source(url: 'https://new.example/mcp')],
    );
    await t.pumpWidget(zhApp(MobileMcpPage(admin: a)));
    await t.pumpAndSettle();
    await t.tap(find.text('重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('端点已变更，旧授权与凭据会从本机清除'), findsOneWidget);
    await t.tap(find.text('确认重新连接'));
    await t.pumpAndSettle();
    expect(find.textContaining('本机授权已清除，服务端撤销未确认'), findsOneWidget);
    expect(find.textContaining('插件声明已更新'), findsNothing);
    expect(find.text('登录授权'), findsOneWidget);
    expect(current['url'], 'https://new.example/mcp');
    expect(calls.where((m) => m['op'] == 'remove' || m['op'] == 'add'), isEmpty);
  });

  testWidgets('plugin page surfaces unconfirmed remote revocation after reconnect', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    var current = row(url: 'https://old.example/mcp', requiresLogin: true, connected: true, canRevoke: true);
    messenger.setMockMethodCallHandler(channel, (call) async {
      final m = Map<String, dynamic>.from(call.arguments as Map);
      if (m['op'] == 'list') return {'owner': 'local', 'services': [current]};
      if (m['op'] == 'rebind') {
        current = {
          ...current,
          'revision': m['revision'],
          'url': m['url'],
          'transport': m['transport'],
          'generation': 'g2',
          'connected': false,
          'canRevoke': false,
          'state': 'login_required',
        };
        return {'owner': 'local', 'services': [current], 'revocationIncomplete': true};
      }
      throw PlatformException(code: 'mcp_failed');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final a = admin(
      plugins: () => {'remote': true, 'items': [pluginRow()]},
      sources: () => [source(url: 'https://new.example/mcp')],
    );
    await t.pumpWidget(MaterialApp(home: Scaffold(body: BunnyPluginsPage(admin: a))));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(TextButton, 'Reconnect'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Reconnect'));
    await t.pumpAndSettle();
    expect(
      find.text('Local grant cleared, but remote revocation was not confirmed. Check authorizations with the provider.'),
      findsOneWidget,
    );
    expect(find.textContaining('Plugin declaration changed'), findsNothing);
  });
}
