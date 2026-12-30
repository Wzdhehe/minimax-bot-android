// SPDX-License-Identifier: AGPL-3.0-only
// V16 Telegram/timeline offline fixture support. Synthetic data only: no
// network, accounts, paid models, device builds or device measurements.

import 'dart:collection';
import 'dart:convert';
import 'dart:math' as math;

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';

const int v16BaseMs = 1735600000000;

int v16Pos(Object? value) => value is int && value > 0 ? value : 0;
String v16Str(Object? value) => value is String ? value : '';
String? v16NonEmpty(Object? value) => value is String && value.trim().isNotEmpty ? value : null;

Map<String, dynamic>? v16AsMap(Object? value) {
  if (value is Map<String, dynamic>) return value;
  if (value is Map) {
    final result = <String, dynamic>{};
    value.forEach((key, item) => result['$key'] = item);
    return result;
  }
  return null;
}

double _round3(double v) => (v * 1000).roundToDouble() / 1000;

/// Deterministic xorshift32 PRNG so fixtures do not depend on dart:math's
/// Random implementation changing between SDKs.
class V16Rng {
  V16Rng(int seed) : _state = (seed == 0 ? 0x2545f491 : seed) & 0xffffffff;
  int _state;

  int next() {
    var x = _state;
    x ^= (x << 13) & 0xffffffff;
    x ^= x >> 17;
    x ^= (x << 5) & 0xffffffff;
    _state = x & 0xffffffff;
    return _state;
  }

  int range(int minInclusive, int maxInclusive) =>
      minInclusive + (next() % (maxInclusive - minInclusive + 1));

  bool chance(int percent) => next() % 100 < percent;

  T pick<T>(List<T> items) => items[next() % items.length];
}

Map<String, dynamic> v16Event(
  int seq,
  String type,
  Map<String, dynamic> payload, {
  String roundId = 'round-1',
  String? eventId,
  bool truncated = false,
  String sessionId = 'task-1',
  int? createdAtMs,
}) => <String, dynamic>{
  'seq': seq,
  'sessionId': sessionId,
  'type': type,
  'payload': payload,
  'createdAtMs': createdAtMs ?? (v16BaseMs + seq * 13),
  'roundId': roundId,
  if (eventId != null) 'eventId': eventId,
  if (truncated) 'truncated': true,
};

Map<String, dynamic> v16ToolStarted(
  int seq,
  String toolCallId, {
  String name = 'read',
  String description = '读取文件 report.md',
  Map<String, dynamic>? args,
  String roundId = 'round-1',
  String? permissionRequestId,
  bool truncated = false,
}) => v16Event(
  seq,
  'tool.started',
  {
    'toolCallId': toolCallId,
    'name': name,
    'sequence': seq,
    'description': description,
    'args': args ?? <String, dynamic>{'path': 'files/report-$seq.md'},
    if (permissionRequestId != null) 'permissionRequestId': permissionRequestId,
  },
  roundId: roundId,
  truncated: truncated,
);

Map<String, dynamic> v16ToolFinished(
  int seq,
  String toolCallId, {
  String name = 'read',
  String status = 'completed',
  int? durationMs,
  Object? result,
  Object? error,
  String roundId = 'round-1',
  bool replayed = false,
}) => v16Event(
  seq,
  'tool.finished',
  {
    'toolCallId': toolCallId,
    'name': name,
    'status': status,
    if (durationMs != null) 'durationMs': durationMs,
    'result': result ?? <String, dynamic>{'ok': true, 'seq': seq},
    if (error != null) 'error': error,
    if (replayed) 'replayed': true,
  },
  roundId: roundId,
);

Map<String, dynamic> v16UserMessage(int seq, String text, {bool permission = false, String? messageId, String roundId = 'round-1'}) =>
    v16Event(
      seq,
      'message.user',
      {
        'text': text,
        if (messageId != null) 'messageId': messageId,
        if (permission) 'kind': 'permission',
      },
      roundId: roundId,
    );

Map<String, dynamic> v16AssistantMessage(int seq, String text, {String? messageId, String roundId = 'round-1'}) =>
    v16Event(seq, 'message.assistant', {'text': text, if (messageId != null) 'messageId': messageId}, roundId: roundId);

Map<String, dynamic> v16Thinking(int seq, String text, {int step = 1, String roundId = 'round-1', bool truncated = false}) =>
    v16Event(seq, 'thinking.summary', {'text': text, 'step': step, if (truncated) 'truncated': true}, roundId: roundId, truncated: truncated);

/// Produces a realistic, prefix-stable synthetic event stream. Each 16-event
/// block covers messages, thinking, tool start/finish pairs, late finishes of
/// old tool calls (old card mutation), artifact delivery to old tools, round
/// boundaries and request create/resolve plus one ignored event type.
class V16EventStream {
  V16EventStream({int seed = 20261230, int startSeq = 0}) : _rng = V16Rng(seed), _seq = startSeq;
  final V16Rng _rng;
  int _seq;
  int _roundCounter = 0;
  String? _openRound;
  final List<String> _openTools = <String>[];
  final List<String> _allTools = <String>[];
  String? _openRequest;
  int _requestCounter = 0;
  int _toolCounter = 0;

  int get lastSeq => _seq;

  Map<String, dynamic> next() {
    final seq = ++_seq;
    final slot = seq % 16;
    final round = _openRound ?? 'round-${_roundCounter + 1}';
    final words = _rng.pick(const ['汇总', '核对', '导出', '复核', '读取']);
    Map<String, dynamic> e;
    switch (slot) {
      case 0:
        // Start a fresh round; rounds span 60 seq values (crosses a 50 page).
        if (seq % 64 == 1 || _openRound == null) {
          _roundCounter++;
          _openRound = 'round-$_roundCounter';
          e = v16Event(seq, 'round.started', {'kind': 'start'}, roundId: _openRound!);
        } else {
          e = v16AssistantMessage(seq, '$words步骤 $seq', roundId: round);
        }
        break;
      case 1:
        e = v16Thinking(seq, '先$words本轮输入，再决定下一步动作（$seq）', step: _rng.range(1, 5), roundId: round);
        break;
      case 2:
        e = v16UserMessage(seq, '请$words第 $seq 项', permission: seq % 48 == 2, messageId: 'm$seq', roundId: round);
        break;
      case 3:
        e = v16AssistantMessage(seq, '收到，正在处理 $seq', messageId: 'a$seq', roundId: round);
        break;
      case 4:
        final id = 'call-$seq';
        _toolCounter++;
        _openTools.add(id);
        _allTools.add(id);
        e = v16ToolStarted(seq, id, name: _rng.pick(const ['read', 'grep', 'run_code', 'write']), description: '$words文件 $seq', roundId: round);
        break;
      case 5:
        if (_openTools.isNotEmpty) {
          // Finish the oldest still-open tool, often older than one 50-event page.
          final id = _openTools.removeAt(0);
          e = v16ToolFinished(seq, id, name: 'read', durationMs: 20 + seq, roundId: round);
        } else {
          e = v16ToolFinished(seq, 'call-missing-$seq', roundId: round);
        }
        break;
      case 6:
        e = seq % 32 == 6
            ? v16Thinking(seq, '   ', step: 1, roundId: round)
            : v16Thinking(seq, '$words第二轮思考 $seq', step: 2, roundId: round);
        break;
      case 7:
        _requestCounter++;
        _openRequest = 'req-$_requestCounter';
        e = v16Event(
          seq,
          'request.created',
          {
            'requestId': _openRequest,
            'kind': 'permission',
            'status': 'pending',
            'question': '是否允许写入 files/report-$seq.md？',
            'permission': {
              'requestId': _openRequest,
              'action': 'overwrite_deliverable',
              'risk': 'high',
              'expiresAt': v16BaseMs + (seq + 120) * 1000,
            },
            'expiresAtMs': v16BaseMs + (seq + 120) * 1000,
          },
          roundId: round,
        );
        break;
      case 8:
        final id = 'call-$seq';
        _openTools.add(id);
        _allTools.add(id);
        e = v16ToolStarted(seq, id, name: 'run_code', description: '$words脚本 $seq', roundId: round);
        break;
      case 9:
        final owner = _allTools.isNotEmpty && _rng.chance(80) ? _rng.pick(_allTools) : 'call-unknown-$seq';
        e = v16Event(
          seq,
          'artifact.delivered',
          {
            'artifactId': 'artifact-$seq',
            'name': 'report-$seq.md',
            'folder': 'files',
            'size': 1024 + seq,
            'created': true,
            'toolCallId': owner,
          },
          roundId: round,
        );
        break;
      case 10:
        final id = 'call-${seq - 2}';
        _openTools.remove(id);
        e = v16ToolFinished(seq, id, name: 'run_code', status: seq % 64 == 10 ? 'failed' : 'completed', durationMs: 30 + seq, roundId: round);
        break;
      case 11:
        e = v16UserMessage(seq, '继续下一步 $seq', messageId: 'm$seq', roundId: round);
        break;
      case 12:
        if (_openRequest != null) {
          final id = _openRequest!;
          _openRequest = null;
          e = v16Event(seq, 'request.resolved', {'requestId': id, 'status': 'answered', 'decision': 'allow', 'outcome': 'allowed'}, roundId: round);
        } else {
          _requestCounter++;
          _openRequest = 'req-$_requestCounter';
          e = v16Event(seq, 'request.created', {'requestId': _openRequest, 'kind': 'ask', 'status': 'pending', 'question': '选择输出格式 $seq'}, roundId: round);
        }
        break;
      case 13:
        final id = 'call-$seq';
        _allTools.add(id);
        e = v16ToolStarted(seq, id, name: 'write', description: '$words交付文件 $seq', permissionRequestId: 'req-perm-$seq', roundId: round);
        break;
      case 14:
        e = v16Event(seq, 'metric.sample', {'sample': seq}, roundId: round);
        break;
      default:
        e = v16AssistantMessage(seq, '已完成 $seq', messageId: 'a$seq', roundId: round);
        if (seq % 64 == 60 && _openRound != null) {
          // Close the current round on a later slot to cross page boundaries.
          _seq += 1;
          return v16Event(_seq, 'round.ended', {'status': 'completed', 'outcome': 'ok'}, roundId: _openRound!);
        }
        if (seq % 64 == 63) _openRound = null;
    }
    return e;
  }

  List<Map<String, dynamic>> take(int count) => [for (var i = 0; i < count; i++) next()];
}

/// Random sequence generator for the incremental oracle. It interleaves
/// logical merges with random batches, skipped events and late old-card edits.
class V16RandomSequence {
  V16RandomSequence(int seed, {int startSeq = 0}) : _rng = V16Rng(seed), _seq = startSeq;
  final V16Rng _rng;
  int _seq;
  int _toolCounter = 0;
  int _requestCounter = 0;
  int _roundCounter = 0;
  int _artifactCounter = 0;
  final List<String> startedTools = <String>[];
  final List<String> openRequests = <String>[];
  final List<String> openRounds = <String>[];

  int get lastSeq => _seq;

  List<Map<String, dynamic>> take(int count) => [for (var i = 0; i < count; i++) next()];

  Map<String, dynamic> next() {
    // Leave gaps so out-of-order insertion tests can pick unused lower seqs.
    _seq += _rng.range(1, 3);
    final seq = _seq;
    final roll = _rng.range(0, 99);
    final round = openRounds.isEmpty ? 'round-$_roundCounter' : _rng.pick(openRounds);
    if (roll < 22) {
      _toolCounter++;
      final id = 'tool-$_toolCounter';
      startedTools.add(id);
      return v16ToolStarted(seq, id,
          name: _rng.pick(const ['read', 'grep', 'run_code', 'write', 'bash']),
          description: '任务步骤 $seq',
          args: <String, dynamic>{'path': 'files/f$seq.txt', 'limit': _rng.range(1, 50)},
          roundId: round);
    }
    if (roll < 42) {
      if (startedTools.isNotEmpty && _rng.chance(85)) {
        final id = _rng.pick(startedTools);
        return v16ToolFinished(seq, id,
            name: 'read',
            status: _rng.chance(15) ? 'failed' : 'completed',
            durationMs: _rng.range(1, 900),
            result: <String, dynamic>{'ok': true, 'lines': _rng.range(1, 400)},
            error: _rng.chance(15) ? 'boom' : null,
            roundId: round,
            replayed: _rng.chance(10));
      }
      return v16ToolFinished(seq, 'tool-orphan-$seq', roundId: round);
    }
    if (roll < 46) {
      _artifactCounter++;
      final owner = startedTools.isNotEmpty && _rng.chance(80) ? _rng.pick(startedTools) : null;
      return v16Event(seq, 'artifact.delivered', {
        'artifactId': 'art-$_artifactCounter',
        'name': 'deliver-$_artifactCounter.md',
        'folder': 'files',
        'size': _rng.range(0, 99999),
        'created': _rng.chance(70),
        if (owner != null) 'toolCallId': owner,
      }, roundId: round);
    }
    if (roll < 51) {
      _requestCounter++;
      final id = 'req-$_requestCounter';
      openRequests.add(id);
      return v16Event(seq, 'request.created', {
        'requestId': id,
        'kind': _rng.chance(50) ? 'permission' : 'ask',
        'status': 'pending',
        'question': '请确认 $seq？',
        if (_rng.chance(50))
          'permission': {'requestId': id, 'action': 'run_code', 'risk': 'medium'},
        'steps': [
          {'question': '选择 $seq', 'multiple': false, 'options': [{'label': '允许'}, {'label': '拒绝'}]}
        ],
      }, roundId: round);
    }
    if (roll < 55) {
      if (openRequests.isNotEmpty && _rng.chance(85)) {
        final id = _rng.pick(openRequests);
        openRequests.remove(id);
        return v16Event(seq, 'request.resolved', {
          'requestId': id,
          'status': 'answered',
          'decision': _rng.chance(70) ? 'allow' : 'deny',
          'answer': '允许',
          'outcome': 'allowed',
        }, roundId: round);
      }
      return v16Event(seq, 'request.resolved', {'requestId': 'req-orphan-$seq', 'status': 'expired'}, roundId: round);
    }
    if (roll < 59) {
      _roundCounter++;
      final id = 'round-$_roundCounter';
      openRounds.add(id);
      return v16Event(seq, 'round.started', {'kind': _rng.pick(const ['start', 'append', 'answer'])}, roundId: id);
    }
    if (roll < 63) {
      if (openRounds.isNotEmpty && _rng.chance(85)) {
        final id = _rng.pick(openRounds);
        openRounds.remove(id);
        return v16Event(seq, 'round.ended', {'status': 'completed', 'outcome': 'ok'}, roundId: id);
      }
      return v16Event(seq, 'round.ended', {'status': 'ended'}, roundId: 'round-missing-$seq');
    }
    if (roll < 72) {
      return v16Thinking(seq, _rng.chance(10) ? '  ' : '思考 $seq：检查数据与下一步', step: _rng.range(1, 4), roundId: round, truncated: _rng.chance(10));
    }
    if (roll < 80) {
      return v16UserMessage(seq, '用户指令 $seq', permission: _rng.chance(8), messageId: 'm$seq', roundId: round);
    }
    if (roll < 88) {
      return v16AssistantMessage(seq, '模型回复 $seq', messageId: 'a$seq', roundId: round);
    }
    if (roll < 90) {
      return v16Event(seq, 'task.ended', {
        'state': _rng.pick(const ['completed', 'failed', 'stopped']),
        'reason': 'done',
        'outcome': 'ok',
      }, roundId: round);
    }
    if (roll < 95) {
      return v16Event(seq, 'unknown.metric', {'value': _rng.range(0, 9)}, roundId: round);
    }
    // Deliberately malformed/edge events that full rebuild must ignore.
    return v16Event(seq, 'message.user', {'text': '空消息', 'kind': 'permission'}, roundId: round);
  }
}

/// Canonical deep snapshot of the public timeline item fields. Used to compare
/// incremental output against the product's full rebuild item by item.
Map<String, dynamic> v16ItemSnapshot(BunnyTaskTimelineItem item) {
  final tool = item.tool;
  final request = item.request;
  final artifact = item.artifact;
  final stage = item.stage;
  final terminal = item.terminal;
  return <String, dynamic>{
    'kind': item.kind.name,
    'id': item.id,
    'seq': item.seq,
    'createdAtMs': item.createdAtMs,
    'role': item.role,
    'text': item.text,
    'messageExtras': item.messageExtras,
    'thinking': item.thinking == null ? null : {'text': item.thinking!.text, 'truncated': item.thinking!.truncated},
    if (tool != null)
      'tool': {
        'toolCallId': tool.toolCallId,
        'name': tool.name,
        'sequence': tool.sequence,
        'seq': tool.seq,
        'createdAtMs': tool.createdAtMs,
        'finishedAtMs': tool.finishedAtMs,
        'status': tool.status,
        'durationMs': tool.durationMs,
        'description': tool.description,
        'args': tool.args,
        'result': tool.result,
        'error': tool.error,
        'replayed': tool.replayed,
        'truncated': tool.truncated,
        'permissionRequestId': tool.permissionRequestId,
        'artifacts': [
          for (final a in tool.artifacts)
            {..._artifactSnapshot(a)},
        ],
      },
    if (request != null)
      'request': {
        'sessionId': request.sessionId,
        'requestId': request.requestId,
        'kind': request.kind,
        'status': request.status,
        'question': request.question,
        'steps': [
          for (final step in request.steps)
            {
              'question': step.question,
              'multiple': step.multiple,
              'options': [
                for (final option in step.options) {'label': option.label, 'description': option.description},
              ],
            },
        ],
        'version': request.version,
        'permissionAction': request.permissionAction,
        'permissionRisk': request.permissionRisk,
        'permissionTargetVersion': request.permissionTargetVersion,
        'permissionExpiresAtMs': request.permissionExpiresAtMs,
        'createdAtMs': request.createdAtMs,
        'resolvedAtMs': request.resolvedAtMs,
        'expiresAtMs': request.expiresAtMs,
        'answer': request.answer,
        'decision': request.decision,
        'outcome': request.outcome,
      },
    if (artifact != null) 'artifact': _artifactSnapshot(artifact),
    if (stage != null)
      'stage': {
        'roundId': stage.roundId,
        'seq': stage.seq,
        'createdAtMs': stage.createdAtMs,
        'startedAtMs': stage.startedAtMs,
        'finishedAtMs': stage.finishedAtMs,
        'durationMs': stage.durationMs,
        'kind': stage.kind,
        'dispatch': stage.dispatch,
        'status': stage.status,
        'state': stage.state,
        'error': stage.error,
        'outcome': stage.outcome,
        'requestId': stage.requestId,
      },
    if (terminal != null)
      'terminal': {
        'state': terminal.state,
        'error': terminal.error,
        'reason': terminal.reason,
        'outcome': terminal.outcome,
        'recovered': terminal.recovered,
      },
  };
}

Map<String, dynamic> _artifactSnapshot(BunnyTaskArtifact a) => {
  'artifactId': a.artifactId,
  'name': a.name,
  'folder': a.folder,
  'size': a.size,
  'created': a.created,
  'seq': a.seq,
  'createdAtMs': a.createdAtMs,
};

List<Map<String, dynamic>> v16Snapshot(List<BunnyTaskTimelineItem> items) => [
  for (final item in items) v16ItemSnapshot(item),
];

String v16SnapshotJson(List<BunnyTaskTimelineItem> items) => jsonEncode(v16Snapshot(items));

/// Returns the first mismatch description or null when snapshots are equal.
String? v16FirstDiff(List<BunnyTaskTimelineItem> expected, List<BunnyTaskTimelineItem> actual) {
  final e = v16Snapshot(expected);
  final a = v16Snapshot(actual);
  final n = math.max(e.length, a.length);
  for (var i = 0; i < n; i++) {
    if (i >= e.length) return 'index $i extra actual=${jsonEncode(a[i])}';
    if (i >= a.length) return 'index $i missing actual expected=${jsonEncode(e[i])}';
    final es = jsonEncode(e[i]);
    final as = jsonEncode(a[i]);
    if (es != as) return 'index $i expected=$es actual=$as';
  }
  return null;
}

/// Counts logical map reads done by the product timeline builder and activity
/// scanner. Wrapping fixture maps does not modify product code.
class V16WorkCounter {
  int reads = 0;
  int contains = 0;
  int iterations = 0;
  int get total => reads + contains + iterations;
}

class V16CountingMap extends MapBase<String, dynamic> {
  V16CountingMap(this._inner, this._counter);
  final Map<String, dynamic> _inner;
  final V16WorkCounter _counter;

  @override
  dynamic operator [](Object? key) {
    _counter.reads++;
    return _inner[key];
  }

  @override
  void operator []=(String key, dynamic value) {
    _inner[key] = value;
  }

  @override
  bool containsKey(Object? key) {
    _counter.contains++;
    return _inner.containsKey(key);
  }

  @override
  Iterable<String> get keys {
    _counter.iterations++;
    return _inner.keys;
  }

  @override
  int get length {
    _counter.iterations++;
    return _inner.length;
  }

  @override
  void clear() => _inner.clear();

  @override
  dynamic remove(Object? key) => _inner.remove(key);
}

List<Map<String, dynamic>> v16CountingEvents(List<Map<String, dynamic>> events, V16WorkCounter counter) => [
  for (final event in events)
    V16CountingMap(
      <String, dynamic>{
        ...event,
        if (event['payload'] is Map)
          'payload': V16CountingMap(v16AsMap(event['payload']) ?? <String, dynamic>{}, counter),
      },
      counter,
    ),
];

/// Mirrors the product's sort comparator call count on the same input order.
int v16SortComparisons(List<Map<String, dynamic>> events) {
  var comparisons = 0;
  final copy = [...events];
  copy.sort((a, b) {
    comparisons++;
    return v16Pos(a['seq']).compareTo(v16Pos(b['seq']));
  });
  return comparisons;
}

/// Mirrors the bounded activity scan to report how many events it inspected.
int v16ActivityScanned(List<Map<String, dynamic>> events) {
  var scanned = 0;
  for (final event in events.reversed.take(64)) {
    scanned++;
    final type = event['type'];
    if (const {'round.started', 'round.ended', 'task.ended', 'message.assistant', 'message.user'}.contains(type)) break;
  }
  return scanned;
}

Map<String, dynamic> v16Measure(
  String id, {
  required int reps,
  int warmup = 2,
  required void Function() body,
}) {
  for (var i = 0; i < warmup; i++) {
    body();
  }
  final samples = <double>[];
  for (var i = 0; i < reps; i++) {
    final sw = Stopwatch()..start();
    body();
    sw.stop();
    samples.add(sw.elapsedMicroseconds / 1000.0);
  }
  final sorted = [...samples]..sort();
  final mid = sorted.length ~/ 2;
  final median = sorted.length.isOdd ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return <String, dynamic>{
    'id': id,
    'n': samples.length,
    'warmup': warmup,
    'medianMs': _round3(median),
    'minMs': _round3(sorted.first),
    'maxMs': _round3(sorted.last),
    'medianUs': _round3(median * 1000),
    'samplesMs': [for (final s in samples) _round3(s)],
  };
}

// NOTE: candidate V16IncrementalTimeline was intentionally removed in this
// retest copy; oracle/bench use the joint product BunnyTaskProjection instead.
