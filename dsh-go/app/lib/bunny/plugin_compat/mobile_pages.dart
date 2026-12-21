// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'mobile_bridge.dart';
import 'mcp_page.dart';
import 'subscription_usage.dart';
import 'market_page.dart';
import 'git_import.dart';

class MobileAccountPage extends StatefulWidget {
  const MobileAccountPage({
    super.key,
    required this.providers,
    required this.media,
    required this.asr,
  });
  final Future<void> Function() providers, media, asr;
  @override
  State<MobileAccountPage> createState() => _AccountPage();
}

class _AccountPage extends State<MobileAccountPage> {
  Map state = {};
  Uint8List? verificationImage;
  bool imageUnavailable = false;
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

  Future<void> run(String op, [Map<String, dynamic> args = const {}]) async {
    final previousCode = state['userCode'];
    final previousEpoch = state['epoch'];
    timer?.cancel();
    final round = ++generation;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final result = await accountCall(op, {
        'epoch': state['epoch'],
        'userCode': state['userCode'],
        ...args,
      });
      if (!mounted || round != generation) return;
      if (op == 'verificationImage' && result is Uint8List) {
        verificationImage = result;
        imageUnavailable = false;
      } else if (result is Map) {
        state = result;
        if (result['revoked'] == false) error = '本机已退出，远端撤销未确认。';
      } else if (op == 'logout' || op == 'cancel') {
        state = {};
        if (result == false) error = '本机已退出，远端撤销未确认。';
      }
    } on PlatformException catch (e) {
      if (!mounted || round != generation) return;
      if (op == 'verificationImage') imageUnavailable = true;
      error = switch (e.code) {
        'access_denied' => '授权已拒绝',
        'expired_token' => '授权码已过期，请重新登录',
        'STALE' => '账号已变更，请刷新页面。',
        'invalid_grant' => '登录已过期，请重新登录',
        'invalid_client' ||
        'unauthorized_client' ||
        'unsupported_grant_type' => '官方服务未接受此客户端的设备授权请求',
        _ => '无法确认账号状态，请检查网络后刷新。',
      };
      if (op == 'poll' || op == 'open' || const ['invalid_grant','expired_token','LOGIN_REQUIRED','STALE'].contains(e.code)) {
        try {
          final next = await accountCall('status');
          if (mounted && round == generation && next is Map) state = next;
        } catch (_) {}
      }
    } finally {
      if (mounted && round == generation) {
        if (state['pending'] != true ||
            previousCode != state['userCode'] ||
            previousEpoch != state['epoch']) {
          verificationImage = null;
          imageUnavailable = false;
        }
        if (state['pending'] == true) {
          timer = Timer(
            Duration(seconds: error == null ? 2 : 5),
            () => run('poll'),
          );
        }
        setState(() => loading = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final pending = state['pending'] == true,
        signed = state['authenticated'] == true;
    final expired = !signed && !pending && (state['active'] as String? ?? '').isNotEmpty;
    return Scaffold(
      appBar: AppBar(
        title: const Text('账号与凭据'),
        actions: [
          IconButton(
            onPressed: loading ? null : () => run('status'),
            icon: const Icon(Icons.refresh),
            tooltip: '刷新状态',
          ),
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
                  subtitle: Text(
                    signed
                        ? "${state['activeName'] ?? '已登录'} · 可使用插件市场"
                        : '通过官方网页授权，Bunny 不收集密码',
                  ),
                ),
                if (error != null) ListTile(title: Text(error!)),
                if (pending) ...[
                  SelectableText(
                    state['userCode'],
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  Text(
                    state['linking'] == true
                        ? '正在授权 MMX CLI。请在网页核对账号，媒体可能单独计费。'
                        : '请核对网页显示的授权码，完成后返回 Bunny。',
                  ),
                  FilledButton(
                    onPressed: () => run('open'),
                    child: const Text('打开官方授权网页'),
                  ),
                  if (verificationImage == null) ...[
                    const Text('验证码加载不出来？可用自己的手机扫码授权。'),
                    OutlinedButton.icon(
                      icon: const Icon(Icons.qr_code),
                      onPressed: loading ? null : () => run('verificationImage'),
                      label: const Text('用手机扫码登录'),
                    ),
                    if (imageUnavailable)
                      const Text('暂时无法生成二维码，请使用官方授权网页。'),
                  ] else ...[
                    Image.memory(
                      verificationImage!,
                      width: 224,
                      height: 224,
                      filterQuality: FilterQuality.none,
                      semanticLabel: 'MiniMax 官方授权二维码',
                    ),
                    const Padding(
                      padding: EdgeInsets.symmetric(horizontal: 16),
                      child: Text('用自己的手机扫码，核对上方授权码，在官网完成验证。请勿分享二维码。此页会自动更新。'),
                    ),
                  ],
                  TextButton(
                    onPressed: () => run('cancel'),
                    child: const Text('取消登录'),
                  ),
                ] else if (expired) ...[
                  const ListTile(title: Text('登录已失效，请重新登录')),
                  FilledButton(onPressed: loading ? null : () => run('login'), child: const Text('重新登录')),
                  for (final row in (state['profiles'] as List? ?? []).whereType<Map>())
                    if (row['valid'] == true)
                      TextButton(
                        onPressed: loading ? null : () => run('switch', {'id': row['id']}),
                        child: Text("切换到 ${row['name']}"),
                      ),
                  TextButton(onPressed: loading ? null : () => run('logout'), child: const Text('移除失效记录')),
                ] else if (signed || (error != null && state['epoch'] == null)) ...[
                  if (!signed)
                    TextButton(
                      onPressed: loading ? null : () => run('status'),
                      child: const Text('重试'),
                    ),
                  if (signed)
                    TextButton(
                      onPressed: loading ? null : () => run('logout'),
                      child: const Text('退出并清除本机登录'),
                    ),
                ] else
                  FilledButton(
                    onPressed: loading ? null : () => run('login'),
                    child: const Text('登录 MiniMax'),
                  ),
              ],
            ),
          ),
          if (signed && !pending) ...[
            for (final row
                in (state['profiles'] as List? ?? []).whereType<Map>())
              ListTile(
                leading: Icon(
                  row['id'] == state['active']
                      ? Icons.check_circle
                      : Icons.account_circle_outlined,
                ),
                title: Text(row['name']),
                subtitle: Text(
                  row['valid'] != true
                      ? '授权过期，请移除后重新添加'
                      : row['id'] == state['active']
                      ? '当前账号'
                      : '点按切换',
                ),
                onTap: loading || row['id'] == state['active']
                    ? null
                    : () => run('switch', {'id': row['id']}),
              ),
            if ((state['profiles'] as List? ?? []).length < 8)
              ListTile(
                leading: const Icon(Icons.person_add_alt),
                title: const Text('添加 MiniMax 账号'),
                onTap: loading ? null : () => run('login'),
              ),
            if (state['epoch'] != null)
              ListTile(
                leading: const Icon(Icons.pie_chart_outline),
                title: const Text('余额、用量与签到'),
                trailing: const Icon(Icons.chevron_right),
                onTap: loading
                    ? null
                    : () async {
                        await Navigator.push(
                          context,
                          MaterialPageRoute<void>(
                            builder: (_) =>
                                SubscriptionUsage(epoch: state['epoch']),
                          ),
                        );
                        if (mounted) await run('status');
                      },
              ),
            SwitchListTile(
              title: const Text('在模型选择器中显示订阅模型'),
              subtitle: const Text(
                'Token Plan / M Plan 按账号权益计费。变更会重启运行时，请先结束任务。随后在 Bunny 顶部选择订阅模型。',
              ),
              value: state['models'] == true,
              onChanged: loading ? null : (v) => run('models', {'enabled': v}),
            ),
            if ((state['profiles'] as List? ?? []).length > 1)
              SwitchListTile(
                title: const Text('额度不足时自动切换'),
                subtitle: const Text(
                  '仅订阅模型明确拒绝时，按列表顺序将本次请求发往其他已登录账号。成功后更改当前账号，可能消耗其额度。',
                ),
                value: state['auto'] == true,
                onChanged: loading ? null : (v) => run('auto', {'enabled': v}),
              ),
            ListTile(
              leading: const Icon(Icons.mic_none),
              title: Text(
                state['media'] == true ? '解除本机 MMX 授权' : '授权 MMX 与语音识别',
              ),
              subtitle: Text(
                state['media'] == true
                    ? '请在 MMX CLI 中选择「当前账号」。切换账号后需重新选择。'
                    : '使用独立网页授权，核对登录账号。无需手填 API Key。',
              ),
              onTap: loading
                  ? null
                  : () => run(state['media'] == true ? 'unlink' : 'link'),
            ),
          ],
          for (final item in [
            ('自定义供应商', '聊天模型 · 自备 API Key', widget.providers),
            ('MMX CLI', '账号授权或自定义供应商 Key', widget.media),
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
  importPage:(mode)=>GitImportPage(admin:admin,mode:mode),
  admin: admin,
  skills: (_) => MobileSkills(admin: admin),
  connectors: (_) => MobileMcpPage(admin: admin),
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
      error = e.toString().contains('CONFLICT')
          ? '技能重名，请先删除旧版本。'
          : '操作失败，请检查 SKILL.md 格式、名称和大小。';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> inspect(Map s) async {
    final data = await widget.admin.request('view', {'name': s['name'], 'id': s['id']});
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
              TextButton(
                onPressed: () => Navigator.pop(c),
                child: const Text('取消'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(c, true),
                child: const Text('删除'),
              ),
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
                if (data == null || !mounted) return;
                final scope = await showDialog<String>(
                  context: context,
                  builder: (ctx) => SimpleDialog(
                    title: const Text('技能适用范围'),
                    children: [
                      for (final entry in const {'global':'全部会话', 'assistant':'仅 Bunny 主聊', 'task':'仅任务会话'}.entries)
                        SimpleDialogOption(
                          onPressed: () => Navigator.pop(ctx, entry.key),
                          child: Text(entry.value),
                        ),
                    ],
                  ),
                );
                if (scope != null && mounted)
                  await widget.admin.request('install', {
                    'kind': 'user',
                    if (scope != 'global') 'scope': scope,
                    'bytes': base64Encode(data),
                  });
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
              'user' => switch (s['scope']) {
                'assistant' => '仅主聊',
                'task' => '仅任务',
                _ => '全局导入',
              },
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
                onChanged:
                    busy ||
                        s['id'].startsWith('plugin:') &&
                            s['parentEnabled'] != true
                    ? null
                    : (v) => load(() async {
                        await widget.admin.request('enable', {
                          'id': s['id'],
                          'name': s['name'],
                          'enabled': v,
                        });
                      }),
              ),
            ],
          ),
        ),
    ],
  );
}
