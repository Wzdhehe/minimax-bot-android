// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';

import 'bunny_markdown.dart';
import 'bunny_settings.dart';
import 'bunny_tasks.dart';
import 'bunny_theme.dart';
import 'bunny_timeline.dart';

/// Read-only replay of one background task. It shares the same taskId as the
/// sidebar, main chat cards and notifications; actions that mutate or approve
/// a task are intentionally left for A4.
class BunnyTaskDetailPage extends StatefulWidget {
  const BunnyTaskDetailPage({
    super.key,
    required this.call,
    required this.sessionId,
    this.settings,
    this.initialSummary,
  });

  final BunnyTaskCall call;
  final String sessionId;
  final BunnySettings? settings;
  final BunnyTaskModel? initialSummary;

  @override
  State<BunnyTaskDetailPage> createState() => _BunnyTaskDetailPageState();
}

class _BunnyTaskDetailPageState extends State<BunnyTaskDetailPage> {
  BunnyTaskModel? _task;
  final List<Map<String, dynamic>> _events = [];
  int _cursor = 0;
  bool _hasMore = false;
  bool _loading = true;
  bool _loadingMore = false;
  bool _polling = false;
  Object? _error;
  Object? _moreError;
  int _generation = 0;
  Timer? _pollTimer;

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';

  @override
  void initState() {
    super.initState();
    _task = widget.initialSummary;
    unawaited(_load());
  }

  @override
  void dispose() {
    _generation++;
    _pollTimer?.cancel();
    super.dispose();
  }

  bool _isActive(String state) => const {'queued', 'running', 'waiting_approval', 'waiting_answer'}.contains(state);

  Future<void> _load() async {
    final generation = ++_generation;
    _pollTimer?.cancel();
    if (mounted) {
      setState(() {
        _loading = true;
        _loadingMore = false;
        _error = null;
        _moreError = null;
      });
    }
    try {
      final response = await widget.call('task', {'sessionId': widget.sessionId});
      final parsed = bunnyParseTaskPage(response, widget.sessionId, 0);
      if (!mounted || generation != _generation) return;
      final task = parsed['task'] as BunnyTaskModel;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _task = task;
        _events
          ..clear()
          ..addAll(events);
        _cursor = parsed['nextCursor'] as int;
        _hasMore = parsed['hasMore'] as bool;
        _loading = false;
        _error = null;
        _moreError = null;
      });
      await _markSeen();
      _schedulePoll();
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loading = false;
        _error = error;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loading || _loadingMore || _polling || !_hasMore) return;
    final generation = _generation;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': _cursor});
      final parsed = bunnyParseTaskPage(response, widget.sessionId, _cursor);
      if (!mounted || generation != _generation) return;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _task = parsed['task'] as BunnyTaskModel;
        _events.addAll(events);
        _cursor = parsed['nextCursor'] as int;
        _hasMore = parsed['hasMore'] as bool;
        _loadingMore = false;
        _moreError = null;
      });
      await _markSeen();
      _schedulePoll();
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loadingMore = false;
        _moreError = error;
      });
    }
  }

  Future<void> _markSeen() async {
    final task = _task;
    if (task == null) return;
    final seq = _hasMore ? _cursor : (task.latestSeq > _cursor ? task.latestSeq : _cursor);
    if (seq <= 0) return;
    await widget.settings?.writeTaskSeenSeq(widget.sessionId, seq);
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    final task = _task;
    if (!mounted || task == null || !_isActive(task.state)) return;
    _pollTimer = Timer(const Duration(seconds: 3), () {
      if (mounted) unawaited(_refreshTail());
    });
  }

  Future<void> _refreshTail() async {
    if (_polling || _loading || _loadingMore) return;
    final generation = _generation;
    _polling = true;
    try {
      final response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': _cursor});
      final parsed = bunnyParseTaskPage(response, widget.sessionId, _cursor);
      if (!mounted || generation != _generation) return;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _task = parsed['task'] as BunnyTaskModel;
        _events.addAll(events);
        _cursor = parsed['nextCursor'] as int;
        _hasMore = parsed['hasMore'] as bool;
      });
      await _markSeen();
    } catch (_) {
      // Keep the last good replay; the next one-shot poll retries while active.
    } finally {
      _polling = false;
    }
    if (mounted && generation == _generation) _schedulePoll();
  }

  void _showFullTime(int ms) {
    if (ms <= 0) return;
    final full = bunnyFormatFullTime(context, ms);
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (messenger == null) return;
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(full), duration: const Duration(seconds: 2)));
  }

  bool _pendingInTimeline(BunnyTaskRequest request) {
    final id = request.requestId;
    if (id.isEmpty) return false;
    for (final event in _events) {
      if (event['type'] != 'request.created') continue;
      final payload = event['payload'];
      if (payload is! Map) continue;
      if (payload['requestId'] == id) return true;
      final permission = payload['permission'];
      if (permission is Map && permission['requestId'] == id) return true;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final zh = _zh;
    final title = _task?.displayTitle(zh) ?? (zh ? '任务详情' : 'Task details');
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(
          title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
          actions: [
            IconButton(
              key: const Key('bunny.task.refresh'),
              tooltip: zh ? '刷新任务' : 'Refresh task',
              icon: const Icon(Icons.refresh_rounded),
              onPressed: _loading ? null : _load,
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: Column(
                children: [
                  if (_loading && _task != null) const LinearProgressIndicator(minHeight: 2),
                  Expanded(child: _body(context, theme, zh)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _body(BuildContext context, ThemeData theme, bool zh) {
    final task = _task;
    if (task == null && _loading) {
      return const Center(
        key: Key('bunny.task.loading'),
        child: SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 2.4)),
      );
    }
    if (task == null) {
      final colors = theme.colorScheme;
      return Center(
        key: const Key('bunny.task.error'),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.cloud_off_rounded, size: 36, color: colors.onSurfaceVariant),
              const SizedBox(height: 12),
              Text(
                bunnyTaskErrorText(_error ?? const FormatException(), zh),
                textAlign: TextAlign.center,
                style: TextStyle(color: colors.onSurfaceVariant, height: 1.4),
              ),
              const SizedBox(height: 14),
              FilledButton.tonal(
                key: const Key('bunny.task.retry'),
                onPressed: _load,
                child: Text(zh ? '重试' : 'Retry'),
              ),
            ],
          ),
        ),
      );
    }
    final colors = theme.colorScheme;
    final items = bunnyBuildTaskTimeline(_events);
    final marks = bunnyTimelineMarks([
      for (final item in items) {'id': item.id, 'createdAtMs': item.createdAtMs},
    ]);
    final pending = task.pendingRequest;
    final showPending = pending != null && !_pendingInTimeline(pending);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          _header(context, theme, zh, task),
          if (showPending) ...[
            const SizedBox(height: 10),
            _RequestCard(request: pending!, zh: zh, showTime: _showFullTime, pending: true),
          ],
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text(
                bunnyTaskErrorText(_error!, zh),
                key: const Key('bunny.task.refreshError'),
                style: TextStyle(fontSize: 12, color: colors.error),
              ),
            ),
          const SizedBox(height: 12),
          if (items.isEmpty && !_loading)
            Padding(
              key: const Key('bunny.task.timeline.empty'),
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Text(
                zh ? '还没有可显示的任务记录' : 'No task events recorded yet',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
              ),
            ),
          for (final item in items) ...[
            if (marks[item.id] != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Center(
                  child: Text(
                    bunnyFormatTimeMark(context, marks[item.id]!),
                    key: Key('bunny.task.time.${item.id}'),
                    style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant, fontWeight: FontWeight.w500),
                  ),
                ),
              ),
            _timelineItem(context, item, zh, nowMs),
          ],
          if (_hasMore || _loadingMore || _moreError != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Column(
                children: [
                  if (_moreError != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6),
                      child: Text(
                        bunnyTaskErrorText(_moreError!, zh),
                        key: const Key('bunny.task.loadMoreError'),
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 12, color: colors.error),
                      ),
                    ),
                  FilledButton.tonal(
                    key: const Key('bunny.task.loadMore'),
                    onPressed: _loadingMore ? null : _loadMore,
                    child: Text(_loadingMore ? (zh ? '加载中…' : 'Loading…') : (zh ? '加载更多' : 'Load more')),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _timelineItem(BuildContext context, BunnyTaskTimelineItem item, bool zh, int nowMs) {
    return switch (item.kind) {
      BunnyTaskItemKind.message => _MessageBubble(item: item, zh: zh, showTime: _showFullTime),
      BunnyTaskItemKind.thinking => _ThinkingCard(
        key: ValueKey('thinking-${item.seq}'),
        thinking: item.thinking!,
        seq: item.seq,
        zh: zh,
      ),
      BunnyTaskItemKind.tool => _ToolCard(
        key: ValueKey('tool-${item.tool?.toolCallId ?? item.id}'),
        tool: item.tool!,
        truncated: item.tool!.truncated,
        zh: zh,
        showTime: _showFullTime,
      ),
      BunnyTaskItemKind.request => _RequestCard(request: item.request!, zh: zh, showTime: _showFullTime),
      BunnyTaskItemKind.artifact => _ArtifactRow(artifact: item.artifact!, zh: zh),
      BunnyTaskItemKind.stage => _StageRow(stage: item.stage!, zh: zh),
      BunnyTaskItemKind.terminal => _TerminalCard(terminal: item.terminal!, seq: item.seq, zh: zh),
    };
  }

  Widget _header(BuildContext context, ThemeData theme, bool zh, BunnyTaskModel task) {
    final colors = theme.colorScheme;
    final stateColor = bunnyTaskStateColor(context, task.state);
    return Container(
      key: const Key('bunny.task.header'),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: colors.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Text(
                  task.displayTitle(zh),
                  key: const Key('bunny.task.title'),
                  style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700, height: 1.3),
                ),
              ),
              const SizedBox(width: 10),
              _StateChip(state: task.state, zh: zh),
            ],
          ),
          const SizedBox(height: 10),
          if (task.spaceName != null && task.spaceName!.isNotEmpty)
            _metaRow(context, Icons.folder_outlined, zh ? '资料空间' : 'Materials', task.spaceName!),
          _metaRow(
            context,
            Icons.memory_rounded,
            zh ? '工作模型' : 'Work model',
            task.modelLabel ??
                (task.modelError != null
                    ? bunnyTaskRunErrorText(task.modelError!, zh)
                    : (zh ? '未配置工作模型' : 'No work model configured')),
            color: task.modelLabel == null ? colors.onSurfaceVariant : null,
          ),
          if (task.error != null && task.error!.isNotEmpty)
            _metaRow(context, Icons.error_outline_rounded, zh ? '当前状态' : 'Current state',
                bunnyTaskRunErrorText(task.error!, zh), color: colors.error),
          if (task.assignedAtMs > 0)
            _metaRow(context, Icons.schedule_rounded, zh ? '派单时间' : 'Assigned', bunnyFormatFullTime(context, task.assignedAtMs)),
          if (task.userWords != null && task.userWords!.trim().isNotEmpty) ...[
            const SizedBox(height: 12),
            _headerSection(context, zh ? '原始要求' : 'Original request', task.userWords!),
          ],
          if (task.goal != null && task.goal!.trim().isNotEmpty) ...[
            const SizedBox(height: 10),
            _headerSection(context, zh ? '派单目标' : 'Task goal', task.goal!),
          ],
          const SizedBox(height: 10),
          Text(
            zh ? '完成标准' : 'Done when',
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant, letterSpacing: .2),
          ),
          const SizedBox(height: 4),
          if (task.doneWhen.isEmpty)
            Text(
              zh ? '未设置完成标准' : 'No completion criteria',
              style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
            )
          else
            for (final item in task.doneWhen)
              Padding(
                padding: const EdgeInsets.only(bottom: 3),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('• ', style: TextStyle(fontSize: 13, color: stateColor)),
                    Expanded(child: Text(item, style: const TextStyle(fontSize: 13, height: 1.4))),
                  ],
                ),
              ),
          if (task.completionReason != null && task.completionReason!.trim().isNotEmpty) ...[
            const SizedBox(height: 10),
            _headerSection(context, zh ? '结束说明' : 'Completion note', task.completionReason!),
          ],
        ],
      ),
    );
  }

  Widget _metaRow(BuildContext context, IconData icon, String label, String value, {Color? color}) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(icon, size: 15, color: colors.onSurfaceVariant),
          ),
          const SizedBox(width: 6),
          Text('$label：', style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant)),
          Expanded(
            child: Text(
              value,
              style: TextStyle(fontSize: 12, color: color ?? colors.onSurface, height: 1.35),
            ),
          ),
        ],
      ),
    );
  }

  Widget _headerSection(BuildContext context, String label, String text) {
    final colors = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant, letterSpacing: .2),
        ),
        const SizedBox(height: 4),
        SelectableText(text, style: const TextStyle(fontSize: 13, height: 1.45)),
      ],
    );
  }
}

class _StateChip extends StatelessWidget {
  const _StateChip({required this.state, required this.zh});
  final String state;
  final bool zh;

  @override
  Widget build(BuildContext context) {
    final color = bunnyTaskStateColor(context, state);
    return Container(
      key: const Key('bunny.task.state'),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: .14),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: .35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(bunnyTaskStateIcon(state), size: 14, color: color),
          const SizedBox(width: 5),
          Text(
            bunnyTaskStateLabel(state, zh),
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: color),
          ),
        ],
      ),
    );
  }
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({required this.item, required this.zh, required this.showTime});
  final BunnyTaskTimelineItem item;
  final bool zh;
  final ValueChanged<int> showTime;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final user = item.role == 'user';
    final text = item.text ?? '';
    final bubbleColor = user ? colors.primaryContainer : colors.surfaceContainerLow;
    final textColor = user ? colors.onPrimaryContainer : colors.onSurface;
    final radius = BorderRadius.only(
      topLeft: const Radius.circular(16),
      topRight: const Radius.circular(16),
      bottomLeft: Radius.circular(user ? 16 : 4),
      bottomRight: Radius.circular(user ? 4 : 16),
    );
    final bubble = ConstrainedBox(
      constraints: BoxConstraints(maxWidth: user ? 540 : 640),
      child: Material(
        color: bubbleColor,
        shape: RoundedRectangleBorder(borderRadius: radius, side: BorderSide(color: colors.outlineVariant.withValues(alpha: .6))),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: Key('bunny.task.message.${item.seq}'),
          onTap: item.createdAtMs > 0 ? () => showTime(item.createdAtMs) : null,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            child: user
                ? Text(text, style: theme.textTheme.bodyMedium?.copyWith(color: textColor, height: 1.45))
                : BunnyMarkdown(text: text, style: theme.textTheme.bodyMedium?.copyWith(color: textColor, height: 1.45)),
          ),
        ),
      ),
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Column(
        crossAxisAlignment: user ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(left: 4, right: 4, bottom: 3),
            child: Text(
              user ? (zh ? '你' : 'You') : (zh ? '工作模型' : 'Work model'),
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: colors.onSurfaceVariant),
            ),
          ),
          if (user) Align(alignment: Alignment.centerRight, child: bubble) else Align(alignment: Alignment.centerLeft, child: bubble),
        ],
      ),
    );
  }
}

class _ToolCard extends StatefulWidget {
  const _ToolCard({super.key, required this.tool, required this.truncated, required this.zh, required this.showTime});
  final BunnyTaskToolCall tool;
  final bool truncated;
  final bool zh;
  final ValueChanged<int> showTime;

  @override
  State<_ToolCard> createState() => _ToolCardState();
}

class _ToolCardState extends State<_ToolCard> {
  bool _expanded = false;

  Color _statusColor(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return switch (widget.tool.status) {
      'completed' => Theme.of(context).brightness == Brightness.dark ? const Color(0xFF4ADE80) : const Color(0xFF15803D),
      'failed' || 'denied' => colors.error,
      'awaiting_user' || 'awaiting_approval' => colors.tertiary,
      'running' || 'in_progress' => colors.primary,
      _ => colors.onSurfaceVariant,
    };
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final tool = widget.tool;
    final zh = widget.zh;
    final statusColor = _statusColor(context);
    final statusLabel = bunnyTaskToolStatusLabel(tool.status, zh);
    final summary = bunnyToolResultSummary(tool, zh);
    final duration = bunnyTaskDurationLabel(tool.durationMs, zh);
    final sections = _expanded ? bunnyToolDetailSections(tool, zh) : const <({String label, String value})>[];
    final title = tool.name.isEmpty ? (zh ? '工具调用' : 'Tool call') : tool.name;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.tool.${tool.toolCallId}'),
        decoration: BoxDecoration(
          color: colors.surfaceContainerLow,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: colors.outlineVariant),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              key: Key('bunny.task.tool.toggle.${tool.toolCallId}'),
              onTap: () => setState(() => _expanded = !_expanded),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(bunnyTaskToolIcon(tool.name), size: 18, color: colors.onSurfaceVariant),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                          decoration: BoxDecoration(
                            color: statusColor.withValues(alpha: .12),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            statusLabel,
                            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: statusColor),
                          ),
                        ),
                        Icon(
                          _expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                          size: 20,
                          color: colors.onSurfaceVariant,
                        ),
                      ],
                    ),
                    const SizedBox(height: 5),
                    Padding(
                      padding: const EdgeInsets.only(left: 26, right: 4),
                      child: Wrap(
                        spacing: 8,
                        runSpacing: 3,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          if (duration.isNotEmpty)
                            Tooltip(
                              message: tool.createdAtMs > 0 ? bunnyFormatFullTime(context, tool.createdAtMs) : duration,
                              child: Text(duration, style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
                            ),
                          if (widget.truncated)
                            Text(
                              zh ? '已截断' : 'Truncated',
                              key: Key('bunny.task.tool.truncated.${tool.toolCallId}'),
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: colors.onSurfaceVariant),
                            ),
                          if (tool.replayed)
                            Text(
                              zh ? '已重放' : 'Replayed',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: colors.onSurfaceVariant),
                            ),
                          if (summary.isNotEmpty)
                            Text(
                              summary,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (_expanded) ...[
              const Divider(height: 1),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (final section in sections) ...[
                      Text(
                        section.label,
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant),
                      ),
                      const SizedBox(height: 4),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: colors.surfaceContainerHigh,
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: SelectableText(
                          section.value,
                          style: const TextStyle(fontSize: 12, height: 1.4, fontFamily: 'monospace'),
                        ),
                      ),
                      const SizedBox(height: 9),
                    ],
                    if (tool.artifacts.isNotEmpty) ...[
                      Text(
                        zh ? '产物' : 'Artifacts',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant),
                      ),
                      const SizedBox(height: 4),
                      for (final artifact in tool.artifacts)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 5),
                          child: _ArtifactLine(artifact: artifact, zh: zh),
                        ),
                      const SizedBox(height: 5),
                    ],
                    if (widget.truncated)
                      Row(
                        children: [
                          Icon(Icons.info_outline_rounded, size: 14, color: colors.onSurfaceVariant),
                          const SizedBox(width: 5),
                          Expanded(
                            child: Text(
                              zh ? '内容过长，仅显示保存的前段' : 'Content was truncated to the saved prefix',
                              style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
                            ),
                          ),
                        ],
                      ),
                    if (sections.isEmpty && tool.artifacts.isEmpty && !widget.truncated)
                      Text(
                        zh ? '没有可显示的工具详情' : 'No tool details to show',
                        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                      ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ArtifactLine extends StatelessWidget {
  const _ArtifactLine({required this.artifact, required this.zh});
  final BunnyTaskArtifact artifact;
  final bool zh;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final name = artifact.name.trim().isNotEmpty ? artifact.name.trim() : artifact.artifactId;
    final parts = <String>[
      if (artifact.folder.trim().isNotEmpty) artifact.folder.trim(),
      if (artifact.size != null) bunnyTaskSizeLabel(artifact.size!),
      if (artifact.created) zh ? '新文件' : 'New file',
    ];
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 1),
          child: Icon(Icons.upload_file_rounded, size: 15, color: colors.primary),
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(name, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              if (parts.isNotEmpty)
                Text(parts.join(' · '), style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
            ],
          ),
        ),
      ],
    );
  }
}

class _RequestCard extends StatelessWidget {
  const _RequestCard({
    required this.request,
    required this.zh,
    required this.showTime,
    this.pending = false,
  });

  final BunnyTaskRequest request;
  final bool zh;
  final ValueChanged<int> showTime;
  final bool pending;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final isPermission = request.kind == 'permission';
    final status = request.status;
    final statusColor = status == 'pending'
        ? colors.tertiary
        : status == 'answered'
            ? colors.primary
            : colors.onSurfaceVariant;
    final statusLabel = bunnyTaskRequestStatusLabel(request, zh);
    final time = request.createdAtMs;
    final steps = request.steps;
    final question = request.question;
    return Padding(
      padding: EdgeInsets.only(top: pending ? 0 : 5, bottom: 5),
      child: Container(
        key: Key('bunny.task.request.${request.requestId}'),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: colors.surfaceContainerLow,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: pending ? colors.tertiary.withValues(alpha: .45) : colors.outlineVariant),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  isPermission ? Icons.shield_outlined : Icons.help_outline_rounded,
                  size: 18,
                  color: statusColor,
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    isPermission ? (zh ? '授权请求' : 'Approval request') : (zh ? '需要你回答' : 'Question for you'),
                    style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: .12),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    statusLabel,
                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: statusColor),
                  ),
                ),
              ],
            ),
            if (time > 0)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: InkWell(
                  key: Key('bunny.task.request.time.${request.requestId}'),
                  onTap: () => showTime(time),
                  child: Text(
                    bunnyFormatFullTime(context, time),
                    style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
                  ),
                ),
              ),
            if (steps.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final step in steps) ...[
                Text(step.question, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, height: 1.4)),
                if (step.multiple)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(zh ? '可选择多项' : 'Multiple choices', style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
                  ),
                const SizedBox(height: 4),
                for (final option in step.options)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Icon(
                            step.multiple ? Icons.check_box_outline_blank_rounded : Icons.radio_button_unchecked_rounded,
                            size: 15,
                            color: colors.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(option.label, style: const TextStyle(fontSize: 13)),
                              if (option.description != null)
                                Text(option.description!, style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant, height: 1.35)),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                const SizedBox(height: 4),
              ],
            ] else if (question != null && question.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(question, style: const TextStyle(fontSize: 13, height: 1.4)),
            ],
            if (isPermission) ...[
              const SizedBox(height: 8),
              _infoLine(context, zh ? '操作' : 'Action', request.permissionAction ?? '—'),
              if (request.permissionRisk != null)
                _infoLine(
                  context,
                  zh ? '风险' : 'Risk',
                  request.permissionRisk == 'high' ? (zh ? '高风险' : 'High risk') : (zh ? '普通风险' : 'Normal risk'),
                ),
            ],
            if (request.answer != null && request.answer!.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(zh ? '回答' : 'Answer', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant)),
              const SizedBox(height: 3),
              SelectableText(request.answer!, style: const TextStyle(fontSize: 13, height: 1.4)),
            ],
            if (request.decision != null || request.outcome != null) ...[
              const SizedBox(height: 8),
              Text(
                request.outcome == 'denied'
                    ? (zh ? '结果：已拒绝，未执行' : 'Outcome: denied, not executed')
                    : request.decision == 'deny'
                        ? (zh ? '结果：已拒绝' : 'Outcome: denied')
                        : (zh ? '结果：已允许' : 'Outcome: allowed'),
                style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _infoLine(BuildContext context, String label, String value) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('$label：', style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant)),
          Expanded(child: Text(value, style: const TextStyle(fontSize: 12, height: 1.35))),
        ],
      ),
    );
  }
}

class _ArtifactRow extends StatelessWidget {
  const _ArtifactRow({required this.artifact, required this.zh});
  final BunnyTaskArtifact artifact;
  final bool zh;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final name = artifact.name.trim().isNotEmpty ? artifact.name.trim() : artifact.artifactId;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.artifact.${artifact.artifactId}'),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: colors.primaryContainer.withValues(alpha: .35),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: colors.outlineVariant),
        ),
        child: Row(
          children: [
            Icon(Icons.upload_file_rounded, size: 18, color: colors.primary),
            const SizedBox(width: 8),
            Expanded(child: _ArtifactLine(artifact: artifact, zh: zh)),
          ],
        ),
      ),
    );
  }
}

class _StageRow extends StatelessWidget {
  const _StageRow({required this.stage, required this.zh});
  final BunnyTaskStage stage;
  final bool zh;

  String _statusLabel(bool zh) => switch (stage.status) {
    'running' => zh ? '进行中' : 'Running',
    'completed' => zh ? '已完成' : 'Completed',
    'failed' => zh ? '失败' : 'Failed',
    'aborted' || 'stopped' => zh ? '已停止' : 'Stopped',
    'cancelled' || 'canceled' => zh ? '已取消' : 'Cancelled',
    _ => zh ? '已结束' : 'Finished',
  };

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final duration = bunnyTaskDurationLabel(stage.durationMs, zh);
    final error = stage.error;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            key: Key('bunny.task.stage.${stage.roundId ?? stage.seq}'),
            children: [
              Icon(Icons.sync_rounded, size: 15, color: colors.onSurfaceVariant),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '${bunnyRoundKindLabel(stage.kind, zh)} · ${_statusLabel(zh)}',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: colors.onSurfaceVariant),
                ),
              ),
              if (duration.isNotEmpty)
                Text(duration, style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
            ],
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(left: 21, top: 2),
              child: Text(
                bunnyTaskRunErrorText(error, zh),
                style: TextStyle(fontSize: 11, color: colors.error),
              ),
            ),
        ],
      ),
    );
  }
}

class _ThinkingCard extends StatefulWidget {
  const _ThinkingCard({super.key, required this.thinking, required this.seq, required this.zh});
  final BunnyTaskThinking thinking;
  final int seq;
  final bool zh;

  @override
  State<_ThinkingCard> createState() => _ThinkingCardState();
}

class _ThinkingCardState extends State<_ThinkingCard> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final zh = widget.zh;
    final text = widget.thinking.text;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.thinking.${widget.seq}'),
        padding: const EdgeInsets.fromLTRB(12, 9, 12, 10),
        decoration: BoxDecoration(
          color: colors.surfaceContainerLow,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: colors.outlineVariant),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              key: Key('bunny.task.thinking.toggle.${widget.seq}'),
              onTap: () => setState(() => _expanded = !_expanded),
              child: Row(
                children: [
                  Icon(Icons.psychology_outlined, size: 16, color: colors.onSurfaceVariant),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      zh ? '思考摘要' : 'Thinking summary',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: colors.onSurfaceVariant),
                    ),
                  ),
                  if (widget.thinking.truncated)
                    Container(
                      key: Key('bunny.task.thinking.truncated.${widget.seq}'),
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                      decoration: BoxDecoration(
                        color: colors.tertiary.withValues(alpha: .12),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        zh ? '已截断' : 'Truncated',
                        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: colors.tertiary),
                      ),
                    ),
                  const SizedBox(width: 4),
                  Icon(
                    _expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                    size: 18,
                    color: colors.onSurfaceVariant,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 6),
            if (_expanded)
              SelectableText(
                text,
                key: Key('bunny.task.thinking.full.${widget.seq}'),
                style: TextStyle(fontSize: 13, height: 1.45, color: colors.onSurface),
              )
            else
              Text(
                text,
                key: Key('bunny.task.thinking.preview.${widget.seq}'),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 13, height: 1.45, color: colors.onSurfaceVariant),
              ),
          ],
        ),
      ),
    );
  }
}

class _TerminalCard extends StatelessWidget {
  const _TerminalCard({required this.terminal, required this.seq, required this.zh});
  final BunnyTaskTerminal terminal;
  final int seq;
  final bool zh;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final state = terminal.state;
    final color = bunnyTaskStateColor(context, state);
    final label = bunnyTaskStateLabel(state, zh);
    final error = terminal.error;
    final reason = terminal.reason;
    final reasonText = switch (reason) {
      'user' => zh ? '由你停止' : 'Stopped by you',
      'official' || 'cancelled' => zh ? '任务已同步取消' : 'Cancelled with the task state',
      _ => null,
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.terminal.$seq'),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: color.withValues(alpha: .08),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: color.withValues(alpha: .3)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(bunnyTaskStateIcon(state), size: 17, color: color),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    zh ? '任务$label' : 'Task $label',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: color),
                  ),
                ),
                if (terminal.recovered)
                  Text(
                    zh ? '重启后恢复' : 'Recovered',
                    style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
                  ),
              ],
            ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.only(left: 24, top: 4),
                child: Text(
                  bunnyTaskRunErrorText(error, zh),
                  style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant, height: 1.35),
                ),
              ),
            if (reasonText != null)
              Padding(
                padding: const EdgeInsets.only(left: 24, top: 4),
                child: Text(
                  reasonText,
                  style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
