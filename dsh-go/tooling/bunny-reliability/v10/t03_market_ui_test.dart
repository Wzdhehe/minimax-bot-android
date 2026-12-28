// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: plugin market UI, status copy, paging, offline cache, late responses, 1000 items and 60s idle.
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import '../../../app/test/support/test_fonts.dart';
import 'mobile_backend.dart';

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

Map<String, dynamic> rawPlugin(
  String name, {
  String version = '1.0.0',
  String? title,
  String description = '说明',
  Map<String, int> capabilities = const {'skill_count': 1},
}) =>
    {
      'name': name,
      'version': version,
      'display_name': title ?? name,
      'author': 'syn',
      'description': description,
      'capabilities': capabilities,
    };

Future<void> press(WidgetTester t, String label) async {
  final f = find.text(label).first;
  await t.ensureVisible(f);
  await t.tap(f);
  await t.pumpAndSettle();
}

void main() {
  final frames = _Frames();
  setUpAll(() async => loadTestFonts());

  testWidgets('T03 sidebar and settings separately open the market; each open reads one catalog page', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final backend = MobileBackend()..signedIn = false;
    backend.catalogPages = {
      '': {'plugins': [], 'has_more': false},
    };
    backend.installChannelMocks();
    final client = FakeBunnyClient()
      ..handler = (a, b) async =>
          a == 'plugins' ? {'__handled__': true, ...await backend.plugins(a, b)} : {};
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();

    // Side bar entry.
    t.state<ScaffoldState>(find.byType(Scaffold).first).openDrawer();
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.drawer.plugins')));
    await t.pumpAndSettle();
    expect(find.byType(BunnyMarketPage), findsOneWidget);
    expect(backend.catalogReads, 1);
    await t.pump(const Duration(seconds: 30));
    expect(backend.catalogReads, 1, reason: 'idle market page must not refresh');
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.byType(BunnyMarketPage), findsNothing);

    // Settings entry.
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    final target = find.byKey(const Key('bunny.models.pluginMarket'));
    await t.scrollUntilVisible(target, 300, scrollable: find.byType(Scrollable).last);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
    expect(find.byType(BunnyMarketPage), findsOneWidget);
    expect(backend.catalogReads, 2);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.byType(BunnyMarketPage), findsNothing);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 market status copy: signed out/in, partial support, unsupported and download consent', (t) async {
    final backend = MobileBackend()..signedIn = false;
    backend.catalogPages = {
      '': {
        'plugins': [
          rawPlugin('good', title: 'Good'),
          rawPlugin('mixed', title: 'Mixed', capabilities: {'skill_count': 1, 'app_count': 1}),
          rawPlugin('apps', title: 'AppsOnly', capabilities: {'app_count': 1}),
        ],
        'has_more': false,
      },
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: backend.admin())));
    await t.pumpAndSettle();
    expect(find.text('Good'), findsOneWidget);
    expect(find.textContaining('部分兼容 · 未开放：App'), findsOneWidget);
    expect(find.textContaining('当前设备无法运行此插件'), findsOneWidget);
    expect(find.textContaining('请先登录 MiniMax 账号'), findsWidgets);
    expect(find.text('不可用'), findsOneWidget);
    expect(find.text('查看'), findsNWidgets(2));

    // Signed out detail disables install and explains why.
    await t.tap(find.text('Good'));
    await t.pumpAndSettle();
    expect(find.textContaining('需要 MiniMax 账号授权'), findsOneWidget);
    final disabledInstall = t.widget<FilledButton>(find.widgetWithText(FilledButton, '安装'));
    expect(disabledInstall.onPressed, isNull);
    await t.tapAt(const Offset(5, 5));
    await t.pumpAndSettle();
    expect(backend.downloads, isEmpty);

    // Signed in: copy changes to download consent and install reaches the bridge.
    backend.signedIn = true;
    await t.tap(find.text('Good'));
    await t.pumpAndSettle();
    expect(find.textContaining('下载需账号授权'), findsOneWidget);
    final enabledInstall = t.widget<FilledButton>(find.widgetWithText(FilledButton, '安装'));
    expect(enabledInstall.onPressed, isNotNull);
    await t.tap(find.widgetWithText(FilledButton, '安装'));
    await t.pumpAndSettle();
    expect(backend.downloads.single['name'], 'good');
    expect(backend.downloads.single['version'], '1.0.0');
    expect(backend.pluginCalls.where((c) => c['op'] == 'install' && c['kind'] == 'market'), hasLength(1));
    expect(backend.installed['plugin:good'], isNotNull);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 installed copy: off/on, partial support, unsupported switch disabled and enable write', (t) async {
    t.view.physicalSize = const Size(500, 1600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final backend = MobileBackend();
    backend.installed['plugin:good'] = {
      'name': 'good', 'title': 'Good', 'description': 'desc', 'version': '1.0.0',
      'source': 'local', 'enabled': false, 'revision': 'r1',
      'skills': ['good:read'], 'servers': [], 'unsupported': [], 'scriptCount': 0,
    };
    backend.installed['plugin:mixed'] = {
      'name': 'mixed', 'title': 'Mixed', 'description': 'desc', 'version': '1.0.0',
      'source': 'local', 'enabled': true, 'revision': 'r2',
      'skills': ['mixed:a'], 'servers': [], 'unsupported': ['Hooks'], 'scriptCount': 0,
    };
    backend.installed['plugin:bad'] = {
      'name': 'bad', 'title': 'Bad', 'description': 'desc', 'version': '1.0.0',
      'source': 'local', 'enabled': false, 'revision': 'r3',
      'skills': [], 'servers': [], 'unsupported': ['Hooks'], 'scriptCount': 0,
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: backend.admin())));
    await t.pumpAndSettle();
    expect(find.text('已安装 · 已启用'), findsOneWidget);
    expect(find.text('已安装 · 已停用，打开开关启用'), findsOneWidget);
    expect(find.text('已安装 · 当前设备不支持'), findsOneWidget);
    expect(find.textContaining('部分兼容 · 未开放：Hooks'), findsOneWidget);
    final badSwitch = t.widget<Switch>(
      find.descendant(of: find.byKey(const ValueKey('bad')), matching: find.byType(Switch)),
    );
    expect(badSwitch.onChanged, isNull);
    final goodSwitch = find.descendant(
      of: find.byKey(const ValueKey('good')),
      matching: find.byType(Switch),
    );
    expect(t.widget<Switch>(goodSwitch).onChanged, isNotNull);
    await t.tap(goodSwitch);
    await t.pumpAndSettle();
    final enable = backend.pluginCalls.lastWhere((c) => c['op'] == 'enable');
    expect(enable['id'], 'plugin:good');
    expect(enable['enabled'], true);
    expect(backend.installed['plugin:good']!['enabled'], true);
    expect(find.text('已安装 · 已启用'), findsNWidgets(2));
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 paging, tab return keeps offset and reads; 1000 items and 60s idle have zero frames/reads', (t) async {
    final backend = MobileBackend();
    backend.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 30; i++) rawPlugin('p$i', title: 'P$i')],
        'has_more': true,
        'next_cursor': 'c2',
      },
      'c2': {
        'plugins': [for (int i = 30; i < 40; i++) rawPlugin('p$i', title: 'P$i')],
        'has_more': false,
      },
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: backend.admin(), skills: (_) => const Text('skill page'))));
    await t.pumpAndSettle();
    await pumpUntil(t, () => find.text('P0').evaluate().isNotEmpty);
    await t.pumpAndSettle();
    expect(backend.catalogReads, 1);
    final c = t.widget<ListView>(find.byType(ListView).first).controller!;
    c.jumpTo(c.position.maxScrollExtent);
    await t.pump();
    await pumpUntil(t, () => backend.catalogReads >= 2);
    await pumpUntil(t, () => backend.versionsCalls >= 2);
    await t.pumpAndSettle();
    await t.pumpAndSettle();
    expect(backend.catalogReads, 2, reason: 'next cursor loads the second page');
    c.jumpTo(c.position.maxScrollExtent);
    await t.pumpAndSettle();
    expect(find.text('P39'), findsOneWidget);
    c.jumpTo(600);
    await t.pumpAndSettle();
    final offset = c.offset;
    for (int i = 0; i < 3; i++) {
      await press(t, 'Skills');
      expect(find.text('skill page'), findsOneWidget);
      await press(t, '发现');
    }
    expect(backend.catalogReads, 2, reason: 'tab return must not reload the catalogue');
    expect(c.offset, closeTo(offset, 1));
    final reads = backend.catalogReads;
    final versions = backend.versionsCalls;
    final idleStart = frames.requests;
    for (int i = 0; i < 600; i++) {
      expect(t.binding.hasScheduledFrame, isFalse);
      await t.pump(const Duration(milliseconds: 100));
    }
    debugPrint('V10-review T03 idle60s frames=${frames.requests - idleStart} reads=${backend.catalogReads - reads}');
    expect(frames.requests - idleStart, 0);
    expect(backend.catalogReads, reads);
    expect(backend.versionsCalls, versions);
    expect(c.offset, closeTo(offset, 1));
    await t.pumpWidget(const SizedBox());

    // 1000 items page: lazy rendering, idle and tab return.
    final thousand = MobileBackend();
    thousand.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 1000; i++) rawPlugin('x$i', title: 'X$i')],
        'has_more': false,
      },
    };
    thousand.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: thousand.admin(), skills: (_) => const Text('skills1000'))));
    await t.pumpAndSettle();
    await pumpUntil(t, () => find.text('X0').evaluate().isNotEmpty);
    await t.pumpAndSettle();
    expect(t.widget<ListView>(find.byType(ListView).first).controller!.hasClients, isTrue);
    expect(find.byType(Card).evaluate().length, lessThan(30));
    final tc = t.widget<ListView>(find.byType(ListView).first).controller!;
    tc.jumpTo(1200);
    await t.pumpAndSettle();
    final toff = tc.offset;
    await press(t, 'Skills');
    expect(find.text('skills1000'), findsOneWidget);
    await press(t, '发现');
    expect(thousand.catalogReads, 1);
    expect(tc.offset, closeTo(toff, 1));
    final tFrames = frames.requests;
    final tReads = thousand.catalogReads;
    for (int i = 0; i < 600; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    debugPrint('V10-review T03 1000items idle60s frames=${frames.requests - tFrames} reads=${thousand.catalogReads - tReads}');
    expect(frames.requests - tFrames, 0);
    expect(thousand.catalogReads, tReads);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 offline cached catalog, retry, late catalog after tab switch and dispose', (t) async {
    final backend = MobileBackend()..failCatalog = true;
    backend.catalogPages = {
      '': {'plugins': [rawPlugin('fresh', title: 'Fresh')], 'has_more': false},
    };
    backend.savedPages[''] = {
      'plugins': [rawPlugin('cached', title: 'Cached')],
      'has_more': false,
      'next_cursor': '',
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: backend.admin())));
    await t.pumpAndSettle();
    expect(find.text('Cached'), findsOneWidget);
    expect(find.text('正在显示缓存目录，下拉重试'), findsOneWidget);
    expect(backend.catalogReads, 1);
    backend.failCatalog = false;
    await t.tap(find.text('重试'));
    await t.pumpAndSettle();
    expect(find.text('Fresh'), findsOneWidget);
    expect(find.text('Cached'), findsNothing);
    expect(find.text('正在显示缓存目录，下拉重试'), findsNothing);
    expect(backend.catalogReads, 2);
    await t.pumpWidget(const SizedBox());

    // Late catalog response after switching tab is discarded; returning reloads fresh data.
    final late = MobileBackend();
    late.catalogGate = Completer<void>();
    late.catalogPages = {
      '': {'plugins': [rawPlugin('stale', title: 'Stale')], 'has_more': false},
    };
    late.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: late.admin(), skills: (_) => const Text('skill-tab'))));
    await t.pump();
    await t.pump();
    await t.tap(find.text('Skills').first);
    await t.pump();
    late.catalogPages = {
      '': {'plugins': [rawPlugin('newer', title: 'Newer')], 'has_more': false},
    };
    late.catalogGate!.complete();
    late.catalogGate = null;
    await t.pumpAndSettle();
    expect(find.text('skill-tab'), findsOneWidget);
    expect(find.text('Stale'), findsNothing);
    await t.tap(find.text('发现').first);
    await t.pumpAndSettle();
    await pumpUntil(t, () => find.text('Newer').evaluate().isNotEmpty || late.catalogReads > 2);
    expect(find.text('Newer'), findsOneWidget);
    expect(find.text('Stale'), findsNothing);
    expect(late.catalogReads, 2);
    await t.pumpWidget(const SizedBox());

    // Dispose while a catalog read is pending: no exception or follow-up write.
    final disposed = MobileBackend();
    disposed.catalogGate = Completer<void>();
    disposed.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: disposed.admin())));
    await t.pump();
    await t.pump();
    await t.pumpWidget(const SizedBox());
    disposed.catalogGate!.complete();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(t.takeException(), isNull);
    expect(disposed.catalogReads, 1, reason: 'disposed page never retries the catalogue');
    expect(disposed.marketPageWrites, 1, reason: 'bridge may cache the late page, UI must not accept it');
    expect(disposed.pluginCalls.where((c) => c['op'] == 'install'), isEmpty);
  });

  testWidgets('T03 narrow 320dp long Chinese at 1.8x text and both themes has no overflow and no truncation', (t) async {
    t.view.physicalSize = const Size(320, 840);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final longDesc = '很长的中文插件说明用于验证窄屏大字号不溢出也不截断。' * 8;
    final backend = MobileBackend();
    backend.catalogPages = {
      '': {
        'plugins': [
          rawPlugin(
            'narrow',
            title: '窄屏长中文插件标题用于验证换行',
            description: longDesc,
            capabilities: {'skill_count': 1, 'app_count': 1},
          ),
        ],
        'has_more': false,
      },
    };
    backend.installChannelMocks();
    for (final dark in [false, true]) {
      await t.pumpWidget(
        bunnyApp(
          MediaQuery(
            data: const MediaQueryData(size: Size(320, 840), textScaler: TextScaler.linear(1.8)),
            child: BunnyMarketPage(admin: backend.admin()),
          ),
          dark: dark,
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text(longDesc), findsOneWidget);
      expect(t.widget<Text>(find.text(longDesc)).maxLines, isNull);
      expect(find.textContaining('部分兼容'), findsOneWidget);
      expect(find.text('查看'), findsOneWidget);
    }
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 MCP copy: off/pending/authorized/pending source and confirmations', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    t.view.physicalSize = const Size(500, 1700);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final backend = MobileBackend();
    backend.services = [
      {
        'id': 's.off', 'url': 'https://off.example', 'transport': 'sse',
        'enabled': false, 'requiresLogin': true, 'connected': false,
      },
      {
        'id': 's.pending', 'url': 'https://pending.example', 'transport': 'sse',
        'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': false, 'generation': 'g1',
      },
      {
        'id': 's.reauth', 'url': 'https://reauth.example', 'transport': 'sse',
        'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': true, 'generation': 'g2',
      },
      {
        'id': 's.auth', 'url': 'https://auth.example', 'transport': 'streamable-http',
        'enabled': true, 'requiresLogin': true, 'connected': true,
        'canRefresh': true, 'canRevoke': true, 'generation': 'g3',
      },
    ];
    backend.sources = [
      {
        'id': 'p.tool', 'plugin': 'p', 'revision': 'r1',
        'url': 'https://pending-source.example', 'transport': 'streamable-http',
      },
    ];
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(Scaffold(body: MobileMcpPage(admin: backend.admin()))));
    await t.pumpAndSettle();
    expect(find.text('已停用'), findsOneWidget);
    expect(find.text('已启用 · 等待登录授权'), findsNWidgets(2));
    expect(find.text('登录授权'), findsOneWidget);
    expect(find.text('重新授权'), findsOneWidget);
    expect(find.text('已启用 · 调用时仍需审批'), findsOneWidget);
    expect(find.text('刷新授权'), findsOneWidget);
    expect(find.text('撤销授权'), findsOneWidget);
    expect(find.textContaining('待配置 · https://pending-source.example'), findsOneWidget);

    // Pending source config opens a prefilled read-only form and writes nothing until saved.
    await t.tap(find.widgetWithText(TextButton, '配置'));
    await t.pumpAndSettle();
    expect(find.text('添加 MCP 服务'), findsOneWidget);
    final editable = t.widgetList<EditableText>(
      find.descendant(of: find.byType(AlertDialog), matching: find.byType(EditableText)),
    ).toList();
    expect(editable, hasLength(2));
    expect(editable.every((f) => f.readOnly), isTrue);
    expect(editable.map((e) => e.controller.text).toSet(), {'p.tool', 'https://pending-source.example'});
    await t.tap(find.text('取消'));
    await t.pumpAndSettle();
    expect(backend.mcpCalls.where((c) => c['op'] == 'add'), isEmpty);

    // Login action reaches native MCP with owner and generation.
    await t.tap(find.widgetWithText(TextButton, '登录授权'));
    await t.pumpAndSettle();
    final login = backend.mcpCalls.lastWhere((c) => c['op'] == 'login');
    expect(login['id'], 's.pending');
    expect(login['owner'], 'test');
    expect(login['generation'], 'g1');
    expect(backend.mcpCalls.lastWhere((c) => c['op'] == 'login' && c['id'] == 's.pending')['id'], 's.pending');

    // Forget requires confirmation, cancel does not write, confirm does.
    await t.ensureVisible(find.widgetWithText(TextButton, '清除本机授权'));
    await t.tap(find.widgetWithText(TextButton, '清除本机授权'));
    await t.pumpAndSettle();
    expect(find.text('仅清除本机凭据，服务端授权仍可能有效。'), findsOneWidget);
    await t.tap(find.text('取消').last);
    await t.pumpAndSettle();
    expect(backend.mcpCalls.where((c) => c['op'] == 'forget'), isEmpty);
    await t.ensureVisible(find.widgetWithText(TextButton, '清除本机授权'));
    await t.tap(find.widgetWithText(TextButton, '清除本机授权'));
    await t.pumpAndSettle();
    await t.tap(find.text('清除本机授权').last);
    await t.pumpAndSettle();
    final forget = backend.mcpCalls.lastWhere((c) => c['op'] == 'forget');
    expect(forget['id'], 's.auth');
    expect(forget['owner'], 'test');
    expect(forget['generation'], 'g3');
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T03 remote disabled: partial compatibility and disabled Connect on installed page', (t) async {
    final backend = MobileBackend()..remote = false;
    backend.installed['plugin:remote'] = {
      'name': 'remote', 'title': 'Remote', 'description': 'desc', 'version': '1.0.0',
      'source': 'local', 'enabled': true, 'revision': 'r1',
      'skills': ['remote:read'], 'servers': ['tools'], 'unsupported': [], 'scriptCount': 0,
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: backend.admin())));
    await t.pumpAndSettle();
    expect(find.textContaining('部分兼容 · 未开放：MCP'), findsOneWidget);
    expect(find.text('当前设备不支持远程 MCP'), findsOneWidget);
    final connect = t.widget<TextButton>(find.widgetWithText(TextButton, '连接'));
    expect(connect.onPressed, isNull);
    await t.pumpWidget(const SizedBox());
  });
}
