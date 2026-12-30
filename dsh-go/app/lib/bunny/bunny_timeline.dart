// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Any persisted time outside this range is treated as unreliable.
const int bunnyMessageMaxTimeMs = 8640000000000000;

/// Minimum spacing between adjacent reliable messages before the timeline
/// repeats a centered time separator.
const int bunnyMessageTimeGapMs = 5 * 60 * 1000;

int? bunnyMessageCreatedAtMs(Map<String, dynamic> row) {
  final value = row['createdAtMs'];
  if (value is int && value > 0 && value <= bunnyMessageMaxTimeMs) return value;
  return null;
}

class BunnyTimeMark {
  const BunnyTimeMark({required this.id, required this.createdAtMs, this.previousMs});

  final String id;
  final int createdAtMs;
  final int? previousMs;
}

bool _sameLocalDay(DateTime a, DateTime b) => a.year == b.year && a.month == b.month && a.day == b.day;

bool _crossesLocalDay(int previousMs, int currentMs) {
  final previous = DateTime.fromMillisecondsSinceEpoch(previousMs);
  final current = DateTime.fromMillisecondsSinceEpoch(currentMs);
  return !_sameLocalDay(previous, current);
}

bool _gapAtLeast(int previousMs, int currentMs, int gapMs) {
  final delta = currentMs - previousMs;
  return delta >= gapMs || -delta >= gapMs;
}

bool bunnyStartsTimeGroup(int? previousMs, int time) =>
    previousMs == null || _crossesLocalDay(previousMs, time) ||
    _gapAtLeast(previousMs, time, bunnyMessageTimeGapMs);

/// Marks the first reliable message, local day changes and gaps of at least
/// five minutes between adjacent reliable messages. Rows without a reliable
/// persisted time render no mark and never advance the comparison time.
Map<String, BunnyTimeMark> bunnyTimelineMarks(List<Map<String, dynamic>> messages) {
  final marks = <String, BunnyTimeMark>{};
  int? previousMs;
  for (final row in messages) {
    final time = bunnyMessageCreatedAtMs(row);
    if (time == null) continue;
    final id = '${row['id']}';
    if (bunnyStartsTimeGroup(previousMs, time)) {
      marks[id] = BunnyTimeMark(id: id, createdAtMs: time, previousMs: previousMs);
    }
    previousMs = time;
  }
  return marks;
}

String _timeOfDay(DateTime date, MaterialLocalizations localizations, bool alwaysUse24HourFormat) =>
    localizations.formatTimeOfDay(TimeOfDay.fromDateTime(date), alwaysUse24HourFormat: alwaysUse24HourFormat);

/// Centered separator text: date and time at the first mark and on local day
/// changes, otherwise only the time.
String bunnyFormatTimeMark(BuildContext context, BunnyTimeMark mark) {
  final localizations = MaterialLocalizations.of(context);
  final alwaysUse24HourFormat = MediaQuery.alwaysUse24HourFormatOf(context);
  final date = DateTime.fromMillisecondsSinceEpoch(mark.createdAtMs);
  final time = _timeOfDay(date, localizations, alwaysUse24HourFormat);
  final previousMs = mark.previousMs;
  final previous = previousMs == null ? null : DateTime.fromMillisecondsSinceEpoch(previousMs);
  if (previous == null || !_sameLocalDay(previous, date)) {
    return '${localizations.formatShortDate(date)} $time';
  }
  return time;
}

/// Full local date and time shown when a bubble is selected.
String bunnyFormatFullTime(BuildContext context, int createdAtMs) {
  final localizations = MaterialLocalizations.of(context);
  final alwaysUse24HourFormat = MediaQuery.alwaysUse24HourFormatOf(context);
  final date = DateTime.fromMillisecondsSinceEpoch(createdAtMs);
  return '${localizations.formatFullDate(date)} ${_timeOfDay(date, localizations, alwaysUse24HourFormat)}';
}

class BunnyHistoryMerge {
  const BunnyHistoryMerge({required this.messages, required this.nextCursor});

  final List<Map<String, dynamic>> messages;
  final String? nextCursor;
}

bool _temporaryBunnyRow(Map<String, dynamic> row) {
  final id = row['id'];
  return row['_pending'] == true || row['_error'] != null || (id is String && id.startsWith('local-'));
}

/// Merges a fresh newest page into the displayed history. Older pages already
/// loaded stay above it, the newest page wins for overlapping ids, temporary
/// optimistic rows are dropped, and the older-page cursor is kept only while
/// an older prefix remains in the list.
BunnyHistoryMerge mergeBunnyLatest({
  required List<Map<String, dynamic>> current,
  required List<Map<String, dynamic>> latest,
  required String? currentCursor,
  required String? latestCursor,
}) {
  final currentRows = current.where((row) => !_temporaryBunnyRow(row)).toList();
  final latestRows = <Map<String, dynamic>>[];
  final latestIds = <String>{};
  for (final row in latest) {
    if (_temporaryBunnyRow(row)) continue;
    final id = '${row['id']}';
    if (latestIds.add(id)) latestRows.add(row);
  }
  if (latestRows.isEmpty) {
    return BunnyHistoryMerge(messages: <Map<String, dynamic>>[], nextCursor: latestCursor);
  }
  var anchor = -1;
  for (var i = 0; i < currentRows.length; i++) {
    if (latestIds.contains('${currentRows[i]['id']}')) {
      anchor = i;
      break;
    }
  }
  if (anchor < 0) {
    return BunnyHistoryMerge(messages: latestRows, nextCursor: latestCursor);
  }
  final older = currentRows.sublist(0, anchor);
  final prefix = <Map<String, dynamic>>[];
  final prefixIds = <String>{};
  for (final row in older) {
    final id = '${row['id']}';
    if (!latestIds.contains(id) && prefixIds.add(id)) prefix.add(row);
  }
  return BunnyHistoryMerge(
    messages: [...prefix, ...latestRows],
    nextCursor: prefix.isEmpty ? latestCursor : currentCursor,
  );
}

/// Prepends an older page in order, dropping ids already displayed or repeated
/// across the page boundary.
BunnyHistoryMerge mergeBunnyOlder({
  required List<Map<String, dynamic>> current,
  required List<Map<String, dynamic>> older,
  required String? nextCursor,
}) {
  final seen = current.map((row) => '${row['id']}').toSet();
  final fresh = <Map<String, dynamic>>[];
  for (final row in older) {
    final id = '${row['id']}';
    if (seen.add(id)) fresh.add(row);
  }
  return BunnyHistoryMerge(messages: [...fresh, ...current], nextCursor: nextCursor);
}

/// A filtered window carries corrections, not deletion instructions. Keep
/// known rows between matches. Never splice a completely disconnected tail.
BunnyHistoryMerge reconcileBunnyWindow({
  required List<Map<String, dynamic>> current,
  required List<Map<String, dynamic>> latest,
  required String? currentCursor,
  required String? latestCursor,
}) {
  final old = current.where((m) => !_temporaryBunnyRow(m)).toList();
  final positions = {for (var i = 0; i < old.length; i++) old[i]['id']: i};
  final result = <Map<String, dynamic>>[];
  final seen = <Object?>{};
  var cursor = 0;
  var keepCursor = false;
  for (final row in latest) {
    final id = row['id'];
    if (_temporaryBunnyRow(row) || !seen.add(id)) continue;
    final index = positions[id];
    if (index != null) {
      // Contradictory ordering cannot establish a new cursor.
      if (index < cursor) {
        final corrections = {
          for (final m in latest)
            if (!_temporaryBunnyRow(m)) m['id']: m,
        };
        return BunnyHistoryMerge(messages: [for (final m in old) corrections[m['id']] ?? m], nextCursor: currentCursor);
      }
      if (cursor == 0 && index > 0) keepCursor = true;
      result.addAll(old.getRange(cursor, index));
      cursor = index + 1;
    }
    result.add(row);
  }
  if (result.isEmpty && old.isNotEmpty) {
    return BunnyHistoryMerge(messages: old, nextCursor: currentCursor);
  }
  if (cursor > 0) result.addAll(old.skip(cursor));
  return BunnyHistoryMerge(messages: result, nextCursor: keepCursor ? currentCursor : latestCursor);
}
