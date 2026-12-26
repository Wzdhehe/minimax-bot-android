// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:math' show Random;

import 'package:flutter/cupertino.dart' show CupertinoDatePicker, CupertinoDatePickerMode;

import 'bunny_model_sheet.dart';
import 'bunny_theme.dart';
import 'bunny_background.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../notify/notify_channel.dart';
import 'bunny_tasks.dart';

typedef _Data = Map<String, dynamic>;

bool _isPaused(_Data job) =>
    job['status'] == 'paused' ||
    job['scheduleType'] == 'cron' &&
        job['disabled'] == true &&
        job['nextAtMs'] == null &&
        (job['status'] == 'submitted' || job['status'] == 'reviewed');

class BunnyScheduleError implements Exception {
  const BunnyScheduleError(this.code);
  final String code;
}

class BunnySchedulesPage extends StatefulWidget {
  const BunnySchedulesPage({super.key, required this.call, required this.openTask, this.focusId});
  final BunnyTaskCall call;
  final Future<void> Function(String) openTask;
  final String? focusId;

  @override
  State<BunnySchedulesPage> createState() => _SchedulesState();
}

class _SchedulesState extends State<BunnySchedulesPage> with WidgetsBindingObserver {
  bool blocked = false, denied = false, requesting = false;

  Future<void> _checkNotifications() async {
    final status = await _notify.status();
    if (mounted)
      setState(() {
        blocked = status.native && !status.allOpen;
        if (status.enabled && blocked) denied = true;
        if (!blocked) denied = false;
      });
  }

  Future<void> _enable() async {
    if (requesting) return;
    if (denied) {
      await _notify.openSettings();
      return;
    }
    setState(() => requesting = true);
    try {
      final granted = await const MethodChannel('dsh/notify').invokeMethod<bool>('requestNotifications');
      if (mounted) setState(() => denied = granted != true);
    } on PlatformException {
      if (mounted) setState(() => denied = true);
    } finally {
      if (mounted) setState(() => requesting = false);
    }
    if (mounted) await _checkNotifications();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _syncTimer(state);
    if (state == AppLifecycleState.resumed) {
      _checkNotifications();
      _refreshVisible();
    }
  }

  void _refreshVisible() {
    final state = WidgetsBinding.instance.lifecycleState;
    if (state != null && state != AppLifecycleState.resumed) return;
    // A lost mutation response is ambiguous. Only reread the list, even on resume.
    if (_visible && !_editing && mounted && ModalRoute.of(context)?.isCurrent == true) refresh();
  }

  final _notify = NotifyChannel();
  List<_Data>? jobs;
  bool busy = false, failed = false;
  bool _leaving = false;
  Timer? timer;
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _checkNotifications();
    refresh();
  }

  bool _visible = true;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final wasVisible = _visible;
    _visible = TickerMode.valuesOf(context).enabled;
    _syncTimer(WidgetsBinding.instance.lifecycleState);
    if (!wasVisible && _visible) _refreshVisible();
  }

  void _syncTimer(AppLifecycleState? state) {
    if (!_visible || (state != null && state != AppLifecycleState.resumed)) {
      timer?.cancel();
      timer = null;
      return;
    }
    timer ??= Timer.periodic(const Duration(seconds: 12), (_) => _refreshVisible());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    super.dispose();
  }

  Future<void> refresh([_Data? change]) async {
    if (!mounted || busy) return;
    setState(() => busy = true);
    try {
      if (change != null) await widget.call('schedules', change);
      final data = await widget.call('schedules', {'op': 'list'});
      final items = List<_Data>.from(data['items'] as List);
      final focus = items.indexWhere((job) => job['id'] == widget.focusId);
      if (focus > 0) items.insert(0, items.removeAt(focus));
      if (mounted)
        setState(() {
          jobs = items;
          failed = false;
        });
    } catch (_) {
      if (mounted) setState(() => failed = true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  bool _editing = false;
  Future<void> edit([_Data? job]) async {
    if (_editing || busy) return;
    _editing = true;
    try {
      final saved = await showModalBottomSheet<bool>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        backgroundColor: Colors.transparent,
        builder: (_) => _Editor(job: job ?? {}, call: widget.call),
      );
      if (mounted && saved == true) await refresh();
    } finally {
      _editing = false;
    }
  }

  Future<void> act(_Data job, String op) async {
    if (busy || failed) return;
    if (op == 'runNow' && job['kind'] == 'task') {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(t('立即执行？', 'Run now?')),
          content: Text(
            t(
              '将派发任务，可能产生费用。单次计划将提前执行，周期计划保留下次安排。',
              'This may incur charges. One-off tasks run early. Recurring tasks keep their next run.',
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('取消', 'Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('立即执行', 'Run now'))),
          ],
        ),
      );
      if (!mounted || ok != true) return;
    }
    if (op == 'edit') return edit(job);
    if (op == 'reschedule') {
      final now = DateTime.now();
      final original = DateTime.fromMillisecondsSinceEpoch(job['runAtMs'] as int);
      final day = await showDatePicker(
        context: context,
        initialDate: original.isAfter(now) ? original : now,
        firstDate: now,
        lastDate: DateTime((original.isAfter(now) ? original : now).year + 5, 12, 31),
      );
      if (!mounted || day == null) return;
      final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(original));
      if (!mounted || time == null) return;
      final target = DateTime(day.year, day.month, day.day, time.hour, time.minute);
      if (!target.isAfter(DateTime.now()) || target.hour != time.hour || target.minute != time.minute) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(t('请选择未来的有效时间', 'Choose a valid future time'))));
        return;
      }
      final ms = target.millisecondsSinceEpoch;
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(t('确认回访改期', 'Reschedule check')),
          scrollable: true,
          content: Text(
            '${job["prompt"]}\n${stamp(ms)}\n${t("仅更改时间。仍将按原授权联网并使用原模型一次，可能产生费用。", "Only the time changes. The approved web request and model check may incur charges.")}',
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('取消', 'Cancel'))),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('确认改期', 'Confirm'))),
          ],
        ),
      );
      if (mounted && ok == true) await refresh({'op': op, 'id': job['id'], 'version': job['version'], 'runAtMs': ms});
      return;
    }
    if (op == 'delete' || op == 'acknowledge') {
      final review = op == 'acknowledge';
      final followup = job['selfReminder'] == true;
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(review ? t('已核对工作会话？', 'Reviewed task chats?') : t('删除这个计划？', 'Delete schedule?')),
          content: Text(
            followup
                ? t('后续不会重试。已发出的请求可能已经产生费用。', 'No retries. A request already sent may have incurred a charge.')
                : review
                ? t(
                    '旧任务可能仍会运行。核对后计划保持暂停，不会重试。',
                    'The task might still run. This leaves the schedule inactive without retrying.',
                  )
                : t('已派出的工作会话会保留。', 'Existing task conversations will be kept.'),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('取消', 'Cancel'))),
            TextButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(review ? t('已核对', 'Reviewed') : t('删除', 'Delete')),
            ),
          ],
        ),
      );
      if (ok != true || !mounted) return;
    }
    await refresh({'op': op, 'id': job['id'], 'version': job['version']});
  }

  String stamp(int ms) {
    final dt = DateTime.fromMillisecondsSinceEpoch(ms);
    final loc = MaterialLocalizations.of(context);
    return '${loc.formatShortDate(dt)}  ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(dt), alwaysUse24HourFormat: true)}';
  }

  Widget tile(_Data job) {
    final task = job['kind'] == 'task';
    final followup = job['selfReminder'] == true;
    final daily = job['scheduleType'] == 'cron';
    final cadence = !daily
        ? t('一次', 'Once')
        : job['intervalMs'] is int
        ? _intervalLabel(job['intervalMs'] as int, t)
        : job['weekday'] != null
        ? t('每周', 'Weekly')
        : job['monthDay'] != null
        ? t('每月', 'Monthly')
        : t('每天', 'Daily');
    final status = job['status'];
    final next = job['nextAtMs'];
    final String? session = job['sessionId'];
    final prompt = (job['prompt'] as String).trim();
    final name = (job['title'] as String?)?.trim();
    final title = name != null && name.isNotEmpty && name != prompt ? name : prompt.characters.take(18).toString();
    final pending = next != null && status != 'dispatching' && status != 'paused';
    final state = switch (status) {
      'dispatching' when followup => t('正在回访', 'Checking'),
      'silent' => t('没有新结果', 'No update'),
      'reminded' when followup => t('已回访', 'Checked'),
      'paused' => t('已暂停', 'Paused'),
      'reviewed' => t('已核对，可重新安排', 'Reviewed · ready to reschedule'),
      'missed' => daily ? t('本次错过，下次照常', 'Skipped this run only') : t('已错过，请重新安排', 'Missed · reschedule to run'),
      'failed' => switch (job['reason']) {
        'bunny_model_unavailable' => t('工作模型不可用', 'Work model unavailable'),
        'queue_start_unconfirmed' => t('已创建任务，队列启动未确认', 'Task created · queue start unconfirmed'),
        'bunny_task_busy' => t('工作队列繁忙', 'Task queue busy'),
        'bunny_assignment_space_unavailable' => t('任务存储不可用', 'Task storage unavailable'),
        _ => t('未能派发，请查看工作会话', 'Dispatch failed · check task chats'),
      },
      'unknown' => switch (job['reason']) {
        'dispatch_timeout' => t('派发超时，请核对工作会话', 'Dispatch timed out · check task chats'),
        'assignment_uncertain' => t('任务创建结果待核对', 'Check whether the task was created'),
        _ => t('运行中断，结果待核对', 'Interrupted · verify result'),
      },
      'dispatching' => t('正在派发', 'Dispatching'),
      'submitted' when daily && next == null => t('本次已派发，后续已暂停', 'Dispatched · future runs paused'),
      'submitted' => t('已派发', 'Dispatched'),
      'reminded' => t('提醒已到期', 'Reminder due'),
      _ => t('已安排', 'Scheduled'),
    };
    final colors = Theme.of(context).colorScheme;
    final paused = _isPaused(job);
    final canResume = paused && (daily || (job['runAtMs'] as int) > DateTime.now().millisecondsSinceEpoch);
    return Card(
      key: ValueKey(job['id']),
      elevation: 0,
      color: widget.focusId == job['id'] ? colors.secondaryContainer : colors.surfaceContainerLow,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 6, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  task ? Icons.auto_awesome_outlined : Icons.notifications_none_rounded,
                  size: 20,
                  color: colors.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                if (pending || paused) ...[
                  const SizedBox(width: 8),
                  DecoratedBox(
                    decoration: BoxDecoration(
                      color: pending ? colors.primaryContainer : colors.surfaceContainerHighest,
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      child: Text(
                        pending ? t('待执行', 'Pending') : t('暂停', 'Paused'),
                        style: Theme.of(context).textTheme.labelMedium
                            ?.copyWith(color: pending ? colors.onPrimaryContainer : colors.onSurfaceVariant),
                      ),
                    ),
                  ),
                ],

                PopupMenuButton<String>(
                  enabled: !busy && !failed && (followup || status != 'dispatching'),
                  onSelected: (op) => act(job, op),
                  itemBuilder: (_) => status == 'unknown'
                      ? [PopupMenuItem(value: 'acknowledge', child: Text(t('核对派发结果', 'Review dispatch')))]
                      : [
                          if (followup && (status == 'ready' || status == 'missed' || status == 'reviewed'))
                            PopupMenuItem(value: 'reschedule', child: Text(t('回访改期', 'Reschedule check'))),
                          if (!followup) PopupMenuItem(value: 'edit', child: Text(t('编辑与改期', 'Edit or reschedule'))),
                          if (!followup && next != null)
                            PopupMenuItem(value: 'runNow', child: Text(t('立即执行', 'Run now'))),
                          if (!followup && next != null) PopupMenuItem(value: 'pause', child: Text(t('暂停', 'Pause'))),
                          if (canResume) PopupMenuItem(value: 'resume', child: Text(t('恢复', 'Resume'))),
                          PopupMenuItem(
                            value: 'delete',
                            child: Text(
                              followup && (next != null || status == 'dispatching')
                                  ? t('取消回访', 'Cancel check')
                                  : t('删除', 'Delete'),
                            ),
                          ),
                        ],
                ),
              ],
            ),
            if (title != prompt)
              Padding(
                padding: const EdgeInsets.only(right: 10, bottom: 8),
                child: Text(
                  prompt,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.onSurfaceVariant),
                ),
              ),
            Text('${task ? t("工作任务", "Work") : t("提醒", "Reminder")} · $cadence'),
            if (next is int) Text('${t("下次", "Next")}  ${stamp(next)}'),
            if (status != 'ready' && status != 'paused')
              Text(
                '$state${job["lastAtMs"] is int ? " · ${stamp(job["lastAtMs"])}" : ""}',
                style: TextStyle(color: colors.onSurfaceVariant),
              ),
            Text('${t("计划时区", "Schedule zone")} · ${job["timezone"]}', style: Theme.of(context).textTheme.bodySmall),
            if (session != null)
              TextButton.icon(
                onPressed: () => widget.openTask(session),
                icon: const Icon(Icons.chat_bubble_outline_rounded, size: 17),
                label: Text(t('查看工作会话', 'Open task chat')),
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      centerTitle: true,
      title: Text(t('定时任务', 'Scheduled tasks')),
      actions: [
        if (jobs?.isNotEmpty == true)
          IconButton(
            tooltip: t('手动添加', 'Add manually'),
            onPressed: busy ? null : () => edit(),
            icon: const Icon(Icons.edit_outlined),
          ),
        IconButton(
          tooltip: t('后台运行', 'Background activity'),
          icon: const Icon(Icons.battery_saver_outlined),
          onPressed: () => showModalBottomSheet<void>(context:context,showDragHandle:true,isScrollControlled:true,builder:(_)=>const BunnyBackgroundPanel()),
        ),
        IconButton(
          tooltip: t('系统通知设置', 'Notification settings'),
          icon: const Icon(Icons.notifications_outlined),
          onPressed: () => _notify.openSettings(),
        ),
      ],
    ),
    floatingActionButton: FloatingActionButton.extended(
      key: const Key('bunny.schedule.add'),
      onPressed: () {
        if (_leaving) return;
        _leaving = true;
        Navigator.of(context).pop(true);
      },
      backgroundColor: Theme.of(context).colorScheme.onSurface,
      foregroundColor: Theme.of(context).colorScheme.surface,
      shape: const StadiumBorder(),
      elevation: 0,
      icon: const Icon(Icons.add_circle),
      label: Text(t('在聊天中新建', 'Create in chat')),
    ),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 680),
          child: RefreshIndicator(
            onRefresh: refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 110),
              children: [
                if (jobs?.isNotEmpty == true)
                  Text(
                    t(
                      '时间按手机当地时间显示。后台唤醒可能受休眠与省电限制，强行停止后需重新打开。',
                      'Local time. Power limits may delay wake. Reopen after force-stop.',
                    ),
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                const SizedBox(height: 16),
                if (blocked)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            denied
                                ? t(
                                    '系统通知已关闭。计划仍会运行，但后台提醒可能无法显示。',
                                    'Notifications are blocked. Scheduled work continues without alerts.',
                                  )
                                : t(
                                    '开启通知，离开 Bunny 后也能收到提醒、任务结果和审批请求。',
                                    'Enable notifications for reminders, results and approval requests while away.',
                                  ),
                          ),
                          TextButton(
                            key: const Key('bunny.schedule.enable'),
                            onPressed: requesting ? null : _enable,
                            child: Text(denied ? t('前往系统设置', 'Open settings') : t('开启通知', 'Enable notifications')),
                          ),
                        ],
                      ),
                    ),
                  ),
                if (failed)
                  TextButton.icon(
                    onPressed: () => refresh(),
                    icon: const Icon(Icons.refresh),
                    label: Text(t('请刷新确认最新状态', 'Refresh to verify the latest state')),
                  )
                else if (jobs == null)
                  const LinearProgressIndicator(),
                if (!failed && jobs?.isEmpty == true)
                  Padding(
                    padding: EdgeInsets.only(top: MediaQuery.sizeOf(context).height * (blocked ? .10 : .23)),
                    child: Column(
                      children: [
                        Icon(Icons.schedule_rounded, size: 36, color: Theme.of(context).colorScheme.outline),
                        const SizedBox(height: 16),
                        Text(t('暂无定时任务', 'No scheduled tasks'), style: Theme.of(context).textTheme.titleMedium),
                        const SizedBox(height: 6),
                        Text(
                          t('点击按钮手动添加或在对话中创建', 'Add a schedule here or create one in chat.'),
                          style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
                          textAlign: TextAlign.center,
                        ),
                        const SizedBox(height: 18),
                        FilledButton.tonalIcon(
                          key: const Key('bunny.schedule.manual'),
                          onPressed: busy ? null : () => edit(),
                          icon: const Icon(Icons.edit_outlined, size: 18),
                          label: Text(t('手动添加', 'Add manually')),
                        ),
                      ],
                    ),
                  ),
                for (final job in jobs ?? const <_Data>[]) tile(job),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class _Editor extends StatefulWidget {
  const _Editor({required this.job, required this.call});
  final _Data job;
  final BunnyTaskCall call;
  @override
  State<_Editor> createState() => _EditorState();
}

class _EditorState extends State<_Editor> {
  late final job = widget.job;
  late final text = TextEditingController(text: job['prompt']);
  late final name = TextEditingController(text: job['title']);
  late bool task = job['kind'] != 'reminder';
  late Map<String, dynamic>? model = job['model'];
  late String? project = job['projectId'];
  late String mode = job['session']?['mode'] ?? 'new';
  late String? session = job['session']?['sessionId'];
  final requestId = List.generate(4, (_) => Random.secure().nextInt(1 << 30).toRadixString(16).padLeft(8, '0')).join();
  late DateTime date;
  late String repeat;
  late int weekday, monthDay;
  late TextEditingController interval;
  _Data? options;
  bool saving = false, wheel = false, loadFailed = false;
  String? error;
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
  bool get periodic => repeat == 'minutes' || repeat == 'hours';
  bool get staysPaused => _isPaused(job);
  bool get bound => mode == 'sessionId' || mode == 'dedicated' && session != null;
  List<_Data> rows(String key) => List<_Data>.from(options?[key] ?? []);
  _Data? get target => rows('sessions').where((r) => r['id'] == session).firstOrNull;
  String get clock =>
      MaterialLocalizations.of(context).formatTimeOfDay(TimeOfDay.fromDateTime(date), alwaysUse24HourFormat: true);
  Map<String, String> get repeats => {
    'once': t('永不', 'Never'),
    'minutes': t('每 N 分钟', 'Every N minutes'),
    'hours': t('每 N 小时', 'Every N hours'),
    'daily': t('每天', 'Daily'),
    'week': t('每周', 'Weekly'),
    'month': t('每月', 'Monthly'),
  };
  Map<String, String> get modes => {
    'new': t('每次新建对话', 'New chat each time'),
    'dedicated': t('始终使用同一对话', 'Reuse one chat'),
    'sessionId': t('对话', 'Existing chat'),
  };
  @override
  void initState() {
    super.initState();
    final ms = job['nextAtMs'] ?? job['runAtMs'];
    final now = DateTime.now();
    date = ms is int && ms > now.millisecondsSinceEpoch
        ? DateTime.fromMillisecondsSinceEpoch(ms)
        : now.add(const Duration(hours: 1));
    final n = job['intervalMs'] as int?;
    repeat = job['scheduleType'] == 'once'
        ? 'once'
        : n != null
        ? (n % 3600000 == 0 ? 'hours' : 'minutes')
        : job['weekday'] != null
        ? 'week'
        : job['monthDay'] != null
        ? 'month'
        : 'daily';
    interval = TextEditingController(text: n == null ? '1' : '${n ~/ (repeat == "hours" ? 3600000 : 60000)}');
    if (job['schedule'] is String && repeat != 'once' && !periodic) {
      final parts = job['schedule'].split(' ');
      date = DateTime(date.year, date.month, date.day, int.parse(parts[1]), int.parse(parts[0]));
    }
    weekday = job['weekday'] ?? date.weekday % 7;
    monthDay = job['monthDay'] ?? date.day;
    _load();
  }

  Future<void> _load() async {
    try {
      final value = await widget.call('schedules', {'op': 'options'});
      if (mounted)
        setState(() {
          options = value;
          loadFailed = false;
        });
    } catch (_) {
      if (mounted) setState(() => loadFailed = true);
    }
  }

  @override
  void dispose() {
    name.dispose();
    text.dispose();
    interval.dispose();
    super.dispose();
  }

  Future<void> pickModel() async {
    final result = await showBunnySheet<_Data>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => BunnyModelSheet(role: 'task', models: rows('models'), selected: model ?? options?['task'] ?? {}),
    );
    if (result != null && mounted) setState(() => model = result);
  }

  Future<void> pickSession(String value) async {
    String? id;
    if (value == 'sessionId') {
      id = await showModalBottomSheet<String>(
        context: context,
        showDragHandle: true,
        useSafeArea: true,
        builder: (ctx) => SafeArea(
          child: ListView(
            shrinkWrap: true,
            children: [
              ListTile(
                title: Text(t('选择工作对话', 'Select task chat')),
                subtitle: Text(t('仅显示空闲的工作对话，沿用原模型和项目。', 'Idle task chats only. Uses the existing model and project.')),
              ),
              for (final row in rows('sessions'))
                ListTile(
                  title: Text(row['title'] ?? row['id']),
                  subtitle: Text(row['model']['modelId']),
                  onTap: () => Navigator.pop(ctx, row['id']),
                ),
              if (rows('sessions').isEmpty) Center(child: Text(t('暂无可用对话', 'No available chats'))),
            ],
          ),
        ),
      );
      if (!mounted || id == null) return;
    }
    setState(() {
      mode = value;
      session = value == 'dedicated' && job['session']?['mode'] == 'dedicated' ? job['session']['sessionId'] : id;
    });
  }

  Future<void> save() async {
    if (saving || text.text.trim().isEmpty) return;
    setState(() {
      saving = true;
      error = null;
    });
    try {
      final zone =
          (!periodic && repeat != 'once' ? job['timezone'] : null) ??
          await const MethodChannel('dsh/app').invokeMethod<String>('getTimeZoneId');
      if (zone == null || zone.isEmpty || !mounted) throw StateError('timezone');
      final start = DateTime(date.year, date.month, date.day, date.hour, date.minute);
      final n = int.tryParse(interval.text) ?? 0;
      final period = n * (repeat == 'hours' ? 3600000 : 60000);
      if ((repeat == 'once' || periodic) && !start.isAfter(DateTime.now()) ||
          periodic && (n < 1 || n > (repeat == 'hours' ? 8760 : 525600)))
        throw const BunnyScheduleError('invalid_schedule');
      if (task) {
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(staysPaused ? t('保存暂停中的计划？', 'Save paused schedule?') : t('确认定时执行？', 'Schedule this work?')),
            content: Text(
              t(
                '到点会调用工作模型，可能产生费用。工具仍按权限设置审批。',
                'Scheduled model calls may incur charges. Tool permissions still apply.',
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('取消', 'Cancel'))),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('确认', 'Confirm'))),
            ],
          ),
        );
        if (ok != true || !mounted) return;
      }
      await widget.call('schedules', {
        'op': 'manualSave',
        'confirmed': true,
        if (job['id'] != null) ...{'id': job['id'], 'version': job['version']} else 'requestId': requestId,
        if (name.text.trim().isNotEmpty) 'title': name.text.trim(),
        'prompt': text.text.trim(),
        'kind': task ? 'task' : 'reminder',
        'timezone': zone,
        'scheduleType': repeat == 'once' ? 'once' : 'cron',
        if (repeat != 'once') ...{'hour': date.hour, 'minutes': date.minute},
        if (periodic || repeat == 'once') 'runAtMs': start.millisecondsSinceEpoch,
        if (periodic) 'intervalMs': period,
        if (repeat == 'week') 'weekday': weekday,
        if (repeat == 'month') 'monthDay': monthDay,
        if (task) 'session': {'mode': mode, if (mode == 'sessionId') 'sessionId': session},
        if (task && !bound && model != null) 'model': model,
        if (task && !bound && project != null) 'projectId': project,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted)
        setState(
          () => error = e is BunnyScheduleError && e.code == 'invalid_schedule'
              ? t('检查时间与间隔，首次执行必须在未来。', 'Check the interval and start time.')
              : t('未能保存，请检查模型、项目和对话状态。', 'Could not save. Check the model, project and chat.'),
        );
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Widget group(List<Widget> children) => Container(
    margin: const EdgeInsets.only(bottom: 16),
    clipBehavior: Clip.antiAlias,
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(22),
    ),
    child: Column(
      children: [
        for (int i = 0; i < children.length; i++) ...[
          if (i > 0)
            Divider(height: 1, indent: 16, endIndent: 16, color: Theme.of(context).dividerColor.withValues(alpha: .15)),
          children[i],
        ],
      ],
    ),
  );
  Widget row(String label, String value, {IconData? icon, VoidCallback? tap}) => InkWell(
    onTap: tap,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      child: Row(
        children: [
          Text(label, style: const TextStyle(fontSize: 16)),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              value,
              textAlign: TextAlign.end,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),
          if (icon != null) Icon(icon, size: 18, color: Theme.of(context).colorScheme.onSurfaceVariant),
        ],
      ),
    ),
  );
  Widget menu(
    String label,
    String selected,
    Map<String, String> choices,
    ValueChanged<String> change, {
    String? caption,
  }) => PopupMenuButton<String>(
    initialValue: selected,
    onSelected: change,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
    itemBuilder: (_) => [
      for (final e in choices.entries)
        CheckedPopupMenuItem(value: e.key, checked: e.key == selected, child: Text(e.value)),
    ],
    child: row(label, caption ?? choices[selected] ?? '—', icon: Icons.unfold_more_rounded),
  );
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final current = bound ? (target?['model']) : model ?? options?['task'];
    final projectId = bound ? (target?['projectId']) : project;
    final projects = {'': t('无', 'None'), for (final p in rows('projects')) p['id'] as String: p['name'] as String};
    final canSave = !saving && text.text.trim().isNotEmpty && (!task || (bound ? target != null : current != null));
    final days = MaterialLocalizations.of(context).narrowWeekdays;
    return FractionallySizedBox(
      heightFactor: .95,
      child: Material(
        color: colors.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(32)),
        clipBehavior: Clip.antiAlias,
        child: SafeArea(
          top: false,
          child: Padding(
            padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
            child: Column(
              children: [
                Container(
                  width: 36,
                  height: 4,
                  margin: const EdgeInsets.only(top: 9),
                  decoration: BoxDecoration(color: colors.outlineVariant, borderRadius: BorderRadius.circular(4)),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 5, 12, 10),
                  child: Row(
                    children: [
                      IconButton.filledTonal(
                        onPressed: saving ? null : () => Navigator.pop(context),
                        tooltip: t('关闭', 'Close'),
                        icon: const Icon(Icons.close),
                      ),
                      Expanded(
                        child: Text(
                          t('定时任务', 'Scheduled task'),
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                      ),
                      IconButton.filled(
                        key: const Key('bunny.schedule.save'),
                        onPressed: canSave ? save : null,
                        tooltip: t('保存', 'Save'),
                        icon: const Icon(Icons.check),
                      ),
                    ],
                  ),
                ),
                Expanded(
                  child: AbsorbPointer(
                    absorbing: saving,
                    child: ListView(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                      children: [
                        if (staysPaused)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 12),
                            child: Text(t('保存后仍保持暂停，手动恢复后才会执行。', 'Saving keeps this paused until you resume it.')),
                          ),
                        group([
                          TextField(
                            controller: name,
                            maxLength: 100,
                            decoration: InputDecoration(
                              hintText: t('名称', 'Name'),
                              border: InputBorder.none,
                              filled: false,
                              counterText: '',
                              contentPadding: const EdgeInsets.all(16),
                            ),
                          ),
                          TextField(
                            key: const Key('bunny.schedule.prompt'),
                            controller: text,
                            maxLength: 2000,
                            minLines: 4,
                            maxLines: 8,
                            onChanged: (_) => setState(() {}),
                            decoration: InputDecoration(
                              hintText: task
                                  ? t('描述你希望 Agent 执行的操作…', 'Describe what Bunny should do…')
                                  : t('提醒内容', 'Reminder text'),
                              border: InputBorder.none,
                              filled: false,
                              counterText: '',
                              contentPadding: const EdgeInsets.all(16),
                            ),
                          ),
                        ]),
                        group([
                          menu(t('触发方式', 'Action'), task ? 'task' : 'reminder', {
                            'task': t('让 Bunny 执行', 'Run task'),
                            'reminder': t('只提醒我', 'Notify only'),
                          }, (v) => setState(() => task = v == 'task')),
                          menu(t('重复', 'Repeat'), repeat, repeats, (v) => setState(() => repeat = v)),
                          if (periodic)
                            TextField(
                              controller: interval,
                              keyboardType: TextInputType.number,
                              inputFormatters: [
                                FilteringTextInputFormatter.digitsOnly,
                                LengthLimitingTextInputFormatter(6),
                              ],
                              textAlign: TextAlign.end,
                              decoration: InputDecoration(
                                prefixText: t('每', 'Every'),
                                suffixText: repeat == 'hours' ? t(' 小时', ' hours') : t(' 分钟', ' minutes'),
                                border: InputBorder.none,
                                filled: false,
                                contentPadding: const EdgeInsets.all(16),
                              ),
                            ),
                          if (repeat == 'once' || periodic)
                            row(
                              t('日期', 'Date'),
                              MaterialLocalizations.of(context).formatShortDate(date),
                              icon: Icons.calendar_today_outlined,
                              tap: () async {
                                final now = DateTime.now();
                                final picked = await showDatePicker(
                                  context: context,
                                  firstDate: now,
                                  lastDate: DateTime(now.year + 100),
                                  initialDate: date.isBefore(now) ? now : date,
                                );
                                if (mounted && picked != null)
                                  setState(
                                    () =>
                                        date = DateTime(picked.year, picked.month, picked.day, date.hour, date.minute),
                                  );
                              },
                            ),
                          if (repeat == 'week')
                            menu(t('星期', 'Weekday'), '$weekday', {
                              for (int i = 1; i <= 7; i++)
                                '${i % 7}': t(
                                  '星期${days[i % 7]}',
                                  const [
                                    'Sunday',
                                    'Monday',
                                    'Tuesday',
                                    'Wednesday',
                                    'Thursday',
                                    'Friday',
                                    'Saturday',
                                  ][i % 7],
                                ),
                            }, (v) => setState(() => weekday = int.parse(v))),
                          if (repeat == 'month')
                            menu(t('日期', 'Day'), '$monthDay', {
                              for (int i = 1; i <= 31; i++) '$i': t('$i 日', 'Day $i'),
                            }, (v) => setState(() => monthDay = int.parse(v))),
                          row(
                            periodic ? t('首次时间', 'First run') : t('时间', 'Time'),
                            clock,
                            tap: () {
                              FocusScope.of(context).unfocus();
                              setState(() => wheel = !wheel);
                            },
                          ),
                          if (wheel)
                            SizedBox(
                              height: 188,
                              child: CupertinoDatePicker(
                                mode: CupertinoDatePickerMode.time,
                                use24hFormat: true,
                                initialDateTime: date,
                                onDateTimeChanged: (v) =>
                                    setState(() => date = DateTime(date.year, date.month, date.day, v.hour, v.minute)),
                              ),
                            ),
                        ]),
                        if (task) ...[
                          group([
                            row(
                              t('模型', 'Model'),
                              current == null
                                  ? t('选择工作模型', 'Choose model')
                                  : [current['modelId'], if (current['effort'] != null) current['effort']].join(' · '),
                              icon: bound ? Icons.lock_outline : Icons.chevron_right,
                              tap: !bound && rows('models').isNotEmpty ? pickModel : null,
                            ),
                          ]),
                          group([
                            menu(
                              t('运行会话', 'Run in'),
                              mode,
                              modes,
                              pickSession,
                              caption: mode == 'sessionId' ? (target?['title']) ?? t('对话不可用', 'Unavailable') : null,
                            ),
                            if (bound)
                              row(t('项目', 'Project'), projects[projectId] ?? t('无', 'None'), icon: Icons.lock_outline)
                            else
                              menu(
                                t('项目', 'Project'),
                                project ?? '',
                                projects,
                                (v) => setState(() => project = v.isEmpty ? null : v),
                              ),
                          ]),
                          if (loadFailed) TextButton(onPressed: _load, child: Text(t('重新加载模型和项目', 'Reload options'))),
                          if (options != null && rows('models').isEmpty)
                            Text(t('请先在设置中添加工作模型。', 'Add a model in Settings first.')),
                        ],
                        if (error != null) Text(error!, style: TextStyle(color: colors.error)),
                        if (repeat == 'month' && monthDay > 28)
                          Text(t('没有该日期的月份将跳过。', 'Months without that day are skipped.')),
                        Text(
                          t('Bunny 运行时才能触发，系统休眠可能延迟。', 'Bunny must be running. Device sleep may delay delivery.'),
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        const SizedBox(height: 20),
                      ],
                    ),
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

String _intervalLabel(int ms, String Function(String, String) t) => ms % 3600000 == 0
    ? t('每 ${ms ~/ 3600000} 小时', 'Every ${ms ~/ 3600000} hours')
    : t('每 ${ms ~/ 60000} 分钟', 'Every ${ms ~/ 60000} minutes');
