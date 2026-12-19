// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/plugin_compat/mmx_dispatch.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

String question(String command) =>
    'MMX · $command\n内容\n将发送至 MiniMax，可能计费。是否允许？';

void main() {
  test('MMX policy limits automatic dispatch to known commands and modes', () {
    for (final entry in {
      'image generate': true,
      'speech synthesize': true,
      'vision describe': false,
      'speech transcribe': false,
      'video generate': false,
    }.entries) {
      final q = question(entry.key);
      expect(automaticMmx('default', 'mmx', q), isFalse);
      expect(automaticMmx('auto', 'mmx', q), entry.value);
      expect(automaticMmx('bypassPermissions', 'mmx', q), isTrue);
      expect(automaticMmx('unknown', 'mmx', q), isFalse);
      expect(automaticMmx('bypassPermissions', 'phone_flow', q), isFalse);
      expect(automaticMmx('bypassPermissions', 'mmx', '$q!'), isFalse);
    }
    expect(
      automaticMmx('bypassPermissions', 'mmx', question('unknown')),
      isFalse,
    );
  });

  testWidgets('duplicates, picker cancellation, serialized files and rebuild', (
    tester,
  ) async {
    final events = <String>[];
    final picker = Completer<bool>();
    Widget card(String id) => MmxDispatch(
      id: id,
      mode: 'bypassPermissions',
      question: question('vision describe'),
      approve: (_, key, _) async {
        events.add(key);
        return key == 'a' ? picker.future : true;
      },
      resolve: (decision) async {
        events.add('$id $decision');
      },
      fallback: const Text('manual'),
    );
    Widget app() =>
        MaterialApp(home: Column(children: [card('a'), card('a'), card('b')]));
    await tester.pumpWidget(app());
    expect(events, ['a']);
    picker.complete(false);
    await tester.pumpAndSettle();
    await tester.pumpWidget(app());
    expect(events, ['a', 'a deny', 'b', 'b allow']);
    expect(find.text('manual'), findsNothing);
  });

  testWidgets(
    'removed request cannot approve replacement and errors do not retry',
    (tester) async {
      final picker = Completer<bool>();
      final events = <String>[];
      Widget app(String id) => MaterialApp(
        home: MmxDispatch(
          id: id,
          mode: 'auto',
          question: question('image generate'),
          approve: (_, key, _) async {
            events.add(key);
            if (key == 'new') throw StateError('lost');
            return picker.future;
          },
          resolve: (decision) async {
            events.add(decision);
          },
          fallback: const Text('manual'),
        ),
      );
      await tester.pumpWidget(app('old'));
      await tester.pumpWidget(app('new'));
      picker.complete(true);
      await tester.pumpAndSettle();
      await tester.pumpWidget(app('new'));
      expect(events, ['old', 'new']);
      expect(find.text('manual'), findsOneWidget);
    },
  );
}
