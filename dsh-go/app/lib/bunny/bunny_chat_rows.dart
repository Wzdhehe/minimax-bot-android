// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

// Only structural changes and permission transitions invalidate the index.
// Browser, draft and thinking rows belong to the separately built live tail.
class _ChatHistoryIndex {
  _ChatHistoryIndex(List<BunnyData> messages) : marks = bunnyTimelineMarks(messages) {
    for (final row in messages) {
      final ask = row['ask'];
      if (ask is Map && ask['permission'] is Map && ask['status'] == 'pending') {
        approvals.add(row);
      } else if (row['permissionDecision'] != true) {
        positions['${row['id']}'] = regular.length;
        regular.add(row);
      }
    }
  }
  final Map<String, BunnyTimeMark> marks;
  final regular = <BunnyData>[];
  final approvals = <BunnyData>[];
  final positions = <String, int>{};
}

// Track render anchors only for mounted rows. No GlobalKey for every message
// ever scrolled through, and no need to walk the transcript to find a box.
class _ChatAnchor extends StatefulWidget {
  const _ChatAnchor(this.registry, this.id, this.child);
  final Map<String, BuildContext> registry;
  final String id;
  final Widget child;
  @override
  State<_ChatAnchor> createState() => _ChatAnchorState();
}

class _ChatAnchorState extends State<_ChatAnchor> {
  @override
  void initState() {
    super.initState();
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
