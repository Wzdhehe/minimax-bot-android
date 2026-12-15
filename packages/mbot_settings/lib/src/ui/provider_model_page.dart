// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import '../providers/provider_contract.dart';
import 'provider_strings.dart';

/// Official MiniMax Code catalog defaults (`minimax-model-catalog.ts`).
/// The editor prefills them when a model leaves the limit unset, while an
/// explicitly cleared field still saves null (meaning "use mcode defaults").
const mbotDefaultContextLimit = 512000;
const mbotDefaultOutputLimit = 128000;

int mbotDefaultContextFor(String modelId) =>
    modelId.trim().toLowerCase() == 'minimax-m4'
        ? 400000
        : mbotDefaultContextLimit;

/// Deduplicates effort levels preserving first-seen casing.
List<String> uniqueEfforts(Iterable<String> values) {
  final unique = <String>[];
  for (final raw in values) {
    final value = raw.trim();
    if (value.isNotEmpty && !unique.contains(value)) unique.add(value);
  }
  return unique;
}

/// Mirrors the official `packages/shared/src/thinking-effort.ts` ranks.
const _effortRanks = <String, int>{
  'off': 1,
  'none': 1,
  'on': 2,
  'minimal': 3,
  'min': 3,
  'low': 4,
  'light': 4,
  'medium': 5,
  'med': 5,
  'normal': 5,
  'standard': 5,
  'high': 6,
  'xhigh': 7,
  'x-high': 7,
  'max': 8,
  'maximum': 8,
  'ultra': 9,
};

/// Official `sortThinkingEffortOptions`: recognized keywords are sorted from
/// weakest to strongest inside their existing slots; `default` and unknown
/// vendor-specific names keep their original slot positions.
List<String> sortThinkingEffortOptions(Iterable<String> values) {
  final options = uniqueEfforts(values);
  final slots = <int>[];
  final known = <({int rank, int order, String option})>[];
  for (var i = 0; i < options.length; i++) {
    final rank = _effortRanks[options[i].toLowerCase()];
    if (rank == null) continue;
    slots.add(i);
    known.add((rank: rank, order: i, option: options[i]));
  }
  if (known.length < 2) return options;
  known.sort((a, b) {
    final byRank = a.rank.compareTo(b.rank);
    return byRank != 0 ? byRank : a.order.compareTo(b.order);
  });
  final sorted = [...options];
  for (var i = 0; i < slots.length; i++) {
    sorted[slots[i]] = known[i].option;
  }
  return sorted;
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
  late final _context = TextEditingController(
      text: (widget.model.contextLimit ??
              mbotDefaultContextFor(widget.model.modelId))
          .toString());
  late final _output = TextEditingController(
      text: (widget.model.outputLimit ?? mbotDefaultOutputLimit).toString());
  final _effort = TextEditingController();
  final _effortFocus = FocusNode();
  late final List<String> _levels =
      sortThinkingEffortOptions(widget.model.effortOptions);
  late final _inputs = widget.model.inputModalities.toSet();
  bool _invalid = false;

  @override
  void dispose() {
    for (final controller in [_id, _context, _output, _effort]) {
      controller.dispose();
    }
    _effortFocus.dispose();
    super.dispose();
  }

  void _addEffort(String text) {
    final levels = text
        .split(',')
        .map((level) => level.trim())
        .where((level) => level.isNotEmpty)
        .toList();
    if (levels.any((level) => level.length > 64) ||
        uniqueEfforts([..._levels, ...levels]).length > 32) {
      setState(() => _invalid = true);
      return;
    }
    setState(() {
      for (final level in levels) {
        if (!_levels.contains(level)) _levels.add(level);
      }
      _invalid = false;
    });
    _effort.clear();
  }

  void _reorderEffort(int oldIndex, int newIndex) {
    if (oldIndex >= _levels.length) return;
    if (newIndex > oldIndex) newIndex -= 1;
    newIndex = newIndex.clamp(0, _levels.length - 1);
    if (newIndex == oldIndex) return;
    setState(() {
      final level = _levels.removeAt(oldIndex);
      _levels.insert(newIndex, level);
    });
  }

  void _removeEffort(String level) {
    setState(() => _levels.remove(level));
  }

  Future<void> _confirmRemoveEffort(String level, String Function(String) t) async {
    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  level,
                  style: Theme.of(context)
                      .textTheme
                      .titleMedium
                      ?.copyWith(fontWeight: FontWeight.w600),
                ),
              ),
            ),
            ListTile(
              key: ValueKey('mbot.model.effort.remove.$level'),
              leading: Icon(Icons.delete_outline_rounded,
                  color: Theme.of(context).colorScheme.error),
              title: Text(
                t('removeEffort'),
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
              onTap: () => Navigator.pop(context, true),
            ),
            ListTile(
              key: const ValueKey('mbot.model.effort.removeCancel'),
              title: Text(t('cancel')),
              onTap: () => Navigator.pop(context, false),
            ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (confirmed == true && mounted) _removeEffort(level);
  }

  Future<void> _showEffortHelp(String Function(String) t) async {
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(t('efforts')),
        content: Text(t('effortHint')),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text(t('cancel')),
          ),
        ],
      ),
    );
  }

  Widget _effortChip(BuildContext context, String level, String Function(String) t) {
    final colors = Theme.of(context).colorScheme;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        key: ValueKey('mbot.model.effortChip.$level'),
        borderRadius: BorderRadius.circular(10),
        onTap: () => _confirmRemoveEffort(level, t),
        child: Container(
          height: 44,
          constraints: const BoxConstraints(minWidth: 64),
          padding: const EdgeInsets.symmetric(horizontal: 16),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: colors.surfaceContainerLow,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: colors.outlineVariant),
          ),
          child: Text(
            level,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
          ),
        ),
      ),
    );
  }

  Widget _addEffortChip(BuildContext context, String Function(String) t) {
    final colors = Theme.of(context).colorScheme;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        key: const ValueKey('mbot.model.effort.addChip'),
        borderRadius: BorderRadius.circular(10),
        onTap: () {
          if (_effort.text.trim().isNotEmpty) {
            _addEffort(_effort.text);
          } else {
            _effortFocus.requestFocus();
          }
        },
        child: Container(
          width: 44,
          height: 44,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: colors.surfaceContainerLow,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: colors.outlineVariant),
          ),
          child: Icon(Icons.add_rounded, size: 22, color: colors.onSurface),
        ),
      ),
    );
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
          enabled: widget.model.enabled,
          contextLimit: _limit(_context.text),
          outputLimit: _limit(_output.text),
          effortOptions: sortThinkingEffortOptions(_levels),
          inputModalities: ['text', ..._inputs.where((mode) => mode != 'text')],
          reasoning: _levels.isEmpty ? widget.model.reasoning : true,
        ));
  }

  @override
  Widget build(BuildContext context) {
    String t(String key) => providerText(context, key);
    final colors = Theme.of(context).colorScheme;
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
                            style: TextStyle(color: colors.error))),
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
                        size: 21, color: colors.primary),
                    const SizedBox(width: 8),
                    Expanded(
                        child: Text(t('efforts'),
                            style: Theme.of(context)
                                .textTheme
                                .titleMedium
                                ?.copyWith(fontWeight: FontWeight.bold))),
                    IconButton(
                      key: const Key('mbot.model.effort.help'),
                      tooltip: t('effortHint'),
                      visualDensity: VisualDensity.compact,
                      padding: EdgeInsets.zero,
                      constraints:
                          const BoxConstraints.tightFor(width: 34, height: 34),
                      icon: Icon(Icons.help_outline_rounded,
                          size: 19, color: colors.onSurfaceVariant),
                      onPressed: () => _showEffortHelp(t),
                    ),
                  ]),
                  const SizedBox(height: 12),
                  SizedBox(
                    height: 48,
                    child: ReorderableListView.builder(
                      key: const Key('mbot.model.effort.list'),
                      scrollDirection: Axis.horizontal,
                      padding: EdgeInsets.zero,
                      buildDefaultDragHandles: false,
                      physics: const ClampingScrollPhysics(),
                      itemCount: _levels.length + 1,
                      onReorder: _reorderEffort,
                      itemBuilder: (context, index) {
                        if (index == _levels.length) {
                          return Padding(
                            key: const ValueKey('mbot.model.effort.addItem'),
                            padding: const EdgeInsets.only(right: 8),
                            child: Center(child: _addEffortChip(context, t)),
                          );
                        }
                        final level = _levels[index];
                        return Padding(
                          key: ValueKey('mbot.model.effort.item.$level'),
                          padding: const EdgeInsets.only(right: 8),
                          child: ReorderableDelayedDragStartListener(
                            index: index,
                            child: Center(
                              child: _effortChip(context, level, t),
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                  const SizedBox(height: 14),
                  TextField(
                      key: const Key('mbot.model.effort'),
                      controller: _effort,
                      focusNode: _effortFocus,
                      onSubmitted: _addEffort,
                      decoration: InputDecoration(
                          labelText: t('effortInput'),
                          suffixIcon: IconButton(
                              key: const Key('mbot.model.effort.add'),
                              tooltip: t('addModel'),
                              onPressed: () => _addEffort(_effort.text),
                              icon: const Icon(Icons.add)))),
                  const Divider(height: 44),
                  Row(children: [
                    Icon(Icons.attach_file_rounded,
                        size: 21, color: colors.primary),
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
                          height: 1.5, color: colors.onSurfaceVariant)),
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
                ]),
          )),
    );
  }
}
