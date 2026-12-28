// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: rollback review/confirm, single backup use, conflict at confirm, market upgrade review and no market rollback entry.
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import '../../../app/test/support/test_fonts.dart';
import 'mobile_backend.dart';

void main() {
  setUpAll(() async => loadTestFonts());

  testWidgets('T04 rollback shows one-backup warning, cancel writes nothing, confirm consumes backup and stays disabled', (t) async {
    t.view.physicalSize = const Size(500, 1500);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final backend = MobileBackend();
    backend.installed['plugin:demo'] = {
      'name': 'demo', 'title': 'Demo', 'description': 'desc', 'version': '2.0.0',
      'source': 'local', 'enabled': true, 'revision': 'state-rev',
      'skills': ['demo:notes', 'demo:review'], 'servers': [], 'unsupported': [],
      'scriptCount': 1, 'canRollback': true,
    };
    backend.rollbackPlan = {
      'revision': 'review-rollback',
      'previous': '2.0.0',
      'version': '1.0.0',
      'added': ['demo:notes'],
      'removed': <String>[],
      'dependencies': <String>[],
      'unsupported': <String>[],
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: backend.admin())));
    await t.pumpAndSettle();
    final restore = find.text('回退到上一版本');
    expect(restore, findsOneWidget);
    expect(find.text('已安装 · 已启用'), findsOneWidget);

    // Cancel: preview only, no rollback write, state intact.
    await t.ensureVisible(restore);
    await t.tap(restore);
    await t.pumpAndSettle();
    expect(find.text('demo · 2.0.0 → 1.0.0'), findsOneWidget);
    expect(find.textContaining('回退将替换当前版本并用掉唯一备份。插件将停用，旧授权不会恢复。'), findsOneWidget);
    expect(backend.pluginCalls.where((c) => c['op'] == 'rollback'), isEmpty);
    await t.tap(find.text('取消'));
    await t.pumpAndSettle();
    expect(find.text('回退到上一版本'), findsOneWidget);
    expect(backend.installed['plugin:demo']!['version'], '2.0.0');
    expect(backend.installed['plugin:demo']!['enabled'], true);
    expect(backend.pluginCalls.where((c) => c['op'] == 'rollback'), isEmpty);

    // Confirm: binds reviewed revision, refreshes off state, backup tile disappears.
    await t.ensureVisible(restore);
    await t.tap(restore);
    await t.pumpAndSettle();
    await t.tap(find.text('确认回退'));
    await t.pumpAndSettle();
    final writes = backend.pluginCalls.where((c) => c['op'] == 'rollback').toList();
    expect(writes, hasLength(1));
    expect(writes.single['id'], 'plugin:demo');
    expect(writes.single['expectedRevision'], 'review-rollback');
    expect(find.text('回退到上一版本'), findsNothing);
    expect(find.textContaining('demo · 1.0.0 · 本地'), findsOneWidget);
    expect(find.text('已安装 · 已停用，打开开关启用'), findsOneWidget);
    expect(t.widget<Switch>(find.byType(Switch)).value, isFalse);
    expect(backend.installed['plugin:demo']!['version'], '1.0.0');
    expect(backend.installed['plugin:demo']!['enabled'], false);
    expect(backend.validRollbackRevisions, isEmpty, reason: 'single backup revision consumed once');

    // Second use of the same backup is refused by the host.
    await expectLater(backend.admin().rollback('demo', (_) async => true), throwsA(isA<StateError>()));
    expect(backend.pluginCalls.where((c) => c['op'] == 'rollback'), hasLength(1));
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T04 rollback conflict between preview and confirm shows recovery copy and leaves installed state intact', (t) async {
    t.view.physicalSize = const Size(500, 1500);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final backend = MobileBackend();
    backend.installed['plugin:demo'] = {
      'name': 'demo', 'title': 'Demo', 'description': 'desc', 'version': '2.0.0',
      'source': 'local', 'enabled': true, 'revision': 'state-rev',
      'skills': ['demo:notes'], 'servers': [], 'unsupported': [], 'scriptCount': 0,
      'canRollback': true,
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: backend.admin())));
    await t.pumpAndSettle();
    await t.ensureVisible(find.text('回退到上一版本'));
    await t.tap(find.text('回退到上一版本'));
    await t.pumpAndSettle();
    // Simulate the backup/version changing while the confirmation dialog is open.
    backend.rollbackConflict = true;
    await t.tap(find.text('确认回退'));
    await t.pumpAndSettle();
    expect(find.textContaining('未找到同源更高版本，或插件已变更，请刷新后核对。'), findsOneWidget);
    expect(backend.installed['plugin:demo']!['version'], '2.0.0');
    expect(backend.installed['plugin:demo']!['enabled'], true);
    expect(backend.pluginCalls.where((c) => c['op'] == 'rollback'), hasLength(1));

    backend.rollbackConflict = false;
    await t.tap(find.text('刷新'));
    await t.pumpAndSettle();
    expect(find.text('回退到上一版本'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T04 market upgrade needs second confirmation, cancel does not write, confirm installs disabled', (t) async {
    t.view.physicalSize = const Size(500, 1500);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final backend = MobileBackend();
    backend.signedIn = true;
    backend.installed['plugin:marketpkg'] = {
      'name': 'marketpkg', 'title': 'MarketPkg', 'description': 'desc', 'version': '1.0.0',
      'source': 'market', 'enabled': true, 'revision': 'rev-market-1',
      'skills': ['marketpkg:read'], 'servers': [], 'unsupported': [], 'scriptCount': 0,
    };
    backend.skillHints['marketpkg'] = ['marketpkg:read'];
    backend.catalogPages = {
      '': {
        'plugins': [rawPluginMarket('marketpkg', '2.0.0', 'MarketPkg')],
        'has_more': false,
      },
    };
    backend.updatePlanTemplate = {
      'previous': '1.0.0', 'version': '2.0.0',
      'added': <String>[], 'removed': <String>[], 'dependencies': <String>[],
      'unsupported': <String>[], 'revision': 'plan-upgrade-1',
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: backend.admin(), skills: (_) => const Text('skills'))));
    await t.pumpAndSettle();
    await pumpUntil(t, () => find.text('MarketPkg').evaluate().isNotEmpty);
    expect(find.text('可更新'), findsOneWidget);
    expect(find.textContaining('下载需账号授权'), findsOneWidget);

    for (final choice in ['取消', '确认更新']) {
      await t.tap(find.text('MarketPkg'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(FilledButton, '下载并查看变化'));
      await t.pumpAndSettle();
      expect(find.text('marketpkg · 1.0.0 → 2.0.0'), findsOneWidget);
      expect(find.textContaining('更新后插件停用'), findsOneWidget);
      expect(backend.pluginCalls.where((c) => c['op'] == 'install'), isEmpty);
      await t.tap(find.text(choice));
      await t.pumpAndSettle();
      if (choice == '取消') {
        expect(backend.pluginCalls.where((c) => c['op'] == 'install'), isEmpty);
        expect(backend.installed['plugin:marketpkg']!['version'], '1.0.0');
      }
    }
    final install = backend.pluginCalls.singleWhere((c) => c['op'] == 'install');
    expect(install['kind'], 'market');
    expect(install['name'], 'marketpkg');
    expect(install['previous'], '1.0.0');
    expect(install['expectedRevision'], 'plan-upgrade-1');
    expect(backend.installed['plugin:marketpkg']!['version'], '2.0.0');
    expect(backend.installed['plugin:marketpkg']!['enabled'], false);
    await pumpUntil(t, () => find.text('已安装 · 已停用，打开开关启用').evaluate().isNotEmpty);
    expect(find.text('已安装 · 已停用，打开开关启用'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('T04 market-installed plugin exposes no rollback entry on installed page or market detail', (t) async {
    final backend = MobileBackend();
    backend.installed['plugin:marketpkg'] = {
      'name': 'marketpkg', 'title': 'MarketPkg', 'description': 'desc', 'version': '1.0.0',
      'source': 'market', 'enabled': true, 'revision': 'rev-market-1',
      'skills': ['marketpkg:read'], 'servers': [], 'unsupported': [], 'scriptCount': 0,
    };
    backend.catalogPages = {
      '': {
        'plugins': [rawPluginMarket('marketpkg', '1.0.0', 'MarketPkg')],
        'has_more': false,
      },
    };
    backend.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: backend.admin())));
    await t.pumpAndSettle();
    expect(find.text('回退到上一版本'), findsNothing);
    expect(find.textContaining('回退'), findsNothing);
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: backend.admin(), skills: (_) => const Text('skills'))));
    await t.pumpAndSettle();
    await pumpUntil(t, () => find.text('MarketPkg').evaluate().isNotEmpty);
    await t.tap(find.text('MarketPkg'));
    await t.pumpAndSettle();
    expect(find.text('管理已安装插件'), findsOneWidget);
    expect(find.textContaining('回退'), findsNothing);
    await t.pumpWidget(const SizedBox());
  });
}

Map<String, dynamic> rawPluginMarket(String name, String version, String title) => {
      'name': name,
      'version': version,
      'display_name': title,
      'author': 'syn',
      'description': 'desc',
      'capabilities': {'skill_count': 1},
    };
