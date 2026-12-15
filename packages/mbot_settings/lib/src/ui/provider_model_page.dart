// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import '../providers/provider_contract.dart';
import 'provider_strings.dart';

const _effortOrder = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/// Canonical weak-to-strong order; unknown custom levels keep insertion order.
List<String> _sortEfforts(Iterable<String> values) {
  final unique = <String>[];
  for (final raw in values) {
    final value = raw.trim();
    if (value.isNotEmpty && !unique.contains(value)) unique.add(value);
  }
  final indexed = unique.asMap().entries.toList()
    ..sort((a, b) {
      final ai = _effortOrder.indexOf(a.value);
      final bi = _effortOrder.indexOf(b.value);
      if (ai != -1 && bi != -1) return ai.compareTo(bi);
      if (ai != -1) return -1;
      if (bi != -1) return 1;
      return a.key.compareTo(b.key);
    });
  return [for (final entry in indexed) entry.value];
}

/// A single mcode model, edited independently of provider credentials.
class MbotModelEditorPage extends StatefulWidget {
  const MbotModelEditorPage(
      {super.key, required this.model, required this.otherIds});
  final MbotModelSettings model;
  final Set<String> otherIds;
  @override
  State<MbotModelEditorPage> createState() => _MbotModelEditorPageState();
}

class _MbotModelEditorPageState extends State<MbotModelEditorPage> {
  late final _id = TextEditingController(text: widget.model.modelId);
  late final _context =
      TextEditingController(text: widget.model.contextLimit?.toString() ?? '');
  late final _output =
      TextEditingController(text: widget.model.outputLimit?.toString() ?? '');
  final _effort = TextEditingController();
  late final _levels = _sortEfforts(widget.model.effortOptions).toSet();
  late final _inputs = widget.model.inputModalities.toSet();
  late bool _enabled = widget.model.enabled;
  bool _invalid = false;

  @override
  void dispose() {
    for (final controller in [_id, _context, _output, _effort]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _addEffort(String text) {
    final levels = text
        .split(',')
        .map((level) => level.trim())
        .where((level) => level.isNotEmpty)
        .toList();
    if (levels.any((level) => level.length > 64) ||
        {..._levels, ...levels}.length > 32) {
      setState(() => _invalid = true);
      return;
    }
    setState(() {
      final merged = _sortEfforts([..._levels, ...levels]);
      _levels
        ..clear()
        ..addAll(merged);
    });
    _effort.clear();
  }

  int? _limit(String value) =>
      value.trim().isEmpty ? null : int.tryParse(value.trim());
  bool _validLimit(String value) =>
      value.trim().isEmpty ||
      (RegExp(r'^\d+$').hasMatch(value.trim()) &&
          (_limit(value) ?? 0) > 0 &&
          _limit(value)! <= 9007199254740991);

  void _save() {
    final id = _id.text.trim();
    if (!RegExp(r'^[A-Za-z0-9._:/-]{1,256}$').hasMatch(id) ||
        widget.otherIds.contains(id) ||
        !_validLimit(_context.text) ||
        !_validLimit(_output.text)) {
      setState(() => _invalid = true);
      return;
    }
    if (_effort.text.trim().isNotEmpty) {
      _addEffort(_effort.text);
      if (_effort.text.isNotEmpty) return;
    }
    Navigator.pop(
        context,
        MbotModelSettings(
          modelId: id,
          enabled: _enabled,
          contextLimit: _limit(_context.text),
          outputLimit: _limit(_output.text),
          effortOptions: _sortEfforts(_levels),
          inputModalities: ['text', ..._inputs.where((mode) => mode != 'text')],
          reasoning: _levels.isEmpty ? widget.model.reasoning : true,
        ));
  }

  @override
  Widget build(BuildContext context) {
    String t(String key) => providerText(context, key);
    return Scaffold(
      appBar: AppBar(title: Text(t('editModel')), actions: [
        FilledButton.tonal(
            key: const Key('mbot.model.save'),
            onPressed: _save,
            child: Text(t('save'))),
        const SizedBox(width: 12),
      ]),
      body: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: EdgeInsets.fromLTRB(
                    20, 18, 20, 32 + MediaQuery.paddingOf(context).bottom),
                children: [
                  if (_invalid)
                    Padding(
                        padding: const EdgeInsets.only(bottom: 20),
                        child: Text(t('invalidModel'),
                            style: TextStyle(
                                color: Theme.of(context).colorScheme.error))),
                  TextField(
                      key: const Key('mbot.model.id'),
                      controller: _id,
                      autocorrect: false,
                      decoration: InputDecoration(
                          prefixIcon: const Icon(Icons.hub_outlined, size: 20),
                          labelText: t('modelId'))),
                  const SizedBox(height: 24),
                  TextField(
                      key: const Key('mbot.model.context'),
                      controller: _context,
                      keyboardType: TextInputType.number,
                      decoration: InputDecoration(
                          labelText: t('context'),
                          helperText: t('defaultLimit'))),
                  const SizedBox(height: 24),
                  TextField(
                      key: const Key('mbot.model.output'),
                      controller: _output,
                      keyboardType: TextInputType.number,
                      decoration: InputDecoration(
                          labelText: t('output'),
                          helperText: t('defaultLimit'))),
                  const Divider(height: 44),
                  Row(children: [
                    Icon(Icons.psychology_outlined,
                        size: 21, color: Theme.of(context).colorScheme.primary),
                    const SizedBox(width: 8),
                    Expanded(
                        child: Text(t('efforts'),
                            style: Theme.of(context)
                                .textTheme
                                .titleMedium
                                ?.copyWith(fontWeight: FontWeight.bold)))
                  ]),
                  const SizedBox(height: 8),
                  Text(t('effortHint'),
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          height: 1.5,
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant)),
                  const SizedBox(height: 12),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final level in _sortEfforts({
                      ...[
                        'none',
                        'minimal',
                        'low',
                        'medium',
                        'high',
                        'xhigh',
                        'max'
                      ],
                      ..._levels
                    }))
                      FilterChip(
                          label: Text(level),
                          selected: _levels.contains(level),
                          onSelected: (value) => setState(() {
                                if (value) {
                                  _levels.add(level);
                                } else {
                                  _levels.remove(level);
                                }
                              })),
                  ]),
                  const SizedBox(height: 16),
                  TextField(
                      key: const Key('mbot.model.effort'),
                      controller: _effort,
                      onSubmitted: _addEffort,
                      decoration: InputDecoration(
                          labelText: t('effortInput'),
                          suffixIcon: IconButton(
                              tooltip: t('addModel'),
                              onPressed: () => _addEffort(_effort.text),
                              icon: const Icon(Icons.add)))),
                  const Divider(height: 44),
                  Row(children: [
                    Icon(Icons.attach_file_rounded,
                        size: 21, color: Theme.of(context).colorScheme.primary),
                    const SizedBox(width: 8),
                    Expanded(
                        child: Text(t('attachments'),
                            style: Theme.of(context)
                                .textTheme
                                .titleMedium
                                ?.copyWith(fontWeight: FontWeight.bold)))
                  ]),
                  const SizedBox(height: 8),
                  Text(t('attachmentHint'),
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          height: 1.5,
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant)),
                  const SizedBox(height: 12),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final mode in ['image', 'pdf', 'video', 'audio'])
                      FilterChip(
                          key: ValueKey('mbot.model.input.$mode'),
                          avatar: Icon(
                              const {
                                'image': Icons.image_outlined,
                                'pdf': Icons.picture_as_pdf_outlined,
                                'video': Icons.videocam_outlined,
                                'audio': Icons.graphic_eq_rounded
                              }[mode],
                              size: 17),
                          showCheckmark: false,
                          label: Text(t(mode)),
                          selected: _inputs.contains(mode),
                          onSelected: (value) => setState(() {
                                if (value) {
                                  _inputs.add(mode);
                                } else {
                                  _inputs.remove(mode);
                                }
                              })),
                  ]),
                  const SizedBox(height: 24),
                  SwitchListTile.adaptive(
                      key: const Key('mbot.model.enabled'),
                      contentPadding: EdgeInsets.zero,
                      title: Text(t('modelEnabled')),
                      value: _enabled,
                      onChanged: (value) => setState(() => _enabled = value)),
                ]),
          )),
    );
  }
}
