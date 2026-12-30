// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_task_detail.dart';

// Keep messages, files, decisions and round boundaries visible. Only contiguous
// public summaries and tool records belong in a collapsed activity group.
bool _activity(BunnyTaskTimelineItem item) => item.thinking != null || item.tool != null;

String _toolName(L10n l, String name) => switch (name) {
  'browser' => 'Browser',
  'phone_flow' => 'Phone Use',
  'run_code' => l.bunnyWorkspaceCode,
  'bash' || 'terminal' => l.botsTerminal,
  'read' || 'read_file' || 'read_deliverable' => l.bunnyWorkspaceRead,
  'read_attachment' => l.bunnyWorkspaceAttachment,
  'write' => l.stateWriteFile,
  'edit' || 'edit_deliverable' => l.bunnyWorkspaceEdit,
  'grep' => l.bunnyWorkspaceMatch,
  'glob' => l.botsGlyphFindFiles,
  'search_files' => l.botsSearchFiles,
  'web_search' => l.botsToolSearch,
  'web_fetch' => l.bunnyWorkspaceFetch,
  'deliver_file' => l.bunnyWorkspaceDeliver,
  'list_files' || 'list_deliverables' || 'list_attachments' => l.bunnyWorkspaceFilesList,
  'rename_deliverable' || 'rename_folder' => l.bunnyWorkspaceRename,
  'move_deliverable' || 'move_folder' => l.bunnyWorkspaceMove,
  'delete_deliverable' || 'delete_folder' => l.bunnyWorkspaceTrash,
  'ask_user' => l.bunnyWorkspaceAsk,
  _ => name,
};

// Only use the model's own description or a displayable input. A tool
// result, status, assistant message or thought is never its rationale.
String _toolHint(BunnyTaskToolCall tool, {bool compact = false}) {
  final args = bunnyDecodeTaskValue(tool.args);
  if (tool.description?.trim().isNotEmpty == true) return tool.description!.trim();
  if (args is! Map) return '';
  for (final key in ['description', 'reason', 'command', 'query', 'pattern', 'path', 'file_path', 'name', 'url']) {
    final value = args[key];
    if (value is! String || value.trim().isEmpty) continue;
    if (compact && (key == 'path' || key == 'file_path')) return value.split(RegExp(r'[/\\]')).last;
    return value.trim();
  }
  return '';
}

// Streaming text does not change the event groups or the collapsed counts.
// Only a sheet displaying that exact step needs to see intermediate text.
class _TaskTimeline extends ValueNotifier<List<BunnyTaskTimelineItem>> {
  _TaskTimeline() : super(const []);
  var projection = BunnyTaskProjection();
  var index = _TaskRowIndex();
  var display = TaskSequence<_TaskRow>();

  void release() {
    projection = BunnyTaskProjection();
    index = _TaskRowIndex();
    display = TaskSequence();
  }

  void update(List<BunnyData>? batch, BunnyData? transient) {
    if (batch == null) {
      projection.rebuild();
    } else {
      projection.append(batch);
    }
    if (projection.rebuilt || projection.retimed) index = _TaskRowIndex();
    final changes = projection.retimed ? projection.items : projection.changed;
    for (final item in changes) {
      index.apply(item);
    }
    final liveItem = transient == null ? null : bunnyBuildTaskTimeline([transient]).single;
    display = index.display(liveItem);
    value = liveItem == null ? projection.items : projection.items.put((liveItem.seq, 0), liveItem);
  }

  final live = ValueNotifier<BunnyTaskTimelineItem?>(null);

  @override
  void dispose() {
    release();
    live.dispose();
    super.dispose();
  }
}

class _ActivitySummary extends StatelessWidget {
  const _ActivitySummary({required this.summary, required this.timeline, required this.zh, required this.openFile});
  final _Group summary;
  final _TaskTimeline timeline;
  final bool zh;
  final ValueChanged<BunnyTaskArtifact> openFile;

  @override
  Widget build(BuildContext context) {
    final labels = lookupL10n(Localizations.localeOf(context));
    final colors = Theme.of(context).colorScheme;
    final group = summary.entries;
    final thoughts = summary.thoughts;
    final tools = group.length - thoughts;
    final single = group.length == 1 ? group.first.tool : null;
    final label = single != null
        ? [_toolName(labels, single.name), _toolHint(single, compact: true)].join(' ').trim()
        : [
            if (thoughts > 0) labels.bunnyWorkspaceThoughts(thoughts),
            if (tools > 0) labels.bunnyWorkspaceTools(tools),
          ].join(zh ? '，' : ', ');
    final failed = summary.failures > 0;
    return Align(
      alignment: Alignment.centerLeft,
      child: InkWell(
        key: Key('bunny.task.summary.${group.first.seq}'),
        borderRadius: BorderRadius.circular(10),
        onTap: () => showModalBottomSheet<void>(
          context: context,
          isScrollControlled: true,
          showDragHandle: false,
          useSafeArea: true,
          backgroundColor: Colors.transparent,
          builder: (_) => _ActivitySheet(timeline: timeline, anchor: group.first.id, zh: zh, openFile: openFile),
        ),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 44),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (failed || thoughts == 0 || tools == 0) ...[
                Icon(
                  failed
                      ? Icons.error_outline_rounded
                      : thoughts > 0
                      ? Icons.psychology_outlined
                      : single == null
                      ? Icons.code_rounded
                      : bunnyTaskToolIcon(single.name),
                  size: 16,
                  color: failed ? colors.error : colors.onSurfaceVariant,
                ),
                const SizedBox(width: 5),
              ],
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant),
                ),
              ),
              Icon(Icons.chevron_right_rounded, size: 17, color: colors.onSurfaceVariant),
            ],
          ),
        ),
      ),
    );
  }
}

class _ActivitySheet extends StatefulWidget {
  const _ActivitySheet({required this.timeline, required this.anchor, required this.zh, required this.openFile});
  final _TaskTimeline timeline;
  final String anchor;
  final bool zh;
  final ValueChanged<BunnyTaskArtifact> openFile;
  @override
  State<_ActivitySheet> createState() => _ActivitySheetState();
}

class _ActivitySheetState extends State<_ActivitySheet> {
  final _sheet = DraggableScrollableController();
  String? selected;
  double listSize = .55;
  @override
  void dispose() {
    _sheet.dispose();
    super.dispose();
  }

  void _select(String? id) {
    if (id != null && _sheet.isAttached) listSize = _sheet.size;
    setState(() => selected = id);
    // Wait for the new scrollable to attach before resizing the sheet.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_sheet.isAttached || selected != id) return;
      _sheet.animateTo(
        id == null ? listSize : .93,
        duration: const Duration(milliseconds: 230),
        curve: Curves.easeOutCubic,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final colors = Theme.of(context).colorScheme;
    return ValueListenableBuilder(
      valueListenable: widget.timeline,
      builder: (context, items, _) {
        final summary = widget.timeline.index.groupFor(widget.anchor);
        final group = summary?.entries ?? const <BunnyTaskTimelineItem>[];
        final item = widget.timeline.index.selected(summary, selected);
        final tool = item?.tool;
        final title = item == null
            ? l.bunnyWorkspaceSummary
            : tool == null
            ? l.bunnyWorkspaceThinking
            : '${_toolName(l, tool.name)} ${_toolHint(tool)}'.trim();
        return PopScope(
          canPop: item == null,
          onPopInvokedWithResult: (popped, result) {
            if (!popped) _select(null);
          },
          child: DraggableScrollableSheet(
            controller: _sheet,
            expand: false,
            initialChildSize: .55,
            minChildSize: .32,
            maxChildSize: .93,
            builder: (context, scroll) => Material(
              color: colors.surface,
              borderRadius: const BorderRadius.vertical(top: Radius.circular(32)),
              clipBehavior: Clip.antiAlias,
              child: SafeArea(
                top: false,
                child: Column(
                  children: [
                    Container(
                      margin: const EdgeInsets.only(top: 8),
                      width: 36,
                      height: 4,
                      decoration: BoxDecoration(color: colors.outlineVariant, borderRadius: BorderRadius.circular(8)),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
                      child: SizedBox(
                        height: 48,
                        child: NavigationToolbar(
                          leading: IconButton(
                            key: const Key('bunny.task.summary.back'),
                            style: IconButton.styleFrom(backgroundColor: colors.surfaceContainerLow),
                            tooltip: item == null
                                ? MaterialLocalizations.of(context).closeButtonTooltip
                                : MaterialLocalizations.of(context).backButtonTooltip,
                            onPressed: () => item == null ? Navigator.pop(context) : _select(null),
                            icon: Icon(item == null ? Icons.close_rounded : Icons.arrow_back_ios_new_rounded, size: 21),
                          ),
                          middle: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                    ),
                    Expanded(
                      child: item == null
                          ? ListView.builder(
                              key: const PageStorageKey('bunny.task.summary.list'),
                              controller: scroll,
                              itemCount: group.length,
                              itemBuilder: (context, i) {
                                final entry = group[i];
                                return _ActivityRow(entry: entry, onTap: () => _select(entry.id));
                              },
                            )
                          : ValueListenableBuilder<BunnyTaskTimelineItem?>(
                              valueListenable: widget.timeline.live,
                              builder: (_, latest, _) => _ActivityDetail(
                                key: ValueKey(item.id),
                                item: latest != null && latest.id == item.id && latest.seq == item.seq ? latest : item,
                                scroll: scroll,
                                zh: widget.zh,
                                openFile: widget.openFile,
                              ),
                            ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

class _ActivityRow extends StatelessWidget {
  const _ActivityRow({required this.entry, required this.onTap});
  final BunnyTaskTimelineItem entry;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final colors = Theme.of(context).colorScheme;
    final call = entry.tool;
    final hint = call == null ? '' : _toolHint(call, compact: true);
    final file =
        call != null && call.description == null && ['read', 'read_file', 'read_attachment'].contains(call.name);
    return InkWell(
      key: Key('bunny.task.step.${entry.seq}'),
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Row(
          children: [
            Icon(
              call == null ? Icons.psychology_outlined : bunnyTaskToolIcon(call.name),
              size: 19,
              color: call?.status == 'failed' ? colors.error : colors.onSurface,
            ),
            const SizedBox(width: 9),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .43),
              child: Text(
                call == null ? l.bunnyWorkspaceThinking : _toolName(l, call.name),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 15),
              ),
            ),
            const SizedBox(width: 7),
            Expanded(
              child: Align(
                alignment: file ? Alignment.centerRight : Alignment.centerLeft,
                child: hint.isEmpty
                    ? const SizedBox.shrink()
                    : Container(
                        padding: file ? const EdgeInsets.symmetric(horizontal: 7, vertical: 2) : EdgeInsets.zero,
                        decoration: file
                            ? BoxDecoration(color: colors.surfaceContainerHigh, borderRadius: BorderRadius.circular(6))
                            : null,
                        child: Text(
                          hint,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: colors.onSurfaceVariant, fontSize: 14),
                        ),
                      ),
              ),
            ),
            const SizedBox(width: 5),
            Icon(Icons.chevron_right_rounded, size: 17, color: colors.onSurfaceVariant),
          ],
        ),
      ),
    );
  }
}

class _ActivityDetail extends StatefulWidget {
  const _ActivityDetail({
    super.key,
    required this.item,
    required this.scroll,
    required this.zh,
    required this.openFile,
  });
  final BunnyTaskTimelineItem item;
  final ScrollController scroll;
  final bool zh;
  final ValueChanged<BunnyTaskArtifact> openFile;
  @override
  State<_ActivityDetail> createState() => _ActivityDetailState();
}

class _ActivityDetailState extends State<_ActivityDetail> {
  @override
  void didUpdateWidget(_ActivityDetail oldWidget) {
    super.didUpdateWidget(oldWidget);
    final scroll = widget.scroll;
    if (widget.item.thinking?.text != oldWidget.item.thinking?.text &&
        scroll.hasClients &&
        scroll.position.extentAfter <= 1 && !scroll.position.isScrollingNotifier.value) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && scroll.hasClients && !scroll.position.isScrollingNotifier.value) {
          scroll.jumpTo(scroll.position.maxScrollExtent);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final l = lookupL10n(Localizations.localeOf(context));
    final tool = widget.item.tool;
    final thought = widget.item.thinking;
    final zh = widget.zh;
    Widget block(String text, {String? label}) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (label != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
            child: Text(label, style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant)),
          ),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(14),
          margin: const EdgeInsets.only(bottom: 12),
          decoration: BoxDecoration(
            color: tool == null ? colors.surface : colors.surfaceContainerLow,
            borderRadius: BorderRadius.circular(tool == null ? 20 : 14),
            border: Border.all(color: colors.outlineVariant),
          ),
          child: SelectableText(text, style: TextStyle(fontSize: 14, height: 1.5, color: colors.onSurfaceVariant)),
        ),
      ],
    );
    return SingleChildScrollView(
      key: PageStorageKey('detail.${widget.item.id}'),
      controller: widget.scroll,
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (thought != null) block(thought.text + (thought.truncated ? l.bunnyWorkspaceCut : '')),
          if (tool != null) ...[
            if ((tool.description?.length ?? 0) > 14)
              SelectableText(tool.description!, style: Theme.of(context).textTheme.bodyMedium),
            block(bunnyPrettyTaskValue(tool.args ?? const {}), label: l.activityInput),
            if (tool.result != null) block(bunnyPrettyTaskValue(tool.result), label: l.activityOutput),
            if (tool.error != null) block(bunnyPrettyTaskValue(tool.error), label: zh ? '错误' : 'Error'),
            if (tool.truncated)
              Text(l.bunnyWorkspaceCut.trim(), key: Key('bunny.task.tool.truncated.${tool.toolCallId}')),
            for (final artifact in tool.artifacts)
              _ArtifactLine(
                key: Key('bunny.task.toolArtifact.${tool.toolCallId}.${artifact.artifactId}'),
                artifact: artifact,
                zh: zh,
                onTap: () {
                  Navigator.pop(context);
                  widget.openFile(artifact);
                },
              ),
            Text(
              [
                bunnyTaskToolStatusLabel(tool.status, zh),
                if (tool.durationMs != null) bunnyTaskDurationLabel(tool.durationMs, zh),
                if (tool.createdAtMs > 0) bunnyFormatFullTime(context, tool.createdAtMs),
              ].join(' · '),
              style: TextStyle(color: colors.onSurfaceVariant, fontSize: 12),
            ),
          ],
        ],
      ),
    );
  }
}
