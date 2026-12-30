// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Page-local render projection for the currently loaded market rows.
///
/// The cache is keyed by the identity of the loaded plugin list plus the
/// active keyword/tag. Replacing the data (refresh, sync, install/version
/// changes) allocates a new list and immediately invalidates both the rows and
/// any derived lowercase search strings. It is never persisted or polled.
class MarketProjection {
  Object? _sourceKey;
  List<Map>? _source;
  List<String>? _search;
  String? _keyword;
  String? _tag;
  List<Map> _items = const <Map>[];

  List<Map> itemsFor(Object? plugins, String keyword, String tag) {
    final sourceKey = plugins is List ? plugins : const <Object?>[];
    if (!identical(sourceKey, _sourceKey)) {
      _sourceKey = sourceKey;
      _source = sourceKey is List<Map>
          ? sourceKey
          : <Map>[for (final p in sourceKey) if (p is Map) p];
      _search = null;
      _keyword = null;
      _tag = null;
      _items = const <Map>[];
    }
    final source = _source!;
    if (_keyword == keyword && _tag == tag) return _items;
    if (keyword.isEmpty && tag.isEmpty) {
      _keyword = keyword;
      _tag = tag;
      return _items = source;
    }
    _keyword = keyword;
    _tag = tag;
    if (keyword.isEmpty) {
      return _items = [
        for (final p in source)
          if (tag.isEmpty || (p['tags'] as List).any((t) => t['key'] == tag)) p,
      ];
    }
    final existing = _search;
    final bool rebuild;
    final List<String> cache;
    if (existing == null || existing.length != source.length) {
      rebuild = true;
      cache = _search = List<String>.filled(source.length, '');
    } else {
      rebuild = false;
      cache = existing;
    }
    final items = <Map>[];
    for (var i = 0; i < source.length; i++) {
      final p = source[i];
      final text = rebuild
          ? [p['title'], p['name'], p['description'], p['author']].join(' ').toLowerCase()
          : cache[i];
      if (rebuild) cache[i] = text;
      if (tag.isNotEmpty && !(p['tags'] as List).any((t) => t['key'] == tag)) continue;
      if (text.contains(keyword)) items.add(p);
    }
    return _items = items;
  }
}

/// Lazy list for the plugin discovery tab. Only visible cards (plus the
/// viewport cache extent) are built by [ListView.builder].
class MarketPluginList extends StatelessWidget {
  const MarketPluginList({
    super.key,
    required this.controller,
    required this.items,
    required this.dirty,
    required this.busy,
    required this.onInspect,
    this.header,
    this.footer,
  });

  final ScrollController controller;
  final List<Map> items;
  final bool dirty;
  final bool busy;
  final void Function(String) onInspect;
  final Widget? header;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final headerCount = header == null ? 0 : 1;
    final footerCount = footer == null ? 0 : 1;
    return ListView.builder(
      key: const PageStorageKey('plugins.discover'),
      controller: controller,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(16),
      itemCount: items.length + headerCount + footerCount,
      itemBuilder: (context, i) {
        if (headerCount == 1 && i == 0) return header!;
        final index = i - headerCount;
        if (index >= items.length) return footer!;
        final p = items[index];
        final status = Text(
          dirty
              ? '待刷新'
              : switch (p['action']) {
                  'installed' => switch (p['enabled']) {
                    true => '已安装 · 已启用',
                    false => '已安装 · 已停用',
                    _ => '已安装',
                  },
                  'local' => '本地',
                  'update' => '可更新',
                  'install' => '查看',
                  _ => '不可用',
                },
        );
        final compact =
            MediaQuery.textScalerOf(context).scale(14) > 19 ||
            MediaQuery.sizeOf(context).width < 360;
        return Card(
          margin: const EdgeInsets.only(top: 8),
          child: ListTile(
            leading: const Icon(Icons.extension_outlined),
            title: Text(p['title']),
            subtitle: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(p['description'] ?? ''),
                if ((p['capabilityLabels'] as List?)?.isNotEmpty == true)
                  Text("声明能力 · ${(p['capabilityLabels'] as List).join(' / ')}"),
                if (!dirty && p['compatibility'] is String) Text(p['compatibility']),
                if (compact) status,
              ],
            ),
            trailing: compact ? null : status,
            onTap: busy ? null : () => onInspect(p['name']),
          ),
        );
      },
    );
  }
}
