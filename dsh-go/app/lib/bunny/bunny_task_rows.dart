// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_task_detail.dart';

class _Group {
  _Group(this.entries, this.thoughts, this.failures);
  final TaskSequence<BunnyTaskTimelineItem> entries;
  final int thoughts, failures;

  static _Group add(_Group? prior, BunnyTaskTimelineItem item, BunnyTaskTimelineItem? old) {
    int failed(BunnyTaskTimelineItem? i) => i?.tool?.status == 'failed' ? 1 : 0;
    return _Group(
      (prior?.entries ?? TaskSequence<BunnyTaskTimelineItem>()).put((item.seq, 0), item),
      (prior?.thoughts ?? 0) + (old == null && item.thinking != null ? 1 : 0),
      (prior?.failures ?? 0) + failed(item) - failed(old),
    );
  }
}

class _TaskRow {
  _TaskRow(this.item, {this.activity, this.file, int slot = 0}) : key = ValueKey((item.seq, slot));
  final BunnyTaskTimelineItem item;
  final _Group? activity;
  final BunnyTaskArtifact? file;
  final ValueKey<TaskOrder> key;
}

/// Mutable lookup tables belong to the page, never to a global cache.
/// The lazy builder captures an immutable row root and a single hidden rank.
class _TaskRowIndex {
  var rows = TaskSequence<_TaskRow>();
  final byMessage = <String, _TaskRow>{};
  final byEvent = <String, _TaskRow>{};
  final marks = <String, BunnyTimeMark>{};
  final requests = <String, int>{};
  final _groups = <int, _Group>{};
  final _headers = <int, int>{};
  final _steps = <String, int>{};
  int? _tailHeader;
  int? _previousMs;
  int lastSeq = 0;
  int writes = 0;
  _Group? _overlay;

  _Group? groupFor(String id) {
    final seq = _steps[id];
    if (seq == null) return _overlay?.entries.last.id == id ? _overlay : null;
    final header = _headers[seq];
    if (_overlay?.entries.first.seq == header) return _overlay;
    return _groups[header];
  }

  BunnyTaskTimelineItem? selected(_Group? group, String? id) {
    if (group == null || id == null) return null;
    final seq = _steps[id];
    if (seq == null) return group.entries.last.id == id ? group.entries.last : null;
    final at = group.entries.position((seq, 0));
    return at == null ? null : group.entries[at];
  }

  void _write(_TaskRow row) {
    rows = rows.put(row.key.value, row);
    writes++;
  }

  void apply(BunnyTaskTimelineItem item) {
    final seq = item.seq;
    final fresh = seq > lastSeq;
    if (fresh) {
      lastSeq = seq;
      final at = item.createdAtMs;
      if (at > 0 && at <= bunnyMessageMaxTimeMs) {
        final mark = bunnyTimelineMarks([
          if (_previousMs != null) {'id': '', 'createdAtMs': _previousMs},
          {'id': item.id, 'createdAtMs': at},
        ])[item.id];
        if (mark != null) marks[item.id] = mark;
        _previousMs = at;
      }
      _tailHeader = _activity(item) ? (_tailHeader ?? seq) : null;
    }
    if (_activity(item)) {
      final header = _headers[seq] ??= _tailHeader!;
      _steps.putIfAbsent(item.id, () => seq);
      final prior = _groups[header];
      final old = fresh ? null : prior!.entries[prior.entries.position((seq, 0))!];
      final group = _groups[header] = _Group.add(prior, item, old);
      _write(_TaskRow(group.entries.first, activity: group));
      final files = item.tool?.artifacts;
      if (files != null) {
        for (int i = old?.tool?.artifacts.length ?? 0; i < files.length; i++) {
          _write(_TaskRow(item, file: files[i], slot: i + 1));
        }
      }
      return;
    }
    final row = _TaskRow(item);
    if (item.kind == BunnyTaskItemKind.message) {
      byEvent[item.id] = row;
      final id = item.messageExtras['messageId'];
      if (id is String && id.isNotEmpty) byMessage[id] = row;
    }
    if (item.request case final request?) requests[request.requestId] = seq;
    _write(row);
  }

  // A live summary is always last, has no persisted time, and may share
  // its seq with the next durable event. Never mutate the durable root.
  TaskSequence<_TaskRow> display(BunnyTaskTimelineItem? live) {
    _overlay = null;
    if (live == null) return rows;
    final group = _overlay = _Group.add(_groups[_tailHeader], live, null);
    final row = _TaskRow(group.entries.first, activity: group);
    return rows.put(row.key.value, row);
  }
}

class _TaskRows extends ListBase<_TaskRow> {
  _TaskRows(this.index, this.root, this.items, this.focus)
    : hidden = index.requests[focus] == null ? null : root.position((index.requests[focus]!, 0));
  final _TaskRowIndex index;
  final TaskSequence<_TaskRow> root;
  final List<BunnyTaskTimelineItem> items;
  final String? focus;
  final int? hidden;
  @override
  int get length => root.length - (hidden == null ? 0 : 1);
  @override
  set length(int value) => throw UnsupportedError('snapshot');
  @override
  void operator []=(int i, _TaskRow value) => throw UnsupportedError('snapshot');
  @override
  _TaskRow operator [](int i) => root[hidden != null && i >= hidden! ? i + 1 : i];
  int? position(Key key) {
    if (key is! ValueKey<TaskOrder>) return null;
    final i = root.position(key.value);
    if (i == null || i == hidden) return null;
    return hidden != null && i > hidden! ? i - 1 : i;
  }
}
