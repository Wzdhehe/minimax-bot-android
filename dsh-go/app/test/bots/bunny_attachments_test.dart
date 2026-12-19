// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_mmx.dart';
import 'package:flutter/services.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  test('large photo preview remains local when sending a reference', () {
    final photo = BunnyAttachment(
      name: 'camera.jpg',
      mime: 'image/jpeg',
      kind: BunnyAttachmentKind.image,
      size: bunnyImageInlineMaxBytes + 1,
      localFileId: 'lf_example12345',
      seekable: true,
    ).withThumb(Uint8List.fromList([1, 2, 3]));
    expect(photo.thumb, isNotNull);
    expect(photo.toSend()['fileId'], 'lf_example12345');
    expect(photo.toSend(), isNot(contains('thumb')));
    expect(photo.toSend(), isNot(contains('base64')));
  });

  for (final task in [false, true]) {
    testWidgets('camera previews only, cancel keeps draft and photo, task=$task', (tester) async {
      final client = FakeBunnyClient();
      final picker = FakePicker()
        ..image = BunnyAttachment(
          name: 'camera.jpg',
          mime: 'image/jpeg',
          kind: BunnyAttachmentKind.image,
          size: 3,
          bytes: Uint8List.fromList([1, 2, 3]),
        );
      var sends = 0;
      final chat = BunnyTaskChat(
        catalog: client.state,
        showTime: (_) {},
        send: (_) async {
          sends++;
          return true;
        },
        layout: (composer, bubble, restore) => Scaffold(body: Align(alignment: Alignment.bottomCenter, child: composer)),
      );
      await tester.pumpWidget(bunnyApp(BunnyHome(
        client: client,
        picker: picker,
        settings: await memorySettings(),
        taskChat: task ? chat : null,
      )));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(Key(task ? 'bunny.task.append.field' : 'bunny.draft')), 'Draft text');
      for (var attempt = 0; attempt < 2; attempt++) {
        await tester.tap(find.byKey(const Key('bunny.attach')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('bunny.attach.camera')));
        await tester.pumpAndSettle();
        expect(find.textContaining('camera.jpg'), findsOneWidget);
        expect(find.text('Draft text'), findsOneWidget);
        expect(picker.cameraCalls, attempt + 1);
        expect(picker.imageCalls, 0);
        expect(client.sentBodies, isEmpty);
        expect(sends, 0);
        picker.image = null;
      }
    });
  }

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
    expect(find.textContaining('任意文件；由助手按需读取内容'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    expect(picker.fileCalls, 1);
    expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
    expect(find.textContaining('archive.zip'), findsOneWidget);
    expect(find.textContaining('本地文件'), findsOneWidget);
    expect(find.textContaining('仅本地'), findsNothing);
    expect(find.textContaining('未上传'), findsNothing);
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
    expect(find.text('本地文件'), findsOneWidget);
    expect(find.textContaining('未上传'), findsNothing);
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
    int calls = 0;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      if (call.method == 'mmxState') return {'ready':true};
      expect(call.method, 'mmxMic');
      expect(call.arguments, {'bytes':voice.wav});
      calls++;
      return '你好语音';
    });
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(
      client: client,
      voice: voice,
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
    expect(calls,1);
    final field = tester.widget<TextField>(find.byKey(const Key('bunny.draft')));
    expect(field.controller!.text, '你好语音');
    expect(find.text('asr-secret'), findsNothing);
  });

  testWidgets('ASR mic is hidden without a key or when disabled in settings', (tester) async {
    final client = FakeBunnyClient();
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async => {'ready': false});
    final noKey = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: noKey)));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const Key('bunny.mic')), findsNothing);

    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async => {'ready': true});
    final disabled = await memorySettings(
      prefsValues: {'bunny_asr_mic': false},
    );
    await tester.pumpWidget(bunnyApp(BunnyHome(key:UniqueKey(),client: FakeBunnyClient(), settings: disabled)));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const Key('bunny.mic')), findsNothing);
  });

  testWidgets('ASR failure shows a generic error without the key', (tester) async {
    final client = FakeBunnyClient();
    final voice = FakeVoice();
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
      if (call.method == 'mmxState') return {'ready':true};
      throw PlatformException(code:'error',message:'asr-secret');
    });
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(
      client: client,
      voice: voice,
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

  testWidgets('oversized local attachment is rejected before any upload begins', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..file = const BunnyAttachment(
        name: 'big.zip',
        mime: 'application/zip',
        kind: BunnyAttachmentKind.file,
        size: bunnyLocalUploadMaxBytes + 1,
        localOnly: true,
      );
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, picker: picker, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.attach.file')));
    await tester.pumpAndSettle();
    expect(find.text('文件过大'), findsOneWidget);
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
    expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);
  });

  testWidgets('attachment whose bytes differ from declared size is rejected locally', (tester) async {
    final client = FakeBunnyClient();
    final picker = FakePicker()
      ..file = BunnyAttachment(
        name: 'note.txt',
        mime: 'text/plain',
        kind: BunnyAttachmentKind.file,
        size: 4,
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
    expect(find.text('文件无效'), findsOneWidget);
    expect(find.byKey(const Key('bunny.attachment')), findsNothing);
    expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);
  });

  test('local upload preflights size and verifies real path bytes', () async {
    final client = FakeBunnyClient();
    final dir = await Directory.systemTemp.createTemp('bunny-upload-');
    addTearDown(() => dir.delete(recursive: true));
    final file = File('${dir.path}/note.txt');
    await file.writeAsBytes([1, 2, 3, 4, 5]);

    final id = await client.uploadAttachment(BunnyAttachment(
      name: 'note.txt',
      mime: 'text/plain',
      kind: BunnyAttachmentKind.file,
      size: 5,
      path: file.path,
      localOnly: true,
    ));
    expect(id, 'att-1');
    expect(
      client.calls.where((c) => c.$1 == 'attachment').map((c) => c.$2?['op']).toList(),
      ['begin', 'chunk', 'finish'],
    );

    client.calls.clear();
    await expectLater(
      client.uploadAttachment(BunnyAttachment(
        name: 'note.txt',
        mime: 'text/plain',
        kind: BunnyAttachmentKind.file,
        size: 4,
        path: file.path,
        localOnly: true,
      )),
      throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_file')),
    );
    expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);

    await expectLater(
      client.uploadAttachment(const BunnyAttachment(
        name: 'big.zip',
        mime: 'application/zip',
        kind: BunnyAttachmentKind.file,
        size: bunnyLocalUploadMaxBytes + 1,
        localOnly: true,
      )),
      throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'file_too_large')),
    );
    expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);
  });

  group('DeviceBunnyPicker legacy file precheck', () {
    late FilePickerPlatform original;
    late _BunnyFilePickerPlatform platform;
    late Directory temp;
    late File disk;

    setUp(() async {
      original = FilePickerPlatform.instance;
      platform = _BunnyFilePickerPlatform();
      FilePickerPlatform.instance = platform;
      temp = await Directory.systemTemp.createTemp('bunny-picker-');
      disk = File('${temp.path}/note.txt');
      await disk.writeAsBytes([1, 2, 3, 4, 5]);
    });

    tearDown(() async {
      FilePickerPlatform.instance = original;
      await temp.delete(recursive: true);
    });

    test('reported size above 128 MiB is rejected before path access', () async {
      platform.selected = _BunnyPickedFile(
        fileName: 'big.zip',
        filePath: '${temp.path}/missing.zip',
        reportedLength: bunnyLocalUploadMaxBytes + 1,
      );
      await expectLater(
        const DeviceBunnyPicker().pickFile(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'file_too_large')),
      );
    });

    test('actual path length overrides stale reported metadata', () async {
      platform.selected = _BunnyPickedFile(
        fileName: 'note.txt',
        filePath: disk.path,
        reportedLength: 99,
      );
      final picked = await const DeviceBunnyPicker().pickFile();
      expect(picked, isNotNull);
      expect(picked!.size, 5);
      expect(picked.path, disk.path);
      expect(picked.localOnly, isTrue);
      expect(picked.bytes, isNull);
    });

    test('bytes-only picker returns actual streamed bytes', () async {
      platform.selected = _BunnyPickedFile(
        fileName: 'memory.txt',
        reportedLength: null,
        content: Uint8List.fromList([7, 8, 9]),
      );
      final picked = await const DeviceBunnyPicker().pickFile();
      expect(picked, isNotNull);
      expect(picked!.size, 3);
      expect(picked.bytes, [7, 8, 9]);
      expect(picked.path, isNull);
    });
  });
}

final class _BunnyPickedFile extends PlatformFile {
  _BunnyPickedFile({
    required this.fileName,
    this.filePath,
    this.reportedLength,
    Uint8List? content,
  }) : content = content ?? Uint8List(0);

  final String fileName;
  final String? filePath;
  final int? reportedLength;
  final Uint8List content;

  @override
  String get name => fileName;

  @override
  Uri get uri => filePath == null ? Uri.parse('memory:$fileName') : Uri.file(filePath!);

  @override
  String? get path => filePath;

  @override
  Never get xFile => throw UnsupportedError('The fake picker has no xFile');

  @override
  int? lengthSync() => reportedLength;

  @override
  Future<int?> length() async => reportedLength;

  @override
  Future<Uint8List> readAsBytes() async => content;

  @override
  Stream<Uint8List> readAsByteStream() async* {
    if (filePath != null) {
      await for (final chunk in File(filePath!).openRead()) {
        yield Uint8List.fromList(chunk);
      }
    } else if (content.isNotEmpty) {
      yield content;
    }
  }
}

final class _BunnyFilePickerPlatform extends FilePickerPlatform {
  PlatformFile? selected;

  @override
  Future<PlatformFile?> pickFile({
    String? dialogTitle,
    String? initialDirectory,
    FileType type = FileType.any,
    List<String>? allowedExtensions,
    Function(FilePickerStatus)? onFileLoading,
    int compressionQuality = 0,
    AndroidOptions androidOptions = const AndroidOptions(),
    DarwinOptions darwinOptions = const DarwinOptions(),
    WindowsOptions windowsOptions = const WindowsOptions(),
    LinuxOptions linuxOptions = const LinuxOptions(),
    WebOptions webOptions = const WebOptions(),
  }) async => selected;
}
