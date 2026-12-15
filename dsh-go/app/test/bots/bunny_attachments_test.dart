// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:typed_data';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('image attachment is attached, sent as base64 and cleared after send', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..image = BunnyAttachment(
        name: 'pic.png',
        mime: 'image/png',
        kind: BunnyAttachmentKind.image,
        size: 3,
        bytes: Uint8List.fromList([1, 2, 3]),
      );
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, picker: picker, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.image')));
    await tester.pumpAndSettle();
    expect(picker.imageCalls, 1);
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    expect(find.textContaining('pic.png'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '看图');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    final file = client.sentBodies.single['file'] as Map<String, dynamic>;
    expect(file['name'], 'pic.png');
    expect(file['base64'], 'AQID');
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
  });

  testWidgets('arbitrary local file uploads to guest asset store without cloud base64', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..file = BunnyAttachment(
        name: 'archive.zip',
        mime: 'application/zip',
        kind: BunnyAttachmentKind.file,
        size: 3,
        bytes: Uint8List.fromList([1, 2, 3]),
        localOnly: true,
      );
    final settings = await memorySettings();
    await tester.pumpWidget(
      bunnyApp(BunnyHome(client: client, picker: picker, settings: settings)),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    expect(find.textContaining('任意文件'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    expect(picker.fileCalls, 1);
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    expect(find.textContaining('archive.zip'), findsOneWidget);
    expect(find.textContaining('仅本地'), findsOneWidget);
    expect(client.calls.where((c) => c.$1 == 'attachment').map((c) => c.$2?['op']).toList(),
        ['begin', 'chunk', 'finish']);
    expect(client.sentBodies, isEmpty);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '看看这个压缩包');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    final file = client.sentBodies.single['file'] as Map<String, dynamic>;
    expect(file, {
      'name': 'archive.zip',
      'mime': 'application/zip',
      'local': true,
      'size': 3,
      'attachmentId': 'att-1',
    });
    expect(file.containsKey('base64'), isFalse);
  });

  testWidgets('video attachment uploads through native Files API and sends mm_file ref', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..video = const BunnyAttachment(
        name: 'clip.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 1024 * 1024,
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
    await tester.pumpAndSettle();
    expect(uploader.calls.single, {
      'path': '/tmp/clip.mp4',
      'name': 'clip.mp4',
      'mime': 'video/mp4',
      'providerId': 'p',
      'modelId': 'MiniMax-M3',
    });
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '看视频');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    final file = client.sentBodies.single['file'] as Map<String, dynamic>;
    expect(file, {'name': 'clip.mp4', 'mime': 'video/mp4', 'ref': 'mm_file://video-1'});
  });

  testWidgets('small video falls back inline after upload failure, large video reports error', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..video = const BunnyAttachment(
        name: 'small.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 4,
        path: '/tmp/small.mp4',
      );
    final uploader = FakeUploader()..error = const BunnyAttachmentException('upload_failed');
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
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('bunny.draft')), '内联视频');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.send')));
    await tester.pump();
    final file = client.sentBodies.single['file'] as Map<String, dynamic>;
    expect(file['name'], 'small.mp4');
    expect(file.containsKey('ref'), isFalse);
    expect(file['base64'], isNotEmpty);

    final client2 = FakeBunnyClient();
    final picker2 = FakePicker()
      ..video = const BunnyAttachment(
        name: 'big.mp4',
        mime: 'video/mp4',
        kind: BunnyAttachmentKind.video,
        size: 2 * 1024 * 1024,
        path: '/tmp/big.mp4',
      );
    final uploader2 = FakeUploader()..error = const BunnyAttachmentException('upload_failed');
    await tester.pumpWidget(bunnyApp(BunnyHome(
      key: UniqueKey(),
      client: client2,
      picker: picker2,
      uploader: uploader2,
      settings: settings,
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.video')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
    expect(find.text('视频上传失败'), findsOneWidget);
  });

  testWidgets('ASR mic is shown only with a key, records and fills the draft', (tester) async {
    final client = FakeBunnyClient();
    final voice = FakeVoice();
    final asr = FakeAsr()..text = '你好语音';
    final settings = await memorySettings(secrets: {'bunny_asr': 'asr-secret'});
    await tester.pumpWidget(bunnyApp(BunnyHome(
      client: client,
      voice: voice,
      asr: asr,
      settings: settings,
    )));
    await tester.pumpAndSettle();
    await pumpUntil(tester, () => find.byKey(const Key('bunny.mic')).evaluate().isNotEmpty);
    await tester.tap(find.byKey(const Key('bunny.mic')));
    await tester.pump();
    expect(voice.requestCalls, 1);
    expect(voice.startCalls, 1);
    expect(voice.maxSeconds, 120);
    await tester.tap(find.byKey(const Key('bunny.mic')));
    await tester.pump();
    await tester.pump();
    expect(voice.stopCalls, 1);
    expect(asr.seenKey, 'asr-secret');
    expect(asr.seenWav, voice.wav);
    final field = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(field.controller!.text, '你好语音');
    expect(find.text('asr-secret'), findsNothing);
  });

  testWidgets('ASR mic is hidden without a key or when disabled in settings', (tester) async {
    final client = FakeBunnyClient();
    final noKey = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: noKey)));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const Key('bunny.mic')), findsNothing);

    final disabled = await memorySettings(
      secrets: {'bunny_asr': 'asr-secret'},
      prefsValues: {'bunny_asr_mic': false},
    );
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: disabled)));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const Key('bunny.mic')), findsNothing);
  });

  testWidgets('ASR failure shows a generic error without the key', (tester) async {
    final client = FakeBunnyClient();
    final voice = FakeVoice();
    final asr = FakeAsr()..error = const BunnyAsrException();
    final settings = await memorySettings(secrets: {'bunny_asr': 'asr-secret'});
    await tester.pumpWidget(bunnyApp(BunnyHome(
      client: client,
      voice: voice,
      asr: asr,
      settings: settings,
    )));
    await tester.pumpAndSettle();
    await pumpUntil(tester, () => find.byKey(const Key('bunny.mic')).evaluate().isNotEmpty);
    await tester.tap(find.byKey(const Key('bunny.mic')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.mic')));
    await tester.pump();
    await tester.pump();
    expect(find.text('语音转写失败'), findsOneWidget);
    expect(find.textContaining('asr-secret'), findsNothing);
  });
}
