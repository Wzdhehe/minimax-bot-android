// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

/// A cached sliver child can still have an enabled TickerMode. Check geometry
/// after layout, coalescing scroll events without ever requesting a frame.
mixin BunnyMotionVisibility<T extends StatefulWidget> on State<T>, WidgetsBindingObserver {
  ScrollPosition? _position;
  bool _queued = false;
  bool _active = true;
  bool _enabled = false;
  bool _inView = true;
  bool _playing = false;

  void motionChanged(bool playing);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _enabled =
        TickerMode.valuesOf(context).enabled &&
        !MediaQuery.disableAnimationsOf(context) &&
        ModalRoute.isCurrentOf(context) != false;
    final position = _enabled ? Scrollable.maybeOf(context)?.position : null;
    if (position != _position) {
      _position?.removeListener(_checkAfterLayout);
      _position = position;
      position?.addListener(_checkAfterLayout);
      _inView = true;
    }
    _checkAfterLayout();
    _sync();
  }

  @override
  void didChangeMetrics() => _checkAfterLayout();

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _sync();
    if (state == AppLifecycleState.resumed) _checkAfterLayout();
  }

  void _checkAfterLayout() {
    if (_queued || _position == null || !_active) return;
    _queued = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _queued = false;
      if (!mounted || !_active || _position == null) return;
      final box = context.findRenderObject();
      if (box is! RenderBox || !box.attached || !box.hasSize) return;
      final viewport = RenderAbstractViewport.maybeOf(box);
      _inView =
          viewport == null ||
          MatrixUtils.transformRect(box.getTransformTo(viewport), box.paintBounds).overlaps(viewport.paintBounds);
      _sync();
    });
  }

  void _sync() {
    final state = WidgetsBinding.instance.lifecycleState;
    final play = _active && _enabled && _inView && (state == null || state == AppLifecycleState.resumed);
    if (play == _playing) return;
    _playing = play;
    motionChanged(play);
  }

  @override
  void deactivate() {
    _active = false;
    _sync();
    super.deactivate();
  }

  @override
  void activate() {
    super.activate();
    _active = true;
    _checkAfterLayout();
    _sync();
  }

  @override
  void dispose() {
    _position?.removeListener(_checkAfterLayout);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}
