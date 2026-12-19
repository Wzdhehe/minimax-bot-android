// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';

import 'market_page.dart';
import 'plugins_page.dart';

typedef MobileCall = Future<Map<String, dynamic>> Function(String, [Map<String, dynamic>?]);
const _channel = MethodChannel('minimax/bot-settings');
Future<dynamic> accountCall(String op, [Map<String, dynamic> fields = const {}]) =>
    _channel.invokeMethod('bunnyAccount', {...fields, 'op': op});

class MobileAdmin implements MarketAdmin, LocalUpdates {
  MobileAdmin(this.call);
  final MobileCall call;
  final _previous = <String, String>{};
  Future<PluginInfo> request(String op, [PluginInfo fields = const {}]) async {
    final data = await call('plugins', {...fields, 'op': op});
    if (data['pluginError'] != null) throw StateError(data['pluginError']);
    return data;
  }

  Future<List<PluginInfo>> items(String op) async => (await request(op))['items'].cast<PluginInfo>();
  @override
  Future<List<PluginInfo>> list() => items('list');
  @override
  Future<void> enable(String name, bool enabled) async {
    await request('enable', {'id': 'plugin:$name', 'enabled': enabled});
  }

  @override
  Future<void> uninstall(String name) async {
    await request('delete', {'id': 'plugin:$name'});
  }

  @override
  Future<void> connect(String name, String server) async => throw UnsupportedError('MCP');
  Future<Uint8List?> pick(bool skill) async {
    final file = await FilePicker.pickFile();
    if (file == null) return null;
    final name = file.name.toLowerCase();
    if (skill ? !name.endsWith('.md') : !name.endsWith('.zip')) throw const FormatException();
    final bytes = BytesBuilder(copy: false);
    await for (final part in file.readAsByteStream()) {
      if (bytes.length + part.length > (skill ? 131072 : 8388608)) throw const FormatException();
      bytes.add(part);
    }
    return bytes.takeBytes();
  }

  @override
  Future<void> pickAndInstall() async {
    final bytes = await pick(false);
    if (bytes != null) await request('install', {'kind': 'local', 'bytes': base64Encode(bytes)});
  }

  @override
  Future<void> updateLocal(String name, String previous) async {
    final bytes = await pick(false);
    if (bytes != null)
      await request('install', {'kind': 'local', 'name': name, 'previous': previous, 'bytes': base64Encode(bytes)});
  }

  Future<PluginInfo> _page(String op, PluginInfo fields) async =>
      jsonDecode(await accountCall(op, fields) as String) as PluginInfo;

  Future<List<PluginInfo>> project(List raw) async {
    final inputs = <PluginInfo>[];
    for (final p in raw.whereType<Map>()) {
      if (p['name'] is! String || p['version'] is! String) continue;
      final c = p['capabilities'] as Map? ?? {};
      final tag = <Map<String, String>>[];
      for (final entry in {
        'skill_count': 'Skills',
        'mcp_server_count': 'MCP',
        'app_count': 'App',
        'hook_count': 'Hooks',
      }.entries) {
        if ((c[entry.key] ?? 0) > 0) tag.add({'key': entry.value, 'displayName': entry.value});
      }
      inputs.add({
        'name': p['name'],
        'version': p['version'],
        'title': p['display_name'] ?? p['name'],
        'description': p['description'] ?? '',
        'author': p['author'] ?? '',
        'capabilityLabels': [for (final t in tag) t['key']],
        'tags': tag,
        'supported': (c['skill_count'] ?? 0) > 0,
      });
    }
    final states =
        (await request('versions', {
              'entries': [
                for (final p in inputs) {'name': p['name'], 'version': p['version']},
              ],
            }))['items']
            as List;
    for (var i = 0; i < inputs.length; i++) {
      final p = inputs[i], s = states[i];
      p['action'] = p['supported'] == true ? s['action'] : 'unavailable';
      if (s['previous'] != null) p['previous'] = s['previous'];
      if (p['action'] == 'unavailable') p['unavailableReason'] = '当前移动版只加载声明式 Skills，或此版本不兼容';
    }
    return inputs;
  }

  @override
  Future<PluginInfo> catalog() async {
    final entries = <String, Map>{};
    final seen = <String>{};
    String cursor = '';
    do {
      if (!seen.add(cursor) || seen.length > 20) throw const FormatException();
      final response = await _page('catalog', {'cursor': cursor});
      for (final p in response['plugins'] as List) {
        entries[p['name']] = p;
      }
      cursor = response['has_more'] == true ? response['next_cursor'] as String : '';
    } while (cursor.isNotEmpty);
    final plugins = await project(entries.values.toList());
    return {
      'plugins': plugins,
      'tags': {
        for (final p in plugins)
          for (final t in p['tags']) t['key']: t,
      }.values.toList(),
    };
  }

  @override
  Future<PluginInfo> detail(String name) async {
    final raw = (await _page('detail', {'name': name}))['plugin'];
    final p = (await project([raw['summary']])).single;
    if (p['name'] != name) throw const FormatException();
    _previous.remove(name);
    if (p['previous'] != null) _previous[name] = p['previous'];
    return {
      ...p,
      'skills': [for (final s in raw['skills'] ?? []) s['name']],
      'servers': [for (final s in raw['mcp_servers'] ?? []) s['name']],
    };
  }

  @override
  Future<void> install(String name, String version) async {
    final old = _previous.remove(name);
    final data = await accountCall('download', {'name': name, 'version': version}) as Map;
    await request('install', {
      'kind': 'market',
      'name': name,
      'version': version,
      'previous': old,
      'bytes': base64Encode(data['bytes'] as Uint8List),
      'expires': data['expires'],
      'sha': data['sha'],
      'digest': data['digest'],
    });
  }
}
