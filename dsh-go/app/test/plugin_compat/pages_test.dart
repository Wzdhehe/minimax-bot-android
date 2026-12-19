// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/plugin_compat/account_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';

import 'package:dsh_app/bunny/plugin_compat/media_source.dart';

import 'plugins_page_test.dart' as fixtures show Fake;

class Account implements BunnyAccount {
  List<String> order = [];
  @override
  Future<void> configureRouting(bool enabled, List<String> ids) async {
    order = ids;
  }

  String current = 'A';
  @override
  Future<Data> status() async => {
    'profiles': [
      for (final n in ['A', 'B']) {'id': n, 'label': n},
    ],
    'active': current,
    'authenticated': true,
    'plan': current == 'A' ? 'mplan' : 'token_plan',
  };
  @override
  Future<Data> usage() async => {
    'signedIn': true,
    'creditBalance': '0',
    'quota': {
      'fiveHour': {'usedPercent': 30},
    },
    'summary': {
      'totalTokenConsumed': '3.2M',
      'days': [
        {'date': '2026-01-01', 'totalToken': 32, 'cacheHitPercent': 45},
      ],
    },
  };
  @override
  Future<void> login([String? alias]) async {}
  @override
  Future<void> select(String id) async {
    current = id;
  }

  @override
  Future<void> logout() async {}
  @override
  Future<void> cancel() async {}
  @override
  Future<Data> checkIn() async => {};
}

class Market extends fixtures.Fake implements MarketAdmin {
  final entry = {
    'name': 'demo',
    'title': 'Example',
    'action': 'install',
    'version': '1.0.0',
    'tags': [],
  };
  @override
  Future<Data> catalog() async => {
    'plugins': [entry],
  };
  @override
  Future<Data> detail(String name) async => entry;
  @override
  Future<void> install(String name, String version) async {
    installed = true;
  }
}

void main() {
  testWidgets('market groups skills and connectors', (t) async {
    final admin = Market()..installed = true;
    await t.pumpWidget(
      MaterialApp(
        home: BunnyMarketPage(
          admin: admin,
          connectors: (_) => const Text('Connector list'),
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('Skills'));
    await t.pumpAndSettle();
    expect(find.text('demo:check'), findsOneWidget);
    await t.tap(find.text('连接器'));
    await t.pumpAndSettle();
    expect(find.text('Connector list'), findsOneWidget);
  });
  testWidgets('shared media selector offers sign-in or key', (t) async {
    String? next;
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MediaSourceSelector(
            source: 'account',
            change: (s) => next = s,
            editKey: () {},
            login: () {},
            reasons: const {'mmx': 'LOGIN_REQUIRED', 'asr': 'LOGIN_REQUIRED'},
          ),
        ),
      ),
    );
    expect(find.text('请先登录'), findsNWidgets(2));
    await t.tap(find.text('自定义 Key'));
    expect(next, 'custom');
  });

  testWidgets('routing starts off and requires a selected backup', (t) async {
    final a = Account();
    await t.pumpWidget(
      MaterialApp(
        home: ModelSourcesPage(
          account: a,
          customProviders: (_) => const SizedBox(),
          subscriptionModels: (_) => const SizedBox(),
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('账号自动切换'));
    await t.pumpAndSettle();
    expect(
      t.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
      isFalse,
    );
    await t.tap(find.byType(Switch));
    await t.pumpAndSettle();
    await t.tap(find.byType(Checkbox));
    await t.pumpAndSettle();
    expect(t.widget<FilledButton>(find.byType(FilledButton)).onPressed, isNull);
    await t.tap(find.byType(Checkbox));
    await t.pumpAndSettle();
    await t.tap(find.text('保存'));
    await t.pumpAndSettle();
    expect(a.order, ['A', 'B']);
  });

  testWidgets('account switch updates plan and usage preserves zero', (
    t,
  ) async {
    final account = Account();
    await t.pumpWidget(
      MaterialApp(
        home: ModelSourcesPage(
          account: account,
          customProviders: (_) => const SizedBox(),
          subscriptionModels: (_) => const SizedBox(),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('M Plan'), findsOneWidget);
    await t.tap(find.text('B'));
    await t.pumpAndSettle();
    expect(find.text('Token Plan'), findsOneWidget);
    await t.tap(find.text('余额与用量'));
    await t.pumpAndSettle();
    expect(find.text('0'), findsOneWidget);
    expect(find.text('已用 30%'), findsOneWidget);
    expect(find.text('3.2M'), findsOneWidget);
  });
  testWidgets('market requires detail confirmation before installing', (
    t,
  ) async {
    final m = Market();
    await t.pumpWidget(MaterialApp(home: BunnyMarketPage(admin: m)));
    await t.pumpAndSettle();
    await t.tap(find.text('Example'));
    await t.pumpAndSettle();
    expect(m.installed, isFalse);
    await t.tap(find.text('安装'));
    await t.pumpAndSettle();
    expect(m.installed, isTrue);
  });
}
