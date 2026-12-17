// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_files.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/remote/secret_store.dart';
import 'package:dsh_app/ui/chat/voice/voice_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class FakeBunnyClient extends BunnyClient {
  FakeBunnyClient() {
    state = {
      'preview': true,
      'models': [
        {
          'providerId': 'p',
          'modelId': 'MiniMax-M3',
          'name': 'Local',
          'efforts': ['max', 'xhigh', 'low', 'medium', 'high'],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text', 'image', 'video'],
        },
        {
          'providerId': 'p',
          'modelId': 'Worker',
          'name': 'Local',
          'efforts': [],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text', 'image', 'video'],
        },
      ],
      'assistant': {'providerId': 'p', 'modelId': 'MiniMax-M3'},
      'task': null,
      'permission': 'default',
      'messages': [],
      'tasks': [],
      'inbox': {
        'mainSessionId': 'main',
        'requests': [],
        'reports': {'total': 0, 'latestAtMs': 0},
      },
      'nextCursor': null,
      'active': null,
      'terminal': null,
    };
  }

  late Map<String, dynamic> state;
  final calls = <(String, Map<String, dynamic>?)>[];
  final progressQueue = <Map<String, dynamic>>[];
  final sentBodies = <Map<String, dynamic>>[];
  String? failAction;
  String? failSend;
  List<Map<String, dynamic>> older = [];
  String? olderCursor;
  Future<Map<String, dynamic>> Function(String action, Map<String, dynamic>? body)? handler;
  String turnId = 'run-1';

  @override
  Future<void> connect() async {}

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    calls.add((action, body));
    if (handler != null) {
      final custom = await handler!(action, body);
      if (custom['__handled__'] == true) return custom;
    }
    if (failAction == action) {
      failAction = null;
      throw StateError('fail:$action');
    }
    switch (action) {
      case 'state':
        return jsonDecode(jsonEncode(state)) as Map<String, dynamic>;
      case 'progress':
        if (progressQueue.isNotEmpty) return progressQueue.removeAt(0);
        return {'active': state['active']};
      case 'send':
        sentBodies.add(Map<String, dynamic>.from(body!));
        if (failSend != null) {
          final message = failSend!;
          failSend = null;
          throw StateError(message);
        }
        return {'id': turnId};
      case 'stop':
        return {};
      case 'permission':
        state['permission'] = body!['mode'];
        return {'mode': body['mode']};
      case 'model':
        final role = '${body!['role']}';
        final models = (state['models'] as List).cast<Map>();
        final model = models.where((m) => m['providerId'] == body['providerId'] && m['modelId'] == body['modelId']).firstOrNull;
        state[role] = {
          'providerId': body['providerId'],
          'modelId': body['modelId'],
          if (body['effort'] != null) 'effort': body['effort'],
          if (model?['contextWindow'] != null) 'contextWindow': model!['contextWindow'],
        };
        return {};
      case 'skip':
        final askId = '${body!['askId']}';
        for (final row in (state['messages'] as List).cast<Map>()) {
          if ('${row['id']}' == askId && row['ask'] is Map) {
            final ask = Map<String, dynamic>.from(row['ask'] as Map);
            ask['status'] = 'skipped';
            ask['skippedAt'] = DateTime.now().millisecondsSinceEpoch;
            row['ask'] = ask;
          }
        }
        return {};
      case 'attachment':
        final op = body?['op'];
        if (op == 'begin') {
          _attachmentSeq++;
          _attachmentId = 'att-$_attachmentSeq';
          _attachmentUploads[_attachmentId!] = [];
          return {'id': _attachmentId};
        }
        if (op == 'chunk') {
          final id = '${body!['id']}';
          final bytes = base64Decode('${body['data']}');
          _attachmentUploads[id]!.addAll(bytes);
          return {'received': _attachmentUploads[id]!.length};
        }
        if (op == 'finish') return {'id': '${body!['id']}', 'path': '/attachments/${body!['id']}/file'};
        return {};
      case 'history':
        return {
          'messages': jsonDecode(jsonEncode(older)),
          'nextCursor': olderCursor,
        };
      case 'files':
        return _files(body!);
      case 'tasks':
        final tasks = jsonDecode(jsonEncode(state['tasks'] ?? const [])) as List;
        return {'tasks': tasks, 'hasMore': false, 'total': tasks.length};
      case 'task/inbox':
        final inbox = state['inbox'];
        if (inbox is Map) {
          return jsonDecode(jsonEncode(inbox)) as Map<String, dynamic>;
        }
        return {'requests': [], 'reports': {'total': 0, 'latestAtMs': 0}};
      case 'task/append':
      case 'task/stop':
      case 'task/answer':
      case 'task/permission':
        return {'ok': true};
      default:
        return {};
    }
  }

  final Map<String, Map<String, dynamic>> files = {};
  final List<String> folders = [];
  final List<Map<String, dynamic>> fileOps = [];
  int _attachmentSeq = 0;
  String? _attachmentId;
  final Map<String, List<int>> _attachmentUploads = {};
  String fileText = '文件内容';

  Future<Map<String, dynamic>> _files(Map<String, dynamic> body) async {
    fileOps.add(Map<String, dynamic>.from(body));
    final op = body['op'];
    if (op == 'export') {
      return {
        'folders': List<String>.from(folders),
        'files': files.values.map((f) {
          final folder = '${f['folder'] ?? ''}';
          final name = '${f['name'] ?? ''}';
          return {
            ...Map<String, dynamic>.from(f),
            'path': folder.isEmpty ? name : '$folder/$name',
            'text': f['content'] ?? '',
          };
        }).toList(),
      };
    }
    if (op == 'list') {
      final folder = '${body['folder'] ?? ''}';
      final query = '${body['query'] ?? ''}'.toLowerCase();
      final type = '${body['type'] ?? 'all'}';
      var rows = files.values.where((f) => f['folder'] == folder).toList();
      if (query.isNotEmpty) rows = rows.where((f) => '${f['name']}'.toLowerCase().contains(query) || '${f['content'] ?? ''}'.toLowerCase().contains(query)).toList();
      if (type != 'all') rows = rows.where((f) => f['type'] == type).toList();
      return {
        'folders': [
          for (final path in folders)
            {'path': path, 'name': path.split('/').last, 'parent': path.contains('/') ? path.substring(0, path.lastIndexOf('/')) : '', 'version': 'fv-$path'},
        ],
        'files': rows.map((f) => Map<String, dynamic>.from(f)..remove('content')).toList(),
      };
    }
    if (op == 'read') {
      final file = files['${body['id']}'];
      if (file == null) throw StateError('missing');
      return {...file, 'text': file['content'] ?? ''};
    }
    if (op == 'renameFile') {
      final file = files['${body['id']}'];
      if (file == null) throw StateError('missing');
      file['name'] = body['name'];
      return {'file': Map<String, dynamic>.from(file)..remove('content')};
    }
    if (op == 'moveFile') {
      final file = files['${body['id']}'];
      if (file == null) throw StateError('missing');
      file['folder'] = body['folder'] ?? '';
      return {'file': Map<String, dynamic>.from(file)..remove('content')};
    }
    if (op == 'deleteFile') {
      final file = files.remove('${body['id']}');
      if (file == null) throw StateError('missing');
      return {'file': Map<String, dynamic>.from(file)..remove('content')};
    }
    if (op == 'deleteFolder') {
      final oldPath = '${body['path']}';
      files.removeWhere((_, f) {
        final folder = '${f['folder'] ?? ''}';
        return folder == oldPath || folder.startsWith('$oldPath/');
      });
      folders.removeWhere((path) => path == oldPath || path.startsWith('$oldPath/'));
      return {'folder': {'path': oldPath, 'name': oldPath.split('/').last, 'parent': oldPath.contains('/') ? oldPath.substring(0, oldPath.lastIndexOf('/')) : '', 'version': 'fv-$oldPath'}};
    }
    if (op == 'mkdir') {
      final parent = '${body['parent'] ?? ''}';
      final path = parent.isEmpty ? '${body['name']}' : '$parent/${body['name']}';
      if (!folders.contains(path)) folders.add(path);
      return {'folder': {'path': path, 'name': path.split('/').last, 'parent': parent, 'version': 'fv-$path'}};
    }
    if (op == 'renameFolder') {
      final oldPath = '${body['path']}';
      final parent = oldPath.contains('/') ? oldPath.substring(0, oldPath.lastIndexOf('/')) : '';
      final next = parent.isEmpty ? '${body['name']}' : '$parent/${body['name']}';
      for (var i = 0; i < folders.length; i++) {
        if (folders[i] == oldPath) {
          folders[i] = next;
        } else if (folders[i].startsWith('$oldPath/')) {
          folders[i] = next + folders[i].substring(oldPath.length);
        }
      }
      for (final file in files.values) {
        if (file['folder'] == oldPath) {
          file['folder'] = next;
        } else if ('${file['folder']}'.startsWith('$oldPath/')) {
          file['folder'] = next + '${file['folder']}'.substring(oldPath.length);
        }
      }
      return {'folder': {'path': next, 'name': next.split('/').last, 'parent': parent, 'version': 'fv-$next'}};
    }
    if (op == 'moveFolder') {
      final oldPath = '${body['path']}';
      final parent = '${body['parent'] ?? ''}';
      final next = parent.isEmpty ? oldPath.split('/').last : '$parent/${oldPath.split('/').last}';
      for (var i = 0; i < folders.length; i++) {
        if (folders[i] == oldPath) {
          folders[i] = next;
        } else if (folders[i].startsWith('$oldPath/')) {
          folders[i] = next + folders[i].substring(oldPath.length);
        }
      }
      for (final file in files.values) {
        if (file['folder'] == oldPath) {
          file['folder'] = next;
        } else if ('${file['folder']}'.startsWith('$oldPath/')) {
          file['folder'] = next + '${file['folder']}'.substring(oldPath.length);
        }
      }
      return {'folder': {'path': next, 'name': next.split('/').last, 'parent': parent, 'version': 'fv-$next'}};
    }
    throw StateError('bad op $op');
  }

  @override
  void close() {}
}

Map<String, dynamic> fileRow(
  String id, {
  String name = 'joke.txt',
  String folder = '',
  String type = 'doc',
  int size = 120,
  int updatedAt = 1700000000000,
}) => {
  'id': id,
  'name': name,
  'folder': folder,
  'path': folder.isEmpty ? name : '$folder/$name',
  'mime': 'text/plain',
  'size': size,
  'type': type,
  'createdAt': updatedAt,
  'updatedAt': updatedAt,
  'source': 'agent',
  'version': 'file-version-$id',
};

class FakeMirror implements BunnyDeliverablesMirror {
  FakeMirror({this.root = '/data/user/0/app/files/BunnyDeliverables'});
  final String root;
  Map<String, String> written = {};
  Map<String, dynamic>? lastExport;

  @override
  Future<String?> sync(Map<String, dynamic> export) async {
    lastExport = export;
    final next = <String, String>{};
    for (final raw in (export['files'] as List? ?? const [])) {
      if (raw is! Map) continue;
      final folder = '${raw['folder'] ?? ''}';
      final name = '${raw['name'] ?? ''}';
      next[folder.isEmpty ? name : '$folder/$name'] = '${raw['text'] ?? ''}';
    }
    written = next;
    return root;
  }

  @override
  Future<String?> writeFile(String path, String content) async {
    written[path] = content;
    return '$root/$path';
  }
}

class FakePicker implements BunnyPicker {
  BunnyAttachment? image, video, file;
  Object? error;
  int imageCalls = 0, videoCalls = 0, fileCalls = 0;

  @override
  Future<BunnyAttachment?> pickImage() async {
    imageCalls++;
    if (error != null) throw error!;
    return image;
  }

  @override
  Future<BunnyAttachment?> pickVideo() async {
    videoCalls++;
    if (error != null) throw error!;
    return video;
  }

  @override
  Future<BunnyAttachment?> pickFile() async {
    fileCalls++;
    if (error != null) throw error!;
    return file;
  }
}

class FakeUploader implements BunnyVideoUploader {
  String? ref = 'mm_file://video-1';
  Object? error;
  final calls = <Map<String, String?>>[];

  @override
  Future<String> upload({
    required String path,
    required String name,
    required String mime,
    String? providerId,
    String? modelId,
  }) async {
    calls.add({'path': path, 'name': name, 'mime': mime, 'providerId': providerId, 'modelId': modelId});
    if (error != null) throw error!;
    return ref!;
  }
}

class FakeVoice implements VoiceBridge {
  VoicePermission permission = VoicePermission.granted;
  Uint8List? wav = Uint8List.fromList([1, 2, 3, 4]);
  int startCalls = 0, stopCalls = 0, requestCalls = 0;
  int? maxSeconds;

  @override
  Stream<VoiceEvent> get events => const Stream.empty();
  @override
  Future<VoiceCapabilities> capabilities() async => const VoiceCapabilities(recognizer: false, recorder: true);
  @override
  Future<VoicePermission> requestPermission() async {
    requestCalls++;
    return permission;
  }

  @override
  Future<void> openSettings() async {}
  @override
  Future<void> startRecognizer({String? language}) async {}
  @override
  Future<void> startRecorder({required int maxSeconds}) async {
    startCalls++;
    this.maxSeconds = maxSeconds;
  }

  @override
  Future<Uint8List?> stop() async {
    stopCalls++;
    return wav;
  }

  @override
  Future<void> cancel() async {}
}

class FakeAsr extends BunnyAsr {
  String text = '转写文本';
  Object? error;
  String? seenKey;
  Uint8List? seenWav;

  @override
  Future<String> transcribe({required String key, required Uint8List wav}) async {
    seenKey = key;
    seenWav = wav;
    if (error != null) throw error!;
    return text;
  }
}

Widget bunnyApp(Widget home, {bool dark = false}) => MaterialApp(
  locale: AppLocale.zhCN,
  localizationsDelegates: L10n.localizationsDelegates,
  supportedLocales: L10n.supportedLocales,
  theme: bunnyTheme(ThemeData(brightness: dark ? Brightness.dark : Brightness.light)),
  home: home,
);

Future<void> pumpUntil(WidgetTester tester, bool Function() condition, {int frames = 60}) async {
  for (var i = 0; i < frames && !condition(); i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
  expect(condition(), isTrue, reason: 'condition not reached');
}

List<String> mockClipboard(WidgetTester tester) {
  final copied = <String>[];
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method == 'Clipboard.setData') {
      copied.add('${(call.arguments as Map)['text']}');
      return null;
    }
    if (call.method == 'Clipboard.getData') return {'text': copied.isEmpty ? '' : copied.last};
    return null;
  });
  addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
  return copied;
}

Future<BunnySettings> memorySettings({Map<String, String>? secrets, Map<String, Object>? prefsValues}) async {
  SharedPreferences.setMockInitialValues(prefsValues ?? {});
  final prefs = await SharedPreferences.getInstance();
  return BunnySettings(store: MemorySecretStore(secrets), prefs: () async => prefs);
}
