// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_tasks.dart';

typedef _Row = Map<String, dynamic>;

class BunnySpacesPage extends StatefulWidget {
  const BunnySpacesPage({super.key, required this.call, required this.openTask, required this.openFile});
  final BunnyTaskCall call;
  final Future<void> Function(String) openTask, openFile;
  @override
  State<BunnySpacesPage> createState() => _BunnySpacesPageState();
}

class _BunnySpacesPageState extends State<BunnySpacesPage> {
  _Row? snapshot;
  bool busy = false, failed = false;
  L10n get l => lookupL10n(Localizations.localeOf(context));
  @override
  void initState() {
    super.initState();
    load();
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

  Widget space(_Row item, List<_Row> all) {
    final id = item['id'];
    final internal = item['name'] == '内部空间';
    final selected = snapshot!['selected'] == (internal ? null : id);
    final tasks = all.where((v) => v['spaceId'] == id || (internal && v['spaceId'] == null)).toList();
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return Card(
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        key: PageStorageKey('bunny.space.$id'),
        initiallyExpanded: selected && !internal,
        leading: Icon(selected ? Icons.check_circle : Icons.folder_outlined),
        title: Text(internal ? l.bunnySpaceGeneral : item['name'], maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Text(
          [if (selected && !internal) l.bunnySpaceActive, if (item['goal'] != '') item['goal']].join(' · '),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
        children: [
          if (item['goal'] != '')
            Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: SelectableText(item['goal'])),
          if (!internal)
            Wrap(
              spacing: 8,
              children: [
                if (!selected)
                  FilledButton.tonal(
                    onPressed: busy ? null : () => load({'op': 'select', 'id': id}),
                    child: Text(l.bunnySpaceChoose),
                  ),
                TextButton(onPressed: busy ? null : () => edit(item), child: Text(l.bunnyEditSpace)),
              ],
            ),
          if (tasks.isEmpty) Padding(padding: const EdgeInsets.all(16), child: Text(l.bunnySpaceEmpty)),
          for (final task in tasks) ...[
            ListTile(
              leading: Icon(bunnyTaskStateIcon(task['state'])),
              title: Text(task['title'], maxLines: 2, overflow: TextOverflow.ellipsis),
              subtitle: Text(bunnyTaskStateLabel(task['state'], zh)),
              onTap: () async {
                await widget.openTask(task['id']);
                if (mounted) await load();
              },
            ),
            for (final file in (task['files'] as List).whereType<_Row>())
              ListTile(
                dense: true,
                contentPadding: const EdgeInsetsDirectional.only(start: 46, end: 12),
                leading: const Icon(Icons.insert_drive_file_outlined, size: 18),
                title: Text(file['name'], maxLines: 2, overflow: TextOverflow.ellipsis),
                onTap: () async {
                  await widget.openFile(file['id']);
                  if (mounted) await load();
                },
              ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = snapshot;
    final theme = Theme.of(context);
    final spaces = (s?['spaces'] as List? ?? []).whereType<_Row>().toList();
    final tasks = (s?['tasks'] as List? ?? []).whereType<_Row>().toList();
    return Scaffold(
      appBar: AppBar(
        title: Text(l.bunnySpaces),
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
                    Text(l.bunnySpaceHelp, style: theme.textTheme.bodyMedium),
                    const SizedBox(height: 14),
                    Wrap(
                      spacing: 10,
                      runSpacing: 6,
                      children: [
                        FilledButton.icon(
                          key: const Key('bunny.space.new'),
                          icon: const Icon(Icons.add),
                          label: Text(l.bunnyNewSpace),
                          onPressed: busy ? null : () => edit(),
                        ),
                        if (s['selected'] != null)
                          OutlinedButton(
                            onPressed: busy ? null : () => load({'op': 'select', 'id': null}),
                            child: Text(l.bunnySpaceClear),
                          ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    for (final item in spaces) space(item, tasks),
                    const Divider(height: 36),
                    Text(l.bunnySpaceSlots, style: theme.textTheme.titleMedium),
                    Wrap(
                      spacing: 8,
                      children: [
                        for (final i in const [2, 3, 0])
                          ChoiceChip(
                            key: Key('bunny.slots.$i'),
                            label: Text(i == 0 ? l.bunnyExecUnlimited : '$i'),
                            selected: s['slots'] == i,
                            onSelected: busy
                                ? null
                                : (choose) {
                                    if (choose) load({'op': 'settings', 'slots': i, 'autoReview': s['autoReview']});
                                  },
                          ),
                      ],
                    ),
                    Text(l.bunnySpaceSlotsHint),
                    Text(l.bunnyExecCapacityInfo),
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(l.bunnySpaceAuto),
                      subtitle: Text(l.bunnySpaceCost),
                      value: s['autoReview'] == true,
                      onChanged: busy ? null : (v) => load({'op': 'settings', 'slots': s['slots'], 'autoReview': v}),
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

class BunnyReviewPanel extends StatefulWidget {
  const BunnyReviewPanel({super.key, required this.task, required this.call, required this.refresh});
  final BunnyTaskModel task;
  final BunnyTaskCall call;
  final Future<void> Function() refresh;
  @override
  State<BunnyReviewPanel> createState() => _BunnyReviewPanelState();
}

class _BunnyReviewPanelState extends State<BunnyReviewPanel> {
  bool busy = false;
  Future<void> review(L10n l) async {
    final task = widget.task;
    final approved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.bunnySpaceReview),
        content: Text(l.bunnySpaceCost),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.bunnySpaceCancel)),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(l.bunnySpaceCheck)),
        ],
      ),
    );
    if (!mounted || approved != true || widget.task.turnId != task.turnId) return;
    setState(() => busy = true);
    try {
      await widget.call('review', {'sessionId': task.sessionId, 'turnId': task.turnId});
      if (mounted) await widget.refresh();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnySpaceError)));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final result = widget.task.review;
    final status = result?['verdict'];
    final title = switch (status) {
      'pass' => l.bunnySpacePass,
      'revise' => l.bunnySpaceRevise,
      'uncertain' => l.bunnySpaceUncertain,
      'partial' => l.bunnySpacePartial,
      'checking' => l.bunnySpaceChecking,
      'error' => l.bunnySpaceError,
      _ => l.bunnySpaceReview,
    };
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (status != null) Text(title, style: Theme.of(context).textTheme.titleSmall),
          if (result?['reason'] is String && result!['reason'] != '') SelectableText(result['reason']),
          if (status == 'checking' || busy)
            const LinearProgressIndicator()
          else
            OutlinedButton.icon(
              key: const Key('bunny.review'),
              onPressed: () => review(l),
              icon: const Icon(Icons.fact_check_outlined),
              label: Text(status == null ? l.bunnySpaceReview : l.bunnySpaceAgain),
            ),
        ],
      ),
    );
  }
}
