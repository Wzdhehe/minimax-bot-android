// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'bunny_permission_panel.dart';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'bunny_poll_policy.dart';

import 'bunny_files.dart';
import 'bunny_execution.dart';
import 'bunny_home.dart';
import 'bunny_chat_interactions.dart';
import 'plugin_compat/composer_picker.dart';
import 'bunny_performance.dart';
import 'bunny_diagnostics.dart';
import 'bunny_history.dart';
import '../l10n/l10n.dart';
import 'bunny_local_files.dart';
import 'bunny_attachments.dart';
import 'ubuntu/inputs.dart';
import 'bunny_settings.dart';
import 'bunny_task_controls.dart';
import 'bunny_tasks.dart';
import 'bunny_workbench.dart';
import 'bunny_task_todos.dart';
import 'bunny_browser.dart';
import 'bunny_spaces.dart';
import 'bunny_theme.dart';
import 'bunny_motion.dart';
import 'bunny_timeline.dart';

part 'bunny_task_activity.dart';
part 'bunny_task_rows.dart';
part 'bunny_queue.dart';

/// Chat with a work model using the same composer and bubbles as the main
/// conversation. It shares the same taskId as the sidebar,
/// main chat cards, reports and notifications.
class BunnyTaskDetailPage extends StatefulWidget {
  const BunnyTaskDetailPage({
    super.key,
    required this.call,
    required this.sessionId,
    this.onQuoteTask,
    this.onLocateMessage,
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
  final BunnyQuoteTask? onQuoteTask;
  final ValueChanged<String>? onLocateMessage;
  final BunnyTaskCall call;
  final String sessionId;
  final BunnySettings? settings;
  final BunnyTaskModel? initialSummary;
  final String? focusRequest;

  @override
  State<BunnyTaskDetailPage> createState() => _BunnyTaskDetailPageState();
}

class _BunnyTaskDetailPageState extends State<BunnyTaskDetailPage> with WidgetsBindingObserver {
  BunnyTaskModel? _task;
  final List<Map<String, dynamic>> _events = [];
  int _cursor = 0;
  bool _hasMore = false;
  int _olderThrough = 0;
  final _scroll = ScrollController();
  final _showBottom = ValueNotifier(false);
  _TaskRows? _rows;

  final _unread = BunnyUnread();
  final _anchors = <String, BuildContext>{};
  final _highlight = ValueNotifier<String?>(null);
  Timer? _clearHighlight;
  int _seek = 0;

  Future<void> _locateTaskMessage(String id) async {
    final ticket = ++_seek;
    // Jump through the lazy list using only currently mounted anchors.
    for (var attempt = 0; attempt < 32; attempt++) {
      if (!mounted || ticket != _seek || !_scroll.hasClients) return;
      final anchor = _anchors[id];
      if (anchor != null && anchor.mounted) {
        await Scrollable.ensureVisible(anchor, alignment: .4);
        if (!mounted || ticket != _seek) return;
        _highlight.value = id;
        _clearHighlight?.cancel();
        _clearHighlight = Timer(const Duration(milliseconds: 1600), () => _highlight.value = null);
        if (_unread.boundary.value == id) _unread.count.value = 0;
        return;
      }
      final rows = _rows?.rows;
      if (rows == null || rows.isEmpty) break;
      final index = rows.indexWhere((row) => row.item.id == id);
      if (index < 0) break;
      final pos = _scroll.position;
      final current = rows.indexWhere((row) => _anchors.containsKey(row.item.id));
      final offset = attempt == 0 || current < 0
          ? pos.maxScrollExtent * index / rows.length
          : pos.pixels + (index < current ? -1 : 1) * pos.viewportDimension * .8;
      _scroll.jumpTo(offset.clamp(0.0, pos.maxScrollExtent).toDouble());
      await WidgetsBinding.instance.endOfFrame;
    }
    if (mounted && ticket == _seek) _showActionError(_zh ? '未找到原消息' : 'Message unavailable');
  }

  void _trackBottom() {
    if (_scroll.hasClients && _scroll.position.hasContentDimensions &&
        _scroll.position.extentAfter <= 1 && _unread.boundary.value != null) _unread.clear();
    _showBottom.value = _scroll.hasClients && _scroll.position.hasContentDimensions &&
        _scroll.position.extentAfter >= 180;
  }
  final _arrivals = BunnyArrivals();
  bool _loadedOnce = false;
  final _phonePrompts = BunnyPhonePrompts();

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
  final _tailPace = BunnyPollPace();
  final _tailSnapshot = BunnyPollSnapshot();
  bool _hidden = false;
  bool _covered = false;
  int _visibilityEpoch = 0;
  bool _tailDue = false;
  bool _reloadDue = true;
  bool _readingPage = false;

  void _resumeReads() {
    if (!mounted || _hidden || _covered || _readingPage) return;
    if (_reloadDue) {
      unawaited(_load());
    } else {
      _schedulePoll(immediate: true);
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final covered = !TickerMode.valuesOf(context).enabled;
    if (covered == _covered) {
      if (_reloadDue && !_readingPage) _resumeReads();
      return;
    }
    _covered = covered;
    _visibilityEpoch++;
    _pollTimer?.cancel();
    _resumeReads();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden || state == AppLifecycleState.paused) {
      _hidden = true;
      _visibilityEpoch++;
      _pollTimer?.cancel();
    } else if (state == AppLifecycleState.resumed && _hidden) {
      _hidden = false;
      _tailPace.observe(changed: true);
      _resumeReads();
    }
  }

  final _todos = BunnyTodoFeed();
  bool _observeTail(BunnyData response, BunnyData parsed) {
    _todos.accept(parsed['task'] as BunnyTaskModel, cleared: response['task']['todoTotal'] == 0);
    // Do not invalidate message widgets for a checklist or timestamp change.
    final task = Map.of(response['task'] as Map)
      ..remove('todos')
      ..remove('todoCompleted')
      ..remove('todoCurrent')
      ..remove('todoTotal')
      ..remove('updatedAtMs');
    return _tailSnapshot.update([
      task, response['widgetsEnabled'], parsed['live'], parsed['nextCursor'], parsed['hasMore'],
    ]);
  }
  final _widgetDraft = ValueNotifier<String?>(null);
  void _visualState(BunnyData response){
    _catalog['widgetSession']=widget.sessionId;
    _catalog['widgetsEnabled']=response['widgetsEnabled']==true;
    _widgetDraft.value = response['widgetDraft'] as String?;
  }
  late final BunnyData _catalog = {...?widget.catalog};
  bool _appending = false;
  bool _stopping = false;
  String? _appendRequestId;
  String _appendRequestText = '';
  String? _actionError;
  final _timeline = ValueNotifier<List<BunnyTaskTimelineItem>>([]);
  BunnyData? _live;

  void _updateTail(BunnyData parsed, {bool eventsChanged = true}) {
    _cursor = parsed['nextCursor'] as int;
    _hasMore = parsed['hasMore'] as bool;
    final hadLive = _live != null;
    _live = parsed['live'] as BunnyData?;
    // Draft, queue or task metadata alone cannot change persisted rows.
    if (eventsChanged || hadLive || _live != null) _rebuildTimeline();
  }

  void _rebuildTimeline() {
    _timeline.value = bunnyBuildTaskTimeline([..._events, ?_live]);
  }

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_trackBottom);
    _browserTask = BunnyBrowser.state.value?['task'] as String?;
    BunnyBrowser.watch();
    BunnyBrowser.state.addListener(_browserChanged);
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _hidden = lifecycle == AppLifecycleState.hidden || lifecycle == AppLifecycleState.paused;
    _task = widget.initialSummary;
    if (_task != null) _todos.accept(_task!);
    // didChangeDependencies first resolves TickerMode, including stacked tabs.
  }

  String? _browserTask;
  void _browserChanged() {
    final task = BunnyBrowser.state.value?['task'] as String?;
    if (!mounted || _browserTask == task) return;
    setState(() => _browserTask = task);
    if (task == widget.sessionId) _followLatest();
  }

  @override
  void dispose() {
    BunnyBrowser.state.removeListener(_browserChanged);
    _generation++;
    _pollTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _clearHighlight?.cancel();
    _highlight.dispose();
    _unread.dispose();
    _todos.dispose();
    _widgetDraft.dispose();
    _timeline.dispose();
    _scroll.dispose();
    _showBottom.dispose();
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
    final request = _task?.pendingRequest;
    if (request == null || request.requestId != requestId || request.sessionId != widget.sessionId) {
      throw StateError('permission_closed');
    }
    await decideTaskPermission(widget.call, request, decision);
    if (mounted) unawaited(_load());
  }

  void _showActionError(String text) {
    if (!mounted) return;
    setState(() => _actionError = text);
  }

  Future<void> _openArtifact(BunnyTaskArtifact artifact) async {
    await _openFile(artifact.artifactId.trim());
  }

  Future<void> _openFile(String id) async {
    if (id.isEmpty) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyFileViewerPage(call: widget.call, fileId: id),
      ),
    );
  }

  Future<void> _sharedFiles(String project) async {
    await Navigator.of(context).push(BunnySlideRoute<void>(
      builder: (_) => BunnySpacesPage(
        onQuoteTask: widget.onQuoteTask, onLocateMessage: widget.onLocateMessage,
        call: widget.call, focusId: project, filesOnly: true,
        openFile: _openFile,
        openTask: (id) async {
          await Navigator.push(context, BunnySlideRoute<void>(builder: (_) =>
            BunnyTaskDetailPage(onQuoteTask: widget.onQuoteTask, onLocateMessage: widget.onLocateMessage,
                call: widget.call, sessionId: id, settings: widget.settings, client: widget.client)));
        },
      ),
    ));
  }

  Future<void> _stopTask({bool advance = false, int index = 0, BunnyTaskModel? displayed}) async {
    final task = displayed ?? _task;
    final version = task?.interruptVersion;
    if (task == null || version == null || _stopping || _appending) return;
    final zh = _zh;
    final labels = lookupL10n(Localizations.localeOf(context));
    if (!advance) {
      final queued = task.queuedMessages.length;
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          key: const Key('bunny.task.stop.dialog'),
          title: Text(labels.bunnyWorkspaceStopTitle),
          content: Text(
            [
              labels.bunnyWorkspaceStopHint,
              if (queued > 0) zh ? '待发要求将暂停，恢复发送后才执行。' : 'Queued instructions will wait for you to resume them.',
              if (task.pendingRequest != null) labels.bunnyWorkspaceCloseRequest,
            ].join('\n'),
          ),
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
    }
    setState(() {
      _stopping = true;
      _actionError = null;
    });
    try {
      await widget.call('task/stop', {'sessionId': widget.sessionId, 'version': version, 'advance': advance, if (index != 0) 'index': index})
          .timeout(const Duration(seconds: 12));
      try {
        await BunnyBrowser.closeTask(widget.sessionId).timeout(const Duration(seconds: 5));
      } catch (_) {
        if (mounted) _showActionError(zh ? '请核对浏览器是否已关闭' : 'Check whether the browser closed');
      }
      if (mounted) unawaited(_load());
    } on TimeoutException {
      if (!mounted) return;
      unawaited(_load());
      _showActionError(zh ? '停止结果未确认，请刷新核对' : 'Stop not confirmed. Refresh to check.');
    } on BunnyConflictException {
      if (!mounted) return;
      await _load();
      if (mounted) _showActionError(labels.bunnyWorkspaceChanged);
    } catch (error) {
      if (mounted) _showActionError(bunnyTaskErrorText(error, zh));
    } finally {
      if (mounted) setState(() => _stopping = false);
    }
  }

  late final _preferences = widget.settings ?? BunnySettings();

  Future<void> _queueAction(BunnyTaskModel task, int index, String op, bool Function(BunnyData?) restore, [int? to]) async {
    if (_stopping || _appending || task.interruptVersion == null) return;
    final labels = lookupL10n(Localizations.localeOf(context));
    if (op == 'edit' && !restore(null)) {
      _showActionError(labels.bunnyPrefDraftBusy);
      return;
    }
    setState(() {
      _stopping = true;
      _actionError = null;
    });
    try {
      final result = await widget.call('task/stop', {
        'sessionId': widget.sessionId, 'version': task.interruptVersion,
        'op': op, 'index': index, 'to': ?to,
      }).timeout(const Duration(seconds: 12));
      if (!mounted) return;
      if (op == 'edit') {
        restore(result);
        if (result['file'] != null) _showActionError(labels.bunnyPrefReselect);
      }
      // Keep previously loaded pages and the reader's scroll position. A
      // concurrent poll may still be serving the pre-mutation snapshot.
      await _refreshTail();
      if (mounted && _task?.interruptVersion == task.interruptVersion) await _load();
    } catch (_) {
      if (!mounted) return;
      await _load();
      _showActionError(labels.bunnyWorkspaceChanged);
    } finally {
      if (mounted) setState(() => _stopping = false);
    }
  }

  Widget _queueBar(BunnyTaskModel task, bool Function(BunnyData?) restore) => _TaskQueue(
    task: task,
    preferences: _preferences,
    busy: _stopping || _appending || task.interruptVersion == null,
    advance: (i) => _stopTask(advance: true, index: i, displayed: task),
    action: (i, op, to) => _queueAction(task, i, op, restore, to),
  );

  Future<bool> _sendAppend(BunnyData payload) async {
    final task = _task;
    if (task == null || _appending || _stopping) return false;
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
      final displayed = _task;
      final immediate = displayed?.state == 'running' && displayed?.pendingRequest == null &&
          await _preferences.immediateSend();
      final outcome = await widget.call('task/append', {
        'sessionId': widget.sessionId, ...payload, 'requestId': requestId,
        if (immediate && displayed?.interruptVersion != null) 'interruptVersion': displayed!.interruptVersion,
      }).timeout(const Duration(seconds: 15));
      if (!mounted) return true;

      _appendRequestId = null;
      _appendRequestText = '';
      setState(() {
        _appending = false;
        _actionError = null;
      });
      unawaited(_load());
      if (mounted && outcome['advanced'] == false) {
        _showActionError(lookupL10n(Localizations.localeOf(context)).bunnyWorkspaceChanged);
      }
      return true;
    } catch (error) {
      if (!mounted) return false;
      setState(() => _appending = false);
      _showActionError(error is BunnyAttachmentException && error.code == 'selection_changed'
          ? reselectMessage
          : error is BunnyAttachmentException
          ? (zh ? '无法访问附件，请重新选择文件' : 'Attachment unavailable. Select the file again.')
          : bunnyTaskErrorText(error, zh));
      return false;
    }
  }

  Future<void> _load() async {
    if (!mounted) return;
    if (_readingPage || _hidden || _covered) {
      _reloadDue = true;
      return;
    }
    // A tab first revealed after suspension has no accepted snapshot.
    // Read from its last committed cursor (zero) in place of a second poll.
    final catchUp = _reloadDue && !_loadedOnce && _visibilityEpoch > 0;
    _reloadDue = false;
    _readingPage = true;
    final epoch = _visibilityEpoch;
    final generation = ++_generation;
    bool stale() {
      if (!mounted || generation != _generation) return true;
      // Never start another segment or mark unseen history as read after
      // the route lost visibility. Reconcile once on return.
      if (epoch != _visibilityEpoch) _reloadDue = true;
      return _reloadDue;
    }

    _pollTimer?.cancel();
    if (mounted) {
      setState(() {
        _loading = _task == null;
        _loadingMore = false;
        _error = null;
        _moreError = null;
      });
    }
    try {
      var response = await widget.call('task', {
        'sessionId': widget.sessionId,
        if (catchUp) 'afterSeq': _cursor,
      }).timeout(const Duration(seconds: 12));
      if (stale()) return;
      var parsed = bunnyParseTaskPage(response, widget.sessionId, 0);
      final latest = (parsed['task'] as BunnyTaskModel).latestSeq;
      final older = parsed['hasMore'] == true && latest > 50 ? latest - 50 : 0;
      if (older > 0 && mounted && generation == _generation) {
        response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': older}).timeout(const Duration(seconds: 12));
        if (stale()) return;
        parsed = bunnyParseTaskPage(response, widget.sessionId, older);
      }
      if (!mounted || generation != _generation) return;
      final task = parsed['task'] as BunnyTaskModel;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _markNewEvents(events, task);
        _task = task;
        _olderThrough = older;
        _visualState(response);
        final raw = response['task'];
        if (raw is Map && raw['model'] is Map) _catalog['assistant'] = raw['model'];
        _events
          ..clear()
          ..addAll(events);
        _observeTail(response, parsed);
        _tailPace.observe(changed: true);
        _updateTail(parsed);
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
    } catch (error) {
      if (stale()) return;
      setState(() {
        _loading = false;
        if (_task == null) {
          _error = error;
        } else {
          _actionError = _zh ? '刷新失败，已保留上次状态。请核对后再操作。' : 'Refresh failed. Showing last known state.';
        }
      });
    } finally {
      _readingPage = false;
      if (mounted && generation == _generation) {
        if (_reloadDue) {
          _resumeReads();
        } else {
          _schedulePoll();
        }
      }
    }
  }

  Future<void> _loadEarlier() async {
    if (_loading || _loadingMore || _olderThrough <= 0) return;
    final generation = _generation;
    _pollTimer?.cancel();
    final end = _olderThrough;
    final after = end > 50 ? end - 50 : 0;
    setState(() { _loadingMore = true; _moreError = null; });
    try {
      final response = await widget.call('task', {
        'sessionId': widget.sessionId, 'afterSeq': after, 'limit': end - after,
      }).timeout(const Duration(seconds: 12));
      final parsed = bunnyParseTaskPage(response, widget.sessionId, after);
      if (!mounted || generation != _generation) return;
      final earlier = (parsed['events'] as List<BunnyData>).where((e) => (e['seq'] as int) <= end);
      setState(() {
        _events.insertAll(0, earlier);
        _rebuildTimeline();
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
    _pollTimer?.cancel();
    final generation = _generation;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': _cursor}).timeout(const Duration(seconds: 12));
      final parsed = bunnyParseTaskPage(response, widget.sessionId, _cursor);
      if (!mounted || generation != _generation) return;
      final events = parsed['events'] as List<Map<String, dynamic>>;
      setState(() {
        _task = parsed['task'] as BunnyTaskModel;
        _visualState(response);
        _events.addAll(events);
        _observeTail(response, parsed);
        _tailPace.observe(changed: true);
        _updateTail(parsed);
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
      _schedulePoll();
    }
  }

  Future<void> _markSeen() async {
    final task = _task;
    if (task == null) return;
    final seq = _hasMore ? _cursor : (task.latestSeq > _cursor ? task.latestSeq : _cursor);
    if (seq <= 0) return;
    await widget.settings?.writeTaskSeenSeq(widget.sessionId, seq);
  }

  void _schedulePoll({bool immediate = false}) {
    _pollTimer?.cancel();
    final task = _task;
    if (!mounted || _hidden || _covered || task == null || (!_isActive(task.state) && task.review?['verdict'] != 'checking')) return;
    if (_readingPage || _loadingMore || _polling) {
      _tailDue = _tailDue || immediate;
      return;
    }
    immediate = immediate || _tailDue;
    _tailDue = false;
    final delay = task.state == 'running'
        ? _tailPace.delay(_live == null ? 650 : 280, 1000)
        : const Duration(seconds: 3);
    _pollTimer = Timer(immediate ? Duration.zero : delay, () {
      if (mounted) unawaited(_refreshTail());
    });
  }

  Future<void> _refreshTail() async {
    if (!mounted || _hidden || _covered || _loading) return;
    if (_polling || _loadingMore || _readingPage) return;
    final generation = _generation;
    final epoch = _visibilityEpoch;
    _polling = true;
    try {
      final response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': _cursor}).timeout(const Duration(seconds: 12));
      if (!mounted || generation != _generation || epoch != _visibilityEpoch) return;
      final parsed = bunnyParseTaskPage(response, widget.sessionId, _cursor);
      final events = parsed['events'] as List<Map<String, dynamic>>;
      final changed = _observeTail(response, parsed) || events.isNotEmpty;
      // Draft-only chunks keep the same poll cadence and leave the timeline,
      // composer and active selection mounted.
      final draft = response['widgetDraft'] as String?;
      _tailPace.observe(changed: changed || draft != _widgetDraft.value);
      _widgetDraft.value = draft;
      // Pending prompts may need another opportunity when their route is visible.
      if (!changed) {
        final pending = _task?.pendingRequest;
        if (pending != null && BunnyPhonePrompts.eligible(pending)) {
          _phonePrompts.offer(context, pending, _task!.displayTitle(_zh), () => _task?.pendingRequest, _resolveTaskPermission);
          WidgetsBinding.instance.ensureVisualUpdate();
        }
        return;
      }
      _unread.appendTaskEvents(events, afterSeq: _cursor,
          reading: _scroll.hasClients && _scroll.position.extentAfter >= 72);
      _markNewEvents(events, parsed['task'] as BunnyTaskModel);
      final follow = (events.isNotEmpty || (_live == null && parsed['live'] != null)) &&
          _scroll.hasClients && _scroll.position.extentAfter < 72;
      setState(() {
        _task = parsed['task'] as BunnyTaskModel;
        _visualState(response);
        _events.addAll(events);
        _updateTail(parsed, eventsChanged: events.isNotEmpty);
      });
      if (follow) _followLatest();
      if (events.isNotEmpty) await _markSeen();
    } catch (_) {
      // Keep the last good replay; the next one-shot poll retries while active.
    } finally {
      _polling = false;
      if (mounted) _schedulePoll();
    }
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
    return request.status == 'pending' && (request.expiresAtMs <= 0 || request.expiresAtMs > DateTime.now().millisecondsSinceEpoch);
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
    final labels = lookupL10n(Localizations.localeOf(context));
    final title = _task?.displayTitle(zh) ?? (zh ? '任务详情' : 'Task details');
    final pending = _task?.pendingRequest;
    if (pending != null) {
      _phonePrompts.offer(context, pending, title, () => _task?.pendingRequest, _resolveTaskPermission);
    }
    final surface = BunnyHome(
      client: widget.client,
      picker: widget.picker,
      settings: widget.settings,
      taskChat: BunnyTaskChat(
        unread: _unread,
        locateMessage: _locateTaskMessage,
        send: _sendAppend,
        sessionId: widget.sessionId,
        composerCatalog: () => widget.call('composerCatalog', {'sessionId': widget.sessionId}),
        showTime: _showFullTime,
        catalog: _catalog,
        changePermission: widget.changePermission,
        layout: (composer, bubble, restore) => ScrollConfiguration(
          behavior: bunnyNoStretchScrollBehavior,
          child: Scaffold(
            appBar: PreferredSize(
              preferredSize: const Size.fromHeight(kToolbarHeight),
              child: IconButtonTheme(
                data: IconButtonThemeData(style: bunnyTopButton(context)),
                child: AppBar(
                  centerTitle: true,
                  elevation: 0,
                  scrolledUnderElevation: 0,
                  backgroundColor: Colors.transparent,
                  flexibleSpace: const BunnyFadingGlassBackdrop(child: SizedBox.expand()),
                  title: TextButton(
                    key: const Key('bunny.task.header'),
                    style: TextButton.styleFrom(
                      backgroundColor: bunnyTopFill(context),
                      disabledBackgroundColor: bunnyTopFill(context),
                      side: bunnyTopEdge(context),
                      shape: const StadiumBorder(),
                    ),
                    onPressed: _task == null
                        ? null
                        : () => showModalBottomSheet<void>(
                            context: context,
                            showDragHandle: true,
                            useSafeArea: true,
                            builder: (context) => SingleChildScrollView(child: _header(context, theme, zh, _task!)),
                          ),
                    child: MediaQuery.withClampedTextScaling(
                      maxScaleFactor: 1.12,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            title,
                            key: const Key('bunny.task.title'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: theme.colorScheme.onSurface),
                          ),
                          if (_task != null && MediaQuery.sizeOf(context).width < 500)
                            KeyedSubtree(
                              key: const Key('bunny.task.state'),
                              child: Text(
                                bunnyTaskStateLabel(_task!.state, zh),
                                style: TextStyle(fontSize: 11, color: bunnyTaskStateColor(context, _task!.state)),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                  actions: [
                    if (_task != null && MediaQuery.sizeOf(context).width >= 500) _StateChip(state: _task!.state, zh: zh),
                    if (_task != null && _isActive(_task!.state))
                      IconButton(
                        key: const Key('bunny.task.stop'),
                        tooltip: labels.bunnyWorkspaceStop,
                        onPressed: _stopping || _appending || _task!.interruptVersion == null ? null : () => _stopTask(),
                        icon: const Icon(Icons.stop_circle_outlined),
                      ),
                    TaskFilesAction(call: widget.call, session: widget.sessionId),
                    IconButton(
                      key: const Key('bunny.task.history'),
                      tooltip: lookupL10n(Localizations.localeOf(context)).bunnyHistorySearch,
                      icon: const Icon(Icons.search_rounded),
                      onPressed: () => Navigator.of(context).push(
                        MaterialPageRoute<void>(
                          builder: (_) => BunnyHistoryPage(call: widget.call, task: widget.sessionId),
                        ),
                      ),
                    ),
                    if (MediaQuery.sizeOf(context).width >= 500)
                      IconButton(
                        key: const Key('bunny.task.refresh'),
                        tooltip: zh ? '刷新任务' : 'Refresh task',
                        icon: const Icon(Icons.refresh_rounded),
                        onPressed: _loading ? null : _load,
                      ),
                  ],
                ),
              ),
            ),
            body: SafeArea(
              top: false,
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 740),
                  child: Column(
                    children: [
                      ValueListenableBuilder<List<BunnyTodo>>(
                        valueListenable: _todos,
                        builder: (_, items, _) => BunnyTodoBar(items: items, state: _task?.state ?? ''),
                      ),
                      if (_actionError != null)
                        Text(
                          _actionError!,
                          key: const Key('bunny.task.actionError'),
                          style: TextStyle(color: theme.colorScheme.error),
                        ),
                      Expanded(
                        child: Stack(
                          fit: StackFit.expand,
                          children: [
                            NotificationListener<ScrollMetricsNotification>(
                              onNotification: (metrics) {
                                if (metrics.depth == 0 && mounted) _trackBottom();
                                return false;
                              },
                              child: _body(context, theme, zh, bubble),
                            ),
                            Positioned(
                              left: 0,
                              right: 0,
                              bottom: 6,
                              child: Center(
                                child: ValueListenableBuilder<bool>(
                                  valueListenable: _showBottom,
                                  builder: (context, visible, _) {
                                    if (!visible) {
                                      return const SizedBox.shrink();
                                    }
                                    return IconButton.filledTonal(
                                      key: const Key('bunny.task.bottom'),
                                      tooltip: labels.chatBackToBottom,
                                      icon: const Icon(Icons.arrow_downward_rounded, size: 19),
                                      onPressed: () {
                                        _followLatest();
                                        WidgetsBinding.instance.scheduleFrame();
                                      },
                                    );
                                  },
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      ValueListenableBuilder<String?>(
                        valueListenable: _widgetDraft,
                        builder: (context, preview, _) => preview == null
                            ? const SizedBox.shrink()
                            : RepaintBoundary(
                                child: ConstrainedBox(
                                  constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .22),
                                  child: SingleChildScrollView(
                                    child: bubble({'role':'assistant','id':'__draft__','text':preview,'_stream':true}),
                                  ),
                                ),
                              ),
                      ),
                      if (_task?.queuedMessages.isNotEmpty == true) _queueBar(_task!, restore),
                      if (_task != null && !_isCancelled(_task!.state))
                        BunnyApprovalQueue([
                          if (pending != null && pending.kind == 'permission' && (_isActionableRequest(pending) ||
                              ApprovalLedger.shared.uncertain(pending.requestId) || ApprovalLedger.shared.busy(pending.requestId)))
                            (id:pending.requestId,expires:taskDeadline(pending),
                              child:BunnyTaskRequestCard(request:pending,panel:true,interactive:true,pending:true,
                                taskTitle:title,onAnswer:(text)=>_answerTaskRequest(pending.requestId,text),
                                onPermission:(decision)=>_resolveTaskPermission(pending.requestId,decision))),
                        ], publicBrowserIds: pending != null && _catalog['permission'] == 'bypassPermissions' &&
                            bunnyBrowserAutomatic('bypassPermissions', pending, pending.question ?? '')
                            ? {pending.requestId} : const <String>{},
                          call: widget.call, composer: composer, onReconciled: _load),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return PerformancePage(bunnyLog.performance, Scene.taskChat.bit |
      (_loading || _loadingMore ? Scene.history.bit : 0) |
      (pending?.kind == 'permission' ? Scene.approval.bit : 0), child: surface);
  }

  Widget _requestCard(BunnyTaskRequest request, {bool pending = false}) {
    if (request.kind == 'permission') {
      final label = switch (request.outcome) {
        'executed' => _zh ? '已执行' : 'Executed',
        'failed' => _zh ? '执行失败' : 'Execution failed',
        'needs_review' => _zh ? '结果待核对' : 'Check result',
        _ => bunnyTaskRequestStatusLabel(request, _zh),
      };
      final summary = approvalPreview(request.question ?? '', zh: _zh).split('\n').first;
      return Text([label, if (summary.isNotEmpty) summary].join(' · '), maxLines: 2,
        overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall);
    }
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
    final items = _timeline.value;
    final pending = task.pendingRequest;
    final pinned = pending != null && pending.requestId == widget.focusRequest;
    final showPending = pending != null && (pinned || !_pendingInTimeline(pending));
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final focus = pinned ? widget.focusRequest : null;
    final previous = _rows;
    final plan = previous != null && identical(previous.items, items) && previous.focus == focus
        ? previous
        : (_rows = _TaskRows(items, focus));
    final prefix = <Widget>[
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
    ];
    final suffix = <Widget>[
      if (BunnyBrowser.state.value?['task'] == widget.sessionId || BunnyBrowser.summary(widget.sessionId)!=null)
        BunnyBrowserCard(task: widget.sessionId, call: widget.call),
      if (task.children.isNotEmpty && !_hasMore)
        BunnyChildrenPanel(task: task, call: widget.call, refresh: _load),
      if (task.state == 'completed' && task.turnId != null && task.latestSeq > 0 && !_hasMore)
        BunnyReviewPanel(task: task, call: widget.call, refresh: _load),
      if (task.state == 'running' && !_hasMore) const BunnyThinkingBubble(agent: true),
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
              if (_hasMore)
                FilledButton.tonal(
                  key: const Key('bunny.task.loadMore'),
                  onPressed: _loadingMore ? null : _loadMore,
                  child: Text(_loadingMore ? (zh ? '加载中…' : 'Loading…') : (zh ? '加载更多' : 'Load more')),
                ),
            ],
          ),
        ),
    ];
    final tailStart = prefix.length + plan.rows.length;
    // Each footer type occurs at most once. Preserve the browser and panels
    // across timeline insertions without pinning offscreen children.
    final edges = <Key, int>{
      for (var i = 0; i < prefix.length; i++) ?prefix[i].key: i,
      for (var i = 0; i < suffix.length; i++) ValueKey(suffix[i].runtimeType): tailStart + i,
    };
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.builder(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
        padding: EdgeInsets.fromLTRB(16, 12, 16, 32),
        itemCount: tailStart + suffix.length,
        findChildIndexCallback: (key) {
          final index = plan.positions[key];
          return index == null ? edges[key] : prefix.length + index;
        },
        itemBuilder: (context, index) {
          if (index < prefix.length) return prefix[index];
          if (index >= tailStart) {
            final footer = suffix[index - tailStart];
            return KeyedSubtree(key: ValueKey(footer.runtimeType), child: footer);
          }
          final row = plan.rows[index - prefix.length];
          final item = row.item;
          Widget child;
          if (row.activity case final group?) {
            child = _ActivitySummary(
              group: group, zh: zh, timeline: _timeline,
              openFile: (file) => unawaited(_openArtifact(file)),
            );
          } else if (row.file case final file?) {
            child = _ArtifactRow(artifact: file, zh: zh, onOpen: () => unawaited(_openArtifact(file)));
          } else {
            child = _timelineItem(context, item, zh, nowMs, bubble);
            if (item.kind == BunnyTaskItemKind.request || item.kind == BunnyTaskItemKind.message) {
              child = _arrivals.wrap('task:${item.seq}', child, outgoing: item.role == 'user');
            }
            if (plan.marks[item.id] case final mark?) {
              child = Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Center(child: Text(
                      bunnyFormatTimeMark(context, mark),
                      key: Key('bunny.task.time.${item.id}'),
                      style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant, fontWeight: FontWeight.w500),
                    )),
                  ),
                  child,
                ],
              );
            }
          }
          if (row.file == null && row.activity == null && item.kind == BunnyTaskItemKind.message) {
            child = _MessageAnchor(_anchors, item.id, _highlight, child);
          }
          return KeyedSubtree(key: row.key, child: child);
        },
      ),
    );
  }

  Widget _timelineItem(BuildContext context, BunnyTaskTimelineItem item, bool zh, int nowMs, Widget Function(BunnyData) bubble) {
    return switch (item.kind) {
      BunnyTaskItemKind.message => KeyedSubtree(
        key: Key('bunny.task.message.${item.seq}'),
        child: bubble({...item.messageExtras, 'id': item.id, 'role': item.role, 'text': item.text, 'createdAtMs': item.createdAtMs}),
      ),
      BunnyTaskItemKind.thinking || BunnyTaskItemKind.tool => const SizedBox.shrink(),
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
            _metaRow(context, Icons.folder_outlined, zh ? '项目' : 'Project',
                task.spaceName == '内部空间' ? context.l10n.bunnyNavUnfiled : task.spaceName!),
          Wrap(children: [
            if (widget.onQuoteTask != null)
              TextButton.icon(
                onPressed: () {
                  Navigator.pop(context);
                  widget.onQuoteTask!(task.sessionId,task.displayTitle(zh));
                },
                icon: const Icon(Icons.reply_rounded), label: Text(zh?'引用任务':'Quote task'),
              ),
            if (widget.onLocateMessage != null && task.originMessageId != null)
              TextButton.icon(
                onPressed: () {
                  Navigator.pop(context);
                  widget.onLocateMessage!(task.originMessageId!);
                },
                icon: const Icon(Icons.my_location_rounded), label: Text(zh?'在主聊中定位':'Locate in chat'),
              ),
            if (task.spaceName != '内部空间' && (task.worklineId ?? task.spaceId) != null)
              TextButton.icon(
                onPressed: () {
                  Navigator.pop(context);
                  _sharedFiles((task.worklineId ?? task.spaceId)!);
                },
                icon: const Icon(Icons.folder_open_outlined), label: Text(context.l10n.bunnyNavFiles),
              ),
            if (canMoveTask(task.state))
              TextButton.icon(
                onPressed: () async {
                  Navigator.pop(context);
                  if (await moveBunnyTask(this.context, widget.call, task.sessionId, task.worklineId) && mounted) {
                    await _load();
                  }
                },
                icon: const Icon(Icons.drive_file_move_outline), label: Text(context.l10n.bunnyNavMove),
              ),
          ]),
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
          if (_actionOutcome(stage.outcome, zh) case final message?)
            Padding(
              padding: const EdgeInsets.only(left: 21, top: 2),
              child: Text(message, style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant)),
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

String? _actionOutcome(String? outcome, bool zh) => switch (outcome) {
  'queue_expired' => zh ? '已批准，但排队超时未执行。请重新申请。' : 'Approval expired in queue. Request again.',
  'queue_cancelled' => zh ? '排队已取消，未执行' : 'Cancelled before execution.',
  'needs_review' => zh
      ? '无法确认获批操作是否已执行。请先核对结果，再决定是否重试。'
      : 'The approved action may have run. Check the result before retrying.',
  'executed' => zh ? '获批操作已执行' : 'The approved action ran.',
  'failed' => zh ? '获批操作执行失败' : 'The approved action failed.',
  'denied' => zh ? '操作已拒绝，未执行' : 'The action was denied and did not run.',
  _ => null,
};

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
            if (_actionOutcome(terminal.outcome, zh) case final message?)
              Padding(
                padding: const EdgeInsets.only(left: 24, top: 4),
                child: Text(message, style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant)),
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

class _MessageAnchor extends StatefulWidget {
  const _MessageAnchor(this.registry, this.id, this.highlight, this.child);
  final Map<String, BuildContext> registry;
  final String id;
  final ValueNotifier<String?> highlight;
  final Widget child;
  @override
  State<_MessageAnchor> createState() => _MessageAnchorState();
}

class _MessageAnchorState extends State<_MessageAnchor> {
  @override
  void initState() {
    super.initState();
    widget.registry[widget.id] = context;
  }
  @override
  void didUpdateWidget(_MessageAnchor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.id != widget.id) {
      if (identical(oldWidget.registry[oldWidget.id], context)) oldWidget.registry.remove(oldWidget.id);
      widget.registry[widget.id] = context;
    }
  }
  @override
  void dispose() {
    if (identical(widget.registry[widget.id], context)) widget.registry.remove(widget.id);
    super.dispose();
  }
  @override
  Widget build(BuildContext context) => ValueListenableBuilder<String?>(
    valueListenable: widget.highlight,
    child: widget.child,
    builder: (context, id, child) => ColoredBox(
      color: id == widget.id ? Theme.of(context).colorScheme.primary.withValues(alpha: .14) : Colors.transparent,
      child: child!,
    ),
  );
}
