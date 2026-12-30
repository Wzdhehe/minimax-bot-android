// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class BunnyPhone {
  static bool ordinary(String text, Map state) {
    if (state['version'] == null || state['enabled'] != true || state['connected'] != true || state['busy'] != false ||
        state['app'] is! String || text.length > 490) return false;
    final lines = text.split('\n');
    if (lines.length < 2 || lines.length > 10 ||
        lines.removeLast() != '本次将打开应用并向当前会话模型提供可见文字。只允许这一次？') return false;
    final header = lines.removeAt(0).split(' · ');
    if (header.length != 3 || header[0] != 'Phone Use' || header[1] != state['app'] ||
        !const {'observe','act','apply','watch'}.contains(header[2]) ||
        (header[2]=='observe') != lines.isEmpty) return false;
    final safe = RegExp(r'^(?:(?:滚动「(?:up|down)」)|(?:等待|核对)「[^「」]+」|点击「(?:搜索|查找|返回|下一页|上一页|更多|首页|Search|Find|Back|Next|Previous|Home)」|填入「(?:搜索|查找|Search|Find)」 ←「[^「」]+」)$',caseSensitive:false);
    final sensitive = RegExp(r'登录|验证码|密码|付款|支付|转账|授权|发送|提交|删除|购买|login|sign.in|password|passcode|verify|payment|checkout|submit|delete|otp',caseSensitive:false);
    for (var i=0;i<lines.length;i++) {
      if (!lines[i].startsWith('${i+1}. ') || !safe.hasMatch(lines[i].substring(3)) || sensitive.hasMatch(lines[i])) return false;
    }
    return true;
  }

  static Future<bool> automatic(String text) async {
    try {
      final state = await channel.invokeMapMethod('phoneState');
      return state != null && ordinary(text,state);
    } catch (_) {
      return false;
    }
  }

  static const channel = MethodChannel('minimax/bot-settings');

  static Future<void> submitOnce(
    BuildContext context,
    String id,
    String question,
    bool Function() valid,
    Future<void> Function() submit,
  ) async {
    if (!valid()) throw StateError('expired');
    if (!await _approve(context, id, question)) return;
    try {
      if (!valid()) throw StateError('expired');
      await submit();
    } catch (_) {
      // A lost response may follow a successful start. Never stop an active session.
      try {
        await channel.invokeMethod<bool>('phoneRevoke', {'id': id, 'question': question});
      } on Exception {
        // Native expiry is the fallback when the channel is unavailable.
      }
      rethrow;
    }
  }

  static Future<bool> _approve(BuildContext context, String id, String question) async {
    try {
      return await channel.invokeMethod<bool>('phoneApprove', {'id': id, 'question': question}) == true;
    } on PlatformException catch (error) {
      if (context.mounted) {
        final zh = Localizations.localeOf(context).languageCode == 'zh';
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              error.code == 'phone_busy'
                  ? (zh ? '另一会话正在使用手机。请等它结束后再批准。' : 'Phone Use is busy in another session. Approve again when it ends.')
                  : (zh ? '请检查插件、所选应用和无障碍权限。' : 'Check the plugin, selected app and accessibility access.'),
            ),
          ),
        );
      }
      return false;
    }
  }
}

class BunnyPluginsPage extends StatefulWidget {
  const BunnyPluginsPage({super.key, this.embedded = false});
  final bool embedded;
  @override
  State<BunnyPluginsPage> createState() => _PluginsState();
}

class _PluginsState extends State<BunnyPluginsPage> with WidgetsBindingObserver {
  Map<dynamic, dynamic>? state;
  bool busy = false;
  bool failed = false;
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    call('phoneState');
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState value) {
    if (value == AppLifecycleState.resumed) call('phoneState');
  }

  Future<void> call(String method, [Map<String, Object>? data]) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      final next = await BunnyPhone.channel.invokeMapMethod<dynamic, dynamic>(method, data);
      if (mounted) setState(() => state = next);
    } on Exception {
      if (mounted) setState(() => failed = true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  List<Widget> pointerControls(bool animated, int speed) {
    const speeds = {50: '0.5×', 100: '1×', 150: '1.5×', 200: '2×'};
    return [
      SwitchListTile.adaptive(
        key: const Key('skydive.pointer.animation'),
        title: Text(t('指针动画', 'Pointer animation')),
        subtitle: Text(t('仅影响操作提示，不改变手势速度', 'Visual feedback only. Gestures are unchanged.')),
        value: animated,
        onChanged: busy ? null : (v) => call('phonePointer', {'animation': v, 'speed': speed}),
      ),
      ListTile(
        title: Text(t('指针速度', 'Pointer speed')),
        trailing: DropdownButton<int>(
          key: const Key('skydive.pointer.speed'),
          value: speeds.containsKey(speed) ? speed : 100,
          items: [for (final e in speeds.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
          onChanged: busy || !animated ? null : (v) {
            if (v != null) call('phonePointer', {'animation': animated, 'speed': v});
          },
        ),
      ),
    ];
  }

  Future<void> confirm(bool removing) async {
    final install = !removing && state?['version'] == null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          removing
              ? t('卸载 Phone Use？', 'Uninstall Phone Use?')
              : install
              ? t('安装并启用 Phone Use？', 'Install and enable Phone Use?')
              : t('启用 Phone Use？', 'Enable Phone Use?'),
        ),
        content: Text(
          removing
              ? t(
                  '停止接管并清除所选应用。禁用列表与会话记录会保留。',
                  'Stop control and clear the selected app. Your blocked list and chat history will remain.',
                )
              : t(
                  '授权后可读取所选应用的文字、点击、长按、填写和滚动。长按、横向滚动和滚动查找需确认。主聊需逐批确认，任务中普通查看、滚动和搜索可自动执行。截图外发需确认。文字可能留在会话记录。Android 14 及以上的图片输入模型还会收到该窗口截图，本批内不逐张询问。请避开隐私内容，可随时点浮窗停止。',
                  'Main chat asks per plan. Long presses, horizontal scrolling and scroll-to-find require confirmation. Tasks can automate reading, vertical scrolling and search in one app. Sharing screenshots requires approval. Labels can remain in history. On Android 14+, image-capable models may receive window screenshots within the approved plan without further prompts. Avoid private data. Tap Stop to interrupt.',
                ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(t('取消', 'Cancel'))),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(
              removing
                  ? t('卸载', 'Uninstall')
                  : install
                  ? t('安装并启用', 'Install and enable')
                  : t('启用', 'Enable'),
            ),
          ),
        ],
      ),
    );
    if (!mounted || ok != true) return;
    if (install) {
      await call('phoneInstall');
      if (!mounted || failed || state?['version'] == null) return;
    }
    if (mounted) await call(removing ? 'phoneUninstall' : 'phoneEnable', removing ? null : {'on': true});
  }

  Future<void> restrictions() async {
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const _BlockedApps()));
    if (mounted) await call('phoneState');
  }

  Widget allowedTile() {
    final count = (state?['permitted'] as List?)?.length ?? 0;
    return ListTile(
      key: const Key('skydive.allowed'),
      leading: const Icon(Icons.apps_rounded),
      title: Text(t('允许操作的应用', 'Allowed apps')),
      subtitle: Text(t('已添加 $count 个 · 切到未选应用时停止', '$count added · Stops outside allowed apps')),
      trailing: const Icon(Icons.chevron_right),
      onTap: busy ? null : () async {
        await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const _SkyApps()));
        if (mounted) await call('phoneState');
      },
    );
  }

  Widget blockedTile() {
    final count = (state?['blocked'] as List?)?.length ?? 0;
    return ListTile(
      key: const Key('phone.restrictions'),
      leading: const Icon(Icons.block_rounded, size: 21),
      title: Text(t('禁止使用的应用', 'Blocked apps')),
      subtitle: Text(t('已手动禁止 $count 个 · 含系统保护项', '$count manually blocked · Built-in protection')),
      trailing: const Icon(Icons.chevron_right),
      onTap: busy ? null : restrictions,
    );
  }

  Future<void> choose() async {
    List<Map> apps;
    try {
      apps = (await BunnyPhone.channel.invokeListMethod<dynamic>('phoneApps'))!.cast<Map>();
    } on Exception {
      if (mounted) setState(() => failed = true);
      return;
    }
    if (!mounted) return;
    var filter = '';
    final app = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => StatefulBuilder(
        builder: (context, update) {
          final visible = apps.where((a) => '${a['name']} ${a['package']}'.toLowerCase().contains(filter)).toList();
          return Padding(
            padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
            child: FractionallySizedBox(
              heightFactor: .8,
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                    child: TextField(
                      onChanged: (s) => update(() => filter = s.trim().toLowerCase()),
                      decoration: InputDecoration(
                        prefixIcon: const Icon(Icons.search),
                        hintText: t('搜索应用或包名', 'Find an app or package'),
                      ),
                    ),
                  ),
                  if (visible.isEmpty) Text(t('没有可选应用', 'No matching apps')),
                  Expanded(
                    child: ListView.builder(
                      itemCount: visible.length,
                      itemBuilder: (context, i) {
                        final a = visible[i];
                        return ListTile(
                          title: Text(a['name'] as String),
                          subtitle: Text(a['package'] as String),
                          trailing: a['package'] == state?['app'] ? const Icon(Icons.check_rounded) : null,
                          onTap: () => Navigator.pop(context, a['package'] as String),
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
    if (mounted && app != null) await call('phoneSelect', {'app': app});
  }

  @override
  Widget build(BuildContext context) {
    final installed = state?['version'] != null;
    final enabled = state?['enabled'] == true;
    final connected = state?['connected'] == true;
    final selected = state?['app'] as String?;
    final color = Theme.of(context).colorScheme;
    final ready = enabled && connected && selected != null;
    if (widget.embedded) {
      if (state == null) {
        if (!failed) return const SizedBox.shrink();
        return ListTile(
          title: const Text('Skydive'),
          subtitle: Text(t('暂不可用，点按重试', 'Unavailable. Tap to retry')),
          onTap: busy ? null : () => call('phoneState'),
        );
      }
      return Padding(
        padding: const EdgeInsets.only(top: 20),
        child: Material(
          color: color.surfaceContainerLow,
          borderRadius: BorderRadius.circular(22),
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              SwitchListTile.adaptive(
                key: const Key('bunny.preferences.phone'),
                secondary: const Icon(Icons.touch_app_outlined, size: 22),
                title: Text(t('允许操作手机', 'Allow device control')),
                subtitle: Text(
                  enabled
                      ? t('每次使用都要询问，包括完全访问', 'Always ask, even with full access')
                      : t('已关闭 · 开启后主聊和任务均可使用', 'Off · Available for main chat and tasks when enabled'),
                ),
                value: enabled,
                onChanged: busy ? null : (v) => v ? confirm(false) : call('phoneEnable', {'on': false}),
              ),
              if (failed) Text(t('未能更新，请重试', 'Could not update. Try again.'), style: TextStyle(color: color.error)),
              if (state?['pointerAnimation'] is bool && state?['pointerSpeed'] is int)
                ...pointerControls(state!['pointerAnimation'] as bool, state!['pointerSpeed'] as int),
              if (state?['permitted'] is List) allowedTile(),
              blockedTile(),
              if (enabled) ...[
                ListTile(
                  leading: const Icon(Icons.apps_rounded, size: 21),
                  title: Text(state?['permitted'] is List ? t('当前操作目标', 'Current target') : t('允许操作的应用', 'Allowed app')),
                  subtitle: Text(selected ?? t('选择一个应用', 'Choose one app')),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: busy ? null : choose,
                ),
                ListTile(
                  leading: const Icon(Icons.accessibility_new_rounded, size: 21),
                  title: Text(t('系统无障碍服务', 'Accessibility service')),
                  subtitle: Text(connected ? t('已连接', 'Connected') : t('在系统设置中开启', 'Enable in system settings')),
                  trailing: const Icon(Icons.open_in_new_rounded, size: 20),
                  onTap: busy ? null : () => call('phoneAccess'),
                ),
              ],
              ListTile(
                key: const Key('bunny.settings.plugins'),
                leading: const Icon(Icons.extension_outlined, size: 21),
                title: Text(t('手机操控组件', 'Phone control components')),
                trailing: const Icon(Icons.chevron_right),
                onTap: busy
                    ? null
                    : () async {
                        await Navigator.of(context)
                            .push(MaterialPageRoute<void>(builder: (_) => const BunnyPluginsPage()));
                        if (mounted) await call('phoneState');
                      },
              ),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(t('手机操控组件', 'Phone control components')),
        actions: [
          IconButton(
            tooltip: t('刷新', 'Refresh'),
            icon: const Icon(Icons.refresh_rounded),
            onPressed: busy ? null : () => call('phoneState'),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 640),
            child: ListView(
              padding: const EdgeInsets.all(18),
              children: [
                if (busy) const LinearProgressIndicator(),
                if (failed)
                  Text(
                    t('暂时无法连接手机插件，请刷新。', 'Unable to reach Phone Use. Try refreshing.'),
                    style: TextStyle(color: color.error),
                  ),
                if (state != null) ...[
                  Text(t('随应用提供', 'Included with Bunny'), style: Theme.of(context).textTheme.labelLarge),
                  const SizedBox(height: 10),
                  Card(
                    margin: EdgeInsets.zero,
                    elevation: 0,
                    color: color.surfaceContainerLow,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              CircleAvatar(
                                backgroundColor: color.primaryContainer,
                                foregroundColor: color.onPrimaryContainer,
                                child: const Icon(Icons.touch_app_rounded),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text('Phone Use', style: Theme.of(context).textTheme.titleMedium),
                                    Text(
                                      ready
                                          ? t('可在主聊和任务中使用', 'Ready for chat and tasks')
                                          : enabled
                                          ? t('待配置', 'Setup required')
                                          : installed
                                          ? t('已停用', 'Disabled')
                                          : t('未安装', 'Not installed'),
                                      style: TextStyle(color: ready ? color.primary : color.onSurfaceVariant),
                                    ),
                                  ],
                                ),
                              ),
                              if (installed)
                                Semantics(
                                  label: t('启用手机操控', 'Enable Phone Use'),
                                  child: Switch.adaptive(
                                    key: const Key('phone.switch'),
                                    value: enabled,
                                    onChanged: busy
                                        ? null
                                        : (v) => v ? confirm(false) : call('phoneEnable', {'on': false}),
                                  ),
                                ),
                            ],
                          ),
                          const SizedBox(height: 14),
                          Text(
                            t(
                              '主聊和任务均可使用，同一时间限一个会话、一个应用。Android 14 及以上且当前模型支持图片时，经确认可使用窗口截图。',
                              'Main chat and tasks share one app at a time. Screenshots require approval and image input on Android 14+. Other models and devices use labels only.',
                            ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            t(
                              '可手动禁止应用。系统会拦截识别出的登录、银行和金融场景，仍可能漏判。请勿选择含敏感信息的应用。',
                              'Block apps you want to exclude. Sign-in and finance detection can miss sensitive screens. Avoid apps with private data.',
                            ),
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                          if (state?['permitted'] is List) allowedTile(),
                          blockedTile(),
                          if (!installed) ...[
                            const SizedBox(height: 18),
                            FilledButton.tonalIcon(
                              icon: const Icon(Icons.add_rounded),
                              label: Text(t('安装插件', 'Install plugin')),
                              onPressed: busy ? null : () => call('phoneInstall'),
                            ),
                          ] else ...[
                            const Divider(height: 30),
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: const Icon(Icons.apps_rounded),
                              title: Text(state?['permitted'] is List ? t('当前操作目标', 'Current target') : t('允许操作的应用', 'Allowed app')),
                              subtitle: Text(selected ?? t('选择一个应用', 'Choose one app')),
                              trailing: const Icon(Icons.chevron_right),
                              onTap: busy ? null : choose,
                            ),
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: const Icon(Icons.accessibility_new_rounded),
                              title: Text(t('系统无障碍服务', 'Accessibility service')),
                              subtitle: Text(
                                connected
                                    ? t('已连接', 'Connected')
                                    : enabled
                                    ? t('在系统设置中开启 Bunny · Phone Use', 'Enable Bunny · Phone Use in system settings')
                                    : t('请先启用插件', 'Enable the plugin first'),
                              ),
                              trailing: const Icon(Icons.open_in_new_rounded),
                              onTap: busy || !enabled ? null : () => call('phoneAccess'),
                            ),
                            if (state?['busy'] == true)
                              OutlinedButton.icon(
                                icon: const Icon(Icons.stop_rounded),
                                label: Text(t('停止手机操作', 'Stop Phone Use')),
                                onPressed: busy ? null : () => call('phoneStop'),
                              ),
                            Row(
                              children: [
                                Expanded(
                                  child: Text('v${state?['version']}', style: Theme.of(context).textTheme.bodySmall),
                                ),
                                TextButton(
                                  onPressed: busy ? null : () => confirm(true),
                                  child: Text(t('卸载插件', 'Uninstall plugin'), style: TextStyle(color: color.error)),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                  if (installed)
                    Padding(
                      padding: const EdgeInsets.all(12),
                      child: Text(
                        t(
                          '主聊逐批确认。任务可自动查看、上下滚动和搜索。长按、横向滚动和滚动查找需确认。停用后会断开无障碍服务。',
                          'Main chat asks per plan. Tasks may read, scroll vertically and search. Long presses, horizontal scrolling and scroll-to-find require confirmation. Disabling disconnects accessibility.',
                        ),
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _BlockedApps extends StatefulWidget {
  const _BlockedApps();
  @override
  State<_BlockedApps> createState() => _BlockedAppsState();
}

class _BlockedAppsState extends State<_BlockedApps> {
  List<Map>? apps;
  String query = '';
  bool failed = false;
  String? writing;
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() => failed = false);
    try {
      final list = await BunnyPhone.channel.invokeListMethod<dynamic>('phoneRestrictions');
      if (mounted) setState(() => apps = list!.cast<Map>());
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  Future<void> toggle(Map app, bool block) async {
    if (writing != null || app['locked'] == true) return;
    setState(() => writing = app['package'] as String);
    try {
      final result = await BunnyPhone.channel.invokeMapMethod<dynamic, dynamic>('phoneBlock', {
        'app': app['package'],
        'blocked': block,
      });
      final blocked = (result!['blocked'] as List).cast<String>().toSet();
      if (!mounted) return;
      setState(() {
        apps = [
          for (final item in apps!) {...item, 'blocked': blocked.contains(item['package'])},
        ];
      });
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(t('未能保存，请重试', 'Could not save. Try again.'))));
      }
    } finally {
      if (mounted) setState(() => writing = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final filtered = (apps ?? []).where((a) => '${a['name']} ${a['package']}'.toLowerCase().contains(query));
    final locked = filtered.where((a) => a['locked'] == true);
    final manual = filtered.where((a) => a['locked'] != true && a['blocked'] == true);
    final available = filtered.where((a) => a['locked'] != true && a['blocked'] != true);
    Widget group(String name, Iterable<Map> items) {
      final rows = items.toList();
      if (rows.isEmpty) return const SliverToBoxAdapter();
      return SliverList.builder(
        itemCount: rows.length + 1,
        itemBuilder: (context, index) {
          if (index == 0) {
            return Padding(
              padding: const EdgeInsets.fromLTRB(20, 20, 16, 6),
              child: Text(
                '$name · ${rows.length}',
                style: Theme.of(context).textTheme.labelLarge?.copyWith(color: colors.primary),
              ),
            );
          }
          final app = rows[index - 1];
          final pkg = app['package'] as String;
          final title = Text(app['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis);
          final subtitle = Text(pkg, maxLines: 2, overflow: TextOverflow.ellipsis);
          if (app['locked'] == true) {
            return ListTile(
              key: Key('phone.locked.$pkg'),
              title: title,
              subtitle: subtitle,
              trailing: Icon(Icons.lock_outline_rounded, semanticLabel: t('始终禁止', 'Always blocked')),
            );
          }
          return SwitchListTile.adaptive(
            key: Key('phone.block.$pkg'),
            title: title,
            subtitle: subtitle,
            value: app['blocked'] == true,
            onChanged: writing == null ? (value) => toggle(app, value) : null,
          );
        },
      );
    }

    return PopScope(
      canPop: writing == null,
      child: Scaffold(
        appBar: AppBar(title: Text(t('禁止使用的应用', 'Blocked apps'))),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 680),
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                    child: TextField(
                      key: const Key('phone.block.search'),
                      onChanged: (s) => setState(() => query = s.trim().toLowerCase()),
                      decoration: InputDecoration(
                        filled: true,
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(20),
                          borderSide: BorderSide.none,
                        ),
                        prefixIcon: const Icon(Icons.search_rounded),
                        hintText: t('搜索应用或包名', 'Find an app or package'),
                      ),
                    ),
                  ),
                  if (writing != null) const LinearProgressIndicator(),
                  Expanded(
                    child: CustomScrollView(
                      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                      slivers: [
                        SliverToBoxAdapter(
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 20),
                            child: Text(
                              t(
                                '打开下方开关即可禁止操控。禁止当前应用会立即停止接管并取消选择。系统保护项无法解除，金融应用识别可能有遗漏。',
                                'Switch on to block an app. Blocking the selected app stops control and clears the selection. Built-in protections cannot be removed. Finance detection is imperfect.',
                              ),
                              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.onSurfaceVariant),
                            ),
                          ),
                        ),
                        if (failed)
                          SliverToBoxAdapter(
                            child: TextButton(onPressed: load, child: Text(t('加载失败，重试', 'Loading failed. Retry'))),
                          )
                        else if (apps == null)
                          const SliverToBoxAdapter(child: LinearProgressIndicator())
                        else if (filtered.isEmpty)
                          SliverToBoxAdapter(child: ListTile(title: Text(t('没有匹配的应用', 'No matching apps'))))
                        else ...[
                          group(t('手动禁止', 'Blocked by you'), manual),
                          group(t('系统保护 · 始终禁止', 'Always blocked'), locked),
                          group(t('其他应用', 'Other apps'), available),
                          const SliverToBoxAdapter(child: SizedBox(height: 24)),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SkyApps extends StatefulWidget {
  const _SkyApps();
  @override
  State<_SkyApps> createState() => _SkyAppsState();
}

class _SkyAppsState extends State<_SkyApps> {
  String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
  List<Map>? apps;
  bool failed = false;
  bool writing = false;
  String query = '';
  final icons = <String, Future<Uint8List?>>{};

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() => failed = false);
    try {
      final result = await BunnyPhone.channel.invokeListMethod<dynamic>('phoneRestrictions');
      if (mounted) setState(() => apps = result!.cast<Map>());
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  Future<void> toggle(String pkg, bool on) async {
    if (writing) return;
    setState(() => writing = true);
    try {
      final result = await BunnyPhone.channel.invokeMapMethod<dynamic, dynamic>('phoneAllow', {'app': pkg, 'allowed': on});
      final selected = (result!['permitted'] as List).toSet();
      if (mounted) setState(() {
        apps = [for (final item in apps!) {...item, 'permitted': selected.contains(item['package'])}];
      });
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('未能保存，请重试', 'Could not save. Try again.'))));
    } finally {
      if (mounted) setState(() => writing = false);
    }
  }

  Future<Uint8List?> icon(String pkg) {
    if (icons.length >= 48 && !icons.containsKey(pkg)) icons.remove(icons.keys.first);
    return icons.putIfAbsent(pkg, () => BunnyPhone.channel.invokeMethod<Uint8List>('phoneIcon', {'app': pkg}));
  }

  @override
  Widget build(BuildContext context) {
    final rows = (apps ?? []).where((a) =>
      (a['permitted'] == true || (a['locked'] != true && a['blocked'] != true)) &&
      '${a['name']} ${a['package']}'.toLowerCase().contains(query)).toList();
    Widget section(bool selected) {
      final group = rows.where((a) => (a['permitted'] == true) == selected).toList();
      return SliverList.builder(itemCount: group.length + 1, itemBuilder: (context, i) {
        if (i == 0) return Padding(
          padding: const EdgeInsets.fromLTRB(18,20,18,8),
          child: Text(selected ? t('${group.length} 个已添加','${group.length} added') : t('${group.length} 个未添加','${group.length} not added')),
        );
        final app = group[i-1];
        final pkg = app['package'] as String;
        return Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Material(color: Theme.of(context).colorScheme.surfaceContainer,
            borderRadius: BorderRadius.vertical(top: Radius.circular(i == 1 ? 20 : 0), bottom: Radius.circular(i == group.length ? 20 : 0)),
          child: SwitchListTile.adaptive(
            key: ValueKey('skydive.allow.$pkg'),
            secondary: FutureBuilder<Uint8List?>(future: icon(pkg), builder: (_, s) => s.data == null
              ? const SizedBox.square(dimension: 40, child: Icon(Icons.apps))
              : Image.memory(s.data!, width: 40, height: 40, gaplessPlayback: true)),
            title: Text(app['name'] as String),
            subtitle: Text(pkg, overflow: TextOverflow.ellipsis),
            value: selected,
            onChanged: writing ? null : (v) => toggle(pkg, v),
          )),
        );
      });
    }
    return PopScope(canPop: !writing, child: Scaffold(
      appBar: AppBar(title: Text(t('允许操作的应用','Allowed apps'))),
      body: SafeArea(child: CustomScrollView(slivers: [
        SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.symmetric(horizontal: 16),
          child: TextField(decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: t('搜索应用或包名','Search apps or packages')),
            onChanged: (s) => setState(() => query = s.trim().toLowerCase())))),
        if (failed) SliverToBoxAdapter(child: TextButton(onPressed: load,child: Text(t('重试','Retry'))))
        else if (apps == null) const SliverToBoxAdapter(child: LinearProgressIndicator())
        else ...[section(true),section(false)],
      ])),
    ));
  }
}
