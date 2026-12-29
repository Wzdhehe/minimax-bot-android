// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

class _BunnyPreferences extends StatefulWidget {
  const _BunnyPreferences({required this.home});
  final _BunnyHomeState home;

  @override
  State<_BunnyPreferences> createState() => _BunnyPreferencesState();
}

class _BunnyPreferencesState extends State<_BunnyPreferences> {
  _BunnyHomeState get home => widget.home;
  BunnySettings get prefs => home.settings;
  L10n get l => lookupL10n(Localizations.localeOf(context));
  bool now = false, busy = false;
  int archive = 7;
  int? retention;

  @override
  void initState() {
    super.initState();
    unawaited(_read());
    unawaited(_readSkydive());
    unawaited(_readPtc());
  }

  bool? skydive;
  bool skydiveFailed = false;

  Future<void> _readSkydive() async {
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
      await _readSkydive();
      rethrow;
    }
  });

  bool? ptc;
  bool ptcFailed = false;

  Future<void> _readPtc() async {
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
      await _readPtc();
      rethrow;
    }
  });

  String? version;
  Future<void> open(Widget page) async {
    await Navigator.push(context, BunnySlideRoute<void>(builder: (_) => page));
  }

  Future<void> _read() async {
    // Independent platform calls should not delay the local preferences.
    if (Platform.isAndroid) {
      unawaited(BunnyBrowser.channel.invokeMethod<String>('bunnyVersion').then((v) {
        if (mounted && v != version) setState(() => version = v);
      }).catchError((_) {}));
    }
    unawaited(home._filesCall('files', {'op': 'retention'}).then((response) {
      final value = response['days'] as int?;
      if (mounted && value != retention) setState(() => retention = value);
    }).catchError((_) {}));
    try {
      final (mode, days) = await (prefs.immediateSend(), prefs.archiveDays()).wait;
      if (!mounted || (mode == now && days == archive)) return;
      setState(() {
        now = mode;
        archive = days;
      });
    } catch (_) {
      // Keep defaults if the local store is unavailable.
    }
  }

  bool _builtBusy = false;
  // Values rendered by navigation tiles. Async reads can still rebuild the
  // page while covered, in which case restore the disabled controls on pop.
  Object get _summaries => (archive, retention, home._themeMode, home.permission,
      home._mmxReady, home._widgetsEnabled);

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
      final response = await home._filesCall('files', {'op': 'setRetention', 'days': result});
      if (response['days'] != result) throw StateError('retention');
      retention = result;
    } else {
      await home._taskCall('recall', {'op':'archiveDays','archive':result});
      await prefs.setArchiveDays(result);
      archive = result;
      if (mounted && home.mounted) await home._sidebarKey.currentState?.reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    _builtBusy = busy;
    final colors = Theme.of(context).colorScheme;
    Widget section(String title, List<Widget> children) => RepaintBoundary(child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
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
    ));
    Widget tile(
      String id,
      IconData icon,
      String title, {
      String? value,
      Future<void> Function()? action,
      bool destructive = false,
    }) => ListTile(
      key: Key('bunny.models.$id'),
      leading: Icon(icon, size: 21, color: destructive ? colors.error : colors.onSurfaceVariant),
      minLeadingWidth: 22,
      minTileHeight: 54,
      textColor: destructive ? colors.error : null,
      title: Text(title, style: const TextStyle(fontSize: 15)),
      subtitle: value != null ? Text(value, maxLines: 2, overflow: TextOverflow.ellipsis) : null,
      trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.outline),
      onTap: busy ? null : () => _run(action ?? () => home._setting(id), navigating: true),
    );
    final surface = Scaffold(
      appBar: AppBar(title: Text(l.bunnyPrefSettings)),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              key: const Key('bunny.preferences.sections'),
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
              addRepaintBoundaries: false, // Each section already has one.
              children: [
                  section(l.bunnyNavAccount, [
                    tile(
                      'account',
                      Icons.account_circle_outlined,
                      'MiniMax ${l.bunnyNavAccount}',
                      action: () async {
                        await Navigator.push(
                          context,
                          BunnySlideRoute<void>(
                            builder: (_) => const MobileAccountPage(),
                          ),
                        );
                      },
                    ),
                  ]),
                  section(l.bunnyPrefModels, [
                    tile('models', Icons.layers_outlined, l.bunnyNavModels, action: home._models),
                    tile('providers', Icons.dns_outlined, l.bunnyPrefProvider, value: home.label('可选 · 自备 API Key','Optional · bring your own API key')),
                    tile('mmx', Icons.movie_filter_outlined, l.bunnyNavMedia),
                  ]),
                  section(home.label('聊天偏好', 'Chat preferences'), [
                    tile('asr', Icons.graphic_eq_rounded, l.bunnyNavVoice, value: home._asrSummary),
                    SwitchListTile.adaptive(
                      key: const Key('bunny.preferences.widgets'),
                      secondary:const Icon(Icons.insights_outlined),
                      title:Text(home.label('交互式可视化','Interactive visualizations')),
                      subtitle:Text(home.label('在回答中展示可操作的图表、演示和交互组件。','Show interactive charts, demos and controls in replies.')),
                      value:home._widgetsEnabled,
                      onChanged:busy?null:(enabled) async {
                        if (busy) return;
                        setState(()=>busy=true);
                        try {
                          await home._setWidgets(enabled);
                        }catch(_){
                          if(context.mounted)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(home.label('保存失败','Could not save'))));
                        }finally{if(mounted)setState(()=>busy=false);}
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
                            selected: {now},
                            onSelectionChanged: busy
                                ? null
                                : (v) => _run(() async {
                                    await prefs.setImmediateSend(v.single);
                                    now = v.single;
                                  }),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            now ? l.bunnyPrefNowInfo : l.bunnyPrefWaitInfo,
                            style: TextStyle(fontSize: 12, height: 1.5, color: colors.onSurfaceVariant),
                          ),
                        ],
                      ),
                    ),
                    tile('notifications', Icons.notifications_none_rounded, l.bunnyNoticesTitle),
                    tile(
                      'theme',
                      Icons.brightness_6_outlined,
                      l.bunnyPrefTheme,
                      value: home._themeModeLabel(home._themeMode),
                    ),
                  ]),
                  section(l.bunnyNavAgent, [
                    tile(
                      'archive',
                      Icons.archive_outlined,
                      l.bunnyPrefArchive,
                      value: _days(archive),
                      action: () => _chooseDays(false),
                    ),
                    tile(
                      'execution',
                      Icons.account_tree_outlined,
                      l.bunnyExecExecution,
                      action: () => open(BunnyExecutionPage(call: home._taskCall)),
                    ),
                    tile('notes', Icons.bookmarks_outlined, l.bunnyNotesTitle, action: home._openNotes),
                    tile(
                      'permission',
                      Icons.shield_outlined,
                      l.bunnyNavPermission,
                      value: bunnyPermissionTitle(context, home.permission),
                      action: home._choosePermission,
                    ),
                    tile(
                      'tools',
                      Icons.handyman_outlined,
                      l.bunnyNavTools,
                      action: () => open(BunnySettingsPage(settings: prefs, tools: home._toolState, toolsOnly: true)),
                    ),
                    SwitchListTile.adaptive(
                      key: const Key('bunny.preferences.skydive'),
                      secondary: const Icon(Icons.bolt_outlined),
                      title: const Text('Skydive'),
                      subtitle: skydiveFailed
                          ? TextButton(onPressed: _readSkydive, child: Text(Localizations.localeOf(context).languageCode == 'zh' ? '读取失败，点按重试' : 'Could not load. Tap to retry'))
                          : Text(Localizations.localeOf(context).languageCode == 'zh'
                              ? '浏览器和手机操控优先合并多步操作，仍需按原规则审批'
                              : 'Prefer grouped browser and phone steps. Existing approvals still apply.'),
                      value: skydive ?? false,
                      onChanged: busy || skydive == null || skydiveFailed ? null : _setSkydive,
                    ),
                    SwitchListTile.adaptive(
                      key: const Key('bunny.preferences.ptc'),
                      secondary: const Icon(Icons.data_object),
                      title: Text(Localizations.localeOf(context).languageCode == 'zh'
                          ? '程序化工具调用（PTC）' : 'Programmatic tool calling (PTC)'),
                      subtitle: ptcFailed
                          ? TextButton(onPressed: _readPtc, child: Text(Localizations.localeOf(context).languageCode == 'zh' ? '读取失败，点按重试' : 'Could not load. Tap to retry'))
                          : Text(Localizations.localeOf(context).languageCode == 'zh'
                              ? '允许脚本批量读取已授权的数据。关闭后仍可离线计算。独立于 Skydive。'
                              : 'Let scripts batch authorized reads. Offline calculations remain available when off. Independent of Skydive.'),
                      value: ptc ?? false,
                      onChanged: busy || ptc == null || ptcFailed ? null : _setPtc,
                    ),
                  ]),
                  section(l.bunnyNavDevice, [
                    if (Theme.of(context).platform == TargetPlatform.android &&
                        const bool.fromEnvironment('BUNNY_PREVIEW')) ...[
                      tile(
                        'pluginMarket',
                        Icons.extension_outlined,
                        l.bunnyNavPlugins,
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
                        'searchBackend', Icons.travel_explore_outlined,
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
                    tile('ubuntu', Icons.terminal_rounded, l.ubuntuTitle, action: () => open(const UbuntuPage())),
                  ]),
                  section(l.bunnyPrefStorage, [
                    tile('history', Icons.manage_search_rounded, l.bunnyHistoryTitle),
                    tile(
                      'retention',
                      Icons.auto_delete_outlined,
                      l.bunnyPrefRetention,
                      value: retention == null ? '—' : _days(retention!),
                      action: () => _chooseDays(true),
                    ),
                    tile('cache', Icons.cleaning_services_outlined, l.bunnyPrefCache, action: _cleanCache),
                  ]),
                  section(home.label('诊断', 'Diagnostics'), [
                    PerformanceTile(bunnyLog.performance, () => bunnyLog.sample(force: true),
                      zh: Localizations.localeOf(context).languageCode == 'zh'),
                    tile('diagnostics', Icons.description_outlined,
                      home.label('导出诊断日志', 'Export diagnostics'),
                      action: () => exportBunnyLog(context, runtimeTrace: home.client._diagnostics),
                    ),
                  ]),
                  section(l.bunnyNavAbout, [
                    tile(
                      'licenses',
                      Icons.info_outline_rounded,
                      l.bunnyNavLicense,
                      value: version,
                      action: () async {
                        showLicensePage(context: context, applicationName: 'Bunny', applicationVersion: version);
                      },
                    ),
                  ]),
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
    _writes.add(result.then<void>((_) { changed = true; },
        onError: (Object _, StackTrace _) {})); // original future reports errors to editor
    return result;
  }

  @override
  Future<MbotProviderCatalog> save(MbotProviderDraft draft, {String? newKey, bool clearKey = false}) =>
      _track(super.save(draft, newKey: newKey, clearKey: clearKey));

  @override
  Future<MbotProviderCatalog> delete(String id) => _track(super.delete(id));

  @override
  Future<MbotProviderCatalog> selectDefault(String id, String model) =>
      _track(super.selectDefault(id, model));
}
