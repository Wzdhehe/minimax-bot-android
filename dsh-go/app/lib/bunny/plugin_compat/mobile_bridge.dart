// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';
import 'dart:typed_data';
import 'dart:io' show Platform;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';

import 'market_page.dart';
import 'git_source.dart';
import 'market_compatibility.dart';
import 'plugins_page.dart';

typedef MobileCall = Future<Map<String, dynamic>> Function(String, [Map<String, dynamic>?]);
const _channel = MethodChannel('minimax/bot-settings');
Future<void> Function(bool)? updateSubscriptionPicker;

Future<dynamic> accountCall(String op, [Map<String, dynamic> fields = const {}]) async {
  final result = await _channel.invokeMethod('bunnyAccount', {...fields, 'op': op});
  if (op == 'models' && result is Map && result['models'] is bool) {
    await updateSubscriptionPicker?.call(result['models'] as bool);
  }
  return result;
}

class MobileAdmin
    implements
        MarketAdmin,
        GitUpdates,
        LocalUpdates,
        ReviewedUpdates,
        PagedMarket,
        MarketRecheck,
        PluginRollback,
        PluginReconnect {
  MobileAdmin(this.call);
  final MobileCall call;
  final _previous = <String, String>{};
  // Pin one admin instance across file picking, downloads and review dialogs.
  // This opaque value only rejects stale work. It cannot select an account.
  late final Future<String?> _session = _bind();
  Future<String?> _bind() async {
    if (!Platform.isAndroid) return null;
    final response = await call('plugins', {'op': 'binding'});
    final ticket = response['pluginSession'];
    if (ticket is! String || ticket.isEmpty) throw StateError('ACCOUNT_CHANGED');
    return ticket;
  }

  Future<PluginInfo> request(String op, [PluginInfo fields = const {}]) async {
    final ticket = await _session;
    final data = await call('plugins', {...fields, 'op': op, 'pluginSession': ?ticket});
    if (data['pluginError'] != null) throw StateError(data['pluginError']);
    return data;
  }

  Future<List<PluginInfo>> items(String op) async => (await request(op))['items'].cast<PluginInfo>();
  @override
  Future<List<PluginInfo>> list() async {
    final result = await request('list');
    final rows = (result['items'] as List).cast<PluginInfo>();
    // The Android account vault owns service state. A stale plugin revision
    // or an OAuth registration without a grant is never ready for use.
    final ready = <String>{};
    final reconnect = <String, Set<String>>{};
    if (result['remote'] == true && rows.any((r) => (r['servers'] as List).isNotEmpty)) {
      try {
        final (sources, native) = await (items('mcpSources'), mcp('list')).wait;
        final indexed = <(Object?, Object?), List<PluginInfo>>{};
        for (final source in sources) {
          (indexed[(source['plugin'], source['id'])] ??= []).add(source);
        }
        for (final service in (native['services'] as List).whereType<Map>()) {
          final plugin = service['plugin'];
          final id = service['id'];
          if (plugin is! String || id is! String) continue;
          final matches = indexed[(plugin, id)];
          if (matches == null) continue;
          final exact = matches.any(
            (source) => const [
              'id',
              'plugin',
              'revision',
              'url',
              'transport',
            ].every((k) => source[k] != null && source[k] == service[k]),
          );
          if (exact) {
            if (service['enabled'] == true && !(service['requiresLogin'] == true && service['connected'] != true)) {
              ready.add(jsonEncode([plugin, service['revision'], id]));
            }
          } else {
            final prefix = '$plugin.';
            if (id.startsWith(prefix)) {
              reconnect.putIfAbsent(plugin, () => <String>{}).add(id.substring(prefix.length));
            }
          }
        }
      } catch (_) {
        ready.clear();
        reconnect.clear();
      }
    }
    bool? ubuntu;
    if (rows.any((p) => (p['scriptCount'] ?? 0) > 0)) {
      try {
        final info = await const MethodChannel('bunny/ubuntu').invokeMapMethod<String, dynamic>('status');
        ubuntu = info?['available'] == true;
      } catch (_) {}
    }
    final live = MarketCompatibility(remote: result['remote'] == true, ubuntu: ubuntu);
    for (final row in rows) {
      row['connected'] = [
        if (row['enabled'] == true)
          for (final name in row['servers'])
            if (ready.contains(jsonEncode([row['name'], row['revision'], "${row['name']}.$name"]))) name,
      ];
      final pending = reconnect[row['name']];
      if (pending != null) {
        final servers = [
          for (final name in row['servers'] as List)
            if (pending.contains(name)) name,
        ];
        if (servers.isNotEmpty) row['reconnect'] = servers;
      }
      row.addAll(
        live.describe(
          [
            if ((row['skills'] as List).isNotEmpty) 'Skills',
            if ((row['servers'] as List).isNotEmpty) 'MCP',
            for (final v in row['unsupported'] as List)
              if (v != 'MCP') v as String,
          ],
          installed: true,
          scripts: (row['scriptCount'] ?? 0) > 0,
          connected: (row['connected'] as List).isNotEmpty,
        ),
      );
    }
    return rows;
  }

  @override
  Future<void> enable(String name, bool enabled) async {
    await request('enable', {'id': 'plugin:$name', 'enabled': enabled});
  }

  @override
  Future<void> rollback(String name, UpdateDecision decide) async {
    final id = 'plugin:$name';
    final plan = await request('previewRollback', {'id': id});
    final revision = plan['revision'];
    if (revision is! String || revision.isEmpty) throw StateError('CONFLICT');
    if (await decide({...plan, 'name': name})) {
      await request('rollback', {'id': id, 'expectedRevision': revision});
    }
  }

  @override
  Future<void> uninstall(String name) async {
    await request('delete', {'id': 'plugin:$name'});
  }

  @override
  Future<void> connect(String name, String server) async {
    final data = await mcp('list');
    final row = (data['services'] as List).cast<PluginInfo>().singleWhere(
      (s) => s['plugin'] == name && s['id'] == '$name.$server',
      orElse: () => throw StateError('mcp_registration_required'),
    );
    List<PluginInfo>? sources;
    try {
      sources = await items('mcpSources');
    } catch (_) {
      sources = null;
    }
    if (sources != null) {
      final source = _first(sources, (s) => s['id'] == row['id'] && s['plugin'] == name);
      if (source == null) throw StateError('mcp_source_unavailable');
      final exact = const [
        'id',
        'plugin',
        'revision',
        'url',
        'transport',
      ].every((k) => source[k] != null && source[k] == row[k]);
      if (!exact) throw StateError('mcp_reconnect_required');
    }
    await mcp('enable', {'owner': data['owner'], 'id': row['id'], 'generation': row['generation']});
  }

  PluginInfo? _first(Iterable<PluginInfo> items, bool Function(PluginInfo) test) {
    for (final item in items) {
      if (test(item)) return item;
    }
    return null;
  }

  String _text(PluginInfo row, String key, String code) {
    final value = row[key];
    if (value is! String || value.isEmpty) throw StateError(code);
    return value;
  }

  Future<PluginInfo> reconnectPlan(String name, String server) async {
    final id = '$name.$server';
    final native = await mcp('list');
    final row = _first(
      (native['services'] as List? ?? []).cast<PluginInfo>(),
      (s) => s['plugin'] == name && s['id'] == id,
    );
    if (row == null) throw StateError('mcp_registration_required');
    final sources = await items('mcpSources');
    final source = _first(sources, (s) => s['id'] == id && s['plugin'] == name);
    if (source == null) throw StateError('mcp_source_unavailable');
    final plugin = _text(source, 'plugin', 'mcp_source_unavailable');
    final revision = _text(source, 'revision', 'mcp_source_unavailable');
    final url = _text(source, 'url', 'mcp_source_unavailable');
    final transport = _text(source, 'transport', 'mcp_source_unavailable');
    final fromRevision = _text(row, 'revision', 'mcp_reconnect_unavailable');
    final fromUrl = _text(row, 'url', 'mcp_reconnect_unavailable');
    final fromTransport = _text(row, 'transport', 'mcp_reconnect_unavailable');
    final owner = _text(native, 'owner', 'mcp_owner_changed');
    final generation = _text(row, 'generation', 'mcp_reconnect_unavailable');
    final requiresLogin = row['requiresLogin'] == true;
    final connected = row['connected'] == true;
    final endpointChanged = fromUrl != url;
    return {
      'name': name,
      'server': server,
      'id': id,
      'plugin': plugin,
      'owner': owner,
      'generation': generation,
      'revision': revision,
      'url': url,
      'transport': transport,
      'fromRevision': fromRevision,
      'fromUrl': fromUrl,
      'fromTransport': fromTransport,
      'requiresLogin': requiresLogin,
      'connected': connected,
      'clearsAuthorization': endpointChanged && (requiresLogin || connected || row['canRevoke'] == true),
    };
  }

  Future<bool> rebind(PluginInfo plan) async {
    final id = _text(plan, 'id', 'mcp_reconnect_unavailable');
    final plugin = _text(plan, 'plugin', 'mcp_reconnect_unavailable');
    final owner = _text(plan, 'owner', 'mcp_owner_changed');
    final generation = _text(plan, 'generation', 'mcp_reconnect_unavailable');
    final revision = _text(plan, 'revision', 'mcp_source_unavailable');
    final url = _text(plan, 'url', 'mcp_source_unavailable');
    final transport = _text(plan, 'transport', 'mcp_source_unavailable');
    final fromRevision = _text(plan, 'fromRevision', 'mcp_reconnect_unavailable');
    final fromUrl = _text(plan, 'fromUrl', 'mcp_reconnect_unavailable');
    final fromTransport = _text(plan, 'fromTransport', 'mcp_reconnect_unavailable');
    final List<PluginInfo> currentSources;
    try {
      currentSources = await items('mcpSources');
    } catch (_) {
      throw StateError('mcp_source_unavailable');
    }
    final current = _first(currentSources, (s) => s['id'] == id && s['plugin'] == plugin);
    if (current == null) throw StateError('mcp_source_unavailable');
    if (current['revision'] != revision || current['url'] != url || current['transport'] != transport) {
      throw StateError('mcp_changed');
    }
    final data = await mcp('rebind', {
      'owner': owner,
      'id': id,
      'generation': generation,
      'plugin': plugin,
      'revision': revision,
      'url': url,
      'transport': transport,
      'fromRevision': fromRevision,
      'fromUrl': fromUrl,
      'fromTransport': fromTransport,
    });
    if (data['owner'] != owner) throw StateError('mcp_owner_changed');
    final error = data['rebindError'];
    if (error is String && error.isNotEmpty) throw StateError('mcp_$error');
    final updated = _first(
      (data['services'] as List? ?? []).cast<PluginInfo>(),
      (s) => s['id'] == id && s['plugin'] == plugin,
    );
    if (updated == null ||
        updated['revision'] != revision ||
        updated['url'] != url ||
        updated['transport'] != transport ||
        updated['enabled'] != true ||
        updated['generation'] == generation) {
      throw StateError('mcp_rebind_unverified');
    }
    return data['revocationIncomplete'] == true;
  }

  @override
  Future<PluginInfo?> reconnect(String name, String server, UpdateDecision decide) async {
    final plan = await reconnectPlan(name, server);
    if (!await decide(plan)) return null;
    final revocationIncomplete = await rebind(plan);
    return {'revocationIncomplete': revocationIncomplete};
  }

  Future<PluginInfo> mcp(String op, [PluginInfo fields = const {}]) async {
    final data = await _channel.invokeMapMethod('bunnyMcp', {...fields, 'op': op});
    return jsonDecode(jsonEncode(data)) as PluginInfo;
  }

  Future<Uint8List?> pick(bool skill) async {
    await _session;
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
    if (bytes != null) {
      await request('install', {'kind': 'local', 'name': name, 'previous': previous, 'bytes': base64Encode(bytes)});
    }
  }

  Future<PluginInfo> _page(String op, PluginInfo fields) async =>
      jsonDecode(await accountCall(op, fields) as String) as PluginInfo;

  static const _labels = {
    'skill_count': 'Skills',
    'mcp_server_count': 'MCP',
    'app_count': 'App',
    'hook_count': 'Hooks',
    'agent_count': 'Agent',
    'miniapp_count': 'Mini App',
  };

  @override
  Future<List<PluginInfo>> recheck(List<Map> rows) => project([
    for (final row in rows)
      {
        'name': row['name'],
        'version': row['version'],
        'display_name': row['title'],
        'description': row['description'],
        'author': row['author'],
        'capabilities': {
          for (final e in _labels.entries)
            if ((row['capabilityLabels'] as List).contains(e.value)) e.key: 1,
        },
      },
  ]);

  // Keep at most one public head. Never reuse a permission decision.
  String? _headKey;
  List<PluginInfo>? _head;
  Future<bool?> _signed() async {
    try {
      return (await accountCall('status'))['authenticated'] == true;
    } catch (_) {
      return null;
    }
  }

  Future<List<PluginInfo>> project(List raw, {PluginInfo? publicPage, bool head = false}) async {
    final valid = raw.whereType<Map>().where((p) => p['name'] is String && p['version'] is String).toList();
    final (result, signed) = await (
      request('versions', {
        'entries': [
          for (final p in valid) {'name': p['name'], 'version': p['version']},
        ],
        'publicPage': ?publicPage,
      }),
      _signed(),
    ).wait;
    // Recheck session, version and sign-in even for byte-identical responses.
    final key = head && valid.length <= 50
        ? jsonEncode([
            for (final p in valid)
              [p['name'], p['version'], p['display_name'], p['description'], p['author'], p['capabilities']],
            signed,
            result['remote'],
            result['items'],
          ])
        : null;
    if (key != null && key == _headKey) return _head!;
    final inputs = <PluginInfo>[];
    for (final p in valid) {
      final c = p['capabilities'] as Map? ?? {};
      final tag = <Map<String, String>>[];
      for (final entry in _labels.entries) {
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
      });
    }
    final live = MarketCompatibility(remote: result['remote'] == true, signedIn: signed);
    final states = result['items'] as List;
    for (var i = 0; i < inputs.length; i++) {
      final p = inputs[i], s = states[i];
      p.addAll(
        live.describe(
          (p['capabilityLabels'] as List).cast<String>(),
          needsDownload: const ['install', 'update'].contains(s['action']),
        ),
      );
      p['action'] = p['supported'] == true ? s['action'] : 'unavailable';
      if (s['previous'] != null) p['previous'] = s['previous'];
      if (s['reason'] == 'broken') {
        p['supported'] = false;
        p['compatibility'] = p['unavailableReason'] = '已安装副本损坏，请先在技能中移除损坏记录';
      } else if (p['action'] == 'unavailable') {
        p['unavailableReason'] = p['supported'] == true ? '版本不兼容' : '当前没有可执行的能力';
      }
    }
    if (key != null && key.length <= 256000) {
      _headKey = key;
      _head = inputs;
    }
    return inputs;
  }

  @override
  Future<PluginInfo> catalog() => page('');
  @override
  Future<PluginInfo> page(String cursor, {bool cached = false}) async {
    final PluginInfo raw;
    if (cached) {
      final saved = await request('marketPage', {'cursor': cursor});
      if (saved['page'] is! Map) throw StateError('cache_miss');
      raw = Map<String, dynamic>.from(saved['page']);
    } else {
      raw = await _page('catalog', {'cursor': cursor});
      if (raw['base_resp']?['status_code'] != null && raw['base_resp']['status_code'] != 0) {
        throw const FormatException();
      }
    }
    final next = raw['has_more'] == true ? raw['next_cursor'] as String : '';
    if (raw['has_more'] == true && (next.isEmpty || next == cursor || next.length > 2048)) {
      throw const FormatException();
    }
    PluginInfo? publicPage;
    if (!cached) {
      // Store only the allowlisted catalogue fields, never account or download data.
      final entries = [
        for (final p in raw['plugins'])
          {
            for (final k in ['name', 'version', 'display_name', 'author', 'description', 'capabilities']) k: p[k],
          },
      ];
      publicPage = {
        'cursor': cursor,
        'page': {'plugins': entries, 'has_more': next.isNotEmpty, 'next_cursor': next},
      };
    }
    final plugins = await project(raw['plugins'] as List, publicPage: publicPage, head: cursor.isEmpty);
    return {
      'plugins': plugins,
      'next': next,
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
    await request('install', await _download(name, version));
  }

  Future<RepoSnapshot> fetchGit(GitSource source) async {
    await _session;
    return source.download();
  }

  @override
  Future<void> updateRepository(PluginInfo item, UpdateDecision decide) async {
    final git = item['git'] as Map;
    final root = GitSource.parse('https://${git['host']}/${git['repo']}');
    final ref = git['ref'] as String;
    final source = ref == 'HEAD'
        ? root
        : GitSource.parse('https://${root.host}/${root.repo}/${root.gitlab ? '-/' : ''}tree/$ref');
    final snapshot = await fetchGit(source);
    final args = {
      'kind': 'local',
      'repo': root.repo,
      'host': root.host,
      'ref': ref,
      'commit': snapshot.sha,
      'bytes': snapshot.bytes,
      'subdir': git['subdir'],
      'path': git['selected'],
    };
    final plan = await request('repository', args);
    if (plan['name'] != item['name'] || plan['previous'] != item['version'] || plan['revision'] != item['revision']) {
      throw StateError('CONFLICT');
    }
    if (!await decide({...plan, 'commit': snapshot.sha})) return;
    await request('repository', {...args, 'confirm': plan['digest'], 'expectedRevision': plan['revision']});
  }

  @override
  Future<bool> reviewUpdate(String name, String version, bool local, UpdateDecision decide) async {
    final PluginInfo fields;
    if (local) {
      final bytes = await pick(false);
      if (bytes == null) return false;
      fields = {'kind': 'local', 'name': name, 'previous': version, 'bytes': base64Encode(bytes)};
    } else {
      fields = await _download(name, version);
    }
    final plan = await request('previewUpdate', fields);
    if (!await decide({...plan, 'name': name})) return false;
    await request('install', {...fields, 'expectedRevision': plan['revision']});
    return true;
  }

  Future<PluginInfo> _download(String name, String version) async {
    final ticket = await _session;
    final old = _previous.remove(name);
    final data = await accountCall('download', {'name': name, 'version': version, 'pluginSession': ?ticket}) as Map;
    return {
      'kind': 'market',
      'name': name,
      'version': version,
      'previous': old,
      'bytes': base64Encode(data['bytes'] as Uint8List),
      'expires': data['expires'],
      'sha': data['sha'],
      'digest': data['digest'],
    };
  }
}
