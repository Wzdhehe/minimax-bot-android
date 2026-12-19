// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_art.dart';
import 'bunny_settings.dart';
import 'bunny_tasks.dart';

enum _TaskFilter { all, waiting, active, ended }

/// Read-only task directory shown in the phone drawer and pinned tablet
/// sidebar. Opening the sidebar never marks tasks read; only the detail page
/// advances the persisted seen sequence.
class BunnyTaskSidebar extends StatefulWidget {
  const BunnyTaskSidebar({
    super.key,
    required this.call,
    required this.settings,
    required this.onOpenTask,
    required this.onOpenLibrary,
    this.onHome,
    this.onSchedules,
    this.onNotes,
    this.onSpaces,
  });

  final BunnyTaskCall call;
  final BunnySettings settings;
  final Future<void> Function(BunnyTaskModel task) onOpenTask;
  final Future<void> Function() onOpenLibrary;
  final VoidCallback? onHome;
  final VoidCallback? onSchedules;
  final VoidCallback? onNotes;
  final VoidCallback? onSpaces;

  @override
  State<BunnyTaskSidebar> createState() => BunnyTaskSidebarState();
}

class BunnyTaskSidebarState extends State<BunnyTaskSidebar> {
  final _search = TextEditingController();
  List<BunnyTaskModel> _tasks = const [];
  Map<String, int> _seen = const {};
  Object? _error;
  bool _loading = false;
  bool _loaded = false;
  bool _hasMore = false;
  bool _archivedExpanded = false;
  int _archiveDays = 7;

  BunnyTaskGroup _group(BunnyTaskModel task) {
    final base = bunnyTaskGroupOf(task);
    if (base == BunnyTaskGroup.ended && _archiveDays > 0 && task.updatedAtMs > 0 &&
        DateTime.now().millisecondsSinceEpoch - task.updatedAtMs >= Duration(days: _archiveDays).inMilliseconds) {
      return BunnyTaskGroup.archived;
    }
    return base;
  }
  bool _openingTask = false;
  bool _openingLibrary = false;
  String _query = '';
  _TaskFilter _filter = _TaskFilter.all;
  int _generation = 0;

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _generation++;
    _search.dispose();
    super.dispose();
  }

  Future<void> reload() => _load();

  Future<void> _load() async {
    final generation = ++_generation;
    if (mounted) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    var seen = <String, int>{};
    try {
      seen = await widget.settings.readTaskSeenSeqs();
      _archiveDays = await widget.settings.archiveDays();
    } catch (_) {
      seen = <String, int>{};
    }
    try {
      final response = await widget.call('tasks');
      final rawTasks = response['tasks'];
      if (rawTasks is! List) throw const FormatException('tasks');
      final tasks = <BunnyTaskModel>[];
      final ids = <String>{};
      for (final raw in rawTasks) {
        final map = _taskMap(raw);
        if (map == null) throw const FormatException('task');
        final task = BunnyTaskModel.fromMap(map);
        if (ids.add(task.sessionId)) tasks.add(task);
      }
      if (!mounted || generation != _generation) return;
      setState(() {
        _tasks = tasks;
        _seen = seen;
        _loading = false;
        _loaded = true;
        _error = null;
        _hasMore = response['hasMore'] == true;
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loading = false;
        _loaded = true;
        _error = error;
      });
    }
  }

  Map<String, dynamic>? _taskMap(Object? raw) {
    if (raw is Map<String, dynamic>) return raw;
    if (raw is Map) {
      final result = <String, dynamic>{};
      raw.forEach((key, value) => result['$key'] = value);
      return result;
    }
    return null;
  }

  void _clearSearch() {
    _search.clear();
    setState(() => _query = '');
  }

  BunnyTaskGroup? _filterGroup(_TaskFilter filter) => switch (filter) {
    _TaskFilter.all => null,
    _TaskFilter.waiting => BunnyTaskGroup.waiting,
    _TaskFilter.active => BunnyTaskGroup.active,
    _TaskFilter.ended => BunnyTaskGroup.ended,
  };

  List<BunnyTaskModel> _visibleTasks(bool zh) {
    final group = _filterGroup(_filter);
    final query = _query.trim().toLowerCase();
    final result = <BunnyTaskModel>[];
    for (final task in _tasks) {
      if (group != null && bunnyTaskGroupOf(task) != group) continue;
      if (query.isNotEmpty) {
        final haystack = <String>[
          task.displayTitle(zh),
          bunnyTaskStateLabel(task.state, zh),
          task.spaceName ?? '',
          task.modelLabel ?? '',
          task.error == null ? '' : bunnyTaskRunErrorText(task.error!, zh),
          task.goal ?? '',
          task.userWords ?? '',
        ].join(' ').toLowerCase();
        if (!haystack.contains(query)) continue;
      }
      result.add(task);
    }
    result.sort((a, b) {
      final byTime = b.updatedAtMs.compareTo(a.updatedAtMs);
      if (byTime != 0) return byTime;
      return a.sessionId.compareTo(b.sessionId);
    });
    return result;
  }

  Future<void> _openTask(BunnyTaskModel task) async {
    if (_openingTask) return;
    _openingTask = true;
    try {
      await widget.onOpenTask(task);
      if (mounted) await _load();
    } finally {
      _openingTask = false;
    }
  }

  Future<void> _openLibrary() async {
    if (_openingLibrary) return;
    _openingLibrary = true;
    try {
      await widget.onOpenLibrary();
    } finally {
      _openingLibrary = false;
    }
  }

  String _filterLabel(_TaskFilter filter, bool zh) => switch (filter) {
    _TaskFilter.all => zh ? '全部' : 'All',
    _TaskFilter.waiting => zh ? '等你处理' : 'Needs you',
    _TaskFilter.active => zh ? '进行中' : 'Active',
    _TaskFilter.ended => zh ? '已结束' : 'Ended',
  };

  String _summaryFor(BunnyTaskModel task, bool zh) {
    final error = task.error;
    if (error != null && error.isNotEmpty) return bunnyTaskRunErrorText(error, zh);
    if (task.state == 'waiting_approval') return zh ? '等待你批准操作' : 'Waiting for your approval';
    if (task.state == 'waiting_answer') return zh ? '等待你回答问题' : 'Waiting for your answer';
    final parts = <String>[];
    if (task.spaceName != null && task.spaceName!.isNotEmpty) parts.add(task.spaceName!);
    if (task.modelLabel != null && task.modelLabel!.isNotEmpty) parts.add(task.modelLabel!);
    if (task.state == 'queued') parts.add(zh ? '等待工作槽空闲' : 'Waiting for a free task slot');
    if (task.state == 'running' && task.latestSeq > 0) {
      parts.add(zh ? '已记录 ${task.latestSeq} 条事件' : '${task.latestSeq} events recorded');
    }
    return parts.join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final zh = _zh;
    final waiting = _tasks.where((task) => bunnyTaskGroupOf(task) == BunnyTaskGroup.waiting).length;
    return Material(
      key: const Key('bunny.tasks.sidebar'),
      color: colors.surface,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 8, 8, 2),
            child: Column(
              children: [
                ListTile(
                  key: const Key('bunny.drawer.home'),
                  dense: true,
                  visualDensity: VisualDensity.compact,
                  selected: true,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                  leading: const BunnyArt(avatar: true),
                  title: const Text('Bunny', style: TextStyle(fontWeight: FontWeight.w600)),
                  trailing: widget.onSpaces == null ? null : TextButton.icon(
                    key: const Key('bunny.drawer.spaces'),
                    style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 6)),
                    icon: const Icon(Icons.folder_special_outlined, size: 18),
                    label: Text(lookupL10n(Localizations.localeOf(context)).bunnySpaces),
                    onPressed: widget.onSpaces,
                  ),
                  onTap: widget.onHome,
                ),
                ListTile(
                  key: const Key('bunny.drawer.library'),
                  dense: true,
                  visualDensity: VisualDensity.compact,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                  leading: const Icon(Icons.folder_outlined, size: 20),
                  title: Text(zh ? '资料空间' : 'Materials'),
                  trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.onSurfaceVariant),
                  onTap: _openLibrary,
                ),
                ListTile(
                  key: const Key('bunny.drawer.schedules'),
                  dense: true,
                  visualDensity: VisualDensity.compact,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                  leading: const Icon(Icons.schedule_rounded, size: 20),
                  title: Text(zh ? '定时任务' : 'Scheduled tasks'),
                  trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.onSurfaceVariant),
                  onTap: widget.onSchedules,
                ),
                if (widget.onNotes != null)
                  ListTile(
                    key: const Key('bunny.drawer.notes'),
                    dense: true,
                    visualDensity: VisualDensity.compact,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                    leading: const Icon(Icons.bookmarks_outlined, size: 20),
                    title: Text(lookupL10n(Localizations.localeOf(context)).bunnyNotesTitle),
                    trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.onSurfaceVariant),
                    onTap: widget.onNotes,
                  ),
              ],
            ),
          ),
          const Divider(height: 1),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 6, 2),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    zh ? '任务对话' : 'Task chats',
                    style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                  ),
                ),
                if (waiting > 0)
                  Container(
                    key: const Key('bunny.tasks.waitingCount'),
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                    decoration: BoxDecoration(
                      color: colors.tertiaryContainer,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      '$waiting',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onTertiaryContainer),
                    ),
                  ),
                IconButton(
                  key: const Key('bunny.tasks.refresh'),
                  tooltip: zh ? '刷新任务' : 'Refresh tasks',
                  visualDensity: VisualDensity.compact,
                  icon: const Icon(Icons.refresh_rounded, size: 20),
                  onPressed: _loading ? null : _load,
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
            child: TextField(
              key: const Key('bunny.tasks.search'),
              controller: _search,
              onChanged: (value) => setState(() => _query = value),
              style: const TextStyle(fontSize: 14),
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                isDense: true,
                hintText: zh ? '搜索任务对话' : 'Search task chats',
                prefixIcon: const Icon(Icons.search_rounded, size: 20),
                suffixIcon: _query.isEmpty
                    ? null
                    : IconButton(
                        key: const Key('bunny.tasks.search.clear'),
                        tooltip: zh ? '清除搜索' : 'Clear search',
                        icon: const Icon(Icons.close_rounded, size: 18),
                        onPressed: _clearSearch,
                      ),
                contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              ),
            ),
          ),
          SizedBox(
            height: 38,
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                children: [
                  for (final filter in _TaskFilter.values)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: ChoiceChip(
                        key: Key('bunny.tasks.filter.${filter.name}'),
                        label: Text(_filterLabel(filter, zh), style: const TextStyle(fontSize: 12)),
                        selected: _filter == filter,
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        onSelected: (_) => setState(() => _filter = filter),
                      ),
                    ),
                ],
              ),
            ),
          ),
          if (_error != null && _tasks.isNotEmpty)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.fromLTRB(12, 4, 12, 2),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: colors.errorContainer,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      bunnyTaskErrorText(_error!, zh),
                      style: TextStyle(fontSize: 12, color: colors.onErrorContainer),
                    ),
                  ),
                  TextButton(
                    key: const Key('bunny.tasks.retry'),
                    onPressed: _load,
                    child: Text(zh ? '重试' : 'Retry'),
                  ),
                ],
              ),
            ),
          if (_loading && _tasks.isNotEmpty) const LinearProgressIndicator(minHeight: 2),
          Expanded(child: _content(context, zh, colors)),
        ],
      ),
    );
  }

  Widget _content(BuildContext context, bool zh, ColorScheme colors) {
    if (_tasks.isEmpty && (_loading || !_loaded)) {
      return const Center(
        key: Key('bunny.tasks.loading'),
        child: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.4)),
      );
    }
    if (_tasks.isEmpty && _error != null) {
      return Center(
        key: const Key('bunny.tasks.error'),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.cloud_off_rounded, size: 32, color: colors.onSurfaceVariant),
              const SizedBox(height: 10),
              Text(
                bunnyTaskErrorText(_error!, zh),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant, height: 1.35),
              ),
              const SizedBox(height: 12),
              FilledButton.tonal(
                key: const Key('bunny.tasks.retry'),
                onPressed: _load,
                child: Text(zh ? '重试' : 'Retry'),
              ),
            ],
          ),
        ),
      );
    }
    if (_tasks.isEmpty) {
      return Center(
        key: const Key('bunny.tasks.empty'),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.task_alt_rounded, size: 34, color: colors.onSurfaceVariant.withValues(alpha: 0.75)),
              const SizedBox(height: 10),
              Text(
                zh ? '还没有任务对话' : 'No task chats yet',
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
              ),
              const SizedBox(height: 4),
              Text(
                zh ? '告诉 Bunny 要做的事，工作模型会在后台执行并显示在这里' : 'Ask Bunny to do something; background tasks will appear here',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant, height: 1.35),
              ),
            ],
          ),
        ),
      );
    }
    final tasks = _visibleTasks(zh);
    if (tasks.isEmpty) {
      return Center(
        key: const Key('bunny.tasks.noMatch'),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Text(
            zh ? '没有匹配的任务' : 'No matching tasks',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
          ),
        ),
      );
    }
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final grouped = <BunnyTaskGroup, List<BunnyTaskModel>>{
      for (final group in BunnyTaskGroup.values)
        group: tasks.where((task) => _group(task) == group).toList(),
    };
    final children = <Widget>[];
    for (final group in BunnyTaskGroup.values) {
      final items = grouped[group] ?? const <BunnyTaskModel>[];
      if (items.isEmpty) continue;
      final archived = group == BunnyTaskGroup.archived;
      children.add(_groupHeader(context, group, items.length, zh, colors, archived));
      if (archived && !_archivedExpanded && _query.trim().isEmpty && _filter == _TaskFilter.all) continue;
      for (final task in items) {
        children.add(_TaskTile(
          task: task,
          zh: zh,
          nowMs: nowMs,
          unread: task.latestSeq > (_seen[task.sessionId] ?? 0),
          summary: _summaryFor(task, zh),
          onTap: () => _openTask(task),
        ));
      }
    }
    if (_hasMore) {
      children.add(Padding(
        padding: const EdgeInsets.all(12),
        child: Text(
          zh ? '还有更早的任务未显示' : 'Older tasks are not shown',
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
        ),
      ));
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
        padding: const EdgeInsets.only(bottom: 12),
        children: children,
      ),
    );
  }

  Widget _groupHeader(
    BuildContext context,
    BunnyTaskGroup group,
    int count,
    bool zh,
    ColorScheme colors,
    bool archived,
  ) {
    final row = Padding(
      key: Key('bunny.tasks.group.${group.name}'),
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              '${bunnyTaskGroupLabel(group, zh)} · $count',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: .3,
                color: group == BunnyTaskGroup.waiting ? colors.tertiary : colors.onSurfaceVariant,
              ),
            ),
          ),
          if (archived)
            Icon(
              _archivedExpanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
              size: 18,
              color: colors.onSurfaceVariant,
            ),
        ],
      ),
    );
    if (!archived) return row;
    return InkWell(
      key: const Key('bunny.tasks.archived.toggle'),
      onTap: () => setState(() => _archivedExpanded = !_archivedExpanded),
      child: Row(children: [Expanded(child: row)]),
    );
  }
}

class _TaskTile extends StatelessWidget {
  const _TaskTile({
    required this.task,
    required this.zh,
    required this.nowMs,
    required this.unread,
    required this.summary,
    required this.onTap,
  });

  final BunnyTaskModel task;
  final bool zh;
  final int nowMs;
  final bool unread;
  final String summary;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final color = bunnyTaskStateColor(context, task.state);
    final relative = bunnyTaskRelativeTime(task.updatedAtMs, nowMs, zh);
    final stateLabel = bunnyTaskStateLabel(task.state, zh);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          key: Key('bunny.task.${task.sessionId}'),
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: _TaskStatusIcon(state: task.state, color: color, semanticLabel: stateLabel),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        task.displayTitle(zh),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          fontWeight: unread ? FontWeight.w700 : FontWeight.w600,
                          height: 1.25,
                        ),
                      ),
                      const SizedBox(height: 3),
                      Wrap(
                        spacing: 6,
                        runSpacing: 2,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text(
                            stateLabel,
                            key: Key('bunny.task.state.${task.sessionId}'),
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: color),
                          ),
                          if (relative.isNotEmpty)
                            Text(
                              '· $relative',
                              style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                            ),
                          if (task.spaceName != null && task.spaceName!.isNotEmpty)
                            Text(
                              '· ${task.spaceName}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                            ),
                        ],
                      ),
                      if (summary.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 3),
                          child: Text(
                            summary,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant, height: 1.3),
                          ),
                        ),
                    ],
                  ),
                ),
                if (unread)
                  Padding(
                    padding: const EdgeInsets.only(left: 8, top: 5),
                    child: Container(
                      key: Key('bunny.task.unread.${task.sessionId}'),
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(color: colors.primary, shape: BoxShape.circle),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _TaskStatusIcon extends StatelessWidget {
  const _TaskStatusIcon({required this.state, required this.color, required this.semanticLabel});
  final String state;
  final Color color;
  final String semanticLabel;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 22,
      height: 22,
      child: Center(
        child: state == 'running'
            ? _RunningDot(color: color, semanticLabel: semanticLabel)
            : Icon(bunnyTaskStateIcon(state), size: 19, color: color, semanticLabel: semanticLabel),
      ),
    );
  }
}

/// Breathing dot for a running task; reduced-motion mode uses a static icon.
class _RunningDot extends StatefulWidget {
  const _RunningDot({required this.color, required this.semanticLabel});
  final Color color;
  final String semanticLabel;

  @override
  State<_RunningDot> createState() => _RunningDotState();
}

class _RunningDotState extends State<_RunningDot> with SingleTickerProviderStateMixin {
  AnimationController? _controller;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduce = MediaQuery.disableAnimationsOf(context);
    if (reduce) {
      _controller?.dispose();
      _controller = null;
      return;
    }
    _controller ??= AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat(reverse: true);
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (controller == null) {
      return Icon(Icons.radio_button_checked_rounded, size: 19, color: widget.color, semanticLabel: widget.semanticLabel);
    }
    return Semantics(
      label: widget.semanticLabel,
      child: FadeTransition(
        opacity: Tween<double>(begin: .35, end: 1).animate(CurvedAnimation(parent: controller, curve: Curves.easeInOut)),
        child: Container(
          key: const Key('bunny.task.runningDot'),
          width: 10,
          height: 10,
          decoration: BoxDecoration(color: widget.color, shape: BoxShape.circle),
        ),
      ),
    );
  }
}
