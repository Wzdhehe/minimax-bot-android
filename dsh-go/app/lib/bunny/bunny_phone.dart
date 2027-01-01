// SPDX-License-Identifier: AGPL-3.0-only
import 'bunny_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class BunnyPhone {
  // Suppress unsolicited foreground dialogs only. Timeline cards stay actionable.
  static bool overlayVisible = false;
  static Future<bool> ownsOverlay() async {
    if (!overlayVisible) return false;
    try {
      final result = await channel.invokeMapMethod('phoneState');
      overlayVisible = result?['overlayOpen'] == true;
    } on Exception {
      return true;
    }
    return overlayVisible;
  }

  static bool ordinary(String text, Map state) {
    if (state['overlayOpen'] == true || state['version'] == null || state['enabled'] != true || state['connected'] != true || state['busy'] != false ||
        state['app'] is! String || text.length > 490) {
      return false;
    }
    final lines = text.split('\n');
    if (lines.length < 2 || lines.length > 10 ||
        lines.removeLast() != '本次将打开应用并向当前会话模型提供可见文字。只允许这一次？') {
      return false;
    }
    final header = lines.removeAt(0).split(' · ');
    if (header.length != 3 || header[0] != 'Phone Use' || header[1] != state['app'] ||
        !const {'observe','act','apply','watch'}.contains(header[2]) ||
        (header[2]=='observe') != lines.isEmpty) {
      return false;
    }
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
                  : (zh ? '请检查插件、应用限制和无障碍权限。' : 'Check the plugin, app restrictions and accessibility access.'),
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
                  '停止接管。禁用列表与会话记录会保留。',
                  'Stop control. Your blocked list and chat history will remain.',
                )
              : t(
                  '授权后可读取当前未被禁止的应用的文字、点击、长按、填写和滚动。长按、横向滚动和滚动查找需确认。主聊需逐批确认，任务中普通查看、滚动和搜索可自动执行。截图外发需确认。文字可能留在会话记录。Android 14 及以上的图片输入模型还会收到该窗口截图，本批内不逐张询问。请避开隐私内容，可随时点浮窗停止。',
                  'Main chat asks per plan. Long presses, horizontal scrolling and scroll-to-find require confirmation. Tasks can automate reading, vertical scrolling and search in non-blocked apps. Sharing screenshots requires approval. Labels can remain in history. On Android 14+, image-capable models may receive window screenshots within the approved plan without further prompts. Avoid private data. Tap Stop to interrupt.',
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
    await Navigator.of(context).push(BunnySlideRoute<void>.settings(builder: (_) => const _BlockedApps()));
    if (mounted) await call('phoneState');
  }

  Widget blockedTile() {
    final count = (state?['blocked'] as List?)?.length ?? 0;
    return ListTile(
      key: const Key('phone.restrictions'),
      leading: const Icon(Icons.block_rounded, size: 21),
      title: Text(t('禁止使用的应用', 'Blocked apps')),
      subtitle: Text(t('已手动禁止 $count 个 · 系统保护另列', '$count manually blocked · Built-in protection')),
      trailing: const Icon(Icons.chevron_right),
      onTap: busy ? null : restrictions,
    );
  }

  @override
  Widget build(BuildContext context) {
    final installed = state?['version'] != null;
    final enabled = state?['enabled'] == true;
    final connected = state?['connected'] == true;
    final color = Theme.of(context).colorScheme;
    final ready = enabled && connected;
    Widget controls() {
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
                key: widget.embedded ? const Key('bunny.preferences.phone') : const Key('phone.switch'),
                secondary: const Icon(Icons.touch_app_outlined, size: 22),
                title: Text(t('允许操作手机', 'Allow device control')),
                subtitle: Text(
                  enabled
                      ? t('遵循操作审批和系统保护限制', 'Subject to action approvals and system protections')
                      : t('已关闭 · 开启后主聊和任务均可使用', 'Off · Available for main chat and tasks when enabled'),
                ),
                value: enabled,
                onChanged: busy ? null : (v) => v ? confirm(false) : call('phoneEnable', {'on': false}),
              ),
              if (failed) Text(t('未能更新，请重试', 'Could not update. Try again.'), style: TextStyle(color: color.error)),
              if (state?['pointerAnimation'] is bool && state?['pointerSpeed'] is int)
                ...pointerControls(state!['pointerAnimation'] as bool, state!['pointerSpeed'] as int),
              if (state?['skyOptions'] case final List options when !widget.embedded && options.isNotEmpty)
                ListTile(
                  key: const Key('sky.model'),
                  title: Text(t('模型与思考','Model and thinking')),
                  subtitle: Text(state?['skyModel'] as String? ?? 'Skydive'),
                  onTap: busy ? null : () async {
                    final session = state?['overlaySession'];
                    final item = await showModalBottomSheet<Map>(context: context,
                      useSafeArea: true, builder: (c) => ListView(
                        children: [for (final option in options.whereType<Map>())
                          ListTile(title: Text(option['label'] as String),
                            subtitle: Text(option['effort'] as String? ?? t('默认','Default')),
                            onTap: () => Navigator.pop(c, option))],
                      ));
                    if (mounted && session is String && item != null) {
                      await call('phoneSkySelect', {'sessionId': session, 'option': item});
                    }
                  },
                ),
              blockedTile(),
              if (enabled) ...[
                ListTile(
                  leading: const Icon(Icons.accessibility_new_rounded, size: 21),
                  title: Text(t('系统无障碍服务', 'Accessibility service')),
                  subtitle: Text(connected ? t('已连接', 'Connected') : t('在系统设置中开启', 'Enable in system settings')),
                  trailing: const Icon(Icons.open_in_new_rounded, size: 20),
                  onTap: busy ? null : () => call('phoneAccess'),
                ),
              ],
              if (state?['busy'] == true)
                TextButton(onPressed: () => call('phoneStop'), child: Text(t('暂停动作','Pause actions'))),
              ListTile(
                key: const Key('sky.ocr'),
                title: Text(t('内置文字识别','Built-in text recognition')),
                subtitle: Text(t('Android 14 及以上按需识别已授权窗口。授权画面及识别文字可发送给所选视觉模型。',
                    'On Android 14+, authorized windows can be read on demand. Their images and recognized text may be sent to your selected vision model.')),
              ),
              TextButton(
                onPressed: busy ? null : () => installed ? confirm(true) : call('phoneInstall'),
                child: Text(installed ? t('卸载插件','Uninstall plugin') : t('安装插件','Install plugin')),
              ),
            ],
          ),
        ),
      );
    }
    if (widget.embedded) return controls();
    return Scaffold(
      appBar: AppBar(title: const Text('Skydive')),
      body: SafeArea(child: SingleChildScrollView(child: Column(children: [
        if (installed) Text(ready ? t('可用于主聊与任务','Ready for chat and tasks')
            : enabled ? t('等待授权','Setup required') : t('已停用','Disabled')),
        controls(),
      ]))),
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
  final icons = <String, Future<Uint8List?>>{};
  Future<Uint8List?> icon(String pkg) {
    if (icons.length >= 48 && !icons.containsKey(pkg)) icons.remove(icons.keys.first);
    return icons.putIfAbsent(pkg, () => BunnyPhone.channel.invokeMethod<Uint8List>('phoneIcon', {'app': pkg}));
  }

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
    final locked = <Map>[], manual = <Map>[], available = <Map>[];
    for (final app in apps ?? const <Map>[]) {
      if (query.isNotEmpty && !'${app['name']} ${app['package']}'.toLowerCase().contains(query)) continue;
      final group = app['locked'] == true ? locked : app['blocked'] == true ? manual : available;
      group.add(app);
    }
    Widget group(String name, List<Map> rows) {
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
              leading: const Icon(Icons.shield_outlined),
              key: Key('phone.locked.$pkg'),
              title: title,
              subtitle: subtitle,
              trailing: Icon(Icons.lock_outline_rounded, semanticLabel: t('始终禁止', 'Always blocked')),
            );
          }
          return SwitchListTile.adaptive(
            key: Key('phone.block.$pkg'),
            secondary: SizedBox.square(
              dimension: 36,
              child: FutureBuilder<Uint8List?>(
                key: ValueKey(pkg),
                future: icon(pkg),
                builder: (_, snapshot) {
                  const fallback = Icon(Icons.apps_rounded);
                  final data = snapshot.data;
                  return data == null ? fallback : Image.memory(data, errorBuilder: (_, _, _) => fallback);
                },
              ),
            ),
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
        resizeToAvoidBottomInset: false,
        appBar: AppBar(title: Text(t('禁止使用的应用', 'Blocked apps'))),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 680),
              child: CustomScrollView(
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                slivers: [
                  SliverToBoxAdapter(
                    child: Padding(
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
                  ),
                  if (writing != null) const SliverToBoxAdapter(child: LinearProgressIndicator()),
                  if (query.isEmpty)
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 20),
                        child: Text(
                          t(
                            '普通应用默认允许，打开开关即禁止。两种模式共用此设置。系统保护不可关闭，金融应用识别可能有遗漏。',
                            'Ordinary apps are allowed by default. Switch on to block in both modes. System protections cannot be disabled. Finance detection is imperfect.',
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
                  else if (locked.isEmpty && manual.isEmpty && available.isEmpty)
                    SliverToBoxAdapter(child: ListTile(title: Text(t('没有匹配的应用', 'No matching apps'))))
                  else ...[
                    group(t('已禁止', 'Blocked by you'), manual),
                    group(t('系统保护 · 不可关闭', 'Always blocked'), locked),
                    group(t('普通应用', 'Other apps'), available),
                  ],
                  SliverToBoxAdapter(child: SizedBox(height: 24 + MediaQuery.viewInsetsOf(context).bottom)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class BunnySkyLaunch extends StatefulWidget {
  const BunnySkyLaunch({super.key, required this.open, required this.settings});
  final Future<void> Function() open;
  final Future<void> Function(BuildContext) settings;
  @override
  State<BunnySkyLaunch> createState() => _SkyLaunchState();
}

class _SkyLaunchState extends State<BunnySkyLaunch> with WidgetsBindingObserver {
  Map? state;
  String? problem;
  bool busy = false, failed = false;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState value) {
    if (value == AppLifecycleState.resumed) refresh();
  }

  Future<void> refresh([Future<void> Function()? action]) async {
    if (busy || !mounted) return;
    setState(() { busy = true; failed = false; problem = null; });
    try {
      await action?.call();
      if (mounted) {
        final next = await BunnyPhone.channel.invokeMapMethod('phoneState');
        if (!mounted) return;
        state = next;
        BunnyPhone.overlayVisible = state?['overlayOpen'] == true;
      }
    } on PlatformException catch (e) {
      failed = true;
      problem = e.code;
    } on StateError {
      failed = true;
    } on Exception {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    String t(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
    final enabled = state?['enabled'] == true;
    final connected = state?['connected'] == true;
    final opened = state?['overlayOpen'] == true;
    final ready = enabled && connected;
    return Scaffold(
      appBar: AppBar(title: const Text('Skydive')),
      body: SafeArea(child: ListView(padding: const EdgeInsets.all(20), children: [
        ListTile(
          leading: const Icon(Icons.accessibility_new),
          title: Text(!enabled ? t('需开启手机操作','Enable device control')
              : !connected ? t('需无障碍授权','Accessibility access required')
              : t('无障碍服务已连接','Accessibility connected')),
          subtitle: Text(t('开窗不会开启麦克风。禁止使用的应用和系统保护页面不可操作。',
              'Opening keeps the microphone off. Blocked apps and protected screens are off limits.')),
        ),
        if (failed) Text(switch (problem) {
          'sky_disconnected' => t('无障碍服务已断开，请重新连接','Reconnect accessibility'),
          'sky_busy' => t('已有手机操作正在进行','Device control is busy'),
          'sky_locked' => t('请解锁后重试','Unlock and retry'),
          'sky_background' => t('请返回 Bunny 后重试','Return to Bunny and retry'),
          'sky_disabled' => t('请先开启手机操作','Enable device control first'),
          _ => t('未能打开无障碍悬浮窗，请检查服务连接后重试','Check accessibility and retry'),
        }),
        FilledButton(
          key: const Key('sky.launch.open'),
          onPressed: busy ? null : () => refresh(ready ? widget.open : enabled && !connected
              ? () => BunnyPhone.channel.invokeMethod<void>('phoneAccess')
              : () => widget.settings(context)),
          child: Text(!ready ? enabled && !connected ? t('打开无障碍设置','Open accessibility settings') : t('前往设置','Set up')
              : opened ? t('返回原窗口','Return to overlay') : t('打开悬浮窗','Open overlay')),
        ),
        if (opened && state?['duplex'] == true) TextButton(
          key: const Key('sky.launch.duplexPermission'),
          onPressed: busy ? null : () => refresh(() async {
            final ok = await const MethodChannel('bunny/skydive')
                .invokeMethod<bool>('prepareVoice', {'sessionId': state?['overlaySession']});
            if (!context.mounted) return;
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok == true
                ? t('请在 30 秒内点击开始全双工会话', 'Start within 30 seconds.')
                : t('请授权麦克风后重新准备', 'Grant microphone access and prepare again.'))));
          }),
          child: Text(t('准备全双工（不开麦、不连接）', 'Prepare duplex without recording or connecting')),
        ),
        if (opened && state?['duplex'] != true) TextButton(
          key: const Key('sky.launch.prepareVoice'),
          onPressed: busy ? null : () => refresh(() async {
            final ok = await const MethodChannel('bunny/skydive')
                .invokeMethod<bool>('prepareVoice', {'sessionId': state?['overlaySession']});
            if (!context.mounted) return;
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok == true
                ? t('请在 15 秒内按住说话', 'Hold to talk within 15 seconds.')
                : t('请检查麦克风授权后重试，或使用文字', 'Check microphone access and retry, or type instead.'))));
          }),
          child: Text(t('准备跨应用录音（不开麦）', 'Prepare voice access without recording')),
        ),
        if (opened) TextButton(
          onPressed: busy ? null : () => refresh(() => const MethodChannel('bunny/skydive')
              .invokeMethod<void>('collapse', {'sessionId':state?['overlaySession']})),
          child: Text(t('收起悬浮窗','Collapse overlay')),
        ),
        TextButton(key: const Key('sky.launch.settings'),
          onPressed: busy ? null : () async { await widget.settings(context); await refresh(); },
          child: Text(t('Skydive 设置','Skydive settings'))),
      ])),
    );
  }
}
