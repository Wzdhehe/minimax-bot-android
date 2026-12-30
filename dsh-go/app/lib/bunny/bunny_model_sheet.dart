// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/l10n.dart';

/// `524288` → `512K`, `1000000` → `1M`; the same units model context
/// windows are quoted in throughout the app.
String bunnyFormatTokens(int value) {
  if (value >= 1000000 && value % 1000000 == 0) return '${value ~/ 1000000}M';
  if (value >= 1000 && value % 1000 == 0) return '${value ~/ 1000}K';
  if (value >= 1048576 && value % 1048576 == 0) return '${value ~/ 1048576}M';
  if (value >= 1024 && value % 1024 == 0) return '${value ~/ 1024}K';
  return '$value';
}

String _label(BuildContext context, String zh, String en) =>
    Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

/// Official mcode `sortThinkingEffortOptions` ranks
/// (`packages/shared/src/thinking-effort.ts`).
const _bunnyEffortRanks = <String, int>{
  'off': 1, 'none': 1, 'on': 2, 'minimal': 3, 'min': 3, 'low': 4, 'light': 4,
  'medium': 5, 'med': 5, 'normal': 5, 'standard': 5, 'high': 6, 'xhigh': 7,
  'x-high': 7, 'max': 8, 'maximum': 8, 'ultra': 9,
};

/// Deduplicates effort levels and applies the official weak-to-strong slot
/// sort. `default` and unknown vendor names keep their original slot positions.
List<String> bunnySortEfforts(Iterable<String> input) {
  final unique = <String>[];
  for (final raw in input) {
    final value = raw.trim();
    if (value.isNotEmpty && !unique.contains(value)) unique.add(value);
  }
  final slots = <int>[];
  final known = <({int rank, int order, String option})>[];
  for (var i = 0; i < unique.length; i++) {
    final rank = _bunnyEffortRanks[unique[i].toLowerCase()];
    if (rank == null) continue;
    slots.add(i);
    known.add((rank: rank, order: i, option: unique[i]));
  }
  if (known.length < 2) return unique;
  known.sort((a, b) {
    final byRank = a.rank.compareTo(b.rank);
    return byRank != 0 ? byRank : a.order.compareTo(b.order);
  });
  final sorted = [...unique];
  for (var i = 0; i < slots.length; i++) {
    sorted[slots[i]] = known[i].option;
  }
  return sorted;
}

String bunnyEffortLabel(BuildContext context, String? value) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  if (value == null || value.isEmpty) return zh ? '模型默认' : 'Model default';
  return switch (value) {
    'none' || 'off' => zh ? '关闭' : 'Off',
    'minimal' => zh ? '最低' : 'Minimal',
    'low' => zh ? '低' : 'Low',
    'medium' => zh ? '中' : 'Medium',
    'high' => zh ? '高' : 'High',
    'xhigh' => zh ? '极高' : 'Extra high',
    'max' => zh ? '最高' : 'Max',
    _ => value,
  };
}

Map<String, dynamic>? bunnyModelEntry(Map<String, dynamic>? data, Map selection) {
  final models = (data?['models'] as List? ?? const []).whereType<Map>();
  for (final model in models) {
    if (model['providerId'] == selection['providerId'] && model['modelId'] == selection['modelId']) {
      return Map<String, dynamic>.from(model);
    }
  }
  return null;
}

String bunnyModelName(Map selection) =>
    selection['providerId'] == 'bunny-subscription' && selection['modelId'] == 'DeepSeek-Flash'
        ? 'DeepSeek V4.1 Flash 1214'
        : "${selection['modelId'] ?? ''}";

/// The current model, thinking effort and context window of one role, e.g.
/// `MiniMax-M3.1-Flash · max · 512K`.
String bunnyModelSummary(BuildContext context, Map<String, dynamic>? data, String role) {
  final selection = data?[role];
  if (selection is! Map) return _label(context, '未选择', 'Not selected');
  final id = bunnyModelName(selection);
  if (id.isEmpty) return _label(context, '未选择', 'Not selected');
  final entry = bunnyModelEntry(data, selection);
  final efforts = (entry?['efforts'] as List? ?? const []).whereType<String>().toList();
  final effort = selection['effort'];
  final effortText = effort is String && effort.isNotEmpty
      ? effort
      : (efforts.isNotEmpty ? _label(context, '默认', 'default') : null);
  final window = selection['contextWindow'] ?? entry?['contextWindow'];
  final contextText = window is num && window > 0 ? bunnyFormatTokens(window.toInt()) : null;
  return [id, ?effortText, ?contextText].join(' · ');
}

String bunnyModelContextLabel(BuildContext context, Map<String, dynamic>? data, String role) {
  final selection = data?[role];
  if (selection is! Map) return _label(context, '模型默认', 'Model default');
  final entry = bunnyModelEntry(data, selection);
  final window = selection['contextWindow'] ?? entry?['contextWindow'];
  if (window is num && window > 0) return bunnyFormatTokens(window.toInt());
  return _label(context, '模型默认', 'Model default');
}

/// One model picker sheet: switch the model and its thinking effort, and show
/// the context window configured for the model. Returns the `/bunny/model`
/// payload when the user confirms.
class BunnyModelSheet extends StatefulWidget {
  const BunnyModelSheet({
    super.key,
    required this.role,
    required this.models,
    required this.selected,
  });

  final String role;
  final List<Map<String, dynamic>> models;
  final Map<String, dynamic> selected;

  @override
  State<BunnyModelSheet> createState() => _BunnyModelSheetState();
}

class _BunnyModelSheetState extends State<BunnyModelSheet> {
  Map<String, dynamic>? _model;
  String? _effort;
  final _window = TextEditingController();
  bool get _custom => widget.role == 'subagent' || widget.role == 'review';
  bool get _invalidWindow {
    if (!_custom || _window.text.isEmpty) return false;
    final n = int.tryParse(_window.text);
    final max = _model?['contextWindow'];
    return n == null || n <= 0 || n > 2147483647 || (max is num && max > 0 && n > max);
  }

  @override
  void dispose() {
    _window.dispose();
    super.dispose();
  }

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _t(String zh, String en) => _zh ? zh : en;

  @override
  void initState() {
    super.initState();
    for (final model in widget.models) {
      if (model['providerId'] == widget.selected['providerId'] &&
          model['modelId'] == widget.selected['modelId']) {
        _model = model;
        if (_custom && widget.selected['contextWindow'] is int) {
          _window.text = widget.selected['contextWindow'].toString();
        }
        break;
      }
    }
    _model ??= widget.models.isEmpty ? null : widget.models.first;
    final effort = widget.selected['effort'];
    final efforts = _effortsOf(_model);
    if (effort is String && effort.isNotEmpty && efforts.contains(effort)) _effort = effort;
  }

  List<String> _effortsOf(Map<String, dynamic>? model) => bunnySortEfforts(
        (model?['efforts'] as List? ?? const [])
            .whereType<String>()
            .where((value) => value != 'default'),
      );

  void _selectModel(Map<String, dynamic> model) {
    if (_model?['providerId'] == model['providerId'] && _model?['modelId'] == model['modelId']) return;
    setState(() {
      _model = model;
      _effort = null;
      _window.clear();
    });
  }

  void _confirm() {
    final model = _model;
    if (model == null) return;
    Navigator.pop(context, <String, dynamic>{
      'role': widget.role,
      'providerId': model['providerId'],
      'modelId': model['modelId'],
      if (_effort != null) 'effort': _effort,
      if (_custom && _window.text.isNotEmpty) 'contextWindow': int.parse(_window.text),
    });
  }

  L10n get l => lookupL10n(Localizations.localeOf(context));
  String _roleTitle() => switch(widget.role) {
    'subagent' => l.bunnyExecChildModel,
    'review' => l.bunnyExecReviewModel,
    'task' => _t('工作模型', 'Work model'),
    _ => _t('助手模型', 'Assistant model'),
  };

  String _contextText() {
    final model = _model;
    final window = model?['contextWindow'];
    if (window is num && window > 0) return bunnyFormatTokens(window.toInt());
    return _t('模型默认', 'Model default');
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final model = _model;
    final efforts = _effortsOf(model);
    final maxHeight = MediaQuery.sizeOf(context).height * .86;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: maxHeight),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  _roleTitle(),
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.only(bottom: 8),
                children: [
                  for (final option in widget.models)
                    ListTile(
                      key: Key('bunny.model.option.${widget.role}.${option['providerId']}.${option['modelId']}'),
                      leading: DecoratedBox(
                        decoration: BoxDecoration(
                          color: colors.primaryContainer,
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(11),
                          child: Icon(Icons.hub_outlined, color: colors.primary, size: 21),
                        ),
                      ),
                      title: Text(bunnyModelName(option), maxLines: 2, overflow: TextOverflow.ellipsis),
                      subtitle: Text(_modelSubtitle(option, selected: identical(option, model))),
                      trailing: identical(option, model) ? const Icon(Icons.check_circle_rounded) : null,
                      onTap: () => _selectModel(option),
                    ),
                  if (model != null) ...[
                    const Divider(indent: 20, endIndent: 20, height: 24),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(20, 0, 20, 6),
                      child: Row(
                        children: [
                          Text(
                            _t('思考强度', 'Reasoning effort'),
                            style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                          ),
                          const SizedBox(width: 10),
                          Text(
                            _effort ?? _t('模型默认', 'Model default'),
                            key: const Key('bunny.effort.current'),
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w700,
                              color: efforts.isEmpty ? colors.onSurfaceVariant : colors.primary,
                            ),
                          ),
                          const Spacer(),
                          TextButton(
                            key: const Key('bunny.effort.default'),
                            onPressed: _effort == null ? null : () => setState(() => _effort = null),
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(horizontal: 10),
                              minimumSize: const Size(0, 32),
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: Text(_t('使用默认', 'Use default')),
                          ),
                        ],
                      ),
                    ),
                    if (efforts.isEmpty)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 2, 20, 12),
                        child: Text(
                          _t('此模型未提供思考强度档位', 'This model exposes no reasoning effort levels'),
                          style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant),
                        ),
                      )
                    else
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 2, 20, 12),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            _BunnyEffortSlider(
                              values: efforts,
                              selected: _effort,
                              onChanged: (value) {
                                if (_effort != value) setState(() => _effort = value);
                              },
                            ),
                          ],
                        ),
                      ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
                      child: Row(
                        children: [
                          Text(
                            _t('上下文长度', 'Context length'),
                            style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                          ),
                          const Spacer(),
                          Text(
                            _contextText(),
                            key: const Key('bunny.model.context'),
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: colors.onSurface),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
                      child: _custom ? TextField(
                        key: const Key('bunny.model.window'),
                        controller: _window,
                        keyboardType: TextInputType.number,
                        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                        onChanged: (_) => setState(() {}),
                        decoration: InputDecoration(
                          labelText: l.bunnyExecContextOverride, hintText: l.bunnyExecContextDefault,
                          errorText: _invalidWindow ? l.bunnyExecContextInvalid : null, errorMaxLines: 2,
                        ),
                      ) : Text(
                        _t('来自模型设置', 'From model settings'),
                        style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                      ),
                    ),
                  ],
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const Key('bunny.model.confirm'),
                  onPressed: model == null || _invalidWindow ? null : _confirm,
                  child: Text(_t('完成', 'Done')),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  String _modelSubtitle(Map<String, dynamic> option, {required bool selected}) {
    final provider = '${option['name'] ?? ''}';
    final efforts = _effortsOf(option);
    final effort = selected
        ? (_effort ?? (efforts.isNotEmpty ? _t('默认', 'default') : null))
        : null;
    final window = selected ? _contextText() : (option['contextWindow'] is num
        ? bunnyFormatTokens((option['contextWindow'] as num).toInt())
        : null);
    return [
      if (provider.isNotEmpty) provider,
      ?effort,
      if (window != null && window != _t('模型默认', 'Model default')) window,
    ].join(' · ');
  }
}

const _effortPalette = [
  Color(0xFF22C55E),
  Color(0xFF14B8A6),
  Color(0xFF0EA5E9),
  Color(0xFFF59E0B),
  Color(0xFFF97316),
  Color(0xFFEF4444),
];

Color _effortPaletteAt(double t) {
  final clamped = t.clamp(0.0, 1.0) * (_effortPalette.length - 1);
  final low = clamped.floor().clamp(0, _effortPalette.length - 1);
  final high = clamped.ceil().clamp(0, _effortPalette.length - 1);
  return Color.lerp(_effortPalette[low], _effortPalette[high], clamped - low) ?? _effortPalette[low];
}

/// A reasoning-effort slider: weak on the left, strong on the right, one
/// preset stop per level and a large solid white thumb. The thumb can be
/// dragged continuously and magnetically snaps to nearby presets; taps and
/// programmatic changes settle with the same short animation so colors and
/// position glide instead of jumping. At the highest level a bright light
/// streak flows from right to left across the full pill.
class _BunnyEffortSlider extends StatefulWidget {
  const _BunnyEffortSlider({
    required this.values,
    required this.selected,
    required this.onChanged,
  });

  final List<String> values;
  final String? selected;
  final ValueChanged<String> onChanged;

  @override
  State<_BunnyEffortSlider> createState() => _BunnyEffortSliderState();
}

class _BunnyEffortSliderState extends State<_BunnyEffortSlider> with TickerProviderStateMixin {
  static const _height = 68.0;
  static const _inset = 24.0;
  static const _snapZone = 0.34;

  late final AnimationController _flow = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  );
  late final AnimationController _settle = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 220),
  );

  double _position = 0;
  bool _hasPosition = false;
  bool _dragging = false;
  double? _dragRaw;
  int? _snapTarget;
  double? _settleFrom;
  double? _settleTo;
  bool _reduceMotion = false;
  bool _flowShown = false;

  int get _count => widget.values.length;
  int get _selectedIndex => widget.selected == null ? -1 : widget.values.indexOf(widget.selected!);

  @override
  void initState() {
    super.initState();
    final index = _selectedIndex;
    if (index >= 0) {
      _position = index.toDouble();
      _hasPosition = true;
    }
    _settle.addListener(_onSettleTick);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Respect the system reduce-motion setting, but not the in-app low-tier
    // performance heuristic: this explicit effect is part of the control.
    final reduce = MediaQuery.disableAnimationsOf(context) ||
        WidgetsBinding.instance.platformDispatcher.accessibilityFeatures.disableAnimations;
    _reduceMotion = reduce;
    _syncFlow();
  }

  @override
  void didUpdateWidget(covariant _BunnyEffortSlider oldWidget) {
    super.didUpdateWidget(oldWidget);
    final oldIndex = oldWidget.selected == null ? -1 : oldWidget.values.indexOf(oldWidget.selected!);
    final newIndex = _selectedIndex;
    if (newIndex != oldIndex) _flowShown = false;
    if (widget.values.length != oldWidget.values.length) {
      _settle.stop();
      _position = newIndex >= 0 ? newIndex.toDouble() : 0;
      _hasPosition = newIndex >= 0;
    } else if (newIndex < 0) {
      if (_hasPosition) {
        _settle.stop();
        _hasPosition = false;
        _position = 0;
      }
    } else if (newIndex != oldIndex && !_dragging) {
      if (_settleTo != newIndex.toDouble()) _animateToIndex(newIndex);
    }
    _syncFlow();
  }

  @override
  void dispose() {
    _settle.removeListener(_onSettleTick);
    _flow.dispose();
    _settle.dispose();
    super.dispose();
  }

  bool get _shouldFlow {
    if (_reduceMotion || !_hasPosition || _count <= 1) return false;
    return _position > _count - 2.001;
  }

  void _syncFlow() {
    // One sweep on entry or selection. An unchanged sheet must settle.
    if (!_shouldFlow) {
      _flowShown = false;
      _flow.stop();
    } else if (!_flowShown) {
      _flowShown = true;
      _flow.forward(from: 0);
    }
  }

  void _onSettleTick() {
    final from = _settleFrom;
    final to = _settleTo;
    if (from == null || to == null) return;
    final t = Curves.easeOutCubic.transform(_settle.value);
    if (mounted) {
      setState(() => _position = from + (to - from) * t);
    }
    if (_settle.isCompleted) {
      _settleFrom = null;
      _settleTo = null;
      _syncFlow();
    }
  }

  void _animateToIndex(int index) {
    if (_count <= 0) return;
    final target = index.clamp(0, _count - 1).toDouble();
    if (!_hasPosition) {
      setState(() {
        _position = target;
        _hasPosition = true;
      });
      _syncFlow();
      return;
    }
    if ((_position - target).abs() < 0.001) {
      _syncFlow();
      return;
    }
    _settle.stop();
    _settleFrom = _position;
    _settleTo = target;
    _settle.forward(from: 0);
  }

  double _indexFromDx(double dx, double width) {
    if (_count <= 1) return 0;
    final span = math.max(0.0, width - _inset * 2);
    if (span <= 0) return 0;
    return ((dx - _inset) / span).clamp(0.0, 1.0) * (_count - 1);
  }

  void _selectTarget(int index) {
    if (_count <= 0) return;
    final target = index.clamp(0, _count - 1);
    _snapTarget = null;
    if (widget.selected != widget.values[target]) {
      HapticFeedback.selectionClick();
      widget.onChanged(widget.values[target]);
    }
    _animateToIndex(target);
  }

  void _tapAt(double dx, double width) {
    if (_count <= 0) return;
    _selectTarget(_indexFromDx(dx, width).round());
  }

  void _dragStart(double dx, double width) {
    if (_count <= 0) return;
    _settle.stop();
    _settleFrom = null;
    _settleTo = null;
    _dragging = true;
    _snapTarget = null;
    final raw = _indexFromDx(dx, width);
    _dragRaw = raw;
    setState(() {
      _position = raw;
      _hasPosition = true;
    });
    _syncFlow();
  }

  void _dragUpdate(double dx, double width) {
    if (!_dragging || _count <= 0) return;
    final raw = _indexFromDx(dx, width);
    _dragRaw = raw;
    var position = raw;
    if (_count > 1) {
      final nearest = raw.round().clamp(0, _count - 1);
      final distance = (raw - nearest).abs();
      if (distance < _snapZone) {
        final pull = 1 - distance / _snapZone;
        final eased = Curves.easeOutCubic.transform(pull);
        position = raw + (nearest - raw) * eased;
        if (_snapTarget != nearest) {
          _snapTarget = nearest;
          if (widget.selected != widget.values[nearest]) {
            HapticFeedback.selectionClick();
            widget.onChanged(widget.values[nearest]);
          }
        }
      } else {
        _snapTarget = null;
      }
    }
    setState(() {
      _position = position;
      _hasPosition = true;
    });
    _syncFlow();
  }

  void _dragEnd() {
    if (!_dragging) return;
    final raw = _dragRaw ?? _position;
    final target = raw.round().clamp(0, _count - 1);
    _dragging = false;
    _dragRaw = null;
    _snapTarget = null;
    if (_count > 0 && widget.selected != widget.values[target]) {
      HapticFeedback.selectionClick();
      widget.onChanged(widget.values[target]);
    }
    _animateToIndex(target);
    _syncFlow();
  }

  @override
  Widget build(BuildContext context) {
    final values = widget.values;
    if (values.isEmpty) return const SizedBox.shrink();
    final colors = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final hasSelection = _hasPosition && (_selectedIndex >= 0 || _dragging);
    final maxEnergy = hasSelection && _count > 1
        ? ((_position - (_count - 2)) / 1.0).clamp(0.0, 1.0)
        : 0.0;
    final trackColor = dark ? const Color(0xFF3A3A3C) : const Color(0xFFE5E5EA);
    final activeDotColor = Colors.white.withValues(alpha: .58);
    final inactiveDotColor = dark ? Colors.white.withValues(alpha: .30) : colors.onSurface.withValues(alpha: .26);

    return SizedBox(
      height: _height,
      child: LayoutBuilder(builder: (context, constraints) {
        final width = constraints.maxWidth;
        double xFor(int index) {
          if (values.length == 1) return width / 2;
          return _inset + math.max(0.0, width - _inset * 2) * (index / (values.length - 1));
        }

        return Stack(
          clipBehavior: Clip.none,
          children: [
            Positioned.fill(
              child: GestureDetector(
                key: const Key('bunny.effort.slider'),
                behavior: HitTestBehavior.opaque,
                onTapUp: (details) => _tapAt(details.localPosition.dx, width),
                onHorizontalDragStart: (details) => _dragStart(details.localPosition.dx, width),
                onHorizontalDragUpdate: (details) => _dragUpdate(details.localPosition.dx, width),
                onHorizontalDragEnd: (_) => _dragEnd(),
                onHorizontalDragCancel: _dragEnd,
                child: RepaintBoundary(
                  child: CustomPaint(
                    painter: _EffortTrackPainter(
                      count: values.length,
                      position: _position,
                      hasSelection: hasSelection,
                      flow: _reduceMotion ? null : _flow,
                      maxEnergy: maxEnergy,
                      trackColor: trackColor,
                      activeDotColor: activeDotColor,
                      inactiveDotColor: inactiveDotColor,
                    ),
                    size: Size(width, _height),
                  ),
                ),
              ),
            ),
            for (var i = 0; i < values.length; i++)
              Positioned(
                left: xFor(i) - 18,
                top: (_height - 36) / 2,
                child: IgnorePointer(
                  child: Semantics(
                    button: true,
                    label: values[i],
                    child: SizedBox(
                      key: Key('bunny.effort.${values[i]}'),
                      width: 36,
                      height: 36,
                    ),
                  ),
                ),
              ),
          ],
        );
      }),
    );
  }
}

class _EffortTrackPainter extends CustomPainter {
  _EffortTrackPainter({
    required this.count,
    required this.position,
    required this.hasSelection,
    required this.flow,
    required this.maxEnergy,
    required this.trackColor,
    required this.activeDotColor,
    required this.inactiveDotColor,
  }) : super(repaint: flow);

  final int count;
  final double position;
  final bool hasSelection;
  final Animation<double>? flow;
  final double maxEnergy;
  final Color trackColor;
  final Color activeDotColor;
  final Color inactiveDotColor;

  @override
  void paint(Canvas canvas, Size size) {
    if (count <= 0) return;
    final flow = this.flow?.value ?? 0.0;
    const trackHeight = 38.0;
    const inset = 24.0;
    final rect = Rect.fromLTWH(0, (size.height - trackHeight) / 2, size.width, trackHeight);
    final radius = const Radius.circular(trackHeight / 2);
    final track = RRect.fromRectAndRadius(rect, radius);
    final centerY = size.height / 2;
    final span = math.max(0.0, size.width - inset * 2);

    double xFor(double index) {
      if (count == 1) return size.width / 2;
      return inset + span * (index / (count - 1)).clamp(0.0, 1.0);
    }

    // Neutral pill track: all strength color lives in the filled part.
    canvas.drawRRect(track, Paint()..color = trackColor);
    canvas.drawRRect(
      RRect.fromRectAndRadius(rect.deflate(0.5), radius),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = Colors.black.withValues(alpha: .12),
    );

    if (hasSelection) {
      final thumbX = xFor(position);
      final atMax = count > 1 && position >= count - 1 - .02;
      final fillRight = atMax ? size.width : thumbX;
      canvas.save();
      canvas.clipRRect(track);
      final fill = Rect.fromLTRB(0, rect.top, fillRight, rect.bottom);
      final gradient = LinearGradient(
        colors: [for (var i = 0; i <= 8; i++) _effortPaletteAt(i / 8)],
      ).createShader(rect);
      canvas.drawRect(fill, Paint()..shader = gradient);
      canvas.drawRect(
        fill,
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Colors.white.withValues(alpha: .16), Colors.white.withValues(alpha: 0)],
          ).createShader(rect),
      );

      // Highest level: a light/electric streak and sparks travel right → left.
      if (maxEnergy > .001) {
        final band = math.max(92.0, size.width * .34);
        final period = size.width + band * 2;
        for (var k = 0; k < 2; k++) {
          final phase = (flow + k * .5) % 1.0;
          final cx = size.width + band - period * phase;
          final bandRect = Rect.fromLTWH(cx - band / 2, rect.top, band, rect.height);
          canvas.drawRect(
            bandRect,
            Paint()
              ..color = const Color(0xFF8CEBFF).withValues(alpha: .34 * maxEnergy)
              ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 11),
          );
          canvas.drawRect(
            bandRect,
            Paint()
              ..shader = LinearGradient(
                colors: [
                  const Color(0xFF8CEBFF).withValues(alpha: 0),
                  Colors.white.withValues(alpha: .88 * maxEnergy),
                  const Color(0xFF8CEBFF).withValues(alpha: 0),
                ],
              ).createShader(bandRect),
          );
        }
        for (var i = 0; i < 7; i++) {
          final seed = (i * 29 + 7) % 97;
          final phase = ((seed / 97) + flow * (.72 + (i % 3) * .14)) % 1.0;
          final x = size.width + 18 - (size.width + 36) * phase;
          final y = rect.top + 7 + (seed % 23) / 23 * (trackHeight - 14);
          final tail = 9.0 + (i % 3) * 5;
          canvas.drawLine(
            Offset(x, y),
            Offset(x + tail, y),
            Paint()
              ..color = Colors.white.withValues(alpha: .62 * maxEnergy)
              ..strokeWidth = 1.7
              ..strokeCap = StrokeCap.round
              ..maskFilter = MaskFilter.blur(BlurStyle.normal, 1.2),
          );
        }
      }
      canvas.restore();
    }

    // Small solid preset dots, like the reference slider.
    for (var i = 0; i < count; i++) {
      final x = xFor(i.toDouble());
      final active = hasSelection && i <= position + .16;
      canvas.drawCircle(
        Offset(x, centerY),
        4.2,
        Paint()..color = active ? activeDotColor : inactiveDotColor,
      );
    }

    if (hasSelection) {
      final thumbX = xFor(position);
      // Large solid white circle; it covers the fill edge so color never ends
      // in a hard vertical seam.
      canvas.drawCircle(
        Offset(thumbX, centerY + 1.2),
        22.8,
        Paint()
          ..color = Colors.black.withValues(alpha: .30)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5.5),
      );
      canvas.drawCircle(Offset(thumbX, centerY), 23.0, Paint()..color = Colors.white);
    }
  }

  @override
  bool shouldRepaint(covariant _EffortTrackPainter oldDelegate) =>
      oldDelegate.count != count ||
      oldDelegate.position != position ||
      oldDelegate.hasSelection != hasSelection ||
      oldDelegate.flow != flow ||
      oldDelegate.maxEnergy != maxEnergy ||
      oldDelegate.trackColor != trackColor ||
      oldDelegate.activeDotColor != activeDotColor ||
      oldDelegate.inactiveDotColor != inactiveDotColor;
}
