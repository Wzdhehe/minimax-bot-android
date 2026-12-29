// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Feed committed rows in chronological order, excluding history pagination.
/// The caller owns the scroll position and decides when the tail is visible.
class BunnyUnread {
  final _ids = <String>{};
  final count = ValueNotifier(0);
  final boundary = ValueNotifier<String?>(null);

  void reconcile(
    Iterable<Map<String, dynamic>> latest,
    Set<String> previous, {
    required bool reading,
    required Set<String> present,
  }) {
    _ids.removeWhere((id) => !present.contains(id));
    if (!reading) {
      clear();
      return;
    }
    var appended = false;
    for (final row in latest) {
      final id = row['id'];
      if (id is! String ||
          id.isEmpty ||
          previous.contains(id) ||
          !present.contains(id) ||
          row['role'] != 'assistant' ||
          row['_stream'] == true ||
          row['_pending'] == true ||
          row['reportReply'] != null ||
          row['permissionDecision'] == true ||
          row['ask'] != null ||
          row['failure'] != null ||
          (row['text']?.toString().trim().isEmpty != false && row['files'] == null && row['taskReport'] == null)) {
        continue;
      }
      if (_ids.add(id)) appended = true;
    }
    boundary.value = _ids.firstOrNull;
    if (appended || count.value != 0) count.value = _ids.length;
  }

  /// Call only for the live event tail, before advancing the task cursor.
  /// Use the event ID used by BunnyTaskTimelineItem, including its seq fallback.
  void appendTaskEvents(Iterable<Map<String, dynamic>> events, {required int afterSeq, required bool reading}) {
    if (!reading) {
      clear();
      return;
    }
    var changed = false;
    for (final event in events) {
      final seq = event['seq'];
      final payload = event['payload'];
      if (seq is! int ||
          seq <= afterSeq ||
          event['type'] != 'message.assistant' ||
          payload is! Map ||
          payload['text'] is! String ||
          (payload['text'] as String).trim().isEmpty) {
        continue;
      }
      final id = event['eventId'];
      if (_ids.add(id is String && id.isNotEmpty ? id : 'seq:$seq')) changed = true;
    }
    if (changed) {
      boundary.value = _ids.first;
      count.value = _ids.length;
    }
  }

  void clear() {
    _ids.clear();
    count.value = 0;
    boundary.value = null;
  }

  void dispose() {
    count.dispose();
    boundary.dispose();
  }
}

class BunnyUnreadPrompt extends StatelessWidget {
  const BunnyUnreadPrompt({super.key, required this.unread, required this.locate});
  final BunnyUnread unread;
  final ValueChanged<String> locate;

  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return ValueListenableBuilder<int>(
      valueListenable: unread.count,
      builder: (_, n, _) => n == 0
          ? const SizedBox.shrink()
          : Material(
              elevation: 3,
              shape: const StadiumBorder(),
              color: Theme.of(context).colorScheme.primaryContainer,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Flexible(
                    child: TextButton(
                      key: const Key('bunny.unread'),
                      onPressed: () {
                        final id = unread.boundary.value;
                        if (id != null) locate(id);
                      },
                      child: Text(zh ? '↓ $n条新消息' : '↓ $n new message${n == 1 ? "" : "s"}'),
                    ),
                  ),
                  IconButton(
                    key: const Key('bunny.unread.close'),
                    iconSize: 17,
                    tooltip: MaterialLocalizations.of(context).closeButtonTooltip,
                    onPressed: () => unread.count.value = 0,
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ),
    );
  }
}

class BunnyUnreadLine extends StatelessWidget {
  const BunnyUnreadLine({super.key});
  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.primary;
    final line = Expanded(child: Divider(color: color, thickness: 1));
    return Row(
      children: [
        line,
        Padding(
          padding: const EdgeInsets.all(8),
          child: Text(
            Localizations.localeOf(context).languageCode == 'zh' ? '新消息' : 'New messages',
            style: TextStyle(color: color, fontSize: 12),
          ),
        ),
        line,
      ],
    );
  }
}

/// For a distant jump, start two lazy slivers at the requested row. Neither
/// variable heights nor an estimated scroll extent require laying out the gap.
class BunnyChatList extends StatelessWidget {
  const BunnyChatList({
    super.key,
    required this.controller,
    required this.padding,
    required this.findChildIndexCallback,
    required this.itemCount,
    required this.itemBuilder,
    required this.pivot,
    this.reverse = true,
  });
  final ScrollController controller;
  final EdgeInsets padding;
  final int? Function(Key) findChildIndexCallback;
  final int itemCount;
  final IndexedWidgetBuilder itemBuilder;
  final Key? pivot;
  final bool reverse;
  @override
  Widget build(BuildContext context) {
    const physics = AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics());
    const dismiss = ScrollViewKeyboardDismissBehavior.onDrag;
    final split = pivot == null ? null : findChildIndexCallback(pivot!);
    if (split == null || split == 0) {
      return ListView.builder(
        controller: controller,
        reverse: reverse,
        physics: physics,
        keyboardDismissBehavior: dismiss,
        padding: padding,
        findChildIndexCallback: findChildIndexCallback,
        itemCount: itemCount,
        itemBuilder: itemBuilder,
      );
    }
    final center = pivot!;
    Widget side(bool forward) => SliverPadding(
      key: forward ? center : null,
      padding: padding.copyWith(
        top: forward == reverse ? padding.top : 0,
        bottom: forward == reverse ? 0 : padding.bottom,
      ),
      sliver: SliverList.builder(
        itemCount: forward ? itemCount - split : split,
        findChildIndexCallback: (key) {
          final i = findChildIndexCallback(key);
          if (i == null || (i >= split) != forward) return null;
          return forward ? i - split : split - 1 - i;
        },
        itemBuilder: (context, i) => itemBuilder(context, forward ? split + i : split - 1 - i),
      ),
    );
    return CustomScrollView(
      key: center,
      controller: controller,
      reverse: reverse,
      center: center,
      anchor: reverse ? .38 : .5,
      physics: physics,
      keyboardDismissBehavior: dismiss,
      slivers: [side(false), side(true)],
    );
  }
}
