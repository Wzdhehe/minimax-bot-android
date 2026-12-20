// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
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
    await tester.pumpWidget(MaterialApp(home: MobileAccountPage(providers: nop, media: nop, asr: nop)));
    await tester.pumpAndSettle();
    expect(find.textContaining('可使用插件市场'), findsNothing);
    expect(find.text('在模型选择器中显示订阅模型'), findsNothing);
    expect(find.text('移除失效记录'), findsOneWidget);
    await tester.tap(find.text('重新登录'));
    await tester.pumpAndSettle();
    expect(ops, ['status','login']);
  });

  testWidgets(
    'Switch, explicit routing, single claim and refresh use active epoch',
    (tester) async {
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
        if (op == 'usage')
          return {
            'claimable': claimed == 0,
            'claimed': claimed > 0,
            'credits': '23',
            'weekly': '35%',
          };
        if (op == 'claim') {
          claimed++;
          return {'claimed': true};
        }
        return {
          'authenticated': true,
          'profiles': [
            for (final id in ['a', 'b'])
              {'id': id, 'name': '账号 $id', 'valid': true},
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
    },
  );
}
