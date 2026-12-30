// SPDX-License-Identifier: AGPL-3.0-only
// Phase 1: real BunnyTaskDetailPage + controlled Futures (virtual time).
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import '../../../app/test/bots/bunny_tasks_test.dart' show detailResponse, taskDetail, taskEvent;
import 'v17_support.dart';

class _TaskCall {
  final handlers = <String, List<Completer<BunnyData>>>{};
  final starts = <({String action, BunnyData? body, DateTime at})>[];
  Future<BunnyData> Function(String action, BunnyData? body)? handler;
  late DateTime Function() now;

  Completer<BunnyData> defer(String action) {
    final c = Completer<BunnyData>();
    handlers.putIfAbsent(action, () => []).add(c);
    return c;
  }

  Future<BunnyData> call(String action, [BunnyData? body]) async {
    starts.add((action: action, body: body, at: now()));
    final queue = handlers[action];
    if (queue != null && queue.isNotEmpty) return queue.removeAt(0).future;
    if (handler != null) return handler!(action, body);
    return {};
  }

  int count(String action) => starts.where((e) => e.action == action).length;
}

BunnyData _runningTask({int latestSeq = 1, String state = 'running', bool interrupt = true}) => {
  ...taskDetail(id: 'task-1', state: state, latestSeq: latestSeq),
  if (interrupt) 'interruptVersion': 'v1',
};

Future<void> _mount(WidgetTester t, _TaskCall call, {String? focusRequest}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(600, 1600);
  addTearDown(t.view.reset);
  call.now = () => t.binding.clock.now();
  await t.pumpWidget(bunnyApp(BunnyTaskDetailPage(
    sessionId: 'task-1',
    settings: await memorySettings(),
    call: call.call,
    focusRequest: focusRequest,
  )));
  await t.pump();
  await t.pump();
}

void main() {
  testWidgets('task detail initial load 12s timeout shows retry and ignores late response', (t) async {
    final call = _TaskCall();
    final first = call.defer('task');
    await _mount(t, call);
    expect(find.byKey(const Key('bunny.task.loading')), findsOneWidget);
    expect(call.count('task'), 1);

    await t.pump(const Duration(milliseconds: 12000));
    await t.pump();
    final errorVisibleBeforeRetry = find.byKey(const Key('bunny.task.error')).evaluate().isNotEmpty;
    final retryVisible = find.byKey(const Key('bunny.task.retry')).evaluate().isNotEmpty;
    expect(errorVisibleBeforeRetry, isTrue);
    expect(retryVisible, isTrue);

    // No automatic retry timer while the task is null.
    await t.pump(const Duration(seconds: 20));
    final autoRetryCalls = call.count('task');
    expect(autoRetryCalls, 1);

    // Late result is dropped by Future.timeout.
    var builds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (element, initial) {
      if (element.widget is BunnyTaskDetailPage) builds++;
      old?.call(element, initial);
    };
    try {
      first.complete(detailResponse(_runningTask(), [
        taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'late', 'messageId': 'm1', 'turnId': 'r1'}),
      ]));
      await t.pump();
      await t.pump();
    } finally {
      debugOnRebuildDirtyWidget = old;
    }
    expect(builds, 0);
    expect(find.byKey(const Key('bunny.task.error')), findsOneWidget);

    // Manual retry issues one new read and renders the task.
    final second = call.defer('task');
    await t.tap(find.byKey(const Key('bunny.task.retry')));
    await t.pump();
    expect(call.count('task'), 2);
    second.complete(detailResponse(_runningTask(), [
      taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'recovered', 'messageId': 'm1', 'turnId': 'r1'}),
    ]));
    await t.pump();
    await t.pump();
    final recoveredObserved = find.byKey(const Key('bunny.task.error')).evaluate().isEmpty && find.text('汇总 CSV 并生成报告').evaluate().isNotEmpty;
    final errorVisibleAfterRetry = find.byKey(const Key('bunny.task.error')).evaluate().isNotEmpty;
    final manualCalls = call.count('task');
    expect(errorVisibleAfterRetry, isFalse);
    expect(find.text('汇总 CSV 并生成报告'), findsWidgets);

    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_initial_timeout', {
      'clock': 'virtual',
      'initialTaskCalls': 1,
      'timeoutMs': 12000,
      'errorVisibleBeforeRetry': errorVisibleBeforeRetry,
      'errorVisibleAfterRetry': errorVisibleAfterRetry,
      'autoRetryCallsAfter20s': autoRetryCalls,
      'lateUiBuilds': builds,
      'manualRetryTaskCalls': manualCalls,
      'recovered': recoveredObserved,
    });
  });

  testWidgets('task detail tail refresh timeout keeps last state and reschedules poll', (t) async {
    final call = _TaskCall();
    var initial = true;
    call.handler = (action, body) async {
      if (action != 'task') return {};
      if (initial) {
        initial = false;
        return detailResponse(_runningTask(), [
          taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'keep me', 'messageId': 'm1', 'turnId': 'r1'}),
        ]);
      }
      return {};
    };
    await _mount(t, call);
    expect(call.count('task'), 1);
    expect(find.text('keep me'), findsOneWidget);
    final tail2 = call.defer('task');
    final tail3 = call.defer('task');

    // Running without live content schedules the next tail read at 650ms.
    await t.pump(const Duration(milliseconds: 650));
    await t.pump();
    expect(call.count('task'), 2);
    expect(call.starts[1].body?['afterSeq'], 1);

    await t.pump(const Duration(milliseconds: 12000));
    await t.pump();
    // Timeout keeps last good task/timeline and schedules one next poll.
    expect(find.text('keep me'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.error')), findsNothing);
    expect(call.count('task'), 2);

    await t.pump(const Duration(milliseconds: 650));
    await t.pump();
    expect(call.count('task'), 3, reason: 'catch/finally reschedules poll after timeout');

    tail3.complete(detailResponse(_runningTask(), [
      taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'keep me', 'messageId': 'm1', 'turnId': 'r1'}),
    ]));
    await t.pump();
    await t.pump();
    expect(call.count('task'), 3);
    // Complete timed-out tail2 late; it must not trigger another render path.
    tail2.complete({});
    await t.pump();
    final keptObserved = find.text('keep me').evaluate().isNotEmpty;
    final errorObserved = find.byKey(const Key('bunny.task.error')).evaluate().isNotEmpty;
    final callsAfterReschedule = call.count('task');
    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_tail_timeout', {
      'clock': 'virtual',
      'initialTaskCalls': 1,
      'tailCallAtMs': 650,
      'timeoutMs': 12000,
      'taskCallsAtTimeout': 2,
      'taskCallsAfterReschedule': callsAfterReschedule,
      'reschedulePumpMs': 650,
      'lastGoodTimelineKept': keptObserved,
      'errorBannerShown': errorObserved,
    });
  });

  testWidgets('task detail explicit refresh 12s timeout shows retained-state error', (t) async {
    final call = _TaskCall();
    var initial = true;
    call.handler = (action, body) async {
      if (action != 'task') return {};
      if (initial) {
        initial = false;
        return detailResponse(_runningTask(), [
          taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'retained', 'messageId': 'm1', 'turnId': 'r1'}),
        ]);
      }
      return {};
    };
    await _mount(t, call);
    expect(find.text('retained'), findsOneWidget);
    final refresh = call.defer('task');
    await t.tap(find.byKey(const Key('bunny.task.refresh')));
    await t.pump();
    // Stop the tail poll timer is already cancelled by _load; refresh call is pending.
    final callsAfterTap = call.count('task');
    expect(callsAfterTap, 2);
    await t.pump(const Duration(milliseconds: 12000));
    await t.pump();
    expect(find.byKey(const Key('bunny.task.actionError')), findsOneWidget);
    expect(find.text('刷新失败，已保留上次状态。请核对后再操作。'), findsOneWidget);
    expect(find.text('retained'), findsOneWidget);
    refresh.complete({});
    await t.pump();
    final retainedErrorObserved = find.byKey(const Key('bunny.task.actionError')).evaluate().isNotEmpty;
    final retainedTextObserved = find.text('retained').evaluate().isNotEmpty;
    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_refresh_timeout', {
      'clock': 'virtual',
      'refreshTimeoutMs': 12000,
      'refreshCalls': callsAfterTap,
      'retainedStateErrorVisible': retainedErrorObserved,
      'lastGoodTimelineKept': retainedTextObserved,
    });
  });

  testWidgets('task detail stop 12s timeout sends stop once and reloads', (t) async {
    final call = _TaskCall();
    var taskReads = 0;
    call.handler = (action, body) async {
      if (action == 'task') {
        taskReads++;
        return detailResponse(_runningTask(), [
          taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'working', 'messageId': 'm1', 'turnId': 'r1'}),
        ]);
      }
      return {};
    };
    final stopReply = call.defer('task/stop');
    await _mount(t, call);
    expect(find.byKey(const Key('bunny.task.stop')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.task.stop')));
    await t.pump();
    expect(find.byKey(const Key('bunny.task.stop.dialog')), findsOneWidget);
    final readsBefore = taskReads;
    await t.tap(find.byKey(const Key('bunny.task.stop.confirm')));
    await t.pump();
    expect(call.count('task/stop'), 1);
    await t.pump(const Duration(seconds: 12));
    await t.pump();
    await t.pump();
    expect(find.byKey(const Key('bunny.task.actionError')), findsOneWidget);
    expect(find.text('停止结果未确认，请刷新核对'), findsOneWidget);
    expect(call.count('task/stop'), 1, reason: 'no automatic stop resend');
    expect(taskReads, greaterThan(readsBefore), reason: 'timeout triggers reload');

    // No delayed automatic resend after additional time.
    await t.pump(const Duration(seconds: 5));
    expect(call.count('task/stop'), 1);
    final stopErrorObserved = find.byKey(const Key('bunny.task.actionError')).evaluate().isNotEmpty;
    final stopCallsObserved = call.count('task/stop');
    stopReply.complete({});
    await t.pump();
    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_stop_timeout', {
      'clock': 'virtual',
      'stopTimeoutMs': 12000,
      'stopCalls': stopCallsObserved,
      'actionErrorVisible': stopErrorObserved,
      'reloadTriggered': taskReads > readsBefore,
      'reloadTaskReads': taskReads - readsBefore,
    });
  });

  testWidgets('task detail append 15s timeout sends append once and restores composer error', (t) async {
    final call = _TaskCall();
    call.handler = (action, body) async {
      if (action == 'task') {
        return detailResponse(_runningTask(), [
          taskEvent(seq: 1, type: 'message.assistant', payload: {'text': 'working', 'messageId': 'm1', 'turnId': 'r1'}),
        ]);
      }
      return {};
    };
    final appendReply = call.defer('task/append');
    await _mount(t, call);
    await t.enterText(find.byKey(const Key('bunny.task.append.field')), '追加一条');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.task.append.send')));
    await t.pump();
    expect(call.count('task/append'), 1);
    await t.pump(const Duration(seconds: 15));
    await t.pump();
    expect(find.byKey(const Key('bunny.task.actionError')), findsOneWidget);
    expect(call.count('task/append'), 1, reason: 'no automatic append resend');
    await t.pump(const Duration(seconds: 5));
    expect(call.count('task/append'), 1);
    final appendErrorObserved = find.byKey(const Key('bunny.task.actionError')).evaluate().isNotEmpty;
    final appendCallsObserved = call.count('task/append');
    appendReply.complete({});
    await t.pump();
    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_append_timeout', {
      'clock': 'virtual',
      'appendTimeoutMs': 15000,
      'appendCalls': appendCallsObserved,
      'actionErrorVisible': appendErrorObserved,
    });
  });

  testWidgets('task detail loadMore 12s timeout shows load-more error and resumes poll', (t) async {
    final call = _TaskCall();
    var reads = 0;
    call.handler = (action, body) async {
      if (action != 'task') return {};
      reads++;
      final after = body?['afterSeq'];
      if (after == null) {
        return detailResponse(_runningTask(latestSeq: 100), [], hasMore: true, nextCursor: 0);
      }
      if (after == 50) {
        return detailResponse(_runningTask(latestSeq: 100), [
          taskEvent(seq: 100, type: 'message.assistant', payload: {'text': 'tail', 'messageId': 'm100', 'turnId': 'r1'}),
        ], hasMore: true, nextCursor: 100);
      }
      return detailResponse(_runningTask(latestSeq: 100), [], hasMore: true, nextCursor: 100);
    };
    await _mount(t, call);
    expect(call.count('task'), 2);
    expect(find.byKey(const Key('bunny.task.loadMore')), findsOneWidget);
    final more = call.defer('task');
    await t.tap(find.byKey(const Key('bunny.task.loadMore')));
    await t.pump();
    expect(call.count('task'), 3);
    await t.pump(const Duration(milliseconds: 12000));
    await t.pump();
    expect(find.byKey(const Key('bunny.task.loadMoreError')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.loadMore')), findsOneWidget);
    // Catch schedules poll again.
    final before = call.count('task');
    await t.pump(const Duration(milliseconds: 700));
    await t.pump();
    final afterPollCount = call.count('task');
    expect(afterPollCount, greaterThan(before));
    final loadMoreErrorObserved = find.byKey(const Key('bunny.task.loadMoreError')).evaluate().isNotEmpty;
    more.complete({});
    await t.pump();
    await t.pumpWidget(const SizedBox());
    v17Emit('task_detail_loadmore_timeout', {
      'clock': 'virtual',
      'loadMoreTimeoutMs': 12000,
      'taskCallsBeforeLoadMore': 3,
      'loadMoreErrorVisible': loadMoreErrorObserved,
      'callsAfterPoll': afterPollCount,
      'pollResumed': afterPollCount > before,
    });
  });
}
