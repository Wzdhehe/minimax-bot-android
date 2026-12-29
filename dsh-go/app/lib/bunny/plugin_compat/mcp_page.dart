// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import 'mobile_bridge.dart';
import 'plugins_page.dart';

class MobileMcpPage extends StatefulWidget {
  const MobileMcpPage({super.key, required this.admin, this.serviceId, this.plugin});
  final String? serviceId, plugin;
  final MobileAdmin admin;
  @override
  State<MobileMcpPage> createState() => _McpState();
}

class _McpState extends State<MobileMcpPage> with WidgetsBindingObserver {
  bool busy = false, failed = false, reload = false;
  String? error;
  PluginInfo data = {};
  List<PluginInfo> sources = [];
  String _statusCopy(Object e) {
    final code = e is StateError ? e.message : '';
    return switch (code) {
      'mcp_source_unavailable' => '插件已停用或已卸载，或当前声明不再提供此服务。请启用或重新安装插件后再试。',
      'mcp_registration_required' => '未找到该服务的本机配置，请返回插件页重新配置。',
      'mcp_reconnect_required' => '插件声明已更新，请确认后重新连接。',
      'mcp_changed' => '插件声明刚刚再次变化，请刷新后重新确认。',
      'mcp_owner_changed' => '账号已切换，请刷新后核对当前账号。',
      'mcp_stale' => '服务配置已变化，请刷新后重试。',
      'mcp_rebind_unverified' => '重新连接未确认，请刷新后核对服务状态。',
      'mcp_reconnect_unavailable' ||
      'mcp_unavailable' ||
      'mcp_plugin_mismatch' ||
      'mcp_declaration_invalid' => '未找到可重新连接的服务配置，请刷新后核对插件。',
      _ => '操作未完成，请刷新并核对服务地址、账号和授权状态。',
    };
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  bool get active =>
      mounted &&
      ModalRoute.isCurrentOf(context) == true &&
      TickerMode.valuesOf(context).enabled &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && active) {
      setState(() {
        data = {};
        sources = [];
      });
      load();
    }
  }

  Future<void> load([String op = 'list', PluginInfo fields = const {}]) async {
    if (busy) {
      if (op == 'list') reload = true;
      return;
    }
    setState(() {
      busy = true;
      failed = false;
      error = null;
    });
    if (op != 'list') const PluginWrite(true).dispatch(context);
    try {
      final result = await widget.admin.mcp(op, fields).timeout(const Duration(seconds: 30));
      if (!mounted || reload) return;
      if (fields['owner'] != null && fields['owner'] != result['owner']) {
        reload = true;
        return;
      }
      data = result;
      if (mounted && data['revocationIncomplete'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('本机授权已清除，服务端撤销未确认。请在服务商账号中检查授权。')));
      }
      if (!active) {
        sources = [];
        return;
      }
      try {
        final available = await widget.admin.items('mcpSources').timeout(const Duration(seconds: 8));
        if (active && !reload) sources = available;
      } catch (_) {
        if (mounted) sources = [];
      }
    } catch (e) {
      if (mounted) {
        failed = true;
        error = _statusCopy(e);
        data = {};
        sources = [];
      }
    } finally {
      if (mounted) {
        if (op != 'list') const PluginWrite(false).dispatch(context);
        setState(() => busy = false);
        if (reload) {
          reload = false;
          if (active) load();
        }
      }
    }
  }

  Future<void> add([PluginInfo? preset]) async {
    final owner = data['owner'];
    final args = await showDialog<PluginInfo>(context: context, builder: (_) => _AddService(preset));
    if (mounted && args != null) await load('add', {...args, 'owner': owner});
  }

  Future<void> reconnect(PluginInfo row) async {
    if (busy) return;
    final plugin = row['plugin'];
    final id = row['id'];
    if (plugin is! String || id is! String || !id.startsWith('$plugin.')) return;
    final server = id.substring(plugin.length + 1);
    final owner = data['owner'];
    setState(() {
      busy = true;
      failed = false;
      error = null;
    });
    var writing = false;
    var refresh = false;
    var revokeIncomplete = false;
    try {
      final plan = await widget.admin.reconnectPlan(plugin, server).timeout(const Duration(seconds: 30));
      if (!mounted) return;
      if (plan['owner'] != owner) {
        refresh = true;
        return;
      }
      final yes = await confirmMcpReconnect(context, plan);
      if (!mounted || yes != true) return;
      const PluginWrite(true).dispatch(context);
      writing = true;
      revokeIncomplete = await widget.admin.rebind(plan).timeout(const Duration(seconds: 30));
      refresh = true;
    } catch (e) {
      if (mounted) {
        setState(() {
          failed = true;
          error = _statusCopy(e);
        });
        refresh = true;
      }
    } finally {
      if (writing && mounted) const PluginWrite(false).dispatch(context);
      if (mounted) {
        setState(() => busy = false);
        if (refresh) {
          final message = failed ? error : null;
          await load();
          if (mounted && message != null && !failed) {
            setState(() {
              failed = true;
              error = message;
            });
          }
          if (mounted && revokeIncomplete) {
            ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('本机授权已清除，服务端撤销未确认。请在服务商账号中检查授权。')));
          }
        }
      }
    }
  }

  Future<void> act(String op, String label, PluginInfo row) async {
    final fields = {'id': row['id'], 'owner': data['owner'], 'generation': row['generation']};
    if (['remove', 'forget', 'revoke'].contains(op)) {
      final yes = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text('$label · ${row['id']}'),
          content: Text(op == 'forget' ? '仅清除本机凭据，服务端授权仍可能有效。' : '确认对该服务执行此操作？'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c), child: const Text('取消')),
            FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(label)),
          ],
        ),
      );
      if (!mounted || yes != true) return;
    }
    await load(op, fields);
  }

  Widget service(PluginInfo row) {
    final enabled = row['enabled'] == true, connected = row['connected'] == true;
    final stale =
        row['plugin'] != null &&
        !sources.any(
          (s) => const ['id', 'plugin', 'revision', 'url', 'transport'].every((k) => s[k] != null && s[k] == row[k]),
        );
    PluginInfo? candidate;
    if (stale) {
      for (final s in sources) {
        if (s['id'] == row['id'] && s['plugin'] == row['plugin']) {
          candidate = s;
          break;
        }
      }
    }
    // New hosts expose a precise state. Older hosts omit it (or add a future
    // value), so keep the original three-state copy as the compatibility path.
    final status = switch (row['state']) {
      'disabled' => '已停用',
      'configured' => '已启用 · 无需登录，调用时仍需审批',
      'authorizing' => '已启用 · 等待浏览器回调，返回后刷新',
      'authorization_rejected' => '已启用 · 授权被拒绝，请重新登录',
      'authorization_expired' => '已启用 · 授权已过期，请重新登录',
      'login_required' => '已启用 · 未连接，请登录授权',
      'authorized' => '已启用 · 已授权，调用时仍需审批',
      'refresh_required' => '已启用 · 登录已过期，请刷新授权',
      'expired' => '已启用 · 授权已过期，请重新授权',
      _ =>
        !enabled
            ? '已停用'
            : row['requiresLogin'] == true && !connected
            ? '已启用 · 等待登录授权'
            : '已启用 · 调用时仍需审批',
    };
    Widget action(String op, String label) =>
        TextButton(onPressed: busy ? null : () => act(op, label, row), child: Text(label));
    return Card(
      margin: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SwitchListTile(
            title: Text(row['id']),
            subtitle: Text("${row['transport']} · ${row['url']}"),
            value: enabled,
            onChanged: busy || (stale && !enabled) ? null : (v) => act(v ? 'enable' : 'disable', '', row),
          ),
          if (stale)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Text(
                candidate == null ? '插件已停用、卸载或不再提供此服务，请核对插件后重新配置。' : '插件声明已更新，请重新连接并确认变更，或核对插件后重新配置；旧配置在失败时保持不变。',
              ),
            ),
          if (!stale) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text(status)),
          Wrap(
            children: [
              if (stale && candidate != null)
                TextButton(onPressed: busy ? null : () => reconnect(row), child: const Text('重新连接')),
              if (enabled && !stale && row['requiresLogin'] == true && !connected)
                action('login', row['pending'] == true ? '重新授权' : '登录授权'),
              if (connected) ...[
                if (enabled && !stale && row['canRefresh'] == true) action('refresh', '刷新授权'),
                if (row['canRevoke'] == true) action('revoke', '撤销授权'),
                action('forget', '清除本机授权'),
              ] else
                action('remove', '删除'),
            ],
          ),
        ],
      ),
    );
  }

  Widget device(String kind, IconData icon, String title, String subtitle) {
    final status = data[kind] as Map;
    final fields = {'owner': data['owner'], 'generation': status['generation']};
    final granted = status['granted'] == true;
    return Card(
      margin: const EdgeInsets.only(top: 8),
      child: Column(
        children: [
          ListTile(
            leading: Icon(icon),
            title: Text(title),
            subtitle: Text(subtitle),
            trailing: granted
                ? Switch(
                    value: status['generation'] != '',
                    onChanged: busy ? null : (v) => load(kind + (v ? 'Enable' : 'Disable'), fields),
                  )
                : null,
          ),
          if (!granted && kind == 'location')
            TextButton(onPressed: busy ? null : () => load('locationPermission', fields), child: const Text('申请位置权限')),
          if (!granted && kind == 'location')
            const Padding(padding: EdgeInsets.all(10), child: Text('请在系统应用权限中允许定位，再手动开启连接器。')),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (busy && data.isEmpty) {
      return const Align(alignment: Alignment.topCenter, child: LinearProgressIndicator());
    }
    final target = widget.serviceId;
    final calendar = target == null ? data['calendar'] as Map? : null;
    bool matches(PluginInfo row) => target == null || (row['id'] == target && row['plugin'] == widget.plugin);
    final services = (data['services'] as List? ?? []).cast<PluginInfo>();
    final collision = target != null && services.any((r) => r['id'] == target && !matches(r));
    final rows = target == null ? services : services.where(matches).toList();
    final ids = {for (final r in services) r['id']};
    final available = sources.where((s) => matches(s) && !ids.contains(s['id'])).toList();
    final header = <Widget>[
      if (target == null && (calendar != null || data['clock'] != null || data['location'] != null)) ...[
        Text('本机连接器', style: Theme.of(context).textTheme.titleLarge),
        if (calendar != null)
          Card(
            margin: const EdgeInsets.only(top: 8),
            child: Column(
              children: [
                ListTile(
                  leading: const Icon(Icons.calendar_month_outlined),
                  title: const Text('日历 · 只读'),
                  subtitle: const Text('每次读取前都会询问。仅向当前模型提供可见日程的标题和时间，每次最多 7 天、25 条。'),
                  trailing: calendar['granted'] == true
                      ? Switch(
                          value: calendar['generation'] != '',
                          onChanged: busy
                              ? null
                              : (v) => load(v ? 'calendarEnable' : 'calendarDisable', {
                                  'generation': calendar['generation'],
                                  'owner': data['owner'],
                                }),
                        )
                      : null,
                ),
                if (calendar['granted'] != true)
                  TextButton(
                    onPressed: busy
                        ? null
                        : () => load('calendarPermission', {
                            'generation': calendar['generation'],
                            'owner': data['owner'],
                          }),
                    child: const Text('申请日历读取权限'),
                  ),
                if (calendar['granted'] != true)
                  const Padding(padding: EdgeInsets.all(10), child: Text('授权后请手动打开开关。若系统不再询问，请在应用权限中允许读取日历。')),
              ],
            ),
          ),
        if (data['clock'] != null)
          device('clock', Icons.alarm_outlined, '时钟与闹钟', '每次确认后读取本机时间、时区和下一次闹钟，或打开系统时钟设置一次闹钟。请在时钟中核对。'),
        if (data['location'] != null)
          device(
            'location',
            Icons.near_me_outlined,
            '获取当前位置',
            (data['location'] as Map)['precise'] == true
                ? '每次确认后在前台定位一次。可选择区域、大致或精确坐标。'
                : '开启后每次确认才能在前台定位一次。精确位置可在系统权限中开启。',
          ),
        const SizedBox(height: 20),
      ],
      Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text('远程 MCP', style: Theme.of(context).textTheme.titleLarge),
          IconButton(tooltip: '刷新', onPressed: busy ? null : () => load(), icon: const Icon(Icons.refresh)),
          if (target == null)
            FilledButton(onPressed: busy || data['owner'] == null ? null : () => add(), child: const Text('添加服务')),
        ],
      ),
      const SizedBox(height: 12),
      const Text('仅连接可信的公网 HTTPS 服务。工具发现和调用均需单独审批。'),
      if (busy && ModalRoute.isCurrentOf(context) != false) const LinearProgressIndicator(),
      if (failed) Text(error ?? '操作未完成，请刷新并核对服务地址、账号和授权状态。'),
      if (collision) const Text('服务标识与其他来源冲突，请返回连接器列表核对。'),
      if (target != null && !collision && !busy && !failed && rows.isEmpty && available.isEmpty)
        const Text('未找到对应服务，请返回核对账号和插件启用状态。'),
    ];
    return ListView.builder(
      key: const PageStorageKey('plugins.connectors'),
      padding: const EdgeInsets.all(16),
      itemCount: header.length + rows.length + available.length,
      itemBuilder: (_, i) {
        if (i < header.length) return header[i];
        final index = i - header.length;
        if (index < rows.length) return service(rows[index]);
        final s = available[index - rows.length];
        return Card(
          margin: const EdgeInsets.only(top: 8),
          child: ListTile(
            title: Text(s['id']),
            subtitle: Text("待配置 · ${s['url']}"),
            trailing: TextButton(
              onPressed: busy || data['owner'] == null ? null : () => add(s),
              child: const Text('配置'),
            ),
          ),
        );
      },
    );
  }
}

class _AddService extends StatefulWidget {
  const _AddService(this.preset);
  final PluginInfo? preset;
  @override
  State<_AddService> createState() => _FormState();
}

class _FormState extends State<_AddService> {
  final key = GlobalKey<FormState>();
  late final PluginInfo values = {'transport': 'streamable-http', ...?widget.preset};
  bool auth = false;
  Widget input(String name, String label, {bool optional = false, bool url = false}) => TextFormField(
    decoration: InputDecoration(labelText: label),
    initialValue: values[name],
    autocorrect: false,
    readOnly: widget.preset != null && (name == 'url' || name == 'id'),
    validator: (raw) {
      final v = raw?.trim() ?? '';
      if (v.isEmpty) return optional ? null : '必填';
      if (name == 'id' && !RegExp(r'^[a-zA-Z0-9_.-]{1,128}$').hasMatch(v)) return '限英文、数字、点、横线和下划线';
      if (url) {
        final u = Uri.tryParse(v);
        if (u == null ||
            u.scheme != 'https' ||
            u.host.isEmpty ||
            u.port != 443 ||
            u.hasFragment ||
            u.hasQuery ||
            u.userInfo.isNotEmpty) {
          return '请输入不含参数的 HTTPS 地址';
        }
      }
      return null;
    },
    onSaved: (v) {
      if (v!.trim().isNotEmpty) values[name] = v.trim();
    },
  );
  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('添加 MCP 服务'),
    scrollable: true,
    content: Form(
      key: key,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          input('id', '服务标识'),
          input('url', '服务地址', url: true),
          if (widget.preset == null)
            DropdownButtonFormField<String>(
              isExpanded: true,
              initialValue: values['transport'],
              items: const [
                DropdownMenuItem(value: 'streamable-http', child: Text('Streamable HTTP')),
                DropdownMenuItem(value: 'sse', child: Text('SSE')),
              ],
              onChanged: (v) => values['transport'] = v,
            ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('OAuth 2.0'),
            value: auth,
            onChanged: (v) => setState(() => auth = v),
          ),
          if (auth) ...[
            const Text('请在服务商处注册公共客户端，回调地址为'),
            const SelectableText('io.github.bunny.mobile://oauth/mcp'),
            input('clientId', 'Client ID'),
            input('authorize', '授权地址', url: true),
            input('token', '令牌地址', url: true),
            input('revoke', '撤销地址（可选）', optional: true, url: true),
            input('scope', 'Scope（可选）', optional: true),
          ],
        ],
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
      FilledButton(
        onPressed: () {
          if (key.currentState!.validate()) {
            key.currentState!.save();
            Navigator.pop(context, values);
          }
        },
        child: const Text('保存并启用'),
      ),
    ],
  );
}
