// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:dsh_app/bunny/bunny_task_controls.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_foreground_test.dart' show task;
import 'bunny_test_support.dart';

Map<String, dynamic> ask(String option) => {
  'task': {'sessionId': 'worker', 'title': 'Worker', 'state': 'waiting_answer'},
  'request': {
    'requestId': 'same',
    'kind': 'ask',
    'status': 'pending',
    'steps': [
      {
        'question': 'Choose',
        'options': [
          {'label': option},
        ],
      },
    ],
  },
};

Future<void> poll(WidgetTester t) async {
  await t.pump(const Duration(seconds: 4));
  await t.pumpAndSettle();
}

void main() {
  testWidgets('stable nonempty inbox retains page and draft but report change hydrates', (t) async {
    final c = FakeBunnyClient();
    c.state['inbox']['requests'] = [ask('A')];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final draft = find.byKey(const Key('bunny.draft'));
    await t.showKeyboard(draft);
    const edit = TextEditingValue(
      text: 'abc\n中文',
      selection: TextSelection.collapsed(offset: 6),
      composing: TextRange(start: 4, end: 6),
    );
    t.testTextInput.updateEditingValue(edit);
    await t.pumpAndSettle();
    final page = t.widget(find.byType(BunnyApprovalQueue));
    c.calls.clear();
    await poll(t);
    expect(c.calls.where((e) => e.$1 == 'task/inbox'), hasLength(1));
    expect(t.widget(find.byType(BunnyApprovalQueue)), same(page));
    expect(t.widget<TextField>(draft).controller!.value, edit);
    c.state['messages'] = [
      {
        'role': 'assistant',
        'id': 'notice',
        'taskReport': {
          'reportKey': 'report:worker',
          'taskId': 'worker',
          'title': 'Report',
          'state': 'completed',
          'createdAtMs': 123,
        },
      },
    ];
    c.state['inbox']['reports'] = {'total': 1, 'latestAtMs': 123, 'replies': 0};
    await poll(t);
    expect(find.byType(BunnyTaskReportCard), findsOneWidget);
    expect(t.widget<TextField>(draft).controller!.value, edit);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('changed options under same id invalidate old answer', (t) async {
    final c = FakeBunnyClient();
    c.state['inbox']['requests'] = [ask('A')];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final custom = find.byKey(const Key('bunny.task.request.custom.same.0'));
    await t.enterText(custom, 'old answer');
    await poll(t);
    expect(t.widget<TextField>(custom).controller!.text, 'old answer');
    c.state['inbox']['requests'] = [ask('B')];
    await poll(t);
    expect(find.text('B'), findsOneWidget);
    expect(t.widget<TextField>(custom).controller!.text, isEmpty);
    await t.pumpWidget(const SizedBox());
  });
  for (final empty in [false, true]) {
    testWidgets('automatic queue advances without polling, queue empty=$empty', (t) async {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final c = FakeBunnyClient();
      c.state['permission'] = 'bypassPermissions';
      final suffix = empty ? 'empty' : 'queue';
      c.state['inbox']['requests'] = [task(suffix)];
      final messenger = t.binding.defaultBinaryMessenger;
      var attempts = 0;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserApprove' && ++attempts == 1) return 'occupied';
        return true;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
        BunnyBrowser.queue.value = null;
      });
      c.handler = (op, body) async =>
          op == 'task/permission' ? {'__handled__': true, ...body!, 'status': 'answered'} : {};
      final start = empty ? 10 : 0;
      void next(int rev, String? id) => BunnyBrowser.acceptState({
        'revision': start + rev,
        'accountEpoch': 1,
        'nextRequest': id,
        'waiting': [
          if (id != null) {'task': id == 'other' ? 'other-worker' : 'worker', 'turn': 'round', 'request': id},
        ],
      });
      next(1, 'other');
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      expect(attempts, 1);
      next(2, 'other');
      await t.pump();
      expect(attempts, 1);
      next(3, empty ? null : 'perm_abcdefghqueue');
      await t.pumpAndSettle();
      expect(attempts, 2);
      expect(c.calls.where((e) => e.$1 == 'task/permission'), hasLength(1));
      await t.pumpWidget(const SizedBox());
    });
  }
  testWidgets('nearest deadline re-folds instead of substituting a different action', (t) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    Widget panel(int expires) => bunnyApp(
      Scaffold(
        body: BunnyApprovalQueue(
          [
            (id: 'first', expires: expires, child: const Text('first action')),
            (id: 'second', expires: now + 60000, child: const Text('second action')),
          ],
          backgroundOnly: true,
          composer: const Text('composer'),
          call: (_, _) async => {},
        ),
      ),
    );
    await t.pumpWidget(panel(now + 30000));
    final restore = find.byKey(const Key('bunny.approvals.restore'));
    await t.tap(restore);
    await t.pump();
    expect(find.text('first action'), findsOneWidget);
    // Start the short deadline after mount and expansion, which use real wall time.
    final end = DateTime.now().millisecondsSinceEpoch + 600;
    await t.pumpWidget(panel(end));
    expect(find.text('first action'), findsOneWidget);
    await t.runAsync(() async {
      await Future<void>.delayed(Duration(milliseconds: end - DateTime.now().millisecondsSinceEpoch + 30));
    });
    await t.pump(const Duration(milliseconds: 650));
    expect(find.text('first action'), findsNothing);
    expect(find.text('second action'), findsNothing);
    expect(restore, findsOneWidget);
    await t.tap(restore);
    await t.pump();
    expect(find.text('second action'), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.approvals.minimize')));
    await t.pump();
    expect(restore, findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('ordered snapshots retain equivalent cards and replace changed fields', (t) async {
    final c = FakeBunnyClient();
    final first = task('fields'), second = ask('A');
    final request = first['request'] as Map;
    final source = first['task'] as Map;
    request['permission']['action'] = 'test';
    c.state['inbox']['requests'] = [first, second];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final panel = find.byType(BunnyApprovalQueue);
    for (final change in <void Function()>[
      () => source['title'] = 'Updated',
      () => source['sessionId'] = 'worker2',
      () => source['state'] = 'waiting_answer',
      () => request['version'] = 16,
      () => request['permission']['deviceVersion'] = 'new-device',
      () => request['permission']['expiresAt'] = DateTime.now().millisecondsSinceEpoch + 45000,
      () => second['request']['steps'][0]['multiple'] = true,
      () => second['request']['steps'][0]['options'][0]['description'] = 'new',
      () => c.state['inbox']['requests'] = [second, first],
      () => request['status'] = 'answered',
      () => c.state['inbox']['requests'] = [],
    ]) {
      final before = t.widget(panel);
      change();
      await poll(t);
      final after = t.widget(panel);
      expect(after, isNot(same(before)));
      await poll(t);
      expect(t.widget(panel), same(after));
    }
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('browser draft stays mounted across background arrival, editing and withdrawal', (t) async {
    final c = FakeBunnyClient();
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'phase': 'ready',
      'host': 'example.org',
      'canCollapse': true,
    };
    addTearDown(() => BunnyBrowser.state.value = null);
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final browser = t.state(find.byType(BunnyBrowserCard));
    final draft = find.byKey(const Key('bunny.draft'));
    await t.showKeyboard(draft);
    await t.pumpAndSettle();
    c.calls.clear();
    for (final value in [
      const TextEditingValue(
        text: 'ab\n中文',
        selection: TextSelection.collapsed(offset: 5),
        composing: TextRange(start: 3, end: 5),
      ),
      const TextEditingValue(text: 'ab\n中文', selection: TextSelection(baseOffset: 0, extentOffset: 2)),
      const TextEditingValue(text: 'pasted\n中文', selection: TextSelection.collapsed(offset: 6)),
    ]) {
      t.testTextInput.updateEditingValue(value);
      await t.pump();
      expect(t.widget<TextField>(draft).controller!.value, value);
      expect(t.state(find.byType(BunnyBrowserCard)), same(browser));
    }
    expect(c.calls, isEmpty);
    final field = t.state(draft);
    for (final pending in [true, false]) {
      c.state['inbox']['requests'] = pending ? [ask('A')] : [];
      await poll(t);
      expect(t.state(draft), same(field));
      expect(t.widget<TextField>(draft).focusNode!.hasFocus, isTrue);
      expect(t.widget<TextField>(draft).controller!.text, 'pasted\n中文');
      expect(find.byKey(const Key('bunny.approvals.restore')), pending ? findsOneWidget : findsNothing);
    }
    await t.pumpWidget(const SizedBox());
  });
}
