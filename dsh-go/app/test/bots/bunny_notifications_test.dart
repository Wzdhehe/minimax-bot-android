// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_notifications.dart';
import 'package:dsh_app/notify/notify_channel.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

class _Taps extends NotifyChannel {
  final events = StreamController<NotifyTap>.broadcast();
  @override
  Future<NotifySystemStatus> status() async => const NotifySystemStatus();
  @override
  Stream<NotifyTap> get taps => events.stream;
}

void main() {
  testWidgets('notification switches persist independently and permission needs a tap', (tester) async {
    const bridge = MethodChannel('dsh/notify');
    final messenger = tester.binding.defaultBinaryMessenger;
    final options = {
      for (final key in ['chat', 'completed', 'failed', 'ask', 'permission', 'schedule']) key: true,
    };
    final calls = <MethodCall>[];
    var enabled = false;
    messenger.setMockMethodCallHandler(bridge, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'status':
          return {'enabled': enabled, 'attention': false, 'done': true};
        case 'requestNotifications':
          return enabled = true;
        case 'openSettings':
          return true;
        case 'setBunnyNoticeOption':
          options[call.arguments['category']] = call.arguments['enabled'];
          return options;
        case 'bunnyNoticeOptions':
          return options;
      }
      throw MissingPluginException();
    });
    addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
    Future<void> show() async {
      await tester.pumpWidget(bunnyApp(BunnyNotificationsPage(channel: NotifyChannel())));
      await tester.pumpAndSettle();
    }

    await show();
    expect(calls.map((c) => c.method), ['status', 'bunnyNoticeOptions']);
    await tester.tap(find.text('允许通知'));
    await tester.pumpAndSettle();
    expect(find.text('部分通知渠道已关闭'), findsOneWidget);
    await tester.tap(find.text('打开待处理通知设置'));
    expect(calls.last.arguments, {'channel': 'attention'});
    final done = find.byKey(const Key('bunny.notices.completed'));
    await tester.tap(done);
    await tester.pumpAndSettle();
    expect(options['completed'], isFalse);
    expect(options.values.where((v) => v), hasLength(5));
    await tester.pumpWidget(const SizedBox());
    await show();
    expect(tester.widget<SwitchListTile>(done).value, isFalse);
    await tester.ensureVisible(find.byKey(const Key('bunny.notices.schedule')));
    await tester.pumpAndSettle();
    expect(find.byType(SwitchListTile), findsNWidgets(6));
  });

  testWidgets('a tap retrieves the original reply and stale approvals never submit an action', (tester) async {
    final api = FakeBunnyClient();
    api.handler = (action, body) async {
      if (action != 'notifications') return {};
      return {
        '__handled__': true,
        'message': body?['id'] == 'old' ? {'id': 'old', 'role': 'assistant', 'text': '这是早先的回复'} : null,
        'pending': [],
      };
    };
    final channel = _Taps();
    addTearDown(channel.events.close);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: api, notifications: channel, settings: await memorySettings())));
    await tester.pumpAndSettle();
    Future<void> tap(String kind, String id) async {
      channel.events.add(NotifyTap(host: HostRef.local, sessionId: 'main', kind: 'bunny.$kind', eventId: id));
      await tester.pumpAndSettle();
    }

    await tap('chat', 'old');
    expect(find.byKey(const Key('bunny.bubble.old')), findsOneWidget);
    expect(api.calls.lastWhere((c) => c.$1 == 'notifications').$2, {
      'op': 'locate',
      'kind': 'chat',
      'sessionId': 'main',
      'id': 'old',
    });
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    await tap('mainPermission', 'closed');
    expect(find.textContaining('请求已处理'), findsOneWidget);
    await tap('permission', 'gone');
    expect(find.textContaining('请求已处理'), findsOneWidget);
    expect(api.calls.where((c) => {'send', 'skip', 'task/permission', 'task/answer'}.contains(c.$1)), isEmpty);
    await tester.pumpWidget(const SizedBox());
  });
}
