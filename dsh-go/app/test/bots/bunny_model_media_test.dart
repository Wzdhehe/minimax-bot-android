// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_local_files.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

const _channel = MethodChannel('minimax/bunny-local-files');
const _imageId = 'lf_mediaimage0001';
const _secondId = 'lf_mediasecond0001';

BunnyAttachment _imageReference({
  String id = _imageId,
  String name = 'photo.png',
  String mime = 'image/png',
  int size = 300 * 1024,
}) => BunnyAttachment(
  name: name,
  mime: mime,
  kind: BunnyAttachmentKind.image,
  size: size,
  localFileId: id,
  seekable: true,
);

class _FakeLocalFiles implements BunnyLocalFilePicker {
  final calls = <(String, Object?)>[];
  List<String>? authorized;

  @override
  Future<BunnyAttachment?> pickFile() async => null;

  @override
  Future<void> authorize(List<String> fileIds) async {
    calls.add(('authorize', List<String>.from(fileIds)));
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

  group('image reference payload', () {
    test('image reference marks media image while file reference stays generic', () {
      expect(_imageReference().toSend(), {
        'name': 'photo.png',
        'mime': 'image/png',
        'local': true,
        'fileId': _imageId,
        'media': 'image',
        'size': 300 * 1024,
      });
      final file = BunnyAttachment(
        name: 'report.pdf',
        mime: 'application/pdf',
        kind: BunnyAttachmentKind.file,
        size: 10,
        localFileId: 'lf_fileref00000001',
        seekable: true,
      ).toSend();
      expect(file.containsKey('media'), isFalse);
      expect(file['fileId'], 'lf_fileref00000001');
    });
  });

  group('image inline/reference threshold', () {
    test('large image registers a native reference without reading bytes', () async {
      MethodCall? seen;
      messenger.setMockMethodCallHandler(_channel, (call) async {
        seen = call;
        return {
          'fileId': _imageId,
          'name': 'photo.png',
          'mime': 'image/png',
          'size': 300 * 1024,
          'seekable': true,
        };
      });
      var read = 0;
      final picked = await makePickedBunnyImage(
        path: '/data/user/0/app/cache/photo.png',
        name: 'photo.png',
        size: 300 * 1024,
        readBytes: () async {
          read += 1;
          return Uint8List.fromList([1, 2, 3]);
        },
      );
      expect(read, 0);
      expect(seen?.method, 'registerMedia');
      expect(seen?.arguments, {
        'path': '/data/user/0/app/cache/photo.png',
        'name': 'photo.png',
        'mime': 'image/png',
      });
      expect(picked.localFileId, _imageId);
      expect(picked.seekable, isTrue);
      expect(picked.kind, BunnyAttachmentKind.image);
      expect(picked.bytes, isNull);
      expect(picked.thumb, isNull);
      expect(picked.path, isNull);
      expect(picked.toSend(), {
        'name': 'photo.png',
        'mime': 'image/png',
        'local': true,
        'fileId': _imageId,
        'media': 'image',
        'size': 300 * 1024,
      });
    });

    test('small image stays inline with base64 and no media marker', () async {
      var calls = 0;
      messenger.setMockMethodCallHandler(_channel, (call) async {
        calls += 1;
        return null;
      });
      final picked = await makePickedBunnyImage(
        path: '/cache/tiny.png',
        name: 'tiny.png',
        size: 3,
        readBytes: () async => Uint8List.fromList([1, 2, 3]),
      );
      expect(calls, 0);
      expect(picked.localFileId, isNull);
      expect(picked.bytes, [1, 2, 3]);
      final payload = picked.toSend();
      expect(payload['base64'], 'AQID');
      expect(payload.containsKey('media'), isFalse);
      expect(payload.containsKey('fileId'), isFalse);
    });

    test('invalid extension or oversized image is rejected before any channel call', () async {
      var calls = 0;
      messenger.setMockMethodCallHandler(_channel, (call) async {
        calls += 1;
        return null;
      });
      await expectLater(
        makePickedBunnyImage(
          path: '/cache/big.png',
          name: 'big.png',
          size: bunnyImageMaxBytes + 1,
          readBytes: () async => Uint8List(0),
        ),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'file_too_large')),
      );
      await expectLater(
        makePickedBunnyImage(
          path: '/cache/notes.txt',
          name: 'notes.txt',
          size: 3,
          readBytes: () async => Uint8List(3),
        ),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_image')),
      );
      expect(calls, 0);
    });
  });

  group('registerMedia channel contract', () {
    test('malformed response or mismatched metadata is rejected', () async {
      Future<void> expectCode(Map<String, dynamic>? response, String code) async {
        messenger.setMockMethodCallHandler(_channel, (call) async => response);
        await expectLater(
          registerBunnyImageReference(
            path: '/cache/photo.png',
            name: 'photo.png',
            mime: 'image/png',
            size: 300 * 1024,
          ),
          throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', code)),
        );
      }

      await expectCode(null, 'local_file_unavailable');
      await expectCode({
        'fileId': 'bad-id',
        'name': 'photo.png',
        'mime': 'image/png',
        'size': 300 * 1024,
        'seekable': true,
      }, 'local_file_unavailable');
      await expectCode({
        'fileId': _imageId,
        'name': 'photo.png',
        'mime': 'image/png',
        'size': 5,
        'seekable': true,
      }, 'local_file_unavailable');
      await expectCode({
        'fileId': _imageId,
        'name': 'photo.png',
        'mime': 'image/png',
        'size': 300 * 1024,
        'seekable': false,
      }, 'local_file_unavailable');
    });

    test('platform errors map through the local-file allowlist', () async {
      Future<void> expectError(String raw, String mapped) async {
        messenger.setMockMethodCallHandler(_channel, (call) async {
          throw PlatformException(code: raw, message: '/data/user/0/private');
        });
        await expectLater(
          registerBunnyImageReference(
            path: '/cache/photo.png',
            name: 'photo.png',
            mime: 'image/png',
            size: 300 * 1024,
          ),
          throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', mapped)),
        );
      }

      await expectError('file_too_large', 'file_too_large');
      await expectError('invalid_image', 'invalid_image');
      await expectError('local_file_revoked', 'local_file_revoked');
      await expectError('unavailable', 'local_file_unavailable');
      await expectError('EACCES /data/user/0/private', 'local_file_unavailable');
    });

    test('missing plugin maps to local_file_unavailable', () async {
      messenger.setMockMethodCallHandler(_channel, null);
      await expectLater(
        registerBunnyImageReference(
          path: '/cache/photo.png',
          name: 'photo.png',
          mime: 'image/png',
          size: 300 * 1024,
        ),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'local_file_unavailable')),
      );
    });

    test('invalid name, mime or path is rejected locally', () async {
      var calls = 0;
      messenger.setMockMethodCallHandler(_channel, (call) async {
        calls += 1;
        return null;
      });
      await expectLater(
        registerBunnyImageReference(
          path: '/cache/photo.png',
          name: 'photo.png',
          mime: 'image/jpeg',
          size: 300 * 1024,
        ),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_image')),
      );
      await expectLater(
        registerBunnyImageReference(path: '', name: 'photo.png', mime: 'image/png', size: 1),
        throwsA(isA<BunnyAttachmentException>().having((e) => e.code, 'code', 'invalid_image')),
      );
      expect(calls, 0);
    });
  });

  group('BunnyHome image reference flow', () {
    testWidgets('send authorizes the image reference and sends only the marker fields', (tester) async {
      final client = FakeBunnyClient();
      final refs = _FakeLocalFiles();
      final picker = FakePicker()..image = _imageReference();
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, picker: picker, localFiles: refs, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.image')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('bunny.attachment')), findsOneWidget);
      expect(find.textContaining('photo.png'), findsOneWidget);
      expect(find.textContaining('引用文件'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('bunny.draft')), '识别这张图');
      await tester.pump();
      await tester.tap(find.byKey(const Key('bunny.send')));
      await tester.pump();
      await tester.pump();
      expect(refs.authorized, [_imageId]);
      final file = client.sentBodies.single['file'] as Map<String, dynamic>;
      expect(file, {
        'name': 'photo.png',
        'mime': 'image/png',
        'local': true,
        'fileId': _imageId,
        'media': 'image',
        'size': 300 * 1024,
      });
      expect(file.containsKey('base64'), isFalse);
      expect(file.containsKey('path'), isFalse);
    });

    testWidgets('replacing an image reference releases the previous id', (tester) async {
      final client = FakeBunnyClient();
      final refs = _FakeLocalFiles();
      final picker = FakePicker()..image = _imageReference();
      final settings = await memorySettings();
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, picker: picker, localFiles: refs, settings: settings)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.image')));
      await tester.pumpAndSettle();
      picker.image = _imageReference(id: _secondId, name: 'second.png');
      await tester.tap(find.byKey(const Key('bunny.attach')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('bunny.attach.image')));
      await tester.pumpAndSettle();
      expect(refs.calls.where((c) => c.$1 == 'release').map((c) => c.$2).toList(), [_imageId]);
      expect(find.textContaining('second.png'), findsOneWidget);
    });
  });
}
