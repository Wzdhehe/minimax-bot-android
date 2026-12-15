// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:math' as math;

import 'package:flutter/material.dart';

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

/// The current model, thinking effort and context window of one role, e.g.
/// `MiniMax-M3.1-Flash · max · 512K`.
String bunnyModelSummary(BuildContext context, Map<String, dynamic>? data, String role) {
  final selection = data?[role];
  if (selection is! Map) return _label(context, '未选择', 'Not selected');
  final id = '${selection['modelId'] ?? ''}';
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

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _t(String zh, String en) => _zh ? zh : en;

  @override
  void initState() {
    super.initState();
    for (final model in widget.models) {
      if (model['providerId'] == widget.selected['providerId'] &&
          model['modelId'] == widget.selected['modelId']) {
        _model = model;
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
    });
  }

  String _roleTitle() => widget.role == 'task' ? _t('工作模型', 'Work model') : _t('助手模型', 'Assistant model');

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
                      title: Text('${option['modelId']}', maxLines: 2, overflow: TextOverflow.ellipsis),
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
                      child: Text(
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
                  onPressed: model == null ? null : _confirm,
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

Color _effortPaletteColor(int index, int count) {
  if (count <= 1) return _effortPalette.first;
  final t = (index / (count - 1)).clamp(0.0, 1.0) * (_effortPalette.length - 1);
  final low = t.floor().clamp(0, _effortPalette.length - 1);
  final high = t.ceil().clamp(0, _effortPalette.length - 1);
  final fraction = t - low;
  return Color.lerp(_effortPalette[low], _effortPalette[high], fraction) ?? _effortPalette[low];
}

/// A colorful reasoning-effort slider: weak on the left, strong on the right,
/// one fixed stop per level. Higher levels get a hotter glow and more moving
/// sparkles. The animation is a finite burst on selection so widget tests and
/// reduced-motion can settle; `disableAnimations` skips it entirely.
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
  late final AnimationController _burst = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 520),
    value: 1,
  );
  late final AnimationController _flow = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2200),
  );

  @override
  void initState() {
    super.initState();
    _flow.repeat();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _flow.stop();
      _flow.value = 0;
      _burst.value = 1;
    } else if (!_flow.isAnimating) {
      _flow.repeat();
    }
  }

  @override
  void didUpdateWidget(covariant _BunnyEffortSlider oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.selected != oldWidget.selected) {
      if (MediaQuery.disableAnimationsOf(context)) {
        _burst.value = 1;
      } else {
        _burst.forward(from: 0);
      }
    }
  }

  @override
  void dispose() {
    _flow.dispose();
    _burst.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final values = widget.values;
    if (values.isEmpty) return const SizedBox.shrink();
    final selectedIndex = widget.selected == null ? -1 : values.indexOf(widget.selected!);
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    const height = 68.0;
    const inset = 24.0;

    return LayoutBuilder(builder: (context, constraints) {
      final width = constraints.maxWidth;
      final span = math.max(0.0, width - inset * 2);
      double xFor(int index) {
        if (values.length == 1) return width / 2;
        return inset + span * (index / (values.length - 1));
      }

      void pick(double dx) {
        if (values.length == 1) {
          widget.onChanged(values.first);
          return;
        }
        if (span <= 0) return;
        final ratio = ((dx - inset) / span).clamp(0.0, 1.0);
        final index = (ratio * (values.length - 1)).round().clamp(0, values.length - 1);
        if (values[index] != widget.selected) widget.onChanged(values[index]);
      }

      return SizedBox(
        height: height,
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Positioned.fill(
              child: GestureDetector(
                key: const Key('bunny.effort.slider'),
                behavior: HitTestBehavior.opaque,
                onTapUp: (details) => pick(details.localPosition.dx),
                onHorizontalDragStart: (details) => pick(details.localPosition.dx),
                onHorizontalDragUpdate: (details) => pick(details.localPosition.dx),
                child: AnimatedBuilder(
                  animation: Listenable.merge([_flow, _burst]),
                  builder: (context, _) => RepaintBoundary(
                    child: CustomPaint(
                      painter: _EffortTrackPainter(
                        count: values.length,
                        selectedIndex: selectedIndex,
                        burst: reduceMotion ? 1 : _burst.value,
                        flow: reduceMotion ? 0 : _flow.value,
                      ),
                      size: Size(width, height),
                    ),
                  ),
                ),
              ),
            ),
            for (var i = 0; i < values.length; i++)
              Positioned(
                left: xFor(i) - 18,
                top: (height - 36) / 2,
                width: 36,
                height: 36,
                child: Semantics(
                  button: true,
                  label: values[i],
                  child: GestureDetector(
                    key: Key('bunny.effort.${values[i]}'),
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      if (widget.selected != values[i]) widget.onChanged(values[i]);
                    },
                    child: const SizedBox.expand(),
                  ),
                ),
              ),
          ],
        ),
      );
    });
  }
}

class _EffortTrackPainter extends CustomPainter {
  const _EffortTrackPainter({
    required this.count,
    required this.selectedIndex,
    required this.burst,
    required this.flow,
  });

  final int count;
  final int selectedIndex;
  final double burst;
  final double flow;

  @override
  void paint(Canvas canvas, Size size) {
    if (count <= 0) return;
    const trackHeight = 42.0;
    const inset = 24.0;
    final rect = Rect.fromLTWH(0, (size.height - trackHeight) / 2, size.width, trackHeight);
    final radius = const Radius.circular(trackHeight / 2);
    final track = RRect.fromRectAndRadius(rect, radius);
    final colors = [for (var i = 0; i < count; i++) _effortPaletteColor(i, count)];
    final centerY = size.height / 2;
    final span = math.max(0.0, size.width - inset * 2);
    double xFor(int index) {
      if (count == 1) return size.width / 2;
      return inset + span * (index / (count - 1));
    }

    // Dim full track: every stop stays visible in weak → strong order.
    final trackShader = LinearGradient(
      colors: [for (final color in colors) color.withValues(alpha: .30)],
    ).createShader(rect);
    canvas.drawRRect(track, Paint()..shader = trackShader);
    final innerStroke = RRect.fromRectAndRadius(rect.deflate(0.8), radius);
    canvas.drawRRect(
      innerStroke,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2
        ..color = Colors.black.withValues(alpha: .08),
    );

    final hasSelection = selectedIndex >= 0 && selectedIndex < count;
    final energy = count <= 1 ? 0.0 : (hasSelection ? selectedIndex / (count - 1) : 0.0);
    final isMax = hasSelection && selectedIndex == count - 1;
    final pulse = 0.5 - 0.5 * math.cos(flow * math.pi * 2);

    // Moving shimmer across the full dim track while no level is chosen.
    if (!hasSelection) {
      canvas.save();
      canvas.clipRRect(track);
      final band = math.max(54.0, size.width * .26);
      final cx = -band + (size.width + band * 2) * flow;
      final shimmer = Rect.fromLTWH(cx - band / 2, rect.top, band, rect.height);
      canvas.drawRect(
        shimmer,
        Paint()
          ..shader = LinearGradient(
            colors: [
              Colors.white.withValues(alpha: 0),
              Colors.white.withValues(alpha: .26),
              Colors.white.withValues(alpha: 0),
            ],
          ).createShader(shimmer),
      );
      canvas.restore();
    }

    if (hasSelection) {
      final thumbX = xFor(selectedIndex);
      // At the highest level the active gradient fills the whole pill,
      // including the right rounded cap beyond the last knob centre.
      final activeRight = isMax ? size.width : thumbX;
      final activeColors = [
        for (var i = 0; i < count; i++)
          colors[i].withValues(alpha: i <= selectedIndex ? 1 : 0),
      ];
      canvas.save();
      canvas.clipRRect(track);
      final activeShader = LinearGradient(colors: activeColors).createShader(rect);
      final activeRect = Rect.fromLTRB(0, rect.top, activeRight, rect.bottom);
      canvas.drawRect(activeRect, Paint()..shader = activeShader);
      canvas.drawRect(
        activeRect,
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Colors.white.withValues(alpha: .22), Colors.white.withValues(alpha: 0)],
          ).createShader(rect),
      );

      // Continuous flowing highlight along the active region.
      final band = math.max(44.0, activeRight * .34);
      final travel = activeRight + band * 2;
      final cx = -band + travel * flow;
      final shimmer = Rect.fromLTRB(
        math.max(0, cx - band / 2),
        rect.top,
        math.min(activeRight, cx + band / 2),
        rect.bottom,
      );
      if (shimmer.width > 0.5) {
        canvas.drawRect(
          shimmer,
          Paint()
            ..shader = LinearGradient(
              colors: [
                Colors.white.withValues(alpha: 0),
                Colors.white.withValues(alpha: .42 + energy * .16),
                Colors.white.withValues(alpha: 0),
              ],
            ).createShader(Rect.fromLTWH(cx - band / 2, rect.top, band, rect.height)),
        );
      }
      canvas.restore();

      final thumbColor = colors[selectedIndex];

      // Pulsing glow grows with each stronger level.
      if (selectedIndex >= 0) {
        final glowRadius = 14.0 + selectedIndex * 2.6 + pulse * 4.5;
        final glowPaint = Paint()
          ..color = thumbColor.withValues(alpha: (.32 + energy * .30 + pulse * .14).clamp(0.0, .9))
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, 6.5 + selectedIndex * 2.0 + pulse * 2.5);
        canvas.drawCircle(Offset(thumbX, centerY), glowRadius, glowPaint);
      }

      // Drifting sparkles inside the active area: more at higher levels.
      final sparkleCount = selectedIndex <= 1 ? 0 : selectedIndex * 4;
      for (var i = 0; i < sparkleCount; i++) {
        final seed = (i * 37 + 11) % 97;
        final travelRatio = (seed / 97 + flow * (0.35 + (i % 4) * 0.12)) % 1.0;
        final px = inset + (activeRight - inset) * travelRatio;
        final py = centerY + math.sin((flow * 2 + seed * .13) * math.pi * 2) * (8 + energy * 4);
        final alpha = (.22 + energy * .40 + pulse * .15) * (isMax ? 1.15 : 1.0);
        canvas.drawCircle(
          Offset(px.clamp(8.0, size.width - 8.0), py.clamp(rect.top + 4, rect.bottom - 4)),
          1.2 + (i % 3) * .65,
          Paint()..color = Colors.white.withValues(alpha: alpha.clamp(0.0, .85)),
        );
      }

      // Finite burst when the level changes: higher levels throw more sparks.
      if (selectedIndex >= 1 && burst < 1) {
        final ease = Curves.easeOutCubic.transform(burst);
        final sparkCount = 3 + selectedIndex * 3;
        for (var i = 0; i < sparkCount; i++) {
          final angle = (i / sparkCount) * math.pi * 2 + selectedIndex * .7;
          final sparkRadius = 15 + 32 * ease;
          final p = Offset(thumbX + math.cos(angle) * sparkRadius, centerY + math.sin(angle) * sparkRadius * .62);
          canvas.drawCircle(
            p,
            2.4 * (1 - ease) + .6,
            Paint()..color = thumbColor.withValues(alpha: ((1 - ease) * (.55 + energy * .35)).clamp(0.0, .9)),
          );
        }
      }

      // White knob with a colored core at every level.
      final knobRadius = 14.0 + (1 - burst) * 1.8 + pulse * .6;
      canvas.drawCircle(
        Offset(thumbX, centerY),
        knobRadius,
        Paint()
          ..color = Colors.black.withValues(alpha: .18)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4),
      );
      canvas.drawCircle(Offset(thumbX, centerY), knobRadius, Paint()..color = Colors.white);
      canvas.drawCircle(
        Offset(thumbX, centerY),
        knobRadius - 4.6,
        Paint()..color = thumbColor.withValues(alpha: .84 + energy * .14),
      );
    }

    // Prominent fixed stops: every level shows a white ring and a dark
    // colored centre so the preset positions stay obvious on any track.
    for (var i = 0; i < count; i++) {
      if (i == selectedIndex) continue;
      final x = xFor(i);
      final point = Offset(x, centerY);
      canvas.drawCircle(
        point,
        5.4,
        Paint()
          ..color = Colors.black.withValues(alpha: .16)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1.5),
      );
      canvas.drawCircle(point, 5.0, Paint()..color = Colors.white.withValues(alpha: .96));
      canvas.drawCircle(
        point,
        2.8,
        Paint()..color = Color.lerp(colors[i], Colors.black, .28) ?? colors[i],
      );
    }
  }

  @override
  bool shouldRepaint(covariant _EffortTrackPainter oldDelegate) =>
      oldDelegate.count != count ||
      oldDelegate.selectedIndex != selectedIndex ||
      oldDelegate.burst != burst ||
      oldDelegate.flow != flow;
}
