// SPDX-License-Identifier: AGPL-3.0-only
// Phase 3 UI-cost probe: virtual-time rebuild/byte counts for unchanged inbox polls
// and continuous-output state/progress traffic. Host UI counts only, not device FPS.
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_v16_main_test.dart' show Client, open, row;
import 'phase2_support.dart';
import 'v17_support.dart';

void main() {
  testWidgets('phase3 ui: identical waiting inbox poll causes no home rebuild', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = Client();
    final req = permRequest('p3-wait-1', action: 'write_file', question: '等待审批的任务请求');
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': List.generate(30, row),
      'inbox': v17Inbox([req], scope: 'acct-a', active: true),
    });
    final h = await open(t, c);
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    await t.pump();
    final cardVisible = find.byKey(const Key('bunny.task.request.allow.p3-wait-1')).evaluate().isNotEmpty;
    expect(cardVisible, isTrue);
    c.calls.clear();
    c.bytes = 0;
    var builds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (e, initial) {
      if (e == h.context) builds++;
      old?.call(e, initial);
    };
    try {
      for (var i = 0; i < 3; i++) {
        await t.pump(const Duration(seconds: 4));
        await t.pump();
      }
    } finally {
      debugOnRebuildDirtyWidget = old;
    }
    int count(String name) => c.calls.where((e) => e.$1 == name).length;
    expect(count('task/inbox'), 3);
    expect(count('state'), 0);
    expect(count('progress'), 0);
    final cardStillVisible = find.byKey(const Key('bunny.task.request.allow.p3-wait-1')).evaluate().isNotEmpty;
    expect(cardStillVisible, isTrue);
    v17Emit('phase3_ui_inbox_no_change', {
      'clock': 'virtual',
      'inboxPolls': count('task/inbox'),
      'stateCalls': count('state'),
      'progressCalls': count('progress'),
      'bytes': c.bytes,
      'homeRebuilds': builds,
      'cardStillVisible': cardStillVisible,
      'messages': h.messages.length,
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('phase3 ui: continuous output state refresh rebuilds home per progress step', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': List.generate(30, row),
      'active': {
        'id': 'r',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 0,
      },
    });
    final h = await open(t, c);
    await t.pump();
    final original = h.messages;
    c.calls.clear();
    c.bytes = 0;
    var builds = 0;
    final old = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (e, initial) {
      if (e == h.context) builds++;
      old?.call(e, initial);
    };
    try {
      for (var i = 1; i <= 5; i++) {
        c.state['active']['progress'] = i;
        await t.pump(const Duration(milliseconds: 355));
        await t.pump();
      }
    } finally {
      debugOnRebuildDirtyWidget = old;
    }
    int count(String name) => c.calls.where((e) => e.$1 == name).length;
    expect(count('progress'), 5);
    expect(count('state'), 5);
    final reused = identical(original, h.messages);
    final lastMessageId = h.messages.isEmpty ? null : h.messages.last['id'];
    v17Emit('phase3_ui_continuous_output', {
      'clock': 'virtual',
      'progressCalls': count('progress'),
      'stateCalls': count('state'),
      'inboxCalls': count('task/inbox'),
      'bytes': c.bytes,
      'homeRebuilds': builds,
      'messagesReused': reused,
      'messageCount': h.messages.length,
      'lastMessageId': lastMessageId,
    });
    await t.pumpWidget(const SizedBox());
  });
}
