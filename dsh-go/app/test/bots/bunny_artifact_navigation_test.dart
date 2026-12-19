// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_files.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  test('file source task ids stay strict', () {
    expect(bunnyFileSourceTaskId('task:task-1'), 'task-1');
    expect(bunnyFileSourceTaskId('task:  task-2  '), 'task-2');
    expect(bunnyFileSourceTaskId('main:main-1'), isNull);
    expect(bunnyFileSourceTaskId('agent'), isNull);
    expect(bunnyFileSourceTaskId('task:'), isNull);
    expect(bunnyFileSourceTaskId('task:a/b'), isNull);
  });

  testWidgets('file viewer shows task source and opens the task', (tester) async {
    final client = FakeBunnyClient();
    client.files['f1'] = {
      ...fileRow('f1', name: 'report.csv', type: 'code'),
      'source': 'task:task-1',
      'content': 'month,total\n2026-01,22',
    };
    final opened = <String>[];
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(
      call: client.call,
      fileId: 'f1',
      onOpenTask: (taskId) async => opened.add(taskId),
    )));
    await tester.pumpAndSettle();
    expect(find.text('report.csv'), findsWidgets);
    expect(find.byKey(const Key('bunny.viewer.openTask')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.viewer.openTask')));
    await tester.pump();
    expect(opened, ['task-1']);

    client.files['f2'] = {
      ...fileRow('f2', name: 'plain.txt'),
      'content': 'plain',
    };
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(
      key: UniqueKey(),
      call: client.call,
      fileId: 'f2',
      onOpenTask: (_) async {},
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.openTask')), findsNothing);
    expect(find.byKey(const Key('bunny.viewer.taskSource')), findsNothing);
  });

  testWidgets('deliverables library forwards the task link into the viewer', (tester) async {
    final client = FakeBunnyClient();
    client.files['f1'] = {
      ...fileRow('f1', name: 'result.md'),
      'source': 'task:task-7',
      'content': '# result',
    };
    final opened = <String>[];
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(
      call: client.call,
      onOpenTask: (taskId) async => opened.add(taskId),
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.file.f1')));
    await tester.pumpAndSettle();
    expect(find.byType(BunnyFileViewerPage), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.viewer.openTask')));
    await tester.pump();
    expect(opened, ['task-7']);
  });

  testWidgets('task detail artifacts open the viewer and return to the task', (tester) async {
    final client = FakeBunnyClient();
    client.files['f1'] = {
      ...fileRow('f1', name: 'report.md', size: 2048),
      'source': 'task:task-1',
      'content': '# 月度汇总',
    };
    client.files['f2'] = {
      ...fileRow('f2', name: 'summary.json', type: 'code'),
      'source': 'task:task-1',
      'content': '{"total":22}',
    };
    final summary = <String, dynamic>{
      'sessionId': 'task-1',
      'title': '汇总 CSV 并生成报告',
      'state': 'completed',
      'createdAtMs': 1700000000000,
      'updatedAtMs': 1700000100000,
      'latestSeq': 5,
      'space': {'id': 'space-1', 'name': '默认空间'},
      'model': {'providerId': 'p', 'modelId': 'Worker'},
    };
    Map<String, dynamic> event(int seq, String type, Map<String, dynamic> payload) => {
      'eventId': 'task-1:$seq',
      'sessionId': 'task-1',
      'seq': seq,
      'type': type,
      'createdAtMs': 1700000000000 + seq,
      'payload': payload,
      if (type == 'tool.started' || type == 'tool.finished' || type == 'artifact.delivered') 'roundId': 'r1',
    };
    final events = <Map<String, dynamic>>[
      event(1, 'tool.started', {
        'toolCallId': 'r1:1',
        'name': 'run_code',
        'sequence': 1,
        'args': {'script': 'writeOutput("report.md", "# 月度汇总")'},
      }),
      event(2, 'tool.finished', {
        'toolCallId': 'r1:1',
        'name': 'run_code',
        'sequence': 1,
        'status': 'completed',
        'result': '{"kind":"script_execution","ok":true}',
      }),
      event(3, 'artifact.delivered', {
        'toolCallId': 'r1:1',
        'artifactId': 'f1',
        'name': 'report.md',
        'folder': 'report',
        'size': 2048,
        'created': true,
      }),
      event(4, 'artifact.delivered', {
        'toolCallId': 'r9:9',
        'artifactId': 'f2',
        'name': 'summary.json',
        'folder': 'report',
        'size': 120,
        'created': true,
      }),
      event(5, 'task.ended', {'state': 'completed'}),
    ];
    client.handler = (action, body) async {
      if (action == 'task') {
        return <String, dynamic>{
          '__handled__': true,
          'task': summary,
          'events': events,
          'nextCursor': 5,
          'hasMore': false,
        };
      }
      return <String, dynamic>{'__handled__': false};
    };
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(call: client.call, sessionId: 'task-1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.title')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.artifact.f2')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.artifact.f1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.artifact.f1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.markdown')), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.summary.1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.step.1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.toolArtifact.r1:1.f1')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('bunny.task.toolArtifact.r1:1.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.toolArtifact.r1:1.f1')));
    await tester.pumpAndSettle();
    expect(find.byType(BunnyFileViewerPage), findsOneWidget);
    expect(find.byKey(const Key('bunny.viewer.markdown')), findsOneWidget);
    expect(find.textContaining('月度汇总'), findsWidgets);
    expect(find.byKey(const Key('bunny.viewer.taskSource')), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.byType(BunnyFileViewerPage), findsNothing);
    await tester.scrollUntilVisible(find.byKey(const Key('bunny.task.title')), -400, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.title')), findsOneWidget);

    await tester.scrollUntilVisible(find.byKey(const Key('bunny.task.artifact.f2')), 300, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.artifact.f2')));
    await tester.pumpAndSettle();
    expect(find.byType(BunnyFileViewerPage), findsOneWidget);
    expect(find.byKey(const Key('bunny.viewer.code')), findsOneWidget);
    expect(find.textContaining('22'), findsWidgets);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('bunny.task.title')), -400, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.title')), findsOneWidget);
  });
}
