// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_tasks.dart';
import 'bunny_workbench.dart';
import 'bunny_theme.dart';

typedef _Row = Map<String, dynamic>;

class BunnySpacesPage extends StatefulWidget {
  const BunnySpacesPage({
    super.key,
    required this.call,
    required this.openTask,
    required this.openFile,
    this.onQuoteTask,
    this.onLocateMessage,
    this.focusId,
    this.createOnOpen = false,
    this.filesOnly = false,
  });
  final bool createOnOpen, filesOnly;
  final String? focusId;
  final BunnyQuoteTask? onQuoteTask;
  final ValueChanged<String>? onLocateMessage;
  final BunnyTaskCall call;
  final Future<void> Function(String) openTask, openFile;
  @override
  State<BunnySpacesPage> createState() => _BunnySpacesPageState();
}

class _BunnySpacesPageState extends State<BunnySpacesPage> {
  _Row? snapshot;
  bool busy = false, failed = false;
  bool endedOpen = false;
  L10n get l => lookupL10n(Localizations.localeOf(context));
  @override
  void initState() {
    super.initState();
    load().then((_) {
      if (mounted && snapshot != null && widget.createOnOpen) edit();
    });
  }

  Future<void> load([_Row? change]) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      if (change != null) {
        await widget.call('spaces', {...change, 'revision': snapshot!['revision']});
      }
      final result = await widget.call('spaces', {'op': 'list'});
      if (result['spaces'] is! List || result['tasks'] is! List || result['revision'] is! int) {
        throw const FormatException();
      }
      if (mounted) setState(() => snapshot = result);
    } catch (_) {
      if (mounted) setState(() => failed = true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit([_Row? item]) async {
    String name = item?['name'] ?? '', goal = item?['goal'] ?? '';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, update) => AlertDialog(
          scrollable: true,
          title: Text(item == null ? l.bunnyNewSpace : l.bunnyEditSpace),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextFormField(
                key: const Key('bunny.space.name'),
                initialValue: name,
                autofocus: true,
                maxLength: 80,
                decoration: InputDecoration(labelText: l.bunnySpaceName),
                onChanged: (v) => update(() => name = v),
              ),
              TextFormField(
                key: const Key('bunny.space.goal'),
                initialValue: goal,
                minLines: 2,
                maxLines: 6,
                maxLength: 2000,
                decoration: InputDecoration(labelText: l.bunnySpaceGoal),
                onChanged: (v) => goal = v,
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.bunnySpaceCancel)),
            FilledButton(
              onPressed: name.trim().isEmpty ? null : () => Navigator.pop(ctx, true),
              child: Text(l.bunnySpaceSave),
            ),
          ],
        ),
      ),
    );
    if (ok == true && mounted) {
      await load({
        'op': item == null ? 'create' : 'edit',
        if (item != null) 'id': item['id'],
        'name': name.trim(),
        'goal': goal,
      });
    }
  }

  Future<void> openBrief(_Row item) async {
    await Navigator.of(context).push(
      BunnySlideRoute<void>(
        builder: (_) => BunnyBriefPage(call: widget.call, id: item['id'], name: item['name']),
      ),
    );
    if (mounted) await load();
  }

  Widget taskTile(_Row task) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final preview = (task['preview'] as String? ?? '').trim();
    final status = bunnyTaskStateLabel(task['state'], zh);
    final waiting = const {'waiting_answer', 'waiting_approval'}.contains(task['state']);
    final quote = task['state'] == 'archived' ? null : widget.onQuoteTask;
    final ended = canMoveTask(task['state']) || task['state'] == 'archived' || task['state'] == 'review_failed';
    final files = ended
        ? (task['files'] as List? ?? [])
              .whereType<_Row>()
              .where((f) => f['id'] is String && f['name'] is String)
              .toList()
        : const <_Row>[];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ListTile(
          leading: Icon(
            bunnyTaskStateIcon(task['state']),
            size: 20,
            color: bunnyTaskStateColor(context, task['state']),
          ),
          trailing: quote == null && (widget.onLocateMessage == null || task['originMessageId'] == null)
              ? null
              : BunnyTaskMenu(
                  sessionId: task['id'],
                  title: task['title'],
                  originMessageId: task['originMessageId'] as String?,
                  onQuoteTask: quote,
                  onLocateMessage: widget.onLocateMessage,
                ),
          key: Key("bunny.project.task.${task['id']}"),
          contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 5),
          title: Text(
            task['title'],
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontWeight: FontWeight.w500, fontSize: 17),
          ),
          subtitle: Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              waiting || preview.isEmpty ? status : '$status · $preview',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 14,
                color: waiting
                    ? Theme.of(context).colorScheme.tertiary
                    : Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
          ),
          onTap: () async {
            await widget.openTask(task['id']);
            if (mounted) await load();
          },
          onLongPress: !canMoveTask(task['state'])
              ? null
              : () async {
                  if (await moveBunnyTask(context, widget.call, task['id'], task['spaceId']) && mounted) {
                    await load();
                  }
                },
        ),
        if (files.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(left: 52, right: 12, bottom: 10),
            child: Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final f in files)
                  ActionChip(
                    avatar: const Icon(Icons.description_outlined, size: 16),
                    label: Text(f['name'], maxLines: 1, overflow: TextOverflow.ellipsis),
                    onPressed: () => widget.openFile(f['id']),
                  ),
              ],
            ),
          ),
      ],
    );
  }

  Future<void> menu(_Row item) async {
    final action = await showBunnySheet<String>(
      context: context,
      builder: (c) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(
              leading: const Icon(Icons.folder_open_outlined),
              title: Text(l.bunnyNavFiles),
              onTap: () => Navigator.pop(c, 'files'),
            ),
            ListTile(
              leading: const Icon(Icons.article_outlined),
              title: Text(l.bunnyChiefBrief),
              onTap: () => Navigator.pop(c, 'brief'),
            ),
            ListTile(
              leading: const Icon(Icons.edit_outlined),
              title: Text(l.bunnyEditSpace),
              onTap: () => Navigator.pop(c, 'edit'),
            ),
          ],
        ),
      ),
    );
    if (!mounted) return;
    switch (action) {
      case 'files':
        await openProject(item, true);
      case 'brief':
        await openBrief(item);
      case 'edit':
        await edit(item);
    }
  }

  Future<void> openProject(_Row item, bool files) async {
    await Navigator.push(
      context,
      BunnySlideRoute<void>(
        builder: (_) => BunnySpacesPage(
          call: widget.call,
          openTask: widget.openTask,
          openFile: widget.openFile,
          onQuoteTask: widget.onQuoteTask,
          onLocateMessage: widget.onLocateMessage,
          focusId: item['id'],
          filesOnly: files,
        ),
      ),
    );
    if (mounted) await load();
  }

  Widget focusedPage(_Row? item, List<_Row> tasks) {
    final theme = Theme.of(context);
    final members = tasks.where((task) => task['spaceId'] == widget.focusId).toList()
      ..sort((a, b) => ((b['updatedAtMs'] as int?) ?? 0).compareTo((a['updatedAtMs'] as int?) ?? 0));
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final groups = <String, List<_Row>>{'waiting': [], 'active': [], 'ended': []};
    for (final task in members) {
      final group = switch (task['state']) {
        'waiting_answer' || 'waiting_approval' => 'waiting',
        'running' || 'queued' => 'active',
        _ => 'ended',
      };
      groups[group]!.add(task);
    }
    final rows = <Object>[
      for (final entry in groups.entries)
        if (entry.value.isNotEmpty) ...[entry.key, if (entry.key != 'ended' || endedOpen) ...entry.value],
    ];
    final files = [
      if (widget.filesOnly)
        for (final task in members)
          for (final file in (task['files'] as List? ?? []).whereType<_Row>()) (task: task, file: file),
    ];
    final top = MediaQuery.viewPaddingOf(context).top + kToolbarHeight;
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        leading: const BackButton(),
        backgroundColor: Colors.transparent,
        flexibleSpace: const BunnyFadingGlassBackdrop(child: SizedBox.expand()),
        centerTitle: true,
        title: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.folder_copy_outlined, size: 18, color: theme.colorScheme.onSurfaceVariant),
            const SizedBox(width: 8),
            Flexible(child: Text(item?['name'] ?? l.bunnyNavProjects, maxLines: 1, overflow: TextOverflow.ellipsis)),
          ],
        ),
        actions: [
          if (item != null && !widget.filesOnly)
            IconButton(
              tooltip: MaterialLocalizations.of(context).moreButtonTooltip,
              icon: const Icon(Icons.more_horiz_rounded),
              onPressed: busy ? null : () => menu(item),
            ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: RefreshIndicator(
              onRefresh: () => load(),
              edgeOffset: top,
              child: item != null && !widget.filesOnly
                  ? ListView.builder(
                      key: PageStorageKey('bunny.workbench.${widget.focusId}'),
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: EdgeInsets.fromLTRB(8, top + 14, 8, 32),
                      itemCount: rows.length + 1,
                      itemBuilder: (context, index) {
                        if (index == 0) {
                          return Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (busy) const LinearProgressIndicator(minHeight: 2),
                                if (failed) TextButton(onPressed: () => load(), child: Text(l.bunnySpaceFailure)),
                                BunnyProjectSummary(members: members, project: item),
                                if (members.isEmpty)
                                  ListTile(title: Text(l.bunnySpaceEmpty), subtitle: Text(l.bunnySpaceHelp)),
                              ],
                            ),
                          );
                        }
                        final row = rows[index - 1];
                        if (row is _Row) return taskTile(row);
                        final label = switch (row) {
                          'waiting' => zh ? '等你处理' : 'Needs you',
                          'active' => zh ? '进行中' : 'Active',
                          _ => zh ? '已结束' : 'Ended',
                        };
                        return ListTile(
                          key: Key('bunny.workbench.$row'),
                          title: Text('$label · ${groups[row]!.length}', style: theme.textTheme.titleSmall),
                          trailing: row == 'ended' ? Icon(endedOpen ? Icons.expand_less : Icons.expand_more) : null,
                          onTap: row == 'ended' ? () => setState(() => endedOpen = !endedOpen) : null,
                        );
                      },
                    )
                  : ListView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: EdgeInsets.only(top: top + 14, bottom: 32),
                      children: [
                        if (busy) const LinearProgressIndicator(minHeight: 2),
                        if (failed || (!busy && item == null))
                          TextButton(onPressed: () => load(), child: Text(l.bunnySpaceFailure)),
                        if (item != null && widget.filesOnly) ...[
                          ListTile(title: Text(l.bunnyNavFiles, style: theme.textTheme.titleMedium)),
                          if (files.isEmpty) ListTile(title: Text(l.bunnyNavNoFiles)),
                          for (final entry in files)
                            ListTile(
                              leading: const Icon(Icons.insert_drive_file_outlined),
                              title: Text(entry.file['name']),
                              subtitle: Text(entry.task['title'], maxLines: 1, overflow: TextOverflow.ellipsis),
                              onTap: () async {
                                await widget.openFile(entry.file['id']);
                                if (mounted) await load();
                              },
                            ),
                        ],
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = snapshot;
    final theme = Theme.of(context);
    final spaces = (s?['spaces'] as List? ?? []).whereType<_Row>().toList();
    final tasks = (s?['tasks'] as List? ?? []).whereType<_Row>().toList();
    final byProject = <String, List<_Row>>{};
    for (final task in tasks) {
      final id = task['spaceId'];
      if (id is String) (byProject[id] ??= []).add(task);
    }
    spaces.removeWhere((item) => item['name'] == '内部空间');
    if (widget.focusId != null) {
      return focusedPage(spaces.where((item) => item['id'] == widget.focusId).firstOrNull, tasks);
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.filesOnly ? l.bunnyNavWorkspace : l.bunnyNavProjects),
        actions: [
          IconButton(
            onPressed: busy ? null : () => load(),
            tooltip: l.bunnySpaceRefresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: RefreshIndicator(
              onRefresh: () => load(),
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(16),
                children: [
                  if (busy) const LinearProgressIndicator(),
                  if (failed)
                    TextButton(
                      onPressed: () => load(),
                      child: Text(l.bunnySpaceFailure, style: TextStyle(color: theme.colorScheme.error)),
                    ),
                  if (s != null) ...[
                    if (spaces.isEmpty) Text(l.bunnyChiefIntro),
                    if (!widget.filesOnly) ...[
                      Text(l.bunnySpaceHelp, style: theme.textTheme.bodyMedium),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        key: const Key('bunny.space.new'),
                        icon: const Icon(Icons.add),
                        label: Text(l.bunnyNavNewProject),
                        onPressed: busy ? null : () => edit(),
                      ),
                    ],
                    for (final item in spaces)
                      ListTile(
                        leading: const Icon(Icons.folder_copy_outlined),
                        title: Text(item['name'], maxLines: 2, overflow: TextOverflow.ellipsis),
                        subtitle: BunnyProjectSummary(members: byProject[item['id']] ?? const [], project: item),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () => openProject(item, widget.filesOnly),
                      ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class BunnyReviewPanel extends StatelessWidget {
  const BunnyReviewPanel({super.key, required this.task, this.call, this.refresh});
  final BunnyTaskCall? call;
  final Future<void> Function()? refresh;
  final BunnyTaskModel task;
  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final result = task.review;
    if (result == null) return const SizedBox.shrink();
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final run = result['runId'];
    final status = result['verdict'];
    final title = switch (status) {
      'pass' => l.bunnySpacePass,
      'revise' => l.bunnySpaceRevise,
      'uncertain' => l.bunnySpaceUncertain,
      'partial' => l.bunnySpacePartial,
      'checking' => l.bunnySpaceChecking,
      'stopped' => zh ? '复核已停止' : 'Review stopped',
      'interrupted' => zh ? '复核中断，已暂停自动重试' : 'Review interrupted. Automatic retry paused.',
      'error' => l.bunnySpaceError,
      _ => l.bunnySpaceReview,
    };
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (status != null) Text(title, style: Theme.of(context).textTheme.titleSmall),
          if (result['reason'] is String && result['reason'] != '') SelectableText(result['reason']),
          if (status == 'checking') const LinearProgressIndicator(),
          if (run is String &&
              task.turnId != null &&
              call != null &&
              refresh != null &&
              const {'checking', 'stopped', 'interrupted'}.contains(status))
            _ReviewAction(
              key: ValueKey(run),
              stop: status == 'checking',
              submit: () => call!('review', {
                'sessionId': task.sessionId,
                'turnId': task.turnId,
                'runId': run,
                'op': status == 'checking' ? 'stop' : 'restart',
              }),
              refresh: refresh!,
            ),
        ],
      ),
    );
  }
}

class _ReviewAction extends StatefulWidget {
  const _ReviewAction({super.key, required this.stop, required this.submit, required this.refresh});
  final bool stop;
  final Future<void> Function() submit;
  final Future<void> Function() refresh;

  @override
  State<_ReviewAction> createState() => _ReviewActionState();
}

class _ReviewActionState extends State<_ReviewAction> {
  bool busy = false;

  Future<void> perform(bool zh) async {
    if (busy) return;
    final action = widget;
    setState(() => busy = true);
    try {
      if (!action.stop) {
        final confirmed = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: Text(zh ? '重新复核？' : 'Restart review?'),
            content: Text(
              zh
                  ? '将重新读取任务与交付物，并调用复核模型，可能产生费用。'
                  : 'This reads the task and deliverables again and may incur model charges.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: Text(MaterialLocalizations.of(context).cancelButtonLabel),
              ),
              FilledButton(
                key: const Key('bunny.review.confirm'),
                onPressed: () => Navigator.pop(context, true),
                child: Text(zh ? '重新复核' : 'Restart review'),
              ),
            ],
          ),
        );
        if (!mounted || confirmed != true || widget.stop) return;
      }
      try {
        await action.submit();
      } catch (_) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(zh ? '操作未完成，请检查最新复核状态' : 'Action failed. Check the latest review status.')),
          );
        }
      }
      if (mounted) await action.refresh();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return TextButton.icon(
      key: const Key('bunny.review.action'),
      onPressed: busy ? null : () => perform(zh),
      icon: Icon(widget.stop ? Icons.stop_circle_outlined : Icons.refresh, size: 18),
      label: Text(widget.stop ? (zh ? '停止复核' : 'Stop review') : (zh ? '重新复核' : 'Restart review')),
    );
  }
}

class BunnyBriefPage extends StatefulWidget {
  const BunnyBriefPage({super.key, required this.call, required this.id, required this.name});
  final BunnyTaskCall call;
  final String id, name;
  @override
  State<BunnyBriefPage> createState() => _BunnyBriefPageState();
}

class _BunnyBriefPageState extends State<BunnyBriefPage> {
  final fields = <String, TextEditingController>{};
  final original = <String, String>{};
  int? revision;
  bool busy = true, failed = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    for (final field in fields.values) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> load() async {
    try {
      final data = await widget.call('spaces', {'op': 'brief', 'id': widget.id});
      if (!mounted) return;
      final sections = (data['sections'] as Map).cast<String, String>();
      original.addAll(sections);
      revision = data['revision'] as int;
      for (final entry in sections.entries) {
        fields[entry.key] = TextEditingController(text: entry.value);
      }
    } catch (_) {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save() async {
    if (fields.entries.every((e) => e.value.text == original[e.key])) {
      Navigator.pop(context);
      return;
    }
    setState(() => busy = true);
    try {
      await widget.call('spaces', {
        'op': 'saveBrief',
        'id': widget.id,
        'revision': revision,
        'sections': [
          for (final e in fields.entries)
            if (original[e.key] != e.value.text) {'heading': e.key, 'content': e.value.text},
        ],
      });
      if (mounted) Navigator.pop(context);
    } catch (_) {
      if (mounted) {
        setState(() {
          busy = false;
          failed = true;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final labels = l.bunnyChiefHeadings.split('|');
    return Scaffold(
      appBar: AppBar(
        title: Text(l.bunnyChiefBrief),
        actions: [TextButton(onPressed: busy || revision == null ? null : save, child: Text(l.bunnyChiefSave))],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              [widget.name, if (revision != null) 'v$revision'].join(' · '),
              style: Theme.of(context).textTheme.titleMedium,
            ),
            if (busy) const LinearProgressIndicator(),
            if (failed)
              Text(
                revision == null ? l.bunnySpaceFailure : l.bunnyChiefConflict,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            for (final (i, field) in fields.values.indexed)
              Padding(
                padding: const EdgeInsets.only(top: 18),
                child: TextField(
                  key: Key('bunny.brief.$i'),
                  controller: field,
                  enabled: !busy,
                  minLines: 2,
                  maxLines: 10,
                  maxLength: 4000,
                  decoration: InputDecoration(
                    labelText: labels[i],
                    alignLabelWithHint: true,
                    border: const OutlineInputBorder(),
                    counterText: '',
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

bool canMoveTask(String state) => const {'completed', 'stopped', 'failed', 'cancelled'}.contains(state);

Future<bool> moveBunnyTask(BuildContext context, BunnyTaskCall call, String sessionId, String? from) async {
  final l = context.l10n;
  try {
    final state = await call('spaces', {'op': 'list'});
    if (!context.mounted) return false;
    final spaces = (state['spaces'] as List).whereType<Map>().where((s) => s['name'] != '内部空间').toList();
    final target = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      builder: (c) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(title: Text(l.bunnyNavMove, style: Theme.of(c).textTheme.titleMedium)),
            ListTile(
              leading: const Icon(Icons.chat_bubble_outline),
              title: Text(l.bunnyNavUnfiled),
              enabled: spaces.any((s) => s['id'] == from),
              onTap: () => Navigator.pop(c, ''),
            ),
            for (final space in spaces)
              ListTile(
                leading: const Icon(Icons.folder_outlined),
                title: Text(space['name']),
                enabled: space['id'] != from,
                onTap: () => Navigator.pop(c, space['id']),
              ),
            if (spaces.isEmpty) ListTile(title: Text(l.bunnyNavNoProjects)),
          ],
        ),
      ),
    );
    if (target == null || !context.mounted) return false;
    await call('spaces', {
      'op': 'move',
      'revision': state['revision'],
      'sessionId': sessionId,
      'from': from,
      'id': target.isEmpty ? null : target,
    });
    return true;
  } catch (_) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnySpaceFailure)));
    return false;
  }
}
