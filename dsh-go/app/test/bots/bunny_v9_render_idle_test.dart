// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_ask_card.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_model_sheet.dart';
import 'package:dsh_app/bunny/bunny_motion.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_task_sidebar.dart';
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

Future<int> sample(
  WidgetTester t,
  String label, {
  int steps = 600,
  int ms = 100,
  Future<void> Function()? action,
}) async {
  final binding = t.binding as _Frames;
  final start = binding.requests;
  final build = debugOnRebuildDirtyWidget, paint = debugOnProfilePaint;
  int builds = 0, paints = 0, cards = 0, tasks = 0;
  debugOnRebuildDirtyWidget = (e, b) {
    builds++;
    if (e.widget is BunnyTaskDetailPage) tasks++;
    if (e.widget is BunnyAskCard) cards++;
    build?.call(e, b);
  };
  debugOnProfilePaint = (r) {
    paints++;
    paint?.call(r);
  };
  try {
    if (action != null) {
      await action();
    } else {
      for (int i = 0; i < steps; i++) {
        await t.pump(Duration(milliseconds: ms));
      }
    }
  } finally {
    debugOnRebuildDirtyWidget = build;
    debugOnProfilePaint = paint;
  }
  final requests = binding.requests - start;
  debugPrint(
    'V9 $label pumps=$steps requests=$requests builds=$builds paints=$paints cards=$cards tasks=$tasks callbacks=${binding.transientCallbackCount}',
  );
  if (label == 'pending') expect(cards, 0);
  if (label == 'draft') expect(tasks, 0);
  return requests;
}

Future<void> warm(WidgetTester t) async {
  for (int i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 300));
  }
}

Future<void> close(WidgetTester t) async {
  await t.pumpWidget(const SizedBox());
  await t.pump();
  await t.pump();
  expect(t.binding.transientCallbackCount, 0);
  expect(t.binding.hasScheduledFrame, isFalse);
}

void main() {
  _Frames();
  testWidgets('high effort keeps feedback then rests and can re-enter', (t) async {
    final state = FakeBunnyClient().state;
    for (int i = 0; i < 2; i++) {
      await t.pumpWidget(
        bunnyApp(
          Scaffold(
            body: BunnyModelSheet(
              role: 'assistant',
              models: (state['models'] as List).cast<Map<String, dynamic>>(),
              selected: {...state['assistant'] as Map, 'effort': 'max'},
            ),
          ),
        ),
      );
      await warm(t);
      expect(find.byKey(const Key('bunny.effort.slider')), findsOneWidget);
      final count = await sample(t, 'effort$i');
      final slider = find.byKey(const Key('bunny.effort.slider'));
      final drag = await t.startGesture(t.getCenter(slider));
      await drag.moveBy(const Offset(-50, 0));
      await t.pump();
      await drag.cancel();
      await warm(t);
      await t.tapAt(t.getCenter(find.byKey(const Key('bunny.effort.low'))));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      await t.tapAt(t.getCenter(find.byKey(const Key('bunny.effort.max'))));
      await t.pump();
      expect(t.binding.transientCallbackCount, greaterThan(0));
      await close(t);
      expect(count, 0);
    }
  });
  testWidgets('thinking cached outside viewport, return, cover, resume and dispose', (t) async {
    final c = ScrollController();
    addTearDown(c.dispose);
    Widget app(bool enabled) => bunnyApp(
      TickerMode(
        enabled: enabled,
        child: Center(
          child: SizedBox(
            height: 180,
            child: ListView(controller: c, children: const [BunnyThinkingBubble(agent: true), SizedBox(height: 800)]),
          ),
        ),
      ),
    );
    await t.pumpWidget(app(true));
    await warm(t);
    final motion =
        t
                .widget<AnimatedBuilder>(
                  find.descendant(of: find.byType(BunnyThinkingDots), matching: find.byType(AnimatedBuilder)),
                )
                .animation
            as AnimationController;
    expect(await sample(t, 'visible', steps: 20), greaterThan(0));
    c.jumpTo(110);
    await warm(t);
    expect(find.byType(BunnyThinkingDots, skipOffstage: false), findsOneWidget);
    final hidden = await sample(t, 'cached');
    c.jumpTo(0);
    await warm(t);
    expect(await sample(t, 'return', steps: 20), greaterThan(0));
    await t.pumpWidget(app(false));
    await warm(t);
    expect(await sample(t, 'covered'), 0);
    await t.pumpWidget(app(true));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await warm(t);
    final inactive = await sample(t, 'inactive', steps: 30);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump(const Duration(seconds: 60));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await warm(t);
    expect(await sample(t, 'resume', steps: 20), greaterThan(0));
    await close(t);
    expect(motion.toStringDetails(), contains('DISPOSED'));
    debugPrint('V9 thinking disposed=1');
    expect(hidden, 0);
    expect(inactive, 0);
  });
  for (final status in ['skipped', 'pending', 'hidden']) {
    testWidgets('deadline $status', (t) async {
      final now = t.binding.clock.now;
      int skips = 0;
      final ask = <String, dynamic>{
        'createdAt': now().millisecondsSinceEpoch,
        'status': status == 'hidden' ? 'pending' : status,
        'steps': [
          {
            'question': 'Choose',
            'options': [
              {'label': 'A'},
            ],
          },
        ],
      };
      if (status == 'hidden') {
        ask['permission'] = {
          'requestId': 'perm_test-0001',
          'action': 'write',
          'schemaVersion': 1,
          'digest': 'a' * 64,
          'targetVersion': null,
        };
        ask['expiresAt'] = now().millisecondsSinceEpoch + 70000;
      }
      await t.pumpWidget(
        bunnyApp(
          Scaffold(
            body: TickerMode(
              enabled: status != 'hidden',
              child: BunnyAskCard(
                messageId: 'q',
                ask: ask,
                now: now,
                timeoutSeconds: 70,
                onSkip: (_) async {
                  skips++;
                },
                onAnswer: (_, _) async {},
              ),
            ),
          ),
        ),
      );
      await warm(t);
      final count = await sample(t, status);
      if (status == 'pending') {
        expect(count, 60);
        expect(t.widget<Text>(find.byKey(const Key('bunny.ask.countdown.q'))).data, contains('8s'));
      }
      expect(skips, 0);
      await t.pump(const Duration(seconds: 10));
      await t.pump();
      expect(skips, status == 'skipped' ? 0 : 1);
      await close(t);
      if (status != 'pending') expect(count, 0);
    });
  }
  testWidgets('main idle, keyboard, settings and ten thousand messages', (t) async {
    t.view.physicalSize = const Size(960, 850);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final c = FakeBunnyClient();
    c.state['messages'] = List.generate(
      10000,
      (i) => <String, dynamic>{'id': 'v9-$i', 'role': 'user', 'text': 'row $i', 'createdAtMs': 1700000000000 + i},
    );
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await warm(t);
    final idle = await sample(t, 'main');
    final input = find.byKey(const Key('bunny.draft'));
    await sample(
      t,
      'keyboard',
      steps: 16,
      action: () async {
        await t.enterText(input, 'sample');
        t.view.viewInsets = const FakeViewPadding(bottom: 240);
        await warm(t);
        expect(find.text('sample'), findsOneWidget);
        t.view.resetViewInsets();
        FocusManager.instance.primaryFocus?.unfocus();
        await warm(t);
      },
    );
    final list = Scrollable.of(t.element(find.text('row 9999').first)).position;
    await sample(
      t,
      'jumps',
      steps: 10,
      action: () async {
        for (int i = 0; i < 5; i++) {
          list.jumpTo(3200);
          await t.pump();
          list.jumpTo(0);
          await t.pump();
        }
      },
    );
    expect(find.text('row 9999'), findsOneWidget);
    await sample(
      t,
      'settings',
      steps: 18,
      action: () async {
        for (int i = 0; i < 3; i++) {
          await t.tap(find.byKey(const Key('bunny.preferences')).last);
          await t.pump();
          await t.pump(const Duration(milliseconds: 280));
          await t.pump();
          expect(find.byKey(const Key('bunny.models.providers')), findsOneWidget);
          await t.binding.handlePopRoute();
          await t.pump();
          await t.pump(const Duration(milliseconds: 240));
          await t.pump();
        }
      },
    );
    await warm(t);
    expect(list.pixels, 0);
    final after = await sample(t, 'after');
    await close(t);
    expect(idle, 0);
    expect(after, 0);
  });
  testWidgets('task stream paints the draft without rebuilding the task page', (t) async {
    int calls = 0;
    bool done = false;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (action, [body]) async {
            if (action != 'task') return {};
            return {
              'task': {'sessionId': 'job', 'title': 'Task', 'state': done ? 'completed' : 'running'},
              'events': [],
              'nextCursor': 0,
              'hasMore': false,
              'widgetsEnabled': true,
              if (!done) 'widgetDraft': 'chunk ${++calls}',
            };
          },
        ),
      ),
    );
    await warm(t);
    final initial = calls;
    await sample(t, 'draft', steps: 10, ms: 650);
    expect(calls - initial, 10);
    expect(find.text('chunk $calls', findRichText: true), findsWidgets);
    done = true;
    await warm(t);
    expect(find.text('chunk $calls', findRichText: true), findsNothing);
    expect(find.byType(BunnyThinkingDots), findsNothing);
    await close(t);
  });
  testWidgets('browser preview is still when the page does not change', (t) async {
    BunnyBrowser.state.value = {'task': 'demo', 'instance': 1, 'manual': false, 'phase': 'ready'};
    addTearDown(() => BunnyBrowser.state.value = null);
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyBrowserCard(task: 'demo', call: (a, [b]) async => {}),
        ),
      ),
    );
    await warm(t);
    expect(await sample(t, 'browser'), 0);
    await close(t);
  });
  testWidgets('sidebar can toggle reduced motion twice with a running task', (t) async {
    t.view.physicalSize = const Size(390, 1200);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final settings = await memorySettings();
    Widget app(bool reduce) => bunnyApp(
      Scaffold(
        body: MediaQuery(
          data: MediaQueryData(disableAnimations: reduce),
          child: BunnyTaskSidebar(
            settings: settings,
            onOpenTask: (task) async {},
            onOpenLibrary: () async {},
            call: (action, [body]) async => action != 'tasks'
                ? {}
                : {
                    'tasks': [
                      {
                        'sessionId': 'job',
                        'title': 'running',
                        'state': 'running',
                        'updatedAtMs': 1700000000000,
                        'latestSeq': 1,
                      },
                    ],
                    'total': 1,
                    'hasMore': false,
                  },
          ),
        ),
      ),
    );
    for (final reduce in [false, true, false, true]) {
      await t.pumpWidget(app(reduce));
      await warm(t);
      if (find.byKey(const Key('bunny.drawer.search')).evaluate().isNotEmpty) {
        await t.tap(find.byKey(const Key('bunny.drawer.search')));
        await warm(t);
        FocusManager.instance.primaryFocus?.unfocus();
        await warm(t);
      }
      expect(find.byKey(const Key('bunny.task.runningDot')), reduce ? findsNothing : findsOneWidget);
      if (reduce) expect(await sample(t, 'reduce', steps: 20), 0);
    }
    await close(t);
  });

  testWidgets('expiry in background reconciles once on resume', (t) async {
    final now = t.binding.clock.now;
    int skips = 0;
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyAskCard(
            messageId: 'background',
            ask: {
              'createdAt': now().millisecondsSinceEpoch,
              'status': 'pending',
              'steps': [
                {
                  'question': 'Choose',
                  'options': [
                    {'label': 'A'},
                  ],
                },
              ],
            },
            timeoutSeconds: 5,
            now: now,
            onSkip: (_) async {
              skips++;
            },
            onAnswer: (_, _) async {},
          ),
        ),
      ),
    );
    final counter = find.byKey(const Key('bunny.ask.countdown.background'));
    expect(counter, findsOneWidget);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump(const Duration(seconds: 8));
    expect(skips, 1);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await warm(t);
    expect(counter, findsNothing);
    expect(skips, 1);
    await close(t);
  });
}
