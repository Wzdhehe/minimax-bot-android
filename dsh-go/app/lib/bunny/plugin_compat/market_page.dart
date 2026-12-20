// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import 'plugins_page.dart';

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
  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      data = await widget.admin.catalog();
    } catch (_) {
      data = null;
    } finally {
      if (mounted) setState(() => busy = false);
    }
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
              if (d['capabilityLabels'] != null) const Text('移动版仅加载 Skills 文本。外部工具、应用和命令不可用。'),
              for (final field in ['skills', 'servers'])
                if ((d[field] as List?)?.isNotEmpty == true)
                  ListTile(
                    title: Text(field == 'skills' ? 'Skills' : 'MCP'),
                    subtitle: Text((d[field] as List).join(' · ')),
                  ),
              if (action == 'install' || action == 'update') ...[
                const Text('需要 MiniMax 账号授权。安装或更新后默认停用，桌面专属能力不可用。'),
                FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(action == 'install' ? '安装' : '更新')),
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
      await widget.admin.install(name, d['version']);
      if (mounted) setState(() => tab = 1);
    } catch (e) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().contains('LOGIN_REQUIRED') ? '请先登录 MiniMax 账号' : '操作未完成，请检查账号权限或插件兼容性')),
        );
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
                if (mounted && target != null)
                  setState(() {
                    tab = target;
                    revision++;
                  });
              },
              itemBuilder: (_) => const [
                PopupMenuItem(enabled: false, child: Text('插件')),
                PopupMenuItem(value: 'plugin', child: Text('从 Git 仓库导入插件')),
                PopupMenuItem(value: 'market', child: Text('添加插件市场')),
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
            if (busy) const LinearProgressIndicator(),
            Expanded(
              child: tab == 3
                  ? widget.connectors?.call(context) ?? const Center(child: Text('连接器服务暂不可用'))
                  : tab == 2
                  ? KeyedSubtree(key: ValueKey(revision), child: widget.skills?.call(context) ?? _Skills(widget.admin))
                  : tab == 1
                  ? BunnyPluginsPage(key: ValueKey(revision), admin: widget.admin)
                  : RefreshIndicator(
                      onRefresh: reload,
                      child: ListView.builder(
                        physics: const AlwaysScrollableScrollPhysics(),
                        padding: const EdgeInsets.all(16),
                        itemCount: items.length + 1,
                        itemBuilder: (ctx, i) {
                          if (i == 0)
                            return Column(
                              children: [
                                TextField(
                                  decoration: const InputDecoration(
                                    prefixIcon: Icon(Icons.search),
                                    hintText: '搜索插件、作者或描述',
                                  ),
                                  onChanged: (s) => setState(() => keyword = s.trim().toLowerCase()),
                                  controller: null,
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
                                if (!busy && items.isEmpty) Text(data == null ? '市场暂不可用，请下拉刷新' : '没有符合条件的插件'),
                              ],
                            );
                          final p = items[i - 1];
                          return Card(
                            child: ListTile(
                              leading: const Icon(Icons.extension_outlined),
                              title: Text(p['title']),
                              subtitle: Text(p['description'] ?? '', maxLines: 2, overflow: TextOverflow.ellipsis),
                              trailing: Text(switch (p['action']) {
                                'installed' => '已安装',
                                'local' => '本地',
                                'update' => '可更新',
                                'install' => '查看',
                                _ => '不可用',
                              }),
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
