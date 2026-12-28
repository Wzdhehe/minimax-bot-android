// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_task_detail.dart';

// Keep only data here. Widgets, localized strings and action callbacks are
// resolved by the list builder against the current task and inherited theme.
class _TaskRow {
  _TaskRow(this.item, {this.activity, this.file, int slot = 0}) : key = ValueKey((item.seq, slot));
  final BunnyTaskTimelineItem item;
  final List<BunnyTaskTimelineItem>? activity;
  final BunnyTaskArtifact? file;
  final Key key;
}

class _TaskRows {
  _TaskRows(this.items, this.focus)
    : marks = bunnyTimelineMarks([
        for (final item in items) {'id': item.id, 'createdAtMs': item.createdAtMs},
      ]) {
    for (final group in _activityGroups(items)) {
      if (_activity(group.first)) {
        _add(_TaskRow(group.first, activity: group));
        for (final item in group) {
          final files = item.tool?.artifacts;
          if (files == null) continue;
          for (int i = 0; i < files.length; i++) {
            _add(_TaskRow(item, file: files[i], slot: i + 1));
          }
        }
      } else {
        for (final item in group) {
          if (focus != null && item.request?.requestId == focus) continue;
          _add(_TaskRow(item));
        }
      }
    }
  }
  final List<BunnyTaskTimelineItem> items;
  final String? focus;
  final Map<String, BunnyTimeMark> marks;
  final rows = <_TaskRow>[];
  final positions = <Key, int>{};
  // Reply targets are persistent message IDs. Unread markers use event IDs.
  final byMessage = <String, _TaskRow>{};
  final byEvent = <String, _TaskRow>{};
  void _add(_TaskRow row) {
    if (row.item.kind == BunnyTaskItemKind.message) {
      byEvent[row.item.id] = row;
      final id = row.item.messageExtras['messageId'];
      if (id is String && id.isNotEmpty) byMessage[id] = row;
    }
    positions[row.key] = rows.length;
    rows.add(row);
  }
}
