// SPDX-License-Identifier: AGPL-3.0-only
// Phase 1: real BunnyHome + controlled Futures (virtual time).
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import '../../../app/test/bots/bunny_tasks_test.dart' show taskInboxPayload, taskSummary;
import 'v17_support.dart';

Future<BunnyHomeState> _open(WidgetTester t, ControlledBunnyClient c) async {
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
  await t.pump();
  await t.pump();
  return t.state(find.byType(BunnyHome));
}

int _count(ControlledBunnyClient c, String action) =>
    c.started.where((e) => e.action == action).length;

void main() {
  testWidgets('task inbox timeout retries after 4s and late response writes no UI', (t) async {
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    final first = c.defer('task/inbox');
    final second = c.defer('task/inbox');
    final third = c.defer('task/inbox');
    final h = await _open(t, c);
    expect(_count(c, 'state'), 1);
    expect(_count(c, 'task/inbox'), 1);
    final t1 = c.started.firstWhere((e) => e.action == 'task/inbox').at;

    await t.pump(const Duration(milliseconds: 11900));
    expect(_count(c, 'task/inbox'), 1);
    await t.pump(const Duration(milliseconds: 200));
    expect(_count(c, 'task/inbox'), 1, reason: 'timeout at 12s resets timer to 4s');
    await t.pump(const Duration(milliseconds: 3800));
    expect(_count(c, 'task/inbox'), 1);
    await t.pump(const Duration(milliseconds: 300));
    expect(_count(c, 'task/inbox'), 2);
    final t2 = c.started.where((e) => e.action == 'task/inbox').toList()[1].at;
    final gap1 = t2.difference(t1).inMilliseconds;
    expect(gap1, inInclusiveRange(15800, 16250));

    // Second inbox call times out ~12s after start and retries ~4s later.
    await t.pump(const Duration(milliseconds: 11900));
    expect(_count(c, 'task/inbox'), 2);
    await t.pump(const Duration(milliseconds: 3900));
    expect(_count(c, 'task/inbox'), 3);
    final t3 = c.started.where((e) => e.action == 'task/inbox').toList()[2].at;
    final gap2 = t3.difference(t2).inMilliseconds;
    expect(gap2, inInclusiveRange(15800, 16250));

    // Late completion of the first timed-out read must not mutate UI.
    var builds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (element, initial) {
      if (element.widget is BunnyHome) builds++;
      old?.call(element, initial);
    };
    try {
      first.complete(taskInboxPayload([
        {
          'task': taskSummary(id: 'task-late', title: 'Late task', state: 'waiting_approval'),
          'request': {
            'requestId': 'late-1',
            'kind': 'permission',
            'status': 'pending',
            'permission': {'requestId': 'late-1', 'action': 'write_file', 'risk': 'high', 'expiresAt': 9999999999999},
          },
        },
      ]));
      await t.pump();
      await t.pump();
    } finally {
      debugOnRebuildDirtyWidget = old;
    }
    expect(builds, 0, reason: 'Future.timeout drops the late inbox result');
    final lateVisible = find.byKey(const Key('bunny.task.inbox.bubble.late-1')).evaluate().isNotEmpty;
    final failedAfterLate = h.failed;
    expect(lateVisible, isFalse);
    expect(failedAfterLate, isFalse);

    // Finish the remaining controlled futures so no timeout timer stays pending.
    final now = t.binding.clock.now();
    expect(now.isBefore(t3), isFalse);
    second.complete(taskInboxPayload([]));
    third.complete(taskInboxPayload([]));
    await t.pump();
    await t.pump();
    await t.pumpWidget(const SizedBox());
    v17Emit('home_inbox_timeout', {
      'clock': 'virtual',
      'inboxCalls': _count(c, 'task/inbox'),
      'gap1Ms': gap1,
      'gap2Ms': gap2,
      'timeoutConfiguredMs': 12000,
      'retryAfterTimeoutMs': gap1 - 12000,
      'lateResponseUiBuilds': builds,
      'lateRequestVisible': lateVisible,
      'failedAfterLate': failedAfterLate,
    });
  });

  testWidgets('progress timeout clears waiting/steer UI without killing runtime; retry restores stop and steer', (t) async {
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    c.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '继续工作'},
    ];
    final active = {'id': 'turn-main', 'sessionId': 'main', 'canSteer': true, 'read': true, 'progress': 0};
    c.state['active'] = active;
    final progress1 = c.defer('progress');
    final h = await _open(t, c);
    expect(_count(c, 'state'), 1);
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    await t.enterText(find.byKey(const Key('bunny.draft')), '追加引导');
    await t.pump();
    expect(find.byKey(const Key('bunny.steer')), findsOneWidget);

    // Progress poll fires 350ms after a successful load.
    await t.pump(const Duration(milliseconds: 400));
    expect(_count(c, 'progress'), 1);
    await t.pump(const Duration(milliseconds: 12000));
    await t.pump();

    final failedDuring = h.failed;
    final waitingDuring = h.waiting;
    final stopDuring = find.byKey(const Key('bunny.stop')).evaluate().isNotEmpty;
    final steerDuring = find.byKey(const Key('bunny.steer')).evaluate().isNotEmpty;
    final reconnectDuring = find.byKey(const Key('bunny.reconnect')).evaluate().isNotEmpty;
    expect(failedDuring, isTrue);
    expect(waitingDuring, isFalse);
    expect(stopDuring, isFalse);
    expect(steerDuring, isFalse);
    expect(reconnectDuring, isTrue);
    expect(_count(c, 'stop'), 0, reason: 'no automatic stop sent');
    expect(_count(c, 'send'), 0, reason: 'no automatic send/steer');

    // No automatic polling after failure.
    await t.pump(const Duration(seconds: 5));
    final progressAfter5s = _count(c, 'progress');
    final progressBeforeRetry = _count(c, 'progress');
    expect(progressAfter5s, 1);

    // Late completion of timed-out progress does not mutate UI.
    var lateBuilds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (element, initial) {
      if (element.widget is BunnyHome) lateBuilds++;
      old?.call(element, initial);
    };
    try {
      progress1.complete({'active': active});
      await t.pump();
      await t.pump();
    } finally {
      debugOnRebuildDirtyWidget = old;
    }
    expect(lateBuilds, 0);
    final failedAfterLate = h.failed;
    final stopAfterLate = find.byKey(const Key('bunny.stop')).evaluate().isNotEmpty;
    expect(failedAfterLate, isTrue);
    expect(stopAfterLate, isFalse);

    // Manual retry reloads state; server still reports active turn.
    await t.tap(find.byKey(const Key('bunny.reconnect')));
    await t.pump();
    await t.pump();
    await t.pump();
    final stateCallsAfterRetry = _count(c, 'state');
    final failedAfterRetry = h.failed;
    final waitingAfterRetry = h.waiting;
    final stopAfterRetry = find.byKey(const Key('bunny.stop')).evaluate().isNotEmpty;
    final steerAfterRetry = find.byKey(const Key('bunny.steer')).evaluate().isNotEmpty;
    expect(stateCallsAfterRetry, 2);
    expect(failedAfterRetry, isFalse);
    expect(waitingAfterRetry, isTrue);
    expect(stopAfterRetry, isTrue);
    expect(steerAfterRetry, isTrue);

    // Stop and steer work only after manual retry.
    String? steerRequest;
    c.handler = (action, body) async {
      if (action == 'send' && body?['steer'] is Map) {
        final steer = body!['steer'] as Map;
        steerRequest = steer['requestId'] as String?;
        return {
          '__handled__': true,
          'accepted': true,
          'requestId': steerRequest,
          'id': steer['id'],
          'sessionId': steer['sessionId'],
          'status': 'queued',
        };
      }
      if (action == 'stop') return {'__handled__': true};
      return {};
    };
    await t.tap(find.byKey(const Key('bunny.steer')));
    await t.pump();
    await t.pump();
    expect(_count(c, 'send'), 1);
    expect(steerRequest, isNotNull);
    expect(c.started.lastWhere((e) => e.action == 'send').body?['steer']['id'], 'turn-main');
    // _submitSteering reloads state after receipt; stop remains available.
    await t.pump();
    await t.pump();
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.stop')));
    await t.pump();
    expect(_count(c, 'stop'), 1);
    expect(c.started.lastWhere((e) => e.action == 'stop').body?['id'], 'turn-main');

    // Clear periodic progress poll from retry before disposing.
    await t.pumpWidget(const SizedBox());
    v17Emit('home_progress_timeout', {
      'clock': 'virtual',
      'progressCallsBeforeRetry': progressBeforeRetry,
      'progressCallsAfter5s': progressAfter5s,
      'stateCallsAfterRetry': stateCallsAfterRetry,
      'failedDuringTimeout': failedDuring,
      'waitingDuringTimeout': waitingDuring,
      'stopVisibleDuringTimeout': stopDuring,
      'steerVisibleDuringTimeout': steerDuring,
      'reconnectVisibleDuringTimeout': reconnectDuring,
      'lateResponseUiBuilds': lateBuilds,
      'failedAfterLateCompletion': failedAfterLate,
      'stopVisibleAfterLateCompletion': stopAfterLate,
      'runtimeActiveFacts': 'state.active != null; stopCallsBeforeRetry=0; sendCallsBeforeRetry=0',
      'stateActiveNotNull': c.state['active'] != null,
      'stopCalls': _count(c, 'stop'),
      'sendCalls': _count(c, 'send'),
      'manualRetryRestoredControls': stopAfterRetry && steerAfterRetry && !failedAfterRetry,
      'stopAndSteerUsableAfterRetry': _count(c, 'stop') == 1 && _count(c, 'send') == 1,
    });
  });
}
