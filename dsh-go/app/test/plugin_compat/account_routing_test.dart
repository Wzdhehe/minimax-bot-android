// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const bridge = MethodChannel('minimax/bot-settings');
  const list = {'epoch': 'v', 'authenticated': true, 'profiles': []};
  const grant = {'epoch': 'v', 'pending': true, 'userCode': 'TEST'};
  testWidgets('back during login, double tap and late response restore list', (tester) async {
    final request = Completer<Map>();
    final messenger = tester.binding.defaultBinaryMessenger;
    var begins = 0;
    String? owner;
    final cancelled = <String>[];
    messenger.setMockMethodCallHandler(bridge, (call) async {
      final args = call.arguments as Map;
      if (args['op'] == 'login') {
        owner = args['owner'];
        begins++;
        return request.future;
      }
      if (args['op'] == 'cancel') cancelled.add(args['owner']);
      return list;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
    await tester.pumpWidget(const MaterialApp(home: MobileAccountPage()));
    await tester.pumpAndSettle();
    final add = find.text('Add MiniMax account');
    await tester.tap(add);
    await tester.tap(add);
    await tester.pumpAndSettle();
    expect(begins, 1);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(add, findsOneWidget);
    request.complete(grant);
    await tester.pumpAndSettle();
    expect(cancelled, [owner, owner]);
    expect(find.text('TEST'), findsNothing);
    expect(add, findsOneWidget);
  });
  for (final code in ['access_denied', 'expired_token', 'offline']) {
    testWidgets('background preserves MMX flow, $code stops polling', (tester) async {
      final messenger = tester.binding.defaultBinaryMessenger;
      var polls = 0;
      messenger.setMockMethodCallHandler(bridge, (call) async {
        final op = call.arguments['op'];
        if (op == 'link') return {...grant, 'linking': true};
        if (op == 'poll') {
          polls++;
          throw PlatformException(code: code);
        }
        return list;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
      await tester.pumpWidget(const MaterialApp(home: MobileAccountPage()));
      await tester.pumpAndSettle();
      final link = find.text('Authorize MMX and transcription');
      await tester.ensureVisible(link);
      await tester.tap(link);
      await tester.pumpAndSettle();
      for (final phase in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        tester.binding.handleAppLifecycleStateChanged(phase);
      }
      await tester.pump(const Duration(seconds: 5));
      expect(polls, 0);
      for (final phase in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        tester.binding.handleAppLifecycleStateChanged(phase);
      }
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 6));
      expect(polls, 1);
      expect(find.text('TEST'), findsNothing);
      expect(link, findsOneWidget);
    });
  }

  testWidgets('Leaving add account discards only the pending grant', (tester) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = tester.binding.defaultBinaryMessenger;
    bool pending = false;
    var cancels = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      final args = call.arguments as Map;
      switch (args['op']) {
        case 'login':
          pending = true;
        case 'cancel':
          expect(args['epoch'], 'version');
          expect(args['userCode'], 'fake');
          cancels++;
          pending = false;
        case 'status':
          expect(args.containsKey('returnToList'), isFalse);
        default:
          fail('unexpected operation');
      }
      if (pending && args['op'] != 'status') return {'pending': true, 'epoch': 'version', 'userCode': 'fake'};
      return {
        'authenticated': true,
        'epoch': 'version',
        'active': 'a',
        'profiles': [
          {'id': 'a', 'name': '小兔', 'localName': '账号 1', 'valid': true},
          {'id': 'b', 'name': '小兔', 'localName': '账号 2', 'valid': true, 'duplicate': true},
        ],
        'canAuto': false,
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> nop() async {}
    Future<void> enter() async {
      await tester.pumpWidget(
        MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: const [Locale('zh')],
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          home: MobileAccountPage(providers: nop, media: nop, asr: nop),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('小兔 · 账号 1'), findsOneWidget);
      expect(find.textContaining('同一账号'), findsOneWidget);
    }

    await enter();
    await tester.tap(find.text('添加 MiniMax 账号'));
    await tester.pumpAndSettle();
    expect(find.text('fake'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    expect(cancels, 1);
    pending = true; // Native request outlived a previous page.
    await enter();
    expect(find.text('fake'), findsNothing);
    expect(pending, isTrue);
  });

  testWidgets('invalid login hides subscription and offers immediate reauthentication', (tester) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = tester.binding.defaultBinaryMessenger;
    final ops = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final op = call.arguments['op'] as String;
      ops.add(op);
      if (op == 'login') expect(call.arguments['epoch'], 'fresh');
      return {'authenticated': false, 'active': 'expired', 'epoch': 'fresh', 'models': false};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> nop() async {}
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        supportedLocales: const [Locale('zh')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: MobileAccountPage(providers: nop, media: nop, asr: nop),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('可使用插件市场'), findsNothing);
    expect(find.text('在模型选择器中显示订阅模型'), findsNothing);
    expect(find.text('移除失效记录'), findsOneWidget);
    await tester.tap(find.text('重新登录'));
    await tester.pumpAndSettle();
    expect(ops, ['status', 'login']);
  });

  testWidgets('Switch, explicit routing, single claim and refresh use active epoch', (tester) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = tester.binding.defaultBinaryMessenger;
    var active = 'a', epoch = 'first';
    var claimed = 0;
    var auto = false;
    final ops = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      final args = call.arguments as Map;
      final op = args['op'];
      ops.add(op);
      if (op != 'status') expect(args['epoch'], epoch);
      if (op == 'switch') {
        active = args['id'];
        epoch = 'second';
      }
      if (op == 'auto') auto = args['enabled'];
      if (op == 'usage') return {'claimable': claimed == 0, 'claimed': claimed > 0, 'credits': '23', 'weekly': '35%'};
      if (op == 'claim') {
        claimed++;
        return {'claimed': true};
      }
      return {
        'authenticated': true,
        'profiles': [
          for (final id in ['a', 'b']) {'id': id, 'name': '账号 $id', 'valid': true},
        ],
        'active': active,
        'epoch': epoch,
        'auto': auto,
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    Future<void> nop() async {}
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        supportedLocales: const [Locale('zh')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: MobileAccountPage(providers: nop, media: nop, asr: nop),
      ),
    );
    await tester.pumpAndSettle();
    Future<void> tap(String title) async {
      final item = find.text(title);
      await tester.ensureVisible(item);
      await tester.pumpAndSettle();
      await tester.tap(item);
      await tester.pumpAndSettle();
    }

    await tap('账号 b');
    expect(active, 'b');
    await tap('额度不足时自动切换');
    expect(auto, isTrue);
    await tap('余额、用量与签到');
    expect(find.text('23'), findsOneWidget);
    await tap('签到');
    expect(find.text('今日已签到'), findsOneWidget);
    expect(claimed, 1);
    expect(ops, ['status', 'switch', 'auto', 'usage', 'claim', 'usage']);
  });
}
