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
Future<dynamic> accountCall(String op, [Map<String, dynamic> fields = const {}]) =>
    _channel.invokeMethod('bunnyAccount', {...fields, 'op': op});

class MobileAdmin implements MarketAdmin, GitUpdates, LocalUpdates, ReviewedUpdates, PagedMarket, PluginRollback {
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
    final data = await call('plugins', {...fields, 'op': op, if (ticket != null) 'pluginSession': ticket});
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
    if (result['remote'] == true && rows.any((r) => (r['servers'] as List).isNotEmpty)) {
      try {
        final sources = await items('mcpSources');
        final native = await mcp('list');
        for (final service in (native['services'] as List).whereType<Map>()) {
          if (service['enabled'] != true ||
              (service['requiresLogin'] == true && service['connected'] != true)) continue;
          if (sources.any((source) => const ['id', 'plugin', 'revision', 'url', 'transport']
              .every((k) => source[k] != null && source[k] == service[k]))) {
            ready.add(jsonEncode([service['plugin'], service['revision'], service['id']]));
          }
        }
      } catch (_) {
        ready.clear();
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
    final data=await mcp('list');
    final row=(data['services'] as List).cast<PluginInfo>().singleWhere((s)=>s['plugin']==name && s['id']=='$name.$server', orElse:()=>throw StateError('mcp_registration_required'));
    await mcp('enable',{'owner':data['owner'],'id':row['id'],'generation':row['generation']});
  }
  Future<PluginInfo> mcp(String op,[PluginInfo fields=const {}]) async {
    final data=await _channel.invokeMapMethod('bunnyMcp',{...fields,'op':op});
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
        'agent_count': 'Agent',
        'miniapp_count': 'Mini App',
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
      });
    }
    final result = await request('versions', {
      'entries': [
        for (final p in inputs) {'name': p['name'], 'version': p['version']},
      ],
    });
    bool? signed;
    try {
      signed = (await accountCall('status'))['authenticated'] == true;
    } catch (_) {}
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
      } else if (p['action'] == 'unavailable') p['unavailableReason'] = p['supported'] == true ? '版本不兼容' : '当前没有可执行的能力';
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
      if (raw['base_resp']?['status_code'] != null && raw['base_resp']['status_code'] != 0)
        throw const FormatException();
    }
    final next = raw['has_more'] == true ? raw['next_cursor'] as String : '';
    if (raw['has_more'] == true && (next.isEmpty || next == cursor || next.length > 2048))
      throw const FormatException();
    final plugins = await project(raw['plugins'] as List);
    if (!cached) {
      // Store only the allowlisted catalogue fields, never account or download data.
      final entries = [
        for (final p in raw['plugins'])
          {
            for (final k in ['name', 'version', 'display_name', 'author', 'description', 'capabilities']) k: p[k],
          },
      ];
      try {
        await request('marketPage', {
          'cursor': cursor,
          'page': {'plugins': entries, 'has_more': next.isNotEmpty, 'next_cursor': next},
        });
      } catch (_) {}
    }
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
    final git=item['git'] as Map;
    final root=GitSource.parse('https://${git['host']}/${git['repo']}');
    final ref=git['ref'] as String;
    final source=ref=='HEAD'?root:GitSource.parse('https://${root.host}/${root.repo}/${root.gitlab?'-/':''}tree/$ref');
    final snapshot=await fetchGit(source);
    final args={'kind':'local','repo':root.repo,'host':root.host,'ref':ref,'commit':snapshot.sha,
      'bytes':snapshot.bytes,'subdir':git['subdir'],'path':git['selected']};
    final plan=await request('repository',args);
    if(plan['name']!=item['name'] || plan['previous']!=item['version'] || plan['revision']!=item['revision']){
      throw StateError('CONFLICT');
    }
    if(!await decide({...plan,'commit':snapshot.sha}))return;
    await request('repository',{...args,'confirm':plan['digest'],'expectedRevision':plan['revision']});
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
    final data = await accountCall('download', {'name': name, 'version': version, if (ticket != null) 'pluginSession': ticket}) as Map;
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
