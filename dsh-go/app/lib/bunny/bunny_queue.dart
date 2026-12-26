// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_task_detail.dart';

class _TaskQueue extends StatelessWidget {
  const _TaskQueue({
    required this.task,
    required this.preferences,
    required this.busy,
    required this.advance,
    required this.action,
  });
  final BunnyTaskModel task;
  final BunnySettings preferences;
  final bool busy;
  final ValueChanged<int> advance;
  final void Function(int, String, int?) action;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final l = lookupL10n(Localizations.localeOf(context));
    final messages = task.queuedMessages;
    final available = MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final canResume = const {'stopped','failed','completed'}.contains(task.state);
    final canSteer = task.state == 'running' && task.pendingRequest == null;
    final muted = colors.onSurfaceVariant;
    final rows = available < 500
        ? 1
        : available < 700
        ? 2
        : 3;
    return Container(
      key: const Key('bunny.task.queue'),
      margin: const EdgeInsets.symmetric(horizontal: 26),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLow,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
        border: Border.all(color: colors.outlineVariant.withValues(alpha: .65)),
      ),
      child: Material(
        color: Colors.transparent,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (task.pendingRequest != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(l.bunnyWorkspaceAfterRequest, style: TextStyle(color: muted, fontSize: 12)),
              ),
            SizedBox(
              height: 48.0 * messages.length.clamp(1, rows),
              child: KeyedSubtree(
                key: PageStorageKey('pending.${task.sessionId}'),
                child: ReorderableListView.builder(
                  primary: false,
                  key: ValueKey(task.interruptVersion),
                  buildDefaultDragHandles: false,
                  itemExtent: 48,
                  padding: EdgeInsets.zero,
                  itemCount: messages.length,
                  onReorderItem: (from, to) {
                    if (from != to && !busy) action(from, 'move', to);
                  },
                  itemBuilder: (context, i) {
                    final held = i < task.queuedHeld.length && task.queuedHeld[i];
                    final file = i < task.queuedFiles.length ? task.queuedFiles[i] : '';
                    return Row(
                      key: ValueKey('queue.$i'),
                      children: [
                        ReorderableDragStartListener(
                          index: i,
                          enabled: !busy && messages.length > 1 && !task.queuedHeld.contains(true),
                          child: Tooltip(
                            message: l.bunnyPrefReorder,
                            child: SizedBox(
                              width: 36,
                              height: 48,
                              child: Icon(
                                messages.length > 1 ? Icons.drag_indicator_rounded : Icons.low_priority_rounded,
                                size: 18,
                                color: muted,
                              ),
                            ),
                          ),
                        ),
                        if (file.isNotEmpty)
                          Tooltip(
                            message: file,
                            child: Icon(Icons.attach_file_rounded, color: muted, size: 16),
                          ),
                        Expanded(
                          child: InkWell(
                            onTap: () => showBunnySheet<void>(
                              context: context,
                              builder: (c) => SafeArea(
                                child: SingleChildScrollView(
                                  padding: const EdgeInsets.all(20),
                                  child: SelectableText([if (file.isNotEmpty) file, messages[i]].join('\n')),
                                ),
                              ),
                            ),
                            child: Text(
                              held && !canResume ? (zh ? '已暂停 · ' : 'Paused · ') + messages[i] : messages[i],
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
                            ),
                          ),
                        ),
                        if (held ? canResume : canSteer)
                          TextButton.icon(
                            key: Key(i == 0 ? 'bunny.task.advance' : 'bunny.task.advance.$i'),
                            style: TextButton.styleFrom(
                              foregroundColor: muted,
                              padding: const EdgeInsets.symmetric(horizontal: 6),
                              minimumSize: const Size(50, 42),
                            ),
                            onPressed: busy ? null : () => advance(i),
                            icon: const Icon(Icons.subdirectory_arrow_right_rounded, size: 17),
                            label: held ? Text(zh ? '恢复发送' : 'Resume') : Tooltip(message: l.bunnyPrefNow, child: Text(l.bunnyPrefSteer)),
                          ),
                        IconButton(
                          key: Key('bunny.queue.cancel.$i'),
                          tooltip: l.bunnyPrefDropQueued,
                          icon: const Icon(Icons.delete_outline_rounded, size: 19),
                          color: muted,
                          visualDensity: VisualDensity.compact,
                          onPressed: busy ? null : () => action(i, 'cancel', null),
                        ),
                        Builder(
                          builder: (context) => IconButton(
                            key: Key('bunny.queue.more.$i'),
                            icon: const Icon(Icons.more_horiz_rounded, size: 21),
                            color: muted,
                            visualDensity: VisualDensity.compact,
                            onPressed: busy
                                ? null
                                : () async {
                                    final box = context.findRenderObject() as RenderBox;
                                    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
                                    final rect = box.localToGlobal(Offset.zero, ancestor: overlay) & box.size;
                                    final immediate = await preferences.immediateSend();
                                    if (!context.mounted) return;
                                    final choice = await showMenu<String>(
                                      context: context,
                                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                                      position: RelativeRect.fromRect(
                                        Rect.fromLTWH(rect.right - 12, rect.bottom, 0, 0),
                                        Offset.zero & overlay.size,
                                      ),
                                      items: [
                                        PopupMenuItem(
                                          value: 'edit',
                                          child: Row(
                                            children: [
                                              const Icon(Icons.edit_outlined, size: 18),
                                              const SizedBox(width: 12),
                                              Text(l.bunnyPrefEditQueued),
                                            ],
                                          ),
                                        ),
                                        PopupMenuItem(
                                          value: 'mode',
                                          child: Row(
                                            children: [
                                              const Icon(Icons.low_priority_rounded, size: 18),
                                              const SizedBox(width: 12),
                                              Text(immediate ? l.bunnyPrefEnable : l.bunnyPrefDisable),
                                            ],
                                          ),
                                        ),
                                      ],
                                    );
                                    if (!context.mounted) return;
                                    if (choice == 'edit') action(i, 'edit', null);
                                    if (choice == 'mode') {
                                      final messenger = ScaffoldMessenger.of(context);
                                      try {
                                        await preferences.setImmediateSend(!immediate);
                                        if (context.mounted) {
                                          messenger.showSnackBar(
                                            SnackBar(content: Text(immediate ? l.bunnyPrefWait : l.bunnyPrefNow)),
                                          );
                                        }
                                      } catch (_) {
                                        if (context.mounted) {
                                          messenger.showSnackBar(SnackBar(content: Text(l.bunnyPrefBusy)));
                                        }
                                      }
                                    }
                                  },
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
