// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'bunny_tasks.dart';

/// The detail page owns polling. Keep the timeline outside this listener.
class BunnyTodoBar extends StatefulWidget {
  const BunnyTodoBar({super.key, required this.items, required this.state, this.available = double.infinity});
  final double available;
  final List<BunnyTodo> items;
  final String state;

  @override
  State<BunnyTodoBar> createState() => _BunnyTodoBarState();
}

class _BunnyTodoBarState extends State<BunnyTodoBar> {
  bool expanded = false;

  @override
  void didUpdateWidget(BunnyTodoBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.items.isEmpty ||
        (widget.items.every((e) => e.status == 'completed') && oldWidget.items.any((e) => e.status != 'completed'))) {
      expanded = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = widget.items;
    if (items.isEmpty) return const SizedBox.shrink();
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final green = theme.brightness == Brightness.dark ? Colors.greenAccent.shade100 : Colors.green.shade800;
    final active = theme.brightness == Brightness.dark ? Colors.blue.shade200 : Colors.blue.shade800;
    final quiet = colors.onSurfaceVariant;
    final done = items.where((e) => e.status == 'completed').length;
    final cancelled = items.where((e) => e.status == 'cancelled').length;
    final pending = items.length - done - cancelled;
    final complete = done == items.length;
    final current = items.where((e) => e.status == 'in_progress').firstOrNull;
    final running = widget.state == 'running';
    final label = complete
        ? (zh ? '全部完成' : 'All done')
        : pending == 0
        ? (zh ? '已取消 $cancelled 项' : '$cancelled cancelled')
        : !running && current != null
        ? '${bunnyTaskStateLabel(widget.state, zh)} · ${current.content}'
        : current?.content ?? (zh ? '待办 $pending 项' : '$pending pending');
    final color = complete
        ? green
        : running && current != null
        ? active
        : quiet;
    final height =
        MediaQuery.sizeOf(context).height -
        MediaQuery.viewPaddingOf(context).vertical -
        MediaQuery.viewInsetsOf(context).bottom -
        kToolbarHeight;
    final limit = (height * .35).clamp(48.0, (widget.available * .45).clamp(48.0, double.infinity));
    return Material(
      key: const Key('bunny.todo'),
      color: colors.surface,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: limit),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            InkWell(
              onTap: () {
                if (!expanded && limit < 96) FocusScope.of(context).unfocus();
                setState(() => expanded = !expanded);
              },
              child: Semantics(
                button: true,
                expanded: expanded,
                child: SizedBox(
                  height: 48,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Row(
                      children: [
                        SizedBox.square(
                          dimension: 18,
                          child: CircularProgressIndicator(
                            value: done / items.length,
                            color: color,
                            backgroundColor: colors.outlineVariant,
                            strokeWidth: 2.5,
                            strokeCap: StrokeCap.round,
                          ),
                        ),
                        const SizedBox(width: 10),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 90),
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(
                              '$done/${items.length}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelLarge?.copyWith(color: color),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          flex: 3,
                          child: Text(
                            label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodyMedium?.copyWith(color: color, fontWeight: FontWeight.w600),
                          ),
                        ),
                        Icon(expanded ? Icons.expand_less : Icons.expand_more, color: quiet, size: 22),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            if (expanded)
              Flexible(
                child: ListView.builder(
                  key: const Key('bunny.todo.items'),
                  shrinkWrap: true,
                  primary: false,
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  itemCount: items.length,
                  itemBuilder: (context, index) {
                    final item = items[index];
                    final (icon, tint, status) = switch (item.status) {
                      'completed' => (Icons.check_circle_rounded, green, zh ? '已完成' : 'Completed'),
                      'cancelled' => (Icons.cancel_outlined, quiet, zh ? '已取消' : 'Cancelled'),
                      'in_progress' when running => (Icons.radio_button_checked, active, zh ? '进行中' : 'Running'),
                      'in_progress' => (Icons.pause_circle_outline, quiet, bunnyTaskStateLabel(widget.state, zh)),
                      _ => (Icons.circle_outlined, quiet, zh ? '待办' : 'Pending'),
                    };
                    return Padding(
                      padding: const EdgeInsets.symmetric(vertical: 7),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(icon, size: 18, color: tint, semanticLabel: status),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              item.status == 'cancelled' ? '$status · ${item.content}' : item.content,
                              style: theme.textTheme.bodyMedium?.copyWith(
                                color: tint,
                                decoration: item.status == 'cancelled' ? TextDecoration.lineThrough : null,
                              ),
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class BunnyTodoFeed extends ValueNotifier<List<BunnyTodo>> {
  BunnyTodoFeed() : super(const []);
  void accept(BunnyTaskModel task, {bool cleared = false}) {
    if (!cleared && task.todos.isEmpty && const {'failed', 'stopped', 'review_failed'}.contains(task.state)) return;
    if (!listEquals(value, task.todos)) value = task.todos;
  }
}
