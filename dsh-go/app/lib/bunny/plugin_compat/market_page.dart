// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';

import 'plugins_page.dart';

abstract interface class PagedMarket {
  Future<PluginInfo> page(String cursor, {bool cached = false});
}

abstract interface class MarketAdmin implements PluginAdmin {
  Future<PluginInfo> catalog();
  Future<PluginInfo> detail(String name);
  Future<void> install(String name, String version);
}

class BunnyMarketPage extends StatefulWidget {
  const BunnyMarketPage({super.key, required this.admin, this.connectors, this.skills, this.importPage});
  final WidgetBuilder? connectors, skills;
  final Widget Function(String)? importPage;

  final MarketAdmin admin;
  @override
  State<BunnyMarketPage> createState() => _Market();
}

class _Market extends State<BunnyMarketPage> {
  PluginInfo? data;
  String keyword = '', tag = '';
  bool busy = false;
  int tab = 0, revision = 0;
  final scroll = ScrollController();
  final search = TextEditingController();
  final seen = <String>{};
  String next = '';
  bool loading = false, offline = false, failed = false;
  Timer? debounce;

  @override
  void initState() {
    super.initState();
    scroll.addListener(nearEnd);
    reload();
  }

  @override
  void dispose() {
    debounce?.cancel();
    search.dispose();
    scroll.dispose();
    super.dispose();
  }

  void nearEnd() {
    if (tab == 0 && !failed && scroll.hasClients && scroll.position.extentAfter < 240 && next.isNotEmpty) load(next);
  }

  Future<void> reload() => load('');
  void merge(PluginInfo page, String cursor, bool cached) {
    final more = page['next'] as String? ?? '';
    if (more.isNotEmpty && (more == cursor || (cursor.isNotEmpty && seen.contains(more)))) {
      throw const FormatException();
    }
    final rows = <String, Map>{};
    final tags = <String, Map>{};
    for (final source in [if (cursor.isNotEmpty && data != null) data!, page]) {
      for (final row in source['plugins'] as List) {
        rows[row['name']] = row;
      }
      for (final t in source['tags'] as List? ?? []) {
        tags[t['key']] = t;
      }
    }
    setState(() {
      if (cursor.isEmpty) {
        seen.clear();
        offline = false;
      }
      seen.add(cursor);
      next = seen.length < 20 ? more : '';
      offline = offline || cached;
      data = {'plugins': rows.values.toList(), 'tags': tags.values.toList()};
    });
  }

  Future<void> load(String cursor) async {
    if (busy || loading || !mounted) return;
    setState(() {
      loading = true;
      failed = false;
    });
    final admin = widget.admin;
    final paged = admin is PagedMarket ? admin as PagedMarket : null;
    try {
      if (paged != null && data == null) {
        try {
          final page = await paged.page(cursor, cached: true);
          if (mounted) merge(page, cursor, true);
        } catch (_) {}
      }
      if (!mounted) return;
      final page = paged == null ? await admin.catalog() : await paged.page(cursor);
      if (mounted) merge(page, cursor, false);
    } catch (_) {
      if (!mounted) return;
      if (paged != null && cursor.isNotEmpty) {
        try {
          final saved = await paged.page(cursor, cached: true);
          if (mounted) merge(saved, cursor, true);
          return;
        } catch (_) {}
      }
      if (mounted) {
        setState(() {
          offline = data != null;
          failed = cursor.isNotEmpty || data == null;
        });
      }
    } finally {
      if (mounted) {
        setState(() => loading = false);
        if (!failed && (keyword.isNotEmpty || tag.isNotEmpty)) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) nearEnd();
          });
        }
      }
    }
  }

  void filter(String value) {
    debounce?.cancel();
    debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted) return;
      setState(() => keyword = value.trim().toLowerCase());
      if (keyword.isNotEmpty && next.isNotEmpty) load(next);
    });
  }

  Future<void> inspect(String name) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final d = await widget.admin.detail(name);
      if (!mounted) return;
      final action = d['action'];
      setState(() => busy = false);
      final confirmed = await showModalBottomSheet<bool>(
        context: context,
        showDragHandle: true,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (ctx) => SingleChildScrollView(
          padding: const EdgeInsets.all(22),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(d['title'], style: Theme.of(context).textTheme.headlineSmall),
              Text("${d['author'] ?? ''} · ${d['version'] ?? ''}"),
              const Divider(),
              Text(d['description'] ?? ''),
              if ((d['capabilityLabels'] as List?)?.isNotEmpty == true)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 10),
                  child: Text("声明能力 · ${(d['capabilityLabels'] as List).join(' / ')}"),
                ),
              if (d['compatibility'] is String) Text(d['compatibility']),
              for (final field in ['skills', 'servers'])
                if ((d[field] as List?)?.isNotEmpty == true)
                  ListTile(
                    title: Text(field == 'skills' ? 'Skills' : 'MCP'),
                    subtitle: Text((d[field] as List).join(' · ')),
                  ),
              if (action == 'install' || action == 'update') ...[
                const Text('需要 MiniMax 账号授权。安装或更新后默认停用，桌面专属能力不可用。'),
                FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(action == 'install' ? '安装' : '下载并查看变化')),
              ] else
                Text(
                  action == 'local'
                      ? '同名本地插件，无法覆盖'
                      : action == 'installed'
                      ? '已安装'
                      : d['unavailableReason'] ?? '暂不可用',
                ),
            ],
          ),
        ),
      );
      if (confirmed != true || !mounted) return;
      setState(() => busy = true);
      if (action == 'update' && widget.admin is ReviewedUpdates) {
        final applied = await (widget.admin as ReviewedUpdates).reviewUpdate(
          name, d['version'], false, (plan) => confirmPluginUpdate(context, plan),
        );
        if (!applied) return;
      } else {
        await widget.admin.install(name, d['version']);
      }
      if (mounted) setState(() => tab = 1);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().contains('LOGIN_REQUIRED') ? '请先登录 MiniMax 账号' : '操作未完成，请检查账号权限或插件兼容性')),
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = (data?['plugins'] as List? ?? [])
        .whereType<Map>()
        .where(
          (p) =>
              (tag.isEmpty || (p['tags'] as List).any((t) => t['key'] == tag)) &&
              [p['title'], p['name'], p['description'], p['author']].join(' ').toLowerCase().contains(keyword),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('插件'),
        actions: [
          if (widget.importPage != null)
            PopupMenuButton<String>(
              tooltip: '添加',
              icon: const Icon(Icons.add),
              onSelected: (mode) async {
                final target = await Navigator.push<int>(
                  context,
                  MaterialPageRoute(builder: (_) => widget.importPage!(mode)),
                );
                if (mounted && target != null) {
                  setState(() {
                    tab = target;
                    revision++;
                  });
                }
              },
              itemBuilder: (_) => const [
                PopupMenuItem(enabled: false, child: Text('插件')),
                PopupMenuItem(value: 'plugin', child: Text('从 Git 仓库导入插件')),
                PopupMenuItem(value: 'market', child: Text('管理 Git 插件来源')),
                PopupMenuDivider(),
                PopupMenuItem(enabled: false, child: Text('技能')),
                PopupMenuItem(value: 'skill', child: Text('从 Git 仓库导入技能')),
              ],
            ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            SegmentedButton<int>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment(value: 0, label: Text('发现')),
                ButtonSegment(value: 2, label: Text('Skills')),
                ButtonSegment(value: 3, label: Text('连接器')),
                ButtonSegment(value: 1, label: Text('已安装')),
              ],
              selected: {tab},
              onSelectionChanged: (s) {
                setState(() => tab = s.first);
                if (tab == 0) reload();
              },
            ),
            if (busy || loading) const LinearProgressIndicator(),
            Expanded(
              child: tab == 3
                  ? widget.connectors?.call(context) ?? const Center(child: Text('连接器服务暂不可用'))
                  : tab == 2
                  ? KeyedSubtree(key: ValueKey(revision), child: widget.skills?.call(context) ?? _Skills(widget.admin))
                  : tab == 1
                  ? BunnyPluginsPage(key: ValueKey(revision), admin: widget.admin, openConnectors: widget.connectors == null ? null : () => setState(() => tab = 3))
                  : RefreshIndicator(
                      onRefresh: reload,
                      child: ListView.builder(
                        controller: scroll,
                        physics: const AlwaysScrollableScrollPhysics(),
                        padding: const EdgeInsets.all(16),
                        itemCount: items.length + 1 + (next.isEmpty ? 0 : 1),
                        itemBuilder: (ctx, i) {
                          if (i == 0) {
                            return Column(
                              children: [
                                TextField(
                                  decoration: const InputDecoration(
                                    prefixIcon: Icon(Icons.search),
                                    hintText: '搜索插件、作者或描述',
                                  ),
                                  onChanged: filter,
                                  controller: search,
                                ),
                                SingleChildScrollView(
                                  scrollDirection: Axis.horizontal,
                                  child: Row(
                                    children: [
                                      for (final t in [
                                        {'key': '', 'displayName': '全部'},
                                        ...?data?['tags'] as List?,
                                      ])
                                        Padding(
                                          padding: const EdgeInsets.only(right: 8),
                                          child: ChoiceChip(
                                            label: Text(t['displayName']),
                                            selected: tag == t['key'],
                                            onSelected: (_) => setState(() => tag = t['key']),
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                                if (offline) const Text('正在显示缓存目录，下拉重试'),
                                if (!busy && !loading && items.isEmpty && next.isEmpty)
                                  Text(data == null ? '市场暂不可用，请下拉刷新' : '没有符合条件的插件'),
                              ],
                            );
                          }
                          if (i > items.length) {
                            return TextButton(
                              onPressed: loading ? null : () => load(next),
                              child: Text(failed ? '重试加载' : '加载更多'),
                            );
                          }
                          final p = items[i - 1];
                          final status = Text(switch (p['action']) {
                            'installed' => '已安装',
                            'local' => '本地',
                            'update' => '可更新',
                            'install' => '查看',
                            _ => '不可用',
                          });
                          final compact = MediaQuery.textScalerOf(context).scale(14) > 19 ||
                              MediaQuery.sizeOf(context).width < 360;
                          return Card(
                            margin: const EdgeInsets.only(top: 8),
                            child: ListTile(
                              leading: const Icon(Icons.extension_outlined),
                              title: Text(p['title']),
                              subtitle: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(p['description'] ?? '', maxLines: 2, overflow: TextOverflow.ellipsis),
                                  if (p['compatibility'] is String) Text(p['compatibility']),
                                  if (compact) status,
                                ],
                              ),
                              trailing: compact ? null : status,
                              onTap: busy ? null : () => inspect(p['name']),
                            ),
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

class _Skills extends StatefulWidget {
  const _Skills(this.admin);
  final PluginAdmin admin;
  @override
  State<_Skills> createState() => _SkillsState();
}

class _SkillsState extends State<_Skills> {
  late final entries = widget.admin.list();
  @override
  Widget build(BuildContext context) => FutureBuilder<List<PluginInfo>>(
    future: entries,
    builder: (context, snapshot) {
      if (snapshot.hasError) return const Center(child: Text('无法读取技能'));
      if (!snapshot.hasData) return const Center(child: CircularProgressIndicator());
      final rows = [
        for (final p in snapshot.data!)
          for (final name in p['skills'] as List? ?? [])
            ListTile(
              title: Text(name),
              subtitle: Text(p['title']),
              trailing: Text(p['enabled'] == true ? '已启用' : '已停用'),
            ),
      ];
      return rows.isEmpty ? const Center(child: Text('暂无已安装技能')) : ListView(children: rows);
    },
  );
}

class MarketDrawerEntry extends StatelessWidget {
  const MarketDrawerEntry({super.key, required this.openMarket});
  final VoidCallback openMarket;
  @override
  Widget build(BuildContext context) =>
      ListTile(leading: const Icon(Icons.extension_outlined), title: const Text('插件市场'), onTap: openMarket);
}
