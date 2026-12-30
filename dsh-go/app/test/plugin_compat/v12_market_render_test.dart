// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/plugin_compat/market_list.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> pageOf(List<Map<String, dynamic>> plugins, {String next = ''}) => {
      'plugins': plugins,
      'next': next,
      'tags': [
        {'key': 'Skills', 'displayName': 'Skills'},
        {'key': 'MCP', 'displayName': 'MCP'},
      ],
    };

Map<String, dynamic> item(
  String name, {
  String? title,
  String description = 'desc',
  String action = 'install',
  bool enabled = false,
  List<String> tags = const [],
  String? compatibility,
}) =>
    {
      'name': name,
      'title': title ?? name,
      'description': description,
      'author': 'syn',
      'version': '2.0.0',
      'action': action,
      'enabled': enabled,
      'tags': [for (final t in tags) {'key': t, 'displayName': t}],
      'capabilityLabels': tags,
      'compatibility': ?compatibility,
    };

Map<String, dynamic> installedRow(
  String name, {
  bool enabled = true,
  String? compatibility,
  List<String>? skills,
}) =>
    {
      'name': name,
      'title': 'Installed $name',
      'description': 'installed desc',
      'version': '1.0.0',
      'enabled': enabled,
      'source': 'local',
      'compatibility': ?compatibility,
      'skills': ?skills,
    };

class TestMarket implements MarketAdmin, PagedMarket {
  int listCalls = 0, liveCalls = 0, cachedCalls = 0, installCalls = 0, detailCalls = 0;
  bool failLive = false;
  List<PluginInfo> installed = [];
  final Map<String, PluginInfo> livePages = {};
  final Map<String, PluginInfo> cachedPages = {};
  PluginInfo? detailOverride;

  @override
  Future<PluginInfo> page(String cursor, {bool cached = false}) async {
    if (cached) {
      cachedCalls++;
      final saved = cachedPages[cursor];
      if (saved == null) throw StateError('cache_miss');
      return Map<String, dynamic>.from(saved);
    }
    liveCalls++;
    if (failLive) throw StateError('offline');
    final live = livePages[cursor];
    return Map<String, dynamic>.from(live ?? {'plugins': <Object>[], 'next': ''});
  }

  @override
  Future<PluginInfo> catalog() async => page('');

  @override
  Future<List<PluginInfo>> list() async {
    listCalls++;
    return [for (final row in installed) Map<String, dynamic>.from(row)];
  }

  @override
  Future<PluginInfo> detail(String name) async {
    detailCalls++;
    final override = detailOverride;
    if (override != null) return Map<String, dynamic>.from(override);
    return {
      ...item(name),
      'skills': <String>[],
      'servers': <String>[],
    };
  }

  @override
  Future<void> install(String name, String version) async {
    installCalls++;
    installed = [
      for (final row in installed)
        if (row['name'] != name) row,
      installedRow(name, enabled: false, compatibility: 'v2'),
    ];
  }

  @override
  Future<void> pickAndInstall() async {}
  @override
  Future<void> enable(String name, bool enabled) async {}
  @override
  Future<void> uninstall(String name) async {}
  @override
  Future<void> connect(String name, String server) async {}
}

Future<void> pumpMarket(WidgetTester t, Widget page) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(420, 870);
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(home: page));
  await t.pumpAndSettle();
}

Future<void> tapSegment(WidgetTester t, String label) async {
  final target = find.descendant(
    of: find.byWidgetPredicate((w) => w is SegmentedButton),
    matching: find.text(label),
  );
  await t.tap(target.first);
  await t.pumpAndSettle();
}

Future<void> pumpUntil(WidgetTester t, bool Function() condition) async {
  for (var i = 0; i < 100 && !condition(); i++) {
    await t.pump(const Duration(milliseconds: 20));
  }
  expect(condition(), isTrue);
}

void main() {
  test('projection memo follows source identity, keyword and tag', () {
    final projection = MarketProjection();
    final first = [
      {'name': 'a', 'title': 'Alpha', 'description': 'one', 'author': 'x', 'tags': [{'key': 'Skills'}]},
      {'name': 'b', 'title': 'Beta', 'description': 'two', 'author': 'y', 'tags': [{'key': 'MCP'}]},
    ];
    final all = projection.itemsFor(first, '', '');
    expect(all.length, 2);
    expect(identical(all, projection.itemsFor(first, '', '')), isTrue);
    final alpha = projection.itemsFor(first, 'alp', '');
    expect([for (final e in alpha) e['name']], ['a']);
    expect(identical(alpha, projection.itemsFor(first, 'alp', '')), isTrue);
    final mcp = projection.itemsFor(first, '', 'MCP');
    expect([for (final e in mcp) e['name']], ['b']);
    final second = [
      {'name': 'c', 'title': 'Alpine', 'description': 'three', 'author': 'z', 'tags': [{'key': 'Skills'}]},
    ];
    final refreshed = projection.itemsFor(second, 'alp', '');
    expect([for (final e in refreshed) e['name']], ['c']);
    expect(projection.itemsFor(second, 'alp', '').length, 1);
  });

  testWidgets('cached and live reads share one batch; refresh invalidates', (t) async {
    final store = TestMarket();
    final row = item('p0', title: 'P0', action: 'installed', enabled: true, compatibility: '兼容');
    store.cachedPages[''] = pageOf([row]);
    store.livePages[''] = pageOf([row]);
    store.installed = [installedRow('p0', enabled: true, compatibility: '兼容')];
    await pumpMarket(t, BunnyMarketPage(admin: store));
    expect(store.cachedCalls, 1);
    expect(store.liveCalls, 1);
    expect(store.listCalls, 1, reason: 'cached and live accepts belong to one load batch');
    expect(find.text('已安装 · 已启用'), findsOneWidget);
    expect(find.text('兼容'), findsOneWidget);

    store.installed = [installedRow('p0', enabled: false, compatibility: '兼容')];
    await t.widget<RefreshIndicator>(find.byType(RefreshIndicator)).onRefresh();
    await t.pumpAndSettle();
    expect(store.listCalls, 2, reason: 'refresh invalidates the previous batch');
    expect(find.text('已安装 · 已停用'), findsOneWidget);
  });

  testWidgets('projection caches tag/keyword and invalidates on refresh', (t) async {
    final store = TestMarket();
    store.livePages[''] = pageOf([
      item('a', title: 'Alpha', tags: ['Skills']),
      item('b', title: 'Beta', tags: ['MCP']),
    ]);
    await pumpMarket(t, BunnyMarketPage(admin: store));
    expect(find.text('Alpha'), findsOneWidget);
    expect(find.text('Beta'), findsOneWidget);

    await t.tap(find.text('MCP').first);
    await t.pumpAndSettle();
    expect(find.text('Alpha'), findsNothing);
    expect(find.text('Beta'), findsOneWidget);
    await t.tap(find.text('全部').first);
    await t.pumpAndSettle();
    expect(find.text('Alpha'), findsOneWidget);

    await t.enterText(find.byType(TextField), 'al');
    await t.pump(const Duration(milliseconds: 350));
    await t.pump();
    expect(find.text('Alpha'), findsOneWidget);
    expect(find.text('Beta'), findsNothing);

    store.livePages[''] = pageOf([
      item('c', title: 'Alpine', tags: ['Skills']),
      item('d', title: 'Delta', tags: ['MCP']),
    ]);
    await t.widget<RefreshIndicator>(find.byType(RefreshIndicator)).onRefresh();
    await t.pumpAndSettle();
    expect(find.text('Alpine'), findsOneWidget);
    expect(find.text('Alpha'), findsNothing);
    expect(find.text('Delta'), findsNothing, reason: 'active keyword still filters refreshed data');

    await t.enterText(find.byType(TextField), '');
    await t.pump(const Duration(milliseconds: 350));
    await t.pump();
    expect(find.text('Delta'), findsOneWidget);
    await t.tap(find.text('MCP').first);
    await t.pumpAndSettle();
    expect(find.text('Delta'), findsOneWidget);
    expect(find.text('Alpine'), findsNothing);
  });

  testWidgets('account page return re-syncs with a fresh list read', (t) async {
    final store = TestMarket();
    store.livePages[''] = pageOf([item('p0', title: 'P0', action: 'install')]);
    store.detailOverride = {
      ...item('p0', title: 'P0', action: 'install'),
      'author': 'syn',
      'version': '2.0.0',
      'needsLogin': true,
      'skills': <String>[],
      'servers': <String>[],
    };
    await pumpMarket(
      t,
      BunnyMarketPage(
        admin: store,
        accountPage: (_) => const Scaffold(body: Center(child: Text('账号页'))),
      ),
    );
    expect(store.listCalls, 0);
    expect(store.cachedCalls, 1, reason: 'initial recall attempted the cache before the live page');
    expect(find.text('查看'), findsOneWidget);
    await t.tap(find.text('P0'));
    await t.pumpAndSettle();
    await t.tap(find.text('前往账号登录'));
    await t.pumpAndSettle();
    expect(find.text('账号页'), findsOneWidget);

    store.installed = [installedRow('p0', enabled: true, compatibility: '切换后')];
    store.cachedPages[''] = pageOf([item('p0', title: 'P0', action: 'installed', enabled: true)]);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    await pumpUntil(t, () => store.cachedCalls >= 2 && store.listCalls >= 1);
    expect(find.text('账号页'), findsNothing);
    expect(store.cachedCalls, 2);
    expect(store.listCalls, 1);
    expect(find.text('已安装 · 已启用'), findsOneWidget);
    expect(find.text('切换后'), findsOneWidget);
    expect(store.installCalls, 0);
  });

  testWidgets('update/version change returns through fresh sync state', (t) async {
    final store = TestMarket();
    final initial = item('p0', title: 'P0', action: 'update', enabled: true, compatibility: '旧状态');
    store.livePages[''] = pageOf([initial]);
    store.cachedPages[''] = pageOf([initial]);
    store.installed = [installedRow('p0', enabled: true, compatibility: '旧状态')];
    store.detailOverride = {
      ...initial,
      'skills': <String>[],
      'servers': <String>[],
    };
    await pumpMarket(t, BunnyMarketPage(admin: store));
    expect(store.listCalls, 1);
    expect(find.text('可更新'), findsOneWidget);
    await t.tap(find.text('P0'));
    await t.pumpAndSettle();
    await t.tap(find.text('下载并查看变化'));
    await t.pumpAndSettle();
    expect(store.installCalls, 1);
    store.cachedPages[''] = pageOf([item('p0', title: 'P0', action: 'installed', enabled: false)]);
    final before = store.listCalls;
    await tapSegment(t, '发现');
    await pumpUntil(t, () => find.text('已安装 · 已停用').evaluate().isNotEmpty);
    expect(store.cachedCalls, greaterThanOrEqualTo(1));
    expect(store.listCalls, greaterThan(before));
    expect(find.text('已安装 · 已停用'), findsOneWidget);
  });

  testWidgets('1000-row discovery stays lazy and fallback skills scroll to last row', (t) async {
    final store = TestMarket();
    store.livePages[''] = pageOf([
      for (int i = 0; i < 1000; i++) item('p$i', title: 'P$i'),
    ]);
    store.installed = [
      for (int i = 0; i < 20; i++)
        installedRow(
          'cat$i',
          skills: [for (int j = 0; j < 50; j++) 'cat$i:item$j'],
        ),
    ];
    await pumpMarket(t, BunnyMarketPage(admin: store));
    expect(find.byType(Card).evaluate().length, lessThan(30));
    final list = t.widget<ListView>(find.byKey(const PageStorageKey('plugins.discover')));
    list.controller!.jumpTo(6000);
    await t.pumpAndSettle();
    expect(find.text('P0'), findsNothing);
    expect(find.byType(Card).evaluate().length, lessThan(30));

    await tapSegment(t, 'Skills');
    await pumpUntil(t, () => find.text('cat0:item0').evaluate().isNotEmpty);
    expect(find.byType(ListTile).evaluate().length, lessThan(40));
    expect(find.text('cat19:item49'), findsNothing);
    final skillPosition = t.state<ScrollableState>(find.byType(Scrollable).last).position;
    skillPosition.jumpTo(skillPosition.maxScrollExtent);
    await t.pumpAndSettle();
    expect(find.text('cat19:item49'), findsOneWidget);
    expect(store.listCalls, 1);
  });
}
