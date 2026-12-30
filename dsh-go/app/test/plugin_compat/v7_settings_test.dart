// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_model_sheet.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';

import 'pages_test.dart' show Market;

import 'package:dsh_app/bunny/bunny_mmx.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class _MarketPair extends Market {
  @override
  Future<Map<String, dynamic>> catalog() async => {
    'plugins': [
      entry,
      {...entry, 'name': 'second', 'title': 'Another example'},
    ],
  };
}

void main() {
  for (final role in ['assistant', 'task']) {
    testWidgets('$role alias is scoped and selector returns the original ID', (t) async {
      const model = {'providerId': 'bunny-subscription', 'modelId': 'DeepSeek-Flash'};
      expect(bunnyModelName({...model, 'providerId': 'byok'}), 'DeepSeek-Flash');
      Map? result;
      await t.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () async {
                  result = await Navigator.push<Map>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => Scaffold(
                        body: BunnyModelSheet(role: role, models: const [model], selected: const {}),
                      ),
                    ),
                  );
                },
                child: Text(bunnyModelSummary(context, {role: model}, role)),
              ),
            ),
          ),
        ),
      );
      await t.tap(find.text('DeepSeek V4.1 Flash 1214'));
      await t.pumpAndSettle();
      await t.tap(find.text('DeepSeek V4.1 Flash 1214'));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('bunny.model.confirm')));
      await t.pumpAndSettle();
      expect(result, {'role': role, ...model});
    });
  }
  testWidgets('missing account grant explains authorization and disables verification', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      BunnyMmx.channel,
      (call) async => {'ready': false, 'followAccount': true, 'providers': [], 'voice': 'test'},
    );
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyMmx.channel, null));
    await t.pumpWidget(const MaterialApp(home: BunnyMmxPage()));
    await t.pumpAndSettle();
    expect(find.textContaining('Authorize MMX'), findsOneWidget);
    expect(t.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Verify authorization')).onPressed, isNull);
  });
  for (final brightness in Brightness.values) {
    testWidgets('discovery keeps 8dp gaps at large text $brightness', (t) async {
      await t.binding.setSurfaceSize(const Size(360, 1100));
      addTearDown(() => t.binding.setSurfaceSize(null));
      await t.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: MediaQuery(
            data: const MediaQueryData(size: Size(360, 1100), textScaler: TextScaler.linear(1.6)),
            child: BunnyMarketPage(admin: _MarketPair()),
          ),
        ),
      );
      await t.pumpAndSettle();
      final cards = find.byType(Card);
      expect(cards, findsNWidgets(2));
      Finder surface(int j) => find.descendant(of: cards.at(j), matching: find.byType(Material)).first;
      expect(t.getTopLeft(surface(1)).dy - t.getBottomLeft(surface(0)).dy, 8);
      expect(t.takeException(), isNull);
    });
    testWidgets('connector surfaces keep 8dp gaps at large text $brightness', (t) async {
      const bridge = MethodChannel('minimax/bot-settings');
      final messenger = t.binding.defaultBinaryMessenger;
      const device = {'granted': true, 'generation': 'test'};
      messenger.setMockMethodCallHandler(
        bridge,
        (call) async => {
          'owner': 'test',
          'clock': device,
          'location': device,
          'services': [
            for (final id in ['A', 'B']) {'id': id, 'url': 'https://example.org', 'transport': 'sse'},
          ],
        },
      );
      addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
      await t.binding.setSurfaceSize(const Size(360, 2700));
      addTearDown(() => t.binding.setSurfaceSize(null));
      await t.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: MediaQuery(
            data: const MediaQueryData(size: Size(360, 2700), textScaler: TextScaler.linear(1.6)),
            child: Scaffold(body: MobileMcpPage(admin: MobileAdmin((_, [m]) async => {'items': []}))),
          ),
        ),
      );
      await t.pumpAndSettle();
      final cards = find.byType(Card);
      expect(cards, findsNWidgets(4));
      for (final i in [0, 2]) {
        Finder surface(int j) => find.descendant(of: cards.at(j), matching: find.byType(Material)).first;
        expect(t.getTopLeft(surface(i + 1)).dy - t.getBottomLeft(surface(i)).dy, 8);
      }
      expect(t.takeException(), isNull);
    });
  }
}
