// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_task_controls.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_task_sidebar.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

Map<String, dynamic> taskSummary({
  required String id,
  String title = '',
  String state = 'completed',
  int updatedAtMs = 1700000000000,
  int latestSeq = 0,
  String? error,
  String? spaceName = '默认空间',
  String? modelId = 'Worker',
}) {
  final result = <String, dynamic>{
    'sessionId': id,
    'title': title,
    'state': state,
    'createdAtMs': updatedAtMs - 1000,
    'updatedAtMs': updatedAtMs,
    'latestSeq': latestSeq,
  };
  if (spaceName != null) result['space'] = {'id': 'space-1', 'name': spaceName};
  if (modelId != null) result['model'] = {'providerId': 'p', 'modelId': modelId};
  if (error != null) result['error'] = error;
  return result;
}

Map<String, dynamic> taskDetail({
  String id = 'task-1',
  String title = '汇总 CSV 并生成报告',
  String state = 'completed',
  int latestSeq = 0,
  int updatedAtMs = 1700000100000,
  String? userWords = '请按月份汇总 CSV，生成报告',
  String? goal = '按月汇总并输出 report.md',
  List<String> doneWhen = const ['report.md 包含每月汇总', '总计正确'],
  String? completionReason,
}) {
  final result = taskSummary(id: id, title: title, state: state, updatedAtMs: updatedAtMs, latestSeq: latestSeq);
  if (userWords != null) result['userWords'] = userWords;
  if (goal != null) result['goal'] = goal;
  result['doneWhen'] = doneWhen;
  result['assignedAtMs'] = updatedAtMs - 10000;
  if (completionReason != null) result['completion'] = {'state': 'completed', 'reason': completionReason};
  return result;
}

Map<String, dynamic> taskEvent({
  String sessionId = 'task-1',
  required int seq,
  required String type,
  int at = 1700000000000,
  Map<String, dynamic> payload = const <String, dynamic>{},
  String? roundId,
  bool truncated = false,
}) => {
  'eventId': '$sessionId:$seq',
  'sessionId': sessionId,
  'seq': seq,
  'type': type,
  'createdAtMs': at + seq,
  'payload': payload,
  'roundId': ?roundId,
  if (truncated) 'truncated': true,
};

Map<String, dynamic> detailResponse(
  Map<String, dynamic> task,
  List<Map<String, dynamic>> events, {
  bool hasMore = false,
  int? nextCursor,
}) => {
  'task': task,
  'events': events,
  'nextCursor': nextCursor ?? (events.isEmpty ? 0 : events.last['seq'] as int),
  'hasMore': hasMore,
};

Map<String, dynamic> taskInboxPayload(
  List<Map<String, dynamic>> requests, {
  int reportTotal = 0,
  int reportLatestAtMs = 0,
}) => {
  'mainSessionId': 'main',
  'requests': requests,
  'reports': {'total': reportTotal, 'latestAtMs': reportLatestAtMs},
};

Widget sidebarHarness(Widget child, {bool dark = false, double width = 320, double height = 800}) => bunnyApp(
  MediaQuery(
    data: MediaQueryData(size: Size(width, height), disableAnimations: true),
    child: Scaffold(
      body: Align(
        alignment: Alignment.topLeft,
        child: SizedBox(width: width, height: height, child: child),
      ),
    ),
  ),
  dark: dark,
);

void main() {
  testWidgets('D pre-pause task response cannot erase acknowledged guidance on resume', (tester) async {
    final stale = Completer<Map<String,dynamic>>();
    var reads = 0;
    final previous = detailResponse({
      ...taskDetail(state:'running'), 'interruptVersion':'v1',
      'queuedMessages':['禁止浏览器'],
    },[]);
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId:'task-1', settings:await memorySettings(),
      call:(action,[body]) async {
        if(action!='task') return {};
        reads++;
        if(reads==2) return stale.future;
        return previous;
      },
    )));
    await tester.pump();
    await tester.pump(const Duration(seconds:2));
    expect(reads,2);
    for(final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused,
      AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    stale.complete(detailResponse({...taskDetail(state:'running'),'interruptVersion':'v0'},[]));
    await tester.pump();
    expect(find.text('禁止浏览器'),findsOneWidget);
    await tester.pump(const Duration(milliseconds:100));
    expect(reads,greaterThan(2));
    expect(find.byKey(const Key('bunny.task.advance')),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });


  testWidgets('D held instruction resumes once with displayed version', (tester) async {
    final stops = <Map<String,dynamic>>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId:'task-1', settings:await memorySettings(),
      call:(action,[body]) async {
        if(action=='task/stop') stops.add(body!);
        if(action=='task') return detailResponse({
          ...taskDetail(state:'stopped'),
          if(stops.isEmpty) ...{
            'interruptVersion':'held-1','queuedHeld':[true],'queuedMessages':['禁止浏览器'],
          },
        },[]);
        return {};
      },
    )));
    await tester.pumpAndSettle();
    expect(find.text('禁止浏览器'),findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.advance')));
    await tester.pumpAndSettle();
    expect(stops.single['version'],'held-1');
    expect(stops.single['advance'],true);
    expect(find.byKey(const Key('bunny.task.queue')),findsNothing);
  });

  test('legacy timed out asks are closed like expired approvals', () {
    const ask = BunnyTaskRequest(sessionId:'t', requestId:'a', kind:'ask', status:'skipped');
    expect(bunnyTaskRequestStatusLabel(ask,true),'已过期');
    const approval = BunnyTaskRequest(sessionId:'t', requestId:'p', kind:'permission', status:'expired');
    expect(bunnyTaskRequestStatusLabel(approval,true),'已过期');
  });
  testWidgets('old finished tasks fold into archive and active tasks remain visible', (tester) async {
    final settings = await memorySettings();
    final now = DateTime.now().millisecondsSinceEpoch;
    final old = now - const Duration(days: 8).inMilliseconds;
    await tester.pumpWidget(sidebarHarness(BunnyTaskSidebar(
      call: (action, [body]) async => {'tasks': [
        taskSummary(id: 'recent', state: 'completed', updatedAtMs: now),
        taskSummary(id: 'old', state: 'completed', updatedAtMs: old),
        taskSummary(id: 'running', state: 'running', updatedAtMs: old),
      ]},
      settings: settings,
      onOpenTask: (_) async {},
      onOpenLibrary: () async {},
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.recent')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.running')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.old')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.drawer.search')));
    await tester.pumpAndSettle();
    final toggle = find.byKey(const Key('bunny.tasks.archived.toggle'));
    await tester.ensureVisible(toggle);
    await tester.pumpAndSettle();
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.old')), findsOneWidget);
  });

  testWidgets('drag queue, recall full text, cancel one and steer with preference', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(360, 800);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final long = '正文' * 200;
    final queued = ['第一条', long, '第三条'];
    var initialReads = 0;
    final actions = <String>[];
    var version = 0;
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        if (action == 'task') {
          if (body?['afterSeq'] == null) initialReads++;
          return detailResponse({
            ...taskDetail(state: 'running'),
            'interruptVersion': 'v$version',
            'queuedMessages': [for (final text in queued) text.length > 240 ? text.substring(0,240) : text],
          }, []);
        }
        if (action == 'task/stop') {
          expect(body!['version'], 'v$version');
          version++;
          final index = body['index'] as int;
          final op = body['op'] as String;
          actions.add(op);
          final value = queued.removeAt(index);
          if (op == 'move') queued.insert(body['to'] as int, value);
          if (op == 'edit') return {'text':value};
        }
        if (action == 'task/append') {
          expect(body!['interruptVersion'], 'v$version');
          expect(body['text'], long);
          actions.add('sent');
        }
        return {};
      },
    )));
    await tester.pumpAndSettle();
    await tester.timedDrag(
      find.byType(ReorderableDragStartListener).first,
      const Offset(0, 46),
      const Duration(milliseconds: 380),
    );
    await tester.pumpAndSettle();
    expect(queued, [long, '第一条', '第三条']);
    await tester.timedDrag(
      find.byType(ReorderableDragStartListener).last,
      const Offset(0, -46),
      const Duration(milliseconds: 380),
    );
    await tester.pumpAndSettle();
    expect(queued, [long, '第三条', '第一条']);
    await tester.tap(find.byKey(const Key('bunny.queue.more.1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('关闭排队'));
    await tester.pumpAndSettle();
    expect(await settings.immediateSend(), isTrue);
    await tester.tap(find.byKey(const Key('bunny.queue.cancel.1')));
    await tester.pumpAndSettle();
    expect(queued, [long, '第一条']);
    await tester.tap(find.byKey(const Key('bunny.queue.more.0')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('编辑消息'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.task.append.field'))).controller!.text, long);
    await tester.tap(find.byKey(const Key('bunny.queue.cancel.0')));
    await tester.pumpAndSettle();
    expect(queued, isEmpty);
    expect(initialReads, 1, reason: 'queue edits should not reset conversation history');
    expect(tester.getRect(find.byKey(const Key('bunny.task.append.send'))).right,
        closeTo(tester.getRect(find.byKey(const Key('bunny.task.append.field'))).right, 1));
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    expect(actions, ['move', 'move', 'cancel', 'edit', 'cancel', 'sent']);
    await tester.pumpWidget(const SizedBox());
  });

  test('task groups, labels and icons distinguish waiting, active, ended and cancelled states', () {
    BunnyTaskModel model(String state) => BunnyTaskModel.fromMap(taskSummary(id: 't-$state', state: state));
    expect(bunnyTaskGroupOf(model('waiting_approval')), BunnyTaskGroup.waiting);
    expect(bunnyTaskGroupOf(model('waiting_answer')), BunnyTaskGroup.waiting);
    expect(bunnyTaskGroupOf(model('queued')), BunnyTaskGroup.active);
    expect(bunnyTaskGroupOf(model('running')), BunnyTaskGroup.active);
    for (final state in ['completed', 'failed', 'review_failed', 'stopped', 'cancelled']) {
      expect(bunnyTaskGroupOf(model(state)), BunnyTaskGroup.ended);
    }
    expect(bunnyTaskGroupOf(model('archived')), BunnyTaskGroup.archived);
    expect(bunnyTaskStateLabel('waiting_approval', true), '等待授权');
    expect(bunnyTaskStateLabel('waiting_answer', true), '等你回答');
    expect(bunnyTaskStateLabel('running', true), '进行中');
    expect(bunnyTaskStateLabel('cancelled', true), '已取消');
    expect(bunnyTaskStateLabel('completed', false), 'Completed');
    expect(bunnyTaskStateIcon('completed'), Icons.check_circle_outline_rounded);
    expect(bunnyTaskStateIcon('failed'), Icons.error_outline_rounded);
    expect(bunnyTaskStateIcon('waiting_approval'), Icons.shield_outlined);
    expect(BunnyTaskModel.fromMap(taskSummary(id: 't-empty', title: '   ')).displayTitle(true), '未命名任务');
    expect(BunnyTaskModel.fromMap(taskSummary(id: 't-title', title: '  周报  ')).displayTitle(false), '周报');
  });

  test('relative time, duration and size formatting stay localized and bounded', () {
    final now = DateTime(2026, 12, 17, 12).millisecondsSinceEpoch;
    expect(bunnyTaskRelativeTime(now - 30 * 1000, now, true), '刚刚');
    expect(bunnyTaskRelativeTime(now - 5 * 60 * 1000, now, true), '5 分钟前');
    expect(bunnyTaskRelativeTime(now - 2 * 3600 * 1000, now, false), '2 h ago');
    expect(bunnyTaskRelativeTime(now - 25 * 3600 * 1000, now, true), '昨天');
    expect(bunnyTaskRelativeTime(now + 10 * 60 * 1000, now, true), '');
    expect(bunnyTaskRelativeTime(0, now, true), '');
    expect(bunnyTaskDurationLabel(120, true), '120 毫秒');
    expect(bunnyTaskDurationLabel(1500, true), '1.5 秒');
    expect(bunnyTaskDurationLabel(65000, false), '1m 5s');
    expect(bunnyTaskDurationLabel(3869000, true), '1 小时 4 分 29 秒');
    expect(bunnyTaskSizeLabel(120), '120 B');
    expect(bunnyTaskSizeLabel(2048), '2.0 KiB');
  });

  test('task page parser enforces identity, monotonic sequence and exact cursor', () {
    final task = taskDetail(latestSeq: 1);
    final page = detailResponse(task, [
      taskEvent(seq: 1, type: 'message.user', payload: {'text': '你好', 'messageId': 'm1', 'turnId': 'r1'}),
    ]);
    final parsed = bunnyParseTaskPage(page, 'task-1', 0);
    expect((parsed['task'] as BunnyTaskModel).title, '汇总 CSV 并生成报告');
    expect((parsed['events'] as List).length, 1);
    expect(parsed['nextCursor'], 1);
    expect(parsed['hasMore'], isFalse);
    expect(() => bunnyParseTaskPage({...page, 'nextCursor': 2}, 'task-1', 0), throwsFormatException);
    expect(() => bunnyParseTaskPage(page, 'task-2', 0), throwsFormatException);
    expect(
      () => bunnyParseTaskPage(
        detailResponse(task, [taskEvent(sessionId: 'task-2', seq: 2, type: 'message.user')]),
        'task-1',
        1,
      ),
      throwsFormatException,
    );
    expect(
      () => bunnyParseTaskPage(
        detailResponse(task, [taskEvent(seq: 1, type: 'message.user')]),
        'task-1',
        1,
      ),
      throwsFormatException,
    );
    expect(
      () => bunnyParseTaskPage({...page, 'events': 'not-a-list'}, 'task-1', 0),
      throwsFormatException,
    );
  });

  test('timeline merges same-name tools by callId, artifacts and requests', () {
    final events = <Map<String, dynamic>>[
      taskEvent(seq: 1, type: 'round.started', roundId: 'r1', at: 1000, payload: {'kind': 'start', 'dispatch': true}),
      taskEvent(seq: 2, type: 'message.user', at: 1000, payload: {'text': '请交付两份文件', 'messageId': 'm1', 'turnId': 't1'}),
      taskEvent(seq: 3, type: 'tool.started', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'deliver_file',
        'sequence': 1,
        'args': {'name': 'a.txt'},
      }),
      taskEvent(seq: 4, type: 'tool.finished', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'deliver_file',
        'sequence': 1,
        'status': 'completed',
        'durationMs': 500,
        'result': jsonEncode({'ok': true, 'id': 'f1', 'name': 'a.txt', 'folder': '', 'size': 10, 'created': true}),
      }),
      taskEvent(seq: 5, type: 'artifact.delivered', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'artifactId': 'f1',
        'name': 'a.txt',
        'folder': '',
        'size': 10,
        'created': true,
      }),
      taskEvent(seq: 6, type: 'tool.started', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:2',
        'name': 'deliver_file',
        'sequence': 2,
        'args': {'name': 'b.txt'},
      }),
      taskEvent(seq: 7, type: 'tool.finished', roundId: 'r1', at: 1000, truncated: true, payload: {
        'toolCallId': 'r1:2',
        'name': 'deliver_file',
        'sequence': 2,
        'status': 'completed',
        'result': {'ok': true, 'id': 'f2', 'name': 'b.txt'},
      }),
      taskEvent(seq: 8, type: 'message.assistant', at: 1000, payload: {'text': '已经交付', 'messageId': 'm2', 'turnId': 't1'}),
      taskEvent(seq: 9, type: 'request.created', roundId: 'r1', at: 1000, payload: {
        'requestId': 'q1',
        'kind': 'ask',
        'status': 'pending',
        'question': '选哪个?',
        'steps': [
          {
            'question': '选哪个?',
            'multiple': true,
            'options': [
              {'label': 'A', 'description': '方案甲'},
              {'label': 'B'},
            ],
          },
        ],
      }),
      taskEvent(seq: 10, type: 'request.created', roundId: 'r1', at: 1000, payload: {
        'requestId': 'p1',
        'kind': 'permission',
        'status': 'pending',
        'permission': {'requestId': 'p1', 'action': 'write_file', 'risk': 'high', 'expiresAt': 9000},
      }),
      taskEvent(seq: 11, type: 'request.resolved', at: 1000, payload: {
        'requestId': 'q1',
        'kind': 'ask',
        'status': 'answered',
        'answer': 'A',
      }),
      taskEvent(seq: 12, type: 'request.resolved', at: 1000, payload: {
        'requestId': 'p1',
        'kind': 'permission',
        'status': 'answered',
        'decision': 'deny',
        'outcome': 'denied',
      }),
      taskEvent(seq: 13, type: 'round.ended', roundId: 'r1', at: 7988, payload: {'status': 'completed', 'state': 'completed'}),
      taskEvent(seq: 14, type: 'task.ended', at: 1000, payload: {'state': 'completed'}),
      taskEvent(seq: 14, type: 'task.ended', at: 1000, payload: {'state': 'failed'}),
    ];
    final items = bunnyBuildTaskTimeline(events);
    final tools = items.where((item) => item.kind == BunnyTaskItemKind.tool).toList();
    expect(tools.length, 2);
    expect(tools[0].tool!.toolCallId, 'r1:1');
    expect(tools[0].tool!.name, 'deliver_file');
    expect(tools[0].tool!.durationMs, 500);
    expect(tools[0].tool!.artifacts.single.name, 'a.txt');
    expect(tools[1].tool!.toolCallId, 'r1:2');
    expect(tools[1].tool!.artifacts, isEmpty);
    expect(tools[1].tool!.truncated, isTrue);
    final requests = items.where((item) => item.kind == BunnyTaskItemKind.request).toList();
    expect(requests.length, 2);
    final ask = requests.firstWhere((item) => item.id == 'q1').request!;
    expect(ask.status, 'answered');
    expect(ask.answer, 'A');
    expect(ask.steps.single.multiple, isTrue);
    expect(ask.steps.single.options.first.description, '方案甲');
    final permission = requests.firstWhere((item) => item.id == 'p1').request!;
    expect(permission.kind, 'permission');
    expect(permission.permissionAction, 'write_file');
    expect(permission.permissionRisk, 'high');
    expect(permission.decision, 'deny');
    expect(permission.outcome, 'denied');
    expect(bunnyTaskRequestStatusLabel(permission, true), '已拒绝');
    final stage = items.singleWhere((item) => item.kind == BunnyTaskItemKind.stage).stage!;
    expect(stage.status, 'completed');
    expect(stage.durationMs, 7000);
    final terminals = items.where((item) => item.kind == BunnyTaskItemKind.terminal).toList();
    expect(terminals.length, 1);
    expect(terminals.single.terminal!.state, 'completed');
    expect(items.map((item) => item.seq).toList(), [1, 2, 3, 6, 8, 9, 10, 14]);
  });

  test('timeline keeps public thinking summaries separate and honors truncation', () {
    final items = bunnyBuildTaskTimeline([
      taskEvent(seq: 1, type: 'thinking.summary', roundId: 'r1', at: 1000, payload: {
        'step': 1,
        'text': '先拆解目标，再核对数据。',
        'truncated': false,
      }),
      taskEvent(seq: 2, type: 'thinking.summary', roundId: 'r1', at: 1001, payload: {
        'step': 2,
        'text': '第二步思考',
        'truncated': true,
      }),
      taskEvent(seq: 3, type: 'thinking.summary', roundId: 'r1', at: 1002, truncated: true, payload: {
        'step': 3,
        'text': '服务端截断的思考',
      }),
      taskEvent(seq: 4, type: 'thinking.summary', roundId: 'r1', at: 1003, payload: {'step': 4, 'text': '   '}),
    ]);
    expect(items.length, 3);
    expect(items.every((item) => item.kind == BunnyTaskItemKind.thinking), isTrue);
    expect(items[0].thinking!.text, '先拆解目标，再核对数据。');
    expect(items[0].thinking!.truncated, isFalse);
    expect(items[1].thinking!.truncated, isTrue);
    expect(items[2].thinking!.truncated, isTrue);
  });

  test('tool sections expose code, stdout, stderr, exit code, results and errors', () {
    const tool = BunnyTaskToolCall(
      toolCallId: 'r1:1',
      name: 'run_code',
      sequence: 1,
      seq: 1,
      createdAtMs: 1,
      status: 'failed',
      durationMs: 1200,
      args: {'script': 'demo'},
      result: {'code': 'console.log(1)', 'stdout': 'ok', 'stderr': 'bad', 'exitCode': 1, 'extra': 'x'},
      error: 'boom',
      truncated: true,
    );
    final zhSections = bunnyToolDetailSections(tool, true);
    expect(zhSections.map((section) => section.label), containsAll(['参数', '代码', 'stdout', 'stderr', '退出码', '结果', '错误']));
    expect(zhSections.firstWhere((section) => section.label == 'stderr').value, 'bad');
    expect(zhSections.firstWhere((section) => section.label == '退出码').value, '1');
    final enSections = bunnyToolDetailSections(tool, false);
    expect(enSections.map((section) => section.label), containsAll(['Arguments', 'Code', 'stdout', 'stderr', 'Exit code', 'Result', 'Error']));
    expect(bunnyToolResultSummary(tool, true), 'boom');
  });

  test('task errors map to actionable copy without echoing unknown codes', () {
    expect(bunnyTaskErrorText(const BunnyTaskException('bunny_task_not_found'), true), '任务不存在或已被移除');
    expect(bunnyTaskErrorText(const BunnyTaskException('bunny_task_unavailable'), false), 'Tasks are unavailable; try again');
    expect(bunnyTaskErrorText(const FormatException(), true), '无法加载任务，请检查连接后重试');
    expect(bunnyTaskRunErrorText('permission_expired', true), '审批已过期，需要重新申请');
    expect(bunnyTaskRunErrorText('secret_code_123', true), '任务执行失败');
  });

  testWidgets('task sidebar groups, filters, searches and keeps unread independent of opening', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 1200);
    addTearDown(tester.view.reset);
    final settings = await memorySettings(
      prefsValues: {
        'bunny_task_seen': jsonEncode({'done': 2}),
        'bunny_archive_days': 0,
      },
    );
    final tasks = [
      taskSummary(id: 'run', title: '生成周报', state: 'running', updatedAtMs: 5000, latestSeq: 3),
      taskSummary(id: 'queued', title: '排队任务', state: 'queued', updatedAtMs: 4000, latestSeq: 1),
      taskSummary(id: 'approve', title: '等待授权任务', state: 'waiting_approval', updatedAtMs: 3000, latestSeq: 1),
      taskSummary(id: 'answer', title: '等待回答任务', state: 'waiting_answer', updatedAtMs: 2000, latestSeq: 1),
      taskSummary(id: 'done', title: '已经完成的很长很长很长很长很长很长很长很长很长很长标题', state: 'completed', updatedAtMs: 1000, latestSeq: 2),
      taskSummary(id: 'failed', title: '失败任务', state: 'failed', updatedAtMs: 900, latestSeq: 1, error: 'permission_expired'),
      taskSummary(id: 'stopped', title: '取消任务', state: 'cancelled', updatedAtMs: 800, latestSeq: 1),
    ];
    var opened = '';
    final calls = <String>[];
    await tester.pumpWidget(sidebarHarness(
      BunnyTaskSidebar(
        call: (action, [body]) async {
          calls.add(action);
          if (action == 'tasks') {
            return {'tasks': jsonDecode(jsonEncode(tasks)), 'hasMore': false, 'total': tasks.length};
          }
          return {};
        },
        settings: settings,
        onOpenTask: (task) async {
          opened = task.sessionId;
        },
        onOpenLibrary: () async {},
      ),
      height: 1200,
    ));
    await tester.pumpAndSettle();
    expect(calls, ['tasks']);
    expect(find.descendant(of: find.byKey(const Key('bunny.drawer.home')), matching: find.text('Bunny')), findsOneWidget);
    expect(find.text('定时任务'), findsOneWidget);
    expect(find.text('资产'), findsOneWidget);
    expect(find.text('未归类任务会话'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.drawer.search')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.tasks.group.waiting')), findsOneWidget);
    expect(find.byKey(const Key('bunny.tasks.group.active')), findsOneWidget);
    expect(find.byKey(const Key('bunny.tasks.group.ended')), findsOneWidget);
    expect(find.textContaining('等你处理 · 2'), findsOneWidget);
    expect(find.text('等待授权'), findsOneWidget);
    expect(find.text('等你回答'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('bunny.tasks.filter.active')), matching: find.text('进行中')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('bunny.task.state.run'))).data, '进行中');
    expect(find.text('排队中'), findsOneWidget);
    expect(find.text('已完成'), findsOneWidget);
    expect(find.text('失败'), findsOneWidget);
    expect(find.text('已取消'), findsOneWidget);
    expect(find.text('审批已过期，需要重新申请'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.runningDot')), findsNothing);
    expect(find.byKey(const Key('bunny.task.unread.done')), findsNothing);
    expect(find.byKey(const Key('bunny.task.unread.run')), findsOneWidget);
    expect(await settings.readTaskSeenSeqs(), {'done': 2});

    await tester.tap(find.byKey(const Key('bunny.tasks.filter.waiting')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.approve')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.done')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.tasks.filter.all')));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('bunny.tasks.search')), '报告不存在');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.tasks.noMatch')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.tasks.search.clear')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.tasks.search')), '周报');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.run')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.done')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.run')));
    await tester.pumpAndSettle();
    expect(opened, 'run');
  });

  testWidgets('task sidebar shows error retry and empty state', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 900);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    var fail = true;
    var calls = 0;
    await tester.pumpWidget(sidebarHarness(
      BunnyTaskSidebar(
        call: (action, [body]) async {
          calls++;
          if (action != 'tasks') return {};
          if (fail) throw const BunnyTaskException('bunny_task_unavailable');
          return {'tasks': [], 'hasMore': false, 'total': 0};
        },
        settings: settings,
        onOpenTask: (task) async {},
        onOpenLibrary: () async {},
      ),
      height: 900,
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.tasks.error')), findsOneWidget);
    expect(find.text('暂时无法读取任务，请稍后重试'), findsOneWidget);
    fail = false;
    await tester.tap(find.byKey(const Key('bunny.tasks.retry')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.tasks.empty')), findsOneWidget);
    expect(find.text('还没有未归类任务'), findsOneWidget);
    expect(calls, 2);
  });

  for (final dark in [true, false]) {
    testWidgets('task sidebar fits narrow layout with long titles, dark=$dark', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(280, 600);
      addTearDown(tester.view.reset);
      final settings = await memorySettings();
      final tasks = [
        taskSummary(
          id: 'long',
          title: '一个非常非常长的任务标题用来检查窄屏换行和省略号不会溢出或遮挡状态与未读点',
          state: 'completed',
          latestSeq: 4,
          updatedAtMs: DateTime.now().millisecondsSinceEpoch,
        ),
      ];
      await tester.pumpWidget(sidebarHarness(
        BunnyTaskSidebar(
          call: (action, [body]) async => {'tasks': jsonDecode(jsonEncode(tasks)), 'hasMore': false, 'total': 1},
          settings: settings,
          onOpenTask: (task) async {},
          onOpenLibrary: () async {},
        ),
        dark: dark,
        width: 280,
        height: 600,
      ));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('bunny.task.long')), findsOneWidget);
      expect(find.byKey(const Key('bunny.task.unread.long')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('recovery distinguishes an uncertain approval from an earlier failed action', (tester) async {
    final events = [
      taskEvent(seq: 1, type: 'round.started', roundId: 'r', payload: {'kind': 'permission'}),
      taskEvent(seq: 2, type: 'round.ended', roundId: 'r', payload: {'status': 'completed', 'outcome': 'failed'}),
      taskEvent(seq: 3, type: 'task.ended', payload: {
        'state': 'failed',
        'error': 'bunny_task_interrupted',
        'recovered': true,
        'outcome': 'needs_review',
      }),
    ];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async => detailResponse(taskDetail(state: 'failed', latestSeq: 3), events),
      sessionId: 'task-1',
      settings: await memorySettings(),
    )));
    await tester.pumpAndSettle();
    expect(find.textContaining('请先核对结果'), findsOneWidget);
    expect(find.text('获批操作执行失败'), findsOneWidget);
    expect(find.text('获批操作已执行'), findsNothing);
  });

  testWidgets('task detail replays header, tools, artifacts, requests and timestamps', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 2400);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final calls = <(String, Map<String, dynamic>?)>[];
    final events = [
      taskEvent(seq: 1, type: 'message.user', at: 1000, payload: {'text': '请按月份汇总 CSV', 'messageId': 'm1', 'turnId': 't1'}),
      taskEvent(seq: 2, type: 'round.started', roundId: 'r1', at: 1000, payload: {'kind': 'start', 'dispatch': true}),
      taskEvent(seq: 3, type: 'tool.started', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'deliver_file',
        'sequence': 1,
        'args': {'name': 'report.md'},
      }),
      taskEvent(seq: 4, type: 'tool.finished', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'deliver_file',
        'sequence': 1,
        'status': 'completed',
        'durationMs': 1200,
        'result': jsonEncode({'ok': true, 'id': 'f1', 'name': 'report.md', 'folder': '报告', 'size': 2048, 'created': true}),
      }),
      taskEvent(seq: 5, type: 'artifact.delivered', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'artifactId': 'f1',
        'name': 'report.md',
        'folder': '报告',
        'size': 2048,
        'created': true,
      }),
      taskEvent(seq: 6, type: 'tool.started', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:2',
        'name': 'run_code',
        'sequence': 2,
        'args': {'script': 'bad'},
      }),
      taskEvent(seq: 7, type: 'tool.finished', roundId: 'r1', at: 1000, truncated: true, payload: {
        'toolCallId': 'r1:2',
        'name': 'run_code',
        'sequence': 2,
        'status': 'failed',
        'error': 'SyntaxError',
        'result': {'code': 'bad', 'stdout': '', 'stderr': 'SyntaxError', 'exitCode': 1},
      }),
      taskEvent(seq: 8, type: 'message.assistant', at: 1000, payload: {'text': '报告已经生成', 'messageId': 'm2', 'turnId': 't1'}),
      taskEvent(seq: 9, type: 'round.ended', roundId: 'r1', at: 1000, payload: {'status': 'completed', 'state': 'completed'}),
      taskEvent(seq: 10, type: 'task.ended', at: 1000, payload: {'state': 'completed'}),
    ];
    final task = taskDetail(latestSeq: 10, completionReason: '已交付 report.md');
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        calls.add((action, body == null ? null : Map<String, dynamic>.from(body)));
        if (action == 'task') return detailResponse(task, events);
        return {};
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(calls.length, 1);
    expect(calls.single.$1, 'task');
    expect(calls.single.$2, {'sessionId': 'task-1'});
    expect(await settings.readTaskSeenSeqs(), {'task-1': 10});
    expect(find.byKey(const Key('bunny.task.header')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.header')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.title')), findsOneWidget);
    expect(find.text('汇总 CSV 并生成报告'), findsWidgets);
    expect(find.descendant(of: find.byKey(const Key('bunny.task.state')), matching: find.text('已完成')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('bunny.task.title'))).data, '汇总 CSV 并生成报告');
    expect(find.text('默认空间'), findsOneWidget);
    final bar = find.byType(AppBar);
    expect(find.descendant(of: bar, matching: find.byKey(const Key('bunny.fading.glass.fill'))), findsOneWidget);
    expect(find.descendant(of: bar, matching: find.byType(BackdropFilter)), findsNothing);
    expect(find.descendant(of: bar, matching: find.byType(ShaderMask)), findsNothing);
    expect(find.text('report.md 包含每月汇总'), findsOneWidget);
    Navigator.of(tester.element(find.byKey(const Key('bunny.task.title')))).pop();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.stage.r1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.tool.r1:1')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.summary.3')));
    await tester.pumpAndSettle();
    expect(find.text('总结'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.step.3')));
    await tester.pumpAndSettle();
    expect(find.text('输入'), findsOneWidget);
    expect(find.text('输出'), findsOneWidget);
    expect(find.textContaining('report.md'), findsWidgets);
    expect(find.textContaining('2.0 KiB'), findsWidgets);
    await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.step.6')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.tool.truncated.r1:2')), findsOneWidget);
    expect(find.textContaining('"code": "bad"'), findsOneWidget);
    expect(find.textContaining('"stdout"'), findsOneWidget);
    expect(find.textContaining('"stderr": "SyntaxError"'), findsOneWidget);
    expect(find.textContaining('"exitCode": 1'), findsOneWidget);
    for (var i = 0; i < 2; i++) {
      await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
      await tester.pumpAndSettle();
    }
    expect(find.byKey(const Key('bunny.task.terminal.10')), findsOneWidget);
    expect(find.text('输入'), findsNothing);

    await tester.tap(find.byKey(const Key('bunny.task.message.1')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(SnackBar), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
  });

  testWidgets('thinking rows never preview content and show truncation in detail', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1400);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final longText = '先核对表格列名，再按月汇总。\n${List.filled(40, '详细步骤').join()}';
    final events = [
      taskEvent(seq: 1, type: 'thinking.summary', roundId: 'r1', at: 1000, payload: {
        'step': 1,
        'text': '先核对表格列名，再按月汇总。',
        'truncated': false,
      }),
      taskEvent(seq: 2, type: 'thinking.summary', roundId: 'r1', at: 1100, truncated: true, payload: {
        'step': 2,
        'text': longText,
        'truncated': true,
      }),
      taskEvent(seq: 3, type: 'message.assistant', at: 1200, payload: {'text': '完成', 'messageId': 'm1', 'turnId': 't1'}),
    ];
    final task = taskDetail(latestSeq: 3);
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async => action == 'task' ? detailResponse(task, events) : {},
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.text('思考 2 次'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.summary.1')));
    await tester.pumpAndSettle();
    expect(find.text('思考过程'), findsNWidgets(2));
    expect(find.textContaining('先核对表格列名'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.step.2')));
    await tester.pumpAndSettle();
    expect(find.textContaining('详细步骤'), findsOneWidget);
    expect(find.textContaining('已截断'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
    await tester.pumpAndSettle();
    expect(find.textContaining('详细步骤'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.step.1')));
    await tester.pumpAndSettle();
    expect(find.text('先核对表格列名，再按月汇总。'), findsOneWidget);
    expect(find.textContaining('已截断'), findsNothing);
  });

  testWidgets('live task detail tracks one step across deltas, final save and following tools', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    var text = '第一段';
    var done = false;
    final cursors = <int>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId: 'task-1',
      call: (action, [body]) async {
        if (action != 'task') return {};
        final cursor = body?['afterSeq'] as int? ?? 0;
        cursors.add(cursor);
        if (!done) {
          return {
            ...detailResponse(taskDetail(state: 'running'), []),
            'liveThinking': {'roundId': 'r1', 'step': 1, 'text': text},
          };
        }
        return detailResponse(taskDetail(latestSeq: 5), [
          taskEvent(seq: 1, type: 'thinking.summary', roundId: 'r1', payload: {'text': '最终内容', 'step': 1}),
          taskEvent(seq: 2, type: 'tool.started', payload: {
            'toolCallId': 'r1:1', 'name': 'run_code', 'description': '核对列名', 'args': {'script': 'return 1'},
          }),
          taskEvent(seq: 3, type: 'tool.finished', payload: {
            'toolCallId': 'r1:1', 'name': 'run_code', 'status': 'completed', 'result': {'ok': true},
          }),
          taskEvent(seq: 4, type: 'message.assistant', payload: {'text': '核对完成'}),
          taskEvent(seq: 5, type: 'tool.started', payload: {
            'toolCallId': 'r1:2', 'name': 'read', 'args': {'path': 'files/table.csv'},
          }),
        ]);
      },
    )));
    await tester.pumpAndSettle();
    expect(find.text('思考 1 次'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.summary.1')));
    await tester.pumpAndSettle();
    expect(find.text('第一段'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.step.1')));
    await tester.pumpAndSettle();
    expect(find.text('第一段'), findsOneWidget);
    text = '第一段，第二段';
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    expect(find.text(text), findsOneWidget);
    done = true;
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(cursors, everyElement(0));
    expect(find.text('最终内容'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
    await tester.pumpAndSettle();
    expect(find.text('思考过程'), findsOneWidget);
    expect(find.text('核对列名'), findsOneWidget);
    expect(find.text('最终内容'), findsNothing);
    expect(find.byKey(const Key('bunny.task.step.5')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
    await tester.pumpAndSettle();
    expect(find.text('思考 1 次，使用 1 个工具'), findsOneWidget);
    expect(find.text('核对完成'), findsOneWidget);
    expect(find.text('读取文件 table.csv'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.summary.2')), findsNothing);
  });

  testWidgets('a new pending task question animates before the event page catches up', (tester) async {
    final settings = await memorySettings();
    var waiting = false;
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        if (action != 'task') return {};
        final task = taskDetail(id: 'task-1', title: '汇总任务', state: waiting ? 'waiting_answer' : 'running', latestSeq: 0);
        if (waiting) {
          task['pendingRequest'] = {
            'requestId': 'q1', 'kind': 'ask', 'status': 'pending', 'question': '选择月份范围?',
            'steps': [{'question': '选择月份范围?', 'multiple': false, 'options': [{'label': '全年'}]}],
            'createdAtMs': 1700000000000,
          };
        }
        return detailResponse(task, []);
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pump();
    waiting = true;
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(find.descendant(
      of: find.byKey(const ValueKey('bunny.arrival.pending:q1')),
      matching: find.byType(TweenAnimationBuilder<double>),
    ), findsWidgets);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('task detail submits an interactive ask answer and reloads the task', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final task = taskDetail(id: 'task-1', title: '汇总任务', state: 'waiting_answer', latestSeq: 0);
    task['pendingRequest'] = {
      'requestId': 'q1',
      'kind': 'ask',
      'status': 'pending',
      'question': '选择月份范围?',
      'steps': [
        {
          'question': '选择月份范围?',
          'multiple': false,
          'options': [
            {'label': '1-3月', 'description': '第一季度'},
            {'label': '全年'},
          ],
        },
      ],
      'createdAtMs': 1700000000000,
    };
    var answered = false;
    final answers = <Map<String, dynamic>>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        if (action == 'task/answer') {
          answers.add(Map<String, dynamic>.from(body!));
          answered = true;
          return {'requestId': 'q1', 'sessionId': 'task-1', 'status': 'answered'};
        }
        if (action == 'task') {
          final current = taskDetail(id: 'task-1', title: '汇总任务', state: answered ? 'completed' : 'waiting_answer', latestSeq: 0);
          if (!answered) current['pendingRequest'] = task['pendingRequest'];
          return detailResponse(current, []);
        }
        return {};
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.request.q1')), findsOneWidget);
    expect(find.text('需要你回答'), findsOneWidget);
    expect(find.text('选择月份范围?'), findsOneWidget);
    expect(find.text('1-3月'), findsOneWidget);
    expect(find.text('第一季度'), findsOneWidget);
    expect(find.text('全年'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.stop')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.append.field')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.option.q1.0.全年')));
    await tester.pump();
    await tester.enterText(find.byKey(const Key('bunny.task.request.custom.q1.0')), '含税');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.request.submit.q1')));
    await tester.pumpAndSettle();
    expect(answers, [
      {'requestId': 'q1', 'text': '全年、含税'},
    ]);
    expect(find.byKey(const Key('bunny.task.request.q1')), findsNothing);
    expect(find.descendant(of: find.byKey(const Key('bunny.task.state')), matching: find.text('已完成')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('long task opens at the tail and fetches the previous range once', (tester) async {
    final calls = <BunnyData>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId: 'task-1',
      call: (action, [body]) async {
        calls.add(body!);
        final after = body['afterSeq'] as int? ?? 0;
        final end = after + (body['limit'] as int? ?? 50);
        return detailResponse(taskDetail(latestSeq: 60), [
          for (int i = after + 1; i <= end; i++)
            taskEvent(seq: i, type: 'message.user', payload: {'text': 'user $i'}),
        ], hasMore: end < 60);
      },
    )));
    await tester.pumpAndSettle();
    expect(find.text('user 60'), findsOneWidget);
    final scroll = tester.widget<ListView>(find.byType(ListView)).controller!;
    expect(scroll.position.axisDirection, AxisDirection.up);
    expect(scroll.offset, 0);
    scroll.jumpTo(scroll.position.maxScrollExtent);
    await tester.pumpAndSettle();
    final anchor = tester.getTopLeft(find.text('user 12'));
    await tester.tap(find.byKey(const Key('bunny.task.earlier')));
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(find.text('user 12')).dy, closeTo(anchor.dy, 1));
    scroll.jumpTo(scroll.position.maxScrollExtent);
    await tester.pumpAndSettle();
    expect(find.text('user 1'), findsOneWidget);
    expect(calls.last, {'sessionId': 'task-1', 'afterSeq': 0, 'limit': 10});
    expect(find.byKey(const Key('bunny.task.earlier')), findsNothing);
  });

  testWidgets('task detail paginates events by cursor and updates seen sequence', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final bodies = <Map<String, dynamic>?>[];
    final task = taskDetail(id: 'task-1', latestSeq: 2);
    final page1 = [taskEvent(seq: 1, type: 'message.user', payload: {'text': '第一页', 'messageId': 'm1', 'turnId': 't1'})];
    final page2 = [taskEvent(seq: 2, type: 'message.assistant', payload: {'text': '第二页', 'messageId': 'm2', 'turnId': 't1'})];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        bodies.add(body == null ? null : Map<String, dynamic>.from(body));
        if (action != 'task') return {};
        final after = body?['afterSeq'];
        if (after == null || after == 0) {
          return detailResponse(task, page1, hasMore: true, nextCursor: 1);
        }
        if (after == 1) return detailResponse(task, page2, hasMore: false, nextCursor: 2);
        throw const FormatException('unexpected cursor');
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.text('第一页'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.message.2')), findsNothing);
    expect(await settings.readTaskSeenSeqs(), {'task-1': 1});
    expect(find.byKey(const Key('bunny.task.loadMore')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.loadMore')));
    await tester.pumpAndSettle();
    expect(bodies.last, {'sessionId': 'task-1', 'afterSeq': 1});
    expect(find.byKey(const Key('bunny.task.message.2')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.loadMore')), findsNothing);
    expect(await settings.readTaskSeenSeqs(), {'task-1': 2});
  });

  testWidgets('task detail shows localized not-found error and retries', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 900);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    var fail = true;
    final task = taskDetail(id: 'task-1', latestSeq: 1);
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        if (fail) throw const BunnyTaskException('bunny_task_not_found');
        return detailResponse(task, [taskEvent(seq: 1, type: 'message.user', payload: {'text': '恢复成功', 'messageId': 'm1', 'turnId': 'r1'})]);
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.error')), findsOneWidget);
    expect(find.text('任务不存在或已被移除'), findsOneWidget);
    fail = false;
    await tester.tap(find.byKey(const Key('bunny.task.retry')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.header')), findsOneWidget);
    expect(find.text('恢复成功'), findsOneWidget);
  });

  testWidgets('phone drawer opens tasks and library while preserving chat draft and scroll', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = [
      for (var i = 0; i < 20; i++)
        {'id': 'm$i', 'role': i.isEven ? 'user' : 'assistant', 'text': '消息 $i', 'read': true},
    ];
    client.state['tasks'] = [
      taskSummary(id: 't1', title: '汇总任务', state: 'completed', latestSeq: 1, updatedAtMs: DateTime.now().millisecondsSinceEpoch),
    ];
    final settings = await memorySettings();
    final detailCalls = <Map<String, dynamic>?>[];
    client.handler = (action, body) async {
      if (action == 'task') {
        detailCalls.add(body == null ? null : Map<String, dynamic>.from(body));
        final detail = taskDetail(id: 't1', title: '汇总任务', latestSeq: 1, updatedAtMs: DateTime.now().millisecondsSinceEpoch);
        return {
          '__handled__': true,
          ...detailResponse(detail, [
            taskEvent(sessionId: 't1', seq: 1, type: 'message.user', payload: {'text': '任务原始消息', 'messageId': 'tm1', 'turnId': 'r1'}),
          ]),
        };
      }
      return {'__handled__': false};
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '还没发出去的草稿');
    await tester.pump();
    final dynamic live = tester.state(find.byType(BunnyHome));
    final maxExtent = live.scroll.position.maxScrollExtent as double;
    live.scroll.jumpTo(maxExtent > 100 ? 100.0 : 0.0);
    await tester.pump();
    final offsetBefore = live.scroll.offset as double;

    await tester.tap(find.byKey(const Key('bunny.files')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.drawer.home')), findsOneWidget);
    expect(find.byKey(const Key('bunny.drawer.library')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('bunny.drawer.home')), matching: find.text('Bunny')), findsOneWidget);
    expect(find.text('定时任务'), findsOneWidget);
    expect(find.text('资产'), findsOneWidget);
    expect(find.text('未归类任务会话'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.unread.t1')), findsOneWidget);

    await tester.tap(find.byKey(const Key('bunny.task.t1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.header')), findsOneWidget);
    expect(detailCalls.last, {'sessionId': 't1'});
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(live.draft.text, '还没发出去的草稿');
    expect(live.scroll.offset, closeTo(offsetBefore, 1.0));

    await tester.tap(find.byKey(const Key('bunny.files')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.unread.t1')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.drawer.library')));
    await tester.pumpAndSettle();
    expect(find.text('交付物空间'), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(live.draft.text, '还没发出去的草稿');
    expect(tester.takeException(), isNull);
  });

  testWidgets('tablet pins the task sidebar beside chat without a menu button', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1024, 900);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '主聊消息', 'read': true},
    ];
    client.state['tasks'] = [
      taskSummary(id: 't1', title: '平板任务', state: 'completed', latestSeq: 1, updatedAtMs: DateTime.now().millisecondsSinceEpoch),
    ];
    final settings = await memorySettings();
    client.handler = (action, body) async {
      if (action == 'task') {
        final detail = taskDetail(id: 't1', title: '平板任务', latestSeq: 1, updatedAtMs: DateTime.now().millisecondsSinceEpoch);
        return {
          '__handled__': true,
          ...detailResponse(detail, [
            taskEvent(sessionId: 't1', seq: 1, type: 'message.user', payload: {'text': '平板任务消息', 'messageId': 'tm1', 'turnId': 'r1'}),
          ]),
        };
      }
      return {'__handled__': false};
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.files')), findsNothing);
    expect(find.byKey(const Key('bunny.tasks.sidebar')), findsOneWidget);
    expect(find.byKey(const Key('bunny.drawer.home')), findsOneWidget);
    expect(find.byKey(const Key('bunny.drawer.library')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.t1')), findsOneWidget);
    expect(find.text('主聊消息'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '平板草稿');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.t1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.header')), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '平板草稿');
    expect(find.byKey(const Key('bunny.tasks.sidebar')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('context_window_too_small send failure shows actionable copy', (tester) async {
    final client = FakeBunnyClient();
    client.handler = (action, body) async {
      if (action == 'send') throw const BunnyAttachmentException('context_window_too_small');
      return {'__handled__': false};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '太长');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('当前内容超出模型上下文窗口，请精简内容、减少附件或切换更大窗口的模型'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '太长');
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
  });

  test('task inbox and report metadata parse defensively and task links stay in-device', () {
    final inbox = bunnyParseTaskInbox({
      'requests': [
        {
          'task': taskSummary(id: 'task-1', title: '汇总', state: 'waiting_answer'),
          'request': {
            'requestId': 'q1',
            'kind': 'ask',
            'status': 'pending',
            'question': '选哪个?',
            'steps': [
              {
                'question': '选哪个?',
                'multiple': false,
                'options': [
                  {'label': 'A'},
                ],
              },
            ],
          },
        },
        {'task': taskSummary(id: 'bad id'), 'request': {'requestId': 'q2'}},
        {'task': taskSummary(id: 'task-2'), 'request': {'requestId': ''}},
      ],
      'reports': {'total': 2, 'latestAtMs': 1700000000000},
    });
    expect(inbox.requests.length, 1);
    expect(inbox.requests.single.task.title, '汇总');
    expect(inbox.requests.single.request.requestId, 'q1');
    expect(inbox.reports.total, 2);
    expect(inbox.reports.latestAtMs, 1700000000000);
    expect(() => bunnyParseTaskInbox({}), throwsFormatException);
    expect(bunnyParseTaskInbox({'requests': []}).requests, isEmpty);

    final report = bunnyTaskReportFromMap({
      'taskId': 'task-1',
      'title': '汇总',
      'state': 'completed',
      'reportKey': 'tr_demo',
      'finalReply': '已生成',
      'artifacts': [
        for (var i = 0; i < 12; i++) {'name': 'f$i.txt', 'folder': '报告', 'size': i},
      ],
    });
    expect(report, isNotNull);
    expect(report!.reportKey, 'tr_demo');
    expect(report.artifacts.length, 10);
    expect(report.artifactCount, 10);
    expect(bunnyTaskReportFromMap({'taskId': '../bad', 'state': 'completed'}), isNull);
    expect(bunnyTaskReportFromMap({'taskId': 'task-1'}), isNull);
    expect(bunnyTaskReportFromMap(null), isNull);
    expect(bunnyTaskReportFromMap({'taskId': 'task-1', 'state': 'completed'})!.reportKey, 'report:task-1');

    expect(bunnyTaskLinkTarget('#bunny/task/task-1'), 'task-1');
    expect(bunnyTaskLinkTarget('bunny://task/task-1'), 'task-1');
    expect(bunnyTaskLinkTarget('https://example.com/chat#bunny/task/task-1'), 'task-1');
    expect(bunnyTaskLinkTarget('https://example.com/chat'), isNull);
    expect(bunnyTaskLinkTarget('http://evil.test/#bunny/task/'), isNull);
    expect(bunnyTaskLinkTarget('#bunny/task/../secret'), isNull);
    expect(bunnyTaskLinkTarget('ftp://example.com/#bunny/task/task-1'), isNull);
  });

  testWidgets('shared task request card formats multi-step answers and shows inline errors', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1200);
    addTearDown(tester.view.reset);
    final request = BunnyTaskRequest.fromMap({
      'requestId': 'q2',
      'kind': 'ask',
      'status': 'pending',
      'steps': [
        {
          'question': '范围?',
          'multiple': true,
          'options': [
            {'label': '一月'},
            {'label': '二月'},
          ],
        },
        {'question': '备注?', 'multiple': false, 'options': []},
      ],
    }, sessionId: 'task-1');
    var fail = true;
    final answers = <String>[];
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: BunnyTaskRequestCard(
          request: request,
          interactive: true,
          onAnswer: (answer) async {
            if (fail) {
              fail = false;
              throw const BunnyTaskException('bunny_task_request_expired');
            }
            answers.add(answer);
          },
          onPermission: (_) async {},
        ),
      ),
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.request.option.q2.0.一月')));
    await tester.tap(find.byKey(const Key('bunny.task.request.option.q2.0.二月')));
    await tester.pump();
    await tester.enterText(find.byKey(const Key('bunny.task.request.custom.q2.1')), '加急');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.request.submit.q2')));
    await tester.pumpAndSettle();
    expect(answers, isEmpty);
    expect(find.byKey(const Key('bunny.task.request.error.q2')), findsOneWidget);
    expect(find.text('请求已过期，请刷新任务后重试'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.submit.q2')));
    await tester.pumpAndSettle();
    expect(answers, ['范围?: 一月、二月\n备注?: 加急']);
    expect(find.byKey(const Key('bunny.task.request.error.q2')), findsNothing);

    final resolved = BunnyTaskRequest.fromMap({
      'requestId': 'q2',
      'kind': 'ask',
      'status': 'answered',
      'answer': '一月',
      'steps': [
        {'question': '范围?', 'options': [{'label': '一月'}]},
      ],
    }, sessionId: 'task-1');
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyTaskRequestCard(
        key: const ValueKey('resolved'),
        request: resolved,
        interactive: true,
        onAnswer: (_) async {},
        onPermission: (_) async {},
      ),
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.request.submit.q2')), findsNothing);
    expect(find.text('已回答'), findsOneWidget);
    expect(find.byType(FilterChip), findsNothing);
    expect(find.text('一月'), findsWidgets);
  });

  testWidgets('task detail sends permission decisions and shows inline errors without faking success', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final task = taskDetail(id: 'task-1', title: '审批任务', state: 'waiting_approval', latestSeq: 0);
    task['pendingRequest'] = {
      'requestId': 'p1',
      'kind': 'permission',
      'status': 'pending',
      'permission': {'requestId': 'p1', 'action': 'write_file', 'risk': 'high', 'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000},
      'createdAtMs': 1700000000000,
    };
    var resolved = false;
    var attempts = 0;
    final decisions = <Map<String, dynamic>>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async {
        if (action == 'task/permission') {
          attempts++;
          decisions.add(Map<String, dynamic>.from(body!));
          if (attempts == 1) throw const BunnyTaskException('bunny_task_request_expired');
          resolved = true;
          return {'requestId': 'p1', 'status': 'answered', 'decision': body['decision']};
        }
        if (action == 'task') {
          final current = taskDetail(id: 'task-1', title: '审批任务', state: resolved ? 'completed' : 'waiting_approval', latestSeq: 0);
          if (!resolved) current['pendingRequest'] = task['pendingRequest'];
          return detailResponse(current, []);
        }
        return {};
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.request.p1')), findsOneWidget);
    expect(find.text('write_file'), findsOneWidget);
    expect(find.text('高风险'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.allow.p1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.deny.p1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.allow.p1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.request.error.p1')), findsOneWidget);
    expect(find.text('请求已过期，请刷新任务后重试'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.p1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.deny.p1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.deny.p1')));
    await tester.pumpAndSettle();
    expect(decisions, [
      {'requestId': 'p1', 'decision': 'allow'},
      {'requestId': 'p1', 'decision': 'deny'},
    ]);
    expect(find.byKey(const Key('bunny.task.request.p1')), findsNothing);
    expect(find.descendant(of: find.byKey(const Key('bunny.task.state')), matching: find.text('已完成')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('task reserves a multi-GiB SAF reference without uploading or revoking on exit', (tester) async {
    const channel = MethodChannel('minimax/bunny-local-files');
    final calls = <MethodCall>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      if (call.method == 'pick') {
        return {'fileId': 'lf_1234567890', 'name': 'bundle.zip', 'mime': 'application/zip',
          'size': 5368709120, 'seekable': true};
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    BunnyData? submitted;
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      sessionId: 'task-1',
      call: (action, [body]) async {
        if (action == 'task/append') {
          submitted = body;
          return {'reused': false};
        }
        expect(action, 'task');
        return detailResponse(taskDetail(), []);
      },
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.task.append.field')), 'read archive');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox());
    expect(calls.map((call) => call.method), ['pick', 'reserveTask']);
    expect(calls.last.arguments['scope'], 'task-1:${submitted!['requestId']}');
    expect(submitted!['file'], {'fileId': 'lf_1234567890', 'name': 'bundle.zip',
      'mime': 'application/zip', 'size': 5368709120, 'local': true});
  });

  testWidgets('running task accepts a follow-up and advances the displayed queue without losing a draft', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 680);
    addTearDown(tester.view.reset);
    final messages = <String>[];
    final stops = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          call: (action, [body]) async {
            if (action == 'task/append') messages.add(body!['text']);
            if (action == 'task/stop') {
              stops.add(body!);
              messages.clear();
            }
            if (action == 'task') {
              return detailResponse({
                ...taskDetail(state: 'running'),
                'interruptVersion': 'shown-${messages.length}',
                'queuedMessages': [...messages],
              }, []);
            }
            return {};
          },
        ),
        dark: true,
      ),
    );
    await tester.pumpAndSettle();
    final field = find.byKey(const Key('bunny.task.append.field'));
    expect(find.text('Bunny'), findsNothing);
    await tester.enterText(field, '只做中文版');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    expect(find.text('只做中文版'), findsOneWidget);
    expect(stops, isEmpty);
    await tester.enterText(field, '下一句还没发');
    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.advance')));
    await tester.pumpAndSettle();
    expect(stops.single, {'sessionId': 'task-1', 'version': 'shown-1', 'advance': true});
    expect(find.byKey(const Key('bunny.task.queue')), findsNothing);
    expect(tester.widget<TextField>(field).controller!.text, '下一句还没发');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('task detail appends follow-up text with retry id and confirms stop', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    var appendAttempts = 0;
    var stopped = false;
    final appends = <Map<String, dynamic>>[];
    final stops = <Map<String, dynamic>>[];
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      picker: FakePicker()..file = BunnyAttachment(
        name: 'dates.txt', mime: 'text/plain', kind: BunnyAttachmentKind.file,
        size: 3, bytes: Uint8List.fromList([97, 98, 99]),
      ),
      call: (action, [body]) async {
        if (action == 'task/append') {
          appendAttempts++;
          appends.add(Map<String, dynamic>.from(body!));
          if (appendAttempts == 1) throw const BunnyTaskException('bunny_task_unavailable');
          return {'sessionId': 'task-1', 'kind': 'append', 'reused': false};
        }
        if (action == 'task/stop') {
          stops.add(Map<String, dynamic>.from(body!));
          stopped = true;
          return {'sessionId': 'task-1', 'state': 'stopped'};
        }
        if (action == 'task') {
          return detailResponse(
            {...taskDetail(id: 'task-1', title: '追加任务', state: stopped ? 'stopped' : 'running', latestSeq: 0),
              if (!stopped) 'interruptVersion':'v1'},
            [
              taskEvent(seq: 1, type: 'message.user', payload: {'text': '开始处理', 'messageId': 'm1', 'turnId': 'r1'}),
            ],
          );
        }
        return {};
      },
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.stop')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.message.1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.reply_rounded).first);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.task.append.field')), '补充日期范围');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    expect(appends.length, 1);
    expect(appends.single['quote'], {'role': 'user', 'text': '开始处理'});
    expect(appends.single['file']['base64'], 'YWJj');
    expect(appends.single['sessionId'], 'task-1');
    expect(appends.single['text'], '补充日期范围');
    expect(appends.single['requestId'], isA<String>());
    expect(find.text('暂时无法读取任务，请稍后重试'), findsWidgets);
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.task.append.field'))).controller!.text, '补充日期范围');
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    expect(appends.length, 2);
    expect(appends[1]['requestId'], appends[0]['requestId']);
    expect(appends[1]['text'], '补充日期范围');
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.task.append.field'))).controller!.text, isEmpty);
    await tester.tap(find.byKey(const Key('bunny.task.stop')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.stop.dialog')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.stop.cancel')));
    await tester.pumpAndSettle();
    expect(stops, isEmpty);
    await tester.tap(find.byKey(const Key('bunny.task.stop')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.stop.confirm')));
    await tester.pumpAndSettle();
    expect(stops, [
      {'sessionId': 'task-1', 'version':'v1','advance':false},
    ]);
    expect(find.byKey(const Key('bunny.task.append.field')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('bunny.task.state')), matching: find.text('已停止')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.task.append.field')), '接着处理');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.append.send')));
    await tester.pumpAndSettle();
    expect(appends.last['text'], '接着处理');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('main chat shows actionable task inbox cards, reloads on new reports and opens task detail', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1200);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': '主聊回复', 'read': true},
    ];
    client.state['inbox'] = taskInboxPayload([
      {
        'task': taskSummary(id: 'task-1', title: '汇总任务', state: 'waiting_answer', latestSeq: 1, updatedAtMs: 1700000000000),
        'request': {
          'requestId': 'q1',
          'kind': 'ask',
          'status': 'pending',
          'question': '选哪个?',
          'steps': [
            {
              'question': '选哪个?',
              'multiple': false,
              'options': [
                {'label': '方案 A'},
              ],
            },
          ],
          'createdAtMs': 1700000000000,
        },
      },
    ]);
    final settings = await memorySettings();
    final calls = <(String, Map<String, dynamic>?)>[];
    client.handler = (action, body) async {
      if (action == 'task/answer') {
        calls.add((action, body == null ? null : Map<String, dynamic>.from(body)));
        client.state['inbox'] = taskInboxPayload([]);
        return {'__handled__': true, 'requestId': 'q1', 'status': 'answered'};
      }
      if (action == 'task') {
        calls.add((action, body == null ? null : Map<String, dynamic>.from(body)));
        final detail = taskDetail(id: 'task-1', title: '汇总任务', state: 'completed', latestSeq: 1, updatedAtMs: 1700000000000);
        return {
          '__handled__': true,
          ...detailResponse(detail, [
            taskEvent(sessionId: 'task-1', seq: 1, type: 'message.assistant', payload: {'text': '任务完成', 'messageId': 'tm1', 'turnId': 'r1'}),
          ]),
        };
      }
      return {'__handled__': false};
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    // Task requests render as normal bubbles inside the message list, not a fixed overlay panel.
    expect(find.byKey(const Key('bunny.task.inbox.panel')), findsNothing);
    expect(find.byKey(const Key('bunny.task.inbox.header')), findsNothing);
    expect(find.text('任务需要你处理'), findsNothing);
    final requestCard = find.byKey(const Key('bunny.task.request.q1'));
    expect(requestCard, findsOneWidget);
    expect(find.byKey(const Key('bunny.task.inbox.bubble.q1')), findsOneWidget);
    expect(find.ancestor(of: requestCard, matching: find.byType(ListView)), findsOneWidget);
    expect(find.text('主聊回复'), findsOneWidget);
    expect(find.text('汇总任务'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.option.q1.0.方案 A')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.request.option.q1.0.方案 A')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.task.request.submit.q1')));
    await tester.pumpAndSettle();
    expect(calls.length, 1);
    expect(calls.single.$1, 'task/answer');
    expect(calls.single.$2, {'requestId': 'q1', 'text': '方案 A'});
    expect(find.byKey(const Key('bunny.task.request.q1')), findsNothing);
    expect(find.byKey(const Key('bunny.task.inbox.bubble.q1')), findsNothing);
    expect(find.byKey(const Key('bunny.task.inbox.panel')), findsNothing);
    expect(find.text('主聊回复'), findsOneWidget);

    client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': '主聊回复', 'read': true},
      {
        'id': 'r1',
        'role': 'assistant',
        'files': [fileRow('verified', name: 'result.txt')],
        'cronScheduledFor': 1700000000000,
        'chiefReply': '本次汇总尚缺原始数据。',
        'reportReply': '统计好了，共计 32。',
        'text': '## 任务报告：汇总任务\n\n[查看任务详情](#bunny/task/task-1)',
        'taskReport': {
          'reportKey': 'tr_demo',
          'taskId': 'task-1',
          'title': '汇总任务',
          'state': 'completed',
          'artifactCount': 1,
          'artifacts': [
            {'name': 'report.md', 'folder': '报告', 'size': 2048},
          ],
          'finalReply': '已生成月度报告',
          'createdAtMs': 1700000200000,
        },
      },
    ];
    client.state['inbox'] = taskInboxPayload([], reportTotal: 1, reportLatestAtMs: 1700000200000);
    await tester.pump(const Duration(seconds: 4));
    await tester.pump();
    await tester.pumpAndSettle();
    expect(find.text('主聊回复'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.report.tr_demo')), findsOneWidget);
    expect(find.byKey(const Key('bunny.bubble.r1')), findsNothing);
    expect(find.byKey(const Key('bunny.task.report.state.tr_demo')), findsOneWidget);
    expect(find.textContaining('## 任务报告'), findsNothing);
    expect(find.byKey(const Key('bunny.task.report.title.tr_demo')), findsOneWidget);
    expect(find.text('已生成月度报告'), findsNothing);
    expect(find.textContaining('report.md'), findsNothing);
    expect(find.textContaining('2.0 KiB'), findsNothing);
    expect(find.text('统计好了，共计 32。'), findsNothing);
    expect(find.byKey(const Key('bunny.filecard.verified')), findsOneWidget);
    expect(find.text('Bunny 定时汇报'), findsOneWidget);
    expect(find.text('本次汇总尚缺原始数据。'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.task.report.open.tr_demo')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.header')), findsOneWidget);
    expect(calls.where((call) => call.$1 == 'task').single.$2, {'sessionId': 'task-1'});
    expect(find.text('任务完成'), findsOneWidget);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.report.tr_demo')), findsOneWidget);
    expect(find.text('主聊回复'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('pending task requests render as in-flow chat bubbles in chronological order', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1400);
    addTearDown(tester.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'a1', 'role': 'assistant', 'text': '主聊回复', 'read': true},
    ];
    client.state['inbox'] = taskInboxPayload([
      {
        'task': taskSummary(id: 'task-1', title: '汇总任务', state: 'waiting_answer', latestSeq: 1, updatedAtMs: 1700000000000),
        'request': {
          'requestId': 'q1',
          'kind': 'ask',
          'status': 'pending',
          'question': '选哪个?',
          'steps': [
            {
              'question': '选哪个?',
              'multiple': false,
              'options': [
                {'label': '方案 A'},
              ],
            },
          ],
          'createdAtMs': 1700000000000,
        },
      },
      {
        'task': taskSummary(id: 'task-2', title: '覆盖报告', state: 'waiting_approval', latestSeq: 1, updatedAtMs: 1700001000000),
        'request': {
          'requestId': 'p1',
          'kind': 'permission',
          'status': 'pending',
          'steps': [
            {
              'question': 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
              'options': [
                {'label': 'allow', 'description': '仅本次允许'},
                {'label': 'deny', 'description': '不执行此操作'},
              ],
            },
          ],
          'permission': {'action': 'overwrite_deliverable', 'risk': 'high', 'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000},
          'createdAtMs': 1700001000000,
        },
      },
    ]);
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    final list = find.byType(ListView);
    expect(list, findsOneWidget);
    final askBubble = find.byKey(const Key('bunny.task.inbox.bubble.q1'));
    final permissionBubble = find.byKey(const Key('bunny.task.inbox.bubble.p1'));
    expect(askBubble, findsOneWidget);
    expect(permissionBubble, findsOneWidget);
    expect(find.ancestor(of: askBubble, matching: list), findsOneWidget);
    expect(find.ancestor(of: permissionBubble, matching: list), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.inbox.panel')), findsNothing);
    expect(find.byKey(const Key('bunny.task.inbox.header')), findsNothing);
    expect(find.byKey(const Key('bunny.task.request.allow.p1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.request.deny.p1')), findsOneWidget);
    // Messages stay above older requests and newer requests sit below them in the same flow.
    expect(tester.getTopLeft(find.text('主聊回复')).dy, lessThan(tester.getTopLeft(askBubble).dy));
    expect(tester.getTopLeft(askBubble).dy, lessThan(tester.getTopLeft(permissionBubble).dy));
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  test('delivered-file markup and markdown previews stay readable and code fences intact', () {
    const raw = '已完成。\n<deliver-assets>\n<media type="file" role="deliverable" src="v1/report.md" name="report.md" />\n</deliver-assets>';
    final normalized = bunnyNormalizeDeliverAssets(raw);
    expect(normalized.contains('<media'), isFalse);
    expect(normalized.contains('deliver-assets'), isFalse);
    expect(normalized.contains('report.md'), isTrue);
    expect(normalized.contains('已完成。'), isTrue);
    const fenced = '```html\n<media src="x.png" />\n```';
    expect(bunnyNormalizeDeliverAssets(fenced), fenced);
    const fallback = '<media src="v1/sales.csv" />';
    expect(bunnyNormalizeDeliverAssets(fallback).trim(), 'sales.csv');
    const fileTag = '覆盖完成。\n<deliver-assets>\n<file id="file_a14f" role="deliverable" name="report.md" />\n</deliver-assets>';
    final normalizedFile = bunnyNormalizeDeliverAssets(fileTag);
    expect(normalizedFile.contains('<file'), isFalse);
    expect(normalizedFile.contains('deliver-assets'), isFalse);
    expect(normalizedFile.contains('report.md'), isTrue);
    expect(bunnyNormalizeDeliverAssets('see <file> tag'), 'see <file> tag');
    const md = '**结论**：已生成 `report.md`，详见 [报告](https://example.com)。\n- 第一项\n> 注意';
    final preview = bunnyMarkdownPreview(md, zh: true);
    expect(preview.contains('**'), isFalse);
    expect(preview.contains('`'), isFalse);
    expect(preview.contains('https://'), isFalse);
    expect(preview.contains('结论'), isTrue);
    expect(preview.contains('report.md'), isTrue);
    expect(preview.contains('第一项'), isTrue);
    expect(preview.contains('注意'), isTrue);
    expect(bunnyMarkdownPreview('```dart\nvoid main() {}\n```', zh: false), '[code]');
  });

  testWidgets('task status cards omit legacy summaries, errors and artifact previews', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 900);
    addTearDown(tester.view.reset);
    const report = BunnyTaskReportMeta(
      reportKey: 'tr_preview',
      taskId: 'task-1',
      title: '报告任务',
      state: 'completed',
      finalReply: '**结论**：已生成 `report.md`\n<deliver-assets>\n<media type="file" role="deliverable" src="v1/report.md" name="report.md" />\n</deliver-assets>',
      artifactCount: 1,
      artifacts: [BunnyTaskReportArtifact(name: 'report.md', folder: 'v1', size: 369)],
      createdAtMs: 1700000200000,
    );
    await tester.pumpWidget(bunnyApp(const Scaffold(
      body: Padding(
        padding: EdgeInsets.all(16),
        child: BunnyTaskReportCard(report: report),
      ),
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.report.reply.tr_preview')), findsNothing);
    expect(find.text('报告任务'), findsOneWidget);
    expect(find.text('已完成'), findsOneWidget);
    expect(find.textContaining('结论'), findsNothing);
    expect(find.textContaining('report.md'), findsNothing);
    expect(find.textContaining('deliver-assets'), findsNothing);
  });

  testWidgets('markdown renderer hides delivered-file tags outside code fences', (tester) async {
    await tester.pumpWidget(bunnyApp(const Scaffold(
      body: BunnyMarkdown(
        text: '已完成。\n<deliver-assets>\n<media type="file" role="deliverable" src="v1/report.md" name="report.md" />\n</deliver-assets>',
      ),
    )));
    await tester.pumpAndSettle();
    final rendered = tester
        .widgetList<RichText>(find.byType(RichText))
        .map((widget) => widget.text.toPlainText())
        .join('\n');
    expect(rendered.contains('<media'), isFalse);
    expect(rendered.contains('deliver-assets'), isFalse);
    expect(rendered.contains('report.md'), isTrue);
    expect(rendered.contains('已完成'), isTrue);
  });

  testWidgets('permission card hides raw option rows and pins actions inside compact inbox', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 800);
    addTearDown(tester.view.reset);
    final request = BunnyTaskRequest.fromMap({
      'requestId': 'p-compact',
      'kind': 'permission',
      'status': 'pending',
      'steps': [
        {
          'question': 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
          'options': [
            {'label': 'allow', 'description': '仅本次允许'},
            {'label': 'deny', 'description': '不执行此操作'},
          ],
        },
      ],
      'permission': {'action': 'overwrite_deliverable', 'risk': 'high', 'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000},
      'createdAtMs': 1700000000000,
    }, sessionId: 'task-1');
    String? decision;
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: Center(
        child: SizedBox(
          width: 400,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 150),
            child: BunnyTaskRequestCard(
              request: request,
              interactive: true,
              compact: true,
              pending: true,
              taskTitle: '覆盖报告任务',
              onAnswer: (_) async {},
              onPermission: (value) async => decision = value,
            ),
          ),
        ),
      ),
    )));
    await tester.pumpAndSettle();
    expect(find.text('allow'), findsNothing);
    expect(find.text('deny'), findsNothing);
    expect(find.textContaining('是否允许'), findsOneWidget);
    final allow = find.byKey(const Key('bunny.task.request.allow.p-compact'));
    final deny = find.byKey(const Key('bunny.task.request.deny.p-compact'));
    expect(allow, findsOneWidget);
    expect(deny, findsOneWidget);
    final cardRect = tester.getRect(find.byKey(const Key('bunny.task.request.p-compact')));
    expect(cardRect.height, lessThanOrEqualTo(150));
    expect(cardRect.contains(tester.getRect(allow).center), isTrue);
    expect(cardRect.contains(tester.getRect(deny).center), isTrue);
    await tester.tap(allow);
    await tester.pumpAndSettle();
    expect(decision, 'allow');
  });

  testWidgets('compact ask card keeps submit pinned while options scroll', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 800);
    addTearDown(tester.view.reset);
    final request = BunnyTaskRequest.fromMap({
      'requestId': 'q-compact',
      'kind': 'ask',
      'status': 'pending',
      'steps': [
        {
          'question': '范围？',
          'multiple': false,
          'options': [
            {'label': '一月'},
            {'label': '二月'},
            {'label': '三月'},
          ],
        },
        {
          'question': '备注？',
          'multiple': false,
          'options': [
            {'label': '加急'},
          ],
        },
      ],
      'createdAtMs': 1700000000000,
    }, sessionId: 'task-1');
    String? answer;
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: Center(
        child: SizedBox(
          width: 400,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 190),
            child: BunnyTaskRequestCard(
              request: request,
              interactive: true,
              compact: true,
              pending: true,
              taskTitle: '汇总任务',
              onAnswer: (value) async => answer = value,
              onPermission: (_) async {},
            ),
          ),
        ),
      ),
    )));
    await tester.pumpAndSettle();
    final submit = find.byKey(const Key('bunny.task.request.submit.q-compact'));
    final cardRect = tester.getRect(find.byKey(const Key('bunny.task.request.q-compact')));
    expect(cardRect.contains(tester.getRect(submit).center), isTrue);
    final option = find.byKey(const Key('bunny.task.request.option.q-compact.0.一月'));
    await tester.ensureVisible(option);
    await tester.pumpAndSettle();
    await tester.tap(option);
    await tester.pump();
    expect(cardRect.contains(tester.getRect(submit).center), isTrue);
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(answer, '范围？: 一月');
  });

  testWidgets('tool and thinking share a single row after scrolling offscreen and back', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 800);
    addTearDown(tester.view.reset);
    final settings = await memorySettings();
    final events = <Map<String, dynamic>>[
      taskEvent(seq: 1, type: 'tool.started', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'run_code',
        'sequence': 1,
        'args': {'script': 'return 1'},
      }),
      taskEvent(seq: 2, type: 'tool.finished', roundId: 'r1', at: 1000, payload: {
        'toolCallId': 'r1:1',
        'name': 'run_code',
        'sequence': 1,
        'status': 'completed',
        'durationMs': 12,
        'result': jsonEncode({'ok': true, 'kind': 'script_execution', 'result': 1, 'stdout': '1', 'exitCode': 0}),
      }),
      taskEvent(seq: 3, type: 'thinking.summary', roundId: 'r1', at: 1100, truncated: true, payload: {
        'step': 1,
        'text': List.filled(30, '详细思考内容').join(),
        'truncated': true,
      }),
      for (var i = 4; i <= 24; i++)
        taskEvent(seq: i, type: 'message.assistant', at: 1200 + i, payload: {
          'text': '填充消息 $i：${List.filled(18, '这是用于撑开列表高度的内容。').join()}',
          'messageId': 'm$i',
          'turnId': 't1',
        }),
      taskEvent(seq: 25, type: 'task.ended', at: 5000, payload: {'state': 'completed'}),
    ];
    final task = taskDetail(latestSeq: 25);
    await tester.pumpWidget(bunnyApp(BunnyTaskDetailPage(
      call: (action, [body]) async => detailResponse(task, events),
      sessionId: 'task-1',
      settings: settings,
    )));
    await tester.pumpAndSettle();
    final scroll = tester.widget<ListView>(find.byType(ListView)).controller!;
    expect(scroll.offset, greaterThan(0));
    scroll.jumpTo(0);
    await tester.pumpAndSettle();
    final row = find.text('思考 1 次，使用 1 个工具');
    expect(row, findsOneWidget);
    expect(tester.widget<Text>(row).maxLines, 1);
    expect(find.byKey(const Key('bunny.task.summary.3')), findsNothing);
    scroll.jumpTo(scroll.position.maxScrollExtent);
    await tester.pumpAndSettle();
    expect(row, findsNothing);
    scroll.jumpTo(0);
    await tester.pumpAndSettle();
    await tester.tap(row);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.step.1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.step.3')), findsOneWidget);
    expect(find.textContaining('详细思考内容'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.task.summary.back')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.task.bottom')));
    await tester.pumpAndSettle();
    expect(scroll.position.extentAfter, lessThan(2));
  });
}
