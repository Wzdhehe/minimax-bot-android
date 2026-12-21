// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/notify/notify_channel.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/bunny/bunny_art.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_schedules.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

class ScheduleClient extends FakeBunnyClient {
  final changes = <BunnyData>[];
  BunnyData? job;
  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    if (action != 'schedules') return super.call(action, body);
    if (body?['op'] == 'options') return {'models': state['models'], 'task': state['task']};
    if (body?['op'] == 'list')
      return {
        'items': [?job],
      };
    changes.add(body!);
    if (body['op'] == 'runNow') return job!;
    if (body['op'] == 'resume') {
      job = {...job!, 'disabled': false, 'status': 'ready', 'version': 4, 'nextAtMs': DateTime(2030).millisecondsSinceEpoch};
      return job!;
    }
    job = {
      ...body,
      'id': 'one',
      'version': 1,
      'status': 'ready',
      'nextAtMs': DateTime.now().millisecondsSinceEpoch + 60000,
    };
    return job!;
  }
}

class _Notices extends NotifyChannel {
  final stream = StreamController<NotifyTap>.broadcast();
  @override
  Future<NotifySystemStatus> status() async => const NotifySystemStatus();
  @override
  Stream<NotifyTap> get taps => stream.stream;
}

void main() {
  for (final status in ['submitted', 'reviewed']) {
    testWidgets('explicitly resume future runs after $status', (tester) async {
      final api = ScheduleClient()
        ..job = {
          'id': 'one',
          'version': 3,
          'status': status,
          'disabled': true,
          'kind': 'task',
          'prompt': 'Check mail',
          'scheduleType': 'cron',
          'schedule': '5 9 * * *',
          'timezone': 'Asia/Shanghai',
        };
      await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(PopupMenuButton<String>));
      await tester.pumpAndSettle();
      expect(find.text('立即执行'), findsNothing);
      await tester.tap(find.text('恢复'));
      await tester.pumpAndSettle();
      expect(api.changes.single, {'op': 'resume', 'id': 'one', 'version': 3});
      expect(find.text('待执行'), findsOneWidget);
    });
  }

  testWidgets('manual plan uses the task picker without changing global defaults', (tester) async {
    const channel = MethodChannel('dsh/app');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async => 'Asia/Shanghai');
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final api = ScheduleClient();
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    Future<void> press(Finder target) async {
      await tester.ensureVisible(target);
      await tester.pumpAndSettle();
      await tester.tap(target);
      await tester.pumpAndSettle();
    }

    await press(find.text('手动添加'));
    await tester.enterText(find.byKey(const Key('bunny.schedule.prompt')), 'daily review');
    await press(find.text('模型'));
    await press(find.byKey(const Key('bunny.model.option.task.p.MiniMax-M3')));
    expect(find.byKey(const Key('bunny.effort.slider')), findsOneWidget);
    await tester.tapAt(tester.getCenter(find.byKey(const Key('bunny.effort.high'))));
    await tester.pumpAndSettle();
    await press(find.byKey(const Key('bunny.model.confirm')));
    await press(find.byKey(const Key('bunny.schedule.save')));
    await press(find.text('确认'));
    expect(api.changes.single['model']['modelId'], 'MiniMax-M3');
    expect(api.changes.single['model']['effort'], 'high');
    expect(api.state['task'], isNull);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('run now targets the existing schedule by version', (tester) async {
    final api = ScheduleClient()
      ..job = {
        'id': 'one',
        'version': 2,
        'kind': 'reminder',
        'prompt': 'Check mail',
        'status': 'ready',
        'scheduleType': 'cron',
        'schedule': '5 9 * * *',
        'timezone': 'America/New_York',
        'nextAtMs': DateTime(2030, 4, 6, 21).millisecondsSinceEpoch,
      };
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    expect(find.text('编辑与改期'), findsOneWidget);
    await tester.tap(find.text('立即执行'));
    await tester.pumpAndSettle();
    expect(api.changes.single, {'op': 'runNow', 'id': 'one', 'version': 2});
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('lost run-now reply retries only reads and locks stale actions until refreshed', (tester) async {
    final ops = <String>[];
    await tester.pumpWidget(
      bunnyApp(
        BunnySchedulesPage(
          call: (action, [body]) async {
            final op = body!['op'] as String;
            ops.add(op);
            if (op != 'list') throw TimeoutException('reply lost');
            return {
              'items': [
                {
                  'id': 'daily',
                  'version': ops.length,
                  'kind': 'reminder',
                  'prompt': ops.length == 1 ? 'Before' : 'Updated',
                  'status': 'ready',
                  'scheduleType': 'cron',
                  'schedule': '5 9 * * *',
                  'timezone': 'UTC',
                  'nextAtMs': DateTime(2030).millisecondsSinceEpoch,
                },
              ],
            };
          },
          openTask: (_) async {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    final menu = find.byType(PopupMenuButton<String>);
    await tester.tap(menu);
    await tester.pumpAndSettle();
    await tester.tap(find.text('立即执行'));
    await tester.pumpAndSettle();
    expect(find.text('请刷新确认最新状态'), findsOneWidget);
    expect(tester.widget<PopupMenuButton<String>>(menu).enabled, isFalse);
    await tester.pump(const Duration(seconds: 12));
    await tester.pumpAndSettle();
    expect(ops, ['list', 'runNow', 'list']);
    expect(find.text('请刷新确认最新状态'), findsNothing);
    expect(find.text('Updated'), findsWidgets);
    expect(tester.widget<PopupMenuButton<String>>(menu).enabled, isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('editing a daily plan retains its wall time and named zone', (tester) async {
    final api = ScheduleClient()
      ..job = {
        'id': 'one',
        'version': 2,
        'kind': 'reminder',
        'prompt': 'Check mail',
        'status': 'ready',
        'scheduleType': 'cron',
        'schedule': '5 9 * * *',
        'timezone': 'America/New_York',
        'nextAtMs': DateTime(2030, 4, 6, 21).millisecondsSinceEpoch,
      };
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    expect(find.text('待执行'), findsOneWidget);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('编辑与改期'));
    await tester.pumpAndSettle();
    final save = find.byKey(const Key('bunny.schedule.save'));
    await tester.ensureVisible(save);
    await tester.tap(save);
    await tester.pumpAndSettle();
    expect(api.changes.single['timezone'], 'America/New_York');
    expect(api.changes.single['hour'], 9);
    expect(api.changes.single['minutes'], 5);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('editing a paused plan explains that saving will not resume it', (tester) async {
    final api = ScheduleClient()
      ..job = {
        'id': 'one',
        'version': 2,
        'kind': 'reminder',
        'prompt': 'Check mail',
        'status': 'paused',
        'disabled': true,
        'scheduleType': 'cron',
        'schedule': '5 9 * * *',
        'timezone': 'America/New_York',
        'nextAtMs': null,
      };
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    expect(find.text('暂停'), findsOneWidget);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('编辑与改期'));
    await tester.pumpAndSettle();
    expect(find.text('保存后仍保持暂停，手动恢复后才会执行。'), findsOneWidget);
    final save = find.byKey(const Key('bunny.schedule.save'));
    await tester.ensureVisible(save);
    await tester.tap(save);
    await tester.pumpAndSettle();
    expect(api.changes.single['timezone'], 'America/New_York');
    expect(api.changes.single['hour'], 9);
    expect(api.changes.single['minutes'], 5);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('foreground reminder opens its schedule without creating work', (tester) async {
    final api = ScheduleClient()
      ..job = {'id': 'daily', 'status': 'reminded', 'prompt': 'Review report', 'kind': 'reminder', 'timezone': 'UTC'};
    final notices = _Notices();
    addTearDown(notices.stream.close);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: api, notifications: notices, settings: await memorySettings())));
    await tester.pumpAndSettle();
    notices.stream.add(
      const NotifyTap(host: HostRef.local, sessionId: 'daily', kind: 'bunny.foreground.reminder', eventId: 'daily:1'),
    );
    await tester.pumpAndSettle();
    expect(find.text('定时提醒已到'), findsOneWidget);
    await tester.tap(find.text('查看计划'));
    await tester.pumpAndSettle();
    expect(find.text('Review report'), findsOneWidget);
    expect(api.changes, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('permission request needs a tap and denial offers settings', (tester) async {
    const channel = MethodChannel('dsh/notify');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'status') return {'enabled': false};
      return false;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: ScheduleClient().call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    expect(calls, ['status']);
    await tester.tap(find.text('开启通知'));
    await tester.pumpAndSettle();
    expect(calls, ['status', 'requestNotifications', 'status']);
    await tester.tap(find.text('前往系统设置'));
    await tester.pumpAndSettle();
    expect(calls.last, 'openSettings');
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('new schedule returns to Bunny without sending or overwriting the draft', (tester) async {
    const channel = MethodChannel('dsh/app');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => call.method == 'getTimeZoneId' ? 'Asia/Shanghai' : null,
    );
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final api = ScheduleClient();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: api, settings: await memorySettings())));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '已有草稿');
    await tester.tap(find.byKey(const Key('bunny.files')));
    await tester.pumpAndSettle();
    final home = find.byKey(const Key('bunny.drawer.home'));
    expect(tester.widget<BunnyArt>(find.descendant(of: home, matching: find.byType(BunnyArt))).avatar, isTrue);
    expect(find.descendant(of: home, matching: find.text('Bunny')), findsOneWidget);
    await tester.tap(find.text('定时任务'));
    await tester.pumpAndSettle();
    expect(find.text('暂无定时任务'), findsOneWidget);
    expect(find.text('在聊天中新建'), findsOneWidget);
    final add = tester.widget<FloatingActionButton>(find.byKey(const Key('bunny.schedule.add')));
    add.onPressed!();
    add.onPressed!();
    await tester.pumpAndSettle();
    expect(find.byType(BunnySchedulesPage), findsNothing);
    expect(api.changes, isEmpty);
    final draft = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(draft.focusNode!.hasFocus, isTrue);
    expect(draft.controller!.text, '已有草稿');
    expect(find.textContaining('告诉 Bunny'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('paused plan shows a compact title and a two-line preview', (tester) async {
    final detail = '按来源整理新闻并附上链接。' * 20;
    final api = ScheduleClient()
      ..job = {
        'id': 'digest',
        'kind': 'task',
        'status': 'paused',
        'title': '科技日报',
        'prompt': detail,
        'scheduleType': 'cron',
        'timezone': 'Asia/Shanghai',
      };
    await tester.pumpWidget(bunnyApp(BunnySchedulesPage(call: api.call, openTask: (_) async {})));
    await tester.pumpAndSettle();
    expect(find.text('暂停'), findsOneWidget);
    expect(tester.widget<Text>(find.text('科技日报')).maxLines, 1);
    expect(tester.widget<Text>(find.text(detail)).maxLines, 2);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('paused app skips list polling and refreshes once on return', (tester) async {
    var reads = 0;
    await tester.pumpWidget(
      bunnyApp(
        BunnySchedulesPage(
          call: (action, [body]) async {
            expect(body?['op'], 'list');
            reads++;
            return {'items': []};
          },
          openTask: (_) async {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pump(const Duration(seconds: 48));
    final backgroundReads = reads;
    for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pumpAndSettle();
    expect(backgroundReads, 1);
    expect(reads, 2);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a stalled list request does not queue more timer refreshes', (tester) async {
    final pending = Completer<BunnyData>();
    var calls = 0;
    await tester.pumpWidget(
      bunnyApp(
        BunnySchedulesPage(
          call: (action, [body]) {
            calls++;
            return pending.future;
          },
          openTask: (_) async {},
        ),
      ),
    );
    await tester.pump(const Duration(seconds: 48));
    pending.complete({'items': []});
    await tester.pumpAndSettle();
    expect(calls, 1);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('task history opens the assigned session without dispatching again', (tester) async {
    final api = ScheduleClient()
      ..job = {
        'id': 'daily',
        'status': 'submitted',
        'prompt': 'Report',
        'kind': 'task',
        'sessionId': 'w1',
        'timezone': 'UTC',
      };
    String? opened;
    await tester.pumpWidget(
      bunnyApp(
        BunnySchedulesPage(
          call: api.call,
          openTask: (id) async {
            opened = id;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('查看工作会话'));
    expect(opened, 'w1');
    expect(api.changes, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });
}
