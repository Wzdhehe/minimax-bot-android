// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../bots/bunny_test_support.dart';

void main() {
  for (final settings in [false, if (const bool.fromEnvironment('V10_WIRING')) true]) {
    testWidgets('Android Preview opens four plugin tabs via ${settings ? "preferences" : "sidebar"}', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(420, 870);
      addTearDown(t.view.reset);
      final client = FakeBunnyClient()
        ..handler = (a, b) async =>
            a == 'plugins' ? {'__handled__': true, 'broken': [], 'items': <Map<String, dynamic>>[]} : {};
      const channel = MethodChannel('minimax/bot-settings');
      int reads = 0;
      final messenger = t.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'bunnyMcp') return {'owner': 'test', 'services': []};
        if (call.arguments is Map && call.arguments['op'] == 'catalog') {
          reads++;
          return '{"plugins":[]}';
        }
        return {'authenticated': false};
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
      await t.pumpAndSettle();
      if (settings) {
        await t.tap(find.byKey(const Key('bunny.preferences')).last);
        await t.pumpAndSettle();
        final target = find.byKey(const Key('bunny.models.pluginMarket'));
        await t.scrollUntilVisible(target, 300, scrollable: find.byType(Scrollable).last);
        await t.pumpAndSettle();
        await t.tap(target);
      } else {
        t.state<ScaffoldState>(find.byType(Scaffold).first).openDrawer();
        await t.pumpAndSettle();
        await t.tap(find.byKey(const Key('bunny.drawer.plugins')));
      }
      await t.pumpAndSettle();
      expect(find.byType(BunnyMarketPage), findsOneWidget);
      for (final e in {'Skills': '导入 SKILL.md', '连接器': '远程 MCP', '已安装': '安装本地 ZIP', '发现': '全部'}.entries) {
        await t.tap(find.text(e.key));
        await t.pumpAndSettle();
        expect(find.text(e.value), findsOneWidget);
      }
      expect(reads, 1);
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(find.byType(BunnyMarketPage), findsNothing);
      await t.pumpWidget(const SizedBox());
    });
  }
}
