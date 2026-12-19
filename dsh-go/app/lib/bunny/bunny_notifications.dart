// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/l10n.dart';
import '../notify/notify_channel.dart';

class BunnyNotificationsPage extends StatefulWidget {
  const BunnyNotificationsPage({super.key, required this.channel});
  final NotifyChannel channel;

  @override
  State<BunnyNotificationsPage> createState() => _BunnyNotificationsPageState();
}

class _BunnyNotificationsPageState extends State<BunnyNotificationsPage> with WidgetsBindingObserver {
  static const _bridge = MethodChannel('dsh/notify');
  NotifySystemStatus? _status;
  Map<String, bool>? _options;
  bool _busy = false, _requested = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !_busy) _refresh();
  }

  Future<void> _refresh() async {
    final id = ++_generation;
    final status = await widget.channel.status();
    Map<String, bool>? options;
    if (status.native) {
      try {
        options = await _bridge.invokeMapMethod<String, bool>('bunnyNoticeOptions');
      } on MissingPluginException {
        // Older hosts have no per-category settings.
      } on PlatformException {
        if (mounted) _error();
      }
    }
    if (mounted && id == _generation) {
      setState(() {
        _status = status;
        _options = options;
      });
    }
  }

  void _error() =>
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(lookupL10n(Localizations.localeOf(context)).bunnyNoticesError)));

  Future<void> _change([String? category, bool? enabled]) async {
    if (_busy) return;
    ++_generation;
    setState(() => _busy = true);
    try {
      if (category == null) {
        _requested = true;
        await _bridge.invokeMethod<bool>('requestNotifications');
        if (mounted) await _refresh();
      } else {
        final updated = await _bridge.invokeMapMethod<String, bool>('setBunnyNoticeOption', {
          'category': category,
          'enabled': enabled,
        });
        if (!mounted) return;
        if (updated?[category] != enabled) {
          _error();
        } else {
          setState(() => _options = updated);
        }
      }
    } catch (_) {
      if (mounted) _error();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _settings([String? channel]) async {
    final opened = await widget.channel.openSettings(channel: channel);
    if (!opened && mounted) _error();
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final status = _status;
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: Text(l.bunnyNoticesTitle)),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: status == null
                ? const CircularProgressIndicator()
                : !status.native || _options == null
                ? Padding(padding: const EdgeInsets.all(24), child: Text(l.bunnyNoticesUnavailable))
                : ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      Material(
                        color: colors.surfaceContainerLow,
                        borderRadius: BorderRadius.circular(20),
                        child: Column(
                          children: [
                            ListTile(
                              leading: Icon(
                                status.allOpen ? Icons.notifications_active_outlined : Icons.notifications_off_outlined,
                                color: status.allOpen ? colors.primary : colors.error,
                              ),
                              title: Text(l.bunnyNoticesStatus),
                              subtitle: Text(
                                !status.enabled
                                    ? l.bunnyNoticesOff
                                    : status.allOpen
                                    ? l.bunnyNoticesOn
                                    : l.bunnyNoticesBlocked,
                              ),
                            ),
                            Wrap(
                              alignment: WrapAlignment.center,
                              children: [
                                if (!status.enabled && !_requested)
                                  FilledButton.tonal(
                                    onPressed: _busy ? null : () => _change(),
                                    child: Text(l.bunnyNoticesEnable),
                                  ),
                                TextButton(onPressed: () => _settings(), child: Text(l.bunnyNoticesOpen)),
                                if (!status.done)
                                  TextButton(onPressed: () => _settings('done'), child: Text(l.bunnyNoticesDone)),
                                if (!status.attention)
                                  TextButton(
                                    onPressed: () => _settings('attention'),
                                    child: Text(l.bunnyNoticesAttention),
                                  ),
                              ],
                            ),
                            const SizedBox(height: 8),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      for (final (category, title, icon) in [
                        ('chat', l.bunnyNoticesChat, Icons.chat_bubble_outline_rounded),
                        ('completed', l.bunnyNoticesCompleted, Icons.task_alt_rounded),
                        ('failed', l.bunnyNoticesFailed, Icons.error_outline_rounded),
                        ('ask', l.bunnyNoticesAsk, Icons.help_outline_rounded),
                        ('permission', l.bunnyNoticesPermission, Icons.shield_outlined),
                        ('schedule', l.bunnyNoticesSchedule, Icons.schedule_rounded),
                      ])
                        if (_options![category] case final bool value)
                          SwitchListTile(
                            key: Key('bunny.notices.$category'),
                            secondary: Icon(icon),
                            title: Text(title),
                            value: value,
                            onChanged: _busy ? null : (enabled) => _change(category, enabled),
                          ),
                      const Divider(height: 24),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Text(
                          l.bunnyNoticesHint,
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(color: colors.onSurfaceVariant, height: 1.6),
                        ),
                      ),
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}
