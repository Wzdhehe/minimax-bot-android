// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:collection';

import 'dart:convert';
import 'dart:io';
import 'dart:ui' show FrameTiming, FramePhase;

import 'package:flutter/foundation.dart' show kReleaseMode, kProfileMode, compute;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../diagnostics/app_error_log.dart';
import '../diagnostics/diagnostics_channel.dart';
import 'bunny_performance.dart';
import 'bunny_frame_window.dart' show FrameRow, summarizeFrames;

final bunnyLog = BunnyLog();

String _renderReport(Map<String, Object?> data) {
  final perf = data['performance'] as Map<String, Object>;
  final rows = perf.remove('_rows') as List<FrameRow>?;
  if (rows != null) perf.addAll(summarizeFrames(rows, perf.remove('_start') as int));
  return const JsonEncoder.withIndent('  ').convert(data);
}

const _mode = kReleaseMode
    ? 'release'
    : kProfileMode
    ? 'profile'
    : 'debug';

// Store only known labels. Never retain bodies, identifiers or exception text.
class BunnyLog {
  static const _actions = {
    'diagnostics',
    'approvalFrame',
    'mainFailure',
    'tasks',
    'files',
    'plugins',
    'notes',
    'review',
    'notifications',
    'task/child/stop',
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
    'allowed',
    'queue_expired',
    'queue_cancelled',
    'bunny_empty_reply',
    'awaiting_approval',
    'awaiting_user',
    'blocked',
    'broker_invalid_response',
    'broker_request_invalid',
    'browser_busy',
    'browser_disabled',
    'browser_stopped',
    'browser_timeout',
    'browser_unavailable',
    'bunny_internal_error',
    'bunny_model_failed',
    'bunny_model_timeout',
    'bunny_settlement_unknown',
    'bunny_space_conflict',
    'bunny_space_invalid',
    'bunny_task_decision_invalid',
    'bunny_task_interrupted',
    'bunny_task_invalid',
    'bunny_task_request_closed',
    'bunny_task_request_expired',
    'bunny_task_request_mismatch',
    'cancelled',
    'closed',
    'code_failed',
    'conflicting_stream_event',
    'denied',
    'executed',
    'interrupted',
    'invalid_action',
    'invalid_approval',
    'invalid_browser_action',
    'invalid_endpoint',
    'invalid_provider',
    'invalid_request',
    'loading',
    'local_file_revoked',
    'local_file_unavailable',
    'manual',
    'missing_key',
    'network',
    'page_blocked',
    'page_changed_or_protected',
    'page_interrupted',
    'page_network',
    'page_timeout',
    'permission_denied',
    'permission_failed',
    'permission_outcome_not_recorded',
    'protected_page',
    'provider_network',
    'provider_overloaded',
    'provider_quota',
    'provider_rate_limit',
    'provider_rejected',
    'provider_request_failed',
    'provider_sensitive_response',
    'provider_timeout',
    'reply_limit',
    'retry',
    'search_unavailable',
    'stale_approval',
    'stale_ref',
    'started',
    'stream_event_limit',
    'stream_interrupted',
    'tool_loop_limit',
    'tool_not_allowed',
    'unexpected_action',
    'multiple_actions',
    'tool_failed',
    'invalid_field',
    'invalid_steps',
    'invalid_options',
    'page_dns',
    'page_address_blocked',
    'page_tls',
    'page_http',
    'page_connect',
    'page_unsupported',
    'page_rate_limited',
    'page_redirect',
    'user_control',
    'wait_timeout',
    'web_unavailable',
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
  static const _known = {
    'browser',
    'phone_flow',
    'run_code',
    'web_search',
    'web_fetch',
    'mmx',
    'task',
    'task_append',
    'subagents',
    'assignment_create',
    'assignment_send',
    'assignment_stop',
    'assignment_cancel',
    'bunny_task_space_create',
    'bunny_task_space_context_write',
    'bunny_task_space_update',
    'ask_user',
    'send_to_user',
    'discover_tools',
    'cron_create',
    'cron_update',
    'cron_read',
    'cron_delete',
    'self_reminder',
    'remember',
    'work_ledger',
    'read',
    'write',
    'edit',
    'grep',
    'glob',
    'deliver_file',
    'list_deliverables',
    'read_attachment',
    'python',
    'bash',
    'pip_install',
    'ubuntu_read',
    'ubuntu_write',
    'ubuntu_edit',
    'ubuntu_unzip',
    'ubuntu_export',
    'skill',
    'skill_run',
    'mcp_invoke',
    'tool_search',
    'android_calendar_list',
    'android_clock_read',
    'android_alarm_set',
    'android_location_get',
    'browser_flow',
  };
  static const _fields = {'steps','steps[].question','steps[].options','steps[].options[].label','steps[].options[].description',
    'content','content[]','end_turn','arguments','index','name','actions','id'};
  static const _reasons = {'expected_array','expected_boolean','invalid_text','limit','extra_field',
    'standalone_required','not_offered','invalid_json','expected_object','unknown_index','duplicate_index',
    'conflicting_call','unavailable'};
  static const _stages = {'validation', 'turn', 'executor', 'approval', 'tool', 'model'};
  static const _modes = {'default', 'auto', 'bypassPermissions'};
  static const _roles = {'assistant', 'task'};
  static const _phases = {'dns','address_blocked','http','connect','tls','redirect','loading', 'ready', 'timeout', 'network', 'blocked', 'interrupted', 'paused', 'failed'};
  final _requests = <String, Map<String, int>>{};
  final _faults = Queue<Map<String, Object>>();
  final _samples = Queue<Map<String, Object>>();
  final performance = BunnyPerformance();
  int? _entryStart;
  final _entry = <String, int>{};
  final _frames = <String, int>{};
  final _elapsed = Stopwatch()..start();
  int _nextSample = 0;
  void Function()? _cancelRead;
  String? _lastBrowser;
  String _lifecycle = 'unknown';
  int _watchers = 0;

  static int? _number(Object? n) => n is int && n >= 0 && n <= 9007199254740991 ? n : null;

  void watchFrames() {
    if (++_watchers == 1) {
      _entryStart = performance.clock();
      _entry.clear();
      WidgetsBinding.instance.addTimingsCallback(_timings);
      _lifecycle = WidgetsBinding.instance.lifecycleState?.name ?? 'unknown';
      sample();
    }
  }

  void unwatchFrames() {
    if (_watchers > 0 && --_watchers == 0) {
      WidgetsBinding.instance.removeTimingsCallback(_timings);
      performance.stop(disposing: true);
      _cancelRead?.call();
      _cancelRead = null;
    }
  }

  void _timings(List<FrameTiming> batch) {
    if (performance.collecting) performance.timing(batch);
    for (final frame in batch) {
      final ui = frame.buildDuration.inMicroseconds, raster = frame.rasterDuration.inMicroseconds;
      frameSample(ui, raster);
      final start = _entryStart;
      if (start == null) continue;
      final since = frame.timestampInMicroseconds(FramePhase.buildStart) - start;
      if (since > 5000000) {
        _entryStart = null;
      } else if (since >= 0) {
        _entry['count'] = (_entry['count'] ?? 0) + 1;
        if (ui > (_entry['maxBuildUs'] ?? 0)) _entry['maxBuildUs'] = ui;
        if (raster > (_entry['maxRasterUs'] ?? 0)) _entry['maxRasterUs'] = raster;
        final span = frame.totalSpan.inMicroseconds;
        if (span > (_entry['maxSpanUs'] ?? 0)) _entry['maxSpanUs'] = span;
      }
    }
  }

  // Counts of slow build/raster stages, not a claim about presented frames.
  void frameSample(int buildUs, int rasterUs) {
    _frames['count'] = (_frames['count'] ?? 0) + 1;
    if (buildUs > (_frames['maxBuildUs'] ?? 0)) _frames['maxBuildUs'] = buildUs;
    if (rasterUs > (_frames['maxRasterUs'] ?? 0)) _frames['maxRasterUs'] = rasterUs;
    for (final limit in const [8333, 16667, 33333]) {
      if (buildUs > limit || rasterUs > limit) {
        final key = 'over${limit}Us';
        _frames[key] = (_frames[key] ?? 0) + 1;
      }
    }
  }

  Future<void> sample({bool force = false}) async {
    if (_cancelRead != null || (!force && _elapsed.elapsedMilliseconds < _nextSample)) return;
    _nextSample = _elapsed.elapsedMilliseconds + 30000;
    final cancelled = Completer<Map<String, dynamic>?>();
    late final Timer timeout;
    void cancel() {
      timeout.cancel();
      if (!cancelled.isCompleted) cancelled.complete(null);
    }

    timeout = Timer(const Duration(seconds: 1), cancel);
    _cancelRead = cancel;
    final generation = performance.epoch, sampleAt = performance.clock();
    try {
      final row = <String, Object>{
        'atMs': DateTime.now().millisecondsSinceEpoch,
        'rssBytes': ProcessInfo.currentRss,
        'lifecycle': _safe(_lifecycle),
        'requests': _requests.values.fold<int>(0, (n, v) => n + (v['count'] ?? 0)),
        'frames': {..._frames},
      };
      try {
        final raw = await Future.any([
          const MethodChannel('dsh/diagnostics')
              .invokeMapMethod<String, dynamic>('bunnySample', force || performance.active),
          cancelled.future,
        ]);
        for (final key in [
          'uptimeMs',
          'cpuMs',
          'thermalStatus',
          'batteryPercent',
          'javaUsedBytes',
          'javaLimitBytes',
          'nativeAllocatedBytes',
          'javaThreadsEstimate',
          'systemAvailBytes',
          'processImportance',
          'visibleOtherUidPeers',
          'noticePolls',
        ]) {
          final n = _number(raw?[key]);
          if (n != null) row[key] = n;
        }
        final temp = raw?['batteryDeciC'];
        if (temp is int && temp >= -500 && temp <= 1200) row['batteryDeciC'] = temp;
        for (final key in [
          'charging',
          'powerSave',
          'systemLowMemory',
          'botForegroundService',
          'dshRuntimeWakeLockHeld',
          'nodeProcessObserved',
        ]) {
          if (raw?[key] is bool) row[key] = raw![key] as bool;
        }
      } catch (_) {}
      if (_cancelRead != cancel) return;
      if (_samples.length >= 32) _samples.removeFirst();
      _samples.add(row);
      performance.resource(generation, sampleAt, row);
    } catch (_) {
      // Diagnostics cannot break a task or block rendering.
    } finally {
      timeout.cancel();
      if (_cancelRead == cancel) _cancelRead = null;
    }
  }

  void request(String action, int ms, {bool failed = false}) {
    final values = _requests.putIfAbsent(_actions.contains(action) ? action : 'other', () => {});
    values['count'] = (values['count'] ?? 0) + 1;
    values['totalMs'] = (values['totalMs'] ?? 0) + ms;
    if (ms >= (values['maxMs'] ?? 0)) values['maxMs'] = ms;
    if (failed) values['exceptions'] = (values['exceptions'] ?? 0) + 1;
    if (_elapsed.elapsedMilliseconds >= _nextSample) sample();
  }

  void browser(Map? state) {
    final phase = state == null
        ? 'closed'
        : state['manual'] == true
        ? 'manual'
        : _phases.contains(state['phase'])
        ? state['phase'] as String
        : 'unknown';
    if (_lastBrowser != phase) record('browser', phase);
    _lastBrowser = phase;
  }

  void observeState(Map state) {
    observeContext(state['contextMetrics']);
    if (state['terminal'] != 'failed' || state['messages'] is! List) return;
    for (final message in (state['messages'] as List).reversed) {
      if (message is! Map || message['role'] != 'user') continue;
      if (message['failure'] != null) record('mainFailure', message['failure']);
      break;
    }
  }

  Map<String, Object?> _trace(Object? raw) {
    if (raw is! Map || raw['events'] is! List) return {'available': false};
    List<Map<String, Object>> rows(String key, int limit) {
      final list = raw[key];
      if (list is! List) return [];
      return [
        for (final row in list.take(limit).whereType<Map>())
          {
            for (final k in const [
              'seq',
              'atMs',
              'turn',
              'turnId',
              'step',
              'approval',
              'queueMs',
              'ms',
              'retries',
              'firstEventMs',
              'cpuMs',
              'uptimeMs',
              'rssBytes',
            ])
              if (_number(row[k]) != null) k: row[k] as int,
            if (_fields.contains(row['field'])) 'field': row['field'] as String,
            if (_reasons.contains(row['reason'])) 'reason': row['reason'] as String,
            if (_roles.contains(row['role'])) 'role': row['role'] as String,
            if (_stages.contains(row['stage'])) 'stage': row['stage'] as String,
            if (_modes.contains(row['mode'])) 'mode': row['mode'] as String,
            if (row['tool'] != null) 'tool': _known.contains(row['tool']) ? row['tool'] as String : 'other',
            for (final k in ['code', 'status'])
              if (row[k] != null) k: _safe(row[k]),
          },
      ];
    }

    return {
      'available': true,
      'events': rows('events', 96),
      'failures': rows('failures', 24),
      'samples': rows('samples', 32),
    };
  }

  final _events = Queue<Map<String, Object>>();
  String _safe(Object? code) => code is String && _codes.contains(code) ? code : 'unknown';

  void record(String action, Object? code, {int? ms, int? http, int? approval}) {
    final name = _actions.contains(action) ? action : 'other';
    final result = _safe(code);
    if (name == 'lifecycle') _lifecycle = result;
    final last = _events.lastOrNull;
    final at = DateTime.now().toUtc().toIso8601String();
    if (last != null && last['action'] == name && last['result'] == result && last['http'] == http && last['approval'] == approval) {
      last['count'] = (last['count'] as int) + 1;
      last['lastAt'] = at;
      if (ms != null) last['ms'] = ms;
      return;
    }
    if (_events.length >= 200) _events.removeFirst();
    final event = <String, Object>{
      'at': at,
      'action': name,
      'result': result,
      'count': 1,
      if (ms != null) 'ms': ms,
      if (http != null) 'http': http,
      if (approval != null) 'approval': approval,
    };
    _events.add(event);
    if (http != null ||
        name == 'mainFailure' ||
        const {'failed', 'timeout', 'network', 'offline', 'invalid_response', 'platform'}.contains(result)) {
      if (_faults.length >= 32) _faults.removeFirst();
      _faults.add(event);
    }
  }

  final _tools = <String, Map<String, Object>>{};
  void observeTools(Object? events) {
    if (events is! List) return;
    for (final event in events) {
      if (event is! Map || event['type'] != 'tool.finished') continue;
      final payload = event['payload'];
      final at = event['createdAtMs'];
      if (payload is! Map || at is! int) continue;
      final name = _known.contains(payload['name']) ? payload['name'] as String : 'other';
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
      'input',
      'output',
      'cacheRead',
      'cacheCreation',
      'uncached',
      'estimatedTools',
      'estimatedSystem',
      'estimatedHistory',
      'estimatedDynamic',
      'elapsedMs',
      'firstTokenMs',
      'messageIndex',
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

  // Export only. The channel is not part of the activity-driven sample.
  Future<Map<String, Object>> _storage() async {
    const unavailable = <String, Object>{'complete': false};
    try {
      final raw = await const MethodChannel('dsh/diagnostics')
          .invokeMethod<Object?>('bunnyStorage')
          .timeout(const Duration(seconds: 2));
      if (raw is! Map || raw['groups'] is! Map || raw['total'] is! Map) return unavailable;
      Map<String, int> counters(Map data, List<String> keys) => {
        for (final key in keys)
          if (data[key] is int && data[key] >= 0) key: data[key] as int,
      };
      const sizes = ['files', 'directories', 'logicalBytes', 'allocatedBytes', 'largestFileAllocatedBytes'];
      const categories = [
        'webView',
        'cache',
        'codeCache',
        'ubuntuKernel',
        'ubuntuRoot',
        'ubuntuStaging',
        'ubuntuOtherCache',
        'ubuntuJobs',
        'ubuntuTransfer',
        'ubuntuOther',
        'backups',
        'wal',
        'sqliteAux',
        'databases',
        'workspace',
        'botState',
        'mmx',
        'logs',
        'legacyStaging',
        'legacyRuntime',
        'legacyModules',
        'preferences',
        'flutter',
        'otherPrivate',
        'other',
      ];
      final groups = raw['groups'] as Map;
      return {
        'complete': raw['complete'] == true,
        ...counters(raw, ['baseApkBytes', 'visited', 'elapsedMs', 'errors', 'skipped', 'duplicates']),
        if (raw['androidUid'] is Map)
          'androidUid': counters(raw['androidUid'] as Map, ['appBytes', 'dataBytesIncludingCache', 'cacheBytes']),
        'total': counters(raw['total'] as Map, sizes),
        'groups': {
          for (final key in categories)
            if (groups[key] is Map) key: counters(groups[key] as Map, sizes),
        },
      };
    } catch (_) {
      return unavailable;
    }
  }

  Future<String> report({Future<Object?> Function()? runtimeTrace}) async {
    Object? raw;
    if (runtimeTrace != null) {
      try {
        raw = await runtimeTrace().timeout(const Duration(seconds: 2));
      } catch (_) {}
    }
    await sample(force: true);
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
    final storage = await _storage();
    await performance.settled;
    final perf = performance.snapshot();
    perf['first5sAfterAttach'] = {..._entry};
    perf['build'] = {
      'mode': _mode,
      'dart': Platform.version.split(' ').first,
      'flutter': const String.fromEnvironment('FLUTTER_VERSION', defaultValue: 'UNKNOWN'),
      for (final key in ['android', 'model', 'sdkInt']) key: facts.device[key] ?? 'UNKNOWN',
    };
    final data = <String, Object?>{
      'performance': perf,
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
      'diagnosticsRevision': 2,
      'flutterMode': kReleaseMode
          ? 'release'
          : kProfileMode
          ? 'profile'
          : 'debug',
      'runtimeTrace': _trace(raw),
      'recentFailures': _faults.toList(),
      'requests': _requests,
      'uiProcessSamples': _samples.toList(),
      'frameStages': _frames,
      'storage': storage,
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
    };
    // Widget test fake clocks cannot progress spawned isolates.
    if (Platform.environment.containsKey('FLUTTER_TEST')) return _renderReport(data);
    return compute(_renderReport, data, debugLabel: 'bunny.diagnostics');
  }
}

Future<void> exportBunnyLog(
  BuildContext context, {
  Future<Object?> Function()? runtimeTrace,
  Future<Uri?> Function(String, Uint8List)? saveFile,
}) async {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  final title = zh ? '导出诊断日志' : 'Export diagnostics';
  final messenger = ScaffoldMessenger.of(context);
  try {
    final text = await bunnyLog.report(runtimeTrace: runtimeTrace);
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
                  zh ? '包含近期请求、审批和工具状态、脱敏错误码、设备型号、分类存储统计及性能采样。无聊天正文、附件或密钥。请核对后选择保存位置。' : 'Recent requests, approval and tool status, sanitized error codes, device model, storage totals and performance samples. No chat text, attachments or keys. Review before saving.',
                ),
                const Divider(),
                if (text.length <= 16000)
                  SelectableText(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 12))
                else
                  SizedBox(
                    height: MediaQuery.sizeOf(ctx).height * .36,
                    child: ListView.builder(
                      primary: false,
                      itemCount: (text.length + 4095) ~/ 4096,
                      itemBuilder: (_, i) {
                        int edge(int index) {
                          if (index >= text.length) return text.length;
                          final unit = text.codeUnitAt(index);
                          return unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index;
                        }

                        return SelectableText(
                          text.substring(edge(i * 4096), edge((i + 1) * 4096)),
                          style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                        );
                      },
                    ),
                  ),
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
    final bytes = Platform.environment.containsKey('FLUTTER_TEST')
        ? utf8.encode(text)
        : await compute(utf8.encode, text);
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
