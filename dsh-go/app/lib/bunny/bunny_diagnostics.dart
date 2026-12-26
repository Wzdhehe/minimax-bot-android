// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../diagnostics/app_error_log.dart';
import '../diagnostics/diagnostics_channel.dart';

final bunnyLog = BunnyLog();

// Store only known labels. Never retain bodies, identifiers or exception text.
class BunnyLog {
  static const _actions = {
    'connect',
    'send',
    'stop',
    'skip',
    'state',
    'progress',
    'history',
    'task',
    'task/inbox',
    'task/append',
    'task/answer',
    'task/stop',
    'task/permission',
    'permission',
    'model',
    'attachment',
    'schedules',
    'spaces',
    'recall',
    'browser',
    'widgets',
    'lifecycle',
  };
  static const _codes = {
    'ok',
    'timeout',
    'offline',
    'invalid_response',
    'platform',
    'failed',
    'aborted',
    'unknown',
    'completed',
    'running',
    'queued',
    'stopped',
    'starting',
    'stopping',
    'ready',
    'waiting_answer',
    'waiting_approval',
    'resumed',
    'paused',
    'inactive',
    'hidden',
    'detached',
    'bot_bootstrap_failed',
    'bot_assets_failed',
    'bot_filesystem_failed',
    'bot_runtime_import_failed',
    'bot_runtime_start_failed',
    'bot_runtime_loop_failed',
    'bot_runtime_exited',
    'bot_runtime_disconnected',
    'bot_runtime_assets_unavailable',
    'bot_runtime_start_timeout',
    'bot_runtime_health_failed',
    'bot_runtime_cleanup_unverified',
    'bot_runtime_busy',
    'bot_start_unavailable',
    'permission_expired',
    'ask_state_changed',
    'context_window_too_small',
    'bunny_task_busy',
    'file_too_large',
    'unsupported_file',
    'version_conflict',
    'schedule_uncertain',
    'invalid_schedule',
    'broker_cancelled',
    'broker_stream_failed',
    'broker_rejected',
    'broker_unavailable',
    'preview_unavailable',
    'bunny_model_unavailable',
    'invalid_file',
    'request_too_large',
  };
  final _events = Queue<Map<String, Object>>();
  String _safe(Object? code) => code is String && _codes.contains(code) ? code : 'unknown';

  void record(String action, Object? code, {int? ms, int? http}) {
    final name = _actions.contains(action) ? action : 'other';
    final result = _safe(code);
    final last = _events.lastOrNull;
    final at = DateTime.now().toUtc().toIso8601String();
    if (last != null && last['action'] == name && last['result'] == result && last['http'] == http) {
      last['count'] = (last['count'] as int) + 1;
      last['lastAt'] = at;
      if (ms != null) last['ms'] = ms;
      return;
    }
    if (_events.length >= 200) _events.removeFirst();
    _events.add({
      'at': at,
      'action': name,
      'result': result,
      'count': 1,
      if (ms != null) 'ms': ms,
      if (http != null) 'http': http,
    });
  }

  final _tools = <String, Map<String, Object>>{};
  void observeTools(Object? events) {
    if (events is! List) return;
    for (final event in events) {
      if (event is! Map || event['type'] != 'tool.finished') continue;
      final payload = event['payload'];
      final at = event['createdAtMs'];
      if (payload is! Map || at is! int) continue;
      const known = {
        'python',
        'bash',
        'pip_install',
        'ubuntu_read',
        'ubuntu_write',
        'ubuntu_export',
        'ubuntu_unzip',
        'browser',
        'browser_flow',
        'phone_flow',
        'web_fetch',
        'web_search',
        'run_code',
        'mcp_invoke',
        'read',
        'write',
        'edit',
        'grep',
        'glob',
      };
      final name = known.contains(payload['name']) ? payload['name'] as String : 'other';
      final duration = payload['durationMs'];
      final sequence = event['seq'];
      final key = '$at-$name-${sequence is int ? sequence : 0}';
      if (_tools.containsKey(key)) continue;
      if (_tools.length >= 60) _tools.remove(_tools.keys.first);
      _tools[key] = {
        'atMs': at,
        'tool': name,
        'status': _safe(payload['status']),
        if (payload['error'] != null) 'error': _safe(payload['error']),
        if (duration is int && duration >= 0) 'durationMs': duration,
      };
    }
  }

  Map<String, Object?>? _contextMetrics;

  // Runtime data crosses a process boundary. Never copy arbitrary keys, text,
  // nested objects, session identifiers or provider errors into a report.
  void observeContext(Object? value) {
    _contextMetrics = null;
    if (value is! Map || value['samples'] is! List) return;
    int? count(Object? n) => n is int && n >= 0 && n <= 9007199254740991 ? n : null;
    const numbers = {
      'input', 'output', 'cacheRead', 'cacheCreation', 'uncached',
      'estimatedTools', 'estimatedSystem', 'estimatedHistory', 'estimatedDynamic',
      'elapsedMs', 'firstTokenMs', 'messageIndex',
    };
    const changes = {'unknown', 'first', 'settings', 'system', 'tools', 'message', 'append', 'same'};
    const roles = {'assistant', 'task', 'worker', 'child', 'compact', 'other'};
    _contextMetrics = {
      for (final key in ['count', 'before', 'after']) key: count(value[key]),
      'samples': [
        for (final row in (value['samples'] as List).take(16))
          if (row is Map)
            {
              for (final key in numbers) key: count(row[key]),
              if (changes.contains(row['change'])) 'change': row['change'],
              if (roles.contains(row['role'])) 'role': row['role'],
            },
      ],
    };
  }

  Future<String> report() async {
    NativeDiagnostics facts = const NativeDiagnostics();
    Map<String, dynamic>? status;
    try {
      facts = await const DiagnosticsChannel().info().timeout(const Duration(seconds: 2));
    } catch (_) {}
    try {
      status = await const MethodChannel('minimax/bot-runtime')
          .invokeMapMethod<String, dynamic>('status')
          .timeout(const Duration(seconds: 2));
    } catch (_) {}
    return const JsonEncoder.withIndent('  ').convert({
      'schema': 'bunny-diagnostics-v1',
      'exportedAt': DateTime.now().toUtc().toIso8601String(),
      'scope': 'current app process',
      'app': {
        for (final key in ['versionName', 'versionCode', 'abi']) key: facts.app[key],
      },
      'device': {
        for (final key in ['manufacturer', 'model', 'android', 'sdkInt', 'memoryMb', 'freeStorageMb'])
          key: facts.device[key],
      },
      'processRssBytes': ProcessInfo.currentRss,
      'runtime': {'phase': _safe(status?['phase']), 'code': _safe(status?['code'])},
      'errors': [
        for (final e in appErrorLog.snapshot())
          {
            'at': e.at.toUtc().toIso8601String(),
            'source': e.source.name,
            'frames': RegExp(r'package:dsh_app/[a-zA-Z0-9_/]+\.dart:\d+:\d+')
                .allMatches(e.stack)
                .take(6)
                .map((m) => m[0])
                .toList(),
          },
      ],
      if (_contextMetrics != null) 'contextMetrics': _contextMetrics,
      'observedTaskTools': _tools.values.toList(),
      'events': _events.toList(),
    });
  }
}

Future<void> exportBunnyLog(BuildContext context, {Future<Uri?> Function(String, Uint8List)? saveFile}) async {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  final title = zh ? '导出诊断日志' : 'Export diagnostics';
  final messenger = ScaffoldMessenger.of(context);
  try {
    final text = await bunnyLog.report();
    if (!context.mounted) return;
    final save = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: SizedBox(
          width: 480,
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  zh ? '仅含本次运行的近期事件、错误位置、设备型号和运行状态。无聊天正文、附件或密钥。请核对后选择保存位置。' : 'Recent events, error locations, device model and runtime status for this process. No chat text, attachments or keys. Review before saving.',
                ),
                const Divider(),
                SelectableText(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(zh ? '取消' : 'Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(zh ? '保存文件' : 'Save file')),
        ],
      ),
    );
    if (save != true || !context.mounted) return;
    final name = 'bunny-diagnostics-${DateTime.now().millisecondsSinceEpoch}.json';
    final bytes = utf8.encode(text);
    final result = saveFile != null
        ? await saveFile(name, bytes)
        : await FilePicker.saveFile(fileName: name, bytes: bytes, mimeType: 'application/json', dialogTitle: title);
    if (result != null && messenger.mounted) {
      messenger.showSnackBar(SnackBar(content: Text(zh ? '诊断日志已保存' : 'Diagnostics saved')));
    }
  } catch (_) {
    if (messenger.mounted)
      messenger.showSnackBar(
        SnackBar(content: Text(zh ? '日志导出失败，请检查存储空间后重试' : 'Export failed. Check storage and retry.')),
      );
  }
}
