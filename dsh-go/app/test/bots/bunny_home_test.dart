// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class _Client extends BunnyClient {
  final updates = <BunnyData>[];
  final state = <String, dynamic>{
    'preview': true,
    'models': [
      {'modelId': 'Flash', 'providerId': 'p', 'name': 'Local'},
    ],
    'messages': [],
    'spaces': [],
  };
  @override
  Future<void> connect() async {}
  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    if (body != null) updates.add(body);
    switch (action) {
      case 'state':
        return {...state};
      case 'model':
        state[body!['role']] = body;
        return {};
      case 'send':
        return {'id': 'run'};
      case 'progress':
        return {
          'active': {'id': 'run', 'partial': 'Streaming'},
        };
      case 'stop':
        return {};
      default:
        throw StateError(action);
    }
  }
}

void main() {
  for (final dark in [true, false]) {
    testWidgets('Bunny fits a narrow keyboard and exposes spaces, dark=$dark', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      final client = _Client();
      client.state['assistant'] = {'modelId': 'A very long name / MiniMax-M3.1-Flash', 'providerId': 'p'};
      client.state['spaces'] = [
        {'id': 's', 'name': '周末计划'},
      ];
      client.state['messages'] = [
        {'role': 'user', 'text': '你好'},
        {'role': 'assistant', 'text': '你好！'},
      ];
      await tester.pumpWidget(
        MaterialApp(
          locale: AppLocale.zhCN,
          localizationsDelegates: L10n.localizationsDelegates,
          supportedLocales: L10n.supportedLocales,
          theme: bunnyTheme(ThemeData(brightness: dark ? Brightness.dark : Brightness.light)),
          home: BunnyHome(client: client),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byTooltip(lookupL10n(AppLocale.zhCN).commonCopy), findsOneWidget);
      await tester.tap(find.byTooltip('空间'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('周末计划'));
      await tester.pumpAndSettle();
      expect(find.text('周末计划'), findsOneWidget);
      tester.view.viewInsets = const FakeViewPadding(bottom: 285);
      await tester.enterText(find.byType(TextField), '第一行\n第二行\n第三行');
      await tester.pumpAndSettle();
      expect(tester.getBottomRight(find.byTooltip('发送')).dy, lessThanOrEqualTo(283));
      expect(tester.getSize(find.text('交办')).width, greaterThan(24));
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('provider save waits for retiring runtime without starting twice', (tester) async {
    const channel = MethodChannel('minimax/bot-runtime');
    final messenger = tester.binding.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'status') return {'phase': 'stopping'};
      if (call.method == 'descriptor' && calls.length > 2) {
        return {'baseUrl': 'http://127.0.0.1:45123', 'token': '0' * 64};
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final client = BunnyClient();
    addTearDown(client.close);
    final result = client.connect();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 251));
    await result;
    expect(calls, ['start', 'descriptor', 'status', 'descriptor']);
  });

  testWidgets('one Bunny, two independent choices, work turn streams and stops', (tester) async {
    final client = _Client();
    await tester.pumpWidget(MaterialApp(home: BunnyHome(client: client)));
    await tester.pumpAndSettle();
    expect(find.text('Bunny'), findsOneWidget);
    for (final role in ['Assistant model', 'Work model']) {
      await tester.tap(find.byTooltip('Models'));
      await tester.pumpAndSettle();
      expect(find.text('Manage providers'), findsOneWidget);
      await tester.tap(find.text(role).last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Flash').last);
      await tester.pumpAndSettle();
    }
    expect(client.updates.map((item) => item['role']), ['assistant', 'task']);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    final composer = tester.widget<TextField>(find.byType(TextField));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump();
    expect(client.updates.last, {'text': 'hello', 'role': 'task', 'spaceId': null});
    expect(find.text('Streaming'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)), same(composer));
    await tester.tap(find.byTooltip('Stop'));
    await tester.pumpAndSettle();
    expect(client.updates.last, {'id': 'run'});
    expect(find.byTooltip('Send'), findsOneWidget);
  });
}
