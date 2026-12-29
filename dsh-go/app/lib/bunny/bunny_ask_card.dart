// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'bunny_permission_panel.dart';

import 'package:flutter/material.dart';
import 'bunny_mmx.dart';
import 'plugin_compat/device_approval.dart';
import 'bunny_browser.dart';
import 'bunny_phone.dart';
import 'bunny_tasks.dart' show BunnyTaskRequest;
import 'bunny_home.dart' show BunnyHome;
import 'plugin_compat/mmx_dispatch.dart';

String bunnyRelativeTime(DateTime from, DateTime now, {required bool zh}) {
  final diff = now.difference(from);
  if (diff.inSeconds < 60) return zh ? '刚刚' : 'just now';
  if (diff.inMinutes < 60) return zh ? '${diff.inMinutes}分钟前' : '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return zh ? '${diff.inHours}小时前' : '${diff.inHours}h ago';
  return zh ? '${diff.inDays}天前' : '${diff.inDays}d ago';
}

String _clock(DateTime value) =>
    '${value.hour.toString().padLeft(2, '0')}:${value.minute.toString().padLeft(2, '0')}';

/// Interactive ask_user card: countdown while pending, skipped state with a
/// reopen button, relative time after reopening, and answered state.
class BunnyAskCard extends StatefulWidget {
  const BunnyAskCard({
    super.key,
    required this.messageId,
    required this.ask,
    required this.onSkip,
    required this.onAnswer,
    this.onPermissionDecision,
    this.now,
    this.timeoutSeconds = 60,
    this.busy = false,
    this.panel = false,
  });

  final String messageId;
  final Map<String, dynamic> ask;
  final Future<void> Function(String messageId) onSkip;
  final Future<void> Function(String messageId, String answer) onAnswer;
  final Future<void> Function(String messageId, String decision, Map<String, dynamic> permission)? onPermissionDecision;
  final DateTime Function()? now;
  final int timeoutSeconds;
  final bool busy;
  final bool panel;

  @override
  State<BunnyAskCard> createState() => _BunnyAskCardState();
}

class _BunnyAskCardState extends State<BunnyAskCard> with WidgetsBindingObserver {
  bool _tickerEnabled = true;
  bool _foreground = true;
  bool get _paintCountdown => _tickerEnabled && _foreground;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final enabled = TickerMode.valuesOf(context).enabled;
    if (enabled == _tickerEnabled) return;
    _tickerEnabled = enabled;
    _syncTimer();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final visible = state == AppLifecycleState.resumed;
    if (_foreground == visible) return;
    _foreground = visible;
    _syncTimer();
    // Expiry may have fired while the UI was hidden. The host callback is
    // one-shot, but the visible state still needs refreshing on resume.
    if (_paintCountdown && !widget.panel && (_status == 'pending' || _status == 'skipped')) _tick();
  }

  Timer? _timer;
  final _countdown = ValueNotifier<int>(0);
  bool _expanded = false;
  bool _autoSkipped = false;
  final Map<int, Set<String>> _selected = {};
  final Map<int, TextEditingController> _custom = {};

  DateTime get _now => widget.now?.call() ?? DateTime.now();
  List<Map<String, dynamic>> get _steps =>
      (widget.ask['steps'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
  String get _status => widget.ask['status'] as String? ?? 'pending';
  int get _createdAt => (widget.ask['createdAt'] as num?)?.toInt() ?? _now.millisecondsSinceEpoch;
  int get _remaining {
    final deadline = _isPermission ? widget.ask['expiresAt'] : null;
    final end = deadline is num && deadline > 0 ? deadline.toInt() : _createdAt + widget.timeoutSeconds * 1000;
    final left = end - _now.millisecondsSinceEpoch;
    return left < 0 ? 0 : (left / 1000).ceil();
  }

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;
  Map<String, dynamic>? get _permission => widget.ask['permission'] is Map
      ? Map<String, dynamic>.from(widget.ask['permission'] as Map)
      : null;
  bool get _isPermission => _permission != null;
  bool get _isStructuredPermission {
    final permission = _permission;
    if (permission == null) return false;
    if (permission['schemaVersion'] != 1) return false;
    if (permission['requestId'] is! String || (permission['requestId'] as String).isEmpty) return false;
    if (permission['digest'] is! String || (permission['digest'] as String).isEmpty) return false;
    if (!permission.containsKey('targetVersion')) return false;
    final targetVersion = permission['targetVersion'];
    return targetVersion == null || targetVersion is String;
  }

  String? get _selectedPermissionDecision {
    final chosen = _selected[0];
    if (chosen == null) return null;
    if (chosen.contains('allow')) return 'allow';
    if (chosen.contains('deny')) return 'deny';
    return null;
  }

  Map<String, dynamic>? _permissionPayload(String decision) {
    final permission = _permission;
    if (permission == null || !_isStructuredPermission) return null;
    return {
      'schemaVersion': 1,
      'requestId': permission['requestId'],
      'decision': decision,
      'digest': permission['digest'],
      'targetVersion': permission['targetVersion'],
    };
  }

  String _permissionDecisionLabel(Object? decision) {
    if (decision == 'allow') return _label('允许', 'Allowed');
    if (decision == 'deny') return _label('拒绝', 'Denied');
    return _label('已处理', 'Handled');
  }

  String _optionLabel(Map<dynamic, dynamic> option) {
    final raw = '${option['label'] ?? ''}';
    if (!_isPermission) return raw;
    if (raw == 'allow') return _label('允许', 'Allow');
    if (raw == 'deny') return _label('拒绝', 'Deny');
    return raw;
  }

  String _optionDescription(Map<dynamic, dynamic> option) {
    final raw = '${option['description'] ?? ''}';
    if (!_isPermission) return raw;
    if (raw.isNotEmpty) return raw;
    final label = '${option['label'] ?? ''}';
    if (label == 'allow') return _label('仅本次允许', 'Allow once');
    if (label == 'deny') return _label('不执行此操作', 'Do not run');
    return '';
  }

  @override
  void initState() {
    super.initState();
    final binding = WidgetsBinding.instance;
    binding.addObserver(this);
    _foreground = binding.lifecycleState == null || binding.lifecycleState == AppLifecycleState.resumed;
    _expanded = _status == 'pending';
    _syncTimer();
  }

  @override
  void didUpdateWidget(covariant BunnyAskCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.messageId != widget.messageId || oldWidget.ask['status'] != widget.ask['status'] ||
        oldWidget.ask['expiresAt'] != widget.ask['expiresAt'] || oldWidget.panel != widget.panel ||
        oldWidget.ask['createdAt'] != widget.ask['createdAt'] || oldWidget.timeoutSeconds != widget.timeoutSeconds) {
      if (oldWidget.messageId != widget.messageId) {
        _autoSkipped = false;
        for (final controller in _custom.values) {
          controller.dispose();
        }
        _custom.clear();
        _selected.clear();
      }
      _expanded = _status == 'pending';
      if (_status == 'pending') _autoSkipped = false;
      _syncTimer();
    }
  }

  void _syncTimer() {
    _timer?.cancel();
    _timer = null;
    if (widget.panel) return; // Queue owns the deadline even while minimized.
    if (!_paintCountdown) {
      // Suppress repaint ticks only. Keep the same absolute approval deadline.
      if (_status == 'pending' && !_autoSkipped) {
        _timer = Timer(Duration(seconds: _remaining), () {
          if (!mounted) return;
          if (_remaining > 0) {
            _syncTimer();
          } else {
            _tick();
          }
        });
      }
      return;
    }
    if (_status == 'pending' && !_autoSkipped) {
      _timer = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
    } else if (_status == 'skipped' && !_isPermission && _remaining > 0) {
      // A collapsed question only changes at expiry. Reopened cards show
      // relative time, so also refresh at the next minute boundary.
      final age = _now.millisecondsSinceEpoch - _createdAt;
      final expiry = widget.timeoutSeconds * 1000 - age;
      if (expiry <= 0) return;
      final delay = _expanded ? (60000 - age % 60000).clamp(1, expiry) : expiry;
      _timer = Timer(Duration(milliseconds: delay), () {
        if (!mounted) return;
        setState(() {});
        _syncTimer();
      });
    }
  }

  void _tick() {
    if (!mounted) return;
    if (_paintCountdown) {
      if (_status == 'pending' && _remaining > 0) {
        _countdown.value = _remaining;
      } else {
        setState(() {});
      }
    }
    if (_remaining <= 0) _timer?.cancel();
    if (_status == 'pending' && _remaining <= 0 && !_autoSkipped) {
      _autoSkipped = true;
      _timer?.cancel();
      _timer = null;
      unawaited(widget.onSkip(widget.messageId));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _countdown.dispose();
    _timer?.cancel();
    for (final controller in _custom.values) {
      controller.dispose();
    }
    super.dispose();
  }

  TextEditingController _controller(int index) =>
      _custom.putIfAbsent(index, () => TextEditingController());

  String _buildAnswer() {
    final parts = <String>[];
    final steps = _steps;
    for (var i = 0; i < steps.length; i++) {
      final options = (steps[i]['options'] as List? ?? const []).whereType<Map>().toList();
      final chosen = _selected[i] ?? const <String>{};
      final labels = <String>[
        for (final option in options)
          if (chosen.contains(option['label'])) _optionLabel(option),
      ];
      final custom = (_custom[i]?.text ?? '').trim();
      if (custom.isNotEmpty) labels.add(custom);
      if (labels.isEmpty) continue;
      final text = labels.join('、');
      parts.add(steps.length > 1 ? '${steps[i]['question']}: $text' : text);
    }
    return parts.join('\n');
  }

  bool _picking = false;

  Future<void> _submit([String? direct]) async {
    if (_isPermission) {
      if (!_isStructuredPermission || _status != 'pending' || _remaining <= 0) {
        if (mounted) setState(() {});
        return;
      }
      final decision = direct ?? _selectedPermissionDecision;
      final payload = decision == null ? null : _permissionPayload(decision);
      if (decision == null || payload == null || widget.onPermissionDecision == null || widget.busy) return;
      if (_picking) return;
      final id = widget.messageId;
      if (decision == 'allow' && deviceActions.contains(_permission?['action'])) {
        _picking = true;
        try {
          final question = _steps.single['question'] as String;
          await approveDevice(
            id: payload['requestId'] as String, action: _permission!['action'] as String,
            question: question, version: payload['targetVersion'] as String?,
            expires: _permission!['expiresAt'] as int,
            valid: () => mounted && !widget.busy && widget.messageId == id && _remaining > 0 &&
                _status == 'pending' && _permission?['requestId'] == payload['requestId'] &&
                _permission?['targetVersion'] == payload['targetVersion'] && _steps.single['question'] == question,
            submit: () => widget.onPermissionDecision!(id, decision, payload),
          );
        } catch (_) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(
              content: Text(_label('本机连接器授权未确认，请检查会话状态', 'Device approval unconfirmed. Check the conversation.')),
            ));
          }
        } finally {
          _picking = false;
        }
        return;
      }
      if (_permission?['action'] == 'phone_flow' && decision == 'allow') {
        _picking = true;
        try {
          await BunnyPhone.submitOnce(
            context, payload['requestId'] as String, _steps.single['question'] as String,
            () => mounted && !widget.busy && widget.messageId == id && _remaining > 0 && _status == 'pending' &&
                _permission?['requestId'] == payload['requestId'] && _permission?['digest'] == payload['digest'],
            () => widget.onPermissionDecision!(id, decision, payload),
          );
        } catch (_) {
          if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: Text(_label('手机操控授权未确认，请检查会话状态', 'Phone approval unconfirmed. Check the conversation.')),
          ));
        } finally {
          _picking = false;
        }
        return;
      }
      if (_permission?['action'] == 'browser' && decision == 'allow') {
        _picking = true;
        try {
          await BunnyBrowser.approve(BunnyBrowser.mainOwner, payload['requestId'] as String,
            _steps.single['question'] as String,
            () => mounted && !widget.busy && widget.messageId == id && _remaining > 0 && _status == 'pending' &&
              _permission?['requestId'] == payload['requestId'] && _permission?['digest'] == payload['digest'],
            () => widget.onPermissionDecision!(id, decision, payload));
        } catch (_) {
          if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(_label('浏览器请求已失效或不可用','Browser request expired or unavailable'))));
        } finally {
          _picking = false;
        }
        return;
      }
      if (_permission?['action'] == 'mmx' && decision == 'allow') {
        _picking = true;
        try {
          if (!await BunnyMmx.approve(context, payload['requestId'] as String, _steps.first['question'] as String)) return;
          if (!mounted || widget.messageId != id || _remaining <= 0 || _status != 'pending') return;
        } finally {
          _picking = false;
        }
      }
      await widget.onPermissionDecision!(id, decision, payload);
      return;
    }
    final answer = _buildAnswer().trim();
    if (answer.isEmpty || widget.busy || _remaining <= 0) return;
    await widget.onAnswer(widget.messageId, answer);
  }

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

  Widget _header(BuildContext context, String effective) {
    final colors = Theme.of(context).colorScheme;
    final question = _steps.isEmpty ? _label('问题', 'Question') : '${_steps.first['question']}';
    Widget trailing;
    if (effective == 'pending') {
      trailing = Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          RepaintBoundary(
            child: ValueListenableBuilder<int>(
              valueListenable: _countdown,
              builder: (context, _, child) => Text(
                _label('剩余 ${_remaining}s', '${_remaining}s left'),
                key: Key('bunny.ask.countdown.${widget.messageId}'),
                style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
              ),
            ),
          ),
          IconButton(
            key: Key('bunny.ask.skip.${widget.messageId}'),
            tooltip: _label('跳过', 'Skip'),
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close_rounded, size: 18),
            onPressed: widget.busy ? null : () => widget.onSkip(widget.messageId),
          ),
        ],
      );
    } else if (effective == 'invalid') {
      trailing = Text(
        _label('需要重新申请', 'Request again'),
        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
      );
    } else if (effective == 'skipped') {
      final skippedAt = (widget.ask['skippedAt'] as num?)?.toInt() ?? (_createdAt + widget.timeoutSeconds * 1000);
      final statusLabel = !_isPermission && _remaining <= 0 ? _label('已过期', 'Expired') : _isPermission
          ? (skippedAt >= _createdAt + widget.timeoutSeconds * 1000
              ? _label('已过期', 'Expired')
              : _label('已跳过', 'Skipped'))
          : _label('已跳过', 'Skipped');
      trailing = Text(
        '$statusLabel · ${_clock(DateTime.fromMillisecondsSinceEpoch(skippedAt))}',
        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
      );
    } else {
      final permission = _permission;
      String statusLabel;
      if (permission != null) {
        final outcome = '${permission['outcome'] ?? ''}';
        final decision = permission['decision'];
        statusLabel = switch (outcome) {
          'needs_review' || 'claimed' => _label('结果待核对', 'Needs review'),
          'failed' => _label('执行失败', 'Failed'),
          'executed' => _label('已执行', 'Executed'),
          'denied' => _label('已拒绝', 'Denied'),
          _ => decision == 'allow'
              ? _label('已允许', 'Allowed')
              : decision == 'deny'
                  ? _label('已拒绝', 'Denied')
                  : _label('已回答', 'Answered'),
        };
      } else {
        statusLabel = _label('已回答', 'Answered');
      }
      trailing = Text(
        statusLabel,
        style: TextStyle(fontSize: 12, color: colors.primary, fontWeight: FontWeight.w600),
      );
    }
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 1),
          child: Icon(
            _isPermission ? Icons.shield_outlined : Icons.help_outline_rounded,
            key: _isPermission ? Key('bunny.ask.permission.${widget.messageId}') : null,
            size: 20,
            color: colors.primary,
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                question,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: colors.onSurface, height: 1.35),
              ),
              const SizedBox(height: 4),
              trailing,
            ],
          ),
        ),
      ],
    );
  }

  Widget _step(BuildContext context, int index, Map<String, dynamic> step) {
    final colors = Theme.of(context).colorScheme;
    final options = (step['options'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final multiple = step['multiple'] == true;
    final selected = _selected[index] ?? const <String>{};
    final question = '${step['question']}';
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_steps.length > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(question, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: colors.onSurface)),
            ),
          if (options.isNotEmpty)
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final option in options)
                  FilterChip(
                    key: Key('bunny.ask.option.${widget.messageId}.$index.${option['label']}'),
                    label: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(_optionLabel(option)),
                        if (_optionDescription(option).isNotEmpty)
                          Text(
                            _optionDescription(option),
                            style: TextStyle(fontSize: 11, color: colors.onSurfaceVariant),
                          ),
                      ],
                    ),
                    selected: selected.contains(option['label']),
                    onSelected: widget.busy ? null : (_) => _toggle(index, '${option['label']}', multiple),
                  ),
              ],
            ),
          if (!_isPermission) ...[
            const SizedBox(height: 8),
            TextField(
              key: Key('bunny.ask.custom.${widget.messageId}.$index'),
              controller: _controller(index),
              enabled: !widget.busy,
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

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final permission = _permission;
    var effective = _status;
    if (effective == 'pending' && _remaining <= 0) effective = 'skipped';
    if (_isPermission && permission?['unavailable'] == 'reissue_required' && effective != 'answered') {
      effective = 'invalid';
    }
    if (_isPermission && !_isStructuredPermission && effective == 'pending') effective = 'invalid';
    final steps = _steps;
    if (widget.panel && (effective != 'pending' || !_isStructuredPermission || steps.length != 1)) {
      return ApprovalHistory(widget.ask);
    }
    final mode = BunnyHome.mediaMode(context);
    final question = steps.firstOrNull?['question'];
    if(effective=='pending' && _isStructuredPermission && question is String && BunnyHome.managesGrants(context) &&
        (permission?['action']=='browser' || (widget.ask['expiresAt'] is int && permission?['risk']=='high' &&
        automaticGeneration(mode,'${permission?['action']}',question)))){
      return BunnyHome.grantControls(permission!['requestId'] as String,_manual(context,colors,permission,effective,steps));
    }
    if (effective == 'pending' && _isStructuredPermission && !widget.busy && steps.length == 1 &&
        widget.onPermissionDecision != null && question is String && permission?['action'] == 'browser') {
      final payload = _permissionPayload('allow')!;
      final id = widget.messageId;
      final request = BunnyTaskRequest.fromMap({...widget.ask,'expiresAtMs':widget.ask['expiresAt']},
          sessionId:BunnyBrowser.mainOwner);
      return BunnyBrowserDispatch(key:ValueKey(request.requestId),request:request,question:question,mode:mode,
        valid:()=>mounted && !widget.busy && !_picking && widget.messageId == id && _remaining>0 && _status=='pending' &&
            _permission?['requestId']==payload['requestId'] && _permission?['digest']==payload['digest'] &&
            BunnyHome.mediaMode(context)==mode,
        resolve:()=>widget.onPermissionDecision!(id,'allow',payload),
        fallback:_manual(context,colors,permission,effective,steps));
    }
    if (effective == 'pending' && _isStructuredPermission && !widget.busy &&
        widget.onPermissionDecision != null && question is String &&
        automaticMmx(mode, '${permission?['action']}', question)) {
      final id = permission!['requestId'] as String;
      return MmxDispatch(
        key: ValueKey(id), id: id, mode: mode, question: question,
        approve: BunnyMmx.approve,
        resolve: (decision) async {
          if (!mounted || _remaining <= 0 || _status != 'pending' || widget.busy ||
              _permission?['requestId'] != id || BunnyHome.mediaMode(context) != mode) throw StateError('stale_mmx');
          await widget.onPermissionDecision!(widget.messageId, decision, _permissionPayload(decision)!);
        },
        fallback: _manual(context, colors, permission, effective, steps),
      );
    }
    return _manual(context, colors, permission, effective, steps);
  }

  Widget _manual(BuildContext context, ColorScheme colors, Map<String, dynamic>? permission, String effective, List<Map<String, dynamic>> steps) {
    if (widget.panel && effective == 'pending' && permission != null && steps.length == 1) {
      final action = permission['action'];
      final question = '${steps.single['question']}';
      return ApprovalBody(
        id: permission['requestId'] as String, source: _label('Bunny 主聊', 'Bunny chat'),
        question: question, high: permission['risk'] == 'high',
        buttonKey: (choice) => Key('bunny.approval.$choice.${widget.messageId}'),
        target: action == 'browser' ? BunnyBrowserTarget(task:BunnyBrowser.mainOwner,question:question) : null,
        submit: (choice) => _submit(choice),
      );
    }
    final answer = widget.ask['answer'] as String?;
    final canEdit = _isPermission
        ? (effective == 'pending' && _isStructuredPermission)
        : _remaining > 0 && (effective == 'pending' || effective == 'skipped');
    final permissionDecision = _isPermission ? _selectedPermissionDecision : null;
    final canSubmit = _isPermission
        ? (_isStructuredPermission && permissionDecision != null)
        : _buildAnswer().trim().isNotEmpty;
    return Container(
      key: Key('bunny.ask.${widget.messageId}'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: colors.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _header(context, effective),
          if (effective == 'answered' && _isPermission)
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _permissionDecisionLabel(permission?['decision']),
                    style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant, height: 1.4),
                  ),
                  if (const ['claimed', 'needs_review'].contains('${permission?['outcome'] ?? ''}'))
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        _label('操作结果待核对，不会自动重放', 'Result needs review; it will not be replayed automatically'),
                        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant, height: 1.35),
                      ),
                    ),
                ],
              ),
            )
          else if (effective == 'answered' && answer != null && answer.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: Text(answer, style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant, height: 1.4)),
            ),
          if (canEdit && !_isPermission && effective == 'skipped' && !_expanded)
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: FilledButton.tonal(
                key: Key('bunny.ask.answer.${widget.messageId}'),
                onPressed: widget.busy
                    ? null
                    : () => setState(() {
                        _expanded = true;
                        _syncTimer();
                      }),
                child: Text(_label('回答问题', 'Answer')),
              ),
            ),
          if (_expanded && canEdit) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: Text(
                effective == 'skipped'
                    ? bunnyRelativeTime(DateTime.fromMillisecondsSinceEpoch(_createdAt), _now, zh: _zh)
                    : _isPermission
                        ? _label('选择允许或拒绝', 'Choose allow or deny')
                        : _label('请选择或输入回答', 'Choose or type an answer'),
                key: Key('bunny.ask.relative.${widget.messageId}'),
                style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
              ),
            ),
            for (var i = 0; i < steps.length; i++) _step(context, i, steps[i]),
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (effective == 'skipped')
                  TextButton(
                    onPressed: widget.busy ? null : () => setState(() {
                      _expanded = false;
                      _syncTimer();
                    }),
                    child: Text(_label('收起', 'Collapse')),
                  ),
                const SizedBox(width: 6),
                FilledButton(
                  key: Key('bunny.ask.submit.${widget.messageId}'),
                  onPressed: widget.busy || !canSubmit ? null : _submit,
                  child: Text(_label('提交', 'Submit')),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
