// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';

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
    this.now,
    this.timeoutSeconds = 60,
    this.busy = false,
  });

  final String messageId;
  final Map<String, dynamic> ask;
  final Future<void> Function(String messageId) onSkip;
  final Future<void> Function(String messageId, String answer) onAnswer;
  final DateTime Function()? now;
  final int timeoutSeconds;
  final bool busy;

  @override
  State<BunnyAskCard> createState() => _BunnyAskCardState();
}

class _BunnyAskCardState extends State<BunnyAskCard> {
  Timer? _timer;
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
    final end = _createdAt + widget.timeoutSeconds * 1000;
    final left = end - _now.millisecondsSinceEpoch;
    return left < 0 ? 0 : (left / 1000).ceil();
  }

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;
  bool get _isPermission => widget.ask['permission'] is Map;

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
    _expanded = _status == 'pending';
    _syncTimer();
  }

  @override
  void didUpdateWidget(covariant BunnyAskCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.messageId != widget.messageId || oldWidget.ask['status'] != widget.ask['status']) {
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
    if (_status == 'pending') {
      _timer = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
    }
  }

  void _tick() {
    if (!mounted) return;
    setState(() {});
    if (_status == 'pending' && _remaining <= 0 && !_autoSkipped) {
      _autoSkipped = true;
      _timer?.cancel();
      _timer = null;
      unawaited(widget.onSkip(widget.messageId));
    }
  }

  @override
  void dispose() {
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

  Future<void> _submit() async {
    if (_isPermission && (_status != 'pending' || _remaining <= 0)) {
      if (mounted) setState(() {});
      return;
    }
    final answer = _buildAnswer().trim();
    if (answer.isEmpty || widget.busy) return;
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
          Text(
            '${_label('刚刚', 'now')} ${_remaining}s',
            key: Key('bunny.ask.countdown.${widget.messageId}'),
            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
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
    } else if (effective == 'skipped') {
      final skippedAt = (widget.ask['skippedAt'] as num?)?.toInt() ?? (_createdAt + widget.timeoutSeconds * 1000);
      final statusLabel = _isPermission
          ? (skippedAt >= _createdAt + widget.timeoutSeconds * 1000
              ? _label('已过期', 'Expired')
              : _label('已跳过', 'Skipped'))
          : _label('已跳过', 'Skipped');
      trailing = Text(
        '$statusLabel · ${_clock(DateTime.fromMillisecondsSinceEpoch(skippedAt))}',
        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
      );
    } else {
      trailing = Text(
        _label('已回答', 'Answered'),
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
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    var effective = _status;
    if (effective == 'pending' && _remaining <= 0) effective = 'skipped';
    final steps = _steps;
    final answer = widget.ask['answer'] as String?;
    final canEdit = _isPermission
        ? effective == 'pending'
        : (effective == 'pending' || effective == 'skipped');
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
          if (effective == 'answered' && answer != null && answer.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: Text(answer, style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant, height: 1.4)),
            ),
          if (!_isPermission && effective == 'skipped' && !_expanded)
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 0, 0),
              child: FilledButton.tonal(
                key: Key('bunny.ask.answer.${widget.messageId}'),
                onPressed: widget.busy
                    ? null
                    : () => setState(() {
                        _expanded = true;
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
                    onPressed: widget.busy ? null : () => setState(() => _expanded = false),
                    child: Text(_label('收起', 'Collapse')),
                  ),
                const SizedBox(width: 6),
                FilledButton(
                  key: Key('bunny.ask.submit.${widget.messageId}'),
                  onPressed: widget.busy || _buildAnswer().trim().isEmpty ? null : _submit,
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
