// SPDX-License-Identifier: AGPL-3.0-only
// V14 render/chat functional-equivalence acceptance probe.
// Synthetic data only. Runs inside a temporary product copy; does not modify product code.
// Metrics from flutter_tester are host-side hostMs/build/paint/frame-callback counts,
// NOT Android device FPS, power, or system wakeups.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_tasks_test.dart' show detailResponse, taskDetail, taskEvent;
import 'bunny_test_support.dart';

const int _repeat = int.fromEnvironment('V14_REPEAT', defaultValue: 5);

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

class _Probe {
  int builds = 0, paints = 0, bubbles = 0, home = 0, task = 0, markdown = 0;
  RebuildDirtyWidgetCallback? _oldBuild;
  ProfilePaintCallback? _oldPaint;
  bool _active = false;
  bool _tearDown = false;
  void start() {
    if (!_tearDown) {
      _tearDown = true;
      addTearDown(stop);
    }
    _active = true;
    _oldBuild = debugOnRebuildDirtyWidget;
    _oldPaint = debugOnProfilePaint;
    debugOnRebuildDirtyWidget = (e, b) {
      builds++;
      final w = e.widget;
      if (w is BunnyHome) home++;
      if (w is BunnyTaskDetailPage) task++;
      final key = w.key;
      if (key is ValueKey<String> && key.value.startsWith('bunny.bubble.')) bubbles++;
      if (w is GptMarkdown) markdown++;
      _oldBuild?.call(e, b);
    };
    debugOnProfilePaint = (r) {
      paints++;
      _oldPaint?.call(r);
    };
  }

  void stop() {
    if (!_active) return;
    _active = false;
    debugOnRebuildDirtyWidget = _oldBuild;
    debugOnProfilePaint = _oldPaint;
  }
}

void _emit(String scenario, int run, Map<String, dynamic> metrics) {
  debugPrint('V14RENDER ' + jsonEncode({'scenario': scenario, 'run': run, ...metrics}));
}

int _mountedBubbles(WidgetTester t) => find
    .byWidgetPredicate(
      (w) => w.key is ValueKey<String> && (w.key as ValueKey<String>).value.startsWith('bunny.bubble.'),
      skipOffstage: false,
    )
    .evaluate()
    .length;

Map<String, dynamic> _row(int i, {String? id}) => {
  'id': id ?? 'v14-$i',
  'role': i.isEven ? 'user' : 'assistant',
  'createdAtMs': 1700000000000 + i * 30000,
  'text': switch (i % 12) {
    1 => '## Detail $i\n\n' + ('**long** sample ' * (2 + i % 4)),
    2 => '~~~dart\nvoid main() { print($i); }\n~~~',
    4 => '| A | B |\n|---|---|\n| $i | $i |',
    5 => r'> result $x^2$',
    _ => 'sample row $i ' * (1 + i % 3),
  },
};

String _bigMarkdown() {
  final b = StringBuffer('# V14 large markdown sample\n\n');
  for (var i = 0; i < 120; i++) {
    b.writeln('## Section $i\n\nParagraph $i with **bold** and [link](https://example.invalid/$i).\n');
  }
  b.writeln('~~~dart');
  for (var i = 0; i < 200; i++) {
    b.writeln('final value$i = $i;');
  }
  b.writeln('~~~\n');
  b.writeln('| A | B |\n|---|---|');
  for (var i = 0; i < 100; i++) {
    b.writeln('| $i | ' + (i * i).toString() + ' |');
  }
  b.writeln('');
  b.writeln(r'Inline $a^2+b^2=c^2$ and ' + ('lorem ipsum ' * 300));
  return b.toString();
}

List<Map<String, dynamic>> _tenThousand({bool withBigMarkdown = true}) {
  final rows = List<Map<String, dynamic>>.generate(10000, _row);
  if (withBigMarkdown) {
    rows[9999] = {
      'id': 'v14-big',
      'role': 'assistant',
      'createdAtMs': 1700000000000 + 10000 * 30000,
      'text': _bigMarkdown(),
    };
  }
  return rows;
}

List<Map<String, dynamic>> _simpleRows(int n, {String prefix = 'row'}) => List.generate(
  n,
  (i) => <String, dynamic>{
    'id': '$prefix-$i',
    'role': 'user',
    'text': '$prefix $i',
    'createdAtMs': 1700000000000 + i,
  },
);

Future<void> _settleClean(WidgetTester t) async {
  await t.pumpAndSettle();
  expect(t.binding.transientCallbackCount, 0);
  expect(t.binding.hasScheduledFrame, isFalse);
}

Future<Map<String, dynamic>> _disposeIdle(WidgetTester t, FakeBunnyClient c) async {
  await t.pumpWidget(const SizedBox());
  await t.pump();
  await t.pump();
  final transient = t.binding.transientCallbackCount;
  final scheduled = t.binding.hasScheduledFrame;
  final frameStart = (t.binding as _Frames).requests;
  final callsStart = c.calls.length;
  for (var i = 0; i < 60; i++) {
    await t.pump(const Duration(seconds: 1));
  }
  final frames = (t.binding as _Frames).requests - frameStart;
  final calls = c.calls.length - callsStart;
  final error = t.takeException();
  expect(transient, 0);
  expect(scheduled, isFalse);
  expect(frames, 0);
  expect(calls, 0);
  expect(error, isNull);
  return {
    'disposeTransientCallbacks': transient,
    'disposeHasScheduledFrame': scheduled,
    'idleFrames60s': frames,
    'idleRequests60s': calls,
  };
}

void _expectBoundedBubbles(int mounted, {int limit = 60}) {
  expect(mounted, inInclusiveRange(1, limit));
}

void main() {
  _Frames();

  testWidgets('chat_10k_variable_height', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    // Warm-up mount/discard (not recorded).
    {
      final c = FakeBunnyClient()..state['messages'] = _tenThousand();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      expect(_mountedBubbles(t), greaterThan(0));
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    for (var run = 0; run < _repeat; run++) {
      final c = FakeBunnyClient()..state['messages'] = _tenThousand();
      final probe = _Probe()..start();
      final frames0 = (t.binding as _Frames).requests;
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      final frames = (t.binding as _Frames).requests - frames0;
      final mounted = _mountedBubbles(t);
      final hasBig = find.byKey(const Key('bunny.bubble.v14-big')).evaluate().isNotEmpty;
      probe.stop();
      expect(hasBig, isTrue);
      _expectBoundedBubbles(mounted);
      final dispose = await _disposeIdle(t, c);
      _emit('chat_10k_variable_height', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'frames': frames,
        'builds': probe.builds,
        'paints': probe.paints,
        'bubbleBuilds': probe.bubbles,
        'homeBuilds': probe.home,
        'markdownBuilds': probe.markdown,
        'mountedBubbles': mounted,
        'messageCount': 10000,
        'bigMarkdownKeyMounted': hasBig,
        ...dispose,
      });
    }
  });

  testWidgets('large_markdown_isolated', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    final md = _bigMarkdown();
    {
      await t.pumpWidget(bunnyApp(Scaffold(body: SingleChildScrollView(child: BunnyMarkdown(text: md)))));
      await t.pump();
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    for (var run = 0; run < _repeat; run++) {
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      await t.pumpWidget(bunnyApp(Scaffold(body: SingleChildScrollView(child: BunnyMarkdown(text: md)))));
      await t.pump();
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      final mdWidgets = find.byType(GptMarkdown).evaluate().length;
      probe.stop();
      expect(mdWidgets, greaterThan(0));
      await t.pumpWidget(const SizedBox());
      await t.pump();
      expect(t.takeException(), isNull);
      _emit('large_markdown_isolated', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'builds': probe.builds,
        'paints': probe.paints,
        'markdownBuilds': probe.markdown,
        'markdownWidgets': mdWidgets,
        'markdownChars': md.length,
        'markdownBytes': utf8.encode(md).length,
      });
    }
  });

  testWidgets('three_fast_flings', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    {
      final c = FakeBunnyClient()..state['messages'] = _tenThousand();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    for (var run = 0; run < _repeat; run++) {
      final c = FakeBunnyClient()..state['messages'] = _tenThousand();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final dynamic state = t.state(find.byType(BunnyHome));
      final scroll = state.scroll as ScrollController;
      final probe = _Probe()..start();
      final frames0 = (t.binding as _Frames).requests;
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      final mountedBefore = _mountedBubbles(t);
      const center = Offset(195, 400);
      await t.dragFrom(center, const Offset(0, 70));
      for (final dy in [220.0, 220.0, -110.0]) {
        await t.flingFrom(center, Offset(0, dy), 4500);
        for (var j = 0; j < 12; j++) {
          await t.pump(const Duration(milliseconds: 16));
        }
      }
      final mountedAfter = _mountedBubbles(t);
      final offsetAfter = scroll.offset;
      final frames = (t.binding as _Frames).requests - frames0;
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      probe.stop();
      expect(offsetAfter, greaterThan(0));
      _expectBoundedBubbles(mountedBefore);
      _expectBoundedBubbles(mountedAfter);
      expect(probe.home, 0);
      expect(probe.markdown, lessThan(100));
      await t.tap(find.byKey(const Key('bunny.jumpBottom')));
      await _settleClean(t);
      expect(scroll.offset, closeTo(0, 0.001));
      final dispose = await _disposeIdle(t, c);
      _emit('three_fast_flings', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'frames': frames,
        'builds': probe.builds,
        'paints': probe.paints,
        'bubbleBuilds': probe.bubbles,
        'homeBuilds': probe.home,
        'markdownBuilds': probe.markdown,
        'mountedBefore': mountedBefore,
        'mountedAfter': mountedAfter,
        'offsetAfter': offsetAfter,
        ...dispose,
      });
    }
  });

  testWidgets('streaming_updates', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    Map<String, dynamic> active(String text) => {'id': 'run', 'read': true, 'progress': 0, 'widgetDraft': text};
    {
      final c = FakeBunnyClient()
        ..state['messages'] = _simpleRows(100)
        ..state['active'] = active('warm');
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pump();
      await t.pump();
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    for (var run = 0; run < _repeat; run++) {
      final c = FakeBunnyClient()
        ..state['messages'] = _simpleRows(100)
        ..state['active'] = active('draft initial $run');
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pump();
      await t.pump();
      final dynamic state = t.state(find.byType(BunnyHome));
      final scroll = state.scroll as ScrollController;
      scroll.jumpTo(1100);
      await t.pump();
      final offsetBefore = scroll.offset;
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      for (var i = 0; i < 10; i++) {
        c.state['active'] = active('draft $run-$i');
        await t.pump(const Duration(seconds: 1));
        await t.pump();
        expect(scroll.offset, closeTo(offsetBefore, 0.001));
      }
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      probe.stop();
      expect(probe.home, 0);
      expect(probe.bubbles, 0);
      scroll.jumpTo(0);
      await t.pump();
      expect(find.text('draft $run-9'), findsOneWidget);
      final dispose = await _disposeIdle(t, c);
      _emit('streaming_updates', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'builds': probe.builds,
        'paints': probe.paints,
        'bubbleBuilds': probe.bubbles,
        'homeBuilds': probe.home,
        'draftUpdates': 10,
        'offsetBefore': offsetBefore,
        ...dispose,
      });
    }
  });

  testWidgets('task_1000_events', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    const n = 1000;
    Future<void> mountOnce(WidgetTester t, {required bool record, required int run}) async {
      var calls = 0;
      final events = [
        for (var i = 1; i <= n; i++)
          taskEvent(
            seq: i,
            type: i % 5 == 0 ? 'tool.started' : 'message.user',
            payload: {'text': 'item $i', 'toolCallId': 'id$i', 'name': 'read'},
          ),
      ];
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'task-1',
            settings: await memorySettings(),
            call: (action, [body]) async {
              if (action != 'task') return {};
              return {
                ...detailResponse(
                  taskDetail(state: 'running', latestSeq: n),
                  body?['afterSeq'] == null ? events : [],
                  nextCursor: n,
                ),
                'liveThinking': {'roundId': 'r', 'step': 1, 'text': 'part ' + (++calls).toString()},
              };
            },
          ),
        ),
      );
      for (var i = 0; i < 8; i++) {
        await t.pump(const Duration(milliseconds: 16));
      }
      final mountHostMs = sw.elapsedMilliseconds;
      final mountSimMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      final mountBuilds = probe.builds;
      final mountPaints = probe.paints;
      final mountBubbles = probe.bubbles;
      final mountTask = probe.task;
      final mounted = _mountedBubbles(t);
      expect(find.text('item 999'), findsOneWidget);
      expect(mounted, lessThan(80));
      final before = calls;
      probe.builds = 0;
      probe.paints = 0;
      probe.bubbles = 0;
      probe.home = 0;
      probe.task = 0;
      final frames0 = (t.binding as _Frames).requests;
      for (var i = 0; i < 10; i++) {
        await t.pump(const Duration(milliseconds: 280));
        await t.pump();
      }
      final liveFrames = (t.binding as _Frames).requests - frames0;
      final liveCalls = calls - before;
      expect(liveCalls, 10);
      expect(probe.task, 0);
      expect(probe.home, 0);
      expect(probe.bubbles, 0);
      final liveTask = probe.task;
      final liveBubbles = probe.bubbles;
      probe.stop();
      if (record) {
        _emit('task_1000_events', run, {
          'hostMs': mountHostMs,
          'simMs': mountSimMs,
          'builds': mountBuilds,
          'paints': mountPaints,
          'bubbleBuilds': mountBubbles,
          'taskPageBuilds': mountTask,
          'mountedBubbles': mounted,
          'eventCount': n,
          'liveCalls': liveCalls,
          'liveTaskPageBuilds': liveTask,
          'liveBubbleBuilds': liveBubbles,
          'liveFrames': liveFrames,
        });
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
      expect(t.takeException(), isNull);
      expect(t.binding.transientCallbackCount, 0);
    }

    await mountOnce(t, record: false, run: -1);
    for (var run = 0; run < _repeat; run++) {
      await mountOnce(t, record: true, run: run);
    }
  });

  testWidgets('todo_expand_keyboard', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(360, 700);
    addTearDown(t.view.reset);
    Future<void> mountOnce(WidgetTester t, {required bool record, required int run}) async {
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      await t.pumpWidget(
        bunnyApp(
          BunnyTaskDetailPage(
            sessionId: 'task-1',
            settings: await memorySettings(),
            call: (action, [body]) async => action != 'task'
                ? {}
                : detailResponse(
                    {
                      ...taskDetail(latestSeq: 1, state: 'stopped'),
                      'todos': [
                        for (var i = 0; i < 40; i++)
                          {'content': '工作 $i', 'status': i == 1 ? 'in_progress' : 'pending', 'priority': 'high'},
                      ],
                    },
                    [taskEvent(seq: 1, type: 'message.user', payload: {'text': '正文'})],
                  ),
          ),
        ),
      );
      await t.pumpAndSettle();
      final bar = find.byKey(const Key('bunny.todo'));
      expect(find.textContaining('工作 1'), findsOneWidget);
      await t.tap(bar);
      t.view.viewInsets = const FakeViewPadding(bottom: 300);
      await t.pumpAndSettle();
      final chat = t.getRect(find.byType(BunnyChatList));
      final input = t.getRect(find.byKey(const Key('bunny.task.append.field')));
      final barRect = t.getRect(bar);
      final items = find.byKey(const Key('bunny.todo.items'));
      expect(items, findsOneWidget);
      expect(t.getBottomLeft(bar).dy, lessThanOrEqualTo(chat.top));
      expect(chat.height, greaterThan(60));
      expect(chat.bottom, lessThanOrEqualTo(input.top));
      expect(input.bottom, lessThanOrEqualTo(400));
      expect(t.takeException(), isNull);
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      probe.stop();
      final residualAfterExpand = t.binding.transientCallbackCount;
      final scheduledAfterExpand = t.binding.hasScheduledFrame;
      expect(residualAfterExpand, 0);
      expect(scheduledAfterExpand, isFalse);
      t.view.viewInsets = const FakeViewPadding();
      await t.pumpAndSettle();
      if (record) {
        _emit('todo_expand_keyboard', run, {
          'hostMs': hostMs,
          'simMs': simMs,
          'builds': probe.builds,
          'paints': probe.paints,
          'taskPageBuilds': probe.task,
          'todoCount': 40,
          'chatHeight': chat.height,
          'barBottom': barRect.bottom,
          'inputBottom': input.bottom,
          'residualAfterExpand': residualAfterExpand,
        });
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
      expect(t.binding.transientCallbackCount, 0);
    }

    await mountOnce(t, record: false, run: -1);
    for (var run = 0; run < _repeat; run++) {
      await mountOnce(t, record: true, run: run);
    }
  });

  testWidgets('return_to_source', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    Future<void> mountOnce(WidgetTester t, {required bool record, required int run}) async {
      final rows = _simpleRows(1000, prefix: 's');
      rows[999] = <String, dynamic>{
        ...rows[999],
        'role': 'assistant',
        'text': '[同名](#bunny/task/a) 和 [同名](#bunny/task/b)',
      };
      rows[4] = {'id': 's-4', 'role': 'assistant', 'text': 'same source text', 'createdAtMs': 1700000000000};
      rows[8] = {'id': 's-8', 'role': 'user', 'text': 'same source text', 'createdAtMs': 1700000000008};
      final c = FakeBunnyClient()..state['messages'] = rows;
      c.handler = (action, body) async {
        if (action != 'task') return {};
        final id = body!['sessionId'] as String;
        return {
          '__handled__': true,
          ...detailResponse({
            ...taskDetail(id: id, title: '同名', state: id == 'b' ? 'archived' : 'completed'),
            'originMessageId': id == 'b' ? 's-4' : 's-8',
          }, []),
        };
      };
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final callsBefore = c.calls.length;
      await t.tap(find.byKey(const Key('bunny.task.link.a')));
      await t.pumpAndSettle();
      expect(t.widget<BunnyTaskDetailPage>(find.byType(BunnyTaskDetailPage)).sessionId, 'a');
      await t.tap(find.byKey(const Key('bunny.task.header')));
      await t.pumpAndSettle();
      await t.tap(find.text('引用任务'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bunny.ref.a')), findsOneWidget);
      await t.tap(find.byKey(const Key('bunny.task.link.b')));
      await t.pumpAndSettle();
      expect(t.widget<BunnyTaskDetailPage>(find.byType(BunnyTaskDetailPage)).sessionId, 'b');
      await t.tap(find.byKey(const Key('bunny.task.header')));
      await t.pumpAndSettle();
      expect(find.text('引用任务'), findsNothing);
      await t.tap(find.text('在主聊中定位'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bunny.ref.a')), findsOneWidget);
      expect(find.byKey(const Key('bunny.highlight.s-4')), findsOneWidget);
      final calls = c.calls.length - callsBefore;
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      probe.stop();
      expect(t.takeException(), isNull);
      if (record) {
        _emit('return_to_source', run, {
          'hostMs': hostMs,
          'simMs': simMs,
          'builds': probe.builds,
          'paints': probe.paints,
          'bubbleBuilds': probe.bubbles,
          'homeBuilds': probe.home,
          'taskPageBuilds': probe.task,
          'requests': calls,
          'messageCount': 1000,
          'highlightFound': true,
        });
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
      expect(t.binding.transientCallbackCount, 0);
    }

    await mountOnce(t, record: false, run: -1);
    for (var run = 0; run < _repeat; run++) {
      await mountOnce(t, record: true, run: run);
    }
  });

  testWidgets('cross_page_manual_takeover_handback', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    const question = 'Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
    Map<String, dynamic> web(String id) {
      final now = DateTime.now().millisecondsSinceEpoch;
      return {
        'id': id,
        'role': 'assistant',
        'text': '',
        'ask': {
          'createdAt': now,
          'expiresAt': now + 60000,
          'status': 'pending',
          'steps': [
            {
              'question': question,
              'options': [
                {'label': 'allow'},
                {'label': 'deny'},
              ],
            },
          ],
          'permission': {
            'schemaVersion': 1,
            'requestId': 'perm_abcdefgh$id',
            'risk': 'high',
            'action': 'browser',
            'digest': 'a' * 64,
            'targetVersion': null,
            'expiresAt': now + 60000,
          },
        },
      };
    }

    Map<String, dynamic> task(String id) => {
      'task': {'sessionId': 'worker', 'state': 'waiting_approval', 'title': 'Web'},
      'request': {...web(id)['ask'] as Map, 'requestId': 'perm_abcdefgh$id', 'kind': 'permission', 'version': 5},
    };

    Future<void> runOnce(WidgetTester t, {required bool record, required int run}) async {
      // The production foreground latch intentionally remembers attempted
      // requestIds for the process lifetime. Give each synthetic round its own
      // requestId so repeats exercise a first-seen handback.
      final requestTag = record ? 'handback$run' : 'handbackwarmup';
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final c = FakeBunnyClient();
      c.state['permission'] = 'bypassPermissions';
      c.state['inbox']['active'] = true;
      final log = <String>[];
      final messenger = t.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        if (call.method == 'browserApprove') log.add('grant:' + (call.arguments['task'] as String));
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
      c.handler = (op, body) async {
        if (op == 'task/permission') {
          log.add((body!['decision'] as String) + ':' + body['version'].toString());
          return {'__handled__': true, ...body, 'status': 'answered'};
        }
        return {};
      };
      final sw = Stopwatch()..start();
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final nav = Navigator.of(t.element(find.byType(BunnyHome)));
      unawaited(nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('settings')))));
      await t.pumpAndSettle();
      addTearDown(() => BunnyBrowser.state.value = null);
      BunnyBrowser.state.value = {'task': 'worker', 'manual': true};
      c.state['inbox']['requests'] = [task(requestTag)];
      for (var i = 0; i < 3; i++) {
        await t.pump(const Duration(seconds: 5));
        await t.pump();
      }
      final blockedLog = List<String>.from(log);
      expect(blockedLog, isEmpty);
      expect(find.text('settings'), findsOneWidget);
      BunnyBrowser.state.value = {'task': 'worker', 'manual': false};
      await t.pump();
      await t.pump();
      final handbackLog = List<String>.from(log);
      expect(handbackLog, ['grant:worker', 'allow:5']);
      expect(find.text('settings'), findsOneWidget);
      nav.pop();
      await t.pumpAndSettle();
      await t.pump(const Duration(seconds: 5));
      await t.pump();
      final replayLog = List<String>.from(log);
      expect(replayLog.length, 2);
      final hostMs = sw.elapsedMilliseconds;
      if (record) {
        _emit('cross_page_manual_takeover_handback', run, {
          'hostMs': hostMs,
          'manualBlockedGrants': blockedLog.length,
          'handbackGrants': handbackLog.where((e) => e.startsWith('grant:')).length,
          'handbackAllows': handbackLog.where((e) => e.startsWith('allow:')).length,
          'replayGrantsAfterPop': replayLog.length - handbackLog.length,
          'settingsVisibleDuringHandback': true,
          'handbackLog': handbackLog,
        });
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
      expect(t.binding.transientCallbackCount, 0);
    }

    await runOnce(t, record: false, run: -1);
    for (var run = 0; run < _repeat; run++) {
      await runOnce(t, record: true, run: run);
    }
  });

  testWidgets('settings_30_roundtrips', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    final c = FakeBunnyClient()..state['messages'] = _simpleRows(10000, prefix: 'row');
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final dynamic state = t.state(find.byType(BunnyHome));
    final scroll = state.scroll as ScrollController;
    final offsetBefore = scroll.offset;
    Future<void> cycle(WidgetTester t) async {
      await t.tap(find.byKey(const Key('bunny.preferences')).last);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('bunny.models.models')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bunny.models.assistant')), findsOneWidget);
      for (var j = 0; j < 2; j++) {
        await t.binding.handlePopRoute();
        await t.pumpAndSettle();
      }
    }

    // Warm-up cycle, then discard its counters.
    await cycle(t);
    for (var run = 0; run < _repeat; run++) {
      c.calls.clear();
      final probe = _Probe()..start();
      final frames0 = (t.binding as _Frames).requests;
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      var residual = 0;
      for (var i = 0; i < 30; i++) {
        await cycle(t);
        if (t.binding.transientCallbackCount != 0 || t.binding.hasScheduledFrame) residual++;
      }
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      final frames = (t.binding as _Frames).requests - frames0;
      probe.stop();
      final byAction = <String, int>{};
      final byOp = <String, int>{};
      for (final (action, body) in c.calls) {
        final op = body?['op'];
        final key = op is String ? '$action:$op' : action;
        byAction[action] = (byAction[action] ?? 0) + 1;
        byOp[key] = (byOp[key] ?? 0) + 1;
      }
      const allowed = {'files:retention', 'spaces:skydive', 'spaces:ptc', 'task/inbox', 'progress', 'state'};
      final unexpected = <String, int>{
        for (final e in byOp.entries)
          if (!allowed.contains(e.key)) e.key: e.value,
      };
      expect(probe.home, 0);
      expect(probe.bubbles, 0);
      expect(residual, 0);
      expect(unexpected, isEmpty);
      expect(find.text('row 9999'), findsOneWidget);
      expect(scroll.offset, closeTo(offsetBefore, 0.001));
      _emit('settings_30_roundtrips', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'frames': frames,
        'builds': probe.builds,
        'paints': probe.paints,
        'bubbleBuilds': probe.bubbles,
        'homeBuilds': probe.home,
        'roundtrips': 30,
        'residualAnimationCycles': residual,
        'unvisitedSubpageRequests': unexpected.length,
        'requestsByAction': byAction,
        'requestsByOp': byOp,
        'totalRequests': c.calls.length,
      });
    }
    final dispose = await _disposeIdle(t, c);
    _emit('settings_30_roundtrips_dispose', 0, dispose);
  });

  testWidgets('keyboard_and_theme_changes', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 800);
    addTearDown(t.view.reset);
    final dark = ValueNotifier<bool>(false);
    addTearDown(dark.dispose);
    final c = FakeBunnyClient()..state['messages'] = _tenThousand();
    final home = BunnyHome(client: c, settings: await memorySettings());
    Widget app() => ValueListenableBuilder<bool>(
      valueListenable: dark,
      builder: (_, isDark, _) => bunnyApp(home, dark: isDark),
    );
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    final dynamic state = t.state(find.byType(BunnyHome));
    final scroll = state.scroll as ScrollController;
    // Warm-up toggle and keyboard.
    dark.value = true;
    await t.pumpAndSettle();
    dark.value = false;
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'warm keyboard');
    t.view.viewInsets = const FakeViewPadding(bottom: 240);
    await t.pumpAndSettle();
    t.view.resetViewInsets();
    FocusManager.instance.primaryFocus?.unfocus();
    await t.pumpAndSettle();
    for (var run = 0; run < _repeat; run++) {
      final beforeCalls = c.calls.length;
      final probe = _Probe()..start();
      final sw = Stopwatch()..start();
      final sim0 = t.binding.clock.now();
      final offsetBefore = scroll.offset;
      dark.value = true;
      await t.pumpAndSettle();
      final brightnessDark = Theme.of(t.element(find.byType(BunnyHome))).brightness;
      final mountedDark = _mountedBubbles(t);
      final offsetDark = scroll.offset;
      expect(brightnessDark, Brightness.dark);
      _expectBoundedBubbles(mountedDark);
      expect(offsetDark, closeTo(offsetBefore, 0.001));
      dark.value = false;
      await t.pumpAndSettle();
      final brightnessLight = Theme.of(t.element(find.byType(BunnyHome))).brightness;
      expect(brightnessLight, Brightness.light);
      final mountedLight = _mountedBubbles(t);
      _expectBoundedBubbles(mountedLight);
      final themeBuilds = probe.builds;
      final themeBubbleBuilds = probe.bubbles;
      final themeHomeBuilds = probe.home;
      // Keyboard inset and draft update on the same 10k chat.
      final draft = find.byKey(const Key('bunny.draft'));
      await t.enterText(draft, 'kbd $run');
      t.view.viewInsets = const FakeViewPadding(bottom: 240);
      await t.pumpAndSettle();
      final draftRect = t.getRect(draft);
      expect(find.text('kbd $run'), findsOneWidget);
      expect(draftRect.bottom, lessThanOrEqualTo(560 + 1));
      expect(t.takeException(), isNull);
      t.view.resetViewInsets();
      FocusManager.instance.primaryFocus?.unfocus();
      await t.pumpAndSettle();
      final residual = t.binding.transientCallbackCount;
      final scheduled = t.binding.hasScheduledFrame;
      expect(residual, 0);
      expect(scheduled, isFalse);
      final hostMs = sw.elapsedMilliseconds;
      final simMs = t.binding.clock.now().difference(sim0).inMilliseconds;
      probe.stop();
      final requests = c.calls.length - beforeCalls;
      _emit('keyboard_and_theme_changes', run, {
        'hostMs': hostMs,
        'simMs': simMs,
        'themeBuilds': themeBuilds,
        'themeBubbleBuilds': themeBubbleBuilds,
        'themeHomeBuilds': themeHomeBuilds,
        'mountedBubblesDark': mountedDark,
        'mountedBubblesLight': mountedLight,
        'brightnessDark': brightnessDark.name,
        'brightnessLight': brightnessLight.name,
        'scrollOffsetBefore': offsetBefore,
        'scrollOffsetDark': offsetDark,
        'draftInputBottom': draftRect.bottom,
        'requestsDuringChanges': requests,
        'residualTransientCallbacks': residual,
      });
    }
    final dispose = await _disposeIdle(t, c);
    _emit('keyboard_and_theme_changes_dispose', 0, dispose);
  });
}
