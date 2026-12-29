// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_model_sheet.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('settings route separates provider keys and stores task preferences', (tester) async {
    final client = FakeBunnyClient();
    var enabled = false;
    var ptc = true;
    client.handler = (action, body) async {
      if (action == 'spaces' && body?['op'] == 'ptc') {
        ptc = body?['enabled'] as bool? ?? ptc;
        return {'__handled__': true, 'ptc': ptc};
      }
      if (action == 'spaces' && body?['op'] == 'skydive') {
        enabled = body?['enabled'] as bool? ?? enabled;
        return {'__handled__': true, 'skydive': enabled};
      }
      return {};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.preferences')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.models.assistant')), findsNothing);
    expect(find.byKey(const Key('bunny.models.mmx')), findsOneWidget);
    expect(find.text('自定义供应商'), findsOneWidget);
    final voice = find.byKey(const Key('bunny.models.asr'));
    await tester.scrollUntilVisible(voice, 300, scrollable: find.byType(Scrollable).last);
    await tester.pumpAndSettle();
    expect(find.text('语音输入'), findsOneWidget);
    final execution = find.byKey(const Key('bunny.models.execution'));
    await tester.scrollUntilVisible(execution, -300, scrollable: find.byType(Scrollable).last);
    await tester.pumpAndSettle();
    await tester.tap(execution);
    await tester.pumpAndSettle();
    final toggle = find.byKey(const Key('bunny.preferences.skydive'));
    final sections = find.descendant(
      of: find.byKey(const Key('bunny.preferences.sections')),
      matching: find.byType(Scrollable),
    ).first;
    await tester.scrollUntilVisible(toggle, 300, scrollable: sections);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(toggle).value, isFalse);
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(enabled, isTrue);
    expect(tester.widget<SwitchListTile>(toggle).value, isTrue);
    final ptcTile = find.byKey(const Key('bunny.preferences.ptc'));
    await tester.ensureVisible(ptcTile);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(ptcTile).value, isTrue);
    await tester.tap(ptcTile);
    await tester.pumpAndSettle();
    expect(ptc, isFalse);
    expect(enabled, isTrue);
    expect(tester.widget<SwitchListTile>(ptcTile).value, isFalse);
    final archive = find.byKey(const Key('bunny.models.archive'));
    await tester.scrollUntilVisible(archive, -300, scrollable: sections);
    await tester.pumpAndSettle();
    await tester.tap(archive);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.days.14')));
    await tester.pumpAndSettle();
    expect(await settings.archiveDays(), 14);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    final chat = find.byKey(const Key('bunny.models.chat'));
    await tester.ensureVisible(chat);
    await tester.pumpAndSettle();
    await tester.tap(chat);
    await tester.pumpAndSettle();
    expect(await settings.immediateSend(), isFalse);
    await tester.scrollUntilVisible(find.text('立即发送'), 300, scrollable: sections);
    await tester.pumpAndSettle();
    await tester.tap(find.text('立即发送'));
    await tester.pumpAndSettle();
    expect(await settings.immediateSend(), isTrue);
  });

  test('bunny effort sorting is weak to strong and keeps unknown levels', () {
    expect(bunnySortEfforts(['max', 'xhigh', 'low', 'medium', 'high']), ['low', 'medium', 'high', 'xhigh', 'max']);
    expect(bunnySortEfforts(['custom-b', 'high', 'low', 'custom-a', 'high']), ['custom-b', 'low', 'high', 'custom-a']);
  });

  testWidgets('provider save waits for retiring runtime without starting twice', (tester) async {
    const channel = MethodChannel('minimax/bot-runtime');
    final messenger = tester.binding.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'status') return {'phase': 'stopping'};
      if (call.method == 'descriptor' && calls.length > 2) {
        return {'baseUrl': 'http://127.0.0.1:45123', 'token': '0' * 64};
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final client = BunnyClient();
    addTearDown(client.close);
    final result = client.connect();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 251));
    await result;
    expect(calls, ['start', 'descriptor', 'status', 'descriptor']);
  });

  for (final dark in [true, false]) {
    testWidgets('Bunny fits a narrow keyboard without old spaces/delegate/overscroll, dark=$dark', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      final client = FakeBunnyClient();
      client.state['messages'] = [
        {'id': 'u1', 'role': 'user', 'text': '你好', 'read': true},
        {'id': 'a1', 'role': 'assistant', 'text': '你好！'},
      ];
      final settings = await memorySettings();
      await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings), dark: dark));
      await tester.pumpAndSettle();
      final outgoing = tester.widget<Text>(find.text('你好')).style!;
      expect(outgoing.decoration, TextDecoration.none);
      expect(outgoing.inherit, isFalse);
      expect(find.text('Bunny'), findsWidgets);
      expect(find.text('交办'), findsNothing);
      expect(find.text('空间'), findsNothing);
      expect(find.text('新建空间'), findsNothing);
      expect(find.byKey(const Key('bunny.attach')), findsOneWidget);
      expect(find.byKey(const Key('bunny.permission')), findsOneWidget);
      expect(find.byKey(const Key('bunny.send')), findsOneWidget);
      final listView = tester.widget<ListView>(find.byType(ListView));
      final physics = listView.physics;
      expect(physics is ClampingScrollPhysics || physics?.parent is ClampingScrollPhysics, isTrue);
      expect(tester.takeException(), isNull);
      tester.view.viewInsets = const FakeViewPadding(bottom: 285);
      await tester.enterText(find.byKey(const Key('bunny.draft')), '第一行\n第二行\n第三行');
      await tester.pumpAndSettle();
      expect(tester.getBottomRight(find.byKey(const Key('bunny.send'))).dy, lessThanOrEqualTo(283));
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('history renders each assistant segment as its own bubble with read receipt', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '旧问题', 'read': true},
      {'id': 'a1', 'role': 'assistant', 'text': '第一条'},
      {'id': 'a2', 'role': 'assistant', 'text': '第二条'},
      {'id': 'u2', 'role': 'user', 'text': '未读问题'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.bubble.a1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.bubble.a2')), findsOneWidget);
    expect(find.text('第一条'), findsOneWidget);
    expect(find.text('第二条'), findsOneWidget);
    expect(find.byKey(const Key('bunny.read.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.read.u2')), findsNothing);
    expect(find.byIcon(Icons.copy_rounded), findsNothing);
    expect(find.byIcon(Icons.stop_rounded), findsNothing);
  });

  testWidgets('waiting shows thinking ellipsis, read receipt, stop, then loads final text only', (tester) async {
    final client = FakeBunnyClient();
    client.progressQueue.add({
      'active': {'id': 'run-1', 'read': true},
    });
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    final draftRight = tester.getRect(find.byKey(const Key('bunny.draft'))).right;
    expect(tester.getRect(find.byKey(const Key('bunny.send'))).right, closeTo(draftRight, 1));
    await tester.enterText(find.byKey(const Key('bunny.draft')), '你好');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(client.sentBodies.single, {'text': '你好'});
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
    expect(find.textContaining('正在思考'), findsOneWidget);
    expect(find.byKey(const Key('bunny.thinking.avatar')), findsOneWidget);
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    expect(find.byKey(const Key('bunny.send')), findsNothing);
    await tester.pump(const Duration(milliseconds: 360));
    expect(find.byKey(const Key('bunny.read.local-1')), findsOneWidget);
    expect(find.textContaining('正在思考'), findsOneWidget);
    expect(find.byKey(const Key('bunny.thinking.avatar')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.stop')));
    await tester.pump();
    expect(client.calls.where((c) => c.$1 == 'stop').single.$2, <String, dynamic>{'id': 'run-1'});
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '你好', 'read': true, 'turn': 'completed'},
      {'id': 'a1', 'role': 'assistant', 'text': '最终正文'},
    ];
    client.state['terminal'] = 'completed';
    await tester.pump(const Duration(milliseconds: 360));
    await tester.pump();
    expect(find.byKey(const Key('bunny.thinking')), findsNothing);
    expect(find.text('最终正文'), findsOneWidget);
    expect(find.byKey(const Key('bunny.send')), findsOneWidget);
  });

  testWidgets('permission selector only offers three local modes and persists', (tester) async {
    final client = FakeBunnyClient();
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.permission')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.permission.option.default')), findsOneWidget);
    expect(find.byKey(const Key('bunny.permission.option.auto')), findsOneWidget);
    expect(find.byKey(const Key('bunny.permission.option.bypassPermissions')), findsOneWidget);
    expect(find.text('跟随全局'), findsNothing);
    expect(find.byKey(const Key('bunny.permission.option.follow')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.permission.option.auto')));
    await tester.pumpAndSettle();
    expect(client.calls.last.$1, 'permission');
    expect(client.calls.last.$2, <String, dynamic>{'mode': 'auto'});
    expect(client.state['permission'], 'auto');
    expect(find.text('自动'), findsOneWidget);
  });

  testWidgets('effort slider supports touch dragging and magnetic preset snap', (tester) async {
    final client = FakeBunnyClient();
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.models')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.byKey(const Key('bunny.models.assistant')));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    final low = find.byKey(const Key('bunny.effort.low'));
    final high = find.byKey(const Key('bunny.effort.high'));
    final max = find.byKey(const Key('bunny.effort.max'));
    // Preset markers ignore pointer events. The track receives the tap.
    await tester.tapAt(tester.getCenter(low));
    await tester.pump(const Duration(milliseconds: 260));
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'low');

    final lowCenter = tester.getCenter(low);
    final highCenter = tester.getCenter(high);
    final gesture = await tester.startGesture(lowCenter);
    await gesture.moveTo(Offset(lowCenter.dx + 40, lowCenter.dy));
    await tester.pump(const Duration(milliseconds: 16));
    await gesture.moveTo(Offset(highCenter.dx + 8, lowCenter.dy));
    await tester.pump(const Duration(milliseconds: 16));
    // Within the snap zone the thumb snaps to high before the finger lifts.
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'high');
    await gesture.up();
    await tester.pump(const Duration(milliseconds: 260));
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'high');

    // Dragging all the way to the highest preset keeps working from a dot.
    final maxCenter = tester.getCenter(max);
    final second = await tester.startGesture(tester.getCenter(high));
    await second.moveTo(Offset(maxCenter.dx - 30, maxCenter.dy));
    await tester.pump(const Duration(milliseconds: 16));
    await second.moveTo(maxCenter);
    await tester.pump(const Duration(milliseconds: 16));
    await second.up();
    await tester.pump(const Duration(milliseconds: 260));
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'max');
    // Highest level starts the repeating right-to-left light effect; keep pumps bounded.
    await tester.pump(const Duration(milliseconds: 120));
    await tester.tap(find.byKey(const Key('bunny.model.confirm')));
    await tester.pumpAndSettle();
    expect(client.state['assistant'], {
      'providerId': 'p',
      'modelId': 'MiniMax-M3',
      'effort': 'max',
      'contextWindow': 512000,
    });
  });

  testWidgets('model selection exposes effort levels, context and no delegate button', (tester) async {
    final client = FakeBunnyClient();
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.settings_outlined), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.models')));
    await tester.pumpAndSettle();
    expect(find.text('MiniMax-M3 · 默认 · 512K'), findsOneWidget);
    expect(find.byKey(const Key('bunny.models.assistant')), findsOneWidget);
    expect(find.byKey(const Key('bunny.models.task')), findsOneWidget);
    expect(find.byKey(const Key('bunny.models.mmx')), findsNothing);
    expect(find.byKey(const Key('bunny.models.providers')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.models.assistant')));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const Key('bunny.effort.default')), findsOneWidget);
    expect(find.byKey(const Key('bunny.effort.slider')), findsOneWidget);
    expect(find.byKey(const Key('bunny.effort.low')), findsOneWidget);
    expect(find.byKey(const Key('bunny.effort.high')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, '模型默认');
    final lowX = tester.getCenter(find.byKey(const Key('bunny.effort.low'))).dx;
    final mediumX = tester.getCenter(find.byKey(const Key('bunny.effort.medium'))).dx;
    final highX = tester.getCenter(find.byKey(const Key('bunny.effort.high'))).dx;
    final xhighX = tester.getCenter(find.byKey(const Key('bunny.effort.xhigh'))).dx;
    final maxX = tester.getCenter(find.byKey(const Key('bunny.effort.max'))).dx;
    expect(lowX < mediumX && mediumX < highX && highX < xhighX && xhighX < maxX, isTrue);
    expect(find.text('512K'), findsOneWidget);
    await tester.tapAt(tester.getCenter(find.byKey(const Key('bunny.effort.low'))));
    await tester.pump(const Duration(milliseconds: 120));
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'low');
    await tester.tapAt(tester.getCenter(find.byKey(const Key('bunny.effort.high'))));
    await tester.pump(const Duration(milliseconds: 120));
    expect(tester.widget<Text>(find.byKey(const Key('bunny.effort.current'))).data, 'high');
    expect(find.text('低'), findsNothing);
    expect(find.text('高'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.model.confirm')));
    await tester.pumpAndSettle();
    expect(client.calls.where((c) => c.$1 == 'model').last.$2, <String, dynamic>{
      'role': 'assistant',
      'providerId': 'p',
      'modelId': 'MiniMax-M3',
      'effort': 'high',
    });
    expect(client.state['assistant'], {
      'providerId': 'p',
      'modelId': 'MiniMax-M3',
      'effort': 'high',
      'contextWindow': 512000,
    });
    await tester.tap(find.byKey(const Key('bunny.models')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('MiniMax-M3 · high · 512K'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.models.task')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.byKey(const Key('bunny.model.option.task.p.Worker')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('此模型未提供思考强度档位'), findsOneWidget);
    expect(find.byKey(const Key('bunny.effort.slider')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.model.confirm')));
    await tester.pumpAndSettle();
    expect(client.calls.where((c) => c.$1 == 'model').last.$2, <String, dynamic>{
      'role': 'task',
      'providerId': 'p',
      'modelId': 'Worker',
    });
    expect(find.text('交办'), findsNothing);
    final config = tester.widget<ScrollConfiguration>(
      find.byWidgetPredicate((widget) => widget is ScrollConfiguration && widget.behavior is BunnyNoStretchScrollBehavior).first,
    );
    expect(config.behavior, isA<BunnyNoStretchScrollBehavior>());
    final physics = config.behavior.getScrollPhysics(tester.element(find.byType(Scaffold)));
    expect(physics, isA<ClampingScrollPhysics>());
    final child = const SizedBox();
    expect(
      config.behavior.buildOverscrollIndicator(
        tester.element(find.byType(Scaffold)),
        child,
        const ScrollableDetails(direction: AxisDirection.down),
      ),
      same(child),
    );
  });
}
