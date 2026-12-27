// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:dsh_app/bunny/bunny_mmx.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

final class _Image extends PlatformFile {
  _Image(this.size);
  final int size;
  @override
  String get name => 'private.JPG';
  @override
  Stream<Uint8List> readAsByteStream() async* {
    yield Uint8List(size);
    yield Uint8List.fromList([3]);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets('MMX polls only visible foreground jobs and stops when empty', (tester) async {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    int polls = 0;
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    messenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      if (call.method == 'mmxPoll') {
        polls++;
        return 'Running';
      }
      return {'voice': 'test', 'jobs': polls < 2 ? ['job'] : []};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyMmx.channel, null));
    await tester.pumpWidget(bunnyApp(const BunnyMmxPage()));
    await tester.pumpAndSettle();
    final nav = Navigator.of(tester.element(find.byType(BunnyMmxPage)));
    nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold()));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 31));
    expect(polls, 0);
    nav.pop();
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 16));
    await tester.pump();
    expect(polls, 1);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pump(const Duration(seconds: 31));
    expect(polls, 1);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump(const Duration(seconds: 16));
    await tester.pump();
    await tester.pump(const Duration(seconds: 31));
    expect(polls, 2);
  });

  testWidgets('Vision cancels, bounds streamed input and passes only approved bytes to Main', (tester) async {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final approvals = <Map>[];
    messenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      if (call.method == 'mmxState') return {'ready': true};
      expect(call.method, 'mmxApprove');
      approvals.add(call.arguments as Map);
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyMmx.channel, null));
    await tester.pumpWidget(bunnyApp(const Scaffold(body: Text('pick'))));
    const question = 'MMX · vision describe\nDescribe this\n将发送至 MiniMax，可能计费。是否允许？';
    Future<bool> approve(PlatformFile? file) =>
        BunnyMmx.approve(tester.element(find.text('pick')), 'perm_12345678', question, pick: () async => file);
    expect(await approve(null), false);
    expect(await approve(_Image(10485760)), false);
    expect(approvals, isEmpty);
    expect(await approve(_Image(2)), true);
    expect(approvals.single, {
      'id': 'perm_12345678',
      'question': question,
      'extension': 'jpeg',
      'bytes': [0, 0, 3],
    });
  });
  testWidgets('MMX stores only provider reference and voice, verification is explicit', (tester) async {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final methods = <String>[];
    String? provider;
    messenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      methods.add(call.method);
      if (call.method == 'mmxSave') {
        expect(call.arguments, {'provider': 'saved', 'voice': 'test'});
        provider = 'saved';
      }
      return {
        'providers': [
          {'id': 'saved', 'name': 'MiniMax', 'host': 'api.minimax.cn'},
        ],
        'provider': provider,
        'ready': provider != null,
        'voice': 'test',
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyMmx.channel, null));
    await tester.pumpWidget(bunnyApp(const BunnyMmxPage()));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('MiniMax · api.minimax.cn').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存设置'));
    await tester.pumpAndSettle();
    expect(methods, ['mmxState', 'mmxSave']);
    await tester.tap(find.text('验证 Key'));
    await tester.pumpAndSettle();
    expect(methods, ['mmxState', 'mmxSave', 'mmxVerify', 'mmxState']);
  });
}
