// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';

import 'bunny_local_common.dart';

const bunnyImageMaxBytes = 10 * 1024 * 1024;
// Small images stay inline (bytes + thumbnail); larger ones become bounded
// native references read only inside Main for the authorized turn.
const bunnyImageInlineMaxBytes = 256 * 1024;
const _localFilesChannel = MethodChannel('minimax/bunny-local-files');
const bunnyVideoMaxBytes = 512 * 1024 * 1024;
const bunnyDocMaxBytes = 10 * 1024 * 1024;
// The guest accepts at most 699052 base64 chars for inline text documents.
const bunnyTextInlineMaxBytes = 512 * 1024;
const bunnyVideoInlineFallbackBytes = 512 * 1024;
const bunnyThumbMaxBytes = 120 * 1024;
// Legacy copy-import path only (local asset upload to the guest store).
const bunnyLocalUploadMaxBytes = 128 * 1024 * 1024;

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
    this.thumb,
    this.localOnly = false,
    this.assetId,
    this.localFileId,
    this.sizeKnown = true,
    this.seekable,
  });

  final String name;
  final String mime;
  final BunnyAttachmentKind kind;
  final int size;
  final Uint8List? bytes;
  final String? ref;
  final String? path;
  final Uint8List? thumb;
  final bool localOnly;
  final String? assetId;
  final String? localFileId;
  final bool sizeKnown;
  final bool? seekable;

  bool get isReference => localFileId != null;

  BunnyAttachment withRef(String value) => BunnyAttachment(
    name: name,
    mime: mime,
    kind: kind,
    size: size,
    bytes: bytes,
    ref: value,
    path: path,
    thumb: thumb,
    localOnly: localOnly,
    assetId: assetId,
    localFileId: localFileId,
    sizeKnown: sizeKnown,
    seekable: seekable,
  );

  BunnyAttachment withBytes(Uint8List value) => BunnyAttachment(
    name: name,
    mime: mime,
    kind: kind,
    size: value.length,
    bytes: value,
    ref: ref,
    path: path,
    thumb: thumb,
    localOnly: localOnly,
    assetId: assetId,
    localFileId: localFileId,
    sizeKnown: true,
    seekable: seekable,
  );

  BunnyAttachment withThumb(Uint8List? value) => BunnyAttachment(
    name: name,
    mime: mime,
    kind: kind,
    size: size,
    bytes: bytes,
    ref: ref,
    path: path,
    thumb: value,
    localOnly: localOnly,
    assetId: assetId,
    localFileId: localFileId,
    sizeKnown: sizeKnown,
    seekable: seekable,
  );

  BunnyAttachment withLocalOnly(bool value) => BunnyAttachment(
    name: name,
    mime: mime,
    kind: kind,
    size: size,
    bytes: value ? null : bytes,
    ref: value ? null : ref,
    path: path,
    thumb: thumb,
    localOnly: value,
    assetId: assetId,
    localFileId: localFileId,
    sizeKnown: sizeKnown,
    seekable: seekable,
  );

  BunnyAttachment withAssetId(String value) => BunnyAttachment(
    name: name,
    mime: mime,
    kind: kind,
    size: size,
    bytes: bytes,
    ref: ref,
    path: path,
    thumb: thumb,
    localOnly: localOnly,
    assetId: value,
    localFileId: localFileId,
    sizeKnown: sizeKnown,
    seekable: seekable,
  );

  String? get thumbBase64 {
    final value = thumb;
    if (value == null || value.isEmpty) return null;
    return _base64(value);
  }

  Map<String, dynamic> toSend() {
    final localId = localFileId;
    if (localId != null) {
      if (!RegExp(r'^lf_[A-Za-z0-9_-]{8,120}$').hasMatch(localId)) {
        throw const BunnyAttachmentException('invalid_file');
      }
      final payload = <String, dynamic>{'name': name, 'mime': mime, 'local': true, 'fileId': localId};
      if (kind == BunnyAttachmentKind.image) payload['media'] = 'image';
      if (sizeKnown) payload['size'] = size;
      return payload;
    }
    if (localOnly) {
      final id = assetId;
      if (id == null || id.isEmpty) {
        throw const BunnyAttachmentException('file_invalid');
      }
      return {
        'name': name,
        'mime': mime,
        'local': true,
        'size': size,
        'attachmentId': id,
      };
    }
    final payload = <String, dynamic>{'name': name, 'mime': mime};
    if (ref != null) {
      payload['ref'] = ref;
    } else {
      final data = bytes;
      if (data == null || data.isEmpty) throw const BunnyAttachmentException('file_invalid');
      payload['base64'] = _base64(data);
    }
    if (kind == BunnyAttachmentKind.image) {
      final thumbData = thumbBase64;
      if (thumbData != null) payload['thumb'] = thumbData;
    }
    return payload;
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
    case 'txt':
      return 'text/plain';
    case 'md':
      return 'text/markdown';
    case 'zip':
      return 'application/zip';
    case 'json':
      return 'application/json';
    default:
      return 'application/octet-stream';
  }
}

void checkBunnyAttachmentName(String name) {
  if (name.isEmpty ||
      name.length > 255 ||
      name.contains('/') ||
      name.contains('\\') ||
      name.codeUnits.any((c) => c < 0x20 || c == 0x22)) {
    throw const BunnyAttachmentException('invalid_name');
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
  checkBunnyAttachmentName(name);
}

/// Builds a small PNG preview for an image attachment. Photos are resized to
/// ~160px; if the encoded PNG still exceeds the metadata budget, falls back
/// to a smaller 112px preview. Returns null for unreadable/unsupported bytes.
Future<Uint8List?> bunnyMakeThumbnail(Uint8List bytes) async {
  for (final edge in const [160, 112]) {
    ui.Codec? source;
    ui.Codec? resized;
    try {
      source = await ui.instantiateImageCodec(bytes);
      final frame = await source.getNextFrame();
      final image = frame.image;
      final maxSide = math.max(image.width, image.height);
      final scale = maxSide <= 0 ? 1.0 : math.min(1.0, edge / maxSide);
      final width = math.max(1, (image.width * scale).round());
      final height = math.max(1, (image.height * scale).round());
      image.dispose();
      source.dispose();
      source = null;
      resized = await ui.instantiateImageCodec(bytes, targetWidth: width, targetHeight: height);
      final resizedFrame = await resized.getNextFrame();
      final data = await resizedFrame.image.toByteData(format: ui.ImageByteFormat.png);
      resizedFrame.image.dispose();
      resized.dispose();
      resized = null;
      final out = data?.buffer.asUint8List();
      if (out == null || out.isEmpty) continue;
      if (out.length <= bunnyThumbMaxBytes) return out;
    } catch (_) {
      // Fall through to a smaller attempt or no thumbnail.
    } finally {
      source?.dispose();
      resized?.dispose();
    }
  }
  return null;
}

/// Pickers behind the composer "+" menu. Tests swap in a fake.
abstract class BunnyPicker {
  Future<BunnyAttachment?> pickImage({bool camera = false});
  Future<BunnyAttachment?> pickVideo();
  Future<BunnyAttachment?> pickFile();
}

/// Registers an app-cache image as an opaque native media reference. Only
/// the id and bounded metadata return; no path, URI or bytes leave Main.
Future<BunnyAttachment> registerBunnyImageReference({
  required String path,
  required String name,
  required String mime,
  required int size,
}) async {
  if (path.isEmpty || path.length > 1024 || path.contains('\u0000')) {
    throw const BunnyAttachmentException('invalid_image');
  }
  checkBunnyAttachment(name, size, BunnyAttachmentKind.image);
  if (mime != bunnyMimeFor(name)) {
    throw const BunnyAttachmentException('invalid_image');
  }
  try {
    final result = await _localFilesChannel.invokeMapMethod<String, dynamic>('registerMedia', {
      'path': path,
      'name': name,
      'mime': mime,
    });
    if (result == null) throw const BunnyAttachmentException('local_file_unavailable');
    final fileId = result['fileId'];
    final rName = result['name'];
    final rMime = result['mime'];
    final rSize = result['size'];
    final seekable = result['seekable'];
    if (fileId is! String || !isBunnyLocalFileId(fileId) ||
        rName != name || rMime != mime ||
        rSize is! int || rSize != size || seekable != true) {
      throw const BunnyAttachmentException('local_file_unavailable');
    }
    return BunnyAttachment(
      name: name,
      mime: mime,
      kind: BunnyAttachmentKind.image,
      size: size,
      localFileId: fileId,
      seekable: true,
    );
  } on PlatformException catch (error) {
    throw BunnyAttachmentException(bunnyLocalFileError(error.code));
  } on MissingPluginException {
    throw const BunnyAttachmentException('local_file_unavailable');
  }
}

/// Chooses the inline or native-reference path for a picked image.
Future<BunnyAttachment> makePickedBunnyImage({
  required String path,
  required String name,
  required int size,
  required Future<Uint8List> Function() readBytes,
}) async {
  checkBunnyAttachment(name, size, BunnyAttachmentKind.image);
  final mime = bunnyMimeFor(name);
  if (size > bunnyImageInlineMaxBytes) {
    return registerBunnyImageReference(path: path, name: name, mime: mime, size: size);
  }
  final bytes = await readBytes();
  checkBunnyAttachment(name, bytes.length, BunnyAttachmentKind.image);
  return BunnyAttachment(
    name: name,
    mime: mime,
    kind: BunnyAttachmentKind.image,
    size: bytes.length,
    bytes: bytes,
    thumb: await bunnyMakeThumbnail(bytes),
  );
}

class DeviceBunnyPicker implements BunnyPicker {
  const DeviceBunnyPicker({this.queued = false});
  final bool queued;

  @override
  Future<BunnyAttachment?> pickImage({bool camera = false}) async {
    final XFile? x;
    try {
      x = await ImagePicker().pickImage(
        source: camera ? ImageSource.camera : ImageSource.gallery,
        maxWidth: 2560,
        maxHeight: 2560,
        imageQuality: 88,
        requestFullMetadata: false,
      );
    } on PlatformException {
      if (!camera) rethrow;
      throw const BunnyAttachmentException('camera_unavailable');
    }
    if (x == null) return null;
    final name = x.name.isEmpty ? 'image.jpg' : x.name;
    final size = await x.length();
    // Validate the extension and the 10 MiB ceiling before reading any bytes.
    checkBunnyAttachment(name, size, BunnyAttachmentKind.image);
    // Queued tasks cannot borrow the foreground turn's temporary SAF grant.
    if (queued && size > bunnyImageInlineMaxBytes) {
      final bytes = await x.readAsBytes();
      checkBunnyAttachment(name, bytes.length, BunnyAttachmentKind.image);
      return BunnyAttachment(name: name, mime: bunnyMimeFor(name), kind: BunnyAttachmentKind.image,
          size: bytes.length, bytes: bytes, thumb: await bunnyMakeThumbnail(bytes));
    }
    final image = await makePickedBunnyImage(
      path: x.path,
      name: name,
      size: size,
      readBytes: x.readAsBytes,
    );
    if (!camera || !image.isReference) return image;
    // A large camera photo stays a native reference. Decode only a local
    // preview after cache-path validation. toSend() omits it for references.
    ui.ImmutableBuffer? buffer;
    ui.ImageDescriptor? descriptor;
    ui.Codec? codec;
    ui.Image? frame;
    try {
      buffer = await ui.ImmutableBuffer.fromFilePath(x.path);
      descriptor = await ui.ImageDescriptor.encoded(buffer);
      final longest = math.max(descriptor.width, descriptor.height);
      final scale = math.min(1.0, 112 / longest);
      codec = await descriptor.instantiateCodec(
        targetWidth: math.max(1, (descriptor.width * scale).round()),
        targetHeight: math.max(1, (descriptor.height * scale).round()),
      );
      frame = (await codec.getNextFrame()).image;
      final thumb = await frame.toByteData(format: ui.ImageByteFormat.png);
      if (thumb != null && thumb.lengthInBytes <= bunnyThumbMaxBytes) {
        return image.withThumb(thumb.buffer.asUint8List(thumb.offsetInBytes, thumb.lengthInBytes));
      }
    } catch (_) {
      // A thumbnail failure must not discard a valid attachment.
    } finally {
      frame?.dispose();
      codec?.dispose();
      descriptor?.dispose();
      buffer?.dispose();
    }
    return image;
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
    // Official semantics: any file type may be picked. Non-media files are
    // registered as local assets (never inlined into a cloud model request).
    final f = await FilePicker.pickFile();
    if (f == null) return null;
    final name = f.name;
    checkBunnyAttachmentName(name);
    final reported = f.lengthSync() ?? await f.length();
    if (reported != null && reported <= 0) {
      throw const BunnyAttachmentException('invalid_file');
    }
    if (reported != null && reported > bunnyLocalUploadMaxBytes) {
      throw const BunnyAttachmentException('file_too_large');
    }
    final mime = bunnyMimeFor(name);
    final path = f.path;
    if (path != null && path.isNotEmpty) {
      final actual = await File(path).length();
      if (actual <= 0) throw const BunnyAttachmentException('invalid_file');
      if (actual > bunnyLocalUploadMaxBytes) {
        throw const BunnyAttachmentException('file_too_large');
      }
      return BunnyAttachment(
        name: name,
        mime: mime,
        kind: BunnyAttachmentKind.file,
        size: actual,
        path: path,
        localOnly: true,
      );
    }
    final builder = BytesBuilder(copy: false);
    await for (final chunk in f.readAsByteStream()) {
      if (builder.length + chunk.length > bunnyLocalUploadMaxBytes) {
        throw const BunnyAttachmentException('file_too_large');
      }
      builder.add(chunk);
    }
    final bytes = builder.takeBytes();
    if (bytes.isEmpty) throw const BunnyAttachmentException('invalid_file');
    return BunnyAttachment(
      name: name,
      mime: mime,
      kind: BunnyAttachmentKind.file,
      size: bytes.length,
      bytes: bytes,
      localOnly: true,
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
