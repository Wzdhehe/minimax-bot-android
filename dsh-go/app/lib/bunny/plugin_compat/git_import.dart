// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'mobile_bridge.dart';

import 'git_source.dart';
export 'git_source.dart';

class GitImportPage extends StatefulWidget {
  const GitImportPage({super.key, required this.admin, required this.mode, this.fetch});
  final MobileAdmin admin;
  final String mode;
  final Future<RepoSnapshot> Function(GitSource)? fetch;
  @override
  State<GitImportPage> createState() => _GitImportState();
}

class _GitImportState extends State<GitImportPage> {
  static const key = 'bunny.publicPluginRepos.v1';
  final url = TextEditingController();
  bool busy = false;
  String? error;
  List<String> paths = [], sources = [];
  Map<String, dynamic>? spec;
  String commit = '';
  Map targets = const {};
  bool get skill => widget.mode == 'skill';
  bool get market => widget.mode == 'market';
  @override
  void initState() {
    super.initState();
    if (market)
      run(() async {
        sources = (await SharedPreferences.getInstance()).getStringList(key) ?? [];
      });
  }

  @override
  void dispose() {
    url.dispose();
    super.dispose();
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      error = switch (e) {
        FormatException() => '请粘贴公开 GitHub 或 GitLab 仓库或 tree 子目录链接',
        StateError(message: 'SOURCE_LIMIT') => '最多保存 32 个 Git 来源，请先移除旧来源',
        StateError(message: 'LIMIT') => '仓库超过导入限制，ZIP 最大 8 MiB',
        StateError(message: 'INVALID_CATALOG') => '市场清单无效，请核对插件名、目录和分发平台。',
        StateError(message: 'NO_MATCH') => skill ? '未找到 SKILL.md' : '未找到插件清单，请检查仓库目录',
        StateError(message: 'CONFLICT') => '已存在同名条目，未覆盖原内容',
        StateError(message: 'UNSUPPORTED') => '此插件没有当前设备可用的能力',
        StateError() => '包格式不兼容或校验未通过',
        _ => '读取失败，请检查网络、仓库访问权限和分支后重试',
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save(List<String> values) async {
    if (values.length > 32) throw StateError('SOURCE_LIMIT');
    if (!await (await SharedPreferences.getInstance()).setStringList(key, values)) throw const FileSystemException();
    sources = values;
  }

  Future<void> scan(String link, {bool add = false}) => run(() async {
    paths = [];
    spec = null;
    final source = GitSource.parse(link);
    final snapshot = await (widget.fetch?.call(source) ?? source.download());
    if (!mounted) return;
    final input = {
      'kind': skill ? 'user' : 'local',
      'bytes': snapshot.bytes,
      'subdir': snapshot.subdir,
      'host': source.host,
      'repo': source.repo,
      'ref': source.ref,
      'commit': snapshot.sha,
    };
    final result = await widget.admin.request('repository', input);
    if (!mounted) return;
    if (add && !sources.contains(link)) await save([...sources, link]);
    spec = input;
    commit = '${source.host}/${source.repo} · ${snapshot.sha.substring(0, 8)}';
    targets = result['targets'] as Map? ?? const {};
    paths = List<String>.from(result['items']);
  });
  Future<void> select(String path) => run(() async {
    final input = {...spec!, 'path': path};
    final info = await widget.admin.request('repository', input);
    if (!mounted) return;
    setState(() => busy = false);
    final update = info['previous'] != null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${update ? '更新' : '导入'} ${info["name"]}？'),
        scrollable: true,
        content: Text(
          [
            commit,
            path,
            if (update) '当前版本 ${info["previous"]}',
            if (update) '新增能力：${(info["added"] as List).join("、")}',
            if (update) '移除能力：${(info["removed"] as List).join("、")}',
            if (!skill) '版本 ${info["version"]}',
            if (!skill) '技能：${(info["skills"] as List).join("、")}',
            if ((info["unsupported"] as List?)?.isNotEmpty == true) '未支持：${info["unsupported"]}',
            '导入后默认关闭，请检查内容后启用。',
          ].join('\n'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(update ? '确认更新' : '确认导入')),
        ],
      ),
    );
    if (!mounted || ok != true) return;
    setState(() => busy = true);
    await widget.admin.request('repository', {
      ...input,
      'confirm': info['digest'] as String,
      if (update) 'expectedRevision': info['revision'],
    });
    if (mounted && Navigator.canPop(context)) Navigator.pop(context, skill ? 2 : 1);
  });
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        market
            ? '插件市场来源'
            : skill
            ? '从 Git 导入技能'
            : '从 Git 导入插件',
      ),
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text(
            market
                ? '将公开 GitHub 或 GitLab 仓库添加为插件来源，点按来源查看可用插件。'
                : skill
                ? '选择一个 SKILL.md 导入，仅保留技能文本。'
                : '支持 MiniMax Plugin 和 Agent Plugins 1.0 中移动端可用的能力。',
          ),
          const SizedBox(height: 16),
          TextField(
            controller: url,
            enabled: !busy,
            autocorrect: false,
            keyboardType: TextInputType.url,
            onChanged: (_) => setState(() {
              spec = null;
              paths = [];
              error = null;
            }),
            decoration: const InputDecoration(
              labelText: '公开 GitHub 或 GitLab 仓库链接',
              hintText: 'https://github.com/owner/repo',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: busy ? null : () => scan(url.text.trim(), add: market),
            icon: Icon(market ? Icons.add : Icons.search),
            label: Text(market ? '添加插件市场' : '读取仓库'),
          ),
          if (busy) const LinearProgressIndicator(),
          if (error != null) Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          if (paths.isNotEmpty) ...[
            const SizedBox(height: 20),
            Text(commit, style: Theme.of(context).textTheme.titleSmall),
            for (final path in paths)
              ListTile(
                leading: Icon(skill ? Icons.description_outlined : Icons.extension_outlined),
                title: Text(path == '.' ? '仓库根目录' : path),
                subtitle: targets[path] == null ? null : Text('原分发平台 · ${(targets[path] as List).join(" / ")}'),
                trailing: const Icon(Icons.chevron_right),
                onTap: busy ? null : () => select(path),
              ),
          ],
          if (market && sources.isNotEmpty) ...[
            const Divider(),
            const Text('已添加的来源'),
            for (final link in sources)
              ListTile(
                title: Text(link),
                onTap: busy ? null : () => scan(link),
                trailing: IconButton(
                  tooltip: '移除来源',
                  icon: const Icon(Icons.remove_circle_outline),
                  onPressed: busy
                      ? null
                      : () => run(() async {
                          await save([...sources]..remove(link));
                          paths = [];
                          spec = null;
                        }),
                ),
              ),
          ],
        ],
      ),
    ),
  );
}
