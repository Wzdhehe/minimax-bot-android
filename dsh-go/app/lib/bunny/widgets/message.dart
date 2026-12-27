// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import '../bunny_diagnostics.dart' show bunnyLog;
import '../bunny_performance.dart' as perf;
import 'package:file_picker/file_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import 'protocol.dart';
import 'plots.dart';
import 'painter.dart';

class WidgetMessage extends StatefulWidget {
  const WidgetMessage({
    super.key,
    required this.text,
    required this.eligible,
    required this.enabled,
    required this.streaming,
    required this.valid,
    required this.fill,
    required this.markdown,
  });
  final String text;
  final bool eligible, enabled, streaming;
  final bool Function() valid;
  final bool Function(String) fill;
  final Widget Function(String) markdown;
  @override
  State<WidgetMessage> createState() => _Segments();
}

class _Segments extends State<WidgetMessage> {
  List<MavisPart>? cache;
  @override
  void didUpdateWidget(WidgetMessage old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text || old.streaming != widget.streaming) cache = null;
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.eligible) return widget.markdown(widget.text);
    final parts = cache ??= splitMavis(widget.text, streaming: widget.streaming);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final (i, p) in parts.indexed)
          if (widget.enabled && (p.pending || widget.streaming && p.envelope != null))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Semantics(
                label: 'Generating visualization',
                child: LinearProgressIndicator(value: MediaQuery.disableAnimationsOf(context) ? 0.5 : null),
              ),
            )
          else if (p.envelope != null && widget.enabled)
            _Card(
              key: ValueKey((i, p.envelope!.data.single.content, p.envelope!.attributes.toString())),
              spec: p.envelope!,
              valid: widget.valid,
              fill: widget.fill,
            )
          else if (widget.streaming || p.plain || p.envelope != null)
            Text(p.text)
          else if (p.text.trim().isNotEmpty)
            widget.markdown(p.text.trimRight()),
      ],
    );
  }
}

Uri? visualLink(String? source) {
  if (source == null || source.contains('\\') || source.contains(RegExp(r'\s'))) return null;
  final uri = Uri.tryParse(source);
  if (uri == null || uri.scheme != 'https' || uri.userInfo.isNotEmpty || uri.port != 443) return null;
  if (!RegExp(r'^(?:[a-z0-9-]+\.)+[a-z]{2,24}$').hasMatch(uri.host) ||
      RegExp(r'\.(local|internal|localhost|home|lan)$').hasMatch(uri.host))
    return null;
  return uri;
}

class _Card extends StatefulWidget {
  const _Card({super.key, required this.spec, required this.valid, required this.fill});
  final MavisEnvelope spec;
  final bool Function() valid;
  final bool Function(String) fill;
  @override
  State<_Card> createState() => _CardState();
}

class _CardState extends State<_Card> with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    bunnyLog.performance.signal(this, ModalRoute.isCurrentOf(context) == false ||
        !TickerMode.valuesOf(context).enabled ? null : perf.Scene.widgets);
  }

  static _CardState? playing;
  late final animation = AnimationController(vsync: this, duration: const Duration(seconds: 5));
  final hidden = <int>{};
  final inputs = <TextEditingController>[];
  Scene? scene;
  int until = 0, category = -1, node = 0;
  Offset? cursor;
  double zoom = 1, initialZoom = 1, pan = .5, initialPan = .5, x0 = 0;
  bool expanded = false, rotate = false, busy = false, large = false, evicted = false;
  StateSetter? modal;
  ModalRoute<dynamic>? fullRoute;
  bool get cn => Localizations.localeOf(context).languageCode == 'zh';
  String tr(String zh, String en) => cn ? zh : en;
  MavisEnvelope get spec => widget.spec;
  bool allows(MavisCapability c) => spec.capabilities.contains(c);

  int lastResize = -500;
  void resize() {
    if (!allows(MavisCapability.resize) ||
        WidgetsBinding.instance.currentSystemFrameTimeStamp.inMilliseconds - lastResize < 300)
      return;
    lastResize = WidgetsBinding.instance.currentSystemFrameTimeStamp.inMilliseconds;
    update(() => large = !large);
  }

  void reset() {
    stop();
    animation.reset();
    for (final c in inputs) {
      // TextFields detach at the end of the current frame.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        c.dispose();
      });
    }
    inputs.clear();
    hidden.clear();
    node = 0;
    cursor = null;
    category = -1;
    zoom = 1;
    pan = .5;
    large = false;
    evicted = false;
    try {
      final s = Scene(jsonDecode(spec.data.single.content) as Map<String, dynamic>);
      require((s.mode == 'form') == (spec.kind == MavisKind.form));
      if (s.mode == 'form') inputs.addAll(s.labels.map((_) => TextEditingController()));
      until = s.lines.firstOrNull?.length ?? 0;
      scene = s;
    } catch (_) {
      scene = null;
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    reset();
    animation.addListener(checkVisibility);
  }

  void stop() {
    animation.stop();
    if (playing == this) playing = null;
  }

  void checkVisibility() {
    if (!animation.isAnimating || !mounted) return;
    final render = context.findRenderObject();
    if (expanded
        ? fullRoute?.isCurrent != true
        : ModalRoute.of(context)?.isCurrent != true ||
              render is! RenderBox ||
              !render.attached ||
              !render.hasSize ||
              !(render.localToGlobal(Offset.zero) & render.size).overlaps(Offset.zero & MediaQuery.sizeOf(context))) {
      stop();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) stop();
  }

  @override
  void didHaveMemoryPressure() {
    update(() {
      stop();
      evicted = true;
      scene = null;
      for (final c in inputs) {
        c.clear();
      }
    });
  }

  @override
  void dispose() {
    bunnyLog.performance.signal(this,null);
    stop();
    animation.dispose();
    WidgetsBinding.instance.removeObserver(this);
    for (final c in inputs) {
      c.dispose();
    }
    final route = fullRoute;
    if (route != null)
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (route.isActive) route.navigator?.removeRoute(route);
      });
    super.dispose();
  }

  void update(VoidCallback change) {
    if (!mounted) return;
    setState(change);
    modal?.call(() {});
  }

  bool get live =>
      mounted &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed &&
      widget.valid() &&
      (expanded ? fullRoute?.isCurrent == true : ModalRoute.of(context)?.isCurrent == true);
  Future<void> expand() async {
    if (!live || expanded) return;
    stop();
    setState(() => expanded = true);
    try {
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          fullscreenDialog: true,
          builder: (ctx) {
            fullRoute = ModalRoute.of(ctx);
            return StatefulBuilder(
              builder: (ctx, set) {
                modal = set;
                if (!mounted) return const SizedBox.shrink();
                return Scaffold(
                  appBar: AppBar(
                    title: Text(spec.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                    actions: [
                      IconButton(
                        tooltip: tr('旋转', 'Rotate'),
                        icon: const Icon(Icons.screen_rotation),
                        onPressed: () => update(() => rotate = !rotate),
                      ),
                    ],
                  ),
                  body: SafeArea(
                    child: RotatedBox(
                      quarterTurns: rotate ? 1 : 0,
                      child: SingleChildScrollView(padding: const EdgeInsets.all(12), child: panel(ctx)),
                    ),
                  ),
                );
              },
            );
          },
        ),
      );
    } finally {
      fullRoute = null;
      modal = null;
      if (mounted) {
        stop();
        setState(() {
          expanded = false;
          rotate = false;
        });
      }
    }
  }

  Future<void> act(MavisCapability action) async {
    if (!live || busy || !allows(action) || scene == null) return;
    final s = scene!;
    final uri = visualLink(s.url);
    final content = switch (action) {
      MavisCapability.sendPrompt => s.prompt,
      MavisCapability.openLink => uri?.toString(),
      MavisCapability.submitForm => jsonEncode({for (int i = 0; i < inputs.length; i++) s.labels[i]: inputs[i].text}),
      MavisCapability.download => tr('仅保存图表数值（JSON）', 'Save numeric series only (JSON)'),
      _ => null,
    };
    if (content == null || content.length > 2400) return;
    busy = true;
    final binding = widget;
    try {
      final accepted = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(
            action == MavisCapability.openLink
                ? tr('在外部浏览器打开？', 'Open externally?')
                : action == MavisCapability.download
                ? tr('保存数据？', 'Save data?')
                : tr('仅填入草稿？', 'Copy to draft only?'),
          ),
          content: SingleChildScrollView(child: Text(content)),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('取消', 'Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('确认', 'Confirm'))),
          ],
        ),
      );
      if (accepted != true || !live || scene != s || binding.spec != widget.spec) return;
      if (action == MavisCapability.openLink) {
        await launchUrl(uri!, mode: LaunchMode.externalApplication);
      } else if (action == MavisCapability.download) {
        final plot = s.plot(until);
        final bytes = utf8.encode(
          jsonEncode([
            for (final (j, l) in plot.lines.indexed)
              if (!hidden.contains(j))
                [
                  for (final v in l) [v.dx, v.dy],
                ],
          ]),
        );
        if (bytes.length <= 131072)
          await FilePicker.saveFile(
            fileName: 'chart.json',
            bytes: Uint8List.fromList(bytes),
            mimeType: 'application/json',
          );
      } else if (widget.fill(content)) {
        if (expanded && mounted) Navigator.of(context).pop();
      } else {
        throw StateError('draft');
      }
    } catch (_) {
      if (mounted)
        ScaffoldMessenger.maybeOf(context)
            ?.showSnackBar(SnackBar(content: Text(tr('操作未完成，请检查草稿或系统设置', 'Check the draft or device settings'))));
    } finally {
      busy = false;
    }
  }

  Future<void> enterValue(Scene s, int i, Knob k) async {
    if (!live) return;
    double? value;
    final answer = await showDialog<double>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(k.$1),
        content: TextField(
          autofocus: true,
          maxLength: 18,
          decoration: InputDecoration(hintText: '${k.$2} … ${k.$3}'),
          keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
          onChanged: (text) => value = double.tryParse(text),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, value), child: Text(tr('确认', 'Confirm'))),
        ],
      ),
    );
    if (answer == null || !answer.isFinite || !live || scene != s) return;
    update(() => s.params[i] = (k.$1 == 'N' ? answer.roundToDouble() : answer).clamp(k.$2, k.$3));
  }

  Widget chart(BuildContext ctx, Scene s, ColorScheme colors) {
    final plot = s.plot(until);
    final knobs = controls[s.mode];
    final animate = ['spring', 'projectile', 'force', 'ac', 'rc', 'pid'].contains(s.mode);
    final height = expanded
        ? MediaQuery.sizeOf(ctx).shortestSide * .74
        : large
        ? spec.maxHeight
        : spec.height;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (plot.note.isNotEmpty) Text(plot.note, style: Theme.of(ctx).textTheme.bodySmall),
        if (s.mode == 'dashboard')
          DropdownButton<int>(
            isExpanded: true,
            value: category,
            items: [
              DropdownMenuItem(value: -1, child: Text(tr('所有分类', 'All categories'))),
              for (final (j, name) in s.names.indexed)
                DropdownMenuItem(
                  value: j,
                  child: Text(name, overflow: TextOverflow.ellipsis),
                ),
            ],
            onChanged: (v) => update(() {
              category = v ?? -1;
              hidden.clear();
              if (category >= 0)
                hidden.addAll(Iterable<int>.generate(s.names.length, (i) => i).where((j) => j != category));
            }),
          ),
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapDown: (d) => update(() => cursor = d.localPosition),
          onHorizontalDragUpdate: expanded
              ? null
              : (d) => update(() {
                  cursor = d.localPosition;
                  if (zoom > 1) pan = (pan - d.delta.dx / 200).clamp(0, 1);
                }),
          onScaleStart: !expanded
              ? null
              : (d) {
                  initialZoom = zoom;
                  initialPan = pan;
                  x0 = d.localFocalPoint.dx;
                },
          onScaleUpdate: !expanded
              ? null
              : (d) => update(() {
                  zoom = (initialZoom * d.scale).clamp(1, 5);
                  pan = (initialPan - (d.localFocalPoint.dx - x0) / 220).clamp(0, 1);
                  cursor = d.localFocalPoint;
                }),
          child: ClipRect(
            child: SizedBox(
              height: height,
              child: RepaintBoundary(
                child: AnimatedBuilder(
                  animation: animation,
                  builder: (_, child) => CustomPaint(
                    painter: PlotPainter(plot, colors, hidden, animate ? animation.value : -1, cursor, zoom, pan),
                  ),
                ),
              ),
            ),
          ),
        ),
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (animate && !MediaQuery.disableAnimationsOf(ctx))
              AnimatedBuilder(
                animation: animation,
                builder: (_, child) => IconButton(
                  tooltip: tr('播放或暂停', 'Play or pause'),
                  onPressed: () => update(() {
                    if (animation.isAnimating) {
                      stop();
                    } else {
                      playing?.stop();
                      playing = this;
                      animation.repeat();
                    }
                  }),
                  icon: Icon(animation.isAnimating ? Icons.pause : Icons.play_arrow_rounded),
                ),
              ),
            for (final factor in [.8, 1.25])
              IconButton(
                tooltip: factor < 1 ? '−' : '+',
                onPressed: () => update(() => zoom = (zoom * factor).clamp(1, 5)),
                icon: Icon(factor < 1 ? Icons.zoom_out : Icons.zoom_in),
              ),
            if (plot.type != 'pie')
              for (final (j, name) in plot.names.indexed)
                FilterChip(
                  label: Text(name, overflow: TextOverflow.ellipsis),
                  selected: !hidden.contains(j),
                  selectedColor: seriesColor(j, colors).withValues(alpha: .19),
                  onSelected: (_) => update(() {
                    category = -1;
                    if (!hidden.remove(j) && hidden.length + 1 < plot.lines.length) hidden.add(j);
                  }),
                ),
          ],
        ),
        if (plot.type == 'pie')
          for (final (i, v) in plot.lines.first.indexed)
            Text(
              '● ${s.labels.isEmpty ? i + 1 : s.labels[i]} · ${number(v.dy)}',
              style: TextStyle(color: seriesColor(i, colors)),
            ),
        if (s.labels.length > 1 && plot.type != 'pie' && plot.type != 'radar') ...[
          Text(s.labels[until - 1]),
          Slider(
            value: until.toDouble(),
            min: 1,
            max: s.labels.length.toDouble(),
            divisions: s.labels.length - 1,
            onChanged: (v) => update(() => until = v.round()),
          ),
        ],
        if (knobs != null)
          for (final (i, k) in knobs.indexed) ...[
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(onPressed: () => enterValue(s, i, k), child: Text('${k.$1}   ${number(s.params[i])}')),
            ),
            Slider(
              value: s.params[i],
              min: k.$2,
              max: k.$3,
              divisions: k.$1 == 'N' ? 49 : null,
              onChanged: (v) => update(() => s.params[i] = v),
            ),
          ],
      ],
    );
  }

  Widget panel(BuildContext ctx) {
    final s = scene;
    if (s == null)
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(spec.fallback),
          if (evicted) TextButton(onPressed: () => update(reset), child: Text(tr('重新加载', 'Reload'))),
        ],
      );
    final dark =
        spec.theme == MavisTheme.dark || spec.theme == MavisTheme.app && Theme.of(ctx).brightness == Brightness.dark;
    final theme = spec.theme == MavisTheme.app
        ? Theme.of(ctx)
        : ThemeData(colorSchemeSeed: const Color(0xff5064c7), brightness: dark ? Brightness.dark : Brightness.light);
    final colors = theme.colorScheme;
    return Theme(
      data: theme,
      child: Material(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(18),
        clipBehavior: Clip.antiAlias,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Builder(
            builder: (context) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                if (!expanded)
                  Text(spec.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.titleMedium),
                Wrap(
                  alignment: WrapAlignment.end,
                  children: [
                    if (!expanded && allows(MavisCapability.resize))
                      IconButton(tooltip: tr('调整高度', 'Resize'), onPressed: resize, icon: const Icon(Icons.height)),
                    IconButton(
                      tooltip: tr('重置', 'Reset'),
                      onPressed: () => update(reset),
                      icon: const Icon(Icons.restart_alt),
                    ),
                    if (!expanded)
                      IconButton(tooltip: tr('展开', 'Expand'), onPressed: expand, icon: const Icon(Icons.fullscreen)),
                  ],
                ),
                if (s.mode == 'form') ...[
                  for (final (i, name) in s.labels.indexed)
                    TextField(
                      key: ObjectKey(inputs[i]),
                      controller: inputs[i],
                      maxLength: 160,
                      autocorrect: false,
                      enableSuggestions: false,
                      enableIMEPersonalizedLearning: false,
                      decoration: InputDecoration(labelText: name),
                    ),
                  if (allows(MavisCapability.submitForm))
                    FilledButton(
                      onPressed: () => act(MavisCapability.submitForm),
                      child: Text(tr('预览提交', 'Preview submission')),
                    ),
                ] else if (s.mode == 'flow') ...[
                  Wrap(
                    children: [
                      for (final f in [.8, 1.25])
                        IconButton(
                          onPressed: () => update(() => zoom = (zoom * f).clamp(.7, 2)),
                          icon: Icon(f < 1 ? Icons.zoom_out : Icons.zoom_in),
                        ),
                    ],
                  ),
                  for (final (i, name) in s.labels.indexed) ...[
                    if (i > 0) const Icon(Icons.arrow_downward_rounded),
                    OutlinedButton(
                      onPressed: () => update(() => node = i),
                      child: Text(name, style: TextStyle(fontSize: 14 * zoom)),
                    ),
                    if (node == i) Text(s.details[i], textAlign: TextAlign.center),
                  ],
                ] else
                  chart(context, s, colors),
                Wrap(
                  children: [
                    if (s.prompt != null && allows(MavisCapability.sendPrompt))
                      TextButton(onPressed: () => act(MavisCapability.sendPrompt), child: Text(tr('填入草稿', 'Draft'))),
                    if (visualLink(s.url) != null && allows(MavisCapability.openLink))
                      TextButton(
                        onPressed: () => act(MavisCapability.openLink),
                        child: Text(tr('查看链接', 'Review link')),
                      ),
                    if (s.mode != 'form' && s.mode != 'flow' && allows(MavisCapability.download))
                      TextButton(
                        onPressed: () => act(MavisCapability.download),
                        child: Text(tr('导出数据', 'Export data')),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: expanded ? SizedBox(height: spec.height) : panel(context),
  );
}
