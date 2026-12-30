// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_v16_main_test.dart' show Client, open;
import 'bunny_v16_ui_test.dart' show ask, poll;

void main() {
  for (final submit in [false, true]) {
    testWidgets('inbox rotation isolates identical questions, pending submit=$submit', (t) async {
      final client = Client();
      void bind(String owner) {
        client.state['mainSessionId'] = 'main';
        client.state['historyScope'] = owner;
        client.state['inbox']['historyScope'] = owner;
        client.state['inbox']['requests'] = [ask('Option')];
      }

      bind('first');
      final receipt = Completer<Map<String, dynamic>>();
      client.handler = (action, body) async => action == 'task/answer' ? await receipt.future : {};
      await open(t, client);
      await t.pumpAndSettle();
      final field = find.byKey(const Key('bunny.task.request.custom.same.0'));
      await t.enterText(field, 'private answer');
      await t.pumpAndSettle();
      if (submit) {
        final button = find.byKey(const Key('bunny.task.request.submit.same'));
        await t.ensureVisible(button);
        await t.tap(button);
        await t.pump();
        expect(client.calls.where((e) => e.$1 == 'task/answer'), hasLength(1));
      }
      bind('second');
      await poll(t);
      expect(t.widget<TextField>(field).controller!.text, isEmpty);
      await t.enterText(field, 'new answer');
      receipt.complete({'__handled__': true, 'ok': true});
      await poll(t);
      expect(t.widget<TextField>(field).controller!.text, 'new answer');
      await t.pumpWidget(const SizedBox());
    });
  }
}
