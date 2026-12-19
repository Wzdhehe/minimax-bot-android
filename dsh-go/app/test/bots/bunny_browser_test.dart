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
  testWidgets('approval binds the host label and original task before submitting', (tester) async {
    const question = 'Browser · 点击同站链接 e1_2';
    const id = 'perm_test12345';
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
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
}
