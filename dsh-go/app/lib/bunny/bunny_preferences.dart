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
  }

  Future<void> _read() async {
    try {
      final mode = await prefs.immediateSend();
      final days = await prefs.archiveDays();
      if (!mounted) return;
      setState(() {
        now = mode;
        archive = days;
      });
      final response = await home._filesCall('files', {'op': 'retention'});
      if (mounted) setState(() => retention = response['days'] as int?);
    } catch (_) {
      if (mounted) setState(() => retention = null);
    }
  }

  Future<void> _run(Future<void> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await action();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnyPrefBusy)));
    } finally {
      if (mounted) setState(() => busy = false);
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

  Future<void> _clean(String scope) async {
    if (scope == 'cache') {
      if (!await _confirm(l.bunnyPrefCache, l.bunnyPrefCacheInfo)) return;
      await clearBunnyExportCache();
    } else {
      final plan = await home._taskCall('recall', {'op': 'clearPreview', 'scope': scope});
      if (!mounted) return;
      if (plan['token'] is! String) throw StateError('preview');
      final task = scope == 'tasks';
      final title = task ? l.bunnyPrefClearTasks : l.bunnyPrefClearMain;
      if (!await _confirm('$title · ${plan['messages']}', task ? l.bunnyPrefClearTaskInfo : l.bunnyPrefClearInfo)) {
        return;
      }
      await home._taskCall('recall', {'op': 'clearHistory', 'scope': scope, 'token': plan['token']});
      if (task) {
        await prefs.clearTaskSeen();
      } else {
        await home._afterCleanup();
      }
    }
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
      await prefs.setArchiveDays(result);
      archive = result;
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    Widget section(String title, List<Widget> children) => Column(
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
          borderRadius: BorderRadius.circular(22),
          clipBehavior: Clip.antiAlias,
          child: Column(children: children),
        ),
      ],
    );
    Widget tile(
      String id,
      IconData icon,
      String title, {
      String? value,
      Future<void> Function()? action,
      bool destructive = false,
    }) => ListTile(
      key: Key('bunny.models.$id'),
      leading: Icon(icon, size: 21),
      textColor: destructive ? colors.error : null,
      title: Text(title, style: const TextStyle(fontSize: 15)),
      subtitle: value != null ? Text(value, maxLines: 2, overflow: TextOverflow.ellipsis) : null,
      trailing: Icon(Icons.chevron_right_rounded, size: 20, color: colors.outline),
      onTap: busy ? null : () => _run(action ?? () => home._setting(id)),
    );
    return Scaffold(
      appBar: AppBar(title: Text(l.bunnyPrefSettings)),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
              children: [
                section(l.bunnyPrefModels, [
                  tile('execution', Icons.account_tree_outlined, l.bunnyExecExecution, action: () async {
                    await Navigator.of(context).push(BunnySlideRoute<void>(
                      builder: (_) => BunnyExecutionPage(call: home._taskCall),
                    ));
                  }),
                  tile('account', Icons.account_circle_outlined, '账号与凭据', action: () async {
                    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => MobileAccountPage(
                      providers: home._providers, media: () => home._setting('mmx'), asr: home._openSettings)));
                  }),
                  tile('market', Icons.extension_outlined, '插件市场与 Skills', action: () async {
                    final admin = MobileAdmin(home._taskCall);
                    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => mobileMarket(admin)));
                  }),
                  tile('mmx', Icons.auto_awesome_outlined, l.bunnyExecMmxTitle),
                  tile('providers', Icons.dns_outlined, l.bunnyPrefProvider),
                  tile('asr', Icons.graphic_eq_rounded, l.bunnyPrefVoice, value: home._asrSummary),
                ]),
                if (Platform.isAndroid && const bool.fromEnvironment('BUNNY_PREVIEW')) const BunnyPluginsPage(embedded: true),
                section(l.bunnyPrefOptions, [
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
                  tile(
                    'archive',
                    Icons.archive_outlined,
                    l.bunnyPrefArchive,
                    value: _days(archive),
                    action: () => _chooseDays(false),
                  ),
                  tile('notifications', Icons.notifications_none_rounded, l.bunnyNoticesTitle),
                  tile(
                    'theme',
                    Icons.brightness_6_outlined,
                    l.bunnyPrefTheme,
                    value: home._themeModeLabel(home._themeMode),
                  ),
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
                  tile('cache', Icons.cleaning_services_outlined, l.bunnyPrefCache, action: () => _clean('cache')),
                  tile(
                    'main',
                    Icons.chat_bubble_outline_rounded,
                    l.bunnyPrefClearMain,
                    action: () => _clean('main'),
                    destructive: true,
                  ),
                  tile(
                    'tasks',
                    Icons.work_outline_rounded,
                    l.bunnyPrefClearTasks,
                    action: () => _clean('tasks'),
                    destructive: true,
                  ),
                ]),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
