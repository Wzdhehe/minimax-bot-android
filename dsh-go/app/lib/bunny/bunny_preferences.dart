// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

enum _Pane { root, chat, execution, storage, diagnostics }

class _BunnyPreferences extends StatefulWidget {
  const _BunnyPreferences({required this.home, this.pane = _Pane.root});
  final _Pane pane;
  final _BunnyHomeState home;

  @override
  State<_BunnyPreferences> createState() => _BunnyPreferencesState();
}

class _BunnyPreferencesState extends State<_BunnyPreferences> with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => widget.pane == _Pane.execution;

  _BunnyHomeState get home => widget.home;
  BunnySettings get prefs => home.settings;
  L10n get l => lookupL10n(Localizations.localeOf(context));
  bool busy = false;
  bool? now;
  int? archive;
  bool readFailed = false;
  Future<String?>? account;
  Future<String?> _accountName() async {
    try {
      final status = await accountCall('status');
      final name = status['activeName'];
      if (status['authenticated'] == true && name is String && name.trim().isNotEmpty) return name.trim();
    } catch (_) {
      // The account route remains available when local status is unavailable.
    }
    return null;
  }

  int? retention;

  @override
  void initState() {
    super.initState();
    switch (widget.pane) {
      case _Pane.root:
        account = _accountName();
      case _Pane.execution:
        unawaited(_readSkydive());
        unawaited(_readPtc());
        unawaited(_read());
      case _Pane.chat:
      case _Pane.storage:
        unawaited(_read());
      case _Pane.diagnostics:
        break;
    }
  }

  bool? skydive;
  bool skydiveFailed = false;

  Future<void> _readSkydive() async {
    if (skydiveFailed) setState(() => skydiveFailed = false);
    try {
      final result = await home._taskCall('spaces', {'op': 'skydive'});
      final enabled = result['skydive'] as bool;
      if (mounted) {
        setState(() {
          skydive = enabled;
          skydiveFailed = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => skydiveFailed = true);
    }
  }

  Future<void> _setSkydive(bool value) => _run(() async {
    try {
      final result = await home._taskCall('spaces', {'op': 'skydive', 'enabled': value});
      if (result['skydive'] != value) throw const FormatException();
      if (mounted) setState(() => skydive = value);
    } catch (_) {
      if (mounted) await _readSkydive();
      rethrow;
    }
  });

  bool? ptc;
  bool ptcFailed = false;

  Future<void> _readPtc() async {
    if (ptcFailed) setState(() => ptcFailed = false);
    try {
      final result = await home._taskCall('spaces', {'op': 'ptc'});
      final enabled = result['ptc'] as bool;
      if (mounted) {
        setState(() {
          ptc = enabled;
          ptcFailed = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => ptcFailed = true);
    }
  }

  Future<void> _setPtc(bool value) => _run(() async {
    try {
      final result = await home._taskCall('spaces', {'op': 'ptc', 'enabled': value});
      if (result['ptc'] != value) throw const FormatException();
      if (mounted) setState(() => ptc = value);
    } catch (_) {
      if (mounted) await _readPtc();
      rethrow;
    }
  });

  Future<void> _about() async {
    String? version;
    if (Platform.isAndroid) {
      try {
        version = await BunnyBrowser.channel.invokeMethod<String>('bunnyVersion');
      } catch (_) {}
    }
    if (mounted && ModalRoute.isCurrentOf(context) == true) {
      showLicensePage(context: context, applicationName: 'Bunny', applicationVersion: version);
    }
  }

  Future<void> open(Widget page) async {
    await Navigator.push(context, BunnySlideRoute<void>(builder: (_) => page));
  }

  Future<void> _read() async {
    if (readFailed) setState(() => readFailed = false);
    try {
      switch (widget.pane) {
        case _Pane.chat:
          now = await prefs.immediateSend();
        case _Pane.execution:
          archive = await prefs.archiveDays();
        case _Pane.storage:
          retention = (await home._filesCall('files', {'op': 'retention'}))['days'] as int;
        default:
          return;
      }
    } catch (_) {
      readFailed = true;
    }
    if (mounted) setState(() {});
  }

  bool _builtBusy = false;
  // Values rendered by navigation tiles. Async reads can still rebuild the
  // page while covered, in which case restore the disabled controls on pop.
  Object get _summaries => (archive, retention, home._themeMode, home.permission, home._mmxReady, home._widgetsEnabled);

  Future<void> _run(Future<void> Function() action, {bool navigating = false}) async {
    if (busy) return;
    // Do not relayout every tile at the start of a route transition.
    final before = navigating ? _summaries : null;
    busy = true;
    if (!navigating) setState(() {});
    try {
      await action();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnyPrefBusy)));
    } finally {
      busy = false;
      if (mounted && (!navigating || _builtBusy || before != _summaries)) {
        setState(() {});
      }
    }
  }

  Future<bool> _confirm(String title, String detail) async =>
      await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(title),
          content: Text(detail),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c, false),
              child: Text(MaterialLocalizations.of(c).cancelButtonLabel),
            ),
            FilledButton(
              key: const Key('bunny.preferences.confirm'),
              style: FilledButton.styleFrom(backgroundColor: Theme.of(c).colorScheme.error),
              onPressed: () => Navigator.pop(c, true),
              child: Text(l.bunnyPrefClear),
            ),
          ],
        ),
      ) ==
      true;

  Future<void> _cleanCache() async {
    if (!await _confirm(l.bunnyPrefCache, l.bunnyPrefCacheInfo)) return;
    if (mounted) home._rowCache.clear();
    await clearBunnyExportCache();
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnyPrefDone)));
  }

  String _days(int value) => value == 0 ? l.bunnyPrefOff : '$value ${l.bunnyPrefDay}';
  Future<void> _chooseDays(bool trash) async {
    final result = await showBunnySheet<int>(
      context: context,
      isScrollControlled: true,
      builder: (c) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                title: Text(trash ? l.bunnyPrefRetention : l.bunnyPrefArchive),
                subtitle: Text(trash ? l.bunnyPrefRetentionInfo : l.bunnyPrefArchiveInfo),
              ),
              for (final d in [0, 1, 3, 7, 14, 30, 60, 90])
                ListTile(
                  key: Key('bunny.days.$d'),
                  title: Text(_days(d)),
                  trailing: d == (trash ? retention : archive) ? const Icon(Icons.check_rounded) : null,
                  onTap: () => Navigator.pop(c, d),
                ),
            ],
          ),
        ),
      ),
    );
    if (!mounted || result == null || result == (trash ? retention : archive)) return;
    if (trash) {
      if (result > 0 && !await _confirm('${l.bunnyPrefRetention} · ${_days(result)}', l.bunnyPrefRetentionInfo)) return;
      if (!mounted) return;
      final response = await home._filesCall('files', {'op': 'setRetention', 'days': result});
      if (response['days'] != result) throw StateError('retention');
      retention = result;
    } else {
      await home._taskCall('recall', {'op': 'archiveDays', 'archive': result});
      await prefs.setArchiveDays(result);
      archive = result;
      if (mounted && home.mounted) await home._sidebarKey.currentState?.reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final locked = _builtBusy = busy;
    final colors = Theme.of(context).colorScheme;
    Widget section(String title, List<Widget> children) => RepaintBoundary(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (title.isEmpty)
            const SizedBox(height: 12)
          else
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 22, 14, 9),
              child: Text(
                title,
                style: TextStyle(color: colors.onSurfaceVariant, fontSize: 13, fontWeight: FontWeight.w600),
              ),
            ),
          Material(
            color: colors.surfaceContainerLow,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(18),
              side: BorderSide(color: colors.outlineVariant.withValues(alpha: .36), width: .6),
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                for (final (i, row) in children.indexed) ...[
                  if (i > 0)
                    Divider(
                      height: 1,
                      thickness: .5,
                      indent: 54,
                      endIndent: 16,
                      color: colors.outlineVariant.withValues(alpha: .5),
                    ),
                  row,
                ],
              ],
            ),
          ),
        ],
      ),
    );
    Widget tile(
      String id,
      IconData icon,
      String title, {
      String? value,
      Future<void> Function()? action,
      bool enabled = true,
    }) => ListTile(
      key: Key('bunny.models.$id'),
      leading: Icon(icon, size: 21, color: colors.onSurfaceVariant),
      minLeadingWidth: 22,
      minTileHeight: 54,
      title: Text(title, style: const TextStyle(fontSize: 15)),
      subtitle: value != null ? Text(value, maxLines: 2, overflow: TextOverflow.ellipsis) : null,
      trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.outline),
      onTap: locked || !enabled ? null : () => _run(action ?? () => home._setting(id), navigating: true),
    );
    final tr = home.label;
    final chatTitle = tr('聊天偏好', 'Chat preferences');
    final storageTitle = tr('存储管理', 'Storage management');
    final diagnosticsTitle = tr('诊断与反馈', 'Diagnostics and feedback');
    Future<void> pane(_Pane target) => open(_BunnyPreferences(home: home, pane: target));
    final retry = readFailed
        ? TextButton.icon(
            onPressed: _read,
            icon: const Icon(Icons.refresh),
            label: Text(tr('读取失败，点按重试', 'Could not load. Tap to retry')),
          )
        : null;
    if (widget.pane == _Pane.execution) {
      return Column(
        children: [
          ?retry,
          section(tr('任务偏好', 'Task preferences'), [
            tile(
              'archive',
              Icons.archive_outlined,
              l.bunnyPrefArchive,
              value: archive == null ? '—' : _days(archive!),
              enabled: archive != null,
              action: () => _chooseDays(false),
            ),
            SwitchListTile.adaptive(
              key: const Key('bunny.preferences.skydive'),
              secondary: const Icon(Icons.bolt_outlined),
              title: const Text('Skydive'),
              subtitle: skydiveFailed
                  ? TextButton(
                      onPressed: _readSkydive,
                      child: Text(
                        Localizations.localeOf(context).languageCode == 'zh'
                            ? '读取失败，点按重试'
                            : 'Could not load. Tap to retry',
                      ),
                    )
                  : Text(
                      Localizations.localeOf(context).languageCode == 'zh'
                          ? '浏览器和手机操控优先合并多步操作，仍需按原规则审批'
                          : 'Prefer grouped browser and phone steps. Existing approvals still apply.',
                    ),
              value: skydive ?? false,
              onChanged: busy || skydive == null || skydiveFailed ? null : _setSkydive,
            ),
            SwitchListTile.adaptive(
              key: const Key('bunny.preferences.ptc'),
              secondary: const Icon(Icons.data_object),
              title: Text(
                Localizations.localeOf(context).languageCode == 'zh'
                    ? '程序化工具调用（PTC）'
                    : 'Programmatic tool calling (PTC)',
              ),
              subtitle: ptcFailed
                  ? TextButton(
                      onPressed: _readPtc,
                      child: Text(
                        Localizations.localeOf(context).languageCode == 'zh'
                            ? '读取失败，点按重试'
                            : 'Could not load. Tap to retry',
                      ),
                    )
                  : Text(
                      Localizations.localeOf(context).languageCode == 'zh' ? '允许脚本批量读取已授权的数据。关闭后仍可离线计算。独立于 Skydive。' : 'Let scripts batch authorized reads. Offline calculations remain available when off. Independent of Skydive.',
                    ),
              value: ptc ?? false,
              onChanged: busy || ptc == null || ptcFailed ? null : _setPtc,
            ),
          ]),
          const SizedBox(height: 20),
        ],
      );
    }
    final title = switch (widget.pane) {
      _Pane.chat => chatTitle,
      _Pane.storage => storageTitle,
      _Pane.diagnostics => diagnosticsTitle,
      _ => l.bunnyPrefSettings,
    };
    final surface = Scaffold(
      appBar: AppBar(title: Text(title)),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              key: const Key('bunny.preferences.sections'),
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
              addRepaintBoundaries: false,
              children: [
                ?retry,
                if (widget.pane == _Pane.chat)
                  section(tr('消息与展示', 'Messages and display'), [
                    SwitchListTile.adaptive(
                      key: const Key('bunny.preferences.widgets'),
                      secondary: const Icon(Icons.insights_outlined),
                      title: Text(home.label('交互式可视化', 'Interactive visualizations')),
                      subtitle: Text(
                        home.label('在回答中展示可操作的图表、演示和交互组件。', 'Show interactive charts, demos and controls in replies.'),
                      ),
                      value: home._widgetsEnabled,
                      onChanged: busy
                          ? null
                          : (enabled) async {
                              if (busy) return;
                              setState(() => busy = true);
                              try {
                                await home._setWidgets(enabled);
                              } catch (_) {
                                if (context.mounted) {
                                  ScaffoldMessenger.of(context)
                                      .showSnackBar(SnackBar(content: Text(home.label('保存失败', 'Could not save'))));
                                }
                              } finally {
                                if (mounted) setState(() => busy = false);
                              }
                            },
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(l.bunnyPrefSendMode, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
                          const SizedBox(height: 12),
                          SegmentedButton<bool>(
                            showSelectedIcon: false,
                            segments: [
                              ButtonSegment(value: false, label: Text(l.bunnyPrefWait)),
                              ButtonSegment(value: true, label: Text(l.bunnyPrefNow)),
                            ],
                            selected: {?now},
                            emptySelectionAllowed: now == null,
                            onSelectionChanged: busy || now == null
                                ? null
                                : (v) => _run(() async {
                                    await prefs.setImmediateSend(v.single);
                                    now = v.single;
                                  }),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            now == null
                                ? '—'
                                : now!
                                ? l.bunnyPrefNowInfo
                                : l.bunnyPrefWaitInfo,
                            style: TextStyle(fontSize: 12, height: 1.5, color: colors.onSurfaceVariant),
                          ),
                        ],
                      ),
                    ),
                  ]),
                if (widget.pane == _Pane.storage)
                  section(l.bunnyPrefStorage, [
                    tile('history', Icons.manage_search_rounded, l.bunnyHistoryTitle),
                    tile(
                      'retention',
                      Icons.auto_delete_outlined,
                      l.bunnyPrefRetention,
                      enabled: retention != null,
                      value: retention == null ? '—' : _days(retention!),
                      action: () => _chooseDays(true),
                    ),
                    tile('cache', Icons.cleaning_services_outlined, l.bunnyPrefCache, action: _cleanCache),
                  ]),
                if (widget.pane == _Pane.diagnostics)
                  section(home.label('诊断', 'Diagnostics'), [
                    PerformanceTile(
                      bunnyLog.performance,
                      () => bunnyLog.sample(force: true),
                      zh: Localizations.localeOf(context).languageCode == 'zh',
                    ),
                    tile(
                      'diagnostics',
                      Icons.description_outlined,
                      home.label('导出诊断日志', 'Export diagnostics'),
                      action: () => exportBunnyLog(context, runtimeTrace: home.client._diagnostics),
                    ),
                  ]),
                if (widget.pane == _Pane.root) ...[
                  section('', [
                    FutureBuilder<String?>(
                      future: account,
                      builder: (_, snapshot) => tile(
                        'account',
                        Icons.account_circle_outlined,
                        'MiniMax ${l.bunnyNavAccount}',
                        value: snapshot.connectionState == ConnectionState.done ? snapshot.data : null,
                        action: () async {
                          await open(const MobileAccountPage());
                          if (!mounted) return;
                          setState(() {
                            account = _accountName();
                          });
                        },
                      ),
                    ),
                  ]),
                  section(l.bunnyPrefModels, [
                    tile('models', Icons.layers_outlined, l.bunnyNavModels, action: home._models),
                    tile(
                      'providers',
                      Icons.dns_outlined,
                      tr('自定义供应商', 'Custom providers'),
                      value: tr('可选 · 自备 API Key', 'Optional · bring your own API key'),
                    ),
                    tile('mmx', Icons.movie_filter_outlined, l.bunnyNavMedia),
                  ]),
                  section('Bunny', [
                    tile('chat', Icons.chat_bubble_outline, chatTitle, action: () => pane(_Pane.chat)),
                    tile(
                      'execution',
                      Icons.account_tree_outlined,
                      l.bunnyExecExecution,
                      action: () => open(
                        BunnyExecutionPage(
                          call: home._taskCall,
                          preferences: _BunnyPreferences(home: home, pane: _Pane.execution),
                        ),
                      ),
                    ),
                    tile('notes', Icons.bookmarks_outlined, l.bunnyNotesTitle, action: home._openNotes),
                    tile(
                      'permission',
                      Icons.shield_outlined,
                      tr('权限与安全', 'Permissions and security'),
                      value: bunnyPermissionTitle(context, home.permission),
                      action: home._choosePermission,
                    ),
                  ]),
                  section(tr('工具与扩展', 'Tools and extensions'), [
                    if (Theme.of(context).platform == TargetPlatform.android &&
                        const bool.fromEnvironment('BUNNY_PREVIEW')) ...[
                      tile(
                        'pluginMarket',
                        Icons.extension_outlined,
                        tr('插件与技能', 'Plugins and skills'),
                        action: () => open(mobileMarket(MobileAdmin(home._taskCall))),
                      ),
                      tile(
                        'phone',
                        Icons.phone_android_outlined,
                        l.bunnyNavPhone,
                        action: () => open(
                          Scaffold(
                            appBar: AppBar(title: Text(l.bunnyNavPhone)),
                            body: SafeArea(child: ListView(children: const [BunnyPluginsPage(embedded: true)])),
                          ),
                        ),
                      ),
                      tile(
                        'searchBackend',
                        Icons.travel_explore_outlined,
                        Localizations.localeOf(context).languageCode == 'zh' ? '联网搜索' : 'Web search',
                        action: () => open(const BunnySearchSettings()),
                      ),
                      tile(
                        'browser',
                        Icons.language_outlined,
                        l.bunnyNavBrowser,
                        action: () => open(const BunnyBrowserSettings()),
                      ),
                    ],
                    tile(
                      'tools',
                      Icons.handyman_outlined,
                      tr('更多工具', 'More tools'),
                      action: () => open(BunnySettingsPage(settings: prefs, tools: home._toolState, toolsOnly: true)),
                    ),
                  ]),
                  section(tr('系统与性能', 'System and performance'), [
                    tile(
                      'ubuntu',
                      Icons.terminal_rounded,
                      tr('执行环境', 'Execution environment'),
                      action: () => open(const UbuntuPage()),
                    ),
                    tile(
                      'notifications',
                      Icons.notifications_none_rounded,
                      tr('后台与通知', 'Background and notifications'),
                    ),
                    tile('storage', Icons.storage_outlined, storageTitle, action: () => pane(_Pane.storage)),
                  ]),
                  section(l.bunnyNavGeneral, [
                    tile(
                      'theme',
                      Icons.brightness_6_outlined,
                      tr('外观', 'Appearance'),
                      value: home._themeModeLabel(home._themeMode),
                    ),
                    tile('asr', Icons.graphic_eq_rounded, l.bunnyNavVoice, value: home._asrSummary),
                  ]),
                  section(tr('支持', 'Support'), [
                    tile(
                      'support',
                      Icons.monitor_heart_outlined,
                      diagnosticsTitle,
                      action: () => pane(_Pane.diagnostics),
                    ),
                    tile(
                      'licenses',
                      Icons.info_outline_rounded,
                      tr('关于 Bunny', 'About Bunny'),
                      value: l.bunnyNavLicense,
                      action: _about,
                    ),
                  ]),
                ],
              ],
            ),
          ),
        ),
      ),
    );
    return PerformancePage(bunnyLog.performance, Scene.settings.bit, child: surface);
  }
}

// A read-only visit must not reconnect the chat. Wait for writes started
// before back navigation without retaining drafts or keys in this adapter.
class _SettingsProviderPort extends NativeBotProviders {
  bool changed = false;
  final _writes = <Future<void>>[];
  Future<void> get settled async {
    await Future.wait(_writes);
  }

  Future<MbotProviderCatalog> _track(Future<MbotProviderCatalog> result) {
    _writes.add(
      result.then<void>((_) {
        changed = true;
      }, onError: (Object _, StackTrace _) {}),
    ); // original future reports errors to editor
    return result;
  }

  @override
  Future<MbotProviderCatalog> save(MbotProviderDraft draft, {String? newKey, bool clearKey = false}) =>
      _track(super.save(draft, newKey: newKey, clearKey: clearKey));

  @override
  Future<MbotProviderCatalog> delete(String id) => _track(super.delete(id));

  @override
  Future<MbotProviderCatalog> selectDefault(String id, String model) => _track(super.selectDefault(id, model));
}
