// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:dsh_app/bunny/bunny_task_controls.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('ordinary Phone Use requires matching active app and excludes sensitive or visual plans', () {
    const state={'app':'demo.app','enabled':true,'connected':true,'version':'1','busy':false};
    String plan(String steps) => 'Phone Use · demo.app · act\n$steps\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？';
    final valid=plan('1. 点击「搜索」\n2. 滚动「down」');
    expect(BunnyPhone.ordinary(valid,state),isTrue);
    for (final step in ['1. 向下查找（最多滚动3次）「搜索」','1. 长按「搜索」','1. 滚动「left」','1. 滚动「right」']) {
      expect(BunnyPhone.ordinary(plan(step),state),isFalse);
    }
    for(final key in state.keys) {
      expect(BunnyPhone.ordinary(valid,{...state,key:null}),isFalse);
    }
    for(final step in ['1. 点击「登录」','1. 点击「支付」','1. 填入「密码」 ←「abc」','1. 点击「搜索」\n本次可将所选应用窗口截图发送给 p / m，不再逐张询问。']) {
      expect(BunnyPhone.ordinary(plan(step),state),isFalse);
    }
  });
  testWidgets('settings switch shares consent and blocked targets stay unselected', (tester) async {
    final state = <String, dynamic>{'blocked': <String>[]};
    final messenger = tester.binding.defaultBinaryMessenger;
    final log = <String>[];
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      log.add(call.method);
      switch (call.method) {
        case 'phoneInstall':
          state['version'] = '1.2.0';
        case 'phoneEnable':
          state['enabled'] = call.arguments['on'];
        case 'phoneRestrictions':
          return [
            {'package': 'org.bank.app', 'name': 'Bank', 'locked': true},
            {'package': 'org.demo.maps', 'name': 'Maps', 'blocked': (state['blocked'] as List).isNotEmpty},
          ];
        case 'phoneBlock':
          expect(call.arguments['app'], 'org.demo.maps');
          final deny = call.arguments['blocked'] as bool;
          state['blocked'] = [if (deny) 'org.demo.maps'];
          if (deny) state.remove('app');
      }
      return state;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: ListView(children: const [BunnyPluginsPage(embedded: true)])),
      ),
    );
    await tester.pumpAndSettle();
    Future<void> tap(String key) async {
      final target = find.byKey(Key(key));
      await tester.ensureVisible(target);
      await tester.tap(target);
      await tester.pumpAndSettle();
    }

    await tap('bunny.preferences.phone');
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(log, ['phoneState']);
    await tap('bunny.preferences.phone');
    await tester.tap(find.text('Install and enable'));
    await tester.pumpAndSettle();
    expect(state['enabled'], isTrue);
    state['app'] = 'org.demo.maps';
    await tap('phone.restrictions');
    await tap('phone.locked.org.bank.app');
    expect(log, isNot(contains('phoneBlock')));
    await tester.enterText(find.byKey(const Key('phone.block.search')), 'maps');
    await tester.pumpAndSettle();
    expect(find.text('Bank'), findsNothing);
    await tap('phone.block.org.demo.maps');
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.textContaining('1 manually blocked'), findsOneWidget);
    expect(find.text('Choose one app'), findsOneWidget);
    await tap('phone.restrictions');
    await tap('phone.block.org.demo.maps');
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.textContaining('0 manually blocked'), findsOneWidget);
    expect(find.text('Choose one app'), findsOneWidget);
    await tap('bunny.preferences.phone');
    expect(state['enabled'], isFalse);
  });

  testWidgets('ordinary observation uses a single native grant in foreground', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final messenger=tester.binding.defaultBinaryMessenger;
    final log=<String>[];
    messenger.setMockMethodCallHandler(BunnyPhone.channel,(call) async {
      log.add(call.method);
      if(call.method=='phoneState')return {'app':'demo.app','enabled':true,'connected':true,'version':'1','busy':false};
      return true;
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(BunnyPhone.channel,null));
    final req=BunnyTaskRequest.fromMap({
      'requestId':'perm_abcdefgh','kind':'permission','status':'pending',
      'question':'Phone Use · demo.app · observe\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？',
      'permission':{'action':'phone_flow','risk':'high','expiresAt':DateTime.now().millisecondsSinceEpoch+60000},
    },sessionId:'s');
    final prompts=BunnyPhonePrompts();
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Builder(builder:(c){
      prompts.offer(c,req,'Observe',()=>req,(id,d)async{log.add(d);});
      return const SizedBox();
    }))));
    await tester.pumpAndSettle();
    expect(log,['phoneState','phoneApprove','allow']);
    expect(find.byType(AlertDialog),findsNothing);
  });
  testWidgets('phone prompt requires explicit one-time consent, ignores stale, dismissed and repeated requests', (
    tester,
  ) async {
    final prompts = BunnyPhonePrompts();
    final messenger = tester.binding.defaultBinaryMessenger;
    final log = <String>[];
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      log.add('${call.method} ${call.arguments['id']}');
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    BunnyTaskRequest? current;
    Future<void> offer(int n) async {
      final request = BunnyTaskRequest.fromMap({
        'requestId': 'perm_abcdefgh$n',
        'kind': 'permission',
        'status': 'pending',
        'question': 'Phone Use · org.demo.maps · observe',
        'permission': {'action': 'phone_flow', 'risk': 'high'},
      }, sessionId: 's');
      current = request;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (c) {
                prompts.offer(c, request, 'Map task', () => current, (id, value) async {
                  log.add('$value $id');
                });
                return const SizedBox();
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    await offer(1);
    expect(find.text('Allow once'), findsOneWidget);
    expect(log, isEmpty);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    await offer(1);
    expect(find.text('Allow once'), findsNothing);
    expect(log, isEmpty);
    await offer(2);
    await tester.tap(find.text('Deny'));
    await tester.pumpAndSettle();
    expect(log, ['deny perm_abcdefgh2']);
    await offer(3);
    await tester.tap(find.text('Allow once'));
    await tester.pumpAndSettle();
    expect(log, ['deny perm_abcdefgh2', 'phoneApprove perm_abcdefgh3', 'allow perm_abcdefgh3']);
    await offer(4);
    current = null;
    await tester.tap(find.text('Allow once'));
    await tester.pumpAndSettle();
    expect(log.length, 3);
  });

  testWidgets('failed or stale decisions revoke only the pending grant', (tester) async {
    final messenger = tester.binding.defaultBinaryMessenger;
    final calls = <String>[];
    var valid = true;
    const id = 'perm_pending1';
    const question = 'Phone Use · demo.app · observe';
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      expect(call.arguments, {'id': id, 'question': question});
      calls.add(call.method);
      if (calls.length == 3) valid = false;
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await tester.pumpWidget(const MaterialApp(home: Scaffold()));
    final context = tester.element(find.byType(Scaffold));
    var attempts = 0;
    Future<void> decide() => BunnyPhone.submitOnce(context, id, question, () => valid, () async {
      attempts++;
      throw StateError('lost response');
    });
    await expectLater(decide(), throwsStateError);
    await expectLater(decide(), throwsStateError);
    expect(attempts, 1);
    expect(calls, ['phoneApprove', 'phoneRevoke', 'phoneApprove', 'phoneRevoke']);
  });

  for (final compact in [true, false]) {
    testWidgets('explicit Phone Use grant in task card, compact=$compact', (tester) async {
      const question = 'Phone Use · demo.app · act\n1. 点击「Search」';
      const id = 'perm_test12345';
      var approved = false;
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
        expect(call.method, 'phoneApprove');
        expect(call.arguments, {'id': id, 'question': question});
        if (!approved) throw PlatformException(code: 'phone_busy');
        return approved;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
      final decisions = <String>[];
      final request = BunnyTaskRequest.fromMap({
        'requestId': id,
        'kind': 'permission',
        'status': 'pending',
        'steps': [
          {
            'question': question,
            'options': [
              {'label': 'allow'},
              {'label': 'deny'},
            ],
          },
        ],
        'permission': {'action': 'phone_flow', 'risk': 'high'},
      }, sessionId: 's');
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: BunnyTaskRequestCard(
              request: request,
              compact: compact,
              pending: true,
              interactive: true,
              onAnswer: (_) async {},
              onPermission: (value) async {
                decisions.add(value);
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final button = find.byKey(const Key('bunny.task.request.allow.$id'));
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(decisions, isEmpty);
      expect(find.textContaining('busy in another session'), findsOneWidget);
      approved = true;
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(decisions, ['allow']);
    });
  }
  testWidgets('Phone Use is separately installed, enabled, scoped and removed', (tester) async {
    final state = <String, dynamic>{};
    final log = <String>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      log.add(call.method);
      switch (call.method) {
        case 'phoneInstall':
          state['version'] = '1.2.0';
        case 'phoneEnable':
          state['enabled'] = call.arguments['on'];
        case 'phoneApps':
          return [
            {'name': 'Demo', 'package': 'com.example.demo'},
          ];
        case 'phoneSelect':
          state['app'] = call.arguments['app'];
        case 'phoneAccess':
          state['connected'] = true;
        case 'phoneUninstall':
          state.clear();
      }
      return state;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await tester.pumpWidget(const MaterialApp(home: BunnyPluginsPage()));
    await tester.pumpAndSettle();
    Future<void> tap(Finder target) async {
      await tester.ensureVisible(target);
      await tester.tap(target);
      await tester.pumpAndSettle();
    }

    await tap(find.text('Install plugin'));
    expect(log, ['phoneState', 'phoneInstall']);
    const toggle = Key('phone.switch');
    await tap(find.byKey(toggle));
    await tap(find.text('Cancel'));
    expect(log, isNot(contains('phoneEnable')));
    await tap(find.byKey(toggle));
    await tap(find.text('Enable'));
    await tap(find.text('Allowed app'));
    await tap(find.text('Demo'));
    expect(find.text('com.example.demo'), findsOneWidget);
    await tap(find.text('Accessibility service'));
    expect(find.text('Ready for chat and tasks'), findsOneWidget);
    await tap(find.byKey(toggle));
    expect(find.text('Disabled'), findsOneWidget);
    await tap(find.text('Uninstall plugin'));
    await tap(find.text('Uninstall'));
    expect(find.text('Install plugin'), findsOneWidget);
    expect(log, isNot(contains('phoneApprove')));
  });
}
