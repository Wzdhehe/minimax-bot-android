// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'bunny_permission_panel.dart';
import 'package:flutter/material.dart';
import 'bunny_mmx.dart';
import 'plugin_compat/device_approval.dart';
import 'ubuntu/ubuntu.dart';
import 'bunny_home.dart' show BunnyHome;
import 'plugin_compat/mmx_dispatch.dart';
import 'bunny_phone.dart';

import 'bunny_tasks.dart';
import 'bunny_browser.dart';
import 'bunny_timeline.dart';

/// Shared task request card used by the task detail timeline and the main-chat
/// task inbox. Pending Ask and permission requests are actionable; resolved
/// history stays read-only.
class BunnyTaskRequestCard extends StatefulWidget {
  const BunnyTaskRequestCard({
    super.key,
    required this.request,
    required this.onAnswer,
    required this.onPermission,
    this.panel = false,
    this.interactive = false,
    this.pending = false,
    this.compact = false,
    this.taskTitle,
    this.showTime,
    this.onOpenTask,
  });

  final BunnyTaskRequest request;
  final Future<void> Function(String answer) onAnswer;
  final Future<void> Function(String decision) onPermission;
  final bool panel;
  final bool interactive;
  final bool pending;
  final bool compact;
  final String? taskTitle;
  final ValueChanged<int>? showTime;
  final VoidCallback? onOpenTask;

  @override
  State<BunnyTaskRequestCard> createState() => _BunnyTaskRequestCardState();
}

class _BunnyTaskRequestCardState extends State<BunnyTaskRequestCard> {
  final Map<int, Set<String>> _selected = {};
  final Map<int, TextEditingController> _custom = {};
  bool _busy = false;
  String? _error;

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;

  List<BunnyTaskAskStep> get _steps {
    final steps = widget.request.steps;
    if (steps.isNotEmpty) return steps;
    final question = widget.request.question?.trim() ?? '';
    if (question.isEmpty) return const [];
    return [BunnyTaskAskStep(question: question, multiple: false, options: const [])];
  }

  Timer? _deadline;
  bool get _expired => widget.request.expiresAtMs > 0 &&
      widget.request.expiresAtMs <= DateTime.now().millisecondsSinceEpoch;
  bool get _canAct => widget.interactive && widget.request.status == 'pending' && !_expired;

  void _scheduleExpiry() {
    _deadline?.cancel();
    final left = widget.request.expiresAtMs - DateTime.now().millisecondsSinceEpoch;
    if (_canAct && left > 0) {
      _deadline = Timer(Duration(milliseconds: left), () {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void initState() {
    super.initState();
    _scheduleExpiry();
  }

  @override
  void didUpdateWidget(covariant BunnyTaskRequestCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.interactive != widget.interactive ||
        oldWidget.request.status != widget.request.status ||
        oldWidget.request.expiresAtMs != widget.request.expiresAtMs ||
        oldWidget.request.requestId != widget.request.requestId) {
      _scheduleExpiry();
    }
    if (oldWidget.request.requestId != widget.request.requestId) {
      for (final controller in _custom.values) {
        controller.clear();
      }
      _selected.clear();
      _error = null;
      _busy = false;
    } else if (oldWidget.request.status != widget.request.status) {
      _error = null;
      _busy = false;
    }
  }

  @override
  void dispose() {
    _deadline?.cancel();
    for (final controller in _custom.values) {
      controller.dispose();
    }
    super.dispose();
  }

  TextEditingController _controller(int index) =>
      _custom.putIfAbsent(index, () => TextEditingController());

  void _toggle(int stepIndex, String label, bool multiple) {
    setState(() {
      final set = _selected.putIfAbsent(stepIndex, () => <String>{});
      if (multiple) {
        if (!set.add(label)) set.remove(label);
      } else if (set.contains(label)) {
        set.clear();
      } else {
        set
          ..clear()
          ..add(label);
      }
    });
  }

  String _buildAnswer() {
    final parts = <String>[];
    final steps = _steps;
    for (var i = 0; i < steps.length; i++) {
      final step = steps[i];
      final chosen = _selected[i] ?? const <String>{};
      final labels = <String>[
        for (final option in step.options)
          if (chosen.contains(option.label)) option.label,
      ];
      final custom = (_custom[i]?.text ?? '').trim();
      if (custom.isNotEmpty) labels.add(custom);
      if (labels.isEmpty) continue;
      final text = labels.join('、');
      parts.add(steps.length > 1 ? '${step.question}: $text' : text);
    }
    return parts.join('\n');
  }

  Future<void> _submitAsk() async {
    if (!_canAct || _busy) return;
    final answer = _buildAnswer().trim();
    if (answer.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onAnswer(answer);
      if (mounted) setState(() => _busy = false);
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = bunnyTaskErrorText(error, _zh);
        });
      }
    }
  }

  Future<void> _submitPermission(String decision) async {
    if (!_canAct || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final request = widget.request;
      if (decision == 'allow' && deviceActions.contains(request.permissionAction)) {
        final question = _steps.single.question;
        await approveDevice(
          id: request.requestId, action: request.permissionAction!, question: question,
          version: request.permissionTargetVersion, expires: request.permissionExpiresAtMs,
          valid: () => mounted && _canAct && widget.request.requestId == request.requestId &&
              request.permissionExpiresAtMs > DateTime.now().millisecondsSinceEpoch &&
              widget.request.sessionId == request.sessionId && _steps.single.question == question &&
              widget.request.permissionTargetVersion == request.permissionTargetVersion,
          submit: () => widget.onPermission(decision),
        );
        if (mounted) setState(() => _busy = false);
        return;
      }
      if (isUbuntuTool(request.permissionAction) && decision == 'allow') {
        final mode = BunnyHome.mediaMode(context);
        await approveUbuntu(context, request.sessionId, request.requestId,
          () => mounted && _canAct && widget.request.requestId == request.requestId &&
              request.permissionExpiresAtMs > DateTime.now().millisecondsSinceEpoch &&
              widget.request.sessionId == request.sessionId && BunnyHome.mediaMode(context) == mode,
          () => widget.onPermission(decision),mode:mode);
        if (mounted) setState(() => _busy = false);
        return;
      }
      if (request.permissionAction == 'browser' && decision == 'allow') {
        final question = _steps.first.question;
        await BunnyBrowser.approve(request.sessionId, request.requestId, question,
          () => mounted && _canAct && widget.request.requestId == request.requestId &&
              request.permissionExpiresAtMs > DateTime.now().millisecondsSinceEpoch &&
              widget.request.sessionId == request.sessionId && _steps.first.question == question,
          () => widget.onPermission(decision));
        if (mounted) setState(() => _busy = false);
        return;
      }
      if (request.permissionAction == 'phone_flow' && decision == 'allow') {
        if (!BunnyPhonePrompts.eligible(request)) throw StateError('expired');
        final visible = BunnyPhonePrompts.question(request);
        await BunnyPhone.submitOnce(
          context, request.requestId, visible,
          () => mounted && _canAct && widget.request.requestId == request.requestId &&
              widget.request.sessionId == request.sessionId && BunnyPhonePrompts.eligible(widget.request) &&
              BunnyPhonePrompts.question(widget.request) == visible,
          () => widget.onPermission(decision),
        );
        if (mounted) setState(() => _busy = false);
        return;
      }
      if (request.permissionAction == 'mmx' && decision == 'allow') {
        if (!await BunnyMmx.approve(context, request.requestId, request.question ?? _steps.first.question)) {
          if (mounted) setState(() => _busy = false);
          return;
        }
        if (!mounted || widget.request.requestId != request.requestId || !_canAct) return;
      }
      await widget.onPermission(decision);
      if (mounted) setState(() => _busy = false);
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = bunnyTaskErrorText(error, _zh);
        });
      }
    }
  }

  Widget _optionRow(BuildContext context, BunnyTaskAskStep step, BunnyTaskAskOption option) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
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
    );
  }

  Widget _stepBlock(BuildContext context, int index, BunnyTaskAskStep step, bool selectable) {
    final colors = Theme.of(context).colorScheme;
    final selected = _selected[index] ?? const <String>{};
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(step.question, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, height: 1.4)),
          if (step.multiple)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(_label('可选择多项', 'Multiple choices'),
                style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
            ),
          const SizedBox(height: 4),
          if (selectable && step.options.isNotEmpty)
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final option in step.options)
                  FilterChip(
                    key: Key('bunny.task.request.option.${widget.request.requestId}.$index.${option.label}'),
                    label: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(option.label),
                        if (option.description != null)
                          Text(option.description!, style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant)),
                      ],
                    ),
                    selected: selected.contains(option.label),
                    onSelected: _busy ? null : (_) => _toggle(index, option.label, step.multiple),
                  ),
              ],
            )
          else
            for (final option in step.options) _optionRow(context, step, option),
          if (selectable) ...[
            const SizedBox(height: 6),
            TextField(
              key: Key('bunny.task.request.custom.${widget.request.requestId}.$index'),
              controller: _controller(index),
              enabled: !_busy,
              maxLength: 2000,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                isDense: true,
                counterText: '',
                hintText: _label('其他回答', 'Other answer'),
              ),
            ),
          ],
        ],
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

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final zh = _zh;
    final request = widget.request;
    final mode = BunnyHome.mediaMode(context);
    final question = request.question ?? _steps.firstOrNull?.question ?? '';
    if (request.version!=null && BunnyHome.managesGrants(context) && (request.permissionAction=='browser' ||
        isUbuntuTool(request.permissionAction) ||
        automaticGeneration(mode,request.permissionAction??'',question))) {
      return BunnyHome.grantControls(request.requestId,_manual(context,theme,colors,zh,request));
    }
    if (_canAct && widget.pending && !_busy && isUbuntuTool(request.permissionAction) &&
        request.kind == 'permission' && mode != 'default') {
      return UbuntuDispatch(
        key: ValueKey((request.requestId, mode)),session:request.sessionId,id:request.requestId,mode:mode,
        valid:()=>mounted && _canAct && widget.pending && !_busy && widget.request.requestId==request.requestId &&
          request.permissionExpiresAtMs>DateTime.now().millisecondsSinceEpoch && widget.request.sessionId==request.sessionId &&
          BunnyHome.mediaMode(context)==mode,
        submit:()=>widget.onPermission('allow'),
        fallback:_manual(context,theme,colors,zh,request),
      );
    }
    if (_canAct && widget.pending && !_busy && bunnyBrowserAutomatic('auto', request, question)) {
      return BunnyBrowserDispatch(
        key: ValueKey(request.requestId), request: request, question: question, mode: mode,
        valid: () => mounted && _canAct && widget.pending && !_busy && widget.request.requestId == request.requestId &&
            widget.request.sessionId == request.sessionId && BunnyHome.mediaMode(context) == mode,
        resolve: () => widget.onPermission('allow'),
        fallback: _manual(context, theme, colors, zh, request),
      );
    }
    if (_canAct && !_busy && request.expiresAtMs > DateTime.now().millisecondsSinceEpoch && request.kind == 'permission' &&
        automaticMmx(mode, request.permissionAction ?? '', question)) {
      return MmxDispatch(
        key: ValueKey(request.requestId), id: request.requestId, mode: mode, question: question,
        approve: BunnyMmx.approve,
        resolve: (decision) async {
          if (!mounted || !_canAct || request.expiresAtMs <= DateTime.now().millisecondsSinceEpoch || widget.request.requestId != request.requestId ||
              BunnyHome.mediaMode(context) != mode) throw StateError('stale_mmx');
          await widget.onPermission(decision);
        },
        fallback: _manual(context, theme, colors, zh, request),
      );
    }
    return _manual(context, theme, colors, zh, request);
  }

  Widget _manual(BuildContext context, ThemeData theme, ColorScheme colors, bool zh, BunnyTaskRequest request) {
    final isPermission = request.kind == 'permission';
    if (widget.panel && isPermission && _canAct) {
      final question = request.question ?? _steps.firstOrNull?.question ?? '';
      return ApprovalBody(
        key: Key('bunny.task.request.${request.requestId}'),
        id: request.requestId,
        source: [_label('任务', 'Task'), ?widget.taskTitle].join(' · '),
        high: request.permissionRisk == 'high',
        question: question.isEmpty ? request.permissionAction ?? '' : question,
        buttonKey: (choice) => Key('bunny.task.request.$choice.${request.requestId}'),
        target: request.permissionAction == 'browser' ? BunnyBrowserTarget(task: request.sessionId,question: question) : null,
        submit: _submitPermission, error: _error,
      );
    }
    final status = request.status;
    final statusColor = status == 'pending'
        ? colors.tertiary
        : status == 'answered'
            ? colors.primary
            : colors.onSurfaceVariant;
    final statusLabel = _expired && request.status == 'pending'
        ? _label('已过期', 'Expired') : bunnyTaskRequestStatusLabel(request, zh);
    final time = request.createdAtMs;
    final steps = _steps;
    final question = request.question;
    final showActions = _canAct;
    final selectable = showActions && !isPermission;
    final title = widget.taskTitle?.trim() ?? '';
    final questionText = question?.trim() ?? '';
    final content = <Widget>[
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
      if (title.isNotEmpty || widget.onOpenTask != null)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Row(
            children: [
              if (title.isNotEmpty)
                Expanded(
                  child: Text(
                    title,
                    key: Key('bunny.task.request.task.${request.requestId}'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                  ),
                )
              else
                const Spacer(),
              if (widget.onOpenTask != null)
                TextButton(
                  key: Key('bunny.task.request.open.${request.requestId}'),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                  ),
                  onPressed: widget.onOpenTask,
                  child: Text(zh ? '打开任务' : 'Open task'),
                ),
            ],
          ),
        ),
      if (time > 0)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: InkWell(
            key: Key('bunny.task.request.time.${request.requestId}'),
            onTap: widget.showTime == null ? null : () => widget.showTime!(time),
            child: Text(
              bunnyFormatFullTime(context, time),
              style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
            ),
          ),
        ),
      if (isPermission) ...[
        if (steps.isNotEmpty)
          for (final step in steps)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(step.question, style: const TextStyle(fontSize: 13, height: 1.4)),
            )
        else if (questionText.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(questionText, style: const TextStyle(fontSize: 13, height: 1.4)),
          ),
      ] else if (steps.isNotEmpty) ...[
        const SizedBox(height: 2),
        for (var i = 0; i < steps.length; i++) _stepBlock(context, i, steps[i], selectable),
      ] else if (questionText.isNotEmpty) ...[
        const SizedBox(height: 8),
        Text(questionText, style: const TextStyle(fontSize: 13, height: 1.4)),
      ],
      if (isPermission) ...[
        const SizedBox(height: 8),
        if (showActions && request.permissionAction == 'browser' && steps.isNotEmpty)
          BunnyBrowserTarget(task: request.sessionId, question: steps.first.question),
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
    ];
    final footer = <Widget>[
      if (_error != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text(
            _error!,
            key: Key('bunny.task.request.error.${request.requestId}'),
            style: TextStyle(fontSize: 12, color: colors.error),
          ),
        ),
      if (showActions && isPermission)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              OutlinedButton(
                key: Key('bunny.task.request.deny.${request.requestId}'),
                onPressed: _busy ? null : () => _submitPermission('deny'),
                child: Text(zh ? '拒绝' : 'Deny'),
              ),
              const SizedBox(width: 8),
              FilledButton(
                key: Key('bunny.task.request.allow.${request.requestId}'),
                onPressed: _busy ? null : () => _submitPermission('allow'),
                child: Text(const {'phone_flow', 'browser'}.contains(request.permissionAction) ? (zh ? '仅允许这一次' : 'Allow once') : (zh ? '允许' : 'Allow')),
              ),
            ],
          ),
        ),
      if (showActions && !isPermission)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              FilledButton(
                key: Key('bunny.task.request.submit.${request.requestId}'),
                onPressed: _busy || _buildAnswer().trim().isEmpty ? null : _submitAsk,
                child: Text(zh ? '提交' : 'Submit'),
              ),
            ],
          ),
        ),
    ];
    final body = Column(crossAxisAlignment: CrossAxisAlignment.start, children: content);
    return Padding(
      padding: EdgeInsets.only(top: widget.compact ? 0 : 5, bottom: 5),
      child: Container(
        key: Key('bunny.task.request.${request.requestId}'),
        padding: EdgeInsets.all(widget.compact ? 10 : 12),
        decoration: BoxDecoration(
          color: colors.surfaceContainerLow,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: widget.pending ? colors.tertiary.withValues(alpha: .45) : colors.outlineVariant),
        ),
        child: widget.compact
            ? Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Flexible(child: SingleChildScrollView(child: body)),
                  ...footer,
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [...content, ...footer],
              ),
      ),
    );
  }
}

/// Compact completion report shown in the main chat for an assistant message
/// carrying task report metadata.
class BunnyTaskReportCard extends StatelessWidget {
  const BunnyTaskReportCard({super.key, required this.report, this.onOpenTask});

  final BunnyTaskReportMeta report;
  final VoidCallback? onOpenTask;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final color = bunnyTaskStateColor(context, report.state);
    return Material(
      key: Key('bunny.task.report.${report.reportKey}'),
      color: colors.surfaceContainerLow,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: colors.outlineVariant),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: Key('bunny.task.report.open.${report.reportKey}'),
        onTap: onOpenTask,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Row(
            children: [
              Icon(bunnyTaskStateIcon(report.state), size: 21, color: color),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      report.displayTitle(zh),
                      key: Key('bunny.task.report.title.${report.reportKey}'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      bunnyTaskStateLabel(report.state, zh),
                      key: Key('bunny.task.report.state.${report.reportKey}'),
                      style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
              if (onOpenTask != null)
                Icon(Icons.chevron_right_rounded, size: 21, color: colors.onSurfaceVariant),
            ],
          ),
        ),
      ),
    );
  }
}

/// Surface phone requests even when the timeline card is scrolled offscreen.
/// Dismissing the dialog leaves the original card pending. No decision is implied.
class BunnyPhonePrompts {
  final _shown = <String>{};

  static String question(BunnyTaskRequest request) =>
      request.steps.isNotEmpty ? request.steps.first.question : request.question ?? '';

  static bool eligible(BunnyTaskRequest request) {
    final now = DateTime.now().millisecondsSinceEpoch;
    return request.kind == 'permission' && request.permissionAction == 'phone_flow' &&
        request.status == 'pending' && request.requestId.isNotEmpty &&
        (request.expiresAtMs <= 0 || request.expiresAtMs > now) &&
        (request.permissionExpiresAtMs <= 0 || request.permissionExpiresAtMs > now) &&
        request.steps.length <= 1 && question(request).startsWith('Phone Use · ');
  }

  void offer(BuildContext context, BunnyTaskRequest request, String title,
      BunnyTaskRequest? Function() latest, Future<void> Function(String, String) submit) {
    final id = request.requestId;
    if (!eligible(request) || _shown.contains(id) || ModalRoute.isCurrentOf(context) != true) return;
    final text = question(request);
    bool valid() {
      if (!context.mounted) return false;
      final current = latest();
      return current != null && current.requestId == id && current.sessionId == request.sessionId &&
          eligible(current) && question(current) == text;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!valid() || ModalRoute.of(context)?.isCurrent != true || !_shown.add(id)) return;
      if (BunnyPhone.overlayVisible && await BunnyPhone.ownsOverlay()) return;
      if (!context.mounted || !valid() || ModalRoute.of(context)?.isCurrent != true) return;
      if (_shown.length > 256) _shown.remove(_shown.first);
      final zh = Localizations.localeOf(context).languageCode == 'zh';
      bool foreground() => valid() && WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed &&
          ModalRoute.of(context)?.isCurrent == true;
      if (request.permissionRisk == 'high' && request.permissionExpiresAtMs > 0 && request.expiresAtMs > 0 &&
          foreground() && await BunnyPhone.automatic(text)) {
        if (!foreground()) return;
        try {
          await BunnyPhone.submitOnce(context, id, text, foreground, () => submit(id, 'allow'));
        } catch (_) {
          // Never retry a possibly consumed grant. Keep the task card available.
        }
        return;
      }
      if (!context.mounted || !valid() || ModalRoute.of(context)?.isCurrent != true) return;
      final choice = await showDialog<String>(
        context: context,
        useRootNavigator: false,
        builder: (dialog) => AlertDialog(
          key: Key('phone.prompt.$id'),
          scrollable: true,
          icon: const Icon(Icons.phonelink_lock_rounded),
          title: Text(zh ? '允许本次手机操控？' : 'Allow Phone Use this time?'),
          content: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (title.isNotEmpty) Text(title, maxLines: 2, overflow: TextOverflow.ellipsis,
                style: Theme.of(dialog).textTheme.labelLarge),
            const SizedBox(height: 12),
            Text(text),
            const SizedBox(height: 12),
            Text(zh ? '仅限本次请求。完全访问也需逐次确认。' : 'One request only, even with full access.',
                style: Theme.of(dialog).textTheme.bodySmall),
          ]),
          actions: [
            TextButton(key: Key('phone.prompt.deny.$id'), onPressed: () => Navigator.pop(dialog,'deny'),
                child: Text(zh ? '拒绝' : 'Deny')),
            FilledButton(key: Key('phone.prompt.allow.$id'), onPressed: () => Navigator.pop(dialog,'allow'),
                child: Text(zh ? '仅允许这一次' : 'Allow once')),
          ],
        ),
      );
      if (choice == null || !context.mounted) return;
      try {
        if (!valid()) throw StateError('expired');
        if (choice == 'allow') {
          await BunnyPhone.submitOnce(context, id, text, valid, () => submit(id, choice));
        } else {
          await submit(id, choice);
        }
      } catch (_) {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(
              content:Text(zh ? '请求已变更或提交失败，请检查任务状态。' : 'Request changed or failed. Check the task.')));
        }
      }
    });
  }
}
