// SPDX-License-Identifier: AGPL-3.0-only
// Independent synthetic Flutter checks for V20 UI contracts:
// no-target launch, blocked-app search/toggle/protection groups, mode switching.
import 'package:dsh_app/bunny/bunny_duplex.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('CONTROL: launch needs no selected app and asks no target', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    var opens = 0;
    final stateCalls = <String>[];
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      stateCalls.add(call.method);
      if (call.method == 'phoneState') {
        return {
          'version': '1.3.0',
          'enabled': true,
          'connected': true,
          'overlayOpen': false,
          'duplex': false,
          'permitted': <String>[],
          'blocked': <String>[],
        };
      }
      throw StateError('unexpected channel call ' + call.method);
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: BunnySkyLaunch(
          open: () async { opens++; },
          settings: (_) async { fail('settings must not open when enabled and connected'); },
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Open overlay'), findsOneWidget);
    expect(find.textContaining('Choose one app'), findsNothing);
    expect(find.textContaining('Allowed app'), findsNothing);
    expect(find.textContaining('Opening keeps the microphone off'), findsOneWidget);
    expect(find.textContaining('Blocked apps and protected screens are off limits'), findsOneWidget);
    await t.tap(find.byKey(const Key('sky.launch.open')));
    await t.pumpAndSettle();
    expect(opens, 1);
    expect(stateCalls, ['phoneState', 'phoneState']);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('CONTROL: blocked-app search, toggles and locked protection rows', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    var blocked = <String>{'qa.blocked'};
    final writes = <Map<String, dynamic>>[];
    final icons = <String>[];
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      switch (call.method) {
        case 'phoneState':
          return {
            'version': '1.3.0',
            'enabled': true,
            'connected': true,
            'overlayOpen': false,
            'permitted': <String>[],
            'blocked': blocked.toList(),
            'pointerAnimation': false,
            'pointerSpeed': 100,
          };
        case 'phoneRestrictions':
          return [
            {'package': 'qa.safe', 'name': 'Synthetic Notes', 'locked': false, 'blocked': blocked.contains('qa.safe')},
            {'package': 'qa.blocked', 'name': 'Synthetic Blocked', 'locked': false, 'blocked': blocked.contains('qa.blocked')},
            {'package': 'qa.locked', 'name': 'Synthetic Bank', 'locked': true, 'blocked': blocked.contains('qa.locked')},
          ];
        case 'phoneBlock':
          final app = call.arguments['app'] as String;
          final deny = call.arguments['blocked'] as bool;
          writes.add({'app': app, 'blocked': deny});
          if (deny) {
            blocked.add(app);
          } else {
            blocked.remove(app);
          }
          return {'blocked': blocked.toList()};
        case 'phoneIcon':
          icons.add(call.arguments['app'] as String);
          return null;
        default:
          throw StateError('unexpected channel call ' + call.method);
      }
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(
      MaterialApp(home: Scaffold(body: ListView(children: [BunnyPluginsPage(embedded: true)]))),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('phone.restrictions')));
    await t.pumpAndSettle();
    expect(find.textContaining('Blocked by you · 1'), findsOneWidget);
    expect(find.textContaining('Always blocked · 1'), findsOneWidget);
    expect(find.textContaining('Other apps · 1'), findsOneWidget);
    expect(find.byKey(const Key('phone.locked.qa.locked')), findsOneWidget);
    expect(find.byKey(const Key('phone.block.qa.locked')), findsNothing,
      reason: 'locked app must not expose a switch');

    // Search by package name and by display name.
    await t.enterText(find.byKey(const Key('phone.block.search')), 'qa.blocked');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('phone.block.qa.blocked')), findsOneWidget);
    expect(find.byKey(const Key('phone.block.qa.safe')), findsNothing);
    expect(find.byKey(const Key('phone.locked.qa.locked')), findsNothing);
    await t.enterText(find.byKey(const Key('phone.block.search')), 'Synthetic Notes');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('phone.block.qa.safe')), findsOneWidget);
    await t.enterText(find.byKey(const Key('phone.block.search')), '');
    await t.pumpAndSettle();

    // Toggle an ordinary app on: host receipt drives state.
    await t.tap(find.byKey(const Key('phone.block.qa.safe')));
    await t.pumpAndSettle();
    expect(writes, [{'app': 'qa.safe', 'blocked': true}]);
    expect(find.textContaining('Blocked by you · 2'), findsOneWidget);
    expect(find.textContaining('Other apps · 0'), findsNothing);
    expect(writes.any((w) => w['app'] == 'qa.locked'), isFalse);
    expect(icons, isNot(contains('qa.locked')),
      reason: 'locked row uses shield icon, no package icon request');
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('CONTROL: general and duplex modes mutually switch with scoped copy', (t) async {
    final ops = <String>[];
    var state = <String, dynamic>{
      'version': 'v1',
      'enabled': false,
      'hasKey': true,
      'generateAudio': true,
    };
    Future<Map> call(String op, Map args) async {
      ops.add(op);
      if (op == 'protect' || op == 'unprotect') return {};
      if (op == 'enable') {
        state = {...state, 'version': 'v2', 'enabled': true};
        return state;
      }
      if (op == 'general') {
        state = {...state, 'version': 'v3', 'enabled': false};
        return state;
      }
      return state;
    }
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyDuplexSettings(
            call: call,
            general: const Directionality(
              textDirection: TextDirection.ltr,
              child: Text('GENERAL-BODY'),
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('交互模式'), findsOneWidget);
    expect(find.text('通用模式'), findsOneWidget);
    expect(find.text('全双工模式'), findsOneWidget);
    expect(find.text('GENERAL-BODY'), findsOneWidget);
    expect(find.textContaining('赠送'), findsNothing);
    expect(find.textContaining('签到'), findsNothing);

    await t.tap(find.byKey(const Key('duplex.omni')));
    await t.pumpAndSettle();
    expect(ops, contains('enable'));
    expect(state['enabled'], true);
    expect(find.text('GENERAL-BODY'), findsNothing);
    expect(find.text('MiniCPM-o 5.5 配置'), findsOneWidget);

    await t.tap(find.byKey(const Key('duplex.general')));
    await t.pumpAndSettle();
    expect(ops, contains('general'));
    expect(state['enabled'], false);
    expect(find.text('GENERAL-BODY'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('CONTROL: failed mode switch shows retry copy and keeps current mode', (t) async {
    Future<Map> call(String op, Map args) async {
      if (op == 'enable') throw Exception('overlay_open');
      return {'version': 'v1', 'enabled': false, 'hasKey': true, 'generateAudio': false};
    }
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyDuplexSettings(
            call: call,
            general: const Directionality(
              textDirection: TextDirection.ltr,
              child: Text('GENERAL-BODY'),
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('duplex.omni')));
    await t.pumpAndSettle();
    expect(find.text('请先结束悬浮窗会话或检查配置，点按重试'), findsOneWidget);
    expect(find.text('GENERAL-BODY'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });
}
