// SPDX-License-Identifier: AGPL-3.0-only
// Phase 2: bypass, manual takeover, account switch, stale completions and ID reuse.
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

int _taskPermissionCount(ControlledBunnyClient c) =>
    c.started.where((e) => e.action == 'task/permission').length;

void main() {
  testWidgets('v17-s2-06 bypass auto-grants task bash once; task browser on main-owned browser waits', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    final messenger = t.binding.defaultBinaryMessenger;
    final ubuntuCalls = <MethodCall>[];
    final browserCalls = <MethodCall>[];
    const ubuntuChannel = MethodChannel('bunny/ubuntu');
    messenger.setMockMethodCallHandler(ubuntuChannel, (call) async {
      ubuntuCalls.add(call);
      if (call.method == 'automatic') return {'approved': true};
      return {};
    });
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      browserCalls.add(call);
      return true;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(ubuntuChannel, null);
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
    final bashId = 'v17p2-bypass-bash';
    final webId = 'v17p2-bypass-web';
    final bashReq = permRequest(bashId, action: 'bash', question: '运行任务 B 的 bash 命令', version: 5);
    final webReq = permRequest(webId, action: 'browser', question: v17BrowserQuestion, version: 6);
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'bypassPermissions',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-main',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'read': true,
        'progress': 1,
      },
      'inbox': v17Inbox([bashReq, webReq], scope: 'acct-a', active: true),
    });
    c.handler = (action, body) async {
      if (action == 'task/permission') {
        return {
          '__handled__': true,
          ...?body,
          'requestId': body?['requestId'],
          'status': 'answered',
          'decision': body?['decision'],
        };
      }
      return {};
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final automaticCalls = ubuntuCalls.where((call) => call.method == 'automatic').toList();
    expect(automaticCalls.length, 1);
    final autoArgs = Map<String, dynamic>.from(automaticCalls.single.arguments as Map);
    expect(autoArgs['session'], 'task-b');
    expect(autoArgs['id'], bashId);
    expect(autoArgs['mode'], 'bypassPermissions');
    expect(browserCalls.where((call) => call.method == 'browserApprove'), isEmpty);
    final permissionCalls = c.calls.where((entry) => entry.$1 == 'task/permission').toList();
    expect(permissionCalls.length, 1);
    final bashBody = Map<String, dynamic>.from(permissionCalls.single.$2!);
    expect(bashBody['requestId'], bashId);
    expect(bashBody['sessionId'], 'task-b');
    expect(bashBody['version'], 5);
    expect(bashBody['decision'], 'allow');
    expect(bashBody['automaticMode'], 'bypassPermissions');
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    expect(restoreFinder, findsOneWidget);
    expect(find.textContaining('任务待处理 · 1'), findsOneWidget);
    await t.tap(restoreFinder);
    await t.pump();
    final webAllow = find.byKey(Key('bunny.task.request.allow.$webId'));
    expect(webAllow, findsOneWidget);
    for (var i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(c.calls.where((entry) => entry.$1 == 'task/permission').length, 1);
    expect(ubuntuCalls.where((call) => call.method == 'automatic').length, 1);
    expect(browserCalls.where((call) => call.method == 'browserApprove'), isEmpty);
    v17Emit('phase2_bypass', {
      'clock': 'virtual',
      'mode': 'bypassPermissions',
      'browserForegroundTask': BunnyBrowser.mainOwner,
      'ubuntuAutomaticCalls': automaticCalls
          .map((call) => Map<String, dynamic>.from(call.arguments as Map))
          .toList(),
      'taskPermissionCalls': permissionCalls.length,
      'bashBody': bashBody,
      'browserApproveCalls': browserCalls.where((call) => call.method == 'browserApprove').length,
      'remainingWebManualVisible': webAllow.evaluate().isNotEmpty,
      'remainingWebTaskSession': 'task-b',
    });
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));
  });

  testWidgets('v17-s2-07 manual takeover blocks browser auto grant; clearing manual grants once', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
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
    final id = 'v17p2-manual-web';
    final webReq = permRequest(id, action: 'browser', question: v17BrowserQuestion, version: 7);
    BunnyBrowser.state.value = {
      'task': 'task-b',
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
      'manual': true,
    };
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'bypassPermissions',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'main working'},
      ],
      'inbox': v17Inbox([webReq], scope: 'acct-a', active: true),
    });
    c.handler = (action, body) async {
      if (action == 'task/permission') {
        return {
          '__handled__': true,
          ...?body,
          'requestId': body?['requestId'],
          'status': 'answered',
          'decision': body?['decision'],
        };
      }
      return {};
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    for (var i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final allowDuringManual = find.byKey(Key('bunny.task.request.allow.$id')).evaluate().isNotEmpty;
    expect(allowDuringManual, isTrue);
    expect(browserCalls.where((call) => call.method == 'browserApprove'), isEmpty);
    expect(c.calls.where((entry) => entry.$1 == 'task/permission'), isEmpty);
    BunnyBrowser.state.value = {
      ...BunnyBrowser.state.value!,
      'manual': false,
    };
    for (var i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final approvals = browserCalls.where((call) => call.method == 'browserApprove').toList();
    final permissionCalls = c.calls.where((entry) => entry.$1 == 'task/permission').toList();
    expect(approvals.length, 1);
    expect(permissionCalls.length, 1);
    final args = Map<String, dynamic>.from(approvals.single.arguments as Map);
    expect(args['task'], 'task-b');
    expect(args['id'], id);
    expect(args['question'], v17BrowserQuestion);
    expect(args['automatic'], isTrue);
    final body = Map<String, dynamic>.from(permissionCalls.single.$2!);
    expect(body['requestId'], id);
    expect(body['sessionId'], 'task-b');
    expect(body['version'], 7);
    expect(body['decision'], 'allow');
    expect(body['automaticMode'], 'bypassPermissions');
    for (var i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(c.calls.where((entry) => entry.$1 == 'task/permission').length, 1);
    v17Emit('phase2_manual_takeover', {
      'clock': 'virtual',
      'allowVisibleDuringManual': allowDuringManual,
      'browserApproveDuringManual': 0,
      'approvalCallsDuringManual': 0,
      'afterManualCleared': {
        'browserApproveArgs': args,
        'taskPermissionBody': body,
        'taskPermissionCallsTotal': c.calls.where((entry) => entry.$1 == 'task/permission').length,
      },
    });
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));
  });

  testWidgets('v17-s2-08 manual takeover while automatic browser grant is in flight revokes once, no execution', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    final messenger = t.binding.defaultBinaryMessenger;
    final gate = Completer<bool>();
    final browserCalls = <MethodCall>[];
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      browserCalls.add(call);
      if (call.method == 'browserApprove') return gate.future;
      return true;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    final id = 'v17p2-takeover-inflight';
    final webReq = permRequest(id, action: 'browser', question: v17BrowserQuestion, version: 8);
    BunnyBrowser.state.value = {
      'task': 'task-b',
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
      'manual': false,
    };
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'bypassPermissions',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'main working'},
      ],
      'inbox': v17Inbox([webReq], scope: 'acct-a', active: true),
    });
    c.handler = (action, body) async {
      if (action == 'task/permission') {
        return {
          '__handled__': true,
          ...?body,
          'requestId': body?['requestId'],
          'status': 'answered',
          'decision': body?['decision'],
        };
      }
      return {};
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(browserCalls.where((call) => call.method == 'browserApprove').length, 1);
    expect(c.calls.where((entry) => entry.$1 == 'task/permission'), isEmpty);
    BunnyBrowser.state.value = {...BunnyBrowser.state.value!, 'manual': true};
    gate.complete(true);
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final methods = browserCalls
        .map((call) => call.method)
        .where((method) => method == 'browserApprove' || method == 'browserRevoke')
        .toList();
    expect(methods, ['browserApprove', 'browserRevoke']);
    expect(c.calls.where((entry) => entry.$1 == 'task/permission'), isEmpty);
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(browserCalls.where((call) => call.method == 'browserApprove').length, 1);
    expect(c.calls.where((entry) => entry.$1 == 'task/permission'), isEmpty);
    v17Emit('phase2_takeover_inflight', {
      'clock': 'virtual',
      'browserMethods': methods,
      'taskPermissionCalls': c.calls.where((entry) => entry.$1 == 'task/permission').length,
      'retryApproveCalls': browserCalls.where((call) => call.method == 'browserApprove').length,
    });
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));
  });

  testWidgets('v17-s2-09 stale inbox response from old account is dropped; new account request shown', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = null;
    final oldId = 'v17p2-old-owner';
    final newId = 'v17p2-new-owner';
    final oldReq = permRequest(oldId, taskId: 'task-a', question: '旧账号审批');
    final newReq = permRequest(newId, taskId: 'task-b', question: '新账号审批');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'permission': 'default',
      'messages': [
        {'id': 'm-a', 'role': 'assistant', 'text': 'account A'},
      ],
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    final h = await _openControlled(t, c);
    inbox0.complete(v17Inbox(const [], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    expect(h.messages.single['id'], 'm-a');

    final oldInbox = c.defer('task/inbox');
    await t.pump(const Duration(seconds: 4));
    expect(c.started.where((e) => e.action == 'task/inbox').length, 2);
    c.state['historyScope'] = 'acct-b';
    c.state['messages'] = [
      {'id': 'm-b', 'role': 'assistant', 'text': 'account B'},
    ];
    c.state['inbox'] = v17Inbox([newReq], scope: 'acct-b', active: true);
    final newInbox = c.defer('task/inbox');
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    for (var i = 0; i < 10 && h.messages.single['id'] != 'm-b'; i++) {
      await t.pump();
    }
    expect(h.messages.single['id'], 'm-b');
    oldInbox.complete(v17Inbox([oldReq], scope: 'acct-a', active: true));
    await t.pump(const Duration(milliseconds: 1));
    await t.pump();
    await t.pump();
    expect(c.started.where((e) => e.action == 'task/inbox').length, 3);
    newInbox.complete(v17Inbox([newReq], scope: 'acct-b', active: true));
    final oldBubble = find.byKey(Key('bunny.task.inbox.bubble.$oldId'));
    final newBubble = find.byKey(Key('bunny.task.inbox.bubble.$newId'));
    await v17PumpUntil(t, () => newBubble.evaluate().isNotEmpty);
    expect(newBubble, findsOneWidget);
    expect(oldBubble, findsNothing);
    final newAllow = find.byKey(Key('bunny.task.request.allow.$newId'));
    expect(newAllow, findsOneWidget);
    expect(find.byKey(Key('bunny.task.request.allow.$oldId')), findsNothing);
    expect(_taskPermissionCount(c), 0);
    v17Emit('phase2_stale_inbox_owner', {
      'clock': 'virtual',
      'staleAccountRequestVisible': oldBubble.evaluate().isNotEmpty,
      'newAccountRequestVisible': newBubble.evaluate().isNotEmpty,
      'newAccountAllowVisible': newAllow.evaluate().isNotEmpty,
      'currentMessages': h.messages.map((m) => m['id']).toList(),
      'inboxCalls': c.started.where((e) => e.action == 'task/inbox').length,
      'approvalCalls': _taskPermissionCount(c),
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-10 old in-flight task approval completion after account switch does not touch new account', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    addTearDown(() {
      BunnyBrowser.state.value = null;
      BunnyBrowser.queue.value = null;
    });
    BunnyBrowser.state.value = null;
    final oldId = 'v17p2-cross-old';
    final newId = 'v17p2-cross-new';
    final oldReq = permRequest(oldId, taskId: 'task-a', question: '旧账号待审批');
    final newReq = permRequest(newId, taskId: 'task-b', question: '新账号待审批');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'permission': 'default',
      'messages': [
        {'id': 'm-a', 'role': 'assistant', 'text': 'account A'},
      ],
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    final h = await _openControlled(t, c);
    inbox0.complete(v17Inbox([oldReq], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    final oldAllow = find.byKey(Key('bunny.task.request.allow.$oldId'));
    expect(oldAllow, findsOneWidget);
    final oldDecision = c.defer('task/permission');
    await t.tap(oldAllow);
    await t.pump();
    await t.pump();
    expect(_taskPermissionCount(c), 1);
    final oldBody = Map<String, dynamic>.from(
      c.started.firstWhere((e) => e.action == 'task/permission').body!,
    );
    expect(oldBody['requestId'], oldId);
    expect(oldBody['sessionId'], 'task-a');
    expect(oldBody['decision'], 'allow');

    c.state['historyScope'] = 'acct-b';
    c.state['messages'] = [
      {'id': 'm-b', 'role': 'assistant', 'text': 'account B'},
    ];
    c.state['inbox'] = v17Inbox([newReq], scope: 'acct-b', active: true);
    final resumeAt = t.binding.clock.now();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final newAllow = find.byKey(Key('bunny.task.request.allow.$newId'));
    for (var i = 0; i < 12; i++) {
      await t.pump();
      if (newAllow.evaluate().isNotEmpty && h.messages.single['id'] == 'm-b') break;
    }
    // The first inbox response on resume races the account-binding state read and
    // is dropped by the scope-epoch guard; the next 4s poll delivers account B.
    if (newAllow.evaluate().isEmpty) {
      await t.pump(const Duration(seconds: 4));
      await t.pump();
      await t.pump();
    }
    expect(newAllow, findsOneWidget);
    final newAccountVisibleAt = t.binding.clock.now();
    expect(oldAllow, findsNothing);
    expect(_taskPermissionCount(c), 1);

    oldDecision.complete({
      'requestId': oldId,
      'sessionId': 'task-a',
      'status': 'answered',
      'decision': 'allow',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    final oldClosed = ApprovalLedger.shared.closed(oldId);
    final newClosed = ApprovalLedger.shared.closed(newId);
    final newStillVisible = newAllow.evaluate().isNotEmpty;
    expect(oldClosed, isTrue);
    expect(newClosed, isFalse);
    expect(newStillVisible, isTrue);
    expect(_taskPermissionCount(c), 1);
    expect(h.messages.single['id'], 'm-b');
    v17Emit('phase2_old_completion_cross_account', {
      'clock': 'virtual',
      'oldBody': oldBody,
      'resumeToNewAccountVisibleMs': newAccountVisibleAt.difference(resumeAt).inMilliseconds,
      'oldClosed': oldClosed,
      'newClosed': newClosed,
      'newAccountCardStillVisible': newStillVisible,
      'oldAccountCardVisible': oldAllow.evaluate().isNotEmpty,
      'taskPermissionCalls': _taskPermissionCount(c),
      'currentMessages': h.messages.map((m) => m['id']).toList(),
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('v17-s2-11 [counterexample] same requestId in new account hidden by process-global ledger', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    final messenger = t.binding.defaultBinaryMessenger;
    final ubuntuCalls = <MethodCall>[];
    const ubuntuChannel = MethodChannel('bunny/ubuntu');
    messenger.setMockMethodCallHandler(ubuntuChannel, (call) async {
      ubuntuCalls.add(call);
      if (call.method == 'automatic') return {'approved': true};
      return {};
    });
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async => true);
    addTearDown(() {
      messenger.setMockMethodCallHandler(ubuntuChannel, null);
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
    final reusedId = 'v17p2-reused-id';
    final controlId = 'v17p2-control-id';
    final reqA = permRequest(reusedId, taskId: 'task-a', action: 'write_file', question: '账号 A 的旧审批');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'permission': 'default',
      'messages': [
        {'id': 'm-a', 'role': 'assistant', 'text': 'account A'},
      ],
      'inbox': v17Inbox(const [], scope: 'acct-a', active: true),
    });
    final inbox0 = c.defer('task/inbox');
    final h = await _openControlled(t, c);
    inbox0.complete(v17Inbox([reqA], scope: 'acct-a', active: true));
    await t.pump();
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.approvals.restore')));
    await t.pump();
    final aAllow = find.byKey(Key('bunny.task.request.allow.$reusedId'));
    expect(aAllow, findsOneWidget);
    final aDecision = c.defer('task/permission');
    await t.tap(aAllow);
    await t.pump();
    await t.pump();
    expect(_taskPermissionCount(c), 1);
    final aBody = Map<String, dynamic>.from(
      c.started.firstWhere((e) => e.action == 'task/permission').body!,
    );
    expect(aBody['sessionId'], 'task-a');
    aDecision.complete({
      'requestId': reusedId,
      'sessionId': 'task-a',
      'status': 'answered',
      'decision': 'allow',
    });
    await t.pump();
    await t.pump();
    await t.pump();
    expect(ApprovalLedger.shared.closed(reusedId), isTrue);

    final reqSameB = permRequest(
      reusedId,
      taskId: 'task-b',
      action: 'bash',
      question: '账号 B 复用同一 requestId',
      version: 9,
    );
    final reqControl = permRequest(
      controlId,
      taskId: 'task-b',
      action: 'bash',
      question: '账号 B 对照审批',
      version: 10,
    );
    c.state['historyScope'] = 'acct-b';
    c.state['permission'] = 'bypassPermissions';
    c.state['messages'] = [
      {'id': 'm-b', 'role': 'assistant', 'text': 'account B'},
    ];
    c.state['inbox'] = v17Inbox([reqSameB, reqControl], scope: 'acct-b', active: true);
    final bControlDecision = c.defer('task/permission');
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump(const Duration(seconds: 4));
    for (var i = 0; i < 12 && _taskPermissionCount(c) < 2; i++) {
      await t.pump();
    }
    final bControlStarted = _taskPermissionCount(c) == 2;
    if (bControlStarted) {
      final controlBody = Map<String, dynamic>.from(
        c.started.where((e) => e.action == 'task/permission').elementAt(1).body!,
      );
      expect(controlBody['requestId'], controlId);
      expect(controlBody['sessionId'], 'task-b');
      expect(controlBody['automaticMode'], 'bypassPermissions');
      bControlDecision.complete({
        'requestId': controlId,
        'sessionId': 'task-b',
        'status': 'answered',
        'decision': 'allow',
      });
      await t.pump();
      await t.pump();
      await t.pump();
    }
    final automaticCalls = ubuntuCalls.where((call) => call.method == 'automatic').toList();
    final sameCard = find.byKey(Key('bunny.task.request.allow.$reusedId'));
    final restoreFinder = find.byKey(const Key('bunny.approvals.restore'));
    final bubbleFinder = find.byKey(Key('bunny.task.inbox.bubble.$reusedId'));
    final sameAccountBCalls = c.started
        .where((e) => e.action == 'task/permission' && e.body?['sessionId'] == 'task-b')
        .length;
    expect(h.messages.single['id'], 'm-b');
    expect(_taskPermissionCount(c), 2);
    expect(sameAccountBCalls, 1);
    expect(sameCard.evaluate().isNotEmpty, isFalse);
    expect(restoreFinder.evaluate().isNotEmpty, isFalse);
    expect(bubbleFinder.evaluate().isNotEmpty, isFalse);
    expect(automaticCalls.map((call) => (call.arguments as Map)['id']).toList(), [controlId]);
    final automaticIds = automaticCalls.map((call) => (call.arguments as Map)['id']).toList();
    v17Emit('phase2_counterexample_request_id_reuse', {
      'clock': 'virtual',
      'counterexample': true,
      'summary': 'process-global ApprovalLedger.closed(requestId) hides a new account request that reuses a resolved id; automatic bypass dispatch is blocked too',
      'resolvedAccountARequestId': reusedId,
      'closedAfterAccountA': true,
      'accountBReusedId': reusedId,
      'accountBControlId': controlId,
      'automaticIdsForAccountB': automaticIds,
      'taskPermissionCallsForAccountB': sameAccountBCalls,
      'controlRequestExecuted': bControlStarted,
      'sameIdCardVisible': sameCard.evaluate().isNotEmpty,
      'restoreButtonVisible': restoreFinder.evaluate().isNotEmpty,
      'chatBubbleVisible': bubbleFinder.evaluate().isNotEmpty,
    });
    await t.pumpWidget(const SizedBox());
  });
}
