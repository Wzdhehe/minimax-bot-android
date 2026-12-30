// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show mapEquals;
import 'package:flutter/material.dart';

import 'bunny_v16_sequence.dart';
import 'bunny_model_sheet.dart' show bunnyModelName;

typedef BunnyTaskCall = Future<Map<String, dynamic>> Function(String action, [Map<String, dynamic>? body]);

/// Material 3 expanded window width: tablets pin the task sidebar beside the
/// chat, smaller windows keep it behind the top-left menu button.
const double bunnyTaskSidebarBreakpoint = 840;
const double bunnyTaskSidebarWidth = 300;

final RegExp _taskIdPattern = RegExp(r'^[A-Za-z0-9_-]{1,128}$');

/// Raised when the preview rejects a task query with a stable bunny_task_* code.
class BunnyTaskException implements Exception {
  const BunnyTaskException(this.code);
  final String code;

  @override
  String toString() => 'BunnyTaskException($code)';
}

bool _validTaskId(Object? value) => value is String && _taskIdPattern.hasMatch(value);

Map<String, dynamic>? _asMap(Object? value) {
  if (value is Map<String, dynamic>) return value;
  if (value is Map) {
    final result = <String, dynamic>{};
    value.forEach((key, item) => result['$key'] = item);
    return result;
  }
  return null;
}

String _string(Object? value) => value is String ? value : '';
String? _nonEmpty(Object? value) {
  if (value is String && value.trim().isNotEmpty) return value;
  return null;
}

int _positiveInt(Object? value) => value is int && value > 0 ? value : 0;
int _nonNegativeInt(Object? value) => value is int && value >= 0 ? value : 0;

class BunnyTaskAskOption {
  const BunnyTaskAskOption({required this.label, this.description});
  final String label;
  final String? description;
}

class BunnyTaskAskStep {
  const BunnyTaskAskStep({required this.question, required this.multiple, required this.options});
  final String question;
  final bool multiple;
  final List<BunnyTaskAskOption> options;
}

class BunnyTaskRequest {
  const BunnyTaskRequest({
    required this.sessionId,
    required this.requestId,
    required this.kind,
    required this.status,
    this.question,
    this.steps = const [],
    this.version,
    this.permissionAction,
    this.permissionRisk,
    this.permissionTargetVersion,
    this.permissionExpiresAtMs = 0,
    this.createdAtMs = 0,
    this.resolvedAtMs = 0,
    this.expiresAtMs = 0,
    this.answer,
    this.decision,
    this.outcome,
  });

  factory BunnyTaskRequest.fromMap(Map<String, dynamic> map, {String? sessionId, String? fallbackRequestId}) {
    final steps = <BunnyTaskAskStep>[];
    final rawSteps = map['steps'];
    if (rawSteps is List) {
      for (final rawStep in rawSteps) {
        final step = _asMap(rawStep);
        if (step == null) continue;
        final question = _string(step['question']).trim();
        if (question.isEmpty) continue;
        final options = <BunnyTaskAskOption>[];
        final rawOptions = step['options'];
        if (rawOptions is List) {
          for (final rawOption in rawOptions) {
            final option = _asMap(rawOption);
            if (option == null) continue;
            final label = _string(option['label']).trim();
            if (label.isEmpty) continue;
            final description = _nonEmpty(option['description'])?.trim();
            options.add(BunnyTaskAskOption(label: label, description: description));
          }
        }
        steps.add(BunnyTaskAskStep(question: question, multiple: step['multiple'] == true, options: options));
      }
    }
    final permission = _asMap(map['permission']);
    final rawKind = _string(map['kind']);
    final kind = rawKind == 'permission' || (rawKind.isEmpty && permission != null) ? 'permission' : 'ask';
    final permissionRequestId = _nonEmpty(permission?['requestId']);
    final requestId = _nonEmpty(map['requestId']) ?? permissionRequestId ?? fallbackRequestId ?? '';
    final permissionExpiresAt = _positiveInt(permission?['expiresAt']);
    final expiresAtMs = _positiveInt(map['expiresAtMs']) > 0 ? _positiveInt(map['expiresAtMs']) : permissionExpiresAt;
    return BunnyTaskRequest(
      sessionId: _nonEmpty(sessionId) ?? _string(map['sessionId']),
      requestId: requestId,
      kind: kind,
      status: _nonEmpty(map['status']) ?? 'pending',
      question: _nonEmpty(map['question']) ?? (steps.isEmpty ? null : steps.first.question),
      steps: steps,
      version: map['version'] is int ? map['version'] as int : null,
      permissionAction: _nonEmpty(permission?['action']),
      permissionTargetVersion: _nonEmpty(permission?['deviceVersion']),
      permissionRisk: _nonEmpty(permission?['risk']),
      permissionExpiresAtMs: permissionExpiresAt,
      createdAtMs: _positiveInt(map['createdAtMs']),
      resolvedAtMs: _positiveInt(map['resolvedAtMs']),
      expiresAtMs: expiresAtMs,
      answer: _nonEmpty(map['answer']),
      decision: _nonEmpty(map['decision']),
      outcome: _nonEmpty(map['outcome']),
    );
  }

  final String sessionId;
  final String requestId;
  final String kind;
  final String status;
  final String? question;
  final List<BunnyTaskAskStep> steps;
  final int? version;
  final String? permissionAction;
  final String? permissionRisk;
  final String? permissionTargetVersion;
  final int permissionExpiresAtMs;
  final int createdAtMs;
  final int resolvedAtMs;
  final int expiresAtMs;
  final String? answer;
  final String? decision;
  final String? outcome;
}

typedef BunnyTodo = ({String content, String status, String? priority});

List<BunnyTodo> _taskTodos(Object? raw) {
  if (raw is! List) return const [];
  final rows = <BunnyTodo>[];
  for (final row in raw.whereType<Map>()) {
    final content = _nonEmpty(row['content']);
    final status = row['status'];
    if (content == null || status is! String ||
        !const {'pending','in_progress','completed','cancelled'}.contains(status)) {
      continue;
    }
    rows.add((content: content, status: status, priority: _nonEmpty(row['priority'])));
  }
  return List.unmodifiable(rows);
}

class BunnyTaskModel {
  const BunnyTaskModel({
    required this.sessionId,
    required this.title,
    required this.state,
    this.error,
    this.turnId,
    this.review,
    this.children = const [],
    this.requestId,
    this.createdAtMs = 0,
    this.updatedAtMs = 0,
    this.spaceId,
    this.spaceName,
    this.worklineId,
    this.modelLabel,
    this.modelError,
    this.files = const [],
    this.todos = const [],
    this.todoTotal = 0,
    this.todoCompleted = 0,
    this.todoCurrent,
    this.originMessageId,
    this.latestSeq = 0,
    this.goal,
    this.userWords,
    this.doneWhen = const [],
    this.interruptVersion,
    this.queuedMessages = const [],
    this.queuedHeld = const [],
    this.queuedFiles = const [],
    this.assignedAtMs = 0,
    this.scheduledAtMs = 0,
    this.completionState,
    this.completionReason,
    this.pendingRequest,
  });

  factory BunnyTaskModel.fromMap(Map<String, dynamic> map) {
    final sessionId = map['sessionId'];
    if (!_validTaskId(sessionId)) throw const FormatException('invalid task');
    final space = _asMap(map['space']);
    final model = _asMap(map['model']);
    final completion = _asMap(map['completion']);
    final effective = _nonEmpty(model?['effectiveModel']) ?? _nonEmpty(model?['modelId']);
    final provider = _nonEmpty(model?['providerId']);
    final effort = _nonEmpty(model?['effort']);
    String? modelLabel;
    if (effective != null) {
      modelLabel = bunnyModelName({'providerId': provider, 'modelId': effective});
      if (effort != null) modelLabel = '$modelLabel · $effort';
      if (provider != null) modelLabel = '$modelLabel ($provider)';
    }
    final doneWhen = <String>[];
    final rawDone = map['doneWhen'];
    if (rawDone is List) {
      for (final item in rawDone) {
        if (item is String && item.trim().isNotEmpty) doneWhen.add(item.trim());
      }
    }
    final rawPending = _asMap(map['pendingRequest']);
    final pending = rawPending == null
        ? null
        : BunnyTaskRequest.fromMap(rawPending, sessionId: sessionId as String, fallbackRequestId: _nonEmpty(map['requestId']));
    final todos = _taskTodos(map['todos']);
    final total = todos.isEmpty ? _positiveInt(map['todoTotal']) : todos.length;
    return BunnyTaskModel(
      files: [
        if (map['files'] is List)
          for (final file in (map['files'] as List).whereType<Map>())
            if (_nonEmpty(file['id']) != null && _nonEmpty(file['name']) != null)
              (id: file['id'] as String, name: file['name'] as String),
      ],
      todos: todos,
      todoTotal: total,
      todoCompleted: todos.isEmpty
          ? _positiveInt(map['todoCompleted']).clamp(0, total)
          : todos.where((item) => item.status == 'completed').length,
      todoCurrent: todos.isEmpty ? _nonEmpty(map['todoCurrent'])
          : todos.where((item) => item.status == 'in_progress').firstOrNull?.content,
      originMessageId: _nonEmpty(map['originMessageId']),
      sessionId: sessionId as String,
      title: _string(map['title']),
      state: _nonEmpty(map['state']) ?? 'queued',
      error: _nonEmpty(map['error']),
      turnId: _nonEmpty(map['turnId']),
      review: _asMap(map['review']),
      children: (map['children'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList(),
      requestId: _nonEmpty(map['requestId']),
      createdAtMs: _positiveInt(map['createdAtMs']),
      updatedAtMs: _positiveInt(map['updatedAtMs']),
      spaceId: _nonEmpty(space?['id']),
      spaceName: _nonEmpty(space?['name']) ?? _nonEmpty(space?['id']),
      worklineId: _nonEmpty(map['worklineId']),
      modelLabel: modelLabel,
      modelError: _nonEmpty(map['modelError']),
      latestSeq: _nonNegativeInt(map['latestSeq']),
      goal: _nonEmpty(map['goal']),
      userWords: _nonEmpty(map['userWords']),
      doneWhen: doneWhen,
      interruptVersion: _nonEmpty(map['interruptVersion']),
      queuedHeld: (map['queuedHeld'] as List? ?? const []).take(32).map((v) => v == true).toList(),
      queuedFiles: (map['queuedFiles'] as List? ?? const []).whereType<String>().take(32).toList(),
      queuedMessages: (map['queuedMessages'] as List? ?? const []).whereType<String>().take(32).toList(),
      assignedAtMs: _positiveInt(map['assignedAtMs']),
      scheduledAtMs: _positiveInt(map['scheduledAtMs']),
      completionState: _nonEmpty(completion?['state']),
      completionReason: _nonEmpty(completion?['reason']),
      pendingRequest: pending,
    );
  }

  final String sessionId;
  final String title;
  final String state;
  final String? error;
  final String? turnId;
  final Map<String, dynamic>? review;
  final List<Map<String, dynamic>> children;
  final String? requestId;
  final int createdAtMs;
  final int updatedAtMs;
  final String? spaceId;
  final String? spaceName;
  final String? worklineId;
  final String? modelLabel;
  final String? modelError;
  final List<({String id, String name})> files;
  final List<BunnyTodo> todos;
  final int todoCompleted, todoTotal;
  final String? todoCurrent, originMessageId;
  final int latestSeq;
  final String? goal;
  final String? userWords;
  final List<String> doneWhen;
  final String? interruptVersion;
  final List<String> queuedMessages;
  final List<bool> queuedHeld;
  final List<String> queuedFiles;
  final int assignedAtMs;
  final int scheduledAtMs;
  final String? completionState;
  final String? completionReason;
  final BunnyTaskRequest? pendingRequest;

  String displayTitle(bool zh) {
    final trimmed = [title, userWords, goal].whereType<String>().map((v) => v.trim()).where((v)=>v.isNotEmpty).firstOrNull ?? '';
    if (trimmed.isNotEmpty) return trimmed;
    return zh ? '未命名任务' : 'Untitled task';
  }
}

class BunnyTaskReportArtifact {
  const BunnyTaskReportArtifact({required this.name, required this.folder, this.size});

  final String name;
  final String folder;
  final int? size;
}

class BunnyTaskReportMeta {
  const BunnyTaskReportMeta({
    required this.reportKey,
    required this.taskId,
    required this.title,
    required this.state,
    this.error,
    this.artifactCount = 0,
    this.artifacts = const [],
    this.finalReply = '',
    this.createdAtMs = 0,
  });

  final String reportKey;
  final String taskId;
  final String title;
  final String state;
  final String? error;
  final int artifactCount;
  final List<BunnyTaskReportArtifact> artifacts;
  final String finalReply;
  final int createdAtMs;

  String displayTitle(bool zh) {
    final trimmed = title.trim();
    if (trimmed.isNotEmpty) return trimmed;
    return zh ? '未命名任务' : 'Untitled task';
  }
}

BunnyTaskReportMeta? bunnyTaskReportFromMap(Object? raw) {
  final map = _asMap(raw);
  if (map == null) return null;
  final taskId = map['taskId'];
  if (!_validTaskId(taskId)) return null;
  final state = _nonEmpty(map['state']);
  if (state == null) return null;
  final reportKey = _nonEmpty(map['reportKey']) ?? 'report:$taskId';
  final rawArtifacts = map['artifacts'];
  final artifacts = <BunnyTaskReportArtifact>[];
  if (rawArtifacts is List) {
    for (final item in rawArtifacts) {
      if (artifacts.length >= 10) break;
      final entry = _asMap(item);
      if (entry == null) continue;
      final name = _string(entry['name']).trim();
      if (name.isEmpty) continue;
      final folder = _string(entry['folder']).trim();
      final size = entry['size'];
      artifacts.add(BunnyTaskReportArtifact(
        name: name,
        folder: folder,
        size: size is int && size >= 0 ? size : null,
      ));
    }
  }
  final count = map['artifactCount'];
  return BunnyTaskReportMeta(
    reportKey: reportKey,
    taskId: taskId as String,
    title: _string(map['title']).trim(),
    state: state,
    error: _nonEmpty(map['error']),
    artifactCount: count is int && count >= 0 ? count : artifacts.length,
    artifacts: List.unmodifiable(artifacts),
    finalReply: _string(map['finalReply']).trim(),
    createdAtMs: _positiveInt(map['createdAtMs']),
  );
}

class BunnyTaskInboxEntry {
  const BunnyTaskInboxEntry({required this.task, required this.request});

  final BunnyTaskModel task;
  final BunnyTaskRequest request;
}

class BunnyTaskReportStats {
  const BunnyTaskReportStats({this.total = 0, this.latestAtMs = 0, this.replies = 0});

  final int total;
  final int replies;
  final int latestAtMs;
}

class BunnyTaskInbox {
  const BunnyTaskInbox({this.requests = const [], this.reports = const BunnyTaskReportStats()});

  final List<BunnyTaskInboxEntry> requests;
  final BunnyTaskReportStats reports;
}

BunnyTaskInbox bunnyParseTaskInbox(Map<String, dynamic> response) {
  final rawRequests = response['requests'];
  if (rawRequests is! List) throw const FormatException('requests');
  final entries = <BunnyTaskInboxEntry>[];
  for (final raw in rawRequests) {
    final entry = _asMap(raw);
    if (entry == null) continue;
    final taskMap = _asMap(entry['task']);
    final requestMap = _asMap(entry['request']);
    if (taskMap == null || requestMap == null) continue;
    final sessionId = taskMap['sessionId'];
    if (!_validTaskId(sessionId)) continue;
    final requestId = _nonEmpty(requestMap['requestId']);
    if (requestId == null) continue;
    try {
      final task = BunnyTaskModel.fromMap(taskMap);
      final request = BunnyTaskRequest.fromMap(requestMap, sessionId: task.sessionId, fallbackRequestId: requestId);
      if (request.requestId.isEmpty) continue;
      entries.add(BunnyTaskInboxEntry(task: task, request: request));
    } catch (_) {
      continue;
    }
  }
  final reports = _asMap(response['reports']);
  return BunnyTaskInbox(
    requests: List.unmodifiable(entries),
    reports: BunnyTaskReportStats(
      total: _nonNegativeInt(reports?['total']),
      replies: _nonNegativeInt(reports?['replies']),
      latestAtMs: _positiveInt(reports?['latestAtMs']),
    ),
  );
}

const String _taskLinkPrefix = '#bunny/task/';

/// Parses the official in-device task link target (`#bunny/task/<id>`) and
/// http(s) URLs carrying the same fragment. Anything else is never a task link.
String? bunnyTaskLinkTarget(String url) {
  final trimmed = url.trim();
  if (trimmed.isEmpty) return null;
  var candidate = trimmed;
  if (!candidate.startsWith(_taskLinkPrefix)) {
    const alternate = 'bunny://task/';
    if (candidate.startsWith(alternate)) {
      candidate = _taskLinkPrefix + candidate.substring(alternate.length);
    } else {
      final index = candidate.indexOf(_taskLinkPrefix);
      if (index <= 0) return null;
      final scheme = candidate.substring(0, index).toLowerCase();
      if (!scheme.startsWith('http://') && !scheme.startsWith('https://')) return null;
      candidate = candidate.substring(index);
    }
  }
  final id = candidate.substring(_taskLinkPrefix.length);
  return _taskIdPattern.hasMatch(id) ? id : null;
}

class BunnyTaskArtifact {
  const BunnyTaskArtifact({
    required this.artifactId,
    required this.name,
    required this.folder,
    this.size,
    required this.created,
    required this.seq,
    required this.createdAtMs,
  });

  final String artifactId;
  final String name;
  final String folder;
  final int? size;
  final bool created;
  final int seq;
  final int createdAtMs;
}

class BunnyTaskToolCall {
  const BunnyTaskToolCall({
    required this.toolCallId,
    required this.name,
    required this.sequence,
    required this.seq,
    required this.createdAtMs,
    this.finishedAtMs,
    this.status = 'running',
    this.durationMs,
    this.description,
    this.args,
    this.result,
    this.error,
    this.replayed = false,
    this.truncated = false,
    this.permissionRequestId,
    this.artifacts = const [],
  });

  final String toolCallId;
  final String name;
  final int sequence;
  final int seq;
  final int createdAtMs;
  final int? finishedAtMs;
  final String status;
  final int? durationMs;
  final String? description;
  final Object? args;
  final Object? result;
  final Object? error;
  final bool replayed;
  final bool truncated;
  final String? permissionRequestId;
  final List<BunnyTaskArtifact> artifacts;
}

class BunnyTaskStage {
  const BunnyTaskStage({
    required this.roundId,
    required this.seq,
    required this.createdAtMs,
    required this.startedAtMs,
    this.finishedAtMs,
    this.durationMs,
    this.kind,
    this.dispatch = false,
    this.status = 'running',
    this.state,
    this.error,
    this.outcome,
    this.requestId,
  });

  final String? roundId;
  final int seq;
  final int createdAtMs;
  final int startedAtMs;
  final int? finishedAtMs;
  final int? durationMs;
  final String? kind;
  final bool dispatch;
  final String status;
  final String? state;
  final String? error;
  final String? outcome;
  final String? requestId;
}

class BunnyTaskTerminal {
  const BunnyTaskTerminal({required this.state, this.error, this.reason, this.outcome, this.recovered = false});
  final String state;
  final String? error;
  final String? reason;
  final String? outcome;
  final bool recovered;
}

class BunnyTaskThinking {
  const BunnyTaskThinking({required this.text, this.truncated = false});
  final String text;
  final bool truncated;
}

enum BunnyTaskItemKind { message, thinking, tool, request, artifact, stage, terminal }

class BunnyTaskTimelineItem {
  const BunnyTaskTimelineItem({
    required this.kind,
    required this.id,
    required this.seq,
    required this.createdAtMs,
    this.role,
    this.text,
    this.messageExtras = const {},
    this.thinking,
    this.tool,
    this.request,
    this.artifact,
    this.stage,
    this.terminal,
  });

  final BunnyTaskItemKind kind;
  final String id;
  final int seq;
  final int createdAtMs;
  final String? role;
  final String? text;
  final Map<String, dynamic> messageExtras;
  final BunnyTaskThinking? thinking;
  final BunnyTaskToolCall? tool;
  final BunnyTaskRequest? request;
  final BunnyTaskArtifact? artifact;
  final BunnyTaskStage? stage;
  final BunnyTaskTerminal? terminal;
}

enum BunnyTaskGroup { waiting, active, ended, archived }

BunnyTaskGroup bunnyTaskGroupOf(BunnyTaskModel task) => switch (task.state) {
  'waiting_approval' || 'waiting_answer' => BunnyTaskGroup.waiting,
  'queued' || 'running' => BunnyTaskGroup.active,
  'archived' => BunnyTaskGroup.archived,
  _ => BunnyTaskGroup.ended,
};

String bunnyTaskGroupLabel(BunnyTaskGroup group, bool zh) => switch (group) {
  BunnyTaskGroup.waiting => zh ? '等你处理' : 'Needs you',
  BunnyTaskGroup.active => zh ? '活跃任务' : 'Active',
  BunnyTaskGroup.ended => zh ? '最近结束' : 'Recently finished',
  BunnyTaskGroup.archived => zh ? '已归档' : 'Archived',
};

String bunnyTaskStateLabel(String state, bool zh) => switch (state) {
  'waiting_approval' => zh ? '等待授权' : 'Waiting for approval',
  'waiting_answer' => zh ? '等你回答' : 'Waiting for answer',
  'queued' => zh ? '排队中' : 'Queued',
  'running' => zh ? '进行中' : 'Running',
  'completed' => zh ? '已完成' : 'Completed',
  'failed' => zh ? '失败' : 'Failed',
  'review_failed' => zh ? '复核失败' : 'Review failed',
  'stopped' => zh ? '已停止' : 'Stopped',
  'cancelled' || 'canceled' => zh ? '已取消' : 'Cancelled',
  'archived' => zh ? '已归档' : 'Archived',
  _ => zh ? '已结束' : 'Finished',
};

IconData bunnyTaskStateIcon(String state) => switch (state) {
  'waiting_approval' => Icons.shield_outlined,
  'waiting_answer' => Icons.help_outline_rounded,
  'queued' => Icons.schedule_rounded,
  'running' => Icons.radio_button_checked_rounded,
  'completed' => Icons.check_circle_outline_rounded,
  'failed' => Icons.error_outline_rounded,
  'review_failed' => Icons.fact_check_outlined,
  'stopped' => Icons.stop_circle_outlined,
  'cancelled' || 'canceled' => Icons.cancel_outlined,
  _ => Icons.circle_outlined,
};

Color bunnyTaskStateColor(BuildContext context, String state) {
  final theme = Theme.of(context);
  final colors = theme.colorScheme;
  final dark = theme.brightness == Brightness.dark;
  return switch (state) {
    'waiting_approval' || 'waiting_answer' => colors.tertiary,
    'queued' || 'running' => colors.primary,
    'completed' => dark ? const Color(0xFF4ADE80) : const Color(0xFF15803D),
    'failed' || 'review_failed' => colors.error,
    _ => colors.onSurfaceVariant,
  };
}

String bunnyTaskRunErrorText(String code, bool zh) => switch (code) {
  'permission_expired' => zh ? '审批已过期，需要重新申请' : 'Approval expired; request it again',
  'bunny_task_request_unavailable' => zh ? '等待中的请求不可用' : 'The pending request is unavailable',
  'bunny_task_interrupted' => zh ? '任务被中断' : 'The task was interrupted',
  'bunny_task_unavailable' => zh ? '任务服务暂不可用' : 'The task service is unavailable',
  'bunny_task_invalid' => zh ? '任务无效' : 'The task request is invalid',
  'provider_rate_limit' => zh ? '模型限流，请稍后继续' : 'Rate limited. Continue later',
  'provider_quota' => zh ? '额度不足，请检查套餐或切换模型' : 'Check quota or switch models',
  'provider_network' || 'broker_stream_failed' => zh ? '网络中断，请先核对任务记录' : 'Connection lost. Check task history',
  'provider_timeout' || 'bunny_model_timeout' => zh ? '模型响应超时，请先核对结果' : 'Model timed out. Check results',
  'provider_overloaded' || 'provider_rejected' || 'bunny_model_unavailable' =>
    zh ? '模型暂不可用，请检查模型设置' : 'Check model settings',
  'tool_failed' => zh ? '工具执行失败，请核对已有结果' : 'Tool failed. Check results',
  'bunny_task_failed' => zh ? '任务执行失败' : 'The task failed',
  'context_window_too_small' => zh ? '上下文窗口不足，无法继续' : 'The context window is too small to continue',
  _ => zh ? '任务执行失败' : 'The task failed',
};

String bunnyTaskErrorText(Object error, bool zh) {
  final code = error is BunnyTaskException ? error.code : '';
  return switch (code) {
    'bunny_task_not_found' => zh ? '任务不存在或已被移除' : 'Task not found or removed',
    'bunny_task_invalid' => zh ? '任务请求无效' : 'Invalid task request',
    'bunny_task_unavailable' => zh ? '暂时无法读取任务，请稍后重试' : 'Tasks are unavailable; try again',
    'bunny_task_request_expired' || 'permission_expired' => zh
        ? '请求已过期，请刷新任务后重试'
        : 'The request expired; refresh the task and try again',
    'bunny_task_request_closed' || 'bunny_task_request_mismatch' => zh
        ? '任务状态已变化，请刷新后重试'
        : 'The task state changed; refresh and try again',
    'bunny_task_request_unavailable' => zh ? '等待中的请求不可用' : 'The pending request is unavailable',
    'bunny_task_cancelled' => zh ? '任务已取消' : 'The task was cancelled',
    'bunny_task_busy' => zh ? '任务正忙，请稍后重试' : 'The task is busy; try again shortly',
    'bunny_task_decision_invalid' => zh ? '审批选项无效' : 'Invalid approval choice',
    'bunny_task_closed' => zh ? '任务服务已关闭' : 'The task service is closed',
    'context_window_too_small' => zh
        ? '模型上下文窗口不足，请精简内容或切换更大窗口的模型'
        : 'The model window is too small; shorten the chat or choose a larger model',
    _ => code.isEmpty
        ? (zh ? '无法加载任务，请检查连接后重试' : 'Could not load tasks; check the connection and retry')
        : (zh ? '任务操作未完成，请重试' : 'Task action could not be completed; try again'),
  };
}

String bunnyTaskRelativeTime(int ms, int nowMs, bool zh) {
  if (ms <= 0 || nowMs <= 0) return '';
  final delta = nowMs - ms;
  if (delta < -300000) return '';
  if (delta < 60000) return zh ? '刚刚' : 'Just now';
  if (delta < 3600000) {
    final minutes = delta ~/ 60000;
    return zh ? '$minutes 分钟前' : '$minutes min ago';
  }
  if (delta < 86400000) {
    final hours = delta ~/ 3600000;
    return zh ? '$hours 小时前' : '$hours h ago';
  }
  if (delta < 172800000) return zh ? '昨天' : 'Yesterday';
  final then = DateTime.fromMillisecondsSinceEpoch(ms);
  final now = DateTime.fromMillisecondsSinceEpoch(nowMs);
  if (then.year == now.year) {
    return zh ? '${then.month}月${then.day}日' : '${then.month}/${then.day}';
  }
  return zh ? '${then.year}年${then.month}月${then.day}日' : '${then.year}/${then.month}/${then.day}';
}

String bunnyTaskDurationLabel(int? ms, bool zh) {
  if (ms == null || ms < 0) return '';
  if (ms < 1000) return zh ? '$ms 毫秒' : '$ms ms';
  if (ms < 60000) {
    final seconds = (ms / 1000).toStringAsFixed(1);
    return zh ? '$seconds 秒' : '$seconds s';
  }
  final total = (ms / 1000).round();
  final minutes = total ~/ 60;
  final seconds = total % 60;
  if (minutes >= 60) {
    final hours = minutes ~/ 60;
    final rest = minutes % 60;
    return zh ? '$hours 小时 $rest 分 $seconds 秒' : '${hours}h ${rest}m ${seconds}s';
  }
  return zh ? '$minutes 分 $seconds 秒' : '${minutes}m ${seconds}s';
}

String bunnyTaskSizeLabel(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KiB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MiB';
}

String bunnyTaskRequestStatusLabel(BunnyTaskRequest request, bool zh) => switch (request.status) {
  'pending' => request.kind == 'permission'
      ? (zh ? '等待授权' : 'Waiting for approval')
      : (zh ? '等你回答' : 'Waiting for answer'),
  'answered' => request.kind == 'permission'
      ? (request.decision == 'deny' ? (zh ? '已拒绝' : 'Denied') : (zh ? '已允许' : 'Allowed'))
      : (zh ? '已回答' : 'Answered'),
  'skipped' when request.kind == 'ask' => zh ? '已过期' : 'Expired',
  'skipped' => zh ? '已跳过' : 'Skipped',
  'expired' => zh ? '已过期' : 'Expired',
  'cancelled' || 'canceled' => zh ? '已取消' : 'Cancelled',
  _ => zh ? '已处理' : 'Resolved',
};

String bunnyTaskToolStatusLabel(String status, bool zh) => switch (status) {
  'completed' => zh ? '已完成' : 'Completed',
  'failed' => zh ? '失败' : 'Failed',
  'denied' => zh ? '已拒绝' : 'Denied',
  'awaiting_user' => zh ? '等你回答' : 'Waiting for answer',
  'awaiting_approval' => zh ? '等待授权' : 'Waiting for approval',
  'running' || 'in_progress' => zh ? '进行中' : 'Running',
  _ => zh ? '已结束' : 'Finished',
};

String bunnyRoundKindLabel(String? kind, bool zh) => switch (kind) {
  'start' => zh ? '开始执行' : 'Started',
  'append' => zh ? '追加要求' : 'Follow-up',
  'answer' => zh ? '补充回答' : 'Answer',
  'permission' => zh ? '授权后执行' : 'Approved action',
  _ => zh ? '模型回合' : 'Model round',
};

IconData bunnyTaskToolIcon(String name) => switch (name) {
  'ask_user' => Icons.help_outline_rounded,
  'deliver_file' => Icons.upload_file_rounded,
  'write' => Icons.save_outlined,
  'edit' => Icons.edit_note_rounded,
  'grep' => Icons.manage_search_rounded,
  'mmx' => Icons.auto_awesome_outlined,
  'web_search' => Icons.travel_explore_rounded,
  'web_fetch' => Icons.public_rounded,
  'glob' => Icons.folder_open_rounded,
  'read' || 'read_file' || 'read_attachment' => Icons.description_outlined,
  'list_files' => Icons.folder_open_rounded,
  'run_code' => Icons.code_rounded,
  'bash' || 'terminal' => Icons.terminal_rounded,
  _ => Icons.build_outlined,
};

Object? bunnyDecodeTaskValue(Object? value) {
  if (value is String) {
    final trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return jsonDecode(trimmed);
      } catch (_) {
        return value;
      }
    }
  }
  return value;
}

String bunnyPrettyTaskValue(Object? value) {
  final decoded = bunnyDecodeTaskValue(value);
  if (decoded == null) return '';
  if (decoded is String) return decoded;
  try {
    return const JsonEncoder.withIndent('  ').convert(decoded);
  } catch (_) {
    return '$decoded';
  }
}

String _oneLine(String value) => value.replaceAll(RegExp(r'\s+'), ' ').trim();

String _clip(String value, int max) {
  if (value.length <= max) return value;
  return '${value.substring(0, max - 1)}…';
}

String bunnyToolResultSummary(BunnyTaskToolCall tool, bool zh) {
  if (tool.status == 'awaiting_user') return zh ? '等待用户回答' : 'Waiting for the user';
  if (tool.status == 'awaiting_approval') return zh ? '等待你授权' : 'Waiting for approval';
  if (tool.status == 'denied') return zh ? '已拒绝，未执行' : 'Denied; not executed';
  if (tool.status == 'running' || tool.status == 'in_progress') return zh ? '进行中' : 'Running';
  if (tool.error != null) {
    final text = _oneLine(bunnyPrettyTaskValue(tool.error));
    if (text.isNotEmpty) return _clip(text, 120);
  }
  final result = bunnyDecodeTaskValue(tool.result);
  if (result == null) return tool.status == 'failed' ? (zh ? '执行失败' : 'Failed') : '';
  if (result is Map) {
    for (final key in const ['summary', 'message', 'error', 'text', 'output']) {
      final item = result[key];
      if (item is String && item.trim().isNotEmpty) return _clip(_oneLine(item), 120);
    }
  }
  return _clip(_oneLine(bunnyPrettyTaskValue(result)), 120);
}

List<({String label, String value})> bunnyToolDetailSections(BunnyTaskToolCall tool, bool zh) {
  final sections = <({String label, String value})>[];
  final args = bunnyPrettyTaskValue(tool.args);
  if (args.isNotEmpty && args != '{}') {
    sections.add((label: zh ? '参数' : 'Arguments', value: args));
  }
  final result = bunnyDecodeTaskValue(tool.result);
  if (result is Map) {
    if (result.containsKey('code') && result['code'] != null) {
      sections.add((label: zh ? '代码' : 'Code', value: bunnyPrettyTaskValue(result['code'])));
    }
    if (result.containsKey('stdout') && result['stdout'] != null) {
      sections.add((label: 'stdout', value: bunnyPrettyTaskValue(result['stdout'])));
    }
    if (result.containsKey('stderr') && result['stderr'] != null) {
      sections.add((label: 'stderr', value: bunnyPrettyTaskValue(result['stderr'])));
    }
    if (result.containsKey('exitCode') && result['exitCode'] != null) {
      sections.add((label: zh ? '退出码' : 'Exit code', value: bunnyPrettyTaskValue(result['exitCode'])));
    }
    final rest = <String, dynamic>{};
    result.forEach((key, value) {
      final name = '$key';
      if (name == 'code' || name == 'stdout' || name == 'stderr' || name == 'exitCode') return;
      rest[name] = value;
    });
    if (rest.isNotEmpty) {
      sections.add((label: zh ? '结果' : 'Result', value: bunnyPrettyTaskValue(rest)));
    }
  } else if (result != null) {
    sections.add((label: zh ? '结果' : 'Result', value: bunnyPrettyTaskValue(result)));
  }
  if (tool.error != null) {
    sections.add((label: zh ? '错误' : 'Error', value: bunnyPrettyTaskValue(tool.error)));
  }
  return sections;
}

class _Draft {
  _Draft({
    required this.kind,
    required this.id,
    required this.seq,
    required this.createdAtMs,
    this.role,
    this.text,
    this.messageExtras = const {},
    this.toolDraft,
    this.requestRaw,
    this.requestSessionId,
    this.artifact,
    this.stageDraft,
    this.terminal,
    this.thinkingTruncated = false,
  });

  final BunnyTaskItemKind kind;
  final String id;
  final int seq;
  int createdAtMs;
  final String? role;
  final String? text;
  final Map<String, dynamic> messageExtras;
  final _ToolDraft? toolDraft;
  final Map<String, dynamic>? requestRaw;
  final String? requestSessionId;
  final BunnyTaskArtifact? artifact;
  final _StageDraft? stageDraft;
  final BunnyTaskTerminal? terminal;
  bool thinkingTruncated;
}

class _ToolDraft {
  _ToolDraft({required this.toolCallId, required this.name, required this.sequence});
  final String toolCallId;
  String name;
  int sequence;
  String status = 'running';
  int startedAtMs = 0;
  int? finishedAtMs;
  int? durationMs;
  String? description;
  Object? args;
  Object? result;
  Object? error;
  bool replayed = false;
  bool truncated = false;
  String? permissionRequestId;
  var artifacts = TaskSequence<BunnyTaskArtifact>();

  BunnyTaskToolCall build(int seq, int createdAtMs) => BunnyTaskToolCall(
    toolCallId: toolCallId,
    name: name,
    sequence: sequence,
    seq: seq,
    createdAtMs: createdAtMs,
    finishedAtMs: finishedAtMs,
    status: status,
    durationMs: durationMs,
    description: description,
    args: args,
    result: result,
    error: error,
    replayed: replayed,
    truncated: truncated,
    permissionRequestId: permissionRequestId,
    artifacts: artifacts,
  );
}

class _StageDraft {
  _StageDraft({this.roundId});
  final String? roundId;
  String? kind;
  bool dispatch = false;
  String status = 'running';
  String? state;
  String? error;
  String? outcome;
  String? requestId;
  int startedAtMs = 0;
  int? finishedAtMs;
  int? durationMs;

  BunnyTaskStage build(int seq, int createdAtMs) => BunnyTaskStage(
    roundId: roundId,
    seq: seq,
    createdAtMs: createdAtMs,
    startedAtMs: startedAtMs,
    finishedAtMs: finishedAtMs,
    durationMs: durationMs,
    kind: kind,
    dispatch: dispatch,
    status: status,
    state: state,
    error: error,
    outcome: outcome,
    requestId: requestId,
  );
}

/// Builds the read-only detail timeline from persisted A3 events. Tool start
/// and finish merge by toolCallId (not by tool name), requests merge by
/// requestId, and duplicate or non-increasing seq values are dropped.
List<BunnyTaskTimelineItem> bunnyBuildTaskTimeline(List<Map<String, dynamic>> events) {
  final sorted = [...events]..sort((a, b) => _positiveInt(a['seq']).compareTo(_positiveInt(b['seq'])));
  final seen = <_Draft>{};
  _applyTaskEvents(_TaskFold(), sorted, seen.add);
  final draftList = seen.toList();
  draftList.sort((a, b) {
    final bySeq = a.seq.compareTo(b.seq);
    if (bySeq != 0) return bySeq;
    return a.id.compareTo(b.id);
  });
  return [for (final draft in draftList) _publish(draft)];
}

/// One task only. The page owns the raw replay buffer, including prepends.
/// Only keyed drafts survive the fold. Published items never point at drafts.
class BunnyTaskProjection {
  final events = <Map<String, dynamic>>[];
  final _fold = _TaskFold();
  TaskSequence<BunnyTaskTimelineItem> items = TaskSequence();
  final requests = <String>{};
  final changed = <BunnyTaskTimelineItem>[];
  int fullRebuildFallbacks = 0;
  int droppedEvents = 0;
  bool rebuilt = false;
  bool retimed = false;
  int retimeFallbacks = 0;
  bool _duplicates = false;

  List<BunnyTaskTimelineItem> append(List<Map<String, dynamic>> batch) {
    var last = _fold.lastSeq;
    var replay = _duplicates;
    for (final event in batch) {
      final seq = _positiveInt(event['seq']);
      if (seq <= last) replay = true;
      last = seq;
    }
    events.addAll(batch);
    if (replay) {
      rebuild();
    } else {
      rebuilt = false;
      _apply(batch);
    }
    return items;
  }

  void rebuild() {
    fullRebuildFallbacks++;
    rebuilt = true;
    _duplicates = false;
    _fold.drafts.clear();
    _fold.lastSeq = 0;
    requests.clear();
    items = TaskSequence();
    final sorted = [...events]..sort((a, b) => _positiveInt(a['seq']).compareTo(_positiveInt(b['seq'])));
    _apply(sorted);
  }

  void _apply(List<Map<String, dynamic>> batch) {
    changed.clear();
    retimed = false;
    for (final event in batch) {
      if (event['type'] != 'request.created') continue;
      final p = event['payload'];
      if (p is! Map) continue;
      final permission = p['permission'];
      if (p['requestId'] case final String id) requests.add(id);
      if (permission is Map && permission['requestId'] is String) requests.add(permission['requestId'] as String);
    }
    final touched = <_Draft>{};
    final dropped = _applyTaskEvents(_fold, batch, touched.add);
    droppedEvents += dropped;
    // Equal seq with conflicting payloads must follow the full sort's tie order.
    if (dropped > 0) {
      for (var i = 1; i < batch.length; i++) {
        if (batch[i]['seq'] == batch[i - 1]['seq'] && !mapEquals(batch[i], batch[i - 1])) {
          _duplicates = true;
          break;
        }
      }
    }
    for (final draft in touched) {
      final item = _publish(draft);
      if (items.isNotEmpty && item.seq <= items.last.seq) {
        final at = items.position((item.seq, 0));
        if (at != null && items[at].createdAtMs != item.createdAtMs) retimed = true;
      }
      items = items.put((item.seq, 0), item);
      changed.add(item);
    }
    if (retimed) retimeFallbacks++;
  }
}

class _TaskFold {
  final drafts = <String, _Draft>{};
  int lastSeq = 0;
}

// Both replay and incremental updates use the same wire-field allowlist.
int _applyTaskEvents(_TaskFold state, List<Map<String, dynamic>> sorted, void Function(_Draft) touch) {
  final drafts = state.drafts;
  var lastSeq = state.lastSeq;
  var dropped = 0;
  _Draft addDraft(String key, _Draft draft) {
    drafts[key] = draft;
    return draft;
  }

  for (final event in sorted) {
    final seq = _positiveInt(event['seq']);
    if (seq <= 0 || seq <= lastSeq) {
      dropped++;
      continue;
    }
    lastSeq = seq;
    final type = _string(event['type']);
    final payload = _asMap(event['payload']) ?? const <String, dynamic>{};
    final at = _positiveInt(event['createdAtMs']);
    final roundId = _nonEmpty(event['roundId']);
    final truncated = event['truncated'] == true;
    final eventId = _nonEmpty(event['eventId']) ?? 'seq:$seq';

    // The request event already carries the decision. Never offer the model's
    // synthetic permission continuation as a user message to quote or retry.
    if (type == 'message.user' && payload['kind'] == 'permission') continue;
    if (type == 'message.user' || type == 'message.assistant') {
      touch(_Draft(
        kind: BunnyTaskItemKind.message,
        id: eventId,
        seq: seq,
        createdAtMs: at,
        role: type == 'message.user' ? 'user' : 'assistant',
        messageExtras: {
          if (payload['messageId'] is String) 'messageId': payload['messageId'],
          if (payload['quote'] is Map) 'quote': payload['quote'],
          if (payload['file'] is String) 'file': payload['file'],
          if (payload['fileSize'] is int) 'fileSize': payload['fileSize'],
          if (payload['fileKind'] is String) 'fileKind': payload['fileKind'],
        },
        text: _string(payload['text']),
      ));
      continue;
    }

    if (type == 'thinking.summary') {
      final text = _string(payload['text']).trim();
      if (text.isEmpty) continue;
      touch(_Draft(
        kind: BunnyTaskItemKind.thinking,
        id: roundId != null && _positiveInt(payload['step']) > 0
            ? 'thinking:$roundId:${payload['step']}'
            : eventId,
        seq: seq,
        createdAtMs: at,
        text: text,
        thinkingTruncated: truncated || payload['truncated'] == true,
      ));
      continue;
    }

    if (type == 'tool.started' || type == 'tool.finished') {
      final toolCallId = _nonEmpty(payload['toolCallId']) ?? 'round:${roundId ?? 'unknown'}:$seq';
      final isStart = type == 'tool.started';
      final key = 'tool:$toolCallId';
      var draft = drafts[key];
      if (draft == null) {
        final toolDraft = _ToolDraft(
          toolCallId: toolCallId,
          name: _string(payload['name']),
          sequence: _positiveInt(payload['sequence']),
        );
        draft = addDraft(key, _Draft(
          kind: BunnyTaskItemKind.tool,
          id: toolCallId,
          seq: seq,
          createdAtMs: at,
          toolDraft: toolDraft,
        ));
      }
      touch(draft);
      final tool = draft.toolDraft!;
      final name = _nonEmpty(payload['name']);
      if (name != null) tool.name = name;
      if (tool.sequence <= 0) tool.sequence = _positiveInt(payload['sequence']);
      final permissionRequestId = _nonEmpty(payload['permissionRequestId']);
      if (permissionRequestId != null) tool.permissionRequestId = permissionRequestId;
      if (isStart) {
        if (tool.startedAtMs <= 0) tool.startedAtMs = at;
        tool.description = _nonEmpty(payload['description']);
        if (payload.containsKey('args')) tool.args = payload['args'];
        tool.truncated = tool.truncated || truncated;
        if (draft.createdAtMs <= 0) draft.createdAtMs = at;
      } else {
        tool.finishedAtMs ??= at;
        tool.status = _nonEmpty(payload['status']) ?? 'completed';
        final duration = payload['durationMs'];
        if (duration is int && duration >= 0) tool.durationMs = duration;
        if (payload.containsKey('result')) tool.result = payload['result'];
        if (payload.containsKey('error')) tool.error = payload['error'];
        tool.replayed = payload['replayed'] == true;
        tool.truncated = tool.truncated || truncated;
        if (draft.createdAtMs <= 0) draft.createdAtMs = at;
      }
      continue;
    }

    if (type == 'artifact.delivered') {
      final artifact = BunnyTaskArtifact(
        artifactId: _nonEmpty(payload['artifactId']) ?? 'artifact:$seq',
        name: _nonEmpty(payload['name']) ?? '',
        folder: _string(payload['folder']),
        size: payload['size'] is int && (payload['size'] as int) >= 0 ? payload['size'] as int : null,
        created: payload['created'] == true,
        seq: seq,
        createdAtMs: at,
      );
      final toolCallId = _nonEmpty(payload['toolCallId']);
      final owner = toolCallId == null ? null : drafts['tool:$toolCallId'];
      if (owner?.toolDraft != null) {
        touch(owner!);
        final tool = owner.toolDraft!;
        tool.artifacts = tool.artifacts.put((seq, 0), artifact);
      } else {
        touch(_Draft(
          kind: BunnyTaskItemKind.artifact,
          id: 'artifact:$seq',
          seq: seq,
          createdAtMs: at,
          artifact: artifact,
        ));
      }
      continue;
    }

    if (type == 'request.created') {
      final permission = _asMap(payload['permission']);
      final requestId = _nonEmpty(payload['requestId']) ?? _nonEmpty(permission?['requestId']);
      if (requestId == null) continue;
      final key = 'request:$requestId';
      final draft = drafts[key] ??= addDraft(key, _Draft(
        kind: BunnyTaskItemKind.request,
        id: requestId,
        seq: seq,
        createdAtMs: at,
        requestRaw: <String, dynamic>{'requestId': requestId, 'createdAtMs': at},
        requestSessionId: _nonEmpty(event['sessionId']),
      ));
      touch(draft);
      final raw = draft.requestRaw!;
      for (final field in const ['kind', 'status', 'question', 'steps', 'permission', 'turnId', 'messageId', 'expiresAtMs']) {
        if (payload[field] != null) raw[field] = payload[field];
      }
      if (draft.createdAtMs <= 0) draft.createdAtMs = at;
      continue;
    }

    if (type == 'request.resolved') {
      final requestId = _nonEmpty(payload['requestId']);
      if (requestId == null) continue;
      final key = 'request:$requestId';
      final draft = drafts[key] ??= addDraft(key, _Draft(
        kind: BunnyTaskItemKind.request,
        id: requestId,
        seq: seq,
        createdAtMs: at,
        requestRaw: <String, dynamic>{'requestId': requestId, 'createdAtMs': at},
        requestSessionId: _nonEmpty(event['sessionId']),
      ));
      touch(draft);
      final raw = draft.requestRaw!;
      for (final field in const ['kind', 'status', 'answer', 'decision', 'outcome']) {
        if (payload[field] != null) raw[field] = payload[field];
      }
      raw['resolvedAtMs'] = at;
      continue;
    }

    if (type == 'round.started' || type == 'round.ended') {
      final key = 'round:${roundId ?? seq}';
      final isStart = type == 'round.started';
      final draft = drafts[key] ??= addDraft(key, _Draft(
        kind: BunnyTaskItemKind.stage,
        id: roundId ?? 'round:$seq',
        seq: seq,
        createdAtMs: at,
        stageDraft: _StageDraft(roundId: roundId),
      ));
      touch(draft);
      final stage = draft.stageDraft!;
      final kind = _nonEmpty(payload['kind']);
      if (kind != null) stage.kind = kind;
      if (isStart) {
        if (stage.startedAtMs <= 0) stage.startedAtMs = at;
        stage.dispatch = payload['dispatch'] == true;
        if (draft.createdAtMs <= 0) draft.createdAtMs = at;
      } else {
        stage.status = _nonEmpty(payload['status']) ?? _nonEmpty(payload['state']) ?? 'ended';
        stage.state = _nonEmpty(payload['state']);
        stage.error = _nonEmpty(payload['error']);
        stage.outcome = _nonEmpty(payload['outcome']);
        stage.requestId = _nonEmpty(payload['requestId']);
        stage.finishedAtMs = at;
        if (stage.startedAtMs > 0 && at >= stage.startedAtMs) stage.durationMs = at - stage.startedAtMs;
        if (draft.createdAtMs <= 0) draft.createdAtMs = at;
      }
      continue;
    }

    if (type == 'task.ended') {
      touch(_Draft(
        kind: BunnyTaskItemKind.terminal,
        id: eventId,
        seq: seq,
        createdAtMs: at,
        terminal: BunnyTaskTerminal(
          state: _nonEmpty(payload['state']) ?? 'ended',
          error: _nonEmpty(payload['error']),
          reason: _nonEmpty(payload['reason']),
          outcome: _nonEmpty(payload['outcome']),
          recovered: payload['recovered'] == true,
        ),
      ));
      continue;
    }
  }

  state.lastSeq = lastSeq;
  return dropped;
}

BunnyTaskTimelineItem _publish(_Draft draft) =>
      switch (draft.kind) {
        BunnyTaskItemKind.message => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          role: draft.role,
          text: draft.text ?? '',
          messageExtras: draft.messageExtras,
        ),
        BunnyTaskItemKind.thinking => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          thinking: BunnyTaskThinking(text: draft.text ?? '', truncated: draft.thinkingTruncated),
        ),
        BunnyTaskItemKind.tool => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          tool: draft.toolDraft!.build(draft.seq, draft.createdAtMs),
        ),
        BunnyTaskItemKind.request => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          request: BunnyTaskRequest.fromMap(
            draft.requestRaw!,
            sessionId: draft.requestSessionId,
            fallbackRequestId: draft.id,
          ),
        ),
        BunnyTaskItemKind.artifact => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          artifact: draft.artifact,
        ),
        BunnyTaskItemKind.stage => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          stage: draft.stageDraft!.build(draft.seq, draft.createdAtMs),
        ),
        BunnyTaskItemKind.terminal => BunnyTaskTimelineItem(
          kind: draft.kind,
          id: draft.id,
          seq: draft.seq,
          createdAtMs: draft.createdAtMs,
          terminal: draft.terminal,
        ),
      };

/// Validates a task detail page independently of the widget layer: task
/// identity must match, event sequence must be strictly increasing and every
/// event must belong to the requested task session.
Map<String, dynamic> bunnyParseTaskPage(Map<String, dynamic> response, String sessionId, int afterSeq) {
  final rawTask = _asMap(response['task']);
  if (rawTask == null || rawTask['sessionId'] != sessionId) throw const FormatException('task');
  BunnyTaskModel task;
  try {
    task = BunnyTaskModel.fromMap(rawTask);
  } catch (_) {
    throw const FormatException('task');
  }
  final rawEvents = response['events'];
  if (rawEvents is! List) throw const FormatException('events');
  final events = <Map<String, dynamic>>[];
  var last = afterSeq;
  for (final raw in rawEvents) {
    final event = _asMap(raw);
    if (event == null) throw const FormatException('event');
    final seq = event['seq'];
    if (seq is! int || seq <= last) throw const FormatException('event');
    if (event['sessionId'] != sessionId) throw const FormatException('event');
    final type = event['type'];
    if (type is! String || type.isEmpty) throw const FormatException('event');
    last = seq;
    events.add(event);
  }
  final nextCursorRaw = response['nextCursor'];
  final expectedCursor = events.isEmpty ? afterSeq : last;
  if (nextCursorRaw is! int || nextCursorRaw != expectedCursor) throw const FormatException('cursor');
  final live = _asMap(response['liveThinking']);
  return {
    'task': task,
    // The transient tail is for display only. Never put it in the replay
    // buffer or use it as the next cursor, even while a sheet is open.
    if (task.state == 'running' && response['hasMore'] != true && live != null &&
        _nonEmpty(live['roundId']) != null && _positiveInt(live['step']) > 0 && _nonEmpty(live['text']) != null)
      'live': <String, dynamic>{
        'seq': expectedCursor + 1,
        'type': 'thinking.summary',
        'roundId': live['roundId'],
        'payload': live,
      },
    'events': events,
    'nextCursor': expectedCursor,
    'hasMore': response['hasMore'] == true,
  };
}
