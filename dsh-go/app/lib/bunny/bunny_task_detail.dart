// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import 'bunny_files.dart';
import 'bunny_home.dart';
import 'bunny_local_files.dart';
import 'bunny_attachments.dart';
import 'bunny_settings.dart';
import 'bunny_task_controls.dart';
import 'bunny_tasks.dart';
import 'bunny_theme.dart';
import 'bunny_motion.dart';
import 'bunny_timeline.dart';

/// Chat with a work model using the same composer and bubbles as the main
/// conversation. It shares the same taskId as the sidebar,
/// main chat cards, reports and notifications.
class BunnyTaskDetailPage extends StatefulWidget {
  const BunnyTaskDetailPage({
    super.key,
    required this.call,
    required this.sessionId,
    this.settings,
    this.initialSummary,
    this.focusRequest,
    this.client,
    this.picker,
    this.catalog,
    this.changePermission,
  });

  final BunnyClient? client;
  final BunnyPicker? picker;
  final BunnyData? catalog;
  final Future<void> Function(String)? changePermission;
  final BunnyTaskCall call;
  final String sessionId;
  final BunnySettings? settings;
  final BunnyTaskModel? initialSummary;
  final String? focusRequest;

  @override
  State<BunnyTaskDetailPage> createState() => _BunnyTaskDetailPageState();
}

class _BunnyTaskDetailPageState extends State<BunnyTaskDetailPage> {
  BunnyTaskModel? _task;
  final List<Map<String, dynamic>> _events = [];
  int _cursor = 0;
  bool _hasMore = false;
  int _olderThrough = 0;
  final _scroll = ScrollController();
  final _arrivals = BunnyArrivals();
  bool _loadedOnce = false;

  void _markNewEvents(List<BunnyData> events, BunnyTaskModel task) {
    if (_loadedOnce) {
      final pending = task.pendingRequest;
      if (pending != null && pending.requestId != _task?.pendingRequest?.requestId) {
        _arrivals.mark('pending:${pending.requestId}');
      }
      for (final event in events) {
        final previous = _task?.pendingRequest;
        if (previous != null && _matchesRequest(event, previous)) continue;
        if ((event['seq'] as int) > _cursor) _arrivals.mark('task:${event['seq']}');
      }
    }
    _loadedOnce = true;
  }

  void _followLatest([int attempts = 4]) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scroll.hasClients || _scroll.position.isScrollingNotifier.value) return;
      if (_scroll.position.extentAfter <= 1) return;
      _scroll.jumpTo(_scroll.position.maxScrollExtent);
      if (attempts > 1) _followLatest(attempts - 1);
    });
  }
  bool _loading = true;
  bool _loadingMore = false;
  bool _polling = false;
  Object? _error;
  Object? _moreError;
  int _generation = 0;
  Timer? _pollTimer;
  late final BunnyData _catalog = {...?widget.catalog};
  bool _appending = false;
  bool _stopping = false;
  String? _appendRequestId;
  String _appendRequestText = '';
  String? _actionError;
  final Set<String> _expandedTools = {};
  final Set<int> _expandedThinking = {};

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';

  void _toggleTool(String id) {
    setState(() {
      if (!_expandedTools.add(id)) _expandedTools.remove(id);
    });
  }

  void _toggleThinking(int seq) {
    setState(() {
      if (!_expandedThinking.add(seq)) _expandedThinking.remove(seq);
    });
  }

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
    _scroll.dispose();
    super.dispose();
  }

  bool _isActive(String state) => const {'queued', 'running', 'waiting_approval', 'waiting_answer'}.contains(state);
  bool _isCancelled(String state) => state == 'cancelled' || state == 'canceled';

  Future<void> _answerTaskRequest(String requestId, String text) async {
    await widget.call('task/answer', {'requestId': requestId, 'text': text});
    if (!mounted) return;
    await _load();
  }

  Future<void> _resolveTaskPermission(String requestId, String decision) async {
    await widget.call('task/permission', {'requestId': requestId, 'decision': decision});
    if (!mounted) return;
    await _load();
  }

  void _showActionError(String text) {
    if (!mounted) return;
    setState(() => _actionError = text);
  }

  Future<void> _openArtifact(BunnyTaskArtifact artifact) async {
    final id = artifact.artifactId.trim();
    if (id.isEmpty) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyFileViewerPage(call: widget.call, fileId: id),
      ),
    );
  }

  Future<void> _stopTask() async {
    final task = _task;
    if (task == null || _stopping) return;
    final zh = _zh;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        key: const Key('bunny.task.stop.dialog'),
        title: Text(zh ? '停止任务？' : 'Stop task?'),
        content: Text(zh ? '正在执行的工作会被中止，已生成的记录会保留。' : 'Active work will be aborted; existing records stay.'),
        actions: [
          TextButton(
            key: const Key('bunny.task.stop.cancel'),
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(zh ? '继续运行' : 'Keep running'),
          ),
          FilledButton(
            key: const Key('bunny.task.stop.confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(zh ? '停止' : 'Stop'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _stopping = true;
      _actionError = null;
    });
    try {
      await widget.call('task/stop', {'sessionId': widget.sessionId});
      if (!mounted) return;
      setState(() => _stopping = false);
      await _load();
    } catch (error) {
      if (!mounted) return;
      setState(() => _stopping = false);
      _showActionError(bunnyTaskErrorText(error, zh));
    }
  }

  Future<bool> _sendAppend(BunnyData payload) async {
    final task = _task;
    if (task == null || _appending) return false;
    final zh = _zh;
    final text = payload['text'] as String;
    final signature = jsonEncode(payload);
    if (text.isEmpty) return false;
    if (text.length > 16000) {
      _showActionError(zh ? '追加内容不能超过 16000 字' : 'Follow-up text must stay under 16000 characters');
      return false;
    }
    String requestId;
    if (_appendRequestId != null && _appendRequestText == signature) {
      requestId = _appendRequestId!;
    } else {
      requestId = 'ui-${DateTime.now().microsecondsSinceEpoch}';
      _appendRequestId = requestId;
      _appendRequestText = signature;
    }
    setState(() {
      _appending = true;
      _actionError = null;
    });
    try {
      final file = payload['file'];
      final fileId = file is Map ? file['fileId'] : null;
      if (fileId is String) {
        await const DeviceBunnyLocalFilePicker().reserveTask(fileId, '${widget.sessionId}:$requestId');
        if (!mounted) return false;
      }
      await widget.call('task/append', {'sessionId': widget.sessionId, ...payload, 'requestId': requestId});
      if (!mounted) return true;

      _appendRequestId = null;
      _appendRequestText = '';
      setState(() {
        _appending = false;
        _actionError = null;
      });
      await _load();
      return true;
    } catch (error) {
      if (!mounted) return false;
      setState(() => _appending = false);
      _showActionError(error is BunnyAttachmentException
          ? (zh ? '无法访问附件，请重新选择文件' : 'Attachment unavailable. Select the file again.')
          : bunnyTaskErrorText(error, zh));
      return false;
    }
  }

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
      var response = await widget.call('task', {'sessionId': widget.sessionId});
      var parsed = bunnyParseTaskPage(response, widget.sessionId, 0);
      final latest = (parsed['task'] as BunnyTaskModel).latestSeq;
      final older = parsed['hasMore'] == true && latest > 50 ? latest - 50 : 0;
      if (older > 0 && mounted && generation == _generation) {
        response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': older});
        parsed = bunnyParseTaskPage(response, widget.sessionId, older);
      }
      if (!mounted || generation != _generation) return;
      final task = parsed['task'] as BunnyTaskModel;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _markNewEvents(events, task);
        _task = task;
        _olderThrough = older;
        final raw = response['task'];
        if (raw is Map && raw['model'] is Map) _catalog['assistant'] = raw['model'];
        _events
          ..clear()
          ..addAll(events);
        _cursor = parsed['nextCursor'] as int;
        _hasMore = parsed['hasMore'] as bool;
        _loading = false;
        _error = null;
        _moreError = null;
      });
      if (widget.focusRequest != null && task.pendingRequest?.requestId == widget.focusRequest) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _scroll.hasClients) _scroll.jumpTo(0);
        });
      } else {
        _followLatest();
      }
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

  Future<void> _loadEarlier() async {
    if (_loading || _loadingMore || _olderThrough <= 0) return;
    final generation = _generation;
    final end = _olderThrough;
    final after = end > 50 ? end - 50 : 0;
    setState(() { _loadingMore = true; _moreError = null; });
    try {
      final response = await widget.call('task', {
        'sessionId': widget.sessionId, 'afterSeq': after, 'limit': end - after,
      });
      final parsed = bunnyParseTaskPage(response, widget.sessionId, after);
      if (!mounted || generation != _generation) return;
      final earlier = (parsed['events'] as List<BunnyData>).where((e) => (e['seq'] as int) <= end);
      setState(() {
        _events.insertAll(0, earlier);
        _olderThrough = after;
      });
    } catch (error) {
      if (mounted && generation == _generation) setState(() => _moreError = error);
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _loadingMore = false);
        _schedulePoll();
      }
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
      _markNewEvents(events, parsed['task'] as BunnyTaskModel);
      final follow = events.isNotEmpty && _scroll.hasClients && _scroll.position.extentAfter < 72;
      setState(() {
        _task = parsed['task'] as BunnyTaskModel;
        _events.addAll(events);
        _cursor = parsed['nextCursor'] as int;
        _hasMore = parsed['hasMore'] as bool;
      });
      if (follow) _followLatest();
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

  bool _isActionableRequest(BunnyTaskRequest request) {
    final pending = _task?.pendingRequest;
    if (pending == null || pending.requestId != request.requestId) return false;
    if (request.status == 'pending') return true;
    return request.kind == 'ask' && request.status == 'skipped';
  }

  bool _matchesRequest(BunnyData event, BunnyTaskRequest request) {
    if (event['type'] != 'request.created' || request.requestId.isEmpty) return false;
    final payload = event['payload'];
    if (payload is! Map) return false;
    final permission = payload['permission'];
    return payload['requestId'] == request.requestId ||
        (permission is Map && permission['requestId'] == request.requestId);
  }

  bool _pendingInTimeline(BunnyTaskRequest request) => _events.any((event) => _matchesRequest(event, request));

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final zh = _zh;
    final title = _task?.displayTitle(zh) ?? (zh ? '任务详情' : 'Task details');
    return BunnyHome(
      client: widget.client,
      picker: widget.picker,
      settings: widget.settings,
      taskChat: BunnyTaskChat(
        send: _sendAppend,
        showTime: _showFullTime,
        catalog: _catalog,
        changePermission: widget.changePermission,
        layout: (composer, bubble) => ScrollConfiguration(
            behavior: bunnyNoStretchScrollBehavior,
            child: Scaffold(
              appBar: AppBar(
                title: TextButton(
                  key: const Key('bunny.task.header'),
                  onPressed: _task == null ? null : () => showModalBottomSheet<void>(
                    context: context, showDragHandle: true, useSafeArea: true,
                    builder: (context) => SingleChildScrollView(child: _header(context, theme, zh, _task!)),
                  ),
                  child: Text(title, key: const Key('bunny.task.title'), maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
                actions: [
                  if (_task != null) _StateChip(state: _task!.state, zh: zh),
                  if (_task != null && _isActive(_task!.state))
                    IconButton(
                      key: const Key('bunny.task.stop'),
                      tooltip: zh ? '停止任务' : 'Stop task',
                      onPressed: _stopping ? null : _stopTask,
                      icon: const Icon(Icons.stop_circle_outlined),
                    ),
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
                        if (_actionError != null)
                          Text(_actionError!, key: const Key('bunny.task.actionError'), style: TextStyle(color: theme.colorScheme.error)),
                        Expanded(child: _body(context, theme, zh, bubble)),
                        if (_task != null && !_isCancelled(_task!.state)) composer,
                      ],
                    ),
                  ),
                ),
              ),
            ),
        ),
      ),
    );
  }

  Widget _requestCard(BunnyTaskRequest request, {bool pending = false}) {
    return BunnyTaskRequestCard(
      request: request,
      interactive: _isActionableRequest(request),
      pending: pending,
      showTime: _showFullTime,
      onAnswer: (text) => _answerTaskRequest(request.requestId, text),
      onPermission: (decision) => _resolveTaskPermission(request.requestId, decision),
    );
  }

  Widget _body(BuildContext context, ThemeData theme, bool zh, Widget Function(BunnyData) bubble) {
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
    final pinned = pending != null && pending.requestId == widget.focusRequest;
    final showPending = pending != null && (pinned || !_pendingInTimeline(pending));
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          if (_olderThrough > 0)
            TextButton(
              key: const Key('bunny.task.earlier'),
              onPressed: _loadingMore ? null : _loadEarlier,
              child: Text(zh ? '加载更早的消息' : 'Load earlier messages'),
            ),
          if (showPending) ...[
            const SizedBox(height: 10),
            _arrivals.wrap('pending:${pending.requestId}', _requestCard(pending, pending: true)),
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
          for (final item in items) if (!pinned || item.request?.requestId != widget.focusRequest) ...[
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
            if (item.kind == BunnyTaskItemKind.request || item.kind == BunnyTaskItemKind.message)
              _arrivals.wrap('task:${item.seq}', _timelineItem(context, item, zh, nowMs, bubble),
                  outgoing: item.role == 'user')
            else
              _timelineItem(context, item, zh, nowMs, bubble),
          ],
          if (task.state == 'running' && !_hasMore) const BunnyThinkingBubble(),
          if (_hasMore || _moreError != null)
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
                  if (_hasMore) FilledButton.tonal(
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

  Widget _timelineItem(BuildContext context, BunnyTaskTimelineItem item, bool zh, int nowMs, Widget Function(BunnyData) bubble) {
    return switch (item.kind) {
      BunnyTaskItemKind.message => KeyedSubtree(
        key: Key('bunny.task.message.${item.seq}'),
        child: bubble({...item.messageExtras, 'id': item.id, 'role': item.role, 'text': item.text, 'createdAtMs': item.createdAtMs}),
      ),
      BunnyTaskItemKind.thinking => _ThinkingCard(
        key: ValueKey('thinking-${item.seq}'),
        thinking: item.thinking!,
        seq: item.seq,
        zh: zh,
        expanded: _expandedThinking.contains(item.seq),
        onToggle: () => _toggleThinking(item.seq),
      ),
      BunnyTaskItemKind.tool => _ToolCard(
        key: ValueKey('tool-${item.tool?.toolCallId ?? item.id}'),
        tool: item.tool!,
        truncated: item.tool!.truncated,
        zh: zh,
        showTime: _showFullTime,
        expanded: _expandedTools.contains(item.tool!.toolCallId),
        onToggle: () => _toggleTool(item.tool!.toolCallId),
        onOpenArtifact: (artifact) => unawaited(_openArtifact(artifact)),
      ),
      BunnyTaskItemKind.request => _requestCard(item.request!),
      BunnyTaskItemKind.artifact => _ArtifactRow(
        artifact: item.artifact!,
        zh: zh,
        onOpen: () => unawaited(_openArtifact(item.artifact!)),
      ),
      BunnyTaskItemKind.stage => _StageRow(stage: item.stage!, zh: zh),
      BunnyTaskItemKind.terminal => _TerminalCard(terminal: item.terminal!, seq: item.seq, zh: zh),
    };
  }

  Widget _header(BuildContext context, ThemeData theme, bool zh, BunnyTaskModel task) {
    final colors = theme.colorScheme;
    final stateColor = bunnyTaskStateColor(context, task.state);
    return Container(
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
                  style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700, height: 1.3),
                ),
              ),
              const SizedBox(width: 10),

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
          if (task.scheduledAtMs > 0)
            _metaRow(context, Icons.event_repeat_rounded, zh ? '定时任务' : 'Scheduled for', bunnyFormatFullTime(context, task.scheduledAtMs)),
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

class _ToolCard extends StatelessWidget {
  const _ToolCard({
    super.key,
    required this.tool,
    required this.truncated,
    required this.zh,
    required this.showTime,
    required this.expanded,
    required this.onToggle,
    required this.onOpenArtifact,
  });
  final BunnyTaskToolCall tool;
  final bool truncated;
  final bool zh;
  final ValueChanged<int> showTime;
  final bool expanded;
  final VoidCallback onToggle;
  final ValueChanged<BunnyTaskArtifact> onOpenArtifact;

  Color _statusColor(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return switch (tool.status) {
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
    final statusColor = _statusColor(context);
    final statusLabel = bunnyTaskToolStatusLabel(tool.status, zh);
    final summary = bunnyToolResultSummary(tool, zh);
    final duration = bunnyTaskDurationLabel(tool.durationMs, zh);
    final sections = expanded ? bunnyToolDetailSections(tool, zh) : const <({String label, String value})>[];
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
              onTap: onToggle,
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
                          expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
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
                          if (truncated)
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
            if (expanded) ...[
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
                          child: _ArtifactLine(
                            key: Key('bunny.task.toolArtifact.${tool.toolCallId}.${artifact.artifactId}'),
                            artifact: artifact,
                            zh: zh,
                            onTap: () => onOpenArtifact(artifact),
                          ),
                        ),
                      const SizedBox(height: 5),
                    ],
                    if (truncated)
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
                    if (sections.isEmpty && tool.artifacts.isEmpty && !truncated)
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
  const _ArtifactLine({super.key, required this.artifact, required this.zh, this.onTap});
  final BunnyTaskArtifact artifact;
  final bool zh;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final name = artifact.name.trim().isNotEmpty ? artifact.name.trim() : artifact.artifactId;
    final parts = <String>[
      if (artifact.folder.trim().isNotEmpty) artifact.folder.trim(),
      if (artifact.size != null) bunnyTaskSizeLabel(artifact.size!),
      if (artifact.created) zh ? '新文件' : 'New file',
    ];
    final content = Row(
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
        if (onTap != null)
          Padding(
            padding: const EdgeInsets.only(left: 4, top: 1),
            child: Icon(Icons.chevron_right_rounded, size: 16, color: colors.onSurfaceVariant),
          ),
      ],
    );
    if (onTap == null) return content;
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: content,
      ),
    );
  }
}

class _ArtifactRow extends StatelessWidget {
  const _ArtifactRow({required this.artifact, required this.zh, required this.onOpen});
  final BunnyTaskArtifact artifact;
  final bool zh;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.artifact.${artifact.artifactId}'),
        decoration: BoxDecoration(
          color: colors.primaryContainer.withValues(alpha: .35),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: colors.outlineVariant),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onOpen,
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Icon(Icons.upload_file_rounded, size: 18, color: colors.primary),
                const SizedBox(width: 8),
                Expanded(child: _ArtifactLine(artifact: artifact, zh: zh)),
                Icon(Icons.chevron_right_rounded, size: 18, color: colors.onSurfaceVariant),
              ],
            ),
          ),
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

class _ThinkingCard extends StatelessWidget {
  const _ThinkingCard({
    super.key,
    required this.thinking,
    required this.seq,
    required this.zh,
    required this.expanded,
    required this.onToggle,
  });
  final BunnyTaskThinking thinking;
  final int seq;
  final bool zh;
  final bool expanded;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final text = thinking.text;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Container(
        key: Key('bunny.task.thinking.$seq'),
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
              key: Key('bunny.task.thinking.toggle.$seq'),
              onTap: onToggle,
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
                  if (thinking.truncated)
                    Container(
                      key: Key('bunny.task.thinking.truncated.$seq'),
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
                    expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                    size: 18,
                    color: colors.onSurfaceVariant,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 6),
            if (expanded)
              SelectableText(
                text,
                key: Key('bunny.task.thinking.full.$seq'),
                style: TextStyle(fontSize: 13, height: 1.45, color: colors.onSurface),
              )
            else
              Text(
                text,
                key: Key('bunny.task.thinking.preview.$seq'),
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
