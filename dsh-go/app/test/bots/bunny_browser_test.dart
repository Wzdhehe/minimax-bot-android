// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_task_controls.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final calls = <String>[];
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  setUp(() {
    calls.clear();
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      calls.add(call.method);
      return true;
    });
  });
  tearDown(() {
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
    BunnyBrowser.state.value = null;
  });
  testWidgets('manual address and load cancellation are page scoped', (tester) async {
    BunnyBrowser.state.value = {'task': 'a', 'instance': 7, 'manual': true, 'phase': 'loading'};
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      calls.add(call.method);
      expect(call.arguments, {'task': 'a', 'instance': 7,
        if (call.method == 'browserNavigate') 'url': 'https://example.org/page'});
      return true;
    });
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: BunnyBrowserCard(
      full: true, task: 'a', call: (action, [body]) async => throw StateError('unexpected task command'),
    ))));
    await tester.tap(find.byTooltip('Stop loading'));
    await tester.pump();
    for (final stale in [false, true]) {
      await tester.tap(find.byTooltip('Enter address'));
      await tester.pump(const Duration(milliseconds: 350));
      await tester.enterText(find.byKey(const ValueKey('bunny.browser.address')), 'example.org/page');
      if (stale) BunnyBrowser.state.value = {...BunnyBrowser.state.value!, 'instance': 8};
      await tester.testTextInput.receiveAction(TextInputAction.go);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));
    }
    expect(calls, ['browserStopLoading', 'browserNavigate']);
  });
  testWidgets('approval binds the host label and original task before submitting', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    const question = 'Browser · 点击同站链接 e1_2';
    const id = 'perm_test12345';
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'browserSettings') return {'enabled':true,'publicAuto':false};
      if (call.method == 'browserTarget') {
        expect(call.arguments, {'task': 'a', 'ref': 'e1_2'});
        return 'Docs';
      }
      expect(call.arguments, {'task': 'a', 'question': question, 'id': id});
      calls.add(call.method);
      return true;
    });
    final request = BunnyTaskRequest.fromMap({
      'requestId': id,
      'kind': 'permission',
      'status': 'pending',
      'question': question,
      'permission': {'action': 'browser', 'risk': 'high', 'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000},
    }, sessionId: 'a');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyTaskRequestCard(
            request: request,
            interactive: true,
            pending: true,
            onAnswer: (_) async {},
            onPermission: (decision) async {
              calls.add(decision);
            },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Docs'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.allow.$id')));
    await tester.pumpAndSettle();
    expect(calls, ['browserApprove', 'allow']);
  });
  test('handback stops if page changes while cancelling an approval', () async {
    for (final change in [{'instance': 2}, {'host': 'other.example'}, {'task': 'b'}, {'manual': false}]) {
      BunnyBrowser.state.value = {'task': 'a', 'instance': 1, 'manual': true, 'interactive': true, 'host': 'course.example'};
      await expectLater(BunnyBrowser.resume('a', (action, [body]) async {
        expect(action, 'task');
        BunnyBrowser.state.value = {...BunnyBrowser.state.value!, ...change};
        return {'task': {'sessionId': 'a'}};
      }, false), throwsStateError);
      expect(calls, isEmpty);
    }
  });
  test('main handback resumes the original conversation without task endpoints', () async {
    BunnyBrowser.state.value={'task':BunnyBrowser.mainOwner,'manual':true,'interactive':true};
    await BunnyBrowser.resume(BunnyBrowser.mainOwner,(action,[body]) async {
      calls.add(action);
      if(action=='browserMainResume') expect(body?['text'],contains('browser inspect'));
      return {};
    },true);
    expect(calls,['browserMainCancel','browserReturn','browserMainResume']);
  });
  test('no stale grants survive failed submission', () async {
    await expectLater(
      BunnyBrowser.approve('a', 'b', 'c', () => true, () async => throw StateError('failed')),
      throwsStateError,
    );
    expect(calls, ['browserApprove', 'browserRevoke']);
  });
  testWidgets('take, leave full page, hand back once in the original conversation', (tester) async {
    BunnyBrowser.state.value = {'task': 'a', 'host': 'example.org', 'manual': false};
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyBrowserCard(
            task: 'a',
            call: (action, [body]) async {
              expect(action, 'task/append');
              expect(body!['sessionId'], 'a');
              expect(body['text'], contains('browser inspect'));
              calls.add(action);
              return {};
            },
          ),
        ),
      ),
    );
    await tester.tap(find.text('Take control'));
    BunnyBrowser.state.value = {'task': 'a', 'host': 'example.org', 'manual': true};
    await tester.pumpAndSettle();
    expect(find.byTooltip('Reload'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(calls, ['browserTake']);
    await tester.tap(find.text('Return to Bunny'));
    await tester.pumpAndSettle();
    expect(calls, ['browserTake', 'browserReturn', 'task/append']);
    BunnyBrowser.state.value = {'task': 'other', 'manual': false};
    await tester.pump();
    expect(find.text('Take control'), findsNothing);
  });
  testWidgets('submission failure restores manual control', (tester) async {
    BunnyBrowser.state.value = {'task': 'a', 'manual': true};
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyBrowserCard(task: 'a', call: (action, [body]) async => throw StateError('failed')),
        ),
      ),
    );
    await tester.tap(find.text('Return to Bunny'));
    await tester.pumpAndSettle();
    expect(calls, ['browserReturn', 'browserTake']);
    expect(find.textContaining('not confirmed'), findsOneWidget);
  });

  test('return cancels only the owner browser request and never approves', () async {
    BunnyBrowser.state.value = {'task': 'task-1', 'manual': true, 'interactive': true};
    var kind = 'browser';
    Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
      calls.add(action);
      if (action == 'task') {
        return {
          'task': {
            'sessionId': 'task-1',
            'state': 'waiting_approval',
            'title': 't',
            'pendingRequest': {
              'kind': 'permission',
              'requestId': 'perm_a1234567',
              'status': 'pending',
              'permission': {'action': kind},
            },
          },
        };
      }
      if (action == 'task/permission') expect(body, {'requestId': 'perm_a1234567', 'decision': 'deny'});
      return {};
    }

    await BunnyBrowser.resume('task-1', call, true);
    expect(calls, ['task', 'task/permission', 'browserReturn', 'task/append']);
    calls.clear();
    kind = 'phone_flow';
    await BunnyBrowser.cancelPending('task-1', call);
    expect(calls, ['task']);
  });

  test('resume fails closed for inconsistent task and failed denial', () async {
    BunnyBrowser.state.value = {'task': 'task-1', 'manual': true, 'interactive': true};
    await expectLater(
      BunnyBrowser.resume(
        'task-1',
        (action, [body]) async => {
          'task': {'sessionId': 'other'},
        },
        true,
      ),
      throwsStateError,
    );
    await expectLater(
      BunnyBrowser.resume('task-1', (action, [body]) async {
        if (action == 'task') {
          return {
            'task': {
              'sessionId': 'task-1',
              'state': 'waiting_approval',
              'title': 't',
              'pendingRequest': {
                'requestId': 'perm_a1234567',
                'kind': 'permission',
                'permission': {'action': 'browser'},
              },
            },
          };
        }
        throw StateError('denial failed');
      }, true),
      throwsStateError,
    );
    expect(calls, isEmpty);
  });

  testWidgets('expand without takeover, minimize, retry and stop confirmation', (tester) async {
    tester.view.physicalSize = const Size(320, 580);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    BunnyBrowser.state.value = {'task': 'task-1', 'host': 'fixture.example', 'phase': 'loading', 'progress': 42};
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark(),
        home: Scaffold(
          body: BunnyBrowserCard(
            task: 'task-1',
            call: (action, [body]) async {
              calls.add(action);
              return {};
            },
          ),
        ),
      ),
    );
    expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, .42);
    await tester.tap(find.byTooltip('Full screen'));
    await tester.pumpAndSettle();
    expect(calls, isEmpty);
    expect(find.byTooltip('Minimize'), findsOneWidget);
    await tester.tap(find.byTooltip('Minimize'));
    await tester.pumpAndSettle();
    BunnyBrowser.state.value = {'task': 'task-1', 'host': 'fixture.example', 'phase': 'timeout', 'failed': true};
    await tester.pump();
    expect(find.textContaining('timed out'), findsOneWidget);
    await tester.tap(find.byTooltip('Retry'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Stop task'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(calls, ['browserRetry']);
    await tester.tap(find.byTooltip('Stop task'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Stop task'));
    await tester.pumpAndSettle();
    expect(calls, ['browserRetry', 'browserClose', 'task/stop']);
  });
  BunnyTaskRequest permission(String question, {String action = 'browser', String id = 'perm_auto1234', int? expires}) {
    final expiry = expires ?? DateTime.now().millisecondsSinceEpoch + 60000;
    return BunnyTaskRequest(
      sessionId: 'task-1',
      requestId: id,
      kind: 'permission',
      status: 'pending',
      question: question,
      permissionAction: action,
      permissionRisk: 'high',
      expiresAtMs: expiry,
      permissionExpiresAtMs: expiry,
    );
  }

  test('video approval binds public ref and mode', () {
    for (final action in ['播放视频', '暂停视频']) {
      final q = 'Browser · $action e1_2';
      expect(bunnyBrowserAutomatic('default', permission(q), q), isFalse);
      for (final mode in ['auto', 'bypassPermissions']) {
        expect(bunnyBrowserAutomatic(mode, permission(q), q), isTrue);
        expect(bunnyBrowserAutomatic(mode, permission(q, expires: 1), q), isFalse);
        expect(bunnyBrowserAutomatic(mode, permission(q), '$q seek'), isFalse);
      }
    }
  });

  test('automatic mode only accepts current structured public browser requests', () {
    const q = 'Browser · 点击同站链接 e8_1';
    const nav = 'Browser · https://example.org/docs\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
    for (final mode in ['auto', 'bypassPermissions']) {
      expect(bunnyBrowserAutomatic(mode, permission(q), q), isTrue);
      expect(bunnyBrowserAutomatic(mode, permission(nav), nav), isTrue);
      const scoped = 'Browser · https://example.org/docs\n允许本会话在此站点阅读、滚动、点击、搜索、选择、导航和控制播放？页面文字将发给任务模型。';
      expect(bunnyBrowserAutomatic(mode, permission(scoped), scoped), isTrue);
      final sensitive = scoped.replaceFirst('/docs', '/%6cogin');
      expect(bunnyBrowserAutomatic(mode, permission(sensitive), sensitive), isFalse);
      final login = nav.replaceFirst('/docs', '/login');
      expect(bunnyBrowserAutomatic(mode, permission(login), login), isFalse);
      const vision = "Browser · 图标定位\n允许发送当前公开网页的图标截图给 p / m 识别一次？";
      expect(bunnyBrowserAutomatic(mode, permission(vision), vision), isFalse);
      expect(bunnyBrowserAutomatic(mode, permission(q, action: 'phone_flow'), q), isFalse);
      expect(bunnyBrowserAutomatic(mode, permission(q, expires: 1), q), isFalse);
      expect(bunnyBrowserAutomatic(mode, permission(q), 'approve'), isFalse);
    }
    expect(bunnyBrowserAutomatic('default', permission(q), q), isFalse);
  });
  testWidgets('automatic grant is single use, never dispatch during takeover', (tester) async {
    const q = 'Browser · 点击同站链接 e8_1';
    Widget app(String id) => MaterialApp(
      home: Scaffold(
        body: BunnyBrowserDispatch(
          key: ValueKey(id),
          request: permission(q, id: id),
          question: q,
          mode: 'auto',
          valid: () => true,
          resolve: () async {
            calls.add('allow');
          },
          fallback: const Text('fallback'),
        ),
      ),
    );
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpWidget(app('perm_one12345'));
    await tester.pump();
    expect(calls, ['browserApprove', 'allow']);
    await tester.pumpWidget(app('perm_one12345'));
    await tester.pump();
    BunnyBrowser.state.value = {'task': 'task-1', 'manual': true};
    await tester.pumpWidget(app('perm_two12345'));
    await tester.pump();
    expect(find.text('fallback'), findsOneWidget);
    expect(calls, ['browserApprove', 'allow']);
  });

  testWidgets('close releases native page even when the task is gone', (tester) async {
    BunnyBrowser.state.value = {'task': 'task-1', 'manual': true, 'interactive': true};
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BunnyBrowserCard(task: 'task-1', call: (action, [body]) async => throw StateError('gone')),
        ),
      ),
    );
    await tester.tap(find.byTooltip('Close browser'));
    await tester.pumpAndSettle();
    expect(calls, ['browserClose']);
  });
  testWidgets('pending target cannot impersonate the committed page', (tester) async {
    BunnyBrowser.state.value={'task':'a','phase':'loading','host':'old.example',
      'pendingUrl':'https://new.example/news','committedUrl':'https://old.example/'};
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:BunnyBrowserCard(task:'a',call:(a,[b])async=>{}))));
    expect(find.textContaining('new.example/news'),findsOneWidget);
    expect(find.text('old.example'),findsNothing);
  });

  test('late navigation and close events cannot revive A or replace B', () {
    BunnyBrowser.acceptState({'task':'a','revision':100,'committedUrl':'https://a.example/private?q=1'});
    BunnyBrowser.acceptState({'revision':101});
    BunnyBrowser.acceptState({'task':'a','revision':100,'phase':'ready'});
    expect(BunnyBrowser.state.value,isNull);
    expect(BunnyBrowser.summary('a'),'a.example');
    BunnyBrowser.acceptState({'task':'b','revision':102,'phase':'loading'});
    BunnyBrowser.acceptState({'revision':101});
    expect(BunnyBrowser.state.value?['task'],'b');
    BunnyBrowser.acceptState({'revision':103});
  });
  test('queued approval revalidates FIFO turn before submitting, account change cancels it', () async {
    for (final switchAccount in [false, true]) {
      var approved = 0, submitted = 0;
      final base = switchAccount ? 1100 : 1000;
      final waiting = {
        'accountEpoch': 'one', 'task': 'A', 'revision': base,
        'waiting': [{'task': 'B', 'request': 'b', 'turn': 'turnB'}],
      };
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserState') return waiting;
        if (call.method == 'browserApprove' && ++approved == 1) return 'queued';
        return true;
      });
      final future = BunnyBrowser.approve('B', 'b', 'q', () => true, () async { submitted++; });
      await Future<void>.delayed(Duration.zero);
      expect(submitted, 0);
      BunnyBrowser.acceptState({...waiting, 'task': null, 'nextRequest': 'D', 'revision': base+1});
      expect(submitted, 0);
      BunnyBrowser.acceptState({...waiting, 'task': null, 'accountEpoch': switchAccount ? 'two' : 'one',
        'nextRequest': 'b', 'revision': base+2});
      if (switchAccount) {
        await expectLater(future, throwsStateError);
        expect(submitted, 0);
      } else {
        await future;
        expect(submitted, 1);
      }
    }
  });

}
