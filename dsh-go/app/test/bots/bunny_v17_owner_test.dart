// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_foreground_test.dart' show task;
import 'bunny_v16_main_test.dart' show Client, open;

void main() {
  testWidgets('a reused approval ID is dispatched once per account across A B A', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = Client();
    final grants = <String>[];
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async => true);
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
    c.state['permission'] = 'bypassPermissions';
    c.state['mainSessionId'] = 'main';
    c.state['inbox']['active'] = true;
    c.handler = (op, body) async {
      if (op != 'task/permission') return {};
      grants.add(c.state['historyScope'] as String);
      return {'__handled__': true, ...body!, 'status': 'answered'};
    };
    for (final scope in ['first', 'second', 'first']) {
      c.state['historyScope'] = scope;
      c.state['inbox']['historyScope'] = scope;
      c.state['inbox']['requests'] = [task('reused')];
      if (grants.isEmpty && scope == 'first') await open(t, c);
      for (var i = 0; i < 3; i++) {
        await t.pump(const Duration(seconds: 5));
        await t.pump();
      }
    }
    await t.pumpWidget(const SizedBox());
    expect(grants, ['first', 'second']);
  });
}
