// SPDX-License-Identifier: AGPL-3.0-only
// Phase 2: approvals while main chat is working and the browser is foreground.
import 'dart:async';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import 'phase2_support.dart';
import 'v17_support.dart';

Future<BunnyHomeState> _openControlled(
  WidgetTester t,
  ControlledBunnyClient c,
) async {
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
  await t.pump();
  await t.pump();
  await t.pump();
  return t.state(find.byType(BunnyHome));
}

void main() {
  testWidgets('v17-s2-01 browser foreground: 2 approvals + report, focus, deny/allow once', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    final messenger = t.binding.defaultBinaryMessenger;
    final browserCalls = <MethodCall>[];
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      browserCalls.add(call);
      return true;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    final denyId = 'v17p2-core-deny';
    final allowId = 'v17p2-core-allow';
    final reqDeny = permRequest(denyId, action: 'write_file', question: '写入任务 B 的输出文件');
    final reqAllow = permRequest(allowId, action: 'browser', question: v17BrowserQuestion, version: 4);
    final reportMsg = {
      'id': 'report-1',
      'role': 'assistant',
      'text': '',
      'taskReport': {
        'reportKey': 'rk-phase2',
        'taskId': 'task-b',
        'title': '任务 B 汇报',
        'state': 'completed',
        'createdAtMs': 2000,
      },
    };
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-main',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 1,
      },
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    await t.pump();
    expect(c.started.where((e) => e.action == 'task/inbox').length, 1);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();

    await t.enterText(find.byKey(const Key('bunny.draft')), 'main draft');
    await t.showKeyboard(find.byKey(const Key('bunny.draft')));
    await t.pump();
    final focusBefore = v17DraftHasFocus(t);
    expect(focusBefore, isTrue);

    final arrival = t.binding.clock.now();
    c.state['messages'] = [
      {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      reportMsg,
    ];
    c.state['inbox'] = v17Inbox(
      [reqDeny, reqAllow],
      reportTotal: 1,
      reportLatestAtMs: 2000,
      scope: 'acct-a',
      active: true,
    );
    final inbox1 = c.defer('task/inbox');
    await t.pump(const Duration(seconds: 4));
    expect(c.started.where((e) => e.action == 'task/inbox').length, 2);
    final pollStarted = c.started.last.at;
    final pollWaitMs = pollStarted.difference(arrival).inMilliseconds;
    final responseAt = t.binding.clock.now();
    inbox1.complete(v17Inbox(
      [reqDeny, reqAllow],
      reportTotal: 1,
      reportLatestAtMs: 2000,
      scope: 'acct-a',
      active: true,
    ));
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    final restoreFrames = await v17PumpUntil(t, () => restoreFinder.evaluate().isNotEmpty);
    final restoreVisibleAt = t.binding.clock.now();
    final reportFinder = find.byKey(const Key('bunny.task.report.rk-phase2'));
    final reportFrames = await v17PumpUntil(t, () => reportFinder.evaluate().isNotEmpty);
    final totalArrivalToVisibleMs = restoreVisibleAt.difference(arrival).inMilliseconds;
    final responseToRestoreMs = restoreVisibleAt.difference(responseAt).inMilliseconds;
    expect(restoreFrames, lessThanOrEqualTo(3));
    expect(reportFrames, lessThanOrEqualTo(4));
    expect(restoreFinder, findsOneWidget);
    expect(reportFinder, findsOneWidget);
    expect(find.textContaining('任务待处理 · 2'), findsOneWidget);
    expect(find.byKey(Key('bunny.task.request.allow.$denyId')), findsNothing);
    expect(find.byKey(Key('bunny.task.request.allow.$allowId')), findsNothing);
    final bubbleWhileBrowser = find.byKey(Key('bunny.task.inbox.bubble.$denyId')).evaluate().isNotEmpty;
    expect(bubbleWhileBrowser, isFalse);
    final draftAfterArrival = v17DraftHasFocus(t);
    final focusAfterArrival = v17FocusType();
    expect(draftAfterArrival, isTrue);
    expect(c.started.where((e) => e.action == 'task/permission'), isEmpty);

    await t.tap(restoreFinder);
    await t.pump();
    final denyBtn = find.byKey(Key('bunny.task.request.deny.$denyId'));
    expect(denyBtn, findsOneWidget);
    final focusAfterExpand = v17DraftHasFocus(t);

    final denyCall = c.defer('task/permission');
    await t.tap(denyBtn);
    await t.pump();
    await t.pump();
    expect(c.started.where((e) => e.action == 'task/permission').length, 1);
    final denyStarted = c.started.firstWhere((e) => e.action == 'task/permission');
    final denyBody = Map<String, dynamic>.from(denyStarted.body!);
    expect(denyBody['requestId'], denyId);
    expect(denyBody['sessionId'], 'task-b');
    expect(denyBody['version'], 3);
    expect(denyBody['decision'], 'deny');
    expect(denyBody.containsKey('automaticMode'), isFalse);
    expect(ApprovalLedger.shared.busy(denyId), isTrue);
    final submittingVisible = find.byKey(const Key('bunny.approval.submitting')).evaluate().isNotEmpty;
    expect(submittingVisible, isTrue);
    expect(find.byKey(Key('bunny.task.request.deny.$denyId')), findsNothing);
    denyCall.complete({
      'requestId': denyId,
      'sessionId': 'task-b',
      'status': 'answered',
      'decision': 'deny',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    expect(ApprovalLedger.shared.closed(denyId), isTrue);
    expect(c.started.where((e) => e.action == 'task/permission').length, 1);
    final restoreAfterDeny = find.byKey(const Key('bunny.approvals.restore')).evaluate().isNotEmpty;
    if (restoreAfterDeny) {
      await t.tap(find.byKey(const Key('bunny.approvals.restore')));
      await t.pump();
    }
    final allowBtn = find.byKey(Key('bunny.task.request.allow.$allowId'));
    expect(allowBtn, findsOneWidget);

    final allowCall = c.defer('task/permission');
    await t.tap(allowBtn);
    final allowFrames = await v17PumpUntil(
      t,
      () => c.started.where((e) => e.action == 'task/permission').length >= 2,
      maxFrames: 8,
    );
    expect(allowFrames, lessThanOrEqualTo(6));
    final allowStarted = c.started.where((e) => e.action == 'task/permission').elementAt(1);
    final allowBody = Map<String, dynamic>.from(allowStarted.body!);
    expect(allowBody['requestId'], allowId);
    expect(allowBody['sessionId'], 'task-b');
    expect(allowBody['version'], 4);
    expect(allowBody['decision'], 'allow');
    expect(allowBody.containsKey('automaticMode'), isFalse);
    final browserApprovals =
        browserCalls.where((call) => call.method == 'browserApprove').toList();
    expect(
      browserApprovals.length,
      1,
      reason: browserCalls
          .map((call) => '${call.method}:${call.arguments}')
          .join(' | '),
    );
    final browserArgs = Map<String, dynamic>.from(browserApprovals.single.arguments as Map);
    expect(browserApprovals.single.method, 'browserApprove');
    expect(browserArgs['task'], 'task-b');
    expect(browserArgs['id'], allowId);
    expect(browserArgs['question'], v17BrowserQuestion);
    expect(browserArgs.containsKey('automatic'), isFalse);
    allowCall.complete({
      'requestId': allowId,
      'sessionId': 'task-b',
      'status': 'answered',
      'decision': 'allow',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    expect(ApprovalLedger.shared.closed(allowId), isTrue);
    expect(find.byKey(Key('bunny.task.request.allow.$allowId')), findsNothing);
    expect(find.byKey(const Key('bunny.approvals.restore')), findsNothing);
    expect(c.started.where((e) => e.action == 'task/permission').length, 2);

    final callsBeforeReplay = c.started.where((e) => e.action == 'task/permission').length;
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    await t.pump();
    final replayCalls = c.started.where((e) => e.action == 'task/permission').length - callsBeforeReplay;
    expect(replayCalls, 0);
    expect(find.byKey(const Key('bunny.approvals.restore')), findsNothing);
    expect(reportFinder, findsOneWidget);
    final draftTextAfter = t.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text;
    final draftAfterAll = v17DraftHasFocus(t);
    v17Emit('phase2_core_flow', {
      'clock': 'virtual',
      'scenario': 'browser_foreground_2_approvals_1_report',
      'arrivalToRestoreVisibleMs': totalArrivalToVisibleMs,
      'pollWaitMs': pollWaitMs,
      'responseToRestoreMs': responseToRestoreMs,
      'responseToRestoreFrames': restoreFrames,
      'responseToReportFrames': reportFrames,
      'windowDuringPoll': {
        'draftFocusedBefore': focusBefore,
        'draftFocusedAfterArrival': draftAfterArrival,
        'primaryFocusAfterArrival': focusAfterArrival,
        'draftFocusedAfterExpand': focusAfterExpand,
        'draftFocusedAfterAll': draftAfterAll,
        'draftTextPreserved': draftTextAfter == 'main draft',
      },
      'collapsedWithTwo': true,
      'bubbleWhileBrowser': bubbleWhileBrowser,
      'refoldAfterFirstResolved': restoreAfterDeny,
      'submittingIndicatorVisible': submittingVisible,
      'denyBody': denyBody,
      'allowBody': allowBody,
      'browserApproveCalls': browserApprovals.map((call) => {
            'method': call.method,
            'args': Map<String, dynamic>.from(call.arguments as Map),
          }).toList(),
      'otherBotSettingsChannelMethods': browserCalls
          .where((call) => call.method != 'browserApprove')
          .map((call) => call.method)
          .toList(),
      'taskPermissionCalls': c.started.where((e) => e.action == 'task/permission').length,
      'replayCalls': replayCalls,
      'closed': {
        'deny': ApprovalLedger.shared.closed(denyId),
        'allow': ApprovalLedger.shared.closed(allowId),
      },
      'reportVisibleAfterReplay': reportFinder.evaluate().isNotEmpty,
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-02 settings cover + lock + back: no inbox while covered, 4s after back, once', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    final id = 'v17p2-settings';
    final req = permRequest(id, action: 'write_file', question: '写入任务 B 输出');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-main',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 1,
      },
      'inbox': v17Inbox(const [], scope: 'acct-a', active: false),
    });
    final inbox0 = c.defer('task/inbox');
    await _openControlled(t, c);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: false));
    await t.pump();
    await t.pump();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'settings draft');
    await t.showKeyboard(find.byKey(const Key('bunny.draft')));
    await t.pump();
    final focusBeforeSettings = v17DraftHasFocus(t);
    expect(focusBeforeSettings, isTrue);

    await t.tap(find.byKey(const Key('bunny.preferences')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const Key('bunny.preferences.sections')), findsOneWidget);
    final inboxBeforeCover = c.started.where((e) => e.action == 'task/inbox').length;
    final approvalsBeforeCover = c.started.where((e) => e.action == 'task/permission').length;

    final arrivalAt = t.binding.clock.now();
    c.state['inbox'] = v17Inbox([req], scope: 'acct-a', active: false);
    await t.pump(const Duration(seconds: 2));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump(const Duration(seconds: 3));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump(const Duration(seconds: 5));
    final inboxWhileCovered = c.started.where((e) => e.action == 'task/inbox').length - inboxBeforeCover;
    final approvalsWhileCovered = c.started.where((e) => e.action == 'task/permission').length - approvalsBeforeCover;
    expect(inboxWhileCovered, 0);
    expect(approvalsWhileCovered, 0);

    final backInbox = c.defer('task/inbox');
    final beforeBack = c.started.where((e) => e.action == 'task/inbox').length;
    await t.binding.handlePopRoute();
    final backAt = t.binding.clock.now();
    await t.pump();
    var waited = 0;
    DateTime? fetchAt;
    while (waited < 120) {
      await t.pump(const Duration(milliseconds: 50));
      waited++;
      if (c.started.where((e) => e.action == 'task/inbox').length > beforeBack) {
        fetchAt = c.started.last.at;
        break;
      }
    }
    expect(fetchAt, isNotNull);
    final backToFetchMs = fetchAt!.difference(backAt).inMilliseconds;
    final responseAt = t.binding.clock.now();
    backInbox.complete(v17Inbox([req], scope: 'acct-a', active: false));
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    final restoreFrames = await v17PumpUntil(t, () => restoreFinder.evaluate().isNotEmpty);
    final visibleAt = t.binding.clock.now();
    final responseToVisibleMs = visibleAt.difference(responseAt).inMilliseconds;
    final arrivalToVisibleMs = visibleAt.difference(arrivalAt).inMilliseconds;
    expect(restoreFrames, lessThanOrEqualTo(3));
    expect(restoreFinder, findsOneWidget);
    expect(find.textContaining('任务待处理 · 1'), findsOneWidget);
    final draftFocusAfterReturn = v17DraftHasFocus(t);
    final focusAfterReturn = v17FocusType();

    await t.tap(restoreFinder);
    await t.pump();
    final denyBtn = find.byKey(Key('bunny.task.request.deny.$id'));
    expect(denyBtn, findsOneWidget);
    final denyCall = c.defer('task/permission');
    await t.tap(denyBtn);
    await t.pump();
    await t.pump();
    final denyCalls = c.started.where((e) => e.action == 'task/permission').length;
    expect(denyCalls, 1);
    final denyBody = Map<String, dynamic>.from(
      c.started.firstWhere((e) => e.action == 'task/permission').body!,
    );
    expect(denyBody['sessionId'], 'task-b');
    expect(denyBody['decision'], 'deny');
    expect(denyBody.containsKey('automaticMode'), isFalse);
    denyCall.complete({
      'requestId': id,
      'sessionId': 'task-b',
      'status': 'answered',
      'decision': 'deny',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    final closed = ApprovalLedger.shared.closed(id);
    expect(closed, isTrue);
    expect(find.byKey(Key('bunny.task.request.allow.$id')), findsNothing);
    v17Emit('phase2_settings_lock_back', {
      'clock': 'virtual',
      'settingsCovered': true,
      'lockWhileCovered': true,
      'focusBeforeSettings': focusBeforeSettings,
      'draftFocusedAfterReturn': draftFocusAfterReturn,
      'primaryFocusAfterReturn': focusAfterReturn,
      'inboxCallsWhileCovered': inboxWhileCovered,
      'approvalsWhileCovered': approvalsWhileCovered,
      'backToFetchMs': backToFetchMs,
      'responseToVisibleMs': responseToVisibleMs,
      'responseToVisibleFrames': restoreFrames,
      'arrivalToVisibleMs': arrivalToVisibleMs,
      'denyBody': denyBody,
      'taskPermissionCalls': denyCalls,
      'closedAfterDeny': closed,
    });
    await t.pumpWidget(const SizedBox());
  });


  testWidgets('v17-s2-02b settings cover with active workers keeps polling; pending card immediate on return', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    final id = 'v17p2-settings-active';
    final req = permRequest(id, action: 'write_file', question: '写入任务 B 输出（活跃工作者）');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-main',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 1,
      },
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    await _openControlled(t, c);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'active settings draft');
    await t.showKeyboard(find.byKey(const Key('bunny.draft')));
    await t.pump();
    expect(v17DraftHasFocus(t), isTrue);

    await t.tap(find.byKey(const Key('bunny.preferences')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const Key('bunny.preferences.sections')), findsOneWidget);
    final inboxBeforeCover = c.started.where((e) => e.action == 'task/inbox').length;
    final arrivalAt = t.binding.clock.now();
    c.state['inbox'] = v17Inbox([req], scope: 'acct-a', active: true);
    await t.pump(const Duration(seconds: 4));
    final pollsAfterFirst = c.started.where((e) => e.action == 'task/inbox').length - inboxBeforeCover;
    expect(pollsAfterFirst, 1);
    await t.pump(const Duration(seconds: 4));
    final pollsAfterSecond = c.started.where((e) => e.action == 'task/inbox').length - inboxBeforeCover;
    expect(pollsAfterSecond, 2);
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    expect(restoreFinder.evaluate().isNotEmpty, isFalse);

    final backAt = t.binding.clock.now();
    await t.binding.handlePopRoute();
    await t.pump();
    var frames = 0;
    while (frames < 20 && restoreFinder.evaluate().isEmpty) {
      await t.pump(const Duration(milliseconds: 50));
      frames++;
    }
    final visibleAt = t.binding.clock.now();
    expect(restoreFinder, findsOneWidget);
    final returnToVisibleMs = visibleAt.difference(backAt).inMilliseconds;
    final arrivalToVisibleMs = visibleAt.difference(arrivalAt).inMilliseconds;
    final inboxAfterReturn = c.started.where((e) => e.action == 'task/inbox').length - inboxBeforeCover;

    await t.tap(restoreFinder);
    await t.pump();
    final denyBtn = find.byKey(Key('bunny.task.request.deny.$id'));
    expect(denyBtn, findsOneWidget);
    final denyCall = c.defer('task/permission');
    await t.tap(denyBtn);
    await t.pump();
    await t.pump();
    final denyCalls = c.started.where((e) => e.action == 'task/permission').length;
    expect(denyCalls, 1);
    final denyBody = Map<String, dynamic>.from(
      c.started.firstWhere((e) => e.action == 'task/permission').body!,
    );
    denyCall.complete({
      'requestId': id,
      'sessionId': 'task-b',
      'status': 'answered',
      'decision': 'deny',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    v17Emit('phase2_settings_lock_back_workers_active', {
      'clock': 'virtual',
      'settingsCovered': true,
      'workersActive': true,
      'inboxPollsWhileCovered': pollsAfterSecond,
      'inboxPollsFirst4s': pollsAfterFirst,
      'inboxPollsTotalAtReturn': inboxAfterReturn,
      'arrivalToVisibleMs': arrivalToVisibleMs,
      'returnToVisibleMs': returnToVisibleMs,
      'returnToVisibleFrames50ms': frames,
      'denyBody': denyBody,
      'taskPermissionCalls': denyCalls,
      'closedAfterDeny': ApprovalLedger.shared.closed(id),
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-03 lock/unlock: request arrives paused, immediate resume refresh, once', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    final id = 'v17p2-lock';
    final req = permRequest(id, action: 'write_file', question: '锁屏期间到达的任务 B 审批');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-main',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 1,
      },
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    await _openControlled(t, c);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'lock draft');
    await t.showKeyboard(find.byKey(const Key('bunny.draft')));
    await t.pump();
    expect(v17DraftHasFocus(t), isTrue);

    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    final inboxBeforeLock = c.started.where((e) => e.action == 'task/inbox').length;
    final arrivalAt = t.binding.clock.now();
    c.state['inbox'] = v17Inbox([req], scope: 'acct-a', active: true);
    await t.pump(const Duration(seconds: 6));
    final inboxWhilePaused = c.started.where((e) => e.action == 'task/inbox').length - inboxBeforeLock;
    expect(inboxWhilePaused, 0);
    expect(c.started.where((e) => e.action == 'task/permission'), isEmpty);

    final resumeInbox = c.defer('task/inbox');
    final beforeResume = c.started.where((e) => e.action == 'task/inbox').length;
    final resumeAt = t.binding.clock.now();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump();
    final resumeCalls = c.started.where((e) => e.action == 'task/inbox').length - beforeResume;
    expect(resumeCalls, 1);
    final fetchAt = c.started.last.at;
    final resumeToFetchMs = fetchAt.difference(resumeAt).inMilliseconds;
    final responseAt = t.binding.clock.now();
    resumeInbox.complete(v17Inbox([req], scope: 'acct-a', active: true));
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    final restoreFrames = await v17PumpUntil(t, () => restoreFinder.evaluate().isNotEmpty);
    final visibleAt = t.binding.clock.now();
    expect(restoreFrames, lessThanOrEqualTo(3));
    expect(restoreFinder, findsOneWidget);
    final draftAfterArrival = v17DraftHasFocus(t);
    final focusAfterArrival = v17FocusType();

    await t.tap(restoreFinder);
    await t.pump();
    final denyBtn = find.byKey(Key('bunny.task.request.deny.$id'));
    expect(denyBtn, findsOneWidget);
    final denyCall = c.defer('task/permission');
    await t.tap(denyBtn);
    await t.pump();
    await t.pump();
    expect(c.started.where((e) => e.action == 'task/permission').length, 1);
    final denyBody = Map<String, dynamic>.from(
      c.started.firstWhere((e) => e.action == 'task/permission').body!,
    );
    expect(denyBody['sessionId'], 'task-b');
    expect(denyBody['decision'], 'deny');
    expect(denyBody.containsKey('automaticMode'), isFalse);
    denyCall.complete({
      'requestId': id,
      'sessionId': 'task-b',
      'status': 'answered',
      'decision': 'deny',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    v17Emit('phase2_lock_unlock', {
      'clock': 'virtual',
      'inboxCallsWhilePaused': inboxWhilePaused,
      'resumeInboxCalls': resumeCalls,
      'resumeToFetchMs': resumeToFetchMs,
      'responseToVisibleMs': visibleAt.difference(responseAt).inMilliseconds,
      'responseToVisibleFrames': restoreFrames,
      'arrivalToVisibleMs': visibleAt.difference(arrivalAt).inMilliseconds,
      'draftFocusedAfterArrival': draftAfterArrival,
      'primaryFocusAfterArrival': focusAfterArrival,
      'denyBody': denyBody,
      'taskPermissionCalls': c.started.where((e) => e.action == 'task/permission').length,
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-04 expiry hides pending request without execution (real wall clock)', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    final id = 'v17p2-expire';
    final deadline = DateTime.now().millisecondsSinceEpoch + 2500;
    final req = permRequest(
      id,
      action: 'write_file',
      question: '将过期的任务 B 审批',
      expiresAt: deadline,
    );
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'inbox': v17Inbox([req], scope: 'acct-a', active: true),
    });
    final mountStart = DateTime.now().millisecondsSinceEpoch;
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    await t.pump();
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    expect(restoreFinder, findsOneWidget);
    await t.tap(restoreFinder);
    await t.pump();
    final allowFinder = find.byKey(Key('bunny.task.request.allow.$id'));
    final allowVisibleBeforeExpiry = allowFinder.evaluate().isNotEmpty;
    expect(allowVisibleBeforeExpiry, isTrue);
    final remainingRealMs = deadline - DateTime.now().millisecondsSinceEpoch;
    if (remainingRealMs > 0) {
      await t.runAsync(() async {
        await Future<void>.delayed(Duration(milliseconds: remainingRealMs + 150));
      });
    }
    await t.pump(const Duration(seconds: 3));
    await t.pump();
    await t.pump();
    final restoreAfterExpiry = find.byKey(const Key('bunny.approvals.restore')).evaluate().isNotEmpty;
    final allowAfterExpiry = allowFinder.evaluate().isNotEmpty;
    expect(restoreAfterExpiry, isFalse);
    expect(allowAfterExpiry, isFalse);
    expect(c.calls.where((e) => e.$1 == 'task/permission'), isEmpty);
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    await t.pump();
    expect(c.calls.where((e) => e.$1 == 'task/permission'), isEmpty);
    v17Emit('phase2_expiry', {
      'clock': 'real_wall_for_deadline_and_virtual_timer_fire',
      'deadlineMsFromMount': deadline - mountStart,
      'remainingRealWaitMs': remainingRealMs,
      'allowVisibleBeforeExpiry': allowVisibleBeforeExpiry,
      'restoreAfterExpiry': restoreAfterExpiry,
      'allowAfterExpiry': allowAfterExpiry,
      'approvalCalls': c.calls.where((e) => e.$1 == 'task/permission').length,
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-05 lost inbox response keeps pending card and retries in 4s; recovery removes it', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = null;
    final id = 'v17p2-lost';
    final req = permRequest(id, action: 'write_file', question: '收件箱丢失重试');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'permission': 'default',
      'messages': const [],
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    await _openControlled(t, c);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    c.state['inbox'] = v17Inbox([req], scope: 'acct-a', active: true);
    final poll1 = c.defer('task/inbox');
    await t.pump(const Duration(seconds: 4));
    poll1.complete(v17Inbox([req], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    final cardFinder = find.byKey(Key('bunny.task.request.allow.$id'));
    expect(cardFinder, findsOneWidget);

    final failAt = t.binding.clock.now();
    final failInbox = c.defer('task/inbox');
    await t.pump(const Duration(seconds: 4));
    failInbox.completeError(StateError('inbox_lost'));
    await t.pump();
    await t.pump();
    final cardAfterLoss = cardFinder.evaluate().isNotEmpty;
    expect(cardAfterLoss, isTrue);
    expect(c.started.where((e) => e.action == 'task/permission'), isEmpty);

    c.state['inbox'] = v17Inbox(const [], scope: 'acct-a', active: true);
    final recoveryInbox = c.defer('task/inbox');
    await t.pump(const Duration(seconds: 4));
    final recoveryStarted = c.started.last.at;
    expect(recoveryStarted.difference(failAt).inMilliseconds, inInclusiveRange(7990, 8050));
    recoveryInbox.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    await t.pump();
    final cardAfterRecovery = cardFinder.evaluate().isNotEmpty;
    expect(cardAfterRecovery, isFalse);
    expect(find.byKey(const Key('bunny.approvals.restore')), findsNothing);
    v17Emit('phase2_lost_inbox', {
      'clock': 'virtual',
      'cardBeforeLoss': true,
      'cardAfterLoss': cardAfterLoss,
      'cardAfterRecovery': cardAfterRecovery,
      'failedPollToRecoveryPollMs': recoveryStarted.difference(failAt).inMilliseconds,
      'continuousNetworkErrors': false,
      'approvalCalls': c.started.where((e) => e.action == 'task/permission').length,
    });
    await t.pumpWidget(const SizedBox());
  });
}
