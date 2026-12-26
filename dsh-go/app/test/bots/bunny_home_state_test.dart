// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_chat_recovery.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

Map<String, dynamic> _permissionMessage(int now, {String status = 'pending', int? skippedAt}) {
  final ask = <String, dynamic>{
    'steps': [
      {
        'question': 'Bunny 请求移动文件。是否允许？',
        'multiple': false,
        'options': [
          {'label': 'allow', 'description': ''},
          {'label': 'deny', 'description': ''},
        ],
      },
    ],
    'createdAt': now,
    'expiresAt': now + 60000,
    'status': status,
    'permission': {
      'schemaVersion': 1,
      'requestId': 'perm_test-0001',
      'action': 'move_deliverable',
      'params': {'id': 'f1', 'folder': 'Trash'},
      'risk': 'high',
      'digest': List.filled(64, 'a').join(),
      'targetVersion': null,
      'createdAt': now,
      'expiresAt': now + 60000,
      'source': {'kind': 'main', 'sessionId': 's1'},
    },
  };
  if (skippedAt != null) ask['skippedAt'] = skippedAt;
  return {
    'id': 'p1',
    'role': 'assistant',
    'text': 'Bunny 请求移动文件。是否允许？',
    'ask': ask,
  };
}

void main() {
  test('D recovery copy separates failure classes without reflecting response bodies', () {
    for (final pair in {
      'provider_rate_limit':'限流', 'provider_quota':'额度', 'provider_network':'网络中断',
      'provider_timeout':'超时', 'context_window_too_small':'上下文', 'tool_failed':'工具',
      'bunny_model_failed':'模型异常', 'broker_cancelled':'取消', 'sk_secret':'回复失败',
    }.entries) {
      final info = chatRecovery({'failure':pair.key,'recovery':'reconcile'},(zh,en)=>zh);
      expect(info.message,contains(pair.value));
      expect(info.message,isNot(contains('secret')));
      expect(info.retry,isFalse);
    }
    expect(chatRecovery({'turn':'unknown'},(zh,en)=>zh).retry,isFalse);
  });

  testWidgets('D response lost after POST offers only state reconciliation', (tester) async {
    final c=FakeBunnyClient()..failSend='lost response /private';
    await tester.pumpWidget(bunnyApp(BunnyHome(client:c,settings:await memorySettings())));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '创建项目');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.retry.local-1')),findsNothing);
    expect(find.textContaining('/private'),findsNothing);
    c.state['messages']=[
      {'id':'u1','role':'user','text':'创建项目','turn':'completed'},
      {'id':'a1','role':'assistant','text':'项目已创建'},
    ];
    await tester.tap(find.byKey(const Key('bunny.check.local-1')));
    await tester.pumpAndSettle();
    expect(c.sentBodies.length,1);
    expect(find.text('项目已创建'),findsOneWidget);
  });


  testWidgets('D failed after action reconciles without replay or raw error', (tester) async {
    final client=FakeBunnyClient();
    client.state['messages']=[
      {'id':'u1','role':'user','text':'创建项目','turn':'failed','failure':'provider_rate_limit',
        'recovery':'reconcile','detail':'/private/secret'},
      {'id':'p1','role':'assistant','text':'已登记项目'},
    ];
    await tester.pumpWidget(bunnyApp(BunnyHome(client:client,settings:await memorySettings())));
    await tester.pumpAndSettle();
    expect(find.textContaining('限流'),findsOneWidget);
    expect(find.textContaining('secret'),findsNothing);
    expect(find.byKey(const Key('bunny.retry.u1')),findsNothing);
    await tester.tap(find.byKey(const Key('bunny.check.u1')));
    await tester.pumpAndSettle();
    expect(client.sentBodies,isEmpty);
    expect(find.text('已登记项目'),findsOneWidget);
  });

  for (final fail in [false, true]) {
    testWidgets('browser chain: typed handback reaches main send, failure=$fail', (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final client = FakeBunnyClient();
      if (fail) client.failSend = 'offline';
      final native = <String>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        native.add(call.method);
        return true;
      });
      BunnyBrowser.state.value = {'task':BunnyBrowser.mainOwner,'host':'example.org',
        'interactive':true,'manual':true,'phase':'ready'};
      addTearDown(() {
        messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
        BunnyBrowser.state.value = null;
      });
      await tester.pumpWidget(bunnyApp(BunnyHome(client:client,settings:await memorySettings())));
      await tester.pumpAndSettle();
      expect(find.byType(BunnyBrowserCard), findsOneWidget);
      await tester.enterText(find.byKey(const Key('bunny.draft')), '继续浏览');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      expect(client.sentBodies.single['text'],contains('browser inspect'));
      expect(native.where((m)=>m.startsWith('browser')), ['browserReturn',if (fail) 'browserTake']);
      expect(client.calls.where((c)=>c.$1.startsWith('task/append')),isEmpty);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }
  testWidgets('browser chain: main send failure revokes native permission', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final client = FakeBunnyClient()..failSend='offline';
    final row=_permissionMessage(DateTime.now().millisecondsSinceEpoch);
    row['ask']['permission']['action']='browser';
    row['ask']['permission']['requestId']='perm_browser-0004';
    row['ask']['steps'][0]['question']='Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
    client.state['messages']=[row];
    final native=<String>[];
    final messenger=tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel,(call) async {
      native.add(call.method);
      if (call.method=='browserSettings') return {'enabled':true,'publicAuto':true};
      return true;
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(BunnyBrowser.channel,null));
    await tester.pumpWidget(bunnyApp(BunnyHome(client:client,settings:await memorySettings())));
    for (int i=0;i<10;i++) { await tester.pump(const Duration(milliseconds:100)); }
    expect(client.sentBodies.single['permission']['requestId'],'perm_browser-0004');
    expect(native,containsAllInOrder(['browserApprove','browserRevoke']));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final kind in ['answer', 'ask', 'permission']) {
    testWidgets('new user and $kind rows animate, initial history stays still', (tester) async {
      final client = FakeBunnyClient();
      final history = {'id': 'old', 'role': 'assistant', 'text': 'Earlier message'};
      client.state['messages'] = [history];
      final settings = await memorySettings();
      Finder animation(String id) => find.descendant(
        of: find.byKey(ValueKey('bunny.arrival.$id')),
        matching: find.byType(TweenAnimationBuilder<double>),
      );
      await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
      await tester.pumpAndSettle();
      expect(animation('old'), findsNothing);
      await tester.enterText(find.byKey(const Key('bunny.draft')), 'please help');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      expect(animation('local-1'), findsWidgets);
      final reply = _permissionMessage(DateTime.now().millisecondsSinceEpoch);
      if (kind == 'answer') reply.remove('ask');
      if (kind == 'ask') (reply['ask'] as Map).remove('permission');
      client.state['messages'] = [history, {'id': 'u1', 'role': 'user', 'text': 'please help'}, reply];
      client.state['terminal'] = 'completed';
      await tester.pump(const Duration(milliseconds: 360));
      await tester.pump();
      expect(animation('p1'), findsWidgets);
      expect(animation('u1'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('approval remains tappable above long history and later reports', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      for (int i = 0; i < 35; i++) {'id':'history-$i','role':'assistant','text':'History $i'},
      _permissionMessage(DateTime.now().millisecondsSinceEpoch),
      {'id':'report','role':'assistant','text':'Long report\n' * 60},
    ];
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pumpAndSettle();
    final allow = find.byKey(const Key('bunny.ask.option.p1.0.allow'));
    expect(allow.hitTestable(), findsOneWidget);
    expect(tester.getCenter(allow).dy, greaterThan(kToolbarHeight));
    await tester.tap(allow);
    await tester.pump();
    expect(find.byKey(const Key('bunny.ask.submit.p1')).hitTestable(), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('history pagination loads older messages above the current page', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u2', 'role': 'user', 'text': '新问题', 'read': true},
      {'id': 'a2', 'role': 'assistant', 'text': '新回答'},
    ];
    client.state['nextCursor'] = 'cursor-1';
    client.older = [
      {'id': 'u1', 'role': 'user', 'text': '旧问题', 'read': true},
      {'id': 'a1', 'role': 'assistant', 'text': '旧回答'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.loadOlder')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.loadOlder')));
    await tester.pumpAndSettle();
    expect(client.calls.where((c) => c.$1 == 'history').single.$2, {'before': 'cursor-1'});
    expect(find.text('旧回答'), findsOneWidget);
    expect(find.text('新回答'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('旧回答')).dy,
      lessThan(tester.getTopLeft(find.text('新回答')).dy),
    );
    expect(find.byKey(const Key('bunny.loadOlder')), findsNothing);
  });

  testWidgets('older attachment supports setting and clearing a reaction and editing its saved caption', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'new', 'role': 'assistant', 'text': '最新回复'},
    ];
    client.state['nextCursor'] = 'before';
    client.older = [
      {'id': 'old', 'role': 'user', 'text': '附件', 'file': 'notes.txt', 'read': true},
    ];
    client.handler = (action, body) async => action == 'recall' ? {'__handled__': true, 'ok': true} : {};
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.loadOlder')));
    await tester.pumpAndSettle();
    final bubble = find.byKey(const Key('bunny.bubble.old'));
    Future<void> choose(String label) async {
      await tester.ensureVisible(bubble);
      await tester.longPress(bubble);
      await tester.pumpAndSettle();
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
    }
    await choose('👍');
    expect(find.descendant(of: bubble, matching: find.text('👍')), findsOneWidget);
    await choose('👍');
    expect(find.text('👍'), findsNothing);
    await choose('附件搜索描述');
    final field = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    await tester.enterText(field, '  会议记录  ');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.descendant(of: bubble, matching: find.text('会议记录')), findsOneWidget);
    await choose('附件搜索描述');
    expect(tester.widget<TextFormField>(field).initialValue, '会议记录');
    await tester.enterText(field, '');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.text('会议记录'), findsNothing);
    final edits = client.calls.where((c) => c.$1 == 'recall').map((c) => c.$2!);
    expect(edits.map((e) => e['value']), ['👍', '', '会议记录', '']);
    expect(edits.every((e) => e['id'] == 'old'), isTrue);
  });

  testWidgets('failed turn shows error and retries the previous message', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '失败问题', 'read': true, 'turn': 'failed'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.text('回复失败'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.retry.u1')));
    await tester.pump();
    expect(client.sentBodies.last, {'text': '失败问题'});
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '失败问题', 'read': true, 'turn': 'completed'},
      {'id': 'a1', 'role': 'assistant', 'text': '重试成功'},
    ];
    client.state['terminal'] = 'completed';
    await tester.pump(const Duration(milliseconds: 360));
    await tester.pump();
    expect(find.text('重试成功'), findsOneWidget);
    expect(find.text('回复失败'), findsNothing);
  });

  testWidgets('send error keeps the optimistic bubble, restores draft and shows a localized message', (tester) async {
    final client = FakeBunnyClient();
    client.failSend = 'offline';
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '会失败');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(find.text('发送失败'), findsOneWidget);
    expect(find.text('发送失败，已保留输入'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '会失败');
    await tester.tap(find.byKey(const Key('bunny.retry.local-1')));
    await tester.pump();
    expect(client.sentBodies.length, 2);
    expect(client.sentBodies.last, {'text': '会失败'});
    expect(find.text('发送失败'), findsNothing);
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
  });

  testWidgets('failed send restores the reply quote and draft', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': '引用来源'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.longPress(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.menu.reply.a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.quote')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '引用回复');
    await tester.pump();
    client.failSend = 'offline';
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(find.text('发送失败'), findsOneWidget);
    expect(find.byKey(const Key('bunny.quote')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('bunny.quote')),
        matching: find.textContaining('Bunny: 引用来源'),
      ),
      findsOneWidget,
    );
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '引用回复');
  });

  testWidgets('stale ask response removes the optimistic row, shows a message and reloads state', (tester) async {
    final client = FakeBunnyClient();
    final now = DateTime.now().millisecondsSinceEpoch;
    final steps = [
      {
        'question': 'Which?',
        'multiple': false,
        'options': [
          {'label': 'One', 'description': ''},
          {'label': 'Two', 'description': ''},
        ],
      },
    ];
    client.state['messages'] = [
      {
        'id': 'q1',
        'role': 'assistant',
        'text': 'Which?',
        'ask': {'steps': steps, 'createdAt': now, 'status': 'pending'},
      },
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byKey(const Key('bunny.ask.q1')), findsOneWidget);
    final stateCalls = client.calls.where((call) => call.$1 == 'state').length;
    client.handler = (action, body) async {
      if (action == 'send') {
        client.state['messages'] = [
          {
            'id': 'q1',
            'role': 'assistant',
            'text': 'Which?',
            'ask': {
              'steps': steps,
              'createdAt': now,
              'status': 'skipped',
              'skippedAt': now + 1000,
            },
          },
        ];
        throw const BunnyAttachmentException('ask_state_changed');
      }
      return {};
    };
    await tester.tap(find.byKey(const Key('bunny.ask.option.q1.0.One')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.q1')));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('请求状态已变化，请按最新卡片操作'), findsOneWidget);
    expect(find.byKey(const Key('bunny.bubble.local-1')), findsNothing);
    expect(find.byKey(const Key('bunny.retry.local-1')), findsNothing);
    expect(find.byKey(const Key('bunny.thinking')), findsNothing);
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
    expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls + 1);
    expect(find.textContaining('已跳过'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.submit.q1')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.answer.q1')), findsOneWidget);
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
  });

  testWidgets('expired permission response removes the optimistic row and reloads state', (tester) async {
    final client = FakeBunnyClient();
    final now = DateTime.now().millisecondsSinceEpoch;
    client.state['messages'] = [_permissionMessage(now)];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byKey(const Key('bunny.ask.p1')), findsOneWidget);
    final stateCalls = client.calls.where((call) => call.$1 == 'state').length;
    client.handler = (action, body) async {
      if (action == 'send') {
        client.state['messages'] = [_permissionMessage(now, status: 'skipped', skippedAt: now + 60000)];
        throw const BunnyAttachmentException('permission_expired');
      }
      return {};
    };
    await tester.tap(find.byKey(const Key('bunny.ask.option.p1.0.allow')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.p1')));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('审批已过期，请重新申请'), findsOneWidget);
    expect(find.byKey(const Key('bunny.bubble.local-1')), findsNothing);
    expect(find.byKey(const Key('bunny.retry.local-1')), findsNothing);
    expect(find.byKey(const Key('bunny.thinking')), findsNothing);
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
    expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls + 1);
    expect(find.textContaining('已过期 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.submit.p1')), findsNothing);
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
  });

  testWidgets('expired permission skip shows a message and refreshes state', (tester) async {
    final client = FakeBunnyClient();
    final now = DateTime.now().millisecondsSinceEpoch;
    client.state['messages'] = [_permissionMessage(now)];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byKey(const Key('bunny.ask.p1')), findsOneWidget);
    final stateCalls = client.calls.where((call) => call.$1 == 'state').length;
    client.handler = (action, body) async {
      if (action == 'skip') {
        client.state['messages'] = [_permissionMessage(now, status: 'skipped', skippedAt: now + 60000)];
        throw const BunnyAttachmentException('permission_expired');
      }
      return {};
    };
    await tester.tap(find.byKey(const Key('bunny.ask.skip.p1')));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('审批已过期，请重新申请'), findsOneWidget);
    expect(find.text('跳过失败'), findsNothing);
    expect(client.calls.where((call) => call.$1 == 'skip').length, 1);
    expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls + 1);
    expect(find.textContaining('已过期 ·'), findsOneWidget);
  });

  testWidgets('connection failure can reconnect', (tester) async {
    final client = FakeBunnyClient();
    client.failAction = 'state';
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.text('连接中断，请核对消息后再发送'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.reconnect')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.send')), findsOneWidget);
    expect(find.text('连接中断，请核对消息后再发送'), findsNothing);
  });

  testWidgets('tapping or long-pressing a bubble selects only it and offers copy/reply', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '你好', 'read': true},
      {'id': 'a1', 'role': 'assistant', 'text': '好的'},
    ];
    final settings = await memorySettings();
    final copied = mockClipboard(tester);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.copy.u1')), findsNothing);
    expect(find.byKey(const Key('bunny.reply.a1')), findsNothing);
    final userRect = tester.getRect(find.byKey(const Key('bunny.bubble.u1')));
    final assistantRect = tester.getRect(find.byKey(const Key('bunny.bubble.a1')));
    await tester.tap(find.byKey(const Key('bunny.bubble.u1')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.copy.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.reply.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.copy.a1')), findsNothing);
    // Selecting a bubble reveals the action row inside reserved space and
    // never shifts the bubbles around it.
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.u1'))), userRect);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.a1'))), assistantRect);
    await tester.tap(find.byKey(const Key('bunny.copy.u1')));
    await tester.pump();
    expect(copied, ['你好']);
    expect(find.text('已复制'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.copy.u1')), findsNothing);
    expect(find.byKey(const Key('bunny.copy.a1')), findsOneWidget);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.u1'))), userRect);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.a1'))), assistantRect);
    // The reply actions line up with the assistant bubble's left edge.
    expect(
      tester.getTopLeft(find.byKey(const Key('bunny.copy.a1'))).dx,
      closeTo(tester.getTopLeft(find.byKey(const Key('bunny.bubble.a1'))).dx, 0.5),
    );
    await tester.longPress(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.menu.copy.a1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.menu.reply.a1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.menu.reply.a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.quote')), findsOneWidget);
    expect(find.textContaining('Bunny: 好的'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.u1')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.reply.u1')));
    await tester.pump();
    expect(find.textContaining('你: 你好'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.reply.a1')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '回复它');
    await tester.pump();
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '回复它');
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(client.sentBodies.single, {
      'text': '回复它',
      'quote': {'role': 'assistant', 'text': '好的'},
    });
    expect(find.byKey(const Key('bunny.quote')), findsNothing);
  });

  testWidgets('sending from old history returns to newest row', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      for (var i = 0; i < 40; i++)
        {'id':'m$i', 'role':'assistant', 'text':'旧消息 $i', 'read':true},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), 'new message');
    final dynamic live = tester.state(find.byType(BunnyHome));
    live.scroll.jumpTo(700.0);
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(live.scroll.offset, 0);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('jump-to-bottom button follows swipe direction and jumps instantly', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = [
      for (var i = 0; i < 30; i++)
        {'id': 'm$i', 'role': i.isEven ? 'user' : 'assistant', 'text': '消息 $i 内容足够长以形成气泡\n第二行', 'read': true},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    final button = find.byKey(const Key('bunny.jumpBottom'));
    expect(button, findsNothing);
    final dynamic live = tester.state(find.byType(BunnyHome));
    final maxExtent = live.scroll.position.maxScrollExtent as double;
    expect(maxExtent, greaterThan(900));
    // Programmatic scrolling away from the bottom does not show the button.
    live.scroll.jumpTo(700.0);
    await tester.pump();
    expect(button, findsNothing);
    // Finger down (toward older history) keeps it hidden.
    await tester.drag(find.byType(ListView), const Offset(0, 80));
    await tester.pumpAndSettle();
    expect(button, findsNothing);
    // Finger up (toward newer/lower content) shows it and keeps it after release.
    await tester.drag(find.byType(ListView), const Offset(0, -80));
    await tester.pump();
    expect(button, findsOneWidget);
    await tester.pumpAndSettle();
    expect(button, findsOneWidget);
    expect(live.scroll.offset as double, greaterThan(280));
    // Finger down again hides it while browsing older history.
    await tester.drag(find.byType(ListView), const Offset(0, 80));
    await tester.pump();
    expect(button, findsNothing);
    await tester.pumpAndSettle();
    // Tap jumps straight to the newest message and hides the button.
    await tester.drag(find.byType(ListView), const Offset(0, -80));
    await tester.pumpAndSettle();
    expect(button, findsOneWidget);
    await tester.tap(button);
    await tester.pump();
    expect(live.scroll.offset, 0);
    expect(button, findsNothing);
    // Near the bottom an upward drag still leaves the button hidden.
    live.scroll.jumpTo(220.0);
    await tester.pump();
    await tester.drag(find.byType(ListView), const Offset(0, -40));
    await tester.pumpAndSettle();
    expect(button, findsNothing);
    expect(tester.takeException(), isNull);
  });
}
