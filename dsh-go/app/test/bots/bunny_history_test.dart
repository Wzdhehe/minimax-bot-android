// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_history.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> row(String id) => {
  'message_id': id,
  'role': 'user',
  'snippet': 'Earlier $id',
  'turn': id,
  'at': 1704038400000,
  'text': 'Original $id',
  'session': 'chat',
  'state': 'outside',
};
void main() {
  testWidgets('local query and nearby view keep results, drafts and task scope', (tester) async {
    final calls = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyHistoryPage(
          task: 'job',
          call: (action, [body]) async {
            expect(action, 'recall');
            calls.add(body!);
            if (body['op'] == 'read') {
              return {
                'item': row('first'),
                'before': [row('previous')],
                'after': [row('next')],
              };
            }
            return {
              'items': [row('first')],
              'tasks': [
                {'id': 'job', 'title': 'Review'},
              ],
              'stats': {},
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(calls.single['task'], 'job');
    expect(find.text('Select'), findsNothing);
    await tester.enterText(find.byType(TextField), 'Earlier');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(calls.last['query'], 'Earlier');
    await tester.tap(find.text('Earlier first'));
    await tester.pumpAndSettle();
    expect(calls.last, {'op': 'read', 'message_id': 'first'});
    expect(find.text('Original first', findRichText: true), findsWidgets);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Earlier first'), findsOneWidget);
    expect(find.text('Earlier'), findsOneWidget);
  });
  testWidgets('explicit preview, cancel and retry across pages, never include locked rows', (tester) async {
    var count = 0;
    var refreshes = 0;
    final ops = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyHistoryPage(
          initialScope: 'main',
          onDeleted: () async {
            refreshes++;
          },
          call: (action, [body]) async {
            expect(action, 'recall');
            ops.add(body!['op']);
            if (body['op'] == 'preview') {
              expect(body['ids'], ['first', 'second']);
              return {
                'messages': 2,
                'raw': 0,
                'attachments': 0,
                'quotes': 0,
                'summaries': 0,
                'bytes': 100,
                'token': 'ok',
              };
            }
            if (body['op'] == 'delete') {
              expect(body, {'op': 'delete', 'token': 'ok'});
              count++;
              return {'deleted': 2};
            }
            expect(body['scope'], 'main');
            return {
              'items': count > 0
                  ? []
                  : body['cursor'] == null
                  ? [
                      row('first'),
                      {...row('locked'), 'lock': 'summary', 'state': 'summary'},
                    ]
                  : [row('second')],
              'tasks': [],
              'stats': {},
              if (count == 0 && body['cursor'] == null) 'next_cursor': '2',
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    expect(find.byType(Checkbox), findsOneWidget);
    await tester.tap(find.byType(Checkbox));
    await tester.tap(find.text('Search further'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(Checkbox).last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review deletion'));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('Cancel')));
    await tester.pumpAndSettle();
    expect(count, 0);
    await tester.tap(find.text('Review deletion'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete originals').last);
    await tester.pumpAndSettle();
    expect(ops, ['list', 'list', 'preview', 'preview', 'delete', 'list']);
    expect(count, 1);
    expect(refreshes, 1);
    expect(find.text('No matching messages'), findsOneWidget);
  });
  testWidgets('a summary reset is explained and optional attachment cleanup requires explicit selection', (
    tester,
  ) async {
    String? token;
    await tester.pumpWidget(
      MaterialApp(
        home: BunnyHistoryPage(
          onDeleted: () async {},
          call: (action, [body]) async {
            if (body!['op'] == 'preview') {
              return {
                'messages': 1,
                'raw': 0,
                'attachments': 1,
                'quotes': 0,
                'bytes': 30,
                'copies': 1,
                'copyBytes': 50,
                'summaries': 1,
                'derivedNotes': 2,
                'token': 'keep',
                'copyToken': 'remove',
              };
            }
            if (body['op'] == 'delete') {
              token = body['token'];
              return {'deleted': 1};
            }
            return {
              'items': [
                {...row('a'), 'state': 'summary'},
              ],
              'tasks': [],
              'stats': {},
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(Checkbox));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review deletion'));
    await tester.pumpAndSettle();
    final choice = find.byKey(const Key('history.copies'));
    expect(tester.widget<CheckboxListTile>(choice).value, false);
    expect(find.textContaining('rebuilds the summary'), findsOneWidget);
    await tester.ensureVisible(choice);
    await tester.pumpAndSettle();
    await tester.tap(choice);
    await tester.pumpAndSettle();
    expect(tester.widget<CheckboxListTile>(choice).value, true);
    expect(find.textContaining('80 B'), findsOneWidget);
    await tester.tap(find.text('Delete originals').last);
    await tester.pumpAndSettle();
    expect(token, 'remove');
  });
}
