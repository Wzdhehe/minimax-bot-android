// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('history pagination loads older messages above the current page', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u2', 'role': 'user', 'text': '新问题', 'read': true},
      {'id': 'a2', 'role': 'assistant', 'text': '新回答'},
    ];
    client.state['nextCursor'] = 'cursor-1';
    client.older = [
      {'id': 'u1', 'role': 'user', 'text': '旧问题', 'read': true},
      {'id': 'a1', 'role': 'assistant', 'text': '旧回答'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.loadOlder')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.loadOlder')));
    await tester.pumpAndSettle();
    expect(client.calls.where((c) => c.$1 == 'history').single.$2, {'before': 'cursor-1'});
    expect(find.text('旧回答'), findsOneWidget);
    expect(find.text('新回答'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('旧回答')).dy,
      lessThan(tester.getTopLeft(find.text('新回答')).dy),
    );
    expect(find.byKey(const Key('bunny.loadOlder')), findsNothing);
  });

  testWidgets('failed turn shows error and retries the previous message', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '失败问题', 'read': true, 'turn': 'failed'},
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.text('回复失败'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.retry.u1')));
    await tester.pump();
    expect(client.sentBodies.last, {'text': '失败问题'});
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '失败问题', 'read': true, 'turn': 'completed'},
      {'id': 'a1', 'role': 'assistant', 'text': '重试成功'},
    ];
    client.state['terminal'] = 'completed';
    await tester.pump(const Duration(milliseconds: 360));
    await tester.pump();
    expect(find.text('重试成功'), findsOneWidget);
    expect(find.text('回复失败'), findsNothing);
  });

  testWidgets('send error keeps the optimistic bubble with a retry button', (tester) async {
    final client = FakeBunnyClient();
    client.failSend = 'offline';
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '会失败');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(find.text('发送失败'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.retry.local-1')));
    await tester.pump();
    expect(client.sentBodies.length, 2);
    expect(client.sentBodies.last, {'text': '会失败'});
    expect(find.text('发送失败'), findsNothing);
    expect(find.byKey(const Key('bunny.thinking')), findsOneWidget);
  });

  testWidgets('connection failure can reconnect', (tester) async {
    final client = FakeBunnyClient();
    client.failAction = 'state';
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.text('连接中断，请核对消息后再发送'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.reconnect')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.send')), findsOneWidget);
    expect(find.text('连接中断，请核对消息后再发送'), findsNothing);
  });

  testWidgets('tapping or long-pressing a bubble selects only it and offers copy/reply', (tester) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      {'id': 'u1', 'role': 'user', 'text': '你好', 'read': true},
      {'id': 'a1', 'role': 'assistant', 'text': '好的'},
    ];
    final settings = await memorySettings();
    final copied = mockClipboard(tester);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.copy.u1')), findsNothing);
    expect(find.byKey(const Key('bunny.reply.a1')), findsNothing);
    final userRect = tester.getRect(find.byKey(const Key('bunny.bubble.u1')));
    final assistantRect = tester.getRect(find.byKey(const Key('bunny.bubble.a1')));
    await tester.tap(find.byKey(const Key('bunny.bubble.u1')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.copy.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.reply.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.copy.a1')), findsNothing);
    // Selecting a bubble reveals the action row inside reserved space and
    // never shifts the bubbles around it.
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.u1'))), userRect);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.a1'))), assistantRect);
    await tester.tap(find.byKey(const Key('bunny.copy.u1')));
    await tester.pump();
    expect(copied, ['你好']);
    expect(find.text('已复制'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.copy.u1')), findsNothing);
    expect(find.byKey(const Key('bunny.copy.a1')), findsOneWidget);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.u1'))), userRect);
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.a1'))), assistantRect);
    // The reply actions line up with the assistant bubble's left edge.
    expect(
      tester.getTopLeft(find.byKey(const Key('bunny.copy.a1'))).dx,
      closeTo(tester.getTopLeft(find.byKey(const Key('bunny.bubble.a1'))).dx, 0.5),
    );
    await tester.longPress(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.menu.copy.a1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.menu.reply.a1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.menu.reply.a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.quote')), findsOneWidget);
    expect(find.textContaining('Bunny: 好的'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.u1')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.reply.u1')));
    await tester.pump();
    expect(find.textContaining('你: 你好'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.bubble.a1')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.reply.a1')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '回复它');
    await tester.pump();
    expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '回复它');
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    expect(client.sentBodies.single, {
      'text': '回复它',
      'quote': {'role': 'assistant', 'text': '好的'},
    });
    expect(find.byKey(const Key('bunny.quote')), findsNothing);
  });
}
