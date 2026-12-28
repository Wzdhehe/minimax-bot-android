// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/market_compatibility.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';

class Store implements MarketAdmin, PagedMarket, ReviewedUpdates {
  int count = 1, reads = 0, details = 0, writes = 0, plans = 0;
  bool down = false, installed = false, enabled = false, upgrade = false, signed = false;
  Completer<void>? wait;
  String next = '', description = '说明';
  PluginInfo get item => {
    'name': 'sample',
    'title': 'Sample',
    'tags': [],
    'version': '2',
    'description': description,
    'action': installed ? (upgrade ? 'update' : 'installed') : 'install',
    'skills': ['read'],
    'servers': [],
    'enabled': enabled,
    ...MarketCompatibility(remote: true, signedIn: signed).describe(['Skills'], needsDownload: !installed),
  };
  @override
  Future<PluginInfo> page(String cursor, {bool cached = false}) async {
    if (!cached) reads++;
    if (down) throw StateError('offline');
    return {
      'plugins': [
        item,
        for (int i = 1; i < count; i++) {...item, 'name': 'p$i', 'title': 'P$i'},
      ],
      'next': cursor.isEmpty ? next : '',
    };
  }

  @override
  Future<PluginInfo> detail(String name) async {
    details++;
    await wait?.future;
    return item;
  }

  @override
  Future<List<PluginInfo>> list() async => [if (installed) item];
  @override
  Future<void> install(String name, String version) async {
    installed = true;
    writes++;
  }

  @override
  Future<void> enable(String name, bool v) async {
    enabled = v;
    writes++;
  }

  @override
  Future<void> uninstall(String name) async {
    installed = false;
    writes++;
  }

  @override
  Future<bool> reviewUpdate(String name, String version, bool local, UpdateDecision decide) async {
    plans++;
    if (!await decide({
      'name': name,
      'previous': '1',
      'version': version,
      'added': ['Skills'],
      'removed': [],
      'dependencies': [],
      'unsupported': [],
    })) {
      return false;
    }
    writes++;
    upgrade = false;
    enabled = false;
    return true;
  }

  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

Future<void> press(WidgetTester t, String label) async {
  final f = find.text(label).first;
  await t.ensureVisible(f);
  await t.tap(f);
  await t.pumpAndSettle();
}

Future<void> open(WidgetTester t, Store s) async {
  await t.pumpWidget(
    MaterialApp(
      home: BunnyMarketPage(admin: s, skills: (_) => const Text('skill page')),
    ),
  );
  await t.pumpAndSettle();
}

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

void main() {
  final frames = _Frames();
  testWidgets('1000 items, retain offset and count idle frames and reads', (t) async {
    final s = Store()..count = 1000;
    await open(t, s);
    expect(find.byType(Card).evaluate().length, lessThan(30));
    final c = t.widget<ListView>(find.byType(ListView)).controller!;
    c.jumpTo(1200);
    await t.pumpAndSettle();
    final offset = c.offset;
    for (int i = 0; i < 3; i++) {
      await press(t, 'Skills');
      await press(t, '发现');
    }
    final start = frames.requests;
    final reads = s.reads;
    for (int i = 0; i < 600; i++) {
      expect(t.binding.hasScheduledFrame, isFalse);
      await t.pump(const Duration(milliseconds: 100));
    }
    debugPrint('idle 600x100ms frames=${frames.requests - start} extraReads=${s.reads - reads}');
    expect(frames.requests, start);
    expect(s.reads, reads);
    debugPrint('V10 idle total reads=${s.reads}, offset=$offset -> ${c.offset}');
    expect(c.offset, closeTo(offset, 1));
    expect(s.reads, 1);
  });
  testWidgets('leave before debounce, dispose before deadline', (t) async {
    final s = Store()..next = 'next';
    await open(t, s);
    await t.enterText(find.byType(TextField), 'abc');
    await press(t, 'Skills');
    await t.pump(const Duration(seconds: 1));
    expect(s.reads, 1);
    await press(t, '发现');
    await t.enterText(find.byType(TextField), 'last');
    final n = s.reads;
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 1));
    expect(s.reads, n);
  });
  testWidgets('double tap, stale detail after switching tabs', (t) async {
    final s = Store()..wait = Completer<void>();
    await open(t, s);
    await t.tap(find.text('Sample'));
    await t.tap(find.text('Sample'));
    await t.pump();
    await t.tap(find.text('Skills'));
    await t.pump();
    s.wait!.complete();
    await t.pumpAndSettle();
    expect(s.details, 1);
    expect(find.text('安装'), findsNothing);
    expect(s.writes, 0);
  });
  testWidgets('no cache retry, signed out and signed in, dismiss then install', (t) async {
    final s = Store()..down = true;
    await open(t, s);
    s.down = false;
    await press(t, '重试');
    expect(find.textContaining('请先登录'), findsOneWidget);
    await press(t, 'Sample');
    expect(t.widget<FilledButton>(find.widgetWithText(FilledButton, '安装')).onPressed, isNull);
    await t.tapAt(const Offset(5, 5));
    await t.pumpAndSettle();
    s.signed = true;
    await press(t, 'Sample');
    expect(find.textContaining('下载需账号授权'), findsOneWidget);
    await t.tapAt(const Offset(5, 5));
    await t.pumpAndSettle();
    expect(s.writes, 0);
    await press(t, 'Sample');
    await press(t, '安装');
    expect(s.writes, 1);
    await t.tap(find.byType(Switch));
    await t.pumpAndSettle();
    expect(s.enabled, true);
    await press(t, '发现');
    expect(find.text('已安装 · 已启用'), findsOneWidget);
    await press(t, '已安装');
    await t.tap(find.byType(Switch));
    await t.pumpAndSettle();
    await press(t, '发现');
    expect(find.text('已安装 · 已停用'), findsOneWidget);
    await press(t, '已安装');
    await press(t, 'Uninstall');
    await t.tap(find.text("Uninstall").last);
    await t.pumpAndSettle();
    await press(t, '发现');
    expect(find.text('查看'), findsOneWidget);
    expect(s.reads, 2);
  });
  testWidgets('update requires second confirmation', (t) async {
    final s = Store()
      ..installed = true
      ..upgrade = true
      ..signed = true;
    await open(t, s);
    for (final label in ['取消', '确认更新']) {
      await press(t, 'Sample');
      await press(t, '下载并查看变化');
      await press(t, label);
      expect(s.writes, label == '取消' ? 0 : 1);
    }
    expect(s.plans, 2);
  });
  testWidgets('narrow large text does not truncate descriptions', (t) async {
    t.view.physicalSize = const Size(320, 840);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final s = Store()..description = '很长的中文插件说明' * 20;
    for (final b in Brightness.values) {
      await t.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: b),
          home: MediaQuery(
            data: const MediaQueryData(size: Size(320, 840), textScaler: TextScaler.linear(1.8)),
            child: BunnyMarketPage(admin: s),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(t.widget<Text>(find.text(s.description)).maxLines, isNull);
      expect(t.takeException(), isNull);
    }
  });
  testWidgets('skill view failure recovers without polling', (t) async {
    int reads = 0;
    bool fail = true;
    final admin = MobileAdmin((_, [args]) async {
      if (args?['op'] == 'view') {
        if (fail) throw StateError('failed');
        return {'content': 'body'};
      }
      reads++;
      return {
        'items': [
          {'source': 'user', 'name': 'Demo', 'id': 'demo', 'description': '说明', 'enabled': false},
        ],
        'broken': [],
      };
    });
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileSkills(admin: admin)),
      ),
    );
    await t.pumpAndSettle();
    await press(t, 'Demo');
    expect(find.textContaining('操作失败'), findsOneWidget);
    fail = false;
    await press(t, 'Demo');
    expect(find.text('body'), findsOneWidget);
    await t.tapAt(const Offset(4, 4));
    await t.pumpAndSettle();
    expect(reads, 1);
  });
  testWidgets('narrow skill list keeps complete text, separate controls and card gaps', (t) async {
    t.view.physicalSize = const Size(320, 1400);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final admin = MobileAdmin(
      (_, [args]) async => {
        'items': [
          for (int i = 0; i < 2; i++)
            {'source': 'user', 'name': '技能$i', 'description': '长中文说明' * 6, 'id': 'skill:$i', 'enabled': false},
        ],
        'broken': [],
      },
    );
    for (final brightness in Brightness.values) {
      await t.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: MediaQuery(
            data: const MediaQueryData(size: Size(320, 1400), textScaler: TextScaler.linear(1.8)),
            child: Scaffold(body: MobileSkills(admin: admin)),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(t.widget<Text>(find.textContaining('长中文说明').first).maxLines, isNull);
      expect(find.byType(Switch), findsNWidgets(2));
      Finder surface(int i) => find.descendant(of: find.byType(Card).at(i), matching: find.byType(Material)).first;
      expect(t.getTopLeft(surface(1)).dy - t.getBottomLeft(surface(0)).dy, 8);
    }
  });
  testWidgets('closing during detail never opens a dialog or installs', (t) async {
    final s = Store()..wait = Completer<void>();
    await open(t, s);
    await t.tap(find.text('Sample'));
    await t.pumpWidget(const SizedBox());
    s.wait!.complete();
    await t.pumpAndSettle();
    expect(s.writes, 0);
    expect(t.takeException(), isNull);
  });
  testWidgets('late MCP response cannot read sources after disposal', (t) async {
    final admin = _Services();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileMcpPage(admin: admin)),
      ),
    );
    await t.pumpWidget(const SizedBox());
    admin.gate.complete({'owner': 'test', 'services': []});
    await t.pumpAndSettle();
    expect(admin.sources, 0);
  });
  testWidgets('OAuth pending and mismatched endpoint have distinct actions', (t) async {
    final admin = _Services();
    admin.gate.complete({
      'owner': 'test',
      'services': [
        {
          'id': 'demo.api',
          'plugin': 'demo',
          'revision': 'r1',
          'url': 'https://other.invalid',
          'transport': 'sse',
          'enabled': true,
          'requiresLogin': true,
        },
        {
          'id': 'standalone',
          'url': 'https://local.invalid',
          'transport': 'sse',
          'enabled': true,
          'requiresLogin': true,
        },
      ],
    });
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileMcpPage(admin: admin)),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('登录授权'), findsOneWidget);
    expect(find.textContaining('重新配置'), findsOneWidget);
    expect(find.textContaining('等待登录授权'), findsOneWidget);
  });
  testWidgets('disabled remote capability does not expose connect for mixed plugin', (t) async {
    await t.pumpWidget(MaterialApp(home: BunnyPluginsPage(admin: _Mixed())));
    await t.pumpAndSettle();
    expect(find.textContaining('部分兼容'), findsOneWidget);
    expect(t.widget<TextButton>(find.widgetWithText(TextButton, 'Connect')).onPressed, isNull);
    expect(t.widget<Switch>(find.byType(Switch)).onChanged, isNotNull);
  });
}

class _Mixed extends Store {
  @override
  Future<List<PluginInfo>> list() async => [
    {
      ...item,
      'servers': ['api'],
      'enabled': true,
      ...const MarketCompatibility(remote: false).describe(['Skills', 'MCP'], installed: true),
    },
  ];
}

class _Services extends MobileAdmin {
  _Services() : super((_, [args]) async => {});
  final gate = Completer<PluginInfo>();
  int sources = 0;
  @override
  Future<PluginInfo> mcp(String op, [PluginInfo fields = const {}]) => gate.future;
  @override
  Future<List<PluginInfo>> items(String op) async {
    sources++;
    return [
      {'id': 'demo.api', 'plugin': 'demo', 'revision': 'r1', 'url': 'https://one.invalid', 'transport': 'sse'},
    ];
  }
}
