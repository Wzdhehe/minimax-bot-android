// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/market_compatibility.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';

class Fake implements MarketAdmin, PagedMarket {
  bool offline = false, many = false;
  final calls = <String>[];
  @override
  Future<PluginInfo> page(String cursor, {bool cached = false}) async {
    if (!cached) calls.add(cursor);
    if (offline && !cached) throw StateError('offline');
    final title = cached
        ? 'Cached'
        : cursor.isEmpty
        ? 'First'
        : 'Next';
    return {
      'plugins': [
        if (many && cursor.isEmpty)
          for (int i = 0; i < 20; i++) {'name': 'item$i', 'title': 'item$i', 'tags': [], 'action': 'install'},
        {'name': title, 'title': title, 'tags': [], 'action': 'install'},
      ],
      'next': cursor.isEmpty ? 'second' : '',
    };
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  test('runtime capabilities distinguish mixed, unsupported, authorization and setup', () {
    const local = MarketCompatibility(remote: false, signedIn: false, ubuntu: false);
    expect(local.describe(['MCP'])['supported'], false);
    expect(local.describe(['Skills', 'App'])['compatibility'], contains('部分兼容'));
    expect(local.describe(['Skills'], needsDownload: true)['compatibility'], contains('登录'));
    expect(local.describe(['Skills'], scripts: true)['compatibility'], contains('Ubuntu'));
    const remote = MarketCompatibility(remote: true, signedIn: true);
    expect(remote.describe(['MCP'])['compatibility'], contains('配置 MCP'));
  });
  testWidgets('first page only, debounced search continues to next page', (tester) async {
    final admin = Fake();
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(splashFactory: NoSplash.splashFactory),
        home: BunnyMarketPage(admin: admin),
      ),
    );
    await tester.pumpAndSettle();
    expect(admin.calls, ['']);
    expect(find.text('First'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Ne');
    await tester.pump(const Duration(milliseconds: 150));
    await tester.enterText(find.byType(TextField), 'Next');
    await tester.pump(const Duration(milliseconds: 200));
    expect(admin.calls, ['']);
    await tester.pump(const Duration(milliseconds: 110));
    await tester.pumpAndSettle();
    expect(admin.calls, ['', 'second']);
    expect(find.text('First'), findsNothing);
    expect(find.text('Next'), findsNWidgets(2));
  });
  testWidgets('offline first page stays visible and uses cached next page', (tester) async {
    final admin = Fake()..offline = true;
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(splashFactory: NoSplash.splashFactory),
        home: BunnyMarketPage(admin: admin),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Cached'), findsOneWidget);
    await tester.tap(find.text('加载更多'));
    await tester.pumpAndSettle();
    expect(find.text('Cached'), findsOneWidget);
    expect(find.text('加载更多'), findsNothing);
  });
  testWidgets('scroll loads a page once and stops at the terminal cursor', (tester) async {
    final admin = Fake()..many = true;
    await tester.pumpWidget(MaterialApp(home: BunnyMarketPage(admin: admin)));
    await tester.pumpAndSettle();
    expect(admin.calls, ['']);
    await tester.drag(find.byType(ListView), const Offset(0, -1900));
    await tester.pumpAndSettle();
    expect(admin.calls, ['', 'second']);
    await tester.drag(find.byType(ListView), const Offset(0, -400));
    await tester.pumpAndSettle();
    expect(admin.calls, ['', 'second']);
  });
}
