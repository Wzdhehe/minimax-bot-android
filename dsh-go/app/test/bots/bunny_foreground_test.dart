// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_permission_panel_test.dart' show row;

const question = 'Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
Map<String, dynamic> web(String id) {
  final item = row(id);
  item['ask']['steps'][0]['question'] = question;
  item['ask']['permission']['action'] = 'browser';
  return item;
}

Map<String, dynamic> task(String id) => {
  'task': {'sessionId': 'worker', 'state': 'waiting_approval', 'title': 'Web'},
  'request': {...web(id)['ask'] as Map, 'requestId': 'perm_abcdefgh$id', 'kind': 'permission', 'version': 5},
};

void main() {
  for (final handback in [false, true]) {
    testWidgets('covered main route continues worker once, handback=$handback', (t) async {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final c = FakeBunnyClient();
      c.state['permission'] = 'bypassPermissions';
      c.state['inbox']['active'] = true;
      final log = <String>[];
      final messenger = t.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserApprove') log.add('grant:${call.arguments["task"]}');
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
      c.handler = (op, body) async {
        if (op == 'task/permission') {
          log.add('${body!["decision"]}:${body["version"]}');
          return {'__handled__': true, ...body, 'status': 'answered'};
        }
        return {};
      };
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final nav = Navigator.of(t.element(find.byType(BunnyHome)));
      unawaited(nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('settings')))));
      await t.pumpAndSettle();
      if (handback) {
        addTearDown(() => BunnyBrowser.state.value = null);
        BunnyBrowser.state.value = {'task': 'worker', 'manual': true};
      }
      c.state['inbox']['requests'] = [task(handback ? 'handback' : 'covered')];
      for (int i = 0; i < 3; i++) {
        await t.pump(const Duration(seconds: 5));
        await t.pump();
      }
      if (handback) {
        expect(log, isEmpty);
        BunnyBrowser.state.value = {'task': 'worker', 'manual': false};
        await t.pump();
        await t.pump();
      }
      expect(find.text('settings'), findsOneWidget);
      expect(log, ['grant:worker', 'allow:5']);
      nav.pop();
      await t.pumpAndSettle();
      expect(log.length, 2);
      await t.pumpWidget(const SizedBox());
    });
  }
  for (final reason in ['background', 'takeover', 'mode', 'dispose', 'removed']) {
    testWidgets('late browser grant is revoked on $reason without a retry', (t) async {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final c = FakeBunnyClient();
      c.state['permission'] = 'bypassPermissions';
      c.state['inbox']['requests'] = [task(reason)];
      final grant = Completer<bool>();
      final log = <String>[];
      final messenger = t.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserApprove') {
          log.add('open');
          return grant.future;
        }
        if (call.method == 'browserRevoke') log.add('revoke');
        return true;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
        BunnyBrowser.state.value = null;
      });
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      expect(log, ['open']);
      switch (reason) {
        case 'background':
          t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        case 'takeover':
          BunnyBrowser.state.value = {'manual': true, 'task': 'worker'};
        case 'mode':
          await t.tap(find.byKey(const Key('bunny.approvals.minimize')));
          await t.pumpAndSettle();
          await t.tap(find.byKey(const Key('bunny.permission')));
          await t.pumpAndSettle();
          await t.tap(find.byKey(const Key('bunny.permission.option.default')));
          await t.pumpAndSettle();
          expect(c.state['permission'], 'default');
        case 'dispose':
          await t.pumpWidget(const SizedBox());
        case 'removed':
          c.state['inbox']['requests'] = [];
          await t.pump(const Duration(seconds: 5));
          await t.pump();
      }
      grant.complete(true);
      await t.pump();
      expect(log, ['open', 'revoke']);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pump(const Duration(seconds: 5));
      await t.pump();
      expect(log, ['open', 'revoke']);
      expect(c.calls.where((x) => x.$1 == 'task/permission'), isEmpty);
      await t.pumpWidget(const SizedBox());
    });
  }

  testWidgets('a covered active main turn picks up a web grant without a visible card', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    c.state['permission'] = 'auto';
    c.state['active'] = {'id': 'old', 'progress': 0};
    final grants = <String>[];
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'browserApprove') grants.add(call.arguments['task']);
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
    c.handler = (op, body) async {
      if (op != 'send') return {};
      expect(body!['automaticMode'], 'auto');
      return {
        '__handled__': true,
        'accepted': true,
        'requestId': body['permission']['requestId'],
        'decision': 'allow',
        'id': 'next',
      };
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final nav = Navigator.of(t.element(find.byType(BunnyHome)));
    unawaited(nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('workbench')))));
    for (int i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    c.state['active'] = null;
    c.state['messages'] = [row('manualOld'), web('mainCovered')];
    for (int i = 0; i < 4; i++) {
      await t.pump(const Duration(seconds: 4));
    }
    expect(find.text('workbench'), findsOneWidget);
    expect(grants, [BunnyBrowser.mainOwner]);
    expect(c.calls.where((x) => x.$1 == 'send').single.$2?['askId'], 'mainCovered');
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('manual, stale and sensitive requests do not block independent generation and remembered Ubuntu', (
    t,
  ) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    c.state['permission'] = 'bypassPermissions';
    final media = task('media'), ubuntu = task('ubuntu'), expired = task('expired'), login = task('login');
    media['request']['permission']['action'] = 'mmx';
    media['request']['steps'][0]['question'] = 'MMX · image generate\nBlue sky\n将发送至 MiniMax，可能计费。是否允许？';
    ubuntu['request']['permission']['action'] = 'bash';
    ubuntu['request']['steps'][0]['question'] = 'Ubuntu';
    expired['request']['permission']['expiresAt'] = 1;
    login['request']['steps'][0]['question'] = question.replaceFirst('example.com', 'example.com/login');
    c.state['inbox']['requests'] = [expired, login, media, ubuntu, media];
    c.state['messages'] = [row('pendingManual')];
    final calls = <String>[];
    final messenger = t.binding.defaultBinaryMessenger;
    const guest = MethodChannel('bunny/ubuntu');
    messenger.setMockMethodCallHandler(guest, (call) async {
      calls.add(call.method);
      return {'approved': true};
    });
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'mmxState') return {'ready': true};
      if (call.method == 'mmxApprove' || call.method == 'browserApprove') calls.add(call.method);
      return true;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(guest, null);
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
    });
    c.handler = (op, body) async =>
        op == 'task/permission' ? {'__handled__': true, ...body!, 'status': 'answered'} : {};
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    for (int i = 0; i < 6; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(calls, unorderedEquals(['mmxApprove', 'automatic']));
    expect(
      c.calls.where((x) => x.$1 == 'task/permission').map((x) => x.$2!['requestId']),
      unorderedEquals(['perm_abcdefghmedia', 'perm_abcdefghubuntu']),
    );
    expect(c.sentBodies, isEmpty);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('only an explicitly unissued occupied grant is retried', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = FakeBunnyClient();
    c.state['permission'] = 'bypassPermissions';
    c.state['inbox']['requests'] = [task('contention')];
    final messenger = t.binding.defaultBinaryMessenger;
    var attempts = 0;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'browserApprove') {
        expect(call.arguments['automatic'], true);
        if (++attempts == 1) return 'occupied';
      }
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
    c.handler = (op, body) async =>
        op == 'task/permission' ? {'__handled__': true, ...body!, 'status': 'answered'} : {};
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    expect(attempts, 1);
    expect(c.calls.where((x) => x.$1 == 'task/permission'), isEmpty);
    for (int i = 0; i < 3; i++) {
      await t.pump(const Duration(seconds: 5));
    }
    expect(attempts, 2);
    expect(c.calls.where((x) => x.$1 == 'task/permission').single.$2?['automaticMode'], 'bypassPermissions');
    await t.pumpWidget(const SizedBox());
  });
  for (final main in [true, false]) {
    testWidgets('expiry after grant revokes once, no re-execution, main=$main', (t) async {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final c = FakeBunnyClient();
      c.state['permission'] = 'bypassPermissions';
      final key = main ? 'expiredMain' : 'expiredTask';
      if (main) {
        c.state['messages'] = [web(key)];
      } else {
        c.state['inbox']['requests'] = [task(key)];
      }
      final messenger = t.binding.defaultBinaryMessenger;
      final calls = <String>[];
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserApprove' || call.method == 'browserRevoke') calls.add(call.method);
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
      c.handler = (op, body) async {
        if (op == 'send' || op == 'task/permission') {
          calls.add(op);
          throw StateError('expired');
        }
        if (op == 'permission' && body?['op'] == 'receipt') {
          calls.add('receipt');
          return {'__handled__': true, 'requestId': body!['requestId'], 'accepted': false, 'outcome': 'expired'};
        }
        return {};
      };
      final settings = await memorySettings();
      for (int i = 0; i < 2; i++) {
        await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: settings)));
        for (int j = 0; j < 5; j++) {
          await t.pump(const Duration(seconds: 1));
        }
        await t.pumpWidget(const SizedBox());
      }
      expect(calls, ['browserApprove', main ? 'send' : 'task/permission', 'receipt', 'browserRevoke']);
    });
  }
}
