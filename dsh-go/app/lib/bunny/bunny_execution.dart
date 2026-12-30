// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_model_sheet.dart';
import 'bunny_tasks.dart';
import 'bunny_theme.dart';

typedef _Data = Map<String, dynamic>;

class BunnyExecutionPage extends StatefulWidget {
  const BunnyExecutionPage({super.key, required this.call, this.preferences});
  final BunnyTaskCall call;
  final Widget? preferences;
  @override
  State<BunnyExecutionPage> createState() => _ExecutionState();
}

class _ExecutionState extends State<BunnyExecutionPage> {
  _Data? board;
  _Data catalog = {};
  bool busy = false, failed = false;
  L10n get l => lookupL10n(Localizations.localeOf(context));

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load({_Data? update, _Data? model}) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      if (update != null) {
        final s = board!;
        await widget.call('spaces', {
          'op': 'settings',
          'revision': s['revision'],
          'slots': s['slots'],
          'autoReview': s['autoReview'],
          ...update,
        });
      }
      if (model != null) await widget.call('model', model);
      final next = await widget.call('spaces', {'op': 'list'});
      if (next['revision'] is! int || next['childLimit'] is! int) throw const FormatException();
      // A popped route remains mounted through its reverse animation.
      // Do not start a second host read for a screen already leaving.
      if (!mounted || ModalRoute.of(context)?.isActive == false) return;
      if (update == null) catalog = await widget.call('state');
      if (mounted) setState(() => board = next);
    } catch (_) {
      if (mounted) setState(() => failed = true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget picker(String role) {
    final child = role == 'subagent';
    final inherited = child ? 'task' : 'assistant';
    final fallback = child ? l.bunnyExecUseTask : l.bunnyExecUseMain;
    final invalid = catalog['${role}Unavailable'] == true;
    final custom = catalog[role] is Map;
    final selected = catalog[custom ? role : inherited];
    final models = (catalog['models'] as List? ?? const []).whereType<Map>().map(_Data.from).toList();
    final summary = bunnyModelSummary(context, catalog, custom ? role : inherited);
    return ListTile(
      key: Key('bunny.execution.$role'),
      contentPadding: EdgeInsets.zero,
      title: Text(child ? l.bunnyExecChildModel : l.bunnyExecReviewModel),
      subtitle: Text(
        invalid
            ? l.bunnyExecModelUnavailable
            : custom
            ? summary
            : '$fallback · $summary',
      ),
      trailing: custom || invalid
          ? IconButton(
              tooltip: fallback,
              icon: const Icon(Icons.restore),
              onPressed: busy ? null : () => load(model: {'role': role, 'inherit': true}),
            )
          : const Icon(Icons.chevron_right),
      enabled: !busy && models.isNotEmpty,
      onTap: () async {
        final payload = await showBunnySheet<_Data>(
          context: context,
          isScrollControlled: true,
          useSafeArea: true,
          builder: (ctx) => Padding(
            padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
            child: BunnyModelSheet(role: role, models: models, selected: selected is Map ? _Data.from(selected) : {}),
          ),
        );
        if (mounted && payload != null) await load(model: payload);
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = board;
    final limit = s?['childLimit'] as int? ?? 0;
    final auto = s?['autoReview'] == true;
    final usage = s?['usage'] as Map?;
    final tokens = usage?['tokens'] as Map?;
    final compression = usage?['compaction'] as Map?;
    final heading = Theme.of(context).textTheme.titleMedium;
    return Scaffold(
      appBar: AppBar(title: Text(l.bunnyExecExecution)),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: ListView(
              key: const Key('bunny.preferences.sections'),
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 36),
              children: [
                ?widget.preferences,
                if (busy) const LinearProgressIndicator(),
                if (failed) ListTile(title: Text(l.bunnyPrefBusy), trailing: const Icon(Icons.refresh), onTap: load),
                if (s != null && !failed) ...[
                  Text(l.bunnySpaceSlots, style: heading),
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
                              : (v) {
                                  if (v) load(update: {'slots': i});
                                },
                        ),
                    ],
                  ),
                  Text(l.bunnyExecCapacityInfo),
                  const Divider(height: 32),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(l.bunnyExecChildEnable),
                    subtitle: Text(l.bunnyExecChildHint),
                    value: limit > 0,
                    onChanged: busy ? null : (v) => load(update: {'childLimit': v ? 3 : 0}),
                  ),
                  if (limit > 0) ...[
                    Text(l.bunnyExecChildLimit, style: heading),
                    Wrap(
                      spacing: 6,
                      children: [
                        for (int i = 1; i <= 8; i++)
                          ChoiceChip(
                            key: Key('bunny.limit.$i'),
                            label: Text('$i'),
                            selected: limit == i,
                            onSelected: busy
                                ? null
                                : (v) {
                                    if (v) load(update: {'childLimit': i});
                                  },
                          ),
                      ],
                    ),
                    Text(l.bunnyExecChildLimitInfo),
                    picker('subagent'),
                  ],
                  const Divider(height: 32),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    key: const Key('bunny.execution.wake'),
                    title: Text(l.bunnyExecWake),
                    subtitle: Text(l.bunnyExecWakeInfo),
                    value: s['autoWake'] == true,
                    onChanged: busy ? null : (v) => load(update: {'autoWake': v}),
                  ),
                  const Divider(height: 32),
                  picker('review'),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    key: const Key('bunny.execution.autoReview'),
                    title: Text(l.bunnySpaceAuto),
                    subtitle: Text(l.bunnySpaceCost),
                    value: auto,
                    onChanged: busy ? null : (v) => load(update: {'autoReview': v}),
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    key: const Key('bunny.execution.risk'),
                    title: Text(l.bunnyChiefRisk),
                    subtitle: Text(l.bunnyChiefRiskHint),
                    value: s['riskOnly'] == true,
                    onChanged: busy || !auto ? null : (v) => load(update: {'riskOnly': v}),
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(l.bunnyExecRework),
                    subtitle: Text(l.bunnyExecReworkInfo),
                    value: auto && s['autoRework'] == true,
                    onChanged: busy || !auto ? null : (v) => load(update: {'autoRework': v}),
                  ),
                  const Divider(height: 32),
                  Row(children: [
                    Expanded(child: Text('${l.bunnyChiefCalls}  ${usage?['total'] ?? 0}', style: heading)),
                    IconButton(
                      tooltip: MaterialLocalizations.of(context).refreshIndicatorSemanticLabel,
                      icon: const Icon(Icons.refresh),
                      onPressed: busy ? null : () => load(),
                    ),
                  ]),
                  if (usage != null) ...[
                    if (tokens != null) Text(l.bunnyExecTokens, style: Theme.of(context).textTheme.bodySmall),
                    for (final (key, label) in [
                      ('main', l.bunnyChiefMain), ('task', l.bunnyChiefTasks),
                      ('compact', l.bunnyChiefCompact), ('review', l.bunnyChiefManual),
                      ('wake', l.bunnyChiefWakes), ('autoReview', l.bunnyChiefReviews),
                      if (usage.containsKey('memory')) ('memory', l.bunnyExecMemory),
                      ('rework', l.bunnyChiefReworks),
                    ]) ...[
                      Row(children: [Expanded(child: Text(label)), Text('${usage[key] ?? 0}')]),
                      if (tokens?[key] case final Map counts)
                        Text("${counts['input']} / ${counts['output']} / ${counts['cached']} · ${counts['reported']}",
                            style: Theme.of(context).textTheme.bodySmall),
                    ],
                    if (compression != null) ...[
                      const SizedBox(height: 8),
                      Text(l.bunnyExecCompactStats),
                      Text("${compression['transcript']} → ${compression['summary']}"),
                    ],
                  ],
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class BunnyChildrenPanel extends StatelessWidget {
  const BunnyChildrenPanel({super.key, required this.task, required this.call, required this.refresh});
  final BunnyTaskModel task;
  final BunnyTaskCall call;
  final Future<void> Function() refresh;

  @override
  Widget build(BuildContext context) {
    final locale = Localizations.localeOf(context);
    final l = lookupL10n(locale);
    final zh = locale.languageCode == 'zh';
    return Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(padding: const EdgeInsets.all(12), child: Text(l.bunnyExecChildGroup)),
          for (final c in task.children)
            ExpansionTile(
              key: ValueKey('bunny.child.${c['id']}'),
              title: Text('${c['prompt']}', maxLines: 2, overflow: TextOverflow.ellipsis),
              subtitle: Text(
                [
                  if (c['status'] == 'interrupted')
                    l.bunnyExecChildInterrupted
                  else
                    bunnyTaskStateLabel('${c['status']}', zh),
                  c['model'],
                  c['effort'],
                  if (c['contextWindow'] is int) bunnyFormatTokens(c['contextWindow']),
                ].whereType<String>().join(' · '),
              ),
              expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
              childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              children: [
                SelectableText('${c['prompt']}'),
                for (final t in c['summaries'] as List? ?? const []) SelectableText('${l.bunnyExecChildSummary}\n$t'),
                for (final t in (c['tools'] as List? ?? const []).whereType<Map>())
                  SelectableText([t['name'], t['script'], t['result']].whereType<String>().join('\n')),
                if (c['result'] != null) SelectableText('${l.bunnyExecChildOutput}\n${c['result']}'),
                if (c['status'] == 'failed') Text(l.bunnyExecChildFailed),
                if (c['status'] == 'running' || c['status'] == 'queued')
                  TextButton.icon(
                    icon: const Icon(Icons.stop),
                    label: Text(l.bunnyExecChildStop),
                    onPressed: () async {
                      try {
                        await call('task/child/stop', {'sessionId': task.sessionId, 'id': c['id']});
                      } catch (_) {
                        if (context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnyPrefBusy)));
                        }
                      }
                      if (context.mounted) await refresh();
                    },
                  ),
              ],
            ),
        ],
      ),
    );
  }
}
