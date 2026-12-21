// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_spaces.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('on a narrow phone create a space, inspect tasks and shared files without activating a chat', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 680);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final state = <String, dynamic>{'revision': 0, 'spaces': [], 'tasks': [], 'slots': 2, 'autoReview': false};
    String? opened;
    await tester.pumpWidget(
      bunnyApp(
        BunnySpacesPage(
          openTask: (id) async {
            opened = id;
          },
          openFile: (id) async {
            opened = id;
          },
          call: (action, [body]) async {
            expect(action, 'spaces');
            if (body!['op'] != 'list') {
              expect(body['revision'], state['revision']);
              state['revision']++;
              switch (body['op']) {
                case 'create':
                  state['spaces'] = [
                    <String, dynamic>{'id': 's', 'name': body['name'], 'goal': body['goal']},
                  ];
                  expect(state['selected'], isNull);
                  state['tasks'] = [
                    <String, dynamic>{
                      'id': 'a',
                      'title': 'Research',
                      'state': 'running',
                      'spaceId': 's',
                      'files': [
                        <String, dynamic>{'name': 'a.txt', 'id': 'f'},
                      ],
                    },
                  ];
                case 'settings':
                  state['slots'] = body['slots'];
                  state['autoReview'] = body['autoReview'];
                case 'select':
                  state['selected'] = body['id'];
              }
            }
            return {...state};
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.space.new')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.space.name')), 'Alpha');
    await tester.enterText(find.byKey(const Key('bunny.space.goal')), 'Check sources');
    await tester.pump();
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.text('Alpha'), findsOneWidget);
    await tester.tap(find.text('Alpha'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.space.new')), findsNothing);
    expect(find.text('切换到此事项'), findsNothing);
    await tester.tap(find.text('Research'));
    await tester.pumpAndSettle();
    expect(opened, 'a');
    await tester.tap(find.byIcon(Icons.more_horiz_rounded));
    await tester.pumpAndSettle();
    await tester.tap(find.text('共享文件'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('a.txt'));
    await tester.pumpAndSettle();
    expect(opened, 'f');
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.space.new')), findsOneWidget);
    expect(state['selected'], isNull);
    expect(tester.takeException(), isNull);
  });

  testWidgets('automatic review shows results without manual controls', (tester) async {
    await tester.pumpWidget(bunnyApp(const Scaffold(body:BunnyReviewPanel(
      task:BunnyTaskModel(sessionId:'task',state:'completed',title:'Check',turnId:'turn',
        review:{'verdict':'pass','reason':'Evidence checked'}),
    ))));
    expect(find.text('Evidence checked'),findsOneWidget);
    expect(find.byKey(const Key('bunny.review')),findsNothing);
    expect(find.byType(OutlinedButton),findsNothing);
  });
  testWidgets('stop is immediate and a fresh review requires explicit confirmation', (tester) async {
    final calls = <Map<String,dynamic>>[];
    Future<void> show(String status) => tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyReviewPanel(
        task: BunnyTaskModel(sessionId:'task',state:'completed',title:'Check',turnId:'turn',
          review:{'verdict':status,'runId':'run'}),
        call: (name,[body]) async { expect(name,'review'); calls.add(body!); return {}; },
        refresh: () async {},
      ),
    )));
    final button = find.byKey(const Key('bunny.review.action'));
    await show('checking');
    await tester.tap(button);
    await tester.pump();
    expect(calls.single,{'sessionId':'task','turnId':'turn','runId':'run','op':'stop'});
    await show('stopped');
    await tester.tap(button);
    await tester.pumpAndSettle();
    expect(calls,hasLength(1));
    await tester.tap(find.byKey(const Key('bunny.review.confirm')));
    await tester.pumpAndSettle();
    expect(calls.last['op'],'restart');
  });
}
