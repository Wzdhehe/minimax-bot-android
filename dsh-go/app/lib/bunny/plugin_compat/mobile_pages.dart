// SPDX-License-Identifier: AGPL-3.0-only
import '../bunny_theme.dart';
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'mobile_bridge.dart';
import 'mcp_page.dart';
import 'subscription_usage.dart';
import 'market_page.dart';
import 'plugins_page.dart' show PluginWrite;
import 'git_import.dart';

class MobileAccountPage extends StatefulWidget {
  const MobileAccountPage({super.key, this.providers, this.media, this.asr});
  final Future<void> Function()? providers, media, asr;
  @override
  State<MobileAccountPage> createState() => _AccountPage();
}

class _AccountPage extends State<MobileAccountPage> with WidgetsBindingObserver {
  Map state = {};
  Uint8List? verificationImage;
  bool imageUnavailable = false;
  String? error;
  Timer? timer;
  int generation = 0;
  bool loading = false;
  String? owner;
  bool duplicates = false;
  int serial = 0;
  bool get authorizing => owner != null || state['pending'] == true;
  String tr(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    run('status');
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    generation++;
    if (authorizing) unawaited(_cancelPending(state, owner));
    _clearImage();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _schedulePoll();

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _schedulePoll();
  }

  void _schedulePoll() {
    timer?.cancel();
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (ModalRoute.isCurrentOf(context) != false &&
        TickerMode.valuesOf(context).enabled &&
        state['pending'] == true &&
        (lifecycle == null || lifecycle == AppLifecycleState.resumed)) {
      timer = Timer(Duration(seconds: error == null ? 2 : 5), () => run('poll'));
    }
  }

  void _clearImage() {
    final bytes = verificationImage;
    verificationImage = null;
    if (bytes != null) unawaited(MemoryImage(bytes).evict());
  }

  Future<void> _cancelPending(Map attempt, String? request) async {
    try {
      await accountCall('cancel', {'epoch': attempt['epoch'], 'userCode': attempt['userCode'], 'owner': request});
    } on PlatformException {
      // A superseded request cannot cancel a different grant.
    }
  }

  Future<void> leaveGrant() async {
    if (!authorizing) return;
    final round = ++generation;
    final cancel = _cancelPending(state, owner);
    timer?.cancel();
    setState(() {
      state = {};
      owner = null;
      loading = true;
      error = null;
      _clearImage();
      imageUnavailable = false;
    });
    await cancel;
    if (mounted && round == generation) {
      loading = false;
      await run('status');
    }
  }

  Future<void> remark(Map row) async {
    String text = row['remark'] as String? ?? '';
    final value = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('本机备注', 'Local label')),
        content: TextFormField(
          initialValue: text,
          maxLength: 48,
          autofocus: true,
          onChanged: (s) => text = s,
          decoration: InputDecoration(hintText: tr('留空恢复昵称', 'Clear to use nickname')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, text.trim()), child: Text(tr('保存', 'Save'))),
        ],
      ),
    );
    if (mounted && value != null) await run('remark', {'id': row['id'], 'remark': value});
  }

  Future<void> _resolveNames(int round, {required bool refresh}) async {
    for (final row in (state['profiles'] as List? ?? []).whereType<Map>()) {
      if (!mounted || round != generation) return;
      if (row['valid'] != true || !(row['unresolved'] == true || (refresh && row['unresolved'] == false))) continue;
      try {
        final result = await accountCall('identify', {'epoch': state['epoch'], 'id': row['id'], 'force': refresh});
        if (!mounted || round != generation || result is! Map) return;
        setState(() => state = result);
      } on PlatformException catch (e) {
        if (mounted && round == generation && const ['STALE', 'invalid_grant', 'LOGIN_REQUIRED'].contains(e.code)) {
          try {
            final latest = await accountCall('status');
            if (mounted && round == generation && latest is Map) setState(() => state = latest);
          } on PlatformException {
            /* Keep the last available list. */
          }
          return;
        }
      }
    }
  }

  Future<void> run(String op, [Map<String, dynamic> args = const {}]) async {
    if (loading) return;
    final start = op == 'login' || op == 'link';
    if (start) owner = '${identityHashCode(this)}-${DateTime.now().microsecondsSinceEpoch}-${++serial}';
    final request = owner;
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
        'owner': request,
        ...args,
      });
      if ((!mounted || round != generation) && start && result is Map && result['pending'] == true) {
        await _cancelPending(result, request);
      }
      if (!mounted || round != generation) return;
      if (op == 'verificationImage' && result is Uint8List) {
        verificationImage = result;
        imageUnavailable = false;
      } else if (result is Map) {
        state = result;
        if (result['revoked'] == false) {
          error = tr('本机已退出，远端撤销未确认。', 'Signed out locally. Remote revocation unconfirmed.');
        }
      } else if (op == 'logout' || op == 'cancel') {
        state = {};
        if (result == false) error = tr('本机已退出，远端撤销未确认。', 'Signed out locally. Remote revocation unconfirmed.');
      }
    } on PlatformException catch (e) {
      if (!mounted || round != generation) return;
      if (op == 'verificationImage') imageUnavailable = true;
      error = switch (e.code) {
        'ACCOUNT_LIMIT' => tr('最多保留八条记录，请手动移除后重试', 'Eight records maximum. Remove one before adding another.'),
        'access_denied' => tr('授权已拒绝', 'Authorization denied'),
        'expired_token' => tr('授权码已过期，请重新登录', 'Code expired. Sign in again.'),
        'STALE' => tr('账号已变更，请刷新页面。', 'Account changed. Refresh this page.'),
        'invalid_grant' => tr('登录已过期，请重新登录', 'Session expired. Sign in again.'),
        'invalid_client' ||
        'unauthorized_client' ||
        'unsupported_grant_type' => tr('官方服务未接受此客户端的设备授权请求', 'Device authorization unavailable for this client'),
        _ => tr('无法确认账号状态，请检查网络后刷新。', 'Check your connection and refresh.'),
      };
      if (authorizing && op != 'verificationImage') {
        await _cancelPending(state, request);
        if (!mounted || round != generation) return;
        state = {};
        owner = null;
      }
      if (start ||
          op == 'poll' ||
          op == 'open' ||
          const ['invalid_grant', 'expired_token', 'LOGIN_REQUIRED', 'STALE'].contains(e.code)) {
        try {
          final next = await accountCall('status');
          if (mounted && round == generation && next is Map) state = next;
        } catch (_) {}
      }
    } finally {
      if (mounted && round == generation) {
        if (state['pending'] != true || previousCode != state['userCode'] || previousEpoch != state['epoch']) {
          _clearImage();
          imageUnavailable = false;
        }
        if (state['pending'] != true) owner = null;
        _schedulePoll();
        setState(() => loading = false);
        if (op == 'status' && state['pending'] != true && error == null) {
          unawaited(_resolveNames(round, refresh: args['refreshNames'] == true));
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final pending = state['pending'] == true, signed = state['authenticated'] == true;
    final expired = !signed && !pending && (state['active'] as String? ?? '').isNotEmpty;
    final rows = (state['profiles'] as List? ?? []).whereType<Map>();
    final count = rows.where((r) => r['duplicate'] == true).length;
    return PopScope(
      canPop: !authorizing,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && authorizing) unawaited(leaveGrant());
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(tr('账号与凭据', 'Accounts and credentials')),
          actions: [
            IconButton(
              onPressed: loading || authorizing ? null : () => run('status', {'refreshNames': true}),
              icon: const Icon(Icons.refresh),
              tooltip: tr('刷新状态', 'Refresh'),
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
                    title: Text(tr('MiniMax 账号 · 中国区', 'MiniMax account · China')),
                    subtitle: Text(
                      signed
                          ? "${state['activeName'] ?? ''} · ${tr('订阅账号', 'Subscription account')}"
                          : tr(
                              '通过官方网页授权，Bunny 不收集密码',
                              'Authorize on the official site. Bunny never receives your password.',
                            ),
                    ),
                  ),
                  if (error != null) ListTile(title: Text(error!)),
                  if (authorizing && !pending)
                    TextButton(onPressed: leaveGrant, child: Text(tr('取消授权', 'Cancel authorization')))
                  else if (pending) ...[
                    SelectableText(state['userCode'], style: Theme.of(context).textTheme.headlineSmall),
                    Text(
                      state['linking'] == true
                          ? tr(
                              '正在授权 MMX CLI。请在网页核对账号，媒体可能单独计费。',
                              'Check your MMX account on the official site. Media may incur separate charges.',
                            )
                          : tr('请核对网页显示的授权码，完成后返回 Bunny。', 'Check the code on the official site and return here.'),
                    ),
                    FilledButton(
                      onPressed: loading ? null : () => run('open'),
                      child: Text(tr('打开官方授权网页', 'Open authorization website')),
                    ),
                    if (verificationImage == null) ...[
                      Text(tr('验证码加载不出来？可用自己的手机扫码授权。', 'You can also scan a QR code with your phone.')),
                      OutlinedButton.icon(
                        icon: const Icon(Icons.qr_code),
                        onPressed: loading ? null : () => run('verificationImage'),
                        label: Text(tr('用手机扫码登录', 'Sign in with QR code')),
                      ),
                      if (imageUnavailable)
                        Text(tr('暂时无法生成二维码，请使用官方授权网页。', 'QR unavailable. Use the official website.')),
                    ] else ...[
                      Image.memory(
                        verificationImage!,
                        width: 224,
                        height: 224,
                        filterQuality: FilterQuality.none,
                        semanticLabel: tr('MiniMax 官方授权二维码', 'MiniMax authorization QR code'),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Text(
                          tr(
                            '用自己的手机扫码，核对上方授权码，在官网完成验证。请勿分享二维码。此页会自动更新。',
                            'Scan privately, check the code and confirm on the website. Do not share this QR code.',
                          ),
                        ),
                      ),
                    ],
                    TextButton(onPressed: leaveGrant, child: Text(tr('取消登录，返回账号列表', 'Cancel and return to accounts'))),
                  ] else if (expired) ...[
                    ListTile(title: Text(tr('登录已失效，请重新登录', 'Session expired. Sign in again.'))),
                    FilledButton(
                      onPressed: loading ? null : () => run('login'),
                      child: Text(tr('重新登录', 'Sign in again')),
                    ),
                    for (final row in (state['profiles'] as List? ?? []).whereType<Map>())
                      if (row['valid'] == true)
                        TextButton(
                          onPressed: loading ? null : () => run('switch', {'id': row['id']}),
                          child: Text("${tr('切换到', 'Switch to')} ${row['name']}"),
                        ),
                    TextButton(
                      onPressed: loading ? null : () => run('logout'),
                      child: Text(tr('移除失效记录', 'Remove expired record')),
                    ),
                  ] else if (signed || (error != null && state['epoch'] == null)) ...[
                    if (!signed)
                      TextButton(onPressed: loading ? null : () => run('status'), child: Text(tr('重试', 'Retry'))),
                    if (signed)
                      TextButton(
                        onPressed: loading ? null : () => run('logout'),
                        child: Text(tr('退出并清除本机登录', 'Sign out and remove this login')),
                      ),
                  ] else
                    FilledButton(
                      onPressed: loading ? null : () => run('login'),
                      child: Text(tr('登录 MiniMax', 'Sign in to MiniMax')),
                    ),
                ],
              ),
            ),
            if (signed && !authorizing) ...[
              if (count > 0)
                ListTile(
                  title: Text(tr('同一账号的重复登录 · $count', 'Duplicate logins · $count')),
                  subtitle: Text(tr('保留每条授权和绑定，展开后可切换处理', 'Each grant stays separate. Expand to switch and manage.')),
                  trailing: Icon(duplicates ? Icons.expand_less : Icons.expand_more),
                  onTap: () => setState(() => duplicates = !duplicates),
                ),
              for (final row in rows.where((r) => duplicates || r['duplicate'] != true))
                ListTile(
                  leading: Icon(row['id'] == state['active'] ? Icons.check_circle : Icons.account_circle_outlined),
                  trailing: IconButton(
                    tooltip: tr('本机备注', 'Local label'),
                    icon: const Icon(Icons.edit_outlined),
                    onPressed: loading ? null : () => remark(row),
                  ),
                  title: Text(
                    row['localName'] != null && row['localName'] != row['name']
                        ? "${row['name']} · ${row['localName']}"
                        : row['name'],
                  ),
                  subtitle: Text(
                    row['valid'] != true
                        ? tr('授权过期，请移除后重新添加', 'Authorization expired')
                        : row['duplicate'] == true
                        ? tr('同一账号的重复登录 · 保留独立绑定', 'Duplicate login · separate bindings')
                        : row['id'] == state['active']
                        ? tr('当前账号', 'Current account')
                        : tr('点按切换', 'Tap to switch'),
                  ),
                  onTap: loading || row['id'] == state['active'] ? null : () => run('switch', {'id': row['id']}),
                ),

              ListTile(
                leading: const Icon(Icons.person_add_alt),
                title: Text(
                  rows.length < 8
                      ? tr('添加 MiniMax 账号', 'Add MiniMax account')
                      : tr('已达上限，仅可重新授权已有账号', 'Limit reached · reauthorize existing accounts'),
                ),
                onTap: loading ? null : () => run('login'),
              ),
              if (state['epoch'] != null)
                ListTile(
                  leading: const Icon(Icons.pie_chart_outline),
                  title: Text(tr('余额、用量与签到', 'Balance, usage and daily check-in')),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: loading
                      ? null
                      : () async {
                          await Navigator.push(
                            context,
                            BunnySlideRoute<void>.settings(builder: (_) => SubscriptionUsage(epoch: state['epoch'])),
                          );
                          if (mounted) await run('status');
                        },
                ),
              SwitchListTile(
                title: Text(tr('在模型选择器中显示订阅模型', 'Show subscription models')),
                subtitle: Text(
                  tr(
                    'Token Plan / M Plan 按账号权益计费。更改立即生效，进行中的任务不受影响。',
                    'Token Plan / M Plan usage depends on your subscription. Changes apply immediately without interrupting running tasks.',
                  ),
                ),
                value: state['models'] == true,
                onChanged: loading ? null : (v) => run('models', {'enabled': v}),
              ),
              if (state['canAuto'] != false && (state['profiles'] as List? ?? []).length > 1)
                SwitchListTile(
                  title: Text(tr('额度不足时自动切换', 'Switch on quota exhaustion')),
                  subtitle: Text(
                    tr(
                      '仅订阅模型明确拒绝时，按列表顺序将本次请求发往其他已登录账号。成功后更改当前账号，可能消耗其额度。',
                      'Retry with a different signed-in account only on explicit quota rejection. Success changes the active account and can use its allowance.',
                    ),
                  ),
                  value: state['auto'] == true,
                  onChanged: loading ? null : (v) => run('auto', {'enabled': v}),
                ),
              ListTile(
                leading: const Icon(Icons.mic_none),
                title: Text(
                  state['media'] == true
                      ? tr('解除本机 MMX 授权', 'Unlink MMX')
                      : tr('授权 MMX 与语音识别', 'Authorize MMX and transcription'),
                ),
                subtitle: Text(
                  state['media'] == true
                      ? tr(
                          '默认跟随当前账号，单独配置的 Key 或关闭选项优先。',
                          'Follows this account unless disabled or a custom key is selected.',
                        )
                      : tr(
                          '使用独立网页授权，核对登录账号。无需手填 API Key。',
                          'Separate web authorization required. Confirm the account. No API key needed.',
                        ),
                ),
                onTap: loading ? null : () => run(state['media'] == true ? 'unlink' : 'link'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

Widget mobileMarket(MobileAdmin admin) => BunnyMarketPage(
  importPage: (mode) => GitImportPage(admin: admin, mode: mode),
  admin: admin,
  skills: (_) => MobileSkills(admin: admin),
  localFirst: true,
  accountPage: (_) => const MobileAccountPage(),
  servicePage: (plugin, id) => Scaffold(
    appBar: AppBar(title: const Text('连接器')),
    body: SafeArea(child: MobileMcpPage(admin: admin, plugin: plugin, serviceId: id)),
  ),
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
  bool busy = false, viewing = false;
  String? error;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([Future<void> Function()? action, bool refresh = true]) async {
    if (busy) return;
    setState(() {
      busy = true;
      viewing = !refresh;
      error = null;
    });
    final writing = action != null && refresh;
    if (writing) const PluginWrite(true).dispatch(context);
    try {
      if (action != null) {
        await action();
        if (!mounted) return;
        if (!refresh) return;
      }
      final data = await widget.admin.request('skills');
      if (!mounted) return;
      items = data['items'];
      broken = data['broken'];
    } catch (e) {
      if (!mounted) return;
      error = e.toString().contains('CONFLICT') ? '技能重名，请先删除旧版本。' : '操作失败，请检查 SKILL.md 格式、名称和大小。';
    } finally {
      if (mounted && writing) const PluginWrite(false).dispatch(context);
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> inspect(Map s) async {
    final data = await widget.admin.request('view', {'name': s['name'], 'id': s['id']});
    if (!mounted || ModalRoute.of(context)?.isCurrent == false) return;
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
            true &&
        mounted) {
      await widget.admin.request('delete', {'id': id});
    }
  }

  @override
  Widget build(BuildContext context) => ListView.builder(
    key: const PageStorageKey('plugins.skills'),
    padding: const EdgeInsets.all(16),
    itemCount: items.length + 1,
    itemBuilder: (_, index) {
      if (index == 0) {
        return Column(
          children: [
            ListTile(
              leading: const Icon(Icons.upload_file),
              title: const Text('导入 SKILL.md'),
              subtitle: const Text('最多 128 KiB · 导入后默认关闭，仅启用可信内容'),
              onTap: busy
                  ? null
                  : () => load(() async {
                      final data = await widget.admin.pick(true);
                      if (data == null || !context.mounted) return;
                      final scope = await showDialog<String>(
                        context: context,
                        builder: (ctx) => SimpleDialog(
                          title: const Text('技能适用范围'),
                          children: [
                            for (final entry in const {
                              'global': '全部会话',
                              'assistant': '仅 Bunny 主聊',
                              'task': '仅任务会话',
                            }.entries)
                              SimpleDialogOption(
                                onPressed: () => Navigator.pop(ctx, entry.key),
                                child: Text(entry.value),
                              ),
                          ],
                        ),
                      );
                      if (scope != null && mounted) {
                        await widget.admin.request('install', {
                          'kind': 'user',
                          if (scope != 'global') 'scope': scope,
                          'bytes': base64Encode(data),
                        });
                      }
                    }),
            ),
            if (busy && !viewing && ModalRoute.isCurrentOf(context) != false) const LinearProgressIndicator(),
            if (error != null) ListTile(title: Text(error!), onTap: () => load()),
            for (final id in broken)
              ListTile(
                title: Text('$id · 完整性检查失败'),
                trailing: IconButton(
                  icon: const Icon(Icons.delete_outline),
                  onPressed: busy ? null : () => load(() => remove(id)),
                ),
              ),
            if (!busy && error == null && items.isEmpty && broken.isEmpty)
              const Text('暂无技能，可导入 SKILL.md 或安装含 Skills 的插件'),
          ],
        );
      }
      final s = items[index - 1];
      final compact = MediaQuery.sizeOf(context).width < 360 || MediaQuery.textScalerOf(context).scale(14) > 19;
      final controls = Row(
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
      );
      return Card(
        margin: const EdgeInsets.only(top: 8),
        child: ListTile(
          title: Text(s['name']),
          subtitle: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${switch (s['source']) {
                  'builtin' => '内置',
                  'user' => switch (s['scope']) {
                    'assistant' => '仅主聊',
                    'task' => '仅任务',
                    _ => '全局导入',
                  },
                  _ => s['parentEnabled'] == true ? '插件提供' : '请先启用插件',
                }} · ${s['description']}',
              ),
              if (compact) controls,
            ],
          ),
          onTap: busy ? null : () => load(() => inspect(s), false),
          trailing: compact ? null : controls,
        ),
      );
    },
  );
}
