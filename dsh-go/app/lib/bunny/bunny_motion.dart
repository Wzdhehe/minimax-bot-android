// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Only arrivals visible during their first layout get an entrance. A history
/// page, a recycled list child or a pending card moving into history stays still.
class BunnyArrivals {
  final _pending = <String>{};

  void mark(String id) {
    if (_pending.isEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _pending.clear());
    }
    _pending.add(id);
  }

  Widget wrap(String id, Widget child, {bool outgoing = false}) {
    return _Arrival(key: ValueKey('bunny.arrival.$id'), fresh: _pending.remove(id), outgoing: outgoing, child: child);
  }
}

class _Arrival extends StatefulWidget {
  const _Arrival({super.key, required this.fresh, required this.outgoing, required this.child});
  final bool fresh;
  final bool outgoing;
  final Widget child;

  @override
  State<_Arrival> createState() => _ArrivalState();
}

class _ArrivalState extends State<_Arrival> {
  late bool _animate = widget.fresh;

  @override
  Widget build(BuildContext context) {
    if (MediaQuery.disableAnimationsOf(context)) _animate = false;
    if (!_animate) return widget.child;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 240),
      curve: Curves.easeOutCubic,

      builder: (context, t, child) => Opacity(
        opacity: .2 + .8 * t,
        child: Transform.translate(
          offset: Offset(0, 10 * (1 - t)),
          child: Transform.scale(
            scale: .955 + .045 * t,
            alignment: widget.outgoing ? Alignment.bottomRight : Alignment.bottomLeft,
            child: child,
          ),
        ),
      ),
      child: widget.child,
    );
  }
}

/// Fixed layout, one ticker in the bubble, no list rebuilds between dot phases.
class BunnyThinkingDots extends StatefulWidget {
  const BunnyThinkingDots({super.key});

  @override
  State<BunnyThinkingDots> createState() => _BunnyThinkingDotsState();
}

class _BunnyThinkingDotsState extends State<BunnyThinkingDots> with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  Timer? _cycle;
  bool _enabled = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _sync(state);

  late final _motion = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _enabled = !MediaQuery.disableAnimationsOf(context) && TickerMode.valuesOf(context).enabled;
    _sync(WidgetsBinding.instance.lifecycleState);
  }

  void _sync(AppLifecycleState? state) {
    if (!_enabled || state == AppLifecycleState.hidden || state == AppLifecycleState.paused || state == AppLifecycleState.detached) {
      _cycle?.cancel();
      _cycle = null;
      _motion.stop();
    } else if (_cycle == null) {
      _motion.forward(from: 0);
      _cycle = Timer.periodic(const Duration(milliseconds: 1320), (_) => _motion.forward(from: 0));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _cycle?.cancel();
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.primary;
    return ExcludeSemantics(
      child: RepaintBoundary(
        child: AnimatedBuilder(
          animation: _motion,
          builder: (context, child) => Row(
            mainAxisSize: MainAxisSize.min,
            children: [for (int i = 0; i < 3; i++) _dot(i, color, _motion.isAnimating ? _motion.value : null)],
          ),
        ),
      ),
    );
  }

  Widget _dot(int i, Color color, double? phase) {
    final t = phase == null ? 0.0 : math.sin(math.pi * ((phase - i * .14) / .46).clamp(0.0, 1.0));
    return Transform.translate(
      key: ValueKey('bunny.thinking.dot.$i'),
      offset: Offset(0, 2 - 4 * t),
      child: Container(
        width: 5,
        height: 5,
        margin: const EdgeInsets.symmetric(horizontal: 2),
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: color.withValues(alpha: .45 + .55 * t),
        ),
      ),
    );
  }
}
