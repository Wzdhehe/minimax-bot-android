// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_performance_test.dart' show count, mount, visibility, page;
import 'bunny_test_support.dart';

void main() {
  testWidgets('inbox held for sixty seconds has one unresolved read then recovers', (t) async {
    final c = FakeBunnyClient();
    final hold = Completer<BunnyData>();
    int pending = 0, peak = 0;
    c.handler = (a, b) async {
      if (a == 'task/inbox' && !hold.isCompleted) {
        pending++;
        if (pending > peak) peak = pending;
        try {
          return await hold.future;
        } finally {
          pending--;
        }
      }
      return {};
    };
    await mount(t, c);
    for (int i = 0; i < 60; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    debugPrint('inbox60 peak=$peak outstanding=$pending');
    final before = count(c, 'task/inbox');
    hold.complete({});
    await t.pump();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(peak, 1);
    expect(count(c, 'task/inbox'), greaterThan(before));
    expect(c.sentBodies, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('progress transport failure keeps active turn and draft until verified terminal', (t) async {
    final c = FakeBunnyClient()..state['active'] = {'id': 'run-1', 'progress': 0};
    await mount(t, c);
    final home = t.state<BunnyHomeState>(find.byType(BunnyHome));
    home.draft.text = 'synthetic';
    c.failAction = 'progress';
    await t.pump(const Duration(milliseconds: 400));
    await t.pump();
    expect(home.failed, isFalse);
    expect(home.waiting, isTrue);
    expect(home.draft.text, 'synthetic');
    c.state['active'] = null;
    for (int i = 0; i < 6; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(home.waiting, isFalse);
    expect(home.draft.text, 'synthetic');
    expect(c.sentBodies, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('tail timeout, ten resumes, terminal and late running cannot restart polling', (t) async {
    int calls = 0, pending = 0, peak = 0;
    final hold = Completer<void>();
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            if (a != 'task') return {};
            final n = ++calls;
            pending++;
            if (pending > peak) peak = pending;
            if (n == 2) await hold.future;
            pending--;
            final p = page('job');
            if (n > 2) p['task']['state'] = 'completed';
            return p;
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 650));
    for (int i = 0; i < 10; i++) {
      visibility(t, false);
      visibility(t, true);
      await t.pump();
    }
    for (int i = 0; i < 30; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    debugPrint('tail30 peak=$peak calls=$calls');
    hold.complete();
    await t.pump();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(peak, 1);
    expect(calls, 3);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('failed progress and state preserve controls; a late read cannot resurrect ended turn', (t) async {
    final c = FakeBunnyClient();
    final active = {'id': 'a', 'sessionId': 'main', 'canSteer': true, 'read': true};
    c.state['active'] = active;
    c.state['messages'] = [
      {'id': 'u', 'role': 'user', 'text': 'original'},
    ];
    await mount(t, c);
    final h = t.state<BunnyHomeState>(find.byType(BunnyHome));
    h.draft.text = 'synthetic';
    final hold = Completer<BunnyData>();
    var offline = true;
    c.handler = (a, b) async {
      if (a == 'progress') return hold.future;
      if (a == 'state' && offline) throw TimeoutException('test');
      return {};
    };
    await t.pump(const Duration(milliseconds: 400));
    await t.pump(const Duration(seconds: 12));
    await t.pump();
    expect(h.ready, isTrue);
    expect(h.messages.single['id'], 'u');
    expect(find.byKey(const Key('bunny.steer')), findsOneWidget);
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.stop')));
    await t.pump();
    offline = false;
    c.state['active'] = null;
    for (int i = 0; i < 4; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(h.waiting, isFalse);
    hold.complete({'__handled__': true, 'active': active});
    await t.pump();
    expect(h.waiting, isFalse);
    expect(count(c, 'stop'), 1);
    expect(c.sentBodies, isEmpty);
    expect(h.draft.text, 'synthetic');
    await t.pumpWidget(const SizedBox());
  });
}
