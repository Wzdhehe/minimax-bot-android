// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_tasks_test.dart' show taskInboxPayload, taskSummary;

void visibility(WidgetTester tester, bool visible) {
  for (final state
      in visible
          ? [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]
          : [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
    tester.binding.handleAppLifecycleStateChanged(state);
  }
}

int count(FakeBunnyClient c, String action) => c.calls.where((e) => e.$1 == action).length;
Map<String, int> totals(FakeBunnyClient c) => {
  for (final a in ['progress', 'state', 'task/inbox', 'task', 'tasks', 'spaces']) a: count(c, a),
};
Future<void> mount(WidgetTester t, FakeBunnyClient c) async {
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
  await t.pump();
  await t.pump(const Duration(milliseconds: 100));
}

Map<String, dynamic> page(String id) => {
  'task': {'sessionId': id, 'title': 'run', 'state': 'running'},
  'events': [],
  'nextCursor': 0,
  'hasMore': false,
};

void main() {
  testWidgets('ten minutes of confirmed idle retain first-minute responsiveness', (t) async {
    final c = FakeBunnyClient();
    c.state['inbox']['active'] = false;
    await mount(t, c);
    c.calls.clear();
    for (int i = 1; i <= 600; i++) {
      await t.pump(const Duration(seconds: 1));
      if (i == 60) expect(count(c, 'task/inbox'), 5);
    }
    debugPrint('idle600 ${totals(c)}');
    expect(count(c, 'task/inbox'), inInclusiveRange(20, 24));
    expect(count(c, 'state'), 0);
  });
  testWidgets('ten resumes do not duplicate inbox reads', (t) async {
    final c = FakeBunnyClient();
    await mount(t, c);
    c.calls.clear();
    for (int i = 0; i < 10; i++) {
      visibility(t, false);
      await t.pump(const Duration(seconds: 30));
      visibility(t, true);
      await t.pump();
    }
    debugPrint('resume10 ${totals(c)}');
    expect(count(c, 'state'), 10);
    expect(count(c, 'task/inbox'), 10);
  });
  testWidgets('covered task and home do no polling, visible tail catches up', (t) async {
    final c = FakeBunnyClient();
    c.state['active'] = {'id': 'run-1', 'read': true, 'progress': 0};
    await mount(t, c);
    var calls = 0;
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    unawaited(
      nav.push(
        PageRouteBuilder<void>(
          transitionDuration: Duration.zero,
          reverseTransitionDuration: Duration.zero,
          pageBuilder: (_, _, _) => BunnyTaskDetailPage(
            sessionId: 'job',
            call: (action, [body]) async {
              if (action != 'task') return {};
              calls++;
              return page('job');
            },
          ),
        ),
      ),
    );
    await t.pump();
    await t.pump();
    unawaited(
      nav.push(
        PageRouteBuilder<void>(
          transitionDuration: Duration.zero,
          reverseTransitionDuration: Duration.zero,
          pageBuilder: (_, _, _) => const SizedBox(),
        ),
      ),
    );
    await t.pump();
    await t.pump();
    c.calls.clear();
    final covered = calls;
    for (var i = 0; i < 60; i++) await t.pump(const Duration(seconds: 1));
    final extra = calls - covered;
    nav.pop();
    await t.pump();
    await t.pump(const Duration(milliseconds: 1));
    debugPrint('covered60 ${totals(c)} tail=$extra visible=${calls - covered - extra}');
    expect(extra, 0);
    expect(count(c, 'progress'), 0);
    expect(calls, covered + 1);
  });
  testWidgets('slow tail gets one immediate trailing read after resume', (t) async {
    var calls = 0, peak = 0, active = 0;
    final slow = Completer<void>();
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (action, [body]) async {
            if (action != 'task') return {};
            active++;
            if (active > peak) peak = active;
            if (++calls == 2) await slow.future;
            active--;
            return page('job');
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 650));
    visibility(t, false);
    visibility(t, true);
    await t.pump(const Duration(milliseconds: 2));
    slow.complete();
    await t.pump();
    await t.pump(const Duration(milliseconds: 1));
    debugPrint('slow calls=$calls peak=$peak');
    expect(peak, 1);
    expect(calls, 3);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(minutes: 1));
    expect(calls, 3);
  });
  testWidgets('open and dispose thirty running task pages', (t) async {
    var calls = 0;
    for (int i = 0; i < 30; i++) {
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'job',
            call: (a, [body]) async {
              if (a != 'task') return {};
              calls++;
              return page('job');
            },
          ),
        ),
      );
      await t.pump();
      await t.pumpWidget(const SizedBox());
      await t.pump(const Duration(seconds: 2));
    }
    debugPrint('open30 reads=$calls extra=${calls - 30}');
    expect(calls, 30);
  });
  testWidgets('slow state does not block the resume inbox', (t) async {
    final c = FakeBunnyClient();
    await mount(t, c);
    final block = Completer<void>();
    c.calls.clear();
    c.handler = (a, b) async {
      if (a == 'state') await block.future;
      return {};
    };
    visibility(t, false);
    c.state['inbox'] = pending(1);
    visibility(t, true);
    await t.pump();
    await t.pump();
    final early = count(c, 'task/inbox');
    block.complete();
    await t.pump();
    await t.pump();
    expect(early, 1);
    expect(count(c, 'task/inbox'), 1);
    expect(find.byKey(const Key('bunny.task.request.allow.p0')), findsOneWidget);
  });
  for (final n in [1, 2, 4]) {
    testWidgets('$n running task pages only poll the visible tail', (t) async {
      var visible = 0;
      final reads = List.filled(n, 0);
      var active = 0, peak = 0;
      Widget build() => bunnyApp(
        IndexedStack(
          index: visible,
          children: [
            for (var i = 0; i < n; i++)
              TickerMode(
                enabled: i == visible,
                child: BunnyTaskDetailPage(
                  sessionId: 'job$i',
                  call: (a, [body]) async {
                    if (a != 'task') return {};
                    if (body?['afterSeq'] == null) return page('job$i');
                    if (++active > peak) peak = active;
                    reads[i]++;
                    await Future<void>.value();
                    active--;
                    return page('job$i');
                  },
                ),
              ),
          ],
        ),
      );
      await t.pumpWidget(build());
      await t.pump();
      for (int i = 0; i < 60; i++) await t.pump(const Duration(seconds: 1));
      debugPrint('parallel$n tails=$reads peak=$peak');
      // Four 650 ms, four 825 ms, then 54 one-second intervals fit in 60 s.
      expect(reads, [62, ...List.filled(n - 1, 0)]);
      expect(peak, 1);
      if (n > 1) {
        visible = n - 1;
        await t.pumpWidget(build());
        await t.pump(const Duration(milliseconds: 1));
        expect(reads.last, 1);
      }
      final before = [...reads];
      await t.pumpWidget(const SizedBox());
      await t.pump(const Duration(minutes: 1));
      expect(reads, before);
    });
    testWidgets('$n active tasks share one inbox and deliver permission', (t) async {
      final c = FakeBunnyClient();
      c.state['inbox']['active'] = true;
      c.state['tasks'] = [for (var i = 0; i < n; i++) taskSummary(id: 't$i', state: 'running')];
      await mount(t, c);
      c.calls.clear();
      for (int i = 1; i <= 15; i++) {
        if (i == 12) c.state['inbox'] = pending(n);
        await t.pump(const Duration(seconds: 4));
        await t.pump();
        if (i == 12) expect(find.byKey(Key('bunny.task.request.allow.p${n - 1}')), findsOneWidget);
      }
      debugPrint('active$n ${totals(c)}');
      expect(count(c, 'task/inbox'), 15);
      expect(count(c, 'state'), 0);
    });
  }
  testWidgets('stale pre-pause inbox never replaces a resumed permission', (t) async {
    final c = FakeBunnyClient();
    final blocked = Completer<void>();
    await mount(t, c);
    var calls = 0, peak = 0, active = 0;
    c.handler = (a, b) async {
      if (a != 'task/inbox') return {};
      if (++active > peak) peak = active;
      final current = ++calls;
      if (current == 1) await blocked.future;
      active--;
      return {'__handled__': true, ...pending(current)};
    };
    await t.pump(const Duration(seconds: 4));
    visibility(t, false);
    visibility(t, true);
    await t.pump();
    blocked.complete();
    await t.pump();
    await t.pump(const Duration(milliseconds: 1));
    await t.pump();
    expect(calls, 2);
    expect(peak, 1);
    expect(find.byKey(const Key('bunny.task.request.allow.p1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.allow.p0')), findsNothing);
  });
  testWidgets('dispose during pending tail never rearms timer', (t) async {
    final slow = Completer<void>();
    var reads = 0;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            if (a != 'task') return {};
            if (++reads == 2) await slow.future;
            return page('job');
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 650));
    expect(reads, 2);
    await t.pumpWidget(const SizedBox());
    slow.complete();
    await t.pump();
    await t.pump(const Duration(minutes: 1));
    expect(reads, 2);
    expect(t.takeException(), isNull);
  });
}

Map<String, dynamic> pending(int n) => taskInboxPayload([
  {
    'task': taskSummary(
      id: 't${n - 1}',
      title: 'test',
      state: 'waiting_approval',
      latestSeq: 1,
      updatedAtMs: 1700001000000,
    ),
    'request': {
      'requestId': 'p${n - 1}',
      'kind': 'permission',
      'status': 'pending',
      'steps': [
        {
          'question': 'allow?',
          'options': [
            {'label': 'allow'},
            {'label': 'deny'},
          ],
        },
      ],
      'permission': {
        'action': 'overwrite_deliverable',
        'risk': 'high',
        'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000,
      },
      'createdAtMs': 1700001000000,
    },
  },
])..['active'] = true;
