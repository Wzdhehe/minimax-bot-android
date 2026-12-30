// SPDX-License-Identifier: AGPL-3.0-only
// V16 combined retest contracts. Synthetic data only; reuses the repository's
// FakeBunnyClient/bunnyApp helpers from the disposable app copy.
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../bots/bunny_test_support.dart';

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
  testWidgets('equivalent non-empty inbox skips page rebuild; changed option clears answer', (t) async {
    final c = FakeBunnyClient();
    c.state['inbox']['requests'] = [ask('A')];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final custom = find.byKey(const Key('bunny.task.request.custom.same.0'));
    await t.enterText(custom, 'old answer');
    await t.pumpAndSettle();
    var pageBuilds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (e, once) {
      if (e.widget.runtimeType.toString() == 'BunnyHome') pageBuilds++;
      old?.call(e, once);
    };
    addTearDown(() => debugOnRebuildDirtyWidget = old);
    final queue = t.widget(find.byType(BunnyApprovalQueue));
    c.calls.clear();
    for (var i = 0; i < 3; i++) {
      await poll(t);
    }
    expect(c.calls.where((e) => e.$1 == 'task/inbox'), hasLength(3));
    expect(pageBuilds, 0, reason: 'equivalent non-empty inbox must not rebuild BunnyHome');
    expect(t.widget(find.byType(BunnyApprovalQueue)), same(queue));
    expect(t.widget<TextField>(custom).controller!.text, 'old answer');
    c.state['inbox']['requests'] = [ask('B')];
    await poll(t);
    expect(pageBuilds, greaterThan(0), reason: 'changed options must replace the projected entry');
    expect(find.text('B'), findsOneWidget);
    expect(t.widget<TextField>(custom).controller!.text, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('same id and content under another owner clears custom answer', (t) async {
    final c = FakeBunnyClient();
    void bind(String owner) {
      c.state['mainSessionId'] = 'main';
      c.state['historyScope'] = owner;
      c.state['inbox']['historyScope'] = owner;
      c.state['inbox']['requests'] = [ask('Option')];
    }

    bind('first');
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final custom = find.byKey(const Key('bunny.task.request.custom.same.0'));
    await t.enterText(custom, 'private answer');
    await t.pumpAndSettle();
    expect(t.widget<TextField>(custom).controller!.text, 'private answer');
    bind('second');
    await poll(t);
    expect(t.widget<TextField>(custom).controller!.text, isEmpty);
    await t.pumpWidget(const SizedBox());
  });
}
