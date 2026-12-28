// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:typed_data';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

Map<String, dynamic> selectedModel(FakeBunnyClient client, [String id = 'MiniMax-M3']) {
  final models = (client.state['models'] as List).cast<Map>();
  return models.firstWhere((entry) => entry['modelId'] == id) as Map<String, dynamic>;
}

void main() {
  testWidgets('large video on a non-anthropic protocol is rejected before upload', (tester) async {
    final client = FakeBunnyClient();
    final model = selectedModel(client);
    model['apiFormat'] = 'openai-completions';
    model['inputs'] = ['text', 'video'];
    final picker = FakePicker()
      ..video = const BunnyAttachment(
        name: 'clip.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 2 * 1024 * 1024,
        path: '/tmp/clip.mp4',
      );
    final uploader = FakeUploader();
    final settings = await memorySettings();
    await tester.pumpWidget(
      bunnyApp(BunnyHome(client: client, picker: picker, uploader: uploader, settings: settings)),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '看视频');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.video')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(uploader.calls, isEmpty);
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
    expect(find.text('当前模型协议不支持视频引用'), findsOneWidget);
    final field = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(field.controller!.text, '看视频');
  });

  testWidgets('video on a model without video input is rejected before upload', (tester) async {
    final client = FakeBunnyClient();
    final model = selectedModel(client);
    model['inputs'] = ['text'];
    final picker = FakePicker()
      ..video = const BunnyAttachment(
        name: 'clip.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 2 * 1024 * 1024,
        path: '/tmp/clip.mp4',
      );
    final uploader = FakeUploader();
    final settings = await memorySettings();
    await tester.pumpWidget(
      bunnyApp(BunnyHome(client: client, picker: picker, uploader: uploader, settings: settings)),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.video')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(uploader.calls, isEmpty);
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
    expect(find.text('当前模型不支持此文件类型'), findsOneWidget);
  });

  testWidgets('small video on a non-anthropic model inlines without uploading', (tester) async {
    final client = FakeBunnyClient();
    final model = selectedModel(client);
    model['apiFormat'] = 'openai-completions';
    model['inputs'] = ['text', 'video'];
    final picker = FakePicker()
      ..video = const BunnyAttachment(
        name: 'small.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 4,
        path: '/tmp/small.mp4',
      );
    final uploader = FakeUploader();
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(
      client: client,
      picker: picker,
      uploader: uploader,
      settings: settings,
      readFile: (path) async => Uint8List.fromList([9, 8, 7, 6]),
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.video')));
    await tester.pumpAndSettle();
    expect(uploader.calls, isEmpty);
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '内联视频');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    final file = client.sentBodies.single['file'] as Map<String, dynamic>;
    expect(file.containsKey('ref'), isFalse);
    expect(file['base64'], isNotEmpty);
  });

  testWidgets('budget rejection keeps the draft and shows a specific prompt without retrying', (tester) async {
    final client = FakeBunnyClient();
    client.handler = (action, body) async {
      if (action == 'send') throw const BunnyAttachmentException('request_too_large');
      return {};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '很长的请求');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
    expect(client.sentBodies, isEmpty);
    expect(find.text('请求超出大小预算，请精简内容或附件'), findsOneWidget);
    final field = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(field.controller!.text, '很长的请求');
    expect(find.byKey(const Key('bunny.retry.local-1')), findsNothing);
    expect(find.byKey(const Key('bunny.check.local-1')), findsOneWidget);
  });

  testWidgets('unsupported file rejection keeps draft and attachment', (tester) async {
    final client = FakeBunnyClient();
    client.handler = (action, body) async {
      if (action == 'send') throw const BunnyAttachmentException('unsupported_file');
      return {};
    };
    final picker = FakePicker()
      ..file = BunnyAttachment(
        name: 'note.txt',
        mime: 'text/plain',
        kind: BunnyAttachmentKind.file,
        size: 3,
        bytes: Uint8List.fromList([1, 2, 3]),
        localOnly: true,
      );
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, picker: picker, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '请处理');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(client.calls.where((call) => call.$1 == 'send').length, 1);
    expect(find.text('当前模型不支持此文件类型'), findsOneWidget);
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    final field = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(field.controller!.text, '请处理');
  });
}
