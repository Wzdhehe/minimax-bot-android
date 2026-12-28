// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:dsh_app/bunny/bunny_performance.dart';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_mmx.dart';
import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_task_sidebar.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_local_files_test.dart' show FakeLocalFiles;
import 'bunny_performance_test.dart' show visibility, mount, totals, count, page, pending;

class _Meter extends FakeBunnyClient {
  final active = <String, int>{}, peak = <String, int>{};
  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
    final n = active[action] = (active[action] ?? 0) + 1;
    if (n > (peak[action] ?? 0)) peak[action] = n;
    try {
      return await super.call(action, body);
    } finally {
      active[action] = active[action]! - 1;
    }
  }

  void log(String name) {
    debugPrint('V9 $name ${totals(this)} peak=$peak');
    calls.clear();
    peak.clear();
  }
}

PageRoute<void> cover({bool opaque = true}) => PageRouteBuilder<void>(
  opaque: opaque,
  transitionDuration: Duration.zero,
  reverseTransitionDuration: Duration.zero,
  pageBuilder: (_, _, _) => const Scaffold(),
);
Future<void> tick(WidgetTester t, int ms) async {
  await t.pump(Duration(milliseconds: ms));
  await t.pump();
}

void main() {
  testWidgets('concurrent startup shares one descriptor wait and close cancels it', (t) async {
    const channel = MethodChannel('minimax/bot-runtime');
    final m = t.binding.defaultBinaryMessenger;
    final calls = <String, int>{};
    m.setMockMethodCallHandler(channel, (call) async {
      calls[call.method] = (calls[call.method] ?? 0) + 1;
      if (call.method == 'status') return {'phase': 'starting'};
      return null;
    });
    addTearDown(() => m.setMockMethodCallHandler(channel, null));
    final client = BunnyClient();
    final results = [
      for (int i = 0; i < 2; i++)
        expectLater(client.connect(), throwsA(anyOf(isA<StateError>(), isA<FormatException>()))),
    ];
    await t.pump();
    client.close();
    await tick(t, 30000);
    await Future.wait(results);
    debugPrint('V9 startupClose $calls');
    expect(calls, {'start': 1, 'descriptor': 1, 'status': 1});
  });
  testWidgets('late task page cannot fetch a second segment behind a cover', (t) async {
    final gate = Completer<void>();
    int calls = 0, active = 0, peak = 0;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            calls++;
            active++;
            if (active > peak) peak = active;
            final result = page('job');
            result['nextCursor'] = b?['afterSeq'] ?? 0;
            if (calls == 1) {
              await gate.future;
              result['hasMore'] = true;
              result['task'] = <String, dynamic>{...result['task'] as Map<String, dynamic>, 'latestSeq': 150};
            }
            active--;
            return result;
          },
        ),
      ),
    );
    await t.pump();
    final nav = Navigator.of(t.element(find.byType(BunnyTaskDetailPage)));
    nav.push(cover());
    await t.pumpAndSettle();
    gate.complete();
    await tick(t, 10000);
    final covered = calls;
    nav.pop();
    await tick(t, 1);
    await tick(t, 1);
    debugPrint('V9 latePage covered=$covered at2ms=$calls peak=$peak');
    expect(covered, 1);
    expect(calls, 2);
    expect(peak, 1);
  });
  testWidgets('approval queue keeps one unchanged absolute deadline', (t) async {
    final expires = DateTime.now().millisecondsSinceEpoch + 60000;
    Widget page(int delta) => bunnyApp(
      Scaffold(
        body: BunnyApprovalQueue(
          [(id: 'request', expires: expires + delta, child: const Text('prompt'))],
          composer: const Text('composer'),
          call: (a, b) async => {},
        ),
      ),
    );
    await t.pumpWidget(page(0));
    final dynamic queue = t.state(find.byType(BunnyApprovalQueue));
    final first = queue.timer as Timer;
    int kept = 0;
    for (int i = 0; i < 10; i++) {
      await t.pumpWidget(page(0));
      if (identical(first, queue.timer)) kept++;
    }
    await t.pumpWidget(page(-10000));
    expect(first.isActive, false);
    final changed = queue.timer as Timer;
    expect(changed.isActive, true);
    await t.pumpWidget(const SizedBox());
    expect(changed.isActive, false);
    debugPrint('V9 deadline kept=$kept/10');
    expect(kept, 10);
  });
  testWidgets('repeated resumed signal does not move the sample deadline', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final p = BunnyPerformance(clock: () => 0);
    int n = 0;
    p.start(() => n++);
    await tick(t, 9000);
    p.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await tick(t, 1000);
    p.stop(disposing: true);
    debugPrint('V9 sample10=$n');
    expect(n, 2);
  });
  testWidgets('600s idle, 600s covered and thirty lifecycle resumes', (t) async {
    final c = _Meter();
    c.state['inbox']['active'] = false;
    await mount(t, c);
    c.log('startup');
    final alarms = <Timer>[];
    int live() => alarms.where((e) => e.isActive).length;
    void resume() => runZoned(
      () => visibility(t, true),
      zoneSpecification: ZoneSpecification(
        createTimer: (self, parent, zone, d, f) {
          final timer = parent.createTimer(zone, d, f);
          if (const [4, 8, 16, 30].contains(d.inSeconds) && d.inMilliseconds % 1000 == 0) alarms.add(timer);
          return timer;
        },
      ),
    );
    // Establish a 4s starting cadence, then measure only confirmed idle.
    c.state['inbox']['active'] = true;
    visibility(t, false);
    resume();
    await t.pump();
    c.log('prime');
    c.state['inbox']['active'] = false;

    for (int i = 0; i < 600; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(count(c, 'task/inbox'), 23);
    debugPrint('V9 idle inboxTimers=${live()}');
    expect(live(), 1);
    c.log('idle');
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    nav.push(cover());
    await t.pumpAndSettle();
    for (int i = 0; i < 600; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(c.calls, isEmpty);
    debugPrint('V9 covered inboxTimers=${live()}');
    expect(live(), 0);
    c.log('covered');
    nav.pop();
    await t.pumpAndSettle();
    for (int i = 0; i < 30; i++) {
      visibility(t, false);
      await t.pump(const Duration(seconds: 10));
      resume();
      await t.pump();
      expect(live(), 1);
      expect(count(c, 'state'), i + 1);
      expect(count(c, 'task/inbox'), i + 1);
    }
    expect(c.peak.values, everyElement(1));
    debugPrint('V9 resume inboxTimers=${live()}');
    c.log('resume30');
    await t.pumpWidget(const SizedBox());
    expect(live(), 0);
  });
  testWidgets('nonopaque cover does not wake an empty inbox timer every four seconds', (t) async {
    final c = _Meter();
    await mount(t, c);
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    final timers = <Timer>[];
    int fired = 0;
    visibility(t, false);
    runZoned(
      () => visibility(t, true),
      zoneSpecification: ZoneSpecification(
        createTimer: (self, parent, zone, d, f) {
          if (d != const Duration(seconds: 4)) return parent.createTimer(zone, d, f);
          final timer = parent.createTimer(zone, d, () {
            fired++;
            f();
          });
          timers.add(timer);
          return timer;
        },
      ),
    );
    await t.pump();
    expect(timers.where((e) => e.isActive), hasLength(1));
    c.log('beforeModal');
    nav.push(cover(opaque: false));
    await t.pumpAndSettle();
    await tick(t, 600000);
    final hiddenFired = fired;
    final hidden = timers.where((e) => e.isActive).length;
    debugPrint('V9 modal fired=$fired active=$hidden');
    expect(count(c, 'task/inbox'), 0);
    nav.pop();
    await t.pumpAndSettle();
    await tick(t, 4000);
    expect(count(c, 'task/inbox'), greaterThanOrEqualTo(1));
    expect(hiddenFired, 0);
    expect(hidden, 0);
  });
  testWidgets('slow progress across cover returns without a retry timer while pending', (t) async {
    final c = _Meter();
    c.state['active'] = {'id': 'run-1', 'progress': 0, 'read': true};
    final slow = Completer<void>();
    c.handler = (a, b) async {
      if (a == 'progress') await slow.future;
      return {};
    };
    await mount(t, c);
    await tick(t, 350);
    final dynamic home = t.state(find.byType(BunnyHome));
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    nav.push(cover());
    await tick(t, 1);
    nav.pop();
    await tick(t, 1);
    await tick(t, 3000);
    final retry = (home.pollTimer as Timer?)?.isActive ?? false;
    slow.complete();
    await tick(t, 1);
    debugPrint('V9 slow retryTimer=$retry readsAt1ms=${count(c, "progress")} peak=${c.peak}');
    expect(c.peak['progress'], 1);
    expect(retry, false);
    expect(count(c, 'progress'), 2);
  });
  testWidgets('late state cannot bridge history behind another full screen', (t) async {
    final c = _Meter();
    c.state['messages'] = [
      {'id': 'a', 'role': 'user', 'text': 'original'},
    ];
    await mount(t, c);
    c.log('beforeBridge');
    final gate = Completer<void>();
    c.handler = (action, body) async {
      if (action == 'state' && !gate.isCompleted) {
        await gate.future;
        return {
          ...c.state,
          '__handled__': true,
          'nextCursor': 'older',
          'messages': [
            {'id': 'b', 'role': 'assistant', 'text': 'stale'},
          ],
        };
      }
      return {};
    };
    visibility(t, false);
    visibility(t, true);
    await t.pump();
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    nav.push(cover());
    await t.pumpAndSettle();
    gate.complete();
    await tick(t, 1);
    final hidden = count(c, 'history');
    nav.pop();
    await tick(t, 1);
    await tick(t, 1);
    debugPrint('V9 bridge hiddenHistory=$hidden state=${count(c, "state")} peak=${c.peak}');
    expect(hidden, 0);
    expect(count(c, 'state'), 2);
    expect(c.peak['state'], 1);
  });
  testWidgets('a state read from before the latest pause cannot mask completion', (t) async {
    final c = _Meter();
    await mount(t, c);
    c.log('beforeSlow');
    final slow = Completer<void>();
    c.handler = (a, b) async {
      if (a != 'state' || slow.isCompleted) return {};
      final old = {...c.state, '__handled__': true};
      await slow.future;
      return old;
    };
    visibility(t, false);
    visibility(t, true);
    await t.pump();
    visibility(t, false);
    c.state['messages'] = [
      {'id': 'done', 'role': 'assistant', 'text': 'Recovered result'},
    ];
    visibility(t, true);
    await t.pump();
    slow.complete();
    await tick(t, 1);
    await t.pump();
    debugPrint('V9 stale ${totals(c)} peak=${c.peak}');
    expect(c.peak['state'], 1);
    expect(count(c, 'state'), 2);
    expect(find.byKey(const Key('bunny.bubble.done')), findsOneWidget);
  });
  testWidgets('sidebar bursts serialize and coalesce after cover', (t) async {
    final c = _Meter();
    final gate = Completer<void>();
    c.handler = (a, b) async {
      if (a == 'tasks') await gate.future;
      return {};
    };
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyTaskSidebar(
            settings: await memorySettings(),
            call: c.call,
            onOpenTask: (_) async {},
            onOpenLibrary: () async {},
          ),
        ),
      ),
    );
    await t.pump();
    final state = t.state<BunnyTaskSidebarState>(find.byType(BunnyTaskSidebar));
    final nav = Navigator.of(state.context);
    for (int i = 0; i < 3; i++) {
      unawaited(state.reload());
      await t.pump();
    }
    nav.push(cover());
    await t.pumpAndSettle();
    unawaited(state.reload());
    await t.pump();
    gate.complete();
    await t.pump();
    final hidden = count(c, 'tasks');
    nav.pop();
    await t.pumpAndSettle();
    debugPrint('V9 sidebar beforeReturn=$hidden total=${count(c, "tasks")} peak=${c.peak}');
    expect(hidden, 1);
    expect(c.peak['tasks'], 1);
    expect(count(c, 'tasks'), 2);
  });
  testWidgets('late MMX job waits for visibility before the state follow-up', (t) async {
    final slow = Completer<String>();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    int polls = 0, reads = 0;
    final m = t.binding.defaultBinaryMessenger;
    m.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      if (call.method == 'mmxPoll') {
        polls++;
        return slow.future;
      }
      reads++;
      return {
        'voice': 'v',
        'jobs': polls == 0 ? ['job'] : [],
      };
    });
    addTearDown(() => m.setMockMethodCallHandler(BunnyMmx.channel, null));
    await t.pumpWidget(bunnyApp(const BunnyMmxPage()));
    await t.pumpAndSettle();
    await tick(t, 15000);
    expect(polls, 1);
    final dynamic state = t.state(find.byType(BunnyMmxPage));
    visibility(t, false);
    slow.complete('Success');
    await tick(t, 100);
    final hidden = reads;
    expect(state.timer, isNull);
    visibility(t, true);
    await tick(t, 1);
    await tick(t, 30000);
    debugPrint('V9 mmx hiddenReads=$hidden total=$reads polls=$polls');
    expect(hidden, 1);
    expect(reads, 2);
    expect(polls, 1);
  });
  for (final terminal in ['completed', 'cancelled']) {
    testWidgets('task $terminal and teardown stop polling', (t) async {
      int n = 0;
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'job',
            call: (a, [b]) async {
              final data = page('job');
              if (++n > 1) data['task']['state'] = terminal;
              return data;
            },
          ),
        ),
      );
      await t.pump();
      await tick(t, 650);
      await tick(t, 60000);
      await t.pumpWidget(const SizedBox());
      await tick(t, 60000);
      debugPrint('V9 $terminal task=$n');
      expect(n, 2);
    });
  }
  testWidgets('new permission reaches a streaming reader without a state refresh', (t) async {
    final c = _Meter();
    c.state['active'] = {'id': 'run-1', 'progress': 0, 'read': true, 'widgetDraft': 'first'};
    c.state['inbox']['active'] = true;
    await mount(t, c);
    c.log('beforeStream');
    await tick(t, 1800);
    c.state['active']['widgetDraft'] = 'second';
    c.state['inbox'] = pending(1);
    await tick(t, 2200);
    expect(find.byKey(const Key('bunny.task.request.allow.p0')), findsOneWidget);
    expect(count(c, 'task/inbox'), 1);
    expect(count(c, 'state'), 0);
    expect(c.peak.values, everyElement(1));
    c.log('streamApproval');
    await t.pumpWidget(const SizedBox());
    await tick(t, 60000);
    expect(c.calls, isEmpty);
  });
  testWidgets('interrupted initial state still arms the inbox exactly once', (t) async {
    final c = _Meter();
    final gate = Completer<void>();
    c.handler = (a, b) async {
      if (a == 'state') await gate.future;
      return {};
    };
    await mount(t, c);
    visibility(t, false);
    visibility(t, true);
    await t.pump();
    gate.complete();
    await tick(t, 1);
    expect(count(c, 'task/inbox'), 1);
    await tick(t, 4000);
    expect(count(c, 'task/inbox'), 2);
    expect(c.peak.values, everyElement(1));
    c.log('firstResume');
  });
  testWidgets('authorized streaming turn keeps terminal detection in background', (t) async {
    final c = _Meter();
    final files = FakeLocalFiles()
      ..pickQueue.add(
        BunnyAttachment(
          name: 'test.pdf',
          mime: 'application/pdf',
          kind: BunnyAttachmentKind.file,
          size: 12,
          localFileId: 'lf_Abcdefgh_1234',
        ),
      );
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings(), localFiles: files)));
    await t.pumpAndSettle();
    for (final k in ['bunny.attach', 'bunny.attach.file']) {
      await t.tap(find.byKey(Key(k)));
      await t.pumpAndSettle();
    }
    await t.enterText(find.byKey(const Key('bunny.draft')), 'send');
    await t.pump();
    c.state['active'] = {'id': 'run-1', 'progress': 0, 'read': true, 'widgetDraft': 'stream'};
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    await t.pump();
    expect(files.authorized, isNotEmpty);
    c.log('grant');
    visibility(t, false);
    await tick(t, 350);
    c.state['active'] = null;
    await tick(t, 350);
    await tick(t, 4000);
    expect(files.calls.where((x) => x.$1 == 'endTurn'), hasLength(1));
    expect(count(c, 'progress'), 2);
    expect(count(c, 'task/inbox'), 0);
    c.log('local');
    visibility(t, true);
    await t.pump();
  });
}
