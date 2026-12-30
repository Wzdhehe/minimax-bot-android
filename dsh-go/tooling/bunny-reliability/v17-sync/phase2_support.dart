// SPDX-License-Identifier: AGPL-3.0-only
// Shared phase-2 fixtures. Synthetic payloads only.
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_tasks_test.dart' show taskInboxPayload, taskSummary;

const String v17BrowserQuestion =
    'Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';

Map<String, dynamic> permRequest(
  String id, {
  String taskId = 'task-b',
  String action = 'write_file',
  int? expiresAt,
  int? version = 3,
  String? question,
  String taskState = 'waiting_approval',
}) {
  final now = DateTime.now().millisecondsSinceEpoch;
  final exp = expiresAt ?? now + 3600000;
  final q = question ?? '任务 B 请求执行 $action';
  return {
    'task': taskSummary(
      id: taskId,
      title: '任务 B',
      state: taskState,
      latestSeq: 5,
      updatedAtMs: now,
    ),
    'request': {
      'requestId': id,
      'kind': 'permission',
      'status': 'pending',
      'version': version,
      'question': q,
      'steps': [
        {'question': q, 'options': <Map<String, dynamic>>[]},
      ],
      'permission': {
        'requestId': id,
        'action': action,
        'risk': 'high',
        'expiresAt': exp,
        'deviceVersion': 'dev-1',
      },
      'createdAtMs': now,
      'expiresAtMs': exp,
    },
  };
}

BunnyData v17Inbox(
  List<Map<String, dynamic>> requests, {
  int reportTotal = 0,
  int reportLatestAtMs = 0,
  int replies = 0,
  bool active = true,
  String? scope,
}) => {
  ...taskInboxPayload(
    requests,
    reportTotal: reportTotal,
    reportLatestAtMs: reportLatestAtMs,
  ),
  'reports': {
    'total': reportTotal,
    'latestAtMs': reportLatestAtMs,
    'replies': replies,
  },
  'active': active,
  if (scope != null) 'historyScope': scope,
};

Future<int> v17PumpUntil(
  WidgetTester t,
  bool Function() condition, {
  int maxFrames = 12,
}) async {
  var frames = 0;
  while (!condition() && frames < maxFrames) {
    await t.pump();
    frames++;
  }
  return frames;
}

bool v17DraftHasFocus(WidgetTester t) {
  final finder = find.byKey(const Key('bunny.draft'));
  if (finder.evaluate().isEmpty) return false;
  final widget = t.widget<TextField>(finder);
  return widget.focusNode?.hasFocus ?? false;
}

String v17FocusType() {
  final context = FocusManager.instance.primaryFocus?.context;
  return context?.widget.runtimeType.toString() ?? 'none';
}
