// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/services.dart';

import 'bunny_attachments.dart';

const _channel = MethodChannel('minimax/bunny-local-files');
final _localFileId = RegExp(r'^lf_[A-Za-z0-9_-]{8,120}$');

String bunnyLocalFileError(String? code) {
  switch (code) {
    case 'insufficient_space':
    case 'local_file_revoked':
    case 'local_file_unavailable':
    case 'not_seekable':
    case 'size_unknown':
      return code!;
    default:
      return 'local_file_unavailable';
  }
}

/// SAF-backed local file references. Picking registers a read-only grant in
/// Main and returns an opaque id with metadata; no copy or upload happens.
abstract class BunnyLocalFilePicker {
  Future<BunnyAttachment?> pickFile();
  Future<void> authorize(List<String> fileIds);
  Future<void> revokeTurn();
  Future<void> endTurn();
  Future<void> release(String fileId);
  Future<void> releaseAll();
}

class DeviceBunnyLocalFilePicker implements BunnyLocalFilePicker {
  const DeviceBunnyLocalFilePicker();

  @override
  Future<BunnyAttachment?> pickFile() async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('pick', {'userGesture': true});
      if (result == null) return null;
      final fileId = result['fileId'];
      final name = result['name'];
      final mime = result['mime'];
      final size = result['size'];
      final seekable = result['seekable'];
      if (fileId is! String || !_localFileId.hasMatch(fileId) ||
          name is! String || name.isEmpty || name.length > 255 ||
          mime is! String || mime.isEmpty || mime.length > 100 ||
          (size != null && (size is! int || size < 0)) || seekable is! bool) {
        throw const BunnyAttachmentException('local_file_unavailable');
      }
      checkBunnyAttachmentName(name);
      return BunnyAttachment(
        name: name,
        mime: mime,
        kind: BunnyAttachmentKind.file,
        size: size is int ? size : 0,
        sizeKnown: size is int,
        localFileId: fileId,
        seekable: seekable,
      );
    } on PlatformException catch (error) {
      throw BunnyAttachmentException(bunnyLocalFileError(error.code));
    } on MissingPluginException {
      throw const BunnyAttachmentException('local_file_unavailable');
    }
  }

  Future<void> _call(String method, [Map<String, dynamic>? args]) async {
    try {
      await _channel.invokeMethod<void>(method, args);
    } on PlatformException catch (error) {
      throw BunnyAttachmentException(bunnyLocalFileError(error.code));
    } on MissingPluginException {
      throw const BunnyAttachmentException('local_file_unavailable');
    }
  }

  Future<void> _quiet(String method, [Map<String, dynamic>? args]) async {
    try {
      await _channel.invokeMethod<void>(method, args);
    } catch (_) {
      // Cleanup calls never block the conversation or surface host details.
    }
  }

  @override
  Future<void> authorize(List<String> fileIds) => _call('authorize', {'fileIds': fileIds});

  @override
  Future<void> revokeTurn() => _quiet('revokeTurn');

  @override
  Future<void> endTurn() => _quiet('endTurn');

  @override
  Future<void> release(String fileId) => _quiet('release', {'fileId': fileId});

  @override
  Future<void> releaseAll() => _quiet('releaseAll');
}
