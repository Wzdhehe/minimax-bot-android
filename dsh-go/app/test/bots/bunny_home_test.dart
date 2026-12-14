// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _Client extends BunnyClient {
  final updates = <BunnyData>[];
  final state = <String, dynamic>{
    'preview': true,
    'models': [
      {'modelId': 'Flash', 'providerId': 'p', 'name': 'Local'},
    ],
    'messages': [],
    'spaces': [],
  };
  @override
  Future<void> connect() async {}
  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    if (body != null) updates.add(body);
    switch (action) {
      case 'state':
        return {...state};
      case 'model':
        state[body!['role']] = body;
        return {};
      case 'send':
        return {'id': 'run'};
      case 'progress':
        return {
          'active': {'id': 'run', 'partial': 'Streaming'},
        };
      case 'stop':
        return {};
      default:
        throw StateError(action);
    }
  }
}

void main() {
  testWidgets('one Bunny, two independent choices, work turn streams and stops', (tester) async {
    final client = _Client();
    await tester.pumpWidget(MaterialApp(home: BunnyHome(client: client)));
    await tester.pumpAndSettle();
    expect(find.text('Bunny'), findsOneWidget);
    for (final role in ['Assistant model', 'Work model']) {
      await tester.tap(find.byTooltip('Models'));
      await tester.pumpAndSettle();
      expect(find.text('Manage providers'), findsOneWidget);
      await tester.tap(find.text(role).last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Flash').last);
      await tester.pumpAndSettle();
    }
    expect(client.updates.map((item) => item['role']), ['assistant', 'task']);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump();
    expect(client.updates.last, {'text': 'hello', 'role': 'task', 'spaceId': null});
    expect(find.text('Streaming'), findsOneWidget);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pumpAndSettle();
    expect(client.updates.last, {'id': 'run'});
    expect(find.byTooltip('Send'), findsOneWidget);
  });
}
