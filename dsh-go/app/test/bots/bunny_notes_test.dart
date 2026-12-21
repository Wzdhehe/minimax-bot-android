// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_notes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('Opt in before writing memory, show source, forget with current revision', (tester) async {
    final calls = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyNotesPage(
          call: (action, [body]) async {
            expect(action, 'notes');
            calls.add(body!);
            if (body['op'] == 'source') return {'text': 'Please use Markdown'};
            return {
              'enabled': body['op'] != 'list',
              'version': calls.length,
              'items': [
                if (body['op'] == 'toggle') {'kind': 'memory', 'key': 'format', 'text': 'Markdown', 'sourceId': 'm1'},
              ],
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(tester.widget<TextButton>(find.byKey(const Key('notes.add.memory'))).onPressed, isNull);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'toggle', 'enabled': true, 'version': 1});
    await tester.tap(find.text('View chat source'));
    await tester.pumpAndSettle();
    expect(find.text('Please use Markdown'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Delete'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete'));
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'delete', 'kind': 'memory', 'key': 'format', 'version': 2});
    expect(find.text('Markdown'), findsNothing);
  });
  testWidgets('Model suggestions require a separate switch after enabling memory', (tester) async {
    final calls = <Map<String, dynamic>>[];
    await tester.pumpWidget(MaterialApp(home: BunnyNotesPage(call: (action, [body]) async {
      calls.add(body!);
      return {'enabled': calls.length > 1, 'semantic': calls.length > 2, 'version': calls.length, 'items': []};
    })));
    await tester.pumpAndSettle();
    final control = find.byKey(const Key('notes.semantic'));
    expect(control, findsNothing);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(control).value, isFalse);
    await tester.tap(control);
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'semantic', 'enabled': true, 'version': 2});
    expect(tester.widget<SwitchListTile>(control).value, isTrue);
  });
  testWidgets('project brief ranking requires its own opt-in and current version', (tester) async {
    final calls = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyNotesPage(
          call: (action, [body]) async {
            calls.add(body!);
            return {
              'enabled': calls.length > 1,
              'canRankBriefs': true,
              'rankBriefs': body['op'] == 'rankBriefs' && body['enabled'] == true,
              'version': calls.length,
              'items': [],
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    final ranking = find.byKey(const Key('notes.rankBriefs'));
    expect(ranking, findsNothing);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    await tester.ensureVisible(ranking);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(ranking).value, isFalse);
    await tester.tap(ranking);
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'rankBriefs', 'enabled': true, 'version': 2});
    expect(tester.widget<SwitchListTile>(ranking).value, isTrue);
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('notes.semantic'))).value, isFalse);
    await tester.tap(ranking);
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'rankBriefs', 'enabled': false, 'version': 3});
    expect(tester.widget<SwitchListTile>(ranking).value, isFalse);
  });
  testWidgets('Ledger works with memory off, stale response requires refresh', (tester) async {
    final calls = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyNotesPage(
          call: (action, [body]) async {
            calls.add(body!);
            if (body['op'] == 'save') throw const FormatException();
            return {'enabled': false, 'version': 9, 'items': []};
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    final add = find.byKey(const Key('notes.add.ledger'));
    await tester.ensureVisible(add);
    await tester.tap(add);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, 'reports');
    await tester.enterText(find.byType(TextFormField).last, 'Use CSV');
    await tester.pump();
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'save', 'kind': 'constraint', 'key': 'reports', 'text': 'Use CSV', 'version': 9});
    expect(find.text('Use CSV'), findsNothing);
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'list'});
  });
}
