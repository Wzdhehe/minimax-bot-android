// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'mobile_bridge.dart';

typedef _Key = (String, String, String?);
typedef ComposerScope = (String?, String, String, bool);
typedef ComposerRow = Map<String, dynamic>;
typedef ComposerRead = Future<ComposerRow> Function();

const reselectMessage = '技能或插件不可用、重名或已变更，请移除标签后重新选择';

class _Item {
  _Item(this.key, this.revision, this.label, this.description, this.source);
  final _Key key;
  final String revision, label, description, source;
  late final search = [label, key.$2, key.$3 ?? '', description, source].join(' ').toLowerCase();
  ComposerRow wire() => {'kind': key.$1, 'id': key.$2, 'revision': revision, if (key.$3 != null) 'name': key.$3};
}

class ComposerSelection {
  ComposerSelection._(this.scope, this._items);
  final ComposerScope scope;
  final List<_Item> _items;
  List<ComposerRow> wire() => _items.map((e) => e.wire()).toList();
}

// The Android status operation is local. Never put the account or epoch on the wire.
Future<ComposerScope> _scope(String? session) async {
  if (defaultTargetPlatform != TargetPlatform.android) return (session, '', '', false);
  final state = await accountCall('status') as Map;
  final epoch = state['epoch'] as String;
  if (epoch.isEmpty) throw const FormatException();
  return (session, epoch, state['active'] as String? ?? '', state['authenticated'] == true);
}

class _Catalog {
  _Catalog(this.scope, this.items, this.conflicts);
  final ComposerScope scope;
  final Map<_Key, _Item> items;
  final Set<_Key> conflicts;

  static Future<_Catalog> read(String? session, ComposerRead request) async {
    final before = await _scope(session);
    final rows = (await request())['items'] as List;
    if (before != await _scope(session) || rows.length > 10000) throw const FormatException();
    final items = <_Key, _Item>{};
    final conflicts = <_Key>{};
    String field(Object? v, int max) {
      if (v is! String || v.length > max || v.trim().isEmpty || v.contains(RegExp(r'[\x00-\x1f\x7f]'))) {
        throw const FormatException();
      }
      return v;
    }

    for (final row in rows.whereType<Map>()) {
      final kind = row['kind'];
      if (kind != 'skill' && kind != 'plugin') continue;
      final key = (kind as String, field(row['id'], 256), kind == 'skill' ? field(row['name'], 256) : null);
      if (items.containsKey(key) || conflicts.contains(key)) {
        items.remove(key);
        conflicts.add(key);
        continue;
      }
      final revision = field(row['revision'], 512);
      final label = row['label'] as String?;
      items[key] = _Item(
        key,
        revision,
        label == null || label.isEmpty ? key.$3 ?? key.$2 : label,
        row['description'] as String? ?? '',
        row['source'] as String? ?? key.$2,
      );
    }
    return _Catalog(before, items, conflicts);
  }
}

typedef SlashToken = ({int start, int end, String query});
SlashToken? slashToken(TextEditingValue value) {
  final cursor = value.selection;
  if (!cursor.isValid ||
      !cursor.isCollapsed ||
      cursor.end > value.text.length ||
      (value.composing.isValid && !value.composing.isCollapsed)) {
    return null;
  }
  final end = cursor.end;
  if (end < value.text.length && !RegExp(r'\s').hasMatch(value.text[end])) return null;
  final left = value.text.substring(math.max(0, end - 82), end);
  final match = RegExp(r'(?:^|\s)/([^\s/\\:]{0,80})$').firstMatch(left);
  if (match == null) return null;
  final query = match[1]!;
  final start = end - query.length - 1;
  if (start > 0 && !RegExp(r'\s').hasMatch(value.text[start - 1])) return null;
  return (start: start, end: end, query: query);
}

class ComposerPicker extends StatefulWidget {
  const ComposerPicker({
    super.key,
    required this.draft,
    required this.child,
    required this.read,
    required this.session,
  });
  final TextEditingController draft;
  final Widget child;
  final ComposerRead read;
  final String? session;
  @override
  State<ComposerPicker> createState() => ComposerPickerState();
}

class ComposerPickerState extends State<ComposerPicker> {
  ComposerSelection? selection;
  final portal = OverlayPortalController();
  SlashToken? token;
  int? dismissed;
  int generation = 0;
  bool listening = false;
  bool get current => mounted && ModalRoute.isCurrentOf(context) == true;

  void notice(String text) {
    if (!current) return;
    ScaffoldMessenger.of(context)
      ..removeCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<bool> validate(ComposerSelection value) async {
    final id = generation;
    try {
      final catalog = await _Catalog.read(widget.session, widget.read).timeout(const Duration(seconds: 8));
      if (!current || id != generation) return false;
      if (value.scope == catalog.scope && value._items.every((e) => catalog.items[e.key]?.revision == e.revision)) {
        return true;
      }
      notice(reselectMessage);
    } catch (_) {
      if (mounted && id == generation) notice('无法核验技能或插件，请重试或移除标签');
    }
    return false;
  }

  void restore(ComposerSelection? value) {
    if (value != null && value.scope.$1 == widget.session && selection == null) setState(() => selection = value);
  }

  void clear() {
    close();
    setState(() => selection = null);
  }

  void close() {
    generation++;
    dismissed = token?.start ?? dismissed;
    if (portal.isShowing) portal.hide();
    if (token != null) setState(() => token = null);
  }

  void _focus(bool focused) {
    if (!mounted || focused == listening) return;
    listening = focused;
    if (focused) {
      widget.draft.addListener(_edit);
    } else {
      widget.draft.removeListener(_edit);
      if (token != null) close();
    }
  }

  @override
  void dispose() {
    if (listening) widget.draft.removeListener(_edit);
    super.dispose();
  }

  @override
  void didUpdateWidget(ComposerPicker oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (listening && oldWidget.draft != widget.draft) {
      oldWidget.draft.removeListener(_edit);
      widget.draft.addListener(_edit);
    }
    if (widget.session != oldWidget.session || oldWidget.draft != widget.draft) {
      generation++;
      selection = null;
      dismissed = null;
      token = null;
      // OverlayPortal forbids hide() during build. Drop the token and
      // invalidate callbacks now, then detach the old overlay after layout.
      if (portal.isShowing) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && token == null && portal.isShowing) portal.hide();
        });
      }
    }
  }

  void _edit() {
    final next = slashToken(widget.draft.value);
    if (next == null) {
      if (token != null) close();
      dismissed = null;
      return;
    }
    if (next.start == dismissed || next == token || !current) return;
    if (token?.start != next.start) generation++;
    setState(() => token = next);
    if (!portal.isShowing) portal.show();
  }

  void _choose((ComposerScope, _Item) choice, SlashToken? fragment) {
    final previous = selection;
    final (scope, item) = choice;
    if (!current || scope.$1 != widget.session) return;
    final existing = previous?._items ?? [];
    if (previous != null &&
        (scope != previous.scope || existing.any((e) => e.key == item.key && e.revision != item.revision))) {
      notice(reselectMessage);
      return;
    }
    if (!existing.any((e) => e.key == item.key)) {
      if (existing.length >= 8) {
        notice('每条消息最多选择 8 项');
        return;
      }
      setState(() => selection = ComposerSelection._(scope, [...existing, item]));
    }
    if (fragment != null) {
      final old = widget.draft.value;
      widget.draft.value = TextEditingValue(
        text: old.text.replaceRange(fragment.start, fragment.end, ''),
        selection: TextSelection.collapsed(offset: fragment.start),
      );
    }
  }

  Future<void> open(String kind) async {
    close();
    final id = generation;
    final choice = await showModalBottomSheet<(ComposerScope, _Item)>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SafeArea(
          child: FractionallySizedBox(
            heightFactor: 0.82,
            child: _List(
              session: widget.session,
              read: widget.read,
              kind: kind,
              cancel: () => Navigator.pop(context),
              pick: (value) => Navigator.pop(context, value),
            ),
          ),
        ),
      ),
    );
    if (mounted && id == generation && choice != null) _choose(choice, null);
  }

  @override
  Widget build(BuildContext context) {
    final picked = selection;
    return PopScope(
      canPop: token == null,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && token != null) close();
      },
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (picked != null)
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final item in picked._items)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: InputChip(
                        deleteIcon: const Icon(Icons.cancel),
                        avatar: Icon(item.key.$1 == 'skill' ? Icons.bolt_outlined : Icons.extension_outlined, size: 16),
                        label: ConstrainedBox(
                          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .48),
                          child: Text('${item.label} · ${item.key.$2}', maxLines: 1, overflow: TextOverflow.ellipsis),
                        ),
                        onDeleted: () {
                          final rest = picked._items.where((e) => e != item).toList();
                          setState(() => selection = rest.isEmpty ? null : ComposerSelection._(picked.scope, rest));
                        },
                      ),
                    ),
                ],
              ),
            ),
          OverlayPortal.overlayChildLayoutBuilder(
            controller: portal,
            overlayChildBuilder: (context, info) {
              final fragment = token;
              if (fragment == null) return const SizedBox.shrink();
              final origin = MatrixUtils.transformPoint(info.childPaintTransform, Offset.zero);
              final height = (origin.dy - MediaQuery.paddingOf(context).top - 6).clamp(0.0, 288.0);
              if (height < 64) return const SizedBox.shrink();
              return Padding(
                padding: EdgeInsets.only(
                  left: math.max(0, origin.dx),
                  bottom: math.max(0, info.overlaySize.height - origin.dy),
                ),
                child: Align(
                  alignment: Alignment.bottomLeft,
                  child: SizedBox(
                    width: info.childSize.width,
                    height: height,
                    child: TextFieldTapRegion(
                      child: Material(
                        elevation: 6,
                        borderRadius: BorderRadius.circular(16),
                        clipBehavior: Clip.antiAlias,
                        child: _List(
                          key: ValueKey(generation),
                          session: widget.session,
                          read: widget.read,
                          kind: 'skill',
                          query: fragment.query,
                          cancel: close,
                          pick: (choice) {
                            if (fragment != slashToken(widget.draft.value)) return;
                            close();
                            _choose(choice, fragment);
                          },
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
            child: Focus(canRequestFocus: false, onFocusChange: _focus, child: widget.child),
          ),
        ],
      ),
    );
  }
}

class _List extends StatefulWidget {
  const _List({
    super.key,
    required this.session,
    required this.read,
    required this.kind,
    required this.cancel,
    required this.pick,
    this.query,
  });
  final String? session, query;
  final String kind;
  final ComposerRead read;
  final VoidCallback cancel;
  final ValueChanged<(ComposerScope, _Item)> pick;
  @override
  State<_List> createState() => _ListState();
}

class _ListState extends State<_List> {
  late Future<_Catalog> result;
  String filter = '';
  Future<_Catalog> load() => _Catalog.read(widget.session, widget.read).timeout(const Duration(seconds: 8));
  @override
  void initState() {
    super.initState();
    result = load();
  }

  @override
  Widget build(BuildContext context) {
    final q = (widget.query ?? filter).trim().toLowerCase();
    return Column(
      children: [
        Row(
          children: [
            Expanded(
              child: widget.query == null
                  ? TextField(
                      key: const Key('composer.search'),
                      onChanged: (s) => setState(() => filter = s),
                      decoration: InputDecoration(
                        prefixIcon: const Icon(Icons.search),
                        hintText: widget.kind == 'skill' ? '搜索技能' : '搜索插件',
                        border: InputBorder.none,
                      ),
                    )
                  : const Padding(padding: EdgeInsets.only(left: 16), child: Text('技能', maxLines: 1)),
            ),
            IconButton(onPressed: widget.cancel, tooltip: '关闭选择', icon: const Icon(Icons.close)),
          ],
        ),
        Expanded(
          child: FutureBuilder<_Catalog>(
            future: result,
            builder: (context, s) {
              if (s.hasError) {
                return ListView(
                  children: [
                    TextButton(
                      onPressed: () => setState(() {
                        result = load();
                      }),
                      child: const Text('目录不可用，点击重试'),
                    ),
                  ],
                );
              }
              final catalog = s.data;
              if (catalog == null) return const Center(child: Text('正在读取目录…'));
              final items = catalog.items.values.where((e) => e.key.$1 == widget.kind && e.search.contains(q)).toList();
              final conflict = catalog.conflicts.any((key) => key.$1 == widget.kind);
              return ListView.builder(
                key: ValueKey(q),
                primary: false,
                itemCount: items.length + (conflict || items.isEmpty ? 1 : 0),
                itemBuilder: (context, i) {
                  if (i == items.length) {
                    return Padding(
                      padding: const EdgeInsets.all(16),
                      child: Text(conflict ? '目录有重名冲突，请检查来源后重新选择' : '没有匹配项，请检查启用状态与会话权限'),
                    );
                  }
                  final e = items[i];
                  return ListTile(
                    title: Text(e.label),
                    subtitle: Text(
                      [
                        e.source,
                        if (e.source != e.key.$2) e.key.$2,
                        if (e.key.$3 != null) e.key.$3!,
                        if (e.description.isNotEmpty) e.description,
                      ].join(' · '),
                    ),
                    onTap: () => widget.pick((catalog.scope, e)),
                  );
                },
              );
            },
          ),
        ),
      ],
    );
  }
}
