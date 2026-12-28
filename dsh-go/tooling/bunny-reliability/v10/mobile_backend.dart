// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic platform-channel + plugins backend for independent V10 Flutter acceptance tests.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class MobileBackend {
  bool signedIn = true;
  bool remote = true;
  bool ubuntuAvailable = false;
  bool failCatalog = false;
  Completer<void>? catalogGate;

  /// Raw marketplace catalog entries keyed by cursor.
  Map<String, Map<String, dynamic>> catalogPages = {};

  /// Persisted marketPage cache records (cursor -> raw page map).
  final Map<String, Map<String, dynamic>> savedPages = {};

  /// Installed plugin rows as returned by the native plugins store.
  final Map<String, Map<String, dynamic>> installed = {};

  /// MCP services returned by bunnyMcp list.
  List<Map<String, dynamic>> services = [];

  /// Plugin-declared MCP sources returned by plugins op mcpSources.
  List<Map<String, dynamic>> sources = [];

  final List<Map<String, dynamic>> pluginCalls = [];
  final List<Map<String, dynamic>> mcpCalls = [];
  final List<Map<String, dynamic>> downloads = [];
  final Map<String, List<String>> skillHints = {};
  int catalogReads = 0, versionsCalls = 0, listCalls = 0, marketPageWrites = 0;
  int accountCalls = 0;
  Map<String, dynamic>? rollbackPlan;
  final Set<String> validRollbackRevisions = {};
  bool rollbackConflict = false;
  Map<String, dynamic>? updatePlanTemplate;

  MobileAdmin admin() => MobileAdmin(plugins);

  Future<Map<String, dynamic>> plugins(String action, [Map<String, dynamic>? body]) async {
    if (action != 'plugins') throw StateError('unexpected action: $action');
    final fields = body ?? <String, dynamic>{};
    final op = fields['op'] as String? ?? '';
    pluginCalls.add(Map<String, dynamic>.from(fields));
    switch (op) {
      case 'list':
        listCalls++;
        return {
          'remote': remote,
          'items': [for (final row in installed.values) Map<String, dynamic>.from(row)],
          'broken': <String>[],
        };
      case 'mcpSources':
        return {'items': [for (final s in sources) Map<String, dynamic>.from(s)]};
      case 'versions':
        versionsCalls++;
        final entries = (fields['entries'] as List).cast<Map>();
        return {
          'remote': remote,
          'items': [
            for (final e in entries) _versionState('${e['name']}', '${e['version']}'),
          ],
        };
      case 'marketPage':
        if (fields.containsKey('page')) {
          marketPageWrites++;
          savedPages['${fields['cursor'] ?? ''}'] =
              Map<String, dynamic>.from(fields['page'] as Map);
          return {'ok': true};
        }
        final saved = savedPages['${fields['cursor'] ?? ''}'];
        if (saved == null) return {'page': null};
        return {'page': Map<String, dynamic>.from(saved)};
      case 'enable':
        final id = '${fields['id']}';
        final row = installed[id];
        if (row != null) row['enabled'] = fields['enabled'] == true;
        return {};
      case 'delete':
        installed.remove('${fields['id']}');
        return {};
      case 'install':
        _applyInstall(fields);
        return {'id': 'plugin:${fields['name'] ?? ''}'};
      case 'previewUpdate':
        return updatePlanTemplate ?? {
          'previous': fields['previous'],
          'version': fields['version'],
          'added': <String>[],
          'removed': <String>[],
          'dependencies': <String>[],
          'unsupported': <String>[],
          'revision': 'review-update',
        };
      case 'previewRollback':
        if (rollbackConflict) throw StateError('CONFLICT');
        final id = '${fields['id']}';
        final row = installed[id];
        if (row == null || row['canRollback'] != true) throw StateError('CONFLICT');
        final plan = rollbackPlan ?? {
          'revision': 'review-rollback',
          'previous': row['version'],
          'version': '1.0.0',
          'added': <String>[],
          'removed': <String>[],
          'dependencies': <String>[],
          'unsupported': <String>[],
        };
        validRollbackRevisions.add('${plan['revision']}');
        return Map<String, dynamic>.from(plan);
      case 'rollback':
        final expected = '${fields['expectedRevision']}';
        if (rollbackConflict || !validRollbackRevisions.remove(expected)) {
          throw StateError('CONFLICT');
        }
        final id = '${fields['id']}';
        final row = installed[id]!;
        row['version'] = rollbackPlan?['version'] ?? '1.0.0';
        row['enabled'] = false;
        row['canRollback'] = false;
        return {'id': id};
      case 'repository':
        final preview = updatePlanTemplate ??
            {
              'name': fields['name'],
              'previous': fields['previous'],
              'version': fields['version'],
              'revision': 'review-repo',
              'digest': 'digest-repo',
              'added': <String>[],
              'removed': <String>[],
              'dependencies': <String>[],
              'unsupported': <String>[],
            };
        if (fields['confirm'] == null) {
          return Map<String, dynamic>.from(preview)..['name'] = fields['name'] ?? preview['name'];
        }
        return {'id': 'plugin:${preview['name'] ?? fields['name']}'};
      default:
        throw StateError('UNEXPECTED_OP:$op');
    }
  }

  Map<String, dynamic> _versionState(String name, String version) {
    final row = installed['plugin:$name'];
    if (row == null) return {'action': 'install'};
    final kind = row['source'];
    if (kind != 'market') return {'action': 'local'};
    final current = '${row['version']}';
    if (_gt(version, current)) return {'action': 'update', 'previous': current};
    return {'action': 'installed', 'previous': current};
  }

  static bool _gt(String a, String b) {
    List<int> parts(String v) => v.split('.').map((s) => int.tryParse(s) ?? 0).toList();
    final x = parts(a), y = parts(b);
    for (var i = 0; i < 3; i++) {
      final l = i < x.length ? x[i] : 0, r = i < y.length ? y[i] : 0;
      if (l != r) return l > r;
    }
    return false;
  }

  void _applyInstall(Map<String, dynamic> fields) {
    final name = '${fields['name'] ?? ''}';
    final version = '${fields['version'] ?? '1.0.0'}';
    final kind = '${fields['kind']}';
    if (name.isEmpty) return;
    installed['plugin:$name'] = {
      ...?installed['plugin:$name'],
      'name': name,
      'title': name == 'good' ? 'Good' : name,
      'description': 'desc',
      'version': version,
      'source': kind,
      'enabled': false,
      'revision': 'rev-$version',
      'skills': skillHints[name] ?? <String>[],
      'servers': <String>[],
      'unsupported': <String>[],
      'scriptCount': 0,
    };
  }

  Future<dynamic> account(Map<String, dynamic> args) async {
    accountCalls++;
    final op = '${args['op']}';
    switch (op) {
      case 'status':
        return {'authenticated': signedIn};
      case 'catalog':
        catalogReads++;
        final gate = catalogGate;
        if (gate != null) await gate.future;
        if (failCatalog) throw PlatformException(code: 'offline', message: 'offline');
        final cursor = '${args['cursor'] ?? ''}';
        final page = catalogPages[cursor];
        if (page == null) {
          return jsonEncode({'plugins': <Map<String, dynamic>>[], 'has_more': false});
        }
        return jsonEncode(page);
      case 'detail':
        final name = '${args['name']}';
        final entry = _findRaw(name);
        return jsonEncode({
          'plugin': {
            'summary': entry ?? {'name': name, 'version': '1.0.0'},
            'skills': [
              for (final s in (installed['plugin:$name']?['skills'] as List? ?? []))
                {'name': '${s}'.split(':').last},
            ],
            'mcp_servers': [
              for (final s in (installed['plugin:$name']?['servers'] as List? ?? []))
                {'name': s},
            ],
          },
        });
      case 'download':
        final name = '${args['name']}';
        final version = '${args['version']}';
        downloads.add(Map<String, dynamic>.from(args));
        return {
          'bytes': Uint8List.fromList(utf8.encode('PK-synthetic')),
          'expires': DateTime.now().millisecondsSinceEpoch + 3600000,
          'sha': 'a' * 64,
          'digest': 'sha256-tree-v1:${'b' * 64}',
        };
      case 'cancel':
        return {'ok': true};
      default:
        return {'authenticated': signedIn};
    }
  }

  Map<String, dynamic>? _findRaw(String name) {
    for (final page in catalogPages.values) {
      for (final p in (page['plugins'] as List? ?? []).whereType<Map>()) {
        if (p['name'] == name) return Map<String, dynamic>.from(p);
      }
    }
    return null;
  }

  Future<dynamic> mcp(Map<String, dynamic> args) async {
    mcpCalls.add(Map<String, dynamic>.from(args));
    final op = '${args['op']}';
    return {
      'owner': 'test',
      'services': [for (final s in services) Map<String, dynamic>.from(s)],
      if (op != 'list') 'ok': true,
    };
  }

  void installChannelMocks() {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    const channel = MethodChannel('minimax/bot-settings');
    const ubuntu = MethodChannel('bunny/ubuntu');
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'bunnyAccount' && call.arguments is Map) {
        return account(Map<String, dynamic>.from(call.arguments as Map));
      }
      if (call.method == 'bunnyMcp' && call.arguments is Map) {
        return mcp(Map<String, dynamic>.from(call.arguments as Map));
      }
      return {'authenticated': signedIn};
    });
    messenger.setMockMethodCallHandler(ubuntu, (call) async {
      if (call.method == 'status') return {'available': ubuntuAvailable};
      return null;
    });
    addTearDown(() async {
      messenger.setMockMethodCallHandler(channel, null);
      messenger.setMockMethodCallHandler(ubuntu, null);
    });
  }
}
