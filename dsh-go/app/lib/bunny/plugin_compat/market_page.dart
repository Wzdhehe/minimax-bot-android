// SPDX-License-Identifier: AGPL-3.0-only
import '../bunny_theme.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import 'plugins_page.dart';

abstract interface class MarketRecheck {
  Future<List<PluginInfo>> recheck(List<Map> rows);
}

abstract interface class PagedMarket {
  Future<PluginInfo> page(String cursor, {bool cached = false});
}

abstract interface class MarketAdmin implements PluginAdmin {
  Future<PluginInfo> catalog();
  Future<PluginInfo> detail(String name);
  Future<void> install(String name, String version);
}

class BunnyMarketPage extends StatefulWidget {
  const BunnyMarketPage({
    super.key,
    required this.admin,
    this.connectors,
    this.skills,
    this.importPage,
    this.servicePage,
    this.accountPage,
    this.localFirst = false,
  });
  final bool localFirst;
  final WidgetBuilder? accountPage;
  final Widget Function(String plugin, String id)? servicePage;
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
  late bool localOnly = widget.localFirst;
  int tab = 0, revision = 0;
  final scroll = ScrollController();
  final search = TextEditingController();
  final byPlugin = <String, Map>{};
  final byTag = <String, Map>{};
  final searchText = Expando<String>();
  (PluginInfo?, String, String)? filterKey;
  List<Map> filtered = const [];
  final seen = <String>{};
  String next = '';
  bool loading = false, offline = false, failed = false;
  Timer? debounce;
  int epoch = 0;
  bool writing = false, dirty = false;

  bool get visible =>
      mounted &&
      tab == 0 &&
      ModalRoute.of(context)?.isCurrent != false &&
      TickerMode.valuesOf(context).enabled &&
      (WidgetsBinding.instance.lifecycleState ?? AppLifecycleState.resumed) == AppLifecycleState.resumed;

  void select(int target, {bool imported = false}) {
    if (!mounted || writing || (target == tab && !imported)) return;
    debounce?.cancel();
    setState(() {
      epoch++;
      if (imported) revision++;
      tab = target;
      busy = loading = false;
      keyword = search.text.trim().toLowerCase();
      dirty |= imported;
    });
    if (tab == 0) {
      if (data == null || localOnly) {
        reload();
      } else if (dirty) {
        sync();
      } else if (keyword.isNotEmpty || tag.isNotEmpty) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) nearEnd();
        });
      }
    }
  }

  // Re-project the saved catalogue through the host's version checks. Never
  // infer local ownership or upgrade eligibility from version strings.
  Future<void> sync() async {
    final id = epoch;
    final admin = widget.admin;
    if (admin is! PagedMarket) {
      await reload();
      return;
    }
    setState(() => loading = true);
    try {
      final pages = <Map>[];
      if (admin is MarketRecheck) {
        pages.addAll(await (admin as MarketRecheck).recheck(byPlugin.values.toList()));
        if (!mounted || epoch != id || !visible) return;
      } else {
        for (final cursor in seen.toList()) {
          final saved = await (admin as PagedMarket).page(cursor, cached: true);
          if (!mounted || epoch != id || !visible) return;
          pages.addAll((saved['plugins'] as List).cast<Map>());
        }
      }
      final rows = await withState(pages);
      if (!mounted || epoch != id) return;
      final byName = {for (final p in rows) p['name']: p};
      final updated = [for (final p in data!['plugins']) byName[p['name']] ?? (throw const FormatException())];
      setState(() {
        for (final item in updated) {
          byPlugin[item['name']] = item;
        }
        data = {...data!, 'plugins': updated};
        dirty = false;
      });
    } catch (_) {
      // Keep descriptions available offline but hide stale actions.
    } finally {
      if (mounted && epoch == id) setState(() => loading = false);
    }
  }

  Future<List<Map>> withState(List<Map> rows) async {
    if (!rows.any((p) => const ['installed', 'update', 'local'].contains(p['action']))) return rows;
    try {
      final installed = {for (final item in await widget.admin.list()) item['name']: item};
      return [
        for (final p in rows)
          {
            ...p,
            if (installed[p['name']] case final item?) ...{
              'enabled': item['enabled'],
              if (p['action'] == 'installed') 'compatibility': item['compatibility'] ?? p['compatibility'],
            },
          },
      ];
    } catch (_) {
      return rows;
    }
  }

  Future<void> accept(PluginInfo page, String cursor, bool cached, int id) async {
    if (!mounted || id != epoch || !visible) return;
    final rows = await withState((page['plugins'] as List).cast<Map>());
    if (mounted && id == epoch && visible) merge({...page, 'plugins': rows}, cursor, cached);
  }

  @override
  void initState() {
    super.initState();
    scroll.addListener(nearEnd);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && visible) load('', cacheOnly: localOnly);
    });
  }

  @override
  void dispose() {
    debounce?.cancel();
    search.dispose();
    scroll.dispose();
    super.dispose();
  }

  void nearEnd() {
    if (!localOnly &&
        visible &&
        !dirty &&
        !failed &&
        scroll.hasClients &&
        scroll.position.extentAfter < 240 &&
        next.isNotEmpty) {
      load(next);
    }
  }

  Future<void> reload() => load('');
  void merge(PluginInfo page, String cursor, bool cached) {
    final more = page['next'] as String? ?? '';
    if (more.isNotEmpty && (more == cursor || (cursor.isNotEmpty && seen.contains(more)))) {
      throw const FormatException();
    }
    final rows = <String, Map>{for (final p in page['plugins']) p['name']: p};
    final tags = <String, Map>{for (final t in page['tags'] ?? []) t['key']: t};
    setState(() {
      if (cursor.isEmpty) {
        byPlugin.clear();
        byTag.clear();
        seen.clear();
        dirty = false;
        offline = false;
      }
      seen.add(cursor);
      next = seen.length < 20 ? more : '';
      offline = offline || cached;
      byPlugin.addAll(rows);
      byTag.addAll(tags);
      data = {'plugins': byPlugin.values.toList(), 'tags': byTag.values.toList()};
    });
  }

  Future<void> load(String cursor, {bool cacheOnly = false}) async {
    if (busy || writing || loading || !visible) return;
    if (!cacheOnly) localOnly = false;
    final id = epoch;
    setState(() {
      loading = true;
      failed = false;
    });
    final admin = widget.admin;
    final paged = admin is PagedMarket ? admin as PagedMarket : null;
    try {
      if (paged != null && data == null && (cacheOnly || !widget.localFirst)) {
        try {
          final page = await paged.page(cursor, cached: true);
          await accept(page, cursor, true, id);
        } catch (_) {}
      }
      if (!mounted || id != epoch || !visible) return;
      if (cacheOnly) return;
      final page = paged == null ? await admin.catalog() : await paged.page(cursor);
      await accept(page, cursor, false, id);
    } catch (_) {
      if (!mounted || id != epoch || !visible) return;
      if (paged != null && cursor.isNotEmpty) {
        try {
          final saved = await paged.page(cursor, cached: true);
          await accept(saved, cursor, true, id);
          return;
        } catch (_) {}
      }
      if (mounted && id == epoch) {
        setState(() {
          offline = data != null;
          failed = cursor.isNotEmpty || data == null;
        });
      }
    } finally {
      if (mounted && id == epoch) {
        setState(() => loading = false);
        if (!failed && (keyword.isNotEmpty || tag.isNotEmpty)) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted && id == epoch) nearEnd();
          });
        }
      }
    }
  }

  void filter(String value) {
    debounce?.cancel();
    final id = epoch;
    debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted || id != epoch || !visible) return;
      setState(() => keyword = value.trim().toLowerCase());
      if (!localOnly && !dirty && keyword.isNotEmpty && next.isNotEmpty) load(next);
    });
  }

  Future<void> inspect(String name) async {
    if (busy || writing || !visible) return;
    final id = epoch;
    debounce?.cancel();
    setState(() => busy = true);
    try {
      final d = await widget.admin.detail(name);
      if (!mounted || id != epoch || !visible) return;
      final action = d['action'];
      setState(() {
        busy = false;
        writing = true;
      });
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
              if (action == 'installed')
                TextButton.icon(
                  onPressed: () => Navigator.pop(ctx, false),
                  icon: const Icon(Icons.settings_outlined),
                  label: const Text('管理已安装插件'),
                )
              else if (d['compatibility'] is String)
                Text(d['compatibility']),
              for (final field in ['skills', 'servers'])
                if ((d[field] as List?)?.isNotEmpty == true)
                  ListTile(
                    title: Text(field == 'skills' ? 'Skills' : 'MCP'),
                    subtitle: Text((d[field] as List).join(' · ')),
                  ),
              if (action == 'install' || action == 'update') ...[
                const Text('需要 MiniMax 账号授权。安装或更新后默认停用，桌面专属能力不可用。'),
                if (d['needsLogin'] == true && widget.accountPage != null)
                  TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('前往账号登录')),
                FilledButton(
                  onPressed: d['needsLogin'] == true ? null : () => Navigator.pop(ctx, true),
                  child: Text(action == 'install' ? '安装' : '下载并查看变化'),
                ),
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
      if (confirmed == false &&
          mounted &&
          id == epoch &&
          visible &&
          action != 'installed' &&
          d['needsLogin'] == true &&
          widget.accountPage != null) {
        await Navigator.push<void>(context, BunnySlideRoute<void>.settings(builder: widget.accountPage!));
        if (mounted && id == epoch && visible) await sync();
        return;
      }
      if (confirmed == false && mounted && id == epoch && visible && action == 'installed') {
        writing = false;
        select(1);
        return;
      }
      if (confirmed != true || !mounted || id != epoch || !visible) return;

      setState(() => busy = true);
      if (action == 'update' && widget.admin is ReviewedUpdates) {
        final applied = await (widget.admin as ReviewedUpdates).reviewUpdate(name, d['version'], false, (plan) async {
          if (!mounted || id != epoch || !visible) return false;
          setState(() => busy = false);
          final result = await confirmPluginUpdate(context, plan);
          if (!mounted || id != epoch || !visible) return false;
          if (result) setState(() => busy = true);
          return result;
        });
        if (!applied) return;
      } else {
        await widget.admin.install(name, d['version']);
      }
      if (mounted && id == epoch) {
        writing = false;
        select(1, imported: true);
      }
    } catch (e) {
      if (mounted && id == epoch && visible) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().contains('LOGIN_REQUIRED') ? '请先登录 MiniMax 账号' : '操作未完成，请检查账号权限或插件兼容性')),
        );
      }
    } finally {
      if (mounted && id == epoch) {
        setState(() {
          busy = false;
          writing = false;
        });
      }
    }
  }

  (int, bool)? _tabKey;
  Widget? _tabs;
  Widget tabs() {
    final key = (tab, writing);
    if (_tabKey != key) {
      _tabKey = key;
      _tabs = SegmentedButton<int>(
        showSelectedIcon: false,
        segments: const [
          ButtonSegment(value: 0, label: Text('发现')),
          ButtonSegment(value: 2, label: Text('Skills')),
          ButtonSegment(value: 3, label: Text('连接器')),
          ButtonSegment(value: 1, label: Text('已安装')),
        ],
        selected: {tab},
        onSelectionChanged: writing ? null : (s) => select(s.first),
      );
    }
    return _tabs!;
  }

  @override
  Widget build(BuildContext context) {
    final key = (data, keyword, tag);
    if (tab == 0 && key != filterKey) {
      final all = (data?['plugins'] as List? ?? const []).cast<Map>();
      filtered = keyword.isEmpty && tag.isEmpty
          ? all
          : all
                .where(
                  (p) =>
                      (tag.isEmpty || (p['tags'] as List).any((t) => t['key'] == tag)) &&
                      (keyword.isEmpty ||
                          (searchText[p] ??= [
                            p['title'],
                            p['name'],
                            p['description'],
                            p['author'],
                          ].join(' ').toLowerCase()).contains(keyword)),
                )
                .toList();
      filterKey = key;
    }
    final items = filtered;
    return Scaffold(
      appBar: AppBar(
        title: const Text('插件'),
        actions: [
          if (widget.importPage != null)
            PopupMenuButton<String>(
              enabled: !writing && !busy,
              tooltip: '添加',
              icon: const Icon(Icons.add),
              onSelected: (mode) async {
                debounce?.cancel();
                final target = await Navigator.push<int>(
                  context,
                  MaterialPageRoute(builder: (_) => widget.importPage!(mode)),
                );
                if (mounted && target != null) {
                  select(target, imported: true);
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
            tabs(),
            if ((busy || loading) && ModalRoute.isCurrentOf(context) != false) const LinearProgressIndicator(),

            Expanded(
              child: NotificationListener<PluginWrite>(
                onNotification: (event) {
                  setState(() {
                    writing = event.pending;
                    dirty |= event.pending;
                  });
                  return true;
                },
                child: tab == 3
                    ? widget.connectors?.call(context) ?? const Center(child: Text('连接器服务暂不可用'))
                    : tab == 2
                    ? KeyedSubtree(
                        key: ValueKey(revision),
                        child: widget.skills?.call(context) ?? _Skills(widget.admin),
                      )
                    : tab == 1
                    ? BunnyPluginsPage(
                        key: ValueKey(revision),
                        admin: widget.admin,
                        embedded: true,
                        servicePage: widget.servicePage,
                        openConnectors: widget.connectors == null ? null : () => select(3),
                      )
                    : RefreshIndicator(
                        onRefresh: reload,
                        child: ListView.builder(
                          key: const PageStorageKey('plugins.discover'),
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
                                              onSelected: (_) {
                                                setState(() => tag = t['key']);
                                                if (tag.isNotEmpty) {
                                                  WidgetsBinding.instance.addPostFrameCallback((_) {
                                                    if (mounted) nearEnd();
                                                  });
                                                }
                                              },
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                  if (!loading && (offline || dirty || data == null))
                                    TextButton(onPressed: reload, child: Text(localOnly ? '联网加载插件目录' : '重试')),
                                  if (dirty && !loading) const Text('安装状态待刷新，请重试'),
                                  if (offline) Text(localOnly ? '当前显示本机缓存' : '正在显示缓存目录，下拉重试'),
                                  if (!localOnly && !busy && !loading && items.isEmpty && next.isEmpty)
                                    Text(data == null ? '市场暂不可用，请下拉刷新' : '没有符合条件的插件'),
                                ],
                              );
                            }
                            if (i > items.length) {
                              return TextButton(
                                onPressed: loading || dirty ? null : () => load(next),
                                child: Text(failed ? '重试加载' : '加载更多'),
                              );
                            }
                            final p = items[i - 1];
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
                                onTap: busy ? null : () => inspect(p['name']),
                              ),
                            );
                          },
                        ),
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
          for (final name in p['skills'] as List? ?? []) (name, p),
      ];
      return rows.isEmpty
          ? const Center(child: Text('暂无已安装技能'))
          : ListView.builder(
              itemCount: rows.length,
              itemBuilder: (_, index) {
                final (name, p) = rows[index];
                return ListTile(
                  title: Text(name),
                  subtitle: Text(p['title']),
                  trailing: Text(p['enabled'] == true ? '已启用' : '已停用'),
                );
              },
            );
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
