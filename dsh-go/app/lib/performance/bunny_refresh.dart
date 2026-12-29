// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/widgets.dart';

import 'refresh_rate.dart';

/// Only direct interaction and scrolling (including ballistic motion) renew
/// Bunny's display preference. A caret or status animation is not interaction.
class BunnyRefresh extends StatefulWidget {
  const BunnyRefresh({super.key, required this.child});
  final Widget child;

  @override
  State<BunnyRefresh> createState() => _BunnyRefreshState();
}

class _BunnyRefreshState extends State<BunnyRefresh> with WidgetsBindingObserver {
  final _service = RefreshRateService.instance;
  bool _foreground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    if (state != null) didChangeAppLifecycleState(state);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (!_foreground) _service.endInteraction();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _service.endInteraction();
    super.dispose();
  }

  void _touch(Object event) {
    if (_foreground) _service.interaction();
  }

  @override
  Widget build(BuildContext context) => Listener(
    behavior: HitTestBehavior.translucent,
    onPointerDown: _touch,
    onPointerMove: _touch,
    onPointerSignal: _touch,
    onPointerUp: _touch,
    child: NotificationListener<ScrollUpdateNotification>(
      onNotification: (event) {
        _touch(event);
        return false;
      },
      child: widget.child,
    ),
  );
}
