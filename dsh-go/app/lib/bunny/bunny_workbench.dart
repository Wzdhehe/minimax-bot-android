// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

typedef BunnyQuoteTask = void Function(String sessionId, String title);

class BunnyTaskMenu extends StatelessWidget {
  const BunnyTaskMenu({
    super.key,
    required this.sessionId,
    required this.title,
    this.originMessageId,
    this.onQuoteTask,
    this.onLocateMessage,
    this.files = const [],
    this.openFile,
  });
  final String sessionId, title;
  final List<({String id, String name})> files;
  final ValueChanged<String>? openFile;
  final String? originMessageId;
  final BunnyQuoteTask? onQuoteTask;
  final ValueChanged<String>? onLocateMessage;
  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final locate = onLocateMessage != null && originMessageId?.trim().isNotEmpty == true;
    final showFiles = files.isNotEmpty && openFile != null;
    if (onQuoteTask == null && !locate && !showFiles) return const SizedBox.shrink();
    return PopupMenuButton<String>(
      key: Key('bunny.task.menu.$sessionId'),
      icon: const Icon(Icons.more_horiz),
      onSelected: (op) {
        if (!context.mounted) return;
        if (op.startsWith('file:')) {
          openFile?.call(op.substring(5));
          return;
        }
        if (op == 'quote') {
          onQuoteTask?.call(sessionId, title);
          return;
        }
        if (op == 'locate' && locate) onLocateMessage!(originMessageId!);
      },
      itemBuilder: (_) => [
        if (onQuoteTask != null) PopupMenuItem(value: 'quote', child: Text(zh ? '引用任务' : 'Quote task')),
        if (showFiles)
          for (final file in files)
            PopupMenuItem(
              value: 'file:${file.id}',
              child: Row(
                children: [
                  const Icon(Icons.description_outlined, size: 18),
                  const SizedBox(width: 8),
                  Expanded(child: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis)),
                ],
              ),
            ),
        if (locate) PopupMenuItem(value: 'locate', child: Text(zh ? '在主聊中定位' : 'Locate in chat')),
      ],
    );
  }
}

/// Summary for a project snapshot, never inferred from the visible page of unfiled tasks.
class BunnyProjectSummary extends StatelessWidget {
  const BunnyProjectSummary({super.key, required this.members, required this.project});
  final List<Map<String, dynamic>> members;
  final Map<String, dynamic> project;
  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final colors = Theme.of(context).colorScheme;
    final count = members.length;
    final running = members.where((m) => m['state'] == 'running').length;
    String? summary;
    int latest = -1;
    for (final m in members) {
      final time = m['updatedAtMs'] as int? ?? 0;
      final text = m['preview'];
      if (text is String && text.trim().isNotEmpty && time > latest) {
        latest = time;
        summary = text.trim();
      }
    }
    summary ??= project['goal'] as String?;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          zh ? '$count 个任务 · $running 运行中' : '$count tasks · $running running',
          style: Theme.of(context).textTheme.labelMedium
              ?.copyWith(color: running > 0 ? colors.primary : colors.onSurfaceVariant),
        ),
        if (summary != null && summary.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              summary,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.onSurfaceVariant),
            ),
          ),
      ],
    );
  }
}
