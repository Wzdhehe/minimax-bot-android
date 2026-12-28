// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_task_todos.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:dsh_app/bunny/bunny_spaces.dart';
import 'package:dsh_app/bunny/bunny_task_sidebar.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_tasks_test.dart' show detailResponse, taskDetail, taskEvent;
import 'bunny_test_support.dart';
import 'bunny_performance_test.dart' show visibility;

Map<String, dynamic> row(String content, String status) => {'content': content, 'status': status, 'priority': 'high'};
final todo = find.byKey(const Key('bunny.todo'));
final items = find.byKey(const Key('bunny.todo.items'));
Future<void> tick(WidgetTester t) async {
  await t.pump(const Duration(seconds: 2));
  await t.pump();
}

void main() {
  testWidgets('live detail updates only the pinned Todo, preserves reading and stops polling in background', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    final events = [
      for (int i = 1; i <= 40; i++)
        taskEvent(seq: i, type: 'message.user', payload: {'text': '消息 $i', 'messageId': 'm$i', 'turnId': 't$i'}),
    ];
    var n = 0;
    String state = 'running';
    var todos = [row('读文档', 'completed'), row('核对基线', 'in_progress'), row('编写测试', 'pending')];
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          call: (action, [body]) async {
            if (action != 'task') return {};
            n++;
            return detailResponse(
              {...taskDetail(state: state, latestSeq: 40), 'updatedAtMs': n, 'todos': todos},
              body?['afterSeq'] == null ? events : [],
              nextCursor: 40,
            );
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 200));
    expect(find.text('1/3'), findsOneWidget);
    expect(find.text('核对基线'), findsOneWidget);
    expect(items, findsNothing);
    expect(t.getTopLeft(todo).dy, greaterThanOrEqualTo(t.getBottomLeft(find.byType(AppBar)).dy));
    final timeline = find.byWidgetPredicate(
      (w) => w is ListView && w.controller != null && w.padding == const EdgeInsets.fromLTRB(16, 12, 16, 32),
    );
    final scroll = t.widget<ListView>(timeline).controller!;
    await tick(t);
    scroll.jumpTo(190);
    await t.pump();
    final at = scroll.offset;
    final tree = t.widget(timeline);
    final y = t.getTopLeft(todo);
    todos = [row('读文档', 'completed'), row('核对基线', 'completed'), row('编写测试', 'in_progress')];
    await tick(t);
    expect(t.widget(timeline), same(tree));
    expect(scroll.offset, at);
    expect(t.getTopLeft(todo), y);
    expect(find.text('编写测试'), findsOneWidget);
    await t.tap(todo);
    await t.pump();
    expect(items, findsOneWidget);
    visibility(t, false);
    final paused = n;
    await t.pump(const Duration(minutes: 10));
    expect(n, paused);
    todos = [for (final v in todos) row(v['content'], 'completed')];
    visibility(t, true);
    await tick(t);
    expect(find.text('3/3'), findsOneWidget);
    expect(items, findsNothing);
    expect(scroll.offset, at);
    state = 'failed';
    todos = [];
    await tick(t);
    expect(find.text('3/3'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
    final disposed = n;
    await tick(t);
    expect(n, disposed);
  });

  for (final dark in [true, false]) {
    testWidgets('narrow, landscape and large text, internal scrolling, cancelled and pending ($dark)', (t) async {
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      for (final size in [const Size(300, 720), const Size(720, 320)]) {
        t.view.physicalSize = size;
        final task = BunnyTaskModel.fromMap({
          'sessionId': 'a',
          'state': 'running',
          'todoCurrent': '错误内容',
          'todos': [row('已撤销', 'cancelled'), for (int i = 1; i < 50; i++) row('项目 $i', 'pending')],
        });
        expect(task.todoCurrent, isNull);
        await t.pumpWidget(
          bunnyApp(
            Scaffold(
              body: MediaQuery(
                data: MediaQueryData(size: size, textScaler: TextScaler.linear(1.8)),
                child: BunnyTodoBar(key: ValueKey(size), items: task.todos, state: task.state),
              ),
            ),
            dark: dark,
          ),
        );
        expect(find.text('待办 49 项'), findsOneWidget);
        expect(find.text('项目 1'), findsNothing);
        await t.tap(todo);
        await t.pumpAndSettle();
        expect(t.getSize(todo).height, lessThanOrEqualTo(size.height * .35));
        expect(find.textContaining('已取消'), findsOneWidget);
        final list = find.descendant(of: items, matching: find.byType(Scrollable));
        final position = t.state<ScrollableState>(list).position;
        position.jumpTo(300);
        await t.pumpAndSettle();
        expect(position.pixels, greaterThan(0));
        expect(t.binding.transientCallbackCount, 0);
        expect(t.takeException(), isNull);
      }
    });
  }

  testWidgets('missing Todo occupies no space, stopped work retains progress until explicitly cleared', (t) async {
    final feed = BunnyTodoFeed();
    addTearDown(feed.dispose);
    final raw = {
      'sessionId': 'abc',
      'state': 'running',
      'todos': [row('步骤一', 'completed'), row('步骤二', 'in_progress')],
    };
    feed.accept(BunnyTaskModel.fromMap(raw));
    feed.accept(BunnyTaskModel.fromMap({'sessionId': 'abc', 'state': 'stopped'}));
    await t.pumpWidget(bunnyApp(BunnyTodoBar(items: feed.value, state: 'stopped')));
    expect(find.text('1/2'), findsOneWidget);
    expect(find.text('已停止 · 步骤二'), findsOneWidget);
    feed.accept(BunnyTaskModel.fromMap({...raw, 'todos': []}));
    await t.pumpWidget(
      bunnyApp(
        Column(
          children: [BunnyTodoBar(items: feed.value, state: 'running')],
        ),
      ),
    );
    expect(todo, findsNothing);
    expect(t.getSize(find.byType(BunnyTodoBar)).height, 0);
  });

  testWidgets('project groups and file targets, quote and locate use different IDs', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 950);
    addTearDown(t.view.reset);
    final results = <String>[];
    await t.pumpWidget(
      bunnyApp(
        BunnySpacesPage(
          focusId: 'p',
          call: (action, [body]) async => {
            'revision': 1,
            'spaces': [
              {'id': 'p', 'name': '星墨'},
            ],
            'tasks': [
              {
                'spaceId': 'p',
                'id': 'a',
                'title': '复核',
                'state': 'running',
                'originMessageId': 'm',
                'updatedAtMs': 3,
                'preview': '最新结论',
              },
              {'spaceId': 'p', 'id': 'b', 'title': '计划', 'state': 'waiting_answer', 'updatedAtMs': 1, 'preview': '旧版'},
              {
                'spaceId': 'p',
                'id': 'c',
                'title': '报告',
                'state': 'completed',
                'files': [
                  {'id': 'file', 'name': '结果.md'},
                ],
              },
              {'spaceId': 'x', 'id': 'z', 'title': '其他', 'state': 'running'},
            ],
          },
          onQuoteTask: (id, title) => results.add('$id $title'),
          onLocateMessage: results.add,
          openTask: (id) async => results.add(id),
          openFile: (id) async => results.add(id),
        ),
        dark: true,
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('3 个任务 · 1 运行中'), findsOneWidget);
    expect(find.text('最新结论'), findsOneWidget);
    expect(find.text('其他'), findsNothing);
    expect(find.text('报告'), findsNothing);
    for (final action in ['引用任务', '在主聊中定位']) {
      await t.tap(find.byKey(const Key('bunny.task.menu.a')));
      await t.pumpAndSettle();
      await t.tap(find.text(action));
      await t.pumpAndSettle();
    }
    await t.tap(find.text('复核'));
    await t.pumpAndSettle();
    await t.tap(find.text('已结束 · 1'));
    await t.pumpAndSettle();
    await t.tap(find.text('结果.md'));
    await t.pumpAndSettle();
    expect(results, ['a 复核', 'm', 'a', 'file']);
  });

  testWidgets('1000 tasks are built lazily, route return retains list position', (t) async {
    int calls = 0;
    final key = GlobalKey<NavigatorState>();
    await t.pumpWidget(
      bunnyApp(
        Navigator(
          key: key,
          onGenerateRoute: (_) => MaterialPageRoute<void>(
            builder: (_) => BunnySpacesPage(
              focusId: 'p',
              openFile: (_) async {},
              openTask: (_) async {
                await key.currentState!.push(
                  MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('detail'))),
                );
              },
              call: (action, [body]) async {
                calls++;
                return {
                  'revision': 1,
                  'spaces': [
                    {'id': 'p', 'name': '项目'},
                  ],
                  'tasks': [
                    for (int i = 0; i < 1000; i++)
                      {'id': 't$i', 'spaceId': 'p', 'title': '任务 $i', 'updatedAtMs': 1000 - i, 'state': 'running'},
                  ],
                };
              },
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.byType(ListTile).evaluate().length, lessThan(30));
    final list = t.state<ScrollableState>(find.byType(Scrollable).first).position;
    list.jumpTo(5000);
    await t.pumpAndSettle();
    final at = list.pixels;
    await t.tap(find.textContaining('任务 ').hitTestable().first);
    await t.pumpAndSettle();
    expect(find.text('detail'), findsOneWidget);
    key.currentState!.pop();
    await t.pumpAndSettle();
    expect(list.pixels, at);
    expect(calls, 2);
    expect(t.takeException(), isNull);
  });

  testWidgets('sidebar never renders Todo text, ratios or a progress ring for tasks', (t) async {
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyTaskSidebar(
            settings: await memorySettings(),
            onOpenTask: (_) async {},
            onOpenLibrary: () async {},
            call: (_, [body]) async => {
              'tasks': [
                {
                  'sessionId': 't',
                  'title': '工作',
                  'state': 'running',
                  'todoTotal': 7,
                  'todoCompleted': 4,
                  'todoCurrent': '当前执行项',
                },
                {
                  'sessionId': 'f',
                  'state': 'completed',
                  'title': '已交付',
                  'updatedAtMs': DateTime.now().millisecondsSinceEpoch,
                  'files': [
                    {'name': '合成报告.pdf', 'id': 'f1'},
                  ],
                },
              ],
            },
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('工作'), findsOneWidget);
    expect(find.text('当前执行项'), findsNothing);
    expect(find.text('4/7'), findsNothing);
    expect(todo, findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);

    await t.tap(find.byKey(const Key('bunny.drawer.search')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.tasks.ended.toggle')));
    await t.pumpAndSettle();
    expect(find.text('已交付'), findsNothing);
    await t.tap(find.byKey(const Key('bunny.tasks.ended.toggle')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.task.menu.f')));
    await t.pumpAndSettle();
    expect(find.text('合成报告.pdf'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('real detail layout survives rotation with long text and open Todo', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 700);
    addTearDown(t.view.reset);
    await t.pumpWidget(
      bunnyApp(
        Builder(
          builder: (context) => MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(1.6)),
            child: BunnyTaskDetailPage(
              sessionId: 'task-1',
              call: (op, [body]) async => op != 'task'
                  ? {}
                  : detailResponse({
                      ...taskDetail(state: 'running'),
                      'todos': [
                        row('正在处理非常长的项目名称及验证步骤，核对测试结果', 'in_progress'),
                        for (int i = 0; i < 20; i++) row('待办 $i', 'pending'),
                      ],
                    }, []),
            ),
          ),
        ),
      ),
    );
    await t.pump();
    await t.pump();
    await t.tap(todo);
    await t.pump();
    expect(items, findsOneWidget);
    t.view.physicalSize = const Size(700, 320);
    await t.pump();
    await t.pump();
    expect(t.getSize(todo).height, lessThanOrEqualTo(320 * .35));
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a pending approval survives a Todo-only response, missing origin cannot locate', (t) async {
    final deadline = DateTime.now().millisecondsSinceEpoch + 60000;
    final actions = <String>[];
    final task = {
      ...taskDetail(state: 'waiting_approval', latestSeq: 1),
      'pendingRequest': {
        'requestId': 'p1',
        'kind': 'permission',
        'status': 'pending',
        'permission': {'requestId': 'p1', 'action': 'write_file', 'risk': 'high', 'expiresAt': deadline},
        'createdAtMs': deadline - 60000,
      },
    };
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          onLocateMessage: (_) => fail('no origin'),
          call: (action, [body]) async {
            actions.add(action);
            return detailResponse(
              {
                ...task,
                'todos': [row('操作', 'pending'), if (actions.length > 1) row('检查', 'pending')],
              },
              body?['afterSeq'] == null
                  ? [
                      taskEvent(
                        seq: 1,
                        type: 'message.user',
                        payload: {'text': 'hello', 'messageId': 'x', 'turnId': 'r'},
                      ),
                    ]
                  : [],
              nextCursor: 1,
            );
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    final before = t.widget(find.byKey(const Key('bunny.task.message.1')));
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    expect(find.text('0/2'), findsOneWidget);
    expect(t.widget(find.byKey(const Key('bunny.task.message.1'))), same(before));
    expect(actions, ['task', 'task']);
    await t.tap(find.byKey(const Key('bunny.task.header')));
    await t.pump(const Duration(milliseconds: 500));
    expect(find.text('在主聊中定位'), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });
}
