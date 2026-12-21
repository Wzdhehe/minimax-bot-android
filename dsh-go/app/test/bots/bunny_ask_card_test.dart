// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_ask_card.dart';
import 'package:flutter/material.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

String get _digest => List.filled(64, 'a').join();

Map<String, dynamic> _permission(
  DateTime base, {
  String requestId = 'perm_test-0001',
  String action = 'move_deliverable',
  Map<String, dynamic> params = const {'id': 'f1', 'folder': 'Trash'},
  String? targetVersion,
}) => {
  'schemaVersion': 1,
  'requestId': requestId,
  'action': action,
  'params': params,
  'risk': 'high',
  'digest': _digest,
  'targetVersion': targetVersion,
  'createdAt': base.millisecondsSinceEpoch,
  'expiresAt': base.millisecondsSinceEpoch + 60000,
  'source': {'kind': 'main', 'sessionId': 's1'},
};

Map<String, dynamic> _steps(String question) => {
  'steps': [
    {
      'question': question,
      'multiple': false,
      'options': [
        {'label': 'allow', 'description': ''},
        {'label': 'deny', 'description': ''},
      ],
    },
  ],
};

Map<String, dynamic> _permissionAsk(DateTime base, Map<String, dynamic> permission) => {
  ..._steps('Bunny 请求将文件「joke.txt」移动到「Trash」。是否允许？'),
  'createdAt': base.millisecondsSinceEpoch,
  'expiresAt': base.millisecondsSinceEpoch + 60000,
  'status': 'pending',
  'permission': permission,
};

void main() {
  for (final fail in [false, true]) {
    testWidgets('main phone grants once and revokes on failed submission, fail=$fail', (tester) async {
      final calls = <String>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
        expect(call.arguments['id'], 'perm_main_phone');
        expect(call.arguments['question'], 'Phone plan');
        calls.add(call.method);
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
      final base = DateTime.now();
      final ask = _permissionAsk(base, _permission(base, action: 'phone_flow', requestId: 'perm_main_phone'))
        ..addAll(_steps('Phone plan'));
      await tester.pumpWidget(bunnyApp(Scaffold(body: BunnyAskCard(
        messageId: 'a', ask: ask, onSkip: (id) async {}, onAnswer: (id,text) async {},
        onPermissionDecision: (id, decision, payload) async {
          calls.add(decision);
          if (fail) throw StateError('offline');
        },
      ))));
      await tester.tap(find.byKey(const Key('bunny.ask.option.a.0.allow')));
      await tester.pump();
      expect(calls, isEmpty);
      await tester.tap(find.byKey(const Key('bunny.ask.submit.a')));
      await tester.pumpAndSettle();
      expect(calls, ['phoneApprove', 'allow', if (fail) 'phoneRevoke']);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('main browser: explicit setting issues a single native grant, then submits approval', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final calls=<String>[];
    final messenger=tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel,(call) async {
      calls.add(call.method);
      if(call.method=='browserSettings')return {'enabled':true,'publicAuto':true};
      expect(call.arguments['task'],'bunny_main');
      expect(call.arguments['id'],'perm_main_browser');
      return true;
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(BunnyBrowser.channel,null));
    final base=DateTime.now();
    final ask=_permissionAsk(base,_permission(base,action:'browser',requestId:'perm_main_browser'))
      ..addAll(_steps('Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。'));
    await tester.pumpWidget(bunnyApp(Scaffold(body:BunnyAskCard(messageId:'a',ask:ask,
      onSkip:(id)async{},onAnswer:(id,text)async{},onPermissionDecision:(id,d,p)async{calls.add(d);}))));
    await tester.pump();
    await tester.pump();
    expect(calls,['browserSettings','browserApprove','allow']);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('pending countdown can skip, expired question cannot reopen', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final now = DateTime(2026, 12, 15, 10, 0, 5);
    var skipped = 0;
    String? answer;
    final ask = {
      'steps': [
        {
          'question': 'Which?',
          'multiple': false,
          'options': [
            {'label': 'One', 'description': 'first'},
            {'label': 'Two', 'description': 'second'},
          ],
        },
      ],
      'createdAt': base.millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'ask-1',
        ask: ask,
        now: () => now,
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    expect(find.text('Which?'), findsOneWidget);
    expect(find.text('剩余 55s'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.skip.ask-1')));
    await tester.pump();
    expect(skipped, 1);

    final skippedAsk = {
      ...ask,
      'status': 'skipped',
      'skippedAt': base.millisecondsSinceEpoch + 60000,
    };
    final later = base.add(const Duration(minutes: 4, seconds: 5));
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'ask-1',
        ask: skippedAsk,
        now: () => later,
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    expect(find.textContaining('已过期 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.answer.ask-1')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.ask-1')), findsNothing);
    expect(answer, isNull);
  });

  testWidgets('multiple steps and multiple selection build a structured answer', (tester) async {
    String? answer;
    final ask = {
      'steps': [
        {
          'question': 'Pick many',
          'multiple': true,
          'options': [
            {'label': 'A', 'description': ''},
            {'label': 'B', 'description': ''},
          ],
        },
        {
          'question': 'Pick one',
          'multiple': false,
          'options': [
            {'label': 'C', 'description': ''},
          ],
        },
      ],
      'createdAt': DateTime.now().millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'm2',
        ask: ask,
        onSkip: (id) async {},
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.0.A')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.0.B')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.1.C')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.m2')));
    await tester.pump();
    expect(answer, 'Pick many: A、B\nPick one: C');
  });

  testWidgets('expired pending ask auto-skips once through the server callback', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    var skipped = 0;
    final ask = {
      'steps': [
        {
          'question': 'Q',
          'multiple': false,
          'options': [],
        },
      ],
      'createdAt': base.millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'm3',
        ask: ask,
        now: () => base.add(const Duration(seconds: 61)),
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async {},
      ),
    )));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(skipped, 1);
  });

  testWidgets('structured permission card emits only the exact allow decision payload', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final permission = _permission(base, requestId: 'perm_test-0001', targetVersion: 'v1');
    String? decision;
    Map<String, dynamic>? payload;
    var answerCalls = 0;
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-1',
        ask: _permissionAsk(base, permission),
        now: () => base.add(const Duration(seconds: 1)),
        onSkip: (id) async {},
        onAnswer: (id, text) async => answerCalls++,
        onPermissionDecision: (id, value, structured) async {
          decision = value;
          payload = structured;
        },
      ),
    )));
    await tester.pump();
    expect(find.byKey(const Key('bunny.ask.permission.perm-1')), findsOneWidget);
    expect(find.text('允许'), findsOneWidget);
    expect(find.text('拒绝'), findsOneWidget);
    expect(find.text('仅本次允许'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.custom.perm-1.0')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.perm-1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.option.perm-1.0.allow')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.perm-1')));
    await tester.pump();
    expect(decision, 'allow');
    expect(payload, {
      'schemaVersion': 1,
      'requestId': 'perm_test-0001',
      'decision': 'allow',
      'digest': _digest,
      'targetVersion': 'v1',
    });
    expect(answerCalls, 0);
  });

  testWidgets('structured permission card emits a deny decision with null target version', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final permission = _permission(base, requestId: 'perm_test-0002');
    String? decision;
    Map<String, dynamic>? payload;
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-2',
        ask: _permissionAsk(base, permission),
        now: () => base.add(const Duration(seconds: 1)),
        onSkip: (id) async {},
        onAnswer: (id, text) async {},
        onPermissionDecision: (id, value, structured) async {
          decision = value;
          payload = structured;
        },
      ),
    )));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.perm-2.0.deny')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.perm-2')));
    await tester.pump();
    expect(decision, 'deny');
    expect(payload, {
      'schemaVersion': 1,
      'requestId': 'perm_test-0002',
      'decision': 'deny',
      'digest': _digest,
      'targetVersion': null,
    });
  });

  testWidgets('unstructured and reissue-required permission cards hide authorize controls', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    var decisions = 0;
    var answers = 0;
    final legacy = {
      ..._steps('Bunny 请求删除文件「a.txt」。是否允许？'),
      'createdAt': base.millisecondsSinceEpoch,
      'status': 'pending',
      'permission': {
        'action': 'delete_deliverable',
        'params': {'id': 'f1'},
        'risk': 'high',
      },
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-legacy',
        ask: legacy,
        now: () => base.add(const Duration(seconds: 1)),
        onSkip: (id) async {},
        onAnswer: (id, text) async => answers++,
        onPermissionDecision: (id, value, structured) async => decisions++,
      ),
    )));
    await tester.pump();
    expect(find.text('需要重新申请'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.option.perm-legacy.0.allow')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.perm-legacy')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.custom.perm-legacy.0')), findsNothing);

    final unavailable = {
      ...legacy,
      'status': 'skipped',
      'skippedAt': base.millisecondsSinceEpoch + 1000,
      'permission': {
        'action': 'delete_deliverable',
        'params': {'id': 'f1'},
        'risk': 'high',
        'unavailable': 'reissue_required',
      },
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-legacy-2',
        ask: unavailable,
        now: () => base.add(const Duration(minutes: 2)),
        onSkip: (id) async {},
        onAnswer: (id, text) async => answers++,
        onPermissionDecision: (id, value, structured) async => decisions++,
      ),
    )));
    await tester.pump();
    expect(find.text('需要重新申请'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.answer.perm-legacy-2')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.perm-legacy-2')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.option.perm-legacy-2.0.allow')), findsNothing);
    expect(decisions, 0);
    expect(answers, 0);
  });

  testWidgets('permission card reaches terminal state at deadline and hides all answer controls', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    var now = base.add(const Duration(seconds: 1));
    var skipped = 0;
    var answered = 0;
    final permission = _permission(base, requestId: 'perm_test-0003', action: 'delete_deliverable', params: {'id': 'f1'});
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-deadline',
        ask: {
          ..._steps('Bunny 请求删除文件「a.txt」。是否允许？'),
          'createdAt': base.millisecondsSinceEpoch,
          'expiresAt': base.millisecondsSinceEpoch + 60000,
          'status': 'pending',
          'permission': permission,
        },
        now: () => now,
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async => answered++,
      ),
    )));
    await tester.pump();
    expect(find.byKey(const Key('bunny.ask.option.perm-deadline.0.allow')), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.submit.perm-deadline')), findsOneWidget);

    now = base.add(const Duration(seconds: 60));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(skipped, 1);
    expect(find.textContaining('已过期 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.answer.perm-deadline')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.perm-deadline')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.option.perm-deadline.0.allow')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.custom.perm-deadline.0')), findsNothing);
    expect(answered, 0);
  });

  testWidgets('skipped and answered permission cards stay terminal without reopen or authorize controls', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final permission = _permission(base, requestId: 'perm_test-0004', action: 'delete_deliverable', params: {'id': 'f1'});
    final skippedAsk = {
      ..._steps('Bunny 请求删除文件「a.txt」。是否允许？'),
      'createdAt': base.millisecondsSinceEpoch,
      'expiresAt': base.millisecondsSinceEpoch + 60000,
      'status': 'skipped',
      'skippedAt': base.millisecondsSinceEpoch + 5000,
      'permission': permission,
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-skipped',
        ask: skippedAsk,
        now: () => base.add(const Duration(minutes: 2)),
        onSkip: (id) async {},
        onAnswer: (id, text) async {},
      ),
    )));
    await tester.pump();
    expect(find.textContaining('已跳过 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.answer.perm-skipped')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.submit.perm-skipped')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.option.perm-skipped.0.allow')), findsNothing);

    final answeredAsk = {
      ...skippedAsk,
      'status': 'answered',
      'answer': '拒绝',
      'answeredAt': base.millisecondsSinceEpoch + 1000,
      'permission': {...permission, 'decision': 'deny', 'outcome': 'denied'},
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-answered',
        ask: answeredAsk,
        now: () => base.add(const Duration(minutes: 2)),
        onSkip: (id) async {},
        onAnswer: (id, text) async {},
      ),
    )));
    await tester.pump();
    expect(find.text('已拒绝'), findsOneWidget);
    expect(find.text('拒绝'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.submit.perm-answered')), findsNothing);
    expect(find.byKey(const Key('bunny.ask.option.perm-answered.0.allow')), findsNothing);
  });

  testWidgets('answered permission cards reflect executed, failed and needs-review outcomes', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final cases = [
      ('perm-executed', 'allow', 'executed', '已执行', '允许', false),
      ('perm-failed', 'allow', 'failed', '执行失败', '允许', false),
      ('perm-review', 'allow', 'needs_review', '结果待核对', '允许', true),
      ('perm-claimed', 'allow', 'claimed', '结果待核对', '允许', true),
    ];
    for (final (id, decision, outcome, header, label, needsReview) in cases) {
      final permission = {
        ..._permission(base, requestId: 'perm_$id'),
        'decision': decision,
        'outcome': outcome,
      };
      await tester.pumpWidget(bunnyApp(Scaffold(
        body: BunnyAskCard(
          messageId: id,
          ask: {
            ..._steps('Bunny 请求将文件「joke.txt」移动到「Trash」。是否允许？'),
            'createdAt': base.millisecondsSinceEpoch,
            'expiresAt': base.millisecondsSinceEpoch + 60000,
            'status': 'answered',
            'answeredAt': base.millisecondsSinceEpoch + 1000,
            'answer': '允许',
            'permission': permission,
          },
          now: () => base.add(const Duration(seconds: 2)),
          onSkip: (id) async {},
          onAnswer: (id, text) async {},
        ),
      )));
      await tester.pump();
      expect(find.text(header), findsOneWidget, reason: id);
      expect(find.text(label), findsOneWidget, reason: id);
      expect(find.byKey(Key('bunny.ask.submit.$id')), findsNothing, reason: id);
      expect(find.byKey(Key('bunny.ask.option.$id.0.allow')), findsNothing, reason: id);
      expect(
        find.textContaining('操作结果待核对，不会自动重放'),
        needsReview ? findsOneWidget : findsNothing,
        reason: id,
      );
    }
  });

  test('relative time formatting', () {
    final base = DateTime(2026, 12, 15, 10, 0);
    expect(bunnyRelativeTime(base, base.add(const Duration(seconds: 10)), zh: true), '刚刚');
    expect(bunnyRelativeTime(base, base.add(const Duration(minutes: 4)), zh: true), '4分钟前');
    expect(bunnyRelativeTime(base, base.add(const Duration(hours: 3)), zh: true), '3小时前');
    expect(bunnyRelativeTime(base, base.add(const Duration(days: 2)), zh: false), '2d ago');
  });
}
