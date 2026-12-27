// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/widgets.dart';

// Track render anchors only for mounted rows. No GlobalKey for every message
// ever scrolled through, and no need to walk the transcript to find a box.
class BunnyRowAnchor extends StatefulWidget {
  const BunnyRowAnchor(this.registry, this.id, this.child, {super.key});
  final Map<String, BuildContext> registry;
  final String id;
  final Widget child;
  @override
  State<BunnyRowAnchor> createState() => _BunnyRowAnchorState();
}

class _BunnyRowAnchorState extends State<BunnyRowAnchor> {
  @override
  void initState() {
    super.initState();
    widget.registry[widget.id] = context;
  }

  @override
  void didUpdateWidget(BunnyRowAnchor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.id == widget.id && identical(oldWidget.registry, widget.registry)) return;
    if (identical(oldWidget.registry[oldWidget.id], context)) oldWidget.registry.remove(oldWidget.id);
    widget.registry[widget.id] = context;
  }

  @override
  void dispose() {
    if (identical(widget.registry[widget.id], context)) widget.registry.remove(widget.id);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
