// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_tasks.dart';

typedef _Data = Map<String, dynamic>;

class BunnyNotesPage extends StatefulWidget {
  const BunnyNotesPage({super.key, required this.call});
  final BunnyTaskCall call;

  @override
  State<BunnyNotesPage> createState() => _BunnyNotesPageState();
}

class _BunnyNotesPageState extends State<BunnyNotesPage> {
  _Data? snapshot;
  bool busy = false, failed = false;
  L10n get strings => lookupL10n(Localizations.localeOf(context));
  Iterable<_Data> get items => (snapshot?['items'] as List? ?? []).whereType<_Data>();

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([_Data? change]) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      final result = await widget.call(
        'notes',
        change == null ? {'op': 'list'} : {...change, 'version': snapshot!['version']},
      );
      if (result['version'] is! int || result['items'] is! List || result['enabled'] is! bool) {
        throw const FormatException();
      }
      if (mounted) snapshot = result;
    } catch (_) {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String label(String kind) => switch (kind) {
    'memory' => strings.bunnyNotesMemory,
    'constraint' => strings.bunnyNotesConstraint,
    'correction' => strings.bunnyNotesCorrection,
    _ => strings.bunnyNotesQuestion,
  };

  Future<void> edit(bool memory, [_Data? item]) async {
    final s = strings;
    var kind = item?['kind'] as String? ?? (memory ? 'memory' : 'constraint');
    var topic = item?['key'] as String? ?? '';
    var text = item?['text'] as String? ?? '';
    final change = await showDialog<_Data>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) {
          final duplicate =
              item == null && items.any((i) => (i['kind'] == 'memory') == memory && i['key'] == topic.trim());
          return AlertDialog(
            title: Text(memory ? s.bunnyNotesMemory : s.bunnyNotesLedger),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (!memory)
                    DropdownButtonFormField<String>(
                      initialValue: kind,
                      isExpanded: true,
                      items: [
                        for (final value in ['constraint', 'correction', 'question'])
                          DropdownMenuItem(value: value, child: Text(label(value))),
                      ],
                      onChanged: (value) => update(() => kind = value!),
                    ),
                  TextFormField(
                    initialValue: topic,
                    readOnly: item != null,
                    maxLength: 32,
                    decoration: InputDecoration(
                      labelText: s.bunnyNotesTopic,
                      errorText: duplicate ? s.bunnyNotesDuplicate : null,
                    ),
                    onChanged: (value) => update(() => topic = value),
                  ),
                  TextFormField(
                    initialValue: text,
                    maxLength: 160,
                    minLines: 1,
                    maxLines: 4,
                    keyboardType: TextInputType.text,
                    textInputAction: TextInputAction.done,
                    decoration: InputDecoration(labelText: s.bunnyNotesText),
                    onChanged: (value) => update(() => text = value),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context), child: Text(s.commonCancel)),
              FilledButton(
                onPressed: duplicate || topic.trim().isEmpty || text.trim().isEmpty || text.contains('\n')
                    ? null
                    : () => Navigator.pop(context, {
                        'op': 'save',
                        'kind': kind,
                        'key': topic.trim(),
                        'text': text.trim(),
                      }),
                child: Text(s.commonSave),
              ),
            ],
          );
        },
      ),
    );
    if (mounted && change != null) await load(change);
  }

  Future<void> remove(_Data item) async {
    final s = strings;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(s.bunnyNotesForget),
        content: SingleChildScrollView(child: Text('${item["key"]}\n${item["text"]}')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(s.commonCancel)),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(s.commonDelete)),
        ],
      ),
    );
    if (mounted && confirmed == true) await load({'op': 'delete', 'key': item['key'], 'kind': item['kind']});
  }

  Future<void> source(_Data item) async {
    final s = strings;
    final route = ModalRoute.of(context);
    String? original;
    setState(() => busy = true);
    try {
      final data = await widget.call('notes', {
        'op': 'source',
        'sourceId': item['sourceId'],
        'version': snapshot!['version'],
      });
      original = data['text'] as String?;
    } catch (_) {
      original = null;
    } finally {
      if (mounted) setState(() => busy = false);
    }
    if (!mounted || route?.isCurrent != true) return;
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(s.bunnyNotesSource),
        content: SingleChildScrollView(child: SelectableText(original ?? s.bunnyNotesMissing)),
        actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(s.commonClose))],
      ),
    );
  }

  Widget section(bool memory) {
    final s = strings;
    final rows = items.where((i) => (i['kind'] == 'memory') == memory).toList();
    final editable = !busy && (!memory || snapshot!['enabled'] == true);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (memory)
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(s.bunnyNotesMemory),
            value: snapshot!['enabled'] == true,
            onChanged: busy ? null : (enabled) => load({'op': 'toggle', 'enabled': enabled}),
          )
        else
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(s.bunnyNotesLedger, style: Theme.of(context).textTheme.titleMedium),
          ),
        Text(memory ? s.bunnyNotesHint : s.bunnyNotesLedgerHint),
        if (memory && snapshot!['enabled'] == true) ...[
          Text(s.bunnyChiefNoteHint),
          SwitchListTile(
            key: const Key('notes.semantic'),
            contentPadding: EdgeInsets.zero,
            title: Text(s.bunnyMemoryModel),
            subtitle: Text(s.bunnyMemoryModelHint),
            value: snapshot!['semantic'] == true,
            onChanged: busy ? null : (enabled) => load({'op': 'semantic', 'enabled': enabled}),
          ),
          if (snapshot!['canRankBriefs'] == true)
            SwitchListTile(
              key: const Key('notes.rankBriefs'),
              contentPadding: EdgeInsets.zero,
              title: Text(s.bunnyRankBriefs),
              subtitle: Text(s.bunnyRankBriefsHint),
              value: snapshot!['rankBriefs'] == true,
              onChanged: busy ? null : (enabled) => load({'op': 'rankBriefs', 'enabled': enabled}),
            ),
          TextButton(onPressed: busy ? null : () => load({'op': 'tidy'}), child: Text(s.bunnyChiefNoteScan)),
          if ((snapshot!['duplicates'] as List? ?? []).isNotEmpty)
            Text("${s.bunnyChiefDuplicate} · ${(snapshot!['duplicates'] as List).join('、')}"),
          for (final candidate in (snapshot!['candidates'] as List? ?? []).whereType<_Data>())
            Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(children: [
              SelectableText(candidate['text'] as String),
              Wrap(children: [
                TextButton(onPressed: busy ? null : () => load({'op':'dismiss','id':candidate['id']}), child: Text(s.bunnyChiefIgnore)),
                FilledButton(onPressed: busy ? null : () => load({'op':'adopt','id':candidate['id']}), child: Text(s.bunnyChiefAdopt)),
              ]),
            ]))),
        ],
        for (final item in rows)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${label(item["kind"])} · ${item["key"]}', style: Theme.of(context).textTheme.titleSmall),
                  const SizedBox(height: 6),
                  Text(item['text']),
                  Wrap(
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (item['sourceId'] != null)
                        TextButton(onPressed: busy ? null : () => source(item), child: Text(s.bunnyNotesSource))
                      else
                        Text(s.bunnyNotesManual, style: Theme.of(context).textTheme.bodySmall),
                      IconButton(
                        tooltip: s.commonEdit,
                        onPressed: editable ? () => edit(memory, item) : null,
                        icon: const Icon(Icons.edit_outlined),
                      ),
                      IconButton(
                        tooltip: s.commonDelete,
                        onPressed: busy ? null : () => remove(item),
                        icon: const Icon(Icons.delete_outline),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        if (rows.isEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Text(s.bunnyNotesEmpty)),
        TextButton.icon(
          key: Key(memory ? 'notes.add.memory' : 'notes.add.ledger'),
          onPressed: editable && rows.length < 12 ? () => edit(memory) : null,
          icon: const Icon(Icons.add),
          label: Text('${s.commonAdd} (${rows.length}/12)'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(strings.bunnyNotesTitle),
      actions: [
        IconButton(
          onPressed: busy ? null : () => load(),
          tooltip: MaterialLocalizations.of(context).refreshIndicatorSemanticLabel,
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (busy) const LinearProgressIndicator(),
          if (failed) ...[
            Text(strings.bunnyNotesFailed),
            TextButton(onPressed: () => load(), child: Text(strings.commonRetry)),
          ] else if (snapshot != null) ...[
            Text(strings.bunnyNotesPrivacy),
            section(true),
            const Divider(),
            section(false),
          ],
        ],
      ),
    ),
  );
}
