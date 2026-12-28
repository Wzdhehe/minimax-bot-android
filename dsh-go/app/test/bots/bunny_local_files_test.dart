// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_local_files.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

const _channel = MethodChannel('minimax/bunny-local-files');

BunnyAttachment _reference({
  String id = 'lf_Abcdefgh_1234',
  String name = 'report.pdf',
  String mime = 'application/pdf',
  int? size = 2048,
  bool seekable = true,
}) => BunnyAttachment(
  name: name,
  mime: mime,
  kind: BunnyAttachmentKind.file,
  size: size ?? 0,
  sizeKnown: size != null,
  localFileId: id,
  seekable: seekable,
);

class FakeLocalFiles implements BunnyLocalFilePicker {
  final pickQueue = <BunnyAttachment?>[];
  Completer<BunnyAttachment?>? pendingPick;
  Object? pickError;
  Object? authorizeError;
  final calls = <(String, Object?)>[];
  List<String>? authorized;

  @override
  Future<BunnyAttachment?> pickFile() async {
    calls.add(('pick', null));
    if (pickError != null) {
      final error = pickError!;
      pickError = null;
      throw error;
    }
    final pending = pendingPick;
    if (pending != null) {
      pendingPick = null;
      return pending.future;
    }
    return pickQueue.isEmpty ? null : pickQueue.removeAt(0);
  }

  @override
  Future<void> authorize(List<String> fileIds) async {
    calls.add(('authorize', List<String>.from(fileIds)));
    if (authorizeError != null) {
      final error = authorizeError!;
      authorizeError = null;
      throw error;
    }
    authorized = List<String>.from(fileIds);
  }

  @override
  Future<void> revokeTurn() async {
    calls.add(('revokeTurn', null));
  }

  @override
  Future<void> endTurn() async {
    calls.add(('endTurn', null));
  }

  @override
  Future<void> release(String fileId) async {
    calls.add(('release', fileId));
  }

  @override
  Future<void> releaseAll() async {
    calls.add(('releaseAll', null));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  tearDown(() => messenger.setMockMethodCallHandler(_channel, null));

  group('reference attachment payload', () {
    test('known size is sent as an opaque local file reference', () {
      final payload = _reference().toSend();
      expect(payload, {
        'name': 'report.pdf',
        'mime': 'application/pdf',
        'local': true,
        'fileId': 'lf_Abcdefgh_1234',
        'size': 2048,
      });
      expect(payload.containsKey('base64'), isFalse);
      expect(payload.containsKey('attachmentId'), isFalse);
      expect(payload.containsKey('path'), isFalse);
      expect(payload.containsKey('ref'), isFalse);
    });

    test('unknown size omits the size field', () {
      final payload = _reference(size: null).toSend();
      expect(payload, {
        'name': 'report.pdf',
        'mime': 'application/pdf',
        'local': true,
        'fileId': 'lf_Abcdefgh_1234',
      });
    });

    test('invalid reference id is rejected locally', () {
      expect(
        () => _reference(id: '../etc/passwd').toSend(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_file')),
      );
    });

    test('with* copies keep the reference fields', () {
      final base = _reference(size: 10);
      expect(base.withRef('mm_file://x').isReference, isTrue);
      expect(base.withThumb(null).localFileId, base.localFileId);
      expect(base.withBytes(Uint8List.fromList([1])).isReference, isTrue);
      expect(base.withBytes(Uint8List.fromList([1])).sizeKnown, isTrue);
    });
  });

  group('bunnyLocalFileError', () {
    test('passes through allowlisted codes and hides host details', () {
      for (final code in const [
        'insufficient_space',
        'local_file_revoked',
        'local_file_unavailable',
        'not_seekable',
        'size_unknown',
      ]) {
        expect(bunnyLocalFileError(code), code);
      }
      expect(bunnyLocalFileError('EACCES: /data/user/0/secret'), 'local_file_unavailable');
      expect(bunnyLocalFileError(null), 'local_file_unavailable');
    });
  });

  group('DeviceBunnyLocalFilePicker channel contract', () {
    test('pick parses a seekable reference without copying bytes or path', () async {
      MethodCall? seen;
      messenger.setMockMethodCallHandler(_channel, (call) async {
        seen = call;
        if (call.method == 'pick') {
          return {
            'fileId': 'lf_Abcdefg-123',
            'name': 'notes.txt',
            'mime': 'text/plain',
            'size': 2048,
            'seekable': true,
          };
        }
        return null;
      });
      final picked = await const DeviceBunnyLocalFilePicker().pickFile();
      expect(seen?.method, 'pick');
      expect(seen?.arguments, {'userGesture': true});
      expect(picked, isNotNull);
      expect(picked!.name, 'notes.txt');
      expect(picked.mime, 'text/plain');
      expect(picked.kind, BunnyAttachmentKind.file);
      expect(picked.localFileId, 'lf_Abcdefg-123');
      expect(picked.size, 2048);
      expect(picked.sizeKnown, isTrue);
      expect(picked.seekable, isTrue);
      expect(picked.bytes, isNull);
      expect(picked.path, isNull);
      expect(picked.localOnly, isFalse);
      expect(picked.isReference, isTrue);
      expect(picked.toSend(), {
        'name': 'notes.txt',
        'mime': 'text/plain',
        'local': true,
        'fileId': 'lf_Abcdefg-123',
        'size': 2048,
      });
    });

    test('pick accepts unknown size and non-seekable streams', () async {
      messenger.setMockMethodCallHandler(_channel, (call) async => {
            'fileId': 'lf_streamed-99',
            'name': 'pipe.bin',
            'mime': 'application/octet-stream',
            'size': null,
            'seekable': false,
          });
      final picked = await const DeviceBunnyLocalFilePicker().pickFile();
      expect(picked!.sizeKnown, isFalse);
      expect(picked.size, 0);
      expect(picked.seekable, isFalse);
      expect(picked.toSend().containsKey('size'), isFalse);
    });

    test('pick returns null when the system picker is cancelled', () async {
      messenger.setMockMethodCallHandler(_channel, (call) async => null);
      expect(await const DeviceBunnyLocalFilePicker().pickFile(), isNull);
    });

    test('pick rejects malformed responses and invalid names', () async {
      messenger.setMockMethodCallHandler(_channel, (call) async => {
            'fileId': 'lf_short',
            'name': 'notes.txt',
            'mime': 'text/plain',
            'size': 1,
            'seekable': true,
          });
      await expectLater(
        const DeviceBunnyLocalFilePicker().pickFile(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'local_file_unavailable')),
      );

      messenger.setMockMethodCallHandler(_channel, (call) async => {
            'fileId': 'lf_Abcdefg-123',
            'name': 'bad/name.txt',
            'mime': 'text/plain',
            'size': 1,
            'seekable': true,
          });
      await expectLater(
        const DeviceBunnyLocalFilePicker().pickFile(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_name')),
      );
    });

    test('platform errors map to allowlisted attachment codes', () async {
      messenger.setMockMethodCallHandler(_channel, (call) async {
        throw PlatformException(code: 'local_file_revoked', message: '/data/user/0/private');
      });
      await expectLater(
        const DeviceBunnyLocalFilePicker().pickFile(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'local_file_revoked')),
      );

      messenger.setMockMethodCallHandler(_channel, (call) async {
        throw PlatformException(code: 'ENOSPC: /data/user/0/private');
      });
      await expectLater(
        const DeviceBunnyLocalFilePicker().pickFile(),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'local_file_unavailable')),
      );
    });

    test('authorize forwards file ids and cleanup sweeps errors quietly', () async {
      final calls = <MethodCall>[];
      messenger.setMockMethodCallHandler(_channel, (call) async {
        calls.add(call);
        if (call.method == 'authorize') return null;
        throw PlatformException(code: 'local_file_unavailable', message: 'gone');
      });
      const picker = DeviceBunnyLocalFilePicker();
      await picker.authorize(['lf_Abcdefg-123']);
      expect(calls.single.method, 'authorize');
      expect(calls.single.arguments, {
        'fileIds': ['lf_Abcdefg-123'],
      });
      await picker.revokeTurn();
      await picker.endTurn();
      await picker.release('lf_Abcdefg-123');
      await picker.releaseAll();
      expect(calls.map((c) => c.method).toList(), ['authorize', 'revokeTurn', 'endTurn', 'release', 'releaseAll']);
      expect(calls.firstWhere((c) => c.method == 'release').arguments, {'fileId': 'lf_Abcdefg-123'});
    });

    test('authorize surfaces mapped platform errors', () async {
      messenger.setMockMethodCallHandler(_channel, (call) async {
        throw PlatformException(code: 'local_file_revoked', message: 'revoked');
      });
      await expectLater(
        const DeviceBunnyLocalFilePicker().authorize(['lf_Abcdefg-123']),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'local_file_revoked')),
      );
    });
  });

  group('BunnyHome local file reference flow', () {
    testWidgets('pick, authorize, send, and end turn on terminal without uploads', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference(size: 2048));
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      expect(local.calls.where((c) => c.$1 == 'pick').length, 1);
      expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);
      expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
      expect(find.textContaining('report.pdf'), findsOneWidget);
      expect(find.textContaining('2.0 KB'), findsOneWidget);
      expect(find.textContaining('引用文件'), findsOneWidget);
      expect(find.textContaining('本地文件'), findsNothing);

      await tester.enterText(find.byKey(const Key('bunny.draft')), '总结一下');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(local.authorized, ['lf_Abcdefgh_1234']);
      expect(local.calls.firstWhere((c) => c.$1 == 'authorize').$2, ['lf_Abcdefgh_1234']);
      expect(client.sentBodies.length, 1);
      final file = client.sentBodies.single['file'] as Map<String, dynamic>;
      expect(file, {
        'name': 'report.pdf',
        'mime': 'application/pdf',
        'local': true,
        'fileId': 'lf_Abcdefgh_1234',
        'size': 2048,
      });
      expect(file.containsKey('base64'), isFalse);
      expect(file.containsKey('attachmentId'), isFalse);
      expect(find.byKey(const Key('bunny.attachment')), findsNothing);
      expect(find.text('引用文件'), findsOneWidget);
      expect(find.text('2.0 KB'), findsOneWidget);

      client.state = {
        ...client.state,
        'terminal': 'completed',
        'active': null,
        'messages': [
          {'id': 'm1', 'role': 'user', 'text': '总结一下'},
        ],
      };
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'endTurn').length, 1);
      expect(local.calls.where((c) => c.$1 == 'revokeTurn'), isEmpty);
    });

    testWidgets('unknown size is displayed and omitted from the payload', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference(size: null, name: 'stream.bin', mime: 'application/octet-stream'));
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      expect(find.textContaining('大小未知'), findsOneWidget);
      expect(find.textContaining('引用文件'), findsOneWidget);
      expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);

      await tester.enterText(find.byKey(const Key('bunny.draft')), '读一下');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      final file = client.sentBodies.single['file'] as Map<String, dynamic>;
      expect(file, {
        'name': 'stream.bin',
        'mime': 'application/octet-stream',
        'local': true,
        'fileId': 'lf_Abcdefgh_1234',
      });
      expect(file.containsKey('size'), isFalse);
      expect(find.text('大小未知'), findsOneWidget);
      expect(find.text('引用文件'), findsOneWidget);
    });

    testWidgets('removing or replacing a reference releases the old id', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()
        ..pickQueue.addAll([
          _reference(id: 'lf_aaaa1111', name: 'a.txt'),
          _reference(id: 'lf_bbbb2222', name: 'b.txt'),
        ]);
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      expect(find.textContaining('a.txt'), findsOneWidget);

      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      expect(local.calls.where((c) => c.$1 == 'release').map((c) => c.$2).toList(), ['lf_aaaa1111']);
      expect(find.textContaining('b.txt'), findsOneWidget);

      await tester.tap(find.byKey(const Key('bunny.attachment.remove')));
      await tester.pumpAndSettle();
      expect(local.calls.where((c) => c.$1 == 'release').map((c) => c.$2).toList(), ['lf_aaaa1111', 'lf_bbbb2222']);
      expect(find.byKey(const Key('bunny.attachment')), findsNothing);
      expect(client.calls.where((c) => c.$1 == 'attachment'), isEmpty);
    });

    testWidgets('cancelled pick clears uploading state without a chip', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles();
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('bunny.attachment')), findsNothing);
      expect(find.byKey(const Key('bunny.uploading')), findsNothing);
    });

    testWidgets('pick failure shows an actionable message', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickError = const BunnyAttachmentException('not_seekable');
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('该文件不支持随机读取，请改选本地文件'), findsOneWidget);
      expect(find.byKey(const Key('bunny.attachment')), findsNothing);
      expect(find.byKey(const Key('bunny.uploading')), findsNothing);
    });

    testWidgets('authorize failure blocks send and keeps the draft retryable', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()
        ..pickQueue.add(_reference())
        ..authorizeError = const BunnyAttachmentException('local_file_revoked');
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '看看');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(client.sentBodies, isEmpty);
      expect(client.calls.where((c) => c.$1 == 'send'), isEmpty);
      expect(find.text('文件授权已失效，请重新选择文件'), findsOneWidget);
      expect(local.calls.where((c) => c.$1 == 'revokeTurn'), isEmpty);
      expect(find.byKey(const Key('bunny.retry.local-1')), findsNothing);
      expect(find.byKey(const Key('bunny.check.local-1')), findsOneWidget);
    });

    testWidgets('lost response revokes the turn and checking history cannot replay the file', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference());
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '看看');
      await tester.pump();
      client.failSend = 'network down';
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'authorize').length, 1);
      expect(local.calls.where((c) => c.$1 == 'revokeTurn').length, 1);
      expect(client.sentBodies.length, 1);
      expect(find.text('提交结果未知，请先核对会话，避免重复操作'), findsOneWidget);
      expect(find.byKey(const Key('bunny.retry.local-1')), findsNothing);
      await tester.tap(find.byKey(const Key('bunny.check.local-1')));
      await tester.pumpAndSettle();
      expect(local.calls.where((c) => c.$1 == 'authorize'), hasLength(1));
      expect(client.sentBodies, hasLength(1));
    });

    testWidgets('offline failure revokes the turn and manual send re-authorizes the reference', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference());
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '看看');
      await tester.pump();
      client.failSend = 'offline';
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'authorize').length, 1);
      expect(local.calls.where((c) => c.$1 == 'revokeTurn').length, 1);
      expect(client.sentBodies.length, 1);
      expect(find.text('发送失败，已保留输入'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '看看');
      expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const Key('bunny.attachment')),
          matching: find.textContaining('report.pdf'),
        ),
        findsOneWidget,
      );

      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'authorize').length, 2);
      expect(client.sentBodies.length, 2);
      final retried = client.sentBodies.last['file'] as Map<String, dynamic>;
      expect(retried, {
        'name': 'report.pdf',
        'mime': 'application/pdf',
        'local': true,
        'fileId': 'lf_Abcdefgh_1234',
        'size': 2048,
      });
    });

    testWidgets('background refresh after a failed send keeps the restored draft and attachment', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference());
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '保留输入');
      await tester.pump();
      client.failSend = 'offline';
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(find.text('发送失败，已保留输入'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '保留输入');
      expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();

      expect(client.calls.where((call) => call.$1 == 'state').length, 2);
      expect(tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller!.text, '保留输入');
      expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const Key('bunny.attachment')),
          matching: find.textContaining('report.pdf'),
        ),
        findsOneWidget,
      );
      expect(local.calls.where((c) => c.$1 == 'endTurn'), isEmpty);
      expect(local.calls.where((c) => c.$1 == 'release'), isEmpty);

      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'authorize').length, 2);
      expect(client.sentBodies.length, 2);
      final resent = client.sentBodies.last['file'] as Map<String, dynamic>;
      expect(resent['fileId'], 'lf_Abcdefgh_1234');
    });

    testWidgets('disposing a draft releases the picked file', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference());
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'release').map((c) => c.$2).toList(), ['lf_Abcdefgh_1234']);
    });

    testWidgets('unmount during local pick releases the newly picked reference', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles();
      final pending = Completer<BunnyAttachment?>();
      local.pendingPick = pending;
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'pick').length, 1);
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
      pending.complete(_reference(id: 'lf_Cdefghij_5678'));
      await tester.pump();
      await tester.pump();
      expect(local.calls.where((c) => c.$1 == 'release').map((c) => c.$2).toList(), ['lf_Cdefghij_5678']);
    });

    testWidgets('in-flight send keeps the turn grant and waiting state when a reload is requested', (tester) async {
      final client = FakeBunnyClient();
      final local = FakeLocalFiles()..pickQueue.add(_reference());
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, localFiles: local, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.file')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '先发');
      await tester.pump();
      final pendingSend = Completer<Map<String, dynamic>>();
      client.handler = (action, body) async {
        if (action == 'send') return pendingSend.future;
        return {'__handled__': false};
      };
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      final dynamic live = tester.state(find.byType(BunnyHome));
      expect(live.sending, isTrue);
      expect(live.waiting, isTrue);
      expect(local.calls.where((c) => c.$1 == 'authorize').length, 1);
      final stateCalls = client.calls.where((call) => call.$1 == 'state').length;

      await tester.tap(find.byKey(const Key('bunny.files')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(find.byKey(const Key('bunny.drawer.library')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(find.byType(BackButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls);
      expect(local.calls.where((c) => c.$1 == 'endTurn'), isEmpty);
      expect(local.calls.where((c) => c.$1 == 'revokeTurn'), isEmpty);
      expect(live.sending, isTrue);
      expect(live.waiting, isTrue);

      pendingSend.complete({'id': 'run-1'});
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump();
      expect(live.sending, isFalse);
    });
  });
}
