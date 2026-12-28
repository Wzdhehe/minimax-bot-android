// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

// Only explicit writes lock tab switching. In-flight reads can be abandoned.
class PluginWrite extends Notification {
  const PluginWrite(this.pending);
  final bool pending;
}

typedef PluginInfo = Map<String, dynamic>;

/// Trusted settings UI only. The bridge owns the Android document picker.
abstract interface class PluginAdmin {
  Future<List<PluginInfo>> list();
  Future<void> pickAndInstall();
  Future<void> enable(String name, bool enabled);
  Future<void> uninstall(String name);
  Future<void> connect(String name, String server);
}

typedef UpdateDecision = Future<bool> Function(PluginInfo plan);

abstract interface class PluginReconnect {
  Future<PluginInfo?> reconnect(String name, String server, UpdateDecision decide);
}

Future<bool> confirmMcpReconnect(BuildContext context, PluginInfo plan) async {
  if (!context.mounted) return false;
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  final previousRevision = plan['fromRevision'] as String? ?? '';
  final revision = plan['revision'] as String? ?? '';
  final previousUrl = plan['fromUrl'] as String? ?? '';
  final url = plan['url'] as String? ?? '';
  final previousTransport = plan['fromTransport'] as String? ?? '';
  final transport = plan['transport'] as String? ?? '';
  final revisionChanged = previousRevision != revision;
  final urlChanged = previousUrl != url;
  final transportChanged = previousTransport != transport;
  final clears = plan['clearsAuthorization'] == true;
  return await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(zh ? '重新连接 · ${plan['id']}' : 'Reconnect · ${plan['id']}'),
          scrollable: true,
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (revisionChanged)
                SelectableText(zh
                    ? '插件版本：$previousRevision → $revision'
                    : 'Plugin revision: $previousRevision → $revision'),
              if (urlChanged)
                SelectableText(zh ? '服务端点：$previousUrl → $url' : 'Endpoint: $previousUrl → $url'),
              if (transportChanged)
                Text(zh
                    ? '传输方式：$previousTransport → $transport'
                    : 'Transport: $previousTransport → $transport'),
              if (!revisionChanged && !urlChanged && !transportChanged)
                Text(zh ? '服务声明与当前插件一致。' : 'The service declaration matches the current plugin.'),
              if (clears)
                Text(zh
                    ? '端点已变更，旧授权与凭据会从本机清除，旧令牌会尽力撤销；需要重新登录后才能使用。'
                    : 'The endpoint changed. Old grants and credentials will be cleared locally and old tokens revoked when possible; sign in again before use.'),
              Text(zh
                  ? '确认后将原子更新本机服务绑定；失败时保留原配置并可重试。工具发现和调用仍需单独审批。'
                  : 'This atomically updates the local service binding. On failure the old configuration remains and can be retried. Tool discovery and calls still require separate approval.'),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(zh ? '取消' : 'Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(zh ? '确认重新连接' : 'Reconnect')),
          ],
        ),
      ) ==
      true;
}

abstract interface class GitUpdates {
  Future<void> updateRepository(PluginInfo item, UpdateDecision decide);
}

abstract interface class ReviewedUpdates {
  Future<bool> reviewUpdate(String name, String version, bool local, UpdateDecision decide);
}

abstract interface class PluginRollback {
  Future<void> rollback(String name, UpdateDecision decide);
}

Future<bool> confirmPluginUpdate(BuildContext context, PluginInfo plan, {bool rollback = false}) async {
  if (!context.mounted) return false;
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text("${plan['name']} · ${plan['previous']} → ${plan['version']}"),
          scrollable: true,
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (plan['commit'] != null) SelectableText('Git · ${plan['commit']}'),
              for (final entry in const {
                'added': '新增能力',
                'removed': '移除能力',
                'dependencies': '使用相关能力时需要',
                'unsupported': '当前不支持',
              }.entries)
                if ((plan[entry.key] as List).isNotEmpty)
                  Text("${entry.value} · ${(plan[entry.key] as List).join('、')}"),
              if (rollback)
                Text(zh
                    ? '回退将替换当前版本并用掉唯一备份。插件将停用，旧授权不会恢复。仅比较声明和脚本名称，内容可能变化。'
                    : 'This replaces the current version and consumes the only backup. The plugin will be disabled. Previous grants will not be restored. Only declarations and script names are compared.')
              else
                const Text('仅比较声明和脚本名称，内容可能变化。更新后插件停用，保留已有技能的禁用设置。'),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(rollback && !zh ? 'Cancel' : '取消')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(rollback ? (zh ? '确认回退' : 'Confirm rollback') : '确认更新')),
          ],
        ),
      ) ==
      true;
}

abstract interface class LocalUpdates {
  Future<void> updateLocal(String name, String previous);
}

class BunnyPluginsPage extends StatefulWidget {
  const BunnyPluginsPage({super.key, this.openConnectors, this.servicePage, this.embedded = false, required this.admin});
  final PluginAdmin admin;
  final bool embedded;
  final VoidCallback? openConnectors;
  final Widget Function(String plugin, String id)? servicePage;
  @override
  State<BunnyPluginsPage> createState() => _Page();
}

class _Page extends State<BunnyPluginsPage> {
  List<PluginInfo> items = [];
  String? failure;
  bool busy = false, failed = false;
  String tr(String cn, String en) => Localizations.localeOf(context).languageCode == 'zh' ? cn : en;
  @override
  void initState() {
    super.initState();
    refresh();
  }

  Future<void> refresh([Future<void> Function()? action]) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      if (action != null) {
        const PluginWrite(true).dispatch(context);
        await action();
        if (!mounted) return;
      }
      final updated = await widget.admin.list();
      if (mounted) setState(() => items = updated);
    } catch (e) {
      if (mounted) {
        setState(() {
          failed = true;
          items = [];
          failure = switch (e) {
            StateError(message: 'CONFLICT') => tr(
              '未找到同源更高版本，或插件已变更，请刷新后核对。',
              'No newer matching version, or the plugin changed. Refresh and check the source.',
            ),
            StateError(message: 'PLUGIN_BUSY') => tr('正在更新插件，请稍后重试', 'Plugin update in progress. Retry shortly.'),
            StateError(message: 'PLUGIN_SYNC_FAILED') => tr(
              '同步失败，已恢复原配置',
              'Sync failed. Previous configuration restored.',
            ),
            StateError(message: 'RUNTIME_RECOVERY_REQUIRED') => tr(
              '插件运行时尚未恢复，请刷新',
              'Plugin runtime unavailable. Reload to retry.',
            ),
            StateError(message: 'mcp_source_unavailable') => tr(
              '插件已停用或已卸载，或当前声明不再提供此服务。请启用或重新安装插件后再试。',
              'Plugin disabled, uninstalled, or no longer declares this service. Enable or reinstall it first.',
            ),
            StateError(message: 'mcp_reconnect_required') => tr(
              '插件声明已更新，请使用重新连接并确认变更。',
              'The plugin declaration changed. Use Reconnect to review and apply it.',
            ),
            StateError(message: 'mcp_changed') => tr(
              '插件声明刚刚再次变化，请刷新后重新确认。',
              'The plugin declaration changed again. Refresh and confirm the new changes.',
            ),
            StateError(message: 'mcp_owner_changed') => tr(
              '账号已切换，请刷新后核对当前账号。',
              'The account changed. Refresh and check the current account.',
            ),
            StateError(message: 'mcp_stale') => tr(
              '服务配置已变化，请刷新后重试。',
              'The service configuration changed. Refresh and retry.',
            ),
            StateError(message: 'mcp_rebind_unverified') => tr(
              '重新连接未确认，请刷新后核对。',
              'Reconnect could not be confirmed. Refresh and check.',
            ),
            StateError(message: 'mcp_reconnect_unavailable') ||
            StateError(message: 'mcp_unavailable') ||
            StateError(message: 'mcp_plugin_mismatch') ||
            StateError(message: 'mcp_declaration_invalid') => tr(
              '未找到可重新连接的服务配置，请刷新后核对插件。',
              'No reconnectable service configuration was found. Refresh and check the plugin.',
            ),
            _ => null,
          };
        });
      }
    } finally {
      if (mounted && action != null) const PluginWrite(false).dispatch(context);
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> remove(String name) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('卸载插件？', 'Uninstall plugin?')),
        content: Text(name),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('卸载', 'Uninstall'))),
        ],
      ),
    );
    if (mounted && ok == true) await refresh(() => widget.admin.uninstall(name));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: widget.embedded ? null : AppBar(title: Text(tr('本地插件', 'Local plugins'))),
    body: SafeArea(
      child: ListView.builder(
        key: const PageStorageKey('plugins.installed'),
        padding: const EdgeInsets.all(16),
        itemCount: items.length + 1,
        itemBuilder: (_, index) => index > 0
            ? card(items[index - 1])
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  FilledButton.tonalIcon(
                    onPressed: busy ? null : () => refresh(widget.admin.pickAndInstall),
                    icon: const Icon(Icons.folder_zip_outlined),
                    label: Text(tr('安装本地 ZIP', 'Install local ZIP')),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    child: Text(
                      tr(
                        '新插件默认停用。启用后模型可以读取技能和参考资料。脚本需通过 Ubuntu 授权。远程 MCP 需在连接器中单独配置。',
                        'New plugins start disabled. Skills and references are readable when enabled. Scripts require Ubuntu authorization. Configure remote MCP separately in Connectors.',
                      ),
                      style: Theme.of(context).textTheme.bodyMedium,
                    ),
                  ),
                  if (busy && ModalRoute.isCurrentOf(context) != false) const LinearProgressIndicator(),
                  if (failed)
                    ListTile(
                      title: Text(failure ?? tr('操作失败或已拒绝', 'Operation failed or denied')),
                      trailing: TextButton(onPressed: () => refresh(), child: Text(tr('刷新', 'Reload'))),
                    ),
                  if (!busy && !failed && items.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(32),
                      child: Center(child: Text(tr('尚未安装插件', 'No plugins installed'))),
                    ),
                ],
              ),
      ),
    ),
  );
  Widget card(PluginInfo item) {
    final name = item['name'] as String;
    final enabled = item['enabled'] == true;
    List<String> values(String key) => List<String>.from(item[key] as List? ?? []);
    final servers = values('servers'), skills = values('skills');
    final supported = item['supported'] as bool? ?? (skills.isNotEmpty || servers.isNotEmpty && item['mobile'] != true);
    final remote = item['mcpSupported'] != false;
    final blocked = values('unsupported'), issues = values('diagnostics');
    final reconnect = values('reconnect');
    Widget serverTile(String server) {
      final reconnectNeeded = reconnect.contains(server);
      final canReconnect = reconnectNeeded && widget.admin is PluginReconnect;
      return ListTile(
        leading: const Icon(Icons.hub_outlined),
        title: Text(server),
        subtitle: Text(
          !remote
              ? tr('当前设备不支持远程 MCP', 'Remote MCP unavailable on this device')
              : canReconnect
              ? tr('插件声明已更新，确认后重新连接', 'Plugin declaration changed. Confirm to reconnect.')
              : values('connected').contains(server)
              ? tr('已配置，工具调用仍需审批', 'Configured. Tool calls require approval.')
              : enabled
              ? tr('前往连接器配置并按需授权', 'Configure in Connectors and authorize if required')
              : tr('请先启用插件', 'Enable the plugin first'),
        ),
        trailing: TextButton(
          onPressed: !enabled || !remote || busy
              ? null
              : canReconnect
              ? () => refresh(() async {
                  final result = await (widget.admin as PluginReconnect).reconnect(
                    name,
                    server,
                    (plan) async => mounted && await confirmMcpReconnect(context, plan),
                  );
                  if (mounted && result?['revocationIncomplete'] == true) {
                    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                      content: Text(tr(
                        '本机授权已清除，服务端撤销未确认。请在服务商账号中检查授权。',
                        'Local grant cleared, but remote revocation was not confirmed. Check authorizations with the provider.',
                      )),
                    ));
                  }
                })
              : widget.servicePage != null
              ? () async {
                  await Navigator.push<void>(context, MaterialPageRoute(
                    builder: (_) => widget.servicePage!(name, '$name.$server'),
                  ));
                  if (mounted && ModalRoute.isCurrentOf(context) == true) await refresh();
                }
              : widget.openConnectors ?? () => refresh(() => widget.admin.connect(name, server)),
          child: Text(canReconnect || values('connected').contains(server)
              ? tr('重新连接', 'Reconnect')
              : tr('连接', 'Connect')),
        ),
      );
    }
    return Card(
      key: ValueKey(name),
      margin: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SwitchListTile(
            title: Text(item['title'] as String),
            subtitle: Text(
              "$name · ${item['version']} · ${item['git'] != null
                  ? "${item['git']['host']}/${item['git']['repo']} @ ${item['git']['commit'].toString().characters.take(8)}"
                  : item['source'] == 'market'
                  ? 'MiniMax'
                  : '本地'}",
            ),
            value: enabled,
            onChanged: busy || (!enabled && !supported) ? null : (v) => refresh(() => widget.admin.enable(name, v)),
          ),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text(item['description'] ?? '')),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Text(
              enabled
                  ? tr('已安装 · 已启用', 'Installed · Enabled')
                  : !supported
                  ? tr('已安装 · 当前设备不支持', 'Installed · Unsupported on this device')
                  : tr('已安装 · 已停用，打开开关启用', 'Installed · Off. Use the switch to enable.'),
            ),
          ),
          if (item['compatibility'] is String) ListTile(subtitle: Text(item['compatibility'])),
          if (values('added').isNotEmpty)
            ListTile(title: const Text('新版新增能力'), subtitle: Text(values('added').join('、'))),
          if (skills.isNotEmpty)
            ListTile(
              leading: const Icon(Icons.menu_book_outlined),
              title: const Text('Skills'),
              subtitle: Text(skills.join('\n')),
            ),
          for (final server in servers) serverTile(server),
          if (blocked.isNotEmpty || issues.isNotEmpty)
            ListTile(
              leading: const Icon(Icons.info_outline),
              title: Text(tr('未加载的能力或诊断', 'Unavailable or skipped')),
              subtitle: Text([...blocked, ...issues].join(', ')),
            ),
          if (item['git'] != null && widget.admin is GitUpdates)
            ListTile(
              leading: const Icon(Icons.sync),
              title: Text(tr('从原仓库检查更新', 'Check repository for updates')),
              subtitle: Text('${item['git']['ref']} · ${item['git']['path']}'),
              onTap: busy
                  ? null
                  : () => refresh(
                      () => (widget.admin as GitUpdates).updateRepository(
                        item,
                        (plan) async => mounted && await confirmPluginUpdate(context, plan),
                      ),
                    ),
            )
          else if (item['source'] == 'local' && widget.admin is LocalUpdates)
            ListTile(
              leading: const Icon(Icons.upgrade),
              title: Text(tr('选择新版 ZIP', 'Select newer ZIP')),
              subtitle: Text(tr('仅同名更高版本，更新后停用', 'Same name, newer version only. Disabled after update.')),
              onTap: busy
                  ? null
                  : () => refresh(() async {
                      final admin = widget.admin;
                      if (admin is ReviewedUpdates) {
                        await (admin as ReviewedUpdates).reviewUpdate(
                          name,
                          item['version'],
                          true,
                          (plan) async => mounted && await confirmPluginUpdate(context, plan),
                        );
                      } else {
                        await (admin as LocalUpdates).updateLocal(name, item['version']);
                      }
                    }),
            ),
          if (item['canRollback'] == true && widget.admin is PluginRollback)
            ListTile(
              leading: const Icon(Icons.restore),
              title: Text(tr('回退到上一版本', 'Restore previous version')),
              onTap: busy ? null : () => refresh(() => (widget.admin as PluginRollback).rollback(
                name,
                (plan) async => mounted && await confirmPluginUpdate(context, plan, rollback: true),
              )),
            ),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton.icon(
              onPressed: busy ? null : () => remove(name),
              icon: const Icon(Icons.delete_outline),
              label: Text(tr('卸载', 'Uninstall')),
            ),
          ),
        ],
      ),
    );
  }
}
