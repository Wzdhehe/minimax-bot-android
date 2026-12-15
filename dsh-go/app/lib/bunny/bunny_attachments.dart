// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';

const bunnyImageMaxBytes = 10 * 1024 * 1024;
const bunnyVideoMaxBytes = 512 * 1024 * 1024;
const bunnyDocMaxBytes = 10 * 1024 * 1024;
const bunnyVideoInlineFallbackBytes = 512 * 1024;

const _imageExts = {'jpg', 'jpeg', 'png', 'gif', 'webp'};
const _videoExts = {'mp4', 'mov', 'avi', 'mkv'};
const _docExts = {'pdf', 'txt', 'md'};

enum BunnyAttachmentKind { image, video, file }

class BunnyAttachmentException implements Exception {
  const BunnyAttachmentException(this.code);
  final String code;
  @override
  String toString() => 'BunnyAttachmentException($code)';
}

class BunnyAttachment {
  const BunnyAttachment({
    required this.name,
    required this.mime,
    required this.kind,
    required this.size,
    this.bytes,
    this.ref,
    this.path,
  });

  final String name;
  final String mime;
  final BunnyAttachmentKind kind;
  final int size;
  final Uint8List? bytes;
  final String? ref;
  final String? path;

  BunnyAttachment withRef(String value) =>
      BunnyAttachment(name: name, mime: mime, kind: kind, size: size, ref: value);
  BunnyAttachment withBytes(Uint8List value) =>
      BunnyAttachment(name: name, mime: mime, kind: kind, size: value.length, bytes: value);

  Map<String, dynamic> toSend() {
    if (ref != null) return {'name': name, 'mime': mime, 'ref': ref};
    final data = bytes;
    if (data == null || data.isEmpty) throw const BunnyAttachmentException('file_invalid');
    return {'name': name, 'base64': _base64(data)};
  }
}

String _base64(Uint8List bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  final out = StringBuffer();
  for (var i = 0; i < bytes.length; i += 3) {
    final b0 = bytes[i];
    final has1 = i + 1 < bytes.length;
    final has2 = i + 2 < bytes.length;
    final b1 = has1 ? bytes[i + 1] : 0;
    final b2 = has2 ? bytes[i + 2] : 0;
    out.write(alphabet[b0 >> 2]);
    out.write(alphabet[((b0 & 3) << 4) | (b1 >> 4)]);
    out.write(has1 ? alphabet[((b1 & 15) << 2) | (b2 >> 6)] : '=');
    out.write(has2 ? alphabet[b2 & 63] : '=');
  }
  return out.toString();
}

String bunnyExt(String name) {
  final dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.substring(dot + 1).toLowerCase();
}

String bunnyMimeFor(String name) {
  switch (bunnyExt(name)) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'avi':
      return 'video/x-msvideo';
    case 'mkv':
      return 'video/x-matroska';
    case 'pdf':
      return 'application/pdf';
    case 'md':
      return 'text/markdown';
    default:
      return 'text/plain';
  }
}

void checkBunnyAttachment(String name, int size, BunnyAttachmentKind kind) {
  final ext = bunnyExt(name);
  final String code;
  final int limit;
  switch (kind) {
    case BunnyAttachmentKind.image:
      limit = bunnyImageMaxBytes;
      code = 'invalid_image';
    case BunnyAttachmentKind.video:
      limit = bunnyVideoMaxBytes;
      code = 'invalid_video';
    case BunnyAttachmentKind.file:
      limit = bunnyDocMaxBytes;
      code = 'invalid_file';
  }
  final allowed = switch (kind) {
    BunnyAttachmentKind.image => _imageExts,
    BunnyAttachmentKind.video => _videoExts,
    BunnyAttachmentKind.file => _docExts,
  };
  if (!allowed.contains(ext)) throw BunnyAttachmentException(code);
  if (size <= 0 || size > limit) {
    throw BunnyAttachmentException(size > limit ? 'file_too_large' : code);
  }
  if (name.length > 200 ||
      name.contains('/') ||
      name.contains('\\') ||
      name.codeUnits.any((c) => c < 0x20 || c == 0x22)) {
    throw const BunnyAttachmentException('invalid_name');
  }
}

/// Pickers behind the composer "+" menu. Tests swap in a fake.
abstract class BunnyPicker {
  Future<BunnyAttachment?> pickImage();
  Future<BunnyAttachment?> pickVideo();
  Future<BunnyAttachment?> pickFile();
}

class DeviceBunnyPicker implements BunnyPicker {
  const DeviceBunnyPicker();

  @override
  Future<BunnyAttachment?> pickImage() async {
    final x = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      maxWidth: 2560,
      maxHeight: 2560,
      imageQuality: 88,
      requestFullMetadata: false,
    );
    if (x == null) return null;
    final bytes = await x.readAsBytes();
    final name = x.name.isEmpty ? 'image.jpg' : x.name;
    checkBunnyAttachment(name, bytes.length, BunnyAttachmentKind.image);
    return BunnyAttachment(
      name: name,
      mime: bunnyMimeFor(name),
      kind: BunnyAttachmentKind.image,
      size: bytes.length,
      bytes: bytes,
    );
  }

  @override
  Future<BunnyAttachment?> pickVideo() async {
    final x = await ImagePicker().pickVideo(source: ImageSource.gallery);
    if (x == null) return null;
    final name = x.name.isEmpty ? 'video.mp4' : x.name;
    final size = await File(x.path).length();
    checkBunnyAttachment(name, size, BunnyAttachmentKind.video);
    return BunnyAttachment(
      name: name,
      mime: bunnyMimeFor(name),
      kind: BunnyAttachmentKind.video,
      size: size,
      path: x.path,
    );
  }

  @override
  Future<BunnyAttachment?> pickFile() async {
    final f = await FilePicker.pickFile();
    if (f == null) return null;
    final ext = bunnyExt(f.name);
    if (!_docExts.contains(ext)) throw const BunnyAttachmentException('invalid_file');
    final length = f.lengthSync();
    if (length != null && (length <= 0 || length > bunnyDocMaxBytes)) {
      throw BunnyAttachmentException(length > bunnyDocMaxBytes ? 'file_too_large' : 'invalid_file');
    }
    final builder = BytesBuilder(copy: false);
    await for (final chunk in f.readAsByteStream()) {
      if (builder.length + chunk.length > bunnyDocMaxBytes) {
        throw const BunnyAttachmentException('file_too_large');
      }
      builder.add(chunk);
    }
    final bytes = builder.takeBytes();
    checkBunnyAttachment(f.name, bytes.length, BunnyAttachmentKind.file);
    return BunnyAttachment(
      name: f.name,
      mime: bunnyMimeFor(f.name),
      kind: BunnyAttachmentKind.file,
      size: bytes.length,
      bytes: bytes,
    );
  }
}

/// Uploads a video through the native MiniMax Files API helper. The API key
/// stays in native storage; only the opaque `mm_file://` reference returns.
abstract class BunnyVideoUploader {
  Future<String> upload({
    required String path,
    required String name,
    required String mime,
    String? providerId,
    String? modelId,
  });
}

class ChannelBunnyVideoUploader implements BunnyVideoUploader {
  const ChannelBunnyVideoUploader();
  static const _channel = MethodChannel('minimax/bunny-files');

  @override
  Future<String> upload({
    required String path,
    required String name,
    required String mime,
    String? providerId,
    String? modelId,
  }) async {
    if (providerId == null || modelId == null) {
      throw const BunnyAttachmentException('unsupported_provider');
    }
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('uploadVideo', {
        'providerId': providerId,
        'modelId': modelId,
        'path': path,
        'name': name,
        'mime': mime,
      });
      final id = result?['fileId'];
      if (id is! String || !RegExp(r'^[A-Za-z0-9._-]{1,128}$').hasMatch(id)) {
        throw const BunnyAttachmentException('upload_invalid_response');
      }
      return 'mm_file://$id';
    } on PlatformException catch (error) {
      throw BunnyAttachmentException(error.code);
    } on MissingPluginException {
      throw const BunnyAttachmentException('upload_unavailable');
    }
  }
}
