// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../notify/notify_channel.dart';
import 'bunny_tasks.dart';

typedef _Data = Map<String, dynamic>;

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
    if (state == AppLifecycleState.resumed) _checkNotifications();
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
    timer = Timer.periodic(const Duration(seconds: 12), (_) {
      if (ModalRoute.of(context)?.isCurrent == true && !failed) refresh();
    });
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
  Future<void> edit(_Data job) async {
    if (_editing) return;
    _editing = true;
    try {
      final saved = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) => _Editor(job: job, call: widget.call),
        ),
      );
      if (mounted && saved == true) await refresh();
    } finally {
      _editing = false;
    }
  }

  Future<void> act(_Data job, String op) async {
    if (busy) return;
    if (op == 'runNow' && job['kind'] == 'task') {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(t('立即执行？', 'Run now?')),
          content: Text(t('将派发任务，可能产生费用。单次计划将提前执行，每日计划保留下次安排。',
              'This may incur charges. One-off tasks run early. Daily tasks keep their next run.')),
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
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('请选择未来的有效时间', 'Choose a valid future time'))));
        return;
      }
      final ms = target.millisecondsSinceEpoch;
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(t('确认回访改期', 'Reschedule check')),
          scrollable: true,
          content: Text('${job["prompt"]}\n${stamp(ms)}\n${t("仅更改时间。仍将按原授权联网并使用原模型一次，可能产生费用。", "Only the time changes. The approved web request and model check may incur charges.")}'),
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
    final status = job['status'];
    final next = job['nextAtMs'];
    final String? session = job['sessionId'];
    final prompt = (job['prompt'] as String).trim();
    final name = (job['title'] as String?)?.trim();
    final title = name != null && name.isNotEmpty && name != prompt
        ? name
        : prompt.characters.take(18).toString();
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
    final canResume = status == 'paused' && (daily || (job['runAtMs'] as int) > DateTime.now().millisecondsSinceEpoch);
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
                  child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleMedium),
                ),
                if (pending || status == 'paused') ...[
                  const SizedBox(width: 8),
                  DecoratedBox(
                    decoration: BoxDecoration(
                      color: pending ? colors.primaryContainer : colors.surfaceContainerHighest,
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      child: Text(pending ? t('待执行', 'Pending') : t('暂停', 'Paused'),
                        style: Theme.of(context).textTheme.labelMedium?.copyWith(
                          color: pending ? colors.onPrimaryContainer : colors.onSurfaceVariant)),
                    ),
                  ),
                ],

                PopupMenuButton<String>(
                  enabled: !busy && (followup || status != 'dispatching'),
                  onSelected: (op) => act(job, op),
                  itemBuilder: (_) => status == 'unknown'
                      ? [PopupMenuItem(value: 'acknowledge', child: Text(t('核对派发结果', 'Review dispatch')))]
                      : [
                          if (followup && ((status == 'ready' && next != null) || status == 'missed' || status == 'reviewed'))
                            PopupMenuItem(value: 'reschedule', child: Text(t('回访改期', 'Reschedule check'))),
                          if (!followup) PopupMenuItem(value: 'edit', child: Text(t('编辑与改期', 'Edit or reschedule'))),
                          if (!followup && next != null)
                            PopupMenuItem(value: 'runNow', child: Text(t('立即执行', 'Run now'))),
                          if (!followup && next != null) PopupMenuItem(value: 'pause', child: Text(t('暂停', 'Pause'))),
                          if (canResume) PopupMenuItem(value: 'resume', child: Text(t('恢复', 'Resume'))),
                          PopupMenuItem(value: 'delete', child: Text(followup && (next != null || status == 'dispatching') ? t('取消回访', 'Cancel check') : t('删除', 'Delete'))),
                        ],
                ),
              ],
            ),
            if (title != prompt)
              Padding(
                padding: const EdgeInsets.only(right: 10, bottom: 8),
                child: Text(prompt, maxLines: 2, overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.onSurfaceVariant)),
              ),
            Text('${task ? t("工作任务", "Work") : t("提醒", "Reminder")} · ${daily ? t("每天", "Daily") : t("一次", "Once")}'),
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
      title: Text(t('定时任务', 'Scheduled tasks')),
      actions: [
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
      icon: const Icon(Icons.add),
      label: Text(t('新建', 'New')),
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
                Text(
                  t(
                    '时间按手机当地时间显示。Bunny 运行时才能触发，系统休眠可能延迟。',
                    'Times are local. Bunny must be running. Device sleep may delay delivery.',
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
                if (jobs?.isEmpty == true)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 72),
                    child: Column(
                      children: [
                        Icon(Icons.event_available_rounded, size: 42, color: Theme.of(context).colorScheme.primary),
                        const SizedBox(height: 16),
                        Text(t('还没有定时任务', 'No scheduled tasks'), style: Theme.of(context).textTheme.titleMedium),
                        const SizedBox(height: 6),
                        Text(
                          t('约个时间提醒自己，或让 Bunny 定时工作。', 'Set a reminder or schedule work for Bunny.'),
                          textAlign: TextAlign.center,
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
  late final text = TextEditingController(text: widget.job['prompt']);
  late bool task = widget.job['kind'] == 'task', daily = widget.job['scheduleType'] == 'cron';
  String? get dailyZone => daily && widget.job['scheduleType'] == 'cron' ? (widget.job['timezone'] as String?) : null;
  late DateTime date;
  late TimeOfDay time;
  bool saving = false, failed = false;
  String? validation;
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
  @override
  void initState() {
    super.initState();
    final ms = widget.job['nextAtMs'] ?? widget.job['runAtMs'];
    final now = DateTime.now();
    date = ms is int && ms > now.millisecondsSinceEpoch
        ? DateTime.fromMillisecondsSinceEpoch(ms)
        : now.add(const Duration(hours: 1));
    time = TimeOfDay.fromDateTime(date);
    if (daily) {
      final parts = (widget.job['schedule'] as String).split(' ');
      time = TimeOfDay(hour: int.parse(parts[1]), minute: int.parse(parts[0]));
    }
  }

  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  DateTime get target => DateTime(date.year, date.month, date.day, time.hour, time.minute);
  Future<void> save() async {
    if (saving || text.text.trim().isEmpty) return;
    setState(() {
      saving = true;
      failed = false;
    });
    try {
      final zone = dailyZone ?? await const MethodChannel('dsh/app').invokeMethod<String>('getTimeZoneId');
      if (zone == null || zone.isEmpty || !mounted) throw StateError('timezone');
      final job = widget.job;
      await widget.call('schedules', {
        'op': 'edit',
        'id': job['id'], 'version': job['version'],
        'prompt': text.text.trim(),
        'kind': task ? 'task' : 'reminder',
        'timezone': zone,
        'scheduleType': daily ? 'cron' : 'once',
        if (daily) ...{'hour': time.hour, 'minutes': time.minute} else 'runAtMs': target.millisecondsSinceEpoch,
      });
      if (mounted) Navigator.pop(context, true);
    } on BunnyScheduleError catch (error) {
      if (mounted)
        setState(() {
          saving = false;
          failed = error.code != 'invalid_schedule';
          validation = failed
              ? t('计划已变化，请返回列表刷新。', 'Schedule changed. Refresh the list.')
              : t('请检查时间、时区及计划内容。', 'Check the time, zone and instructions.');
        });
    } catch (_) {
      if (mounted)
        setState(() {
          saving = false;
          failed = true;
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    final invalid =
        !daily && (!target.isAfter(DateTime.now()) || target.hour != time.hour || target.minute != time.minute);
    return Scaffold(
      appBar: AppBar(title: Text(t('编辑与改期', 'Edit or reschedule'))),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            SegmentedButton<bool>(
              segments: [
                ButtonSegment(value: false, label: Text(t('仅提醒', 'Reminder'))),
                ButtonSegment(value: true, label: Text(t('工作任务', 'Work task'))),
              ],
              selected: {task},
              onSelectionChanged: saving ? null : (v) => setState(() => task = v.single),
            ),
            const SizedBox(height: 16),
            TextField(
              key: const Key('bunny.schedule.prompt'),
              controller: text,
              enabled: !saving,
              minLines: 3,
              maxLines: 8,
              maxLength: 2000,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                border: const OutlineInputBorder(),
                hintText: task ? t('交给工作模型的任务', 'Work instructions') : t('提醒我…', 'Remind me to…'),
              ),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(t('每天重复', 'Repeat daily')),
              value: daily,
              onChanged: saving ? null : (v) => setState(() => daily = v),
            ),
            if (!daily)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(t('日期', 'Date')),
                trailing: Text(MaterialLocalizations.of(context).formatMediumDate(date)),
                onTap: saving
                    ? null
                    : () async {
                        final now = DateTime.now();
                        final value = await showDatePicker(
                          context: context,
                          initialDate: date.isBefore(now) ? now : date,
                          firstDate: now,
                          lastDate: DateTime(now.year + 30),
                        );
                        if (mounted && value != null) setState(() => date = value);
                      },
              ),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(t('时间', 'Time')),
              trailing: Text(time.format(context)),
              onTap: saving
                  ? null
                  : () async {
                      final value = await showTimePicker(context: context, initialTime: time);
                      if (mounted && value != null) setState(() => time = value);
                    },
            ),
            if (dailyZone != null) Text('${t("计划时区", "Schedule zone")} · $dailyZone'),
            if (invalid) Text(t('请选择未来的有效时间', 'Choose a valid future time')),
            Text(
              task
                  ? t(
                      '到点使用工作模型，可能产生费用。迟到满一分钟跳过本次。',
                      'Uses the work model. Charges may apply. Runs a minute late are skipped.',
                    )
                  : t(
                      '不调用模型。请开启系统通知。',
                      'No model call. Enable system notifications.',
                    ),
            ),
            const SizedBox(height: 20),
            if (validation != null)
              Text(validation!)
            else if (failed)
              Text(t('未确认保存结果，请返回列表刷新核对。', 'Save not confirmed. Refresh the list before retrying.')),
            FilledButton(
              key: const Key('bunny.schedule.save'),
              onPressed: saving || failed || invalid || text.text.trim().isEmpty ? null : save,
              child: Text(t('确认并启用', 'Confirm and enable')),
            ),
          ],
        ),
      ),
    );
  }
}
