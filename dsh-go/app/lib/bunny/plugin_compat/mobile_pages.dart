// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'mobile_bridge.dart';
import 'market_page.dart';

class MobileAccountPage extends StatefulWidget {
  const MobileAccountPage({super.key, required this.providers, required this.media, required this.asr});
  final Future<void> Function() providers, media, asr;
  @override
  State<MobileAccountPage> createState() => _AccountPage();
}

class _AccountPage extends State<MobileAccountPage> {
  Map state = {};
  String? error;
  Timer? timer;
  int generation = 0;
  bool loading = false;
  @override
  void initState() {
    super.initState();
    run('status');
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> run(String op) async {
    timer?.cancel();
    final round = ++generation;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final result = await accountCall(op);
      if (!mounted || round != generation) return;
      if (result is Map) {
        state = result;
      } else if (op == 'logout' || op == 'cancel') {
        state = {};
        if (result == false) error = '本机已退出，远端撤销未确认。';
      }
      if (state['pending'] == true) timer = Timer(const Duration(seconds: 2), () => run('poll'));
    } on PlatformException catch (e) {
      if (!mounted || round != generation) return;
      error = switch (e.code) {
        'access_denied' => '授权已拒绝',
        'expired_token' => '授权码已过期，请重新登录',
        'invalid_grant' => '登录已过期，请重新登录',
        'invalid_client' || 'unauthorized_client' || 'unsupported_grant_type' => '官方服务未接受此客户端的设备授权请求',
        _ => '无法确认账号状态，请检查网络后刷新。',
      };
      state = {};
    } finally {
      if (mounted && round == generation) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pending = state['pending'] == true, signed = state['authenticated'] == true;
    return Scaffold(
      appBar: AppBar(
        title: const Text('账号与凭据'),
        actions: [
          IconButton(onPressed: loading ? null : () => run('status'), icon: const Icon(Icons.refresh), tooltip: '刷新状态'),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: const Icon(Icons.account_circle_outlined),
                  title: const Text('MiniMax 账号 · 中国区'),
                  subtitle: Text(signed ? '已登录 · 仅用于插件市场授权' : '通过官方网页授权，Bunny 不收集密码'),
                ),
                if (error != null) ListTile(title: Text(error!)),
                if (pending) ...[
                  SelectableText(state['userCode'], style: Theme.of(context).textTheme.headlineSmall),
                  const Text('请核对网页显示的授权码，完成后返回 Bunny。'),
                  FilledButton(onPressed: () => run('open'), child: const Text('打开官方授权网页')),
                  TextButton(onPressed: () => run('cancel'), child: const Text('取消登录')),
                ] else if (signed || error != null) ...[
                  if (!signed) TextButton(onPressed: loading ? null : () => run('status'), child: const Text('重试')),
                  TextButton(onPressed: loading ? null : () => run('logout'), child: const Text('退出并清除本机登录')),
                ] else
                  FilledButton(onPressed: loading ? null : () => run('login'), child: const Text('登录 MiniMax')),
                const Padding(
                  padding: EdgeInsets.all(16),
                  child: Text('Token Plan / M Plan 模型调用尚未接入。登录不会更改现有模型、Key 或计费来源。'),
                ),
              ],
            ),
          ),
          for (final item in [
            ('自定义供应商', '聊天模型 · 自备 API Key', widget.providers),
            ('MMX CLI', '使用手动选择的供应商 Key', widget.media),
            ('语音识别', '使用 MMX 供应商配置', widget.asr),
          ])
            ListTile(
              title: Text(item.$1),
              subtitle: Text(item.$2),
              trailing: const Icon(Icons.chevron_right),
              onTap: item.$3,
            ),
        ],
      ),
    );
  }
}

Widget mobileMarket(MobileAdmin admin) => BunnyMarketPage(
  admin: admin,
  skills: (_) => MobileSkills(admin: admin),
  connectors: (_) => const Center(child: Text('连接器与 MCP 尚未开放。不会启动外部命令。')),
);

class MobileSkills extends StatefulWidget {
  const MobileSkills({super.key, required this.admin});
  final MobileAdmin admin;
  @override
  State<MobileSkills> createState() => _Skills();
}

class _Skills extends State<MobileSkills> {
  List items = [], broken = [];
  bool busy = false;
  String? error;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([Future<void> Function()? action]) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action?.call();
      final data = await widget.admin.request('skills');
      items = data['items'];
      broken = data['broken'];
    } catch (e) {
      error = e.toString().contains('CONFLICT') ? '技能重名，请先删除旧版本。' : '操作失败，请检查 SKILL.md 格式、名称和大小。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> inspect(Map s) async {
    final data = await widget.admin.request('view', {'name': s['name']});
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => FractionallySizedBox(
        heightFactor: .8,
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text(s['name'], style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            SelectableText(data['content']),
          ],
        ),
      ),
    );
  }

  Future<void> remove(String id) async {
    if (await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            title: Text('删除 $id？'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(c), child: const Text('取消')),
              FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('删除')),
            ],
          ),
        ) ==
        true) {
      await widget.admin.request('delete', {'id': id});
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.symmetric(vertical: 12),
    children: [
      ListTile(
        leading: const Icon(Icons.upload_file),
        title: const Text('导入 SKILL.md'),
        subtitle: const Text('最多 128 KiB · 导入后默认关闭，仅启用可信内容'),
        onTap: busy
            ? null
            : () => load(() async {
                final data = await widget.admin.pick(true);
                if (data != null) await widget.admin.request('install', {'kind': 'user', 'bytes': base64Encode(data)});
              }),
      ),
      if (busy) const LinearProgressIndicator(),
      if (error != null) ListTile(title: Text(error!), onTap: () => load()),
      for (final id in broken)
        ListTile(
          title: Text('$id · 完整性检查失败'),
          trailing: IconButton(
            icon: const Icon(Icons.delete_outline),
            onPressed: busy ? null : () => load(() => remove(id)),
          ),
        ),
      for (final s in items)
        ListTile(
          title: Text(s['name']),
          subtitle: Text(
            '${switch (s['source']) {
              'builtin' => '内置',
              'user' => '导入',
              _ => s['parentEnabled'] == true ? '插件提供' : '请先启用插件',
            }} · ${s['description']}',
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
          ),
          onTap: busy ? null : () => load(() => inspect(s)),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (s['source'] == 'user')
                IconButton(
                  tooltip: '删除',
                  icon: const Icon(Icons.delete_outline),
                  onPressed: busy ? null : () => load(() => remove(s['id'])),
                ),
              Switch(
                value: s['enabled'],
                onChanged: busy || s['id'].startsWith('plugin:') && s['parentEnabled'] != true
                    ? null
                    : (v) => load(() async {
                        await widget.admin.request('enable', {'id': s['id'], 'name': s['name'], 'enabled': v});
                      }),
              ),
            ],
          ),
        ),
    ],
  );
}
