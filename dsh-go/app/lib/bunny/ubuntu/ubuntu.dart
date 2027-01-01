// SPDX-License-Identifier: AGPL-3.0-only
import '../bunny_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../l10n/l10n.dart';

const _channel = MethodChannel('bunny/ubuntu');

// Invalidates mounted task actions even if settings was popped mid-write.
final ubuntuSettingsRevision = ValueNotifier<int>(0);

bool isUbuntuTool(String? name) => const {
  'bash',
  'python',
  'pip_install',
  'ubuntu_skill',
  'ubuntu_read',
  'ubuntu_write',
  'ubuntu_edit',
  'ubuntu_glob',
  'ubuntu_grep',
  'ubuntu_export',
  'ubuntu_unzip',
}.contains(name);

/// A projected card is capped at 500 characters. Review the entire native
/// snapshot before granting it. A task action can never supply its own proof.
Future<void> approveUbuntu(
  BuildContext context,
  String session,
  String id,
  bool Function() valid,
  Future<void> Function() submit, {
  String mode = "default",
}) async {
  final args = {'session': session, 'id': id};
  final review = await _channel.invokeMapMethod<String, dynamic>('review', args);
  if (!context.mounted || !valid() || review?['proof'] is! String || review?['text'] is! String) {
    throw StateError('expired');
  }
  final l = context.l10n;
  final operation = review?['operation'];
  final grant = review?['policy'] == mode && ubuntuCanRemember(mode, operation);
  final ok = await showDialog<String>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(l.ubuntuReview),
      content: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(l.ubuntuNotice),
            if (grant) Text(mode == 'auto' ? l.ubuntuGrantAuto : l.ubuntuGrantFull),
            const SizedBox(height: 16),
            Directionality(
              textDirection: TextDirection.ltr,
              child: SelectableText(
                review!['text'] as String,
                style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(MaterialLocalizations.of(context).cancelButtonLabel),
        ),
        if (grant) TextButton(onPressed: () => Navigator.pop(context, 'grantTask'), child: Text(l.ubuntuGrant)),
        FilledButton(onPressed: () => Navigator.pop(context, 'approve'), child: Text(l.ubuntuOnce)),
      ],
    ),
  );
  if (ok == null) return;
  if (!context.mounted || !valid() || ModalRoute.of(context)?.isCurrent != true) throw StateError('expired');
  try {
    await _channel.invokeMethod<void>(ok, {...args, 'mode': mode, 'proof': review!['proof']});
    if (!valid()) throw StateError('expired');
    await submit();
  } catch (_) {
    try {
      await _channel.invokeMethod<void>('revoke', args);
    } catch (_) {}
    rethrow;
  }
}

class UbuntuSettingsTile extends StatelessWidget {
  const UbuntuSettingsTile({super.key});
  @override
  Widget build(BuildContext context) => ListTile(
    contentPadding: EdgeInsets.zero,
    title: Text(context.l10n.ubuntuTitle),
    subtitle: Text(context.l10n.ubuntuOffline),
    trailing: const Icon(Icons.chevron_right),
    onTap: () => Navigator.push(context, BunnySlideRoute<void>.settings(builder: (_) => const UbuntuPage())),
  );
}

class UbuntuPage extends StatefulWidget {
  const UbuntuPage({super.key});
  @override
  State<UbuntuPage> createState() => _UbuntuPageState();
}

class _UbuntuPageState extends State<UbuntuPage> {
  Map<String, dynamic>? state;
  bool busy = false;
  @override
  void initState() {
    super.initState();
    _call('status');
  }

  Future<void> _call(String op) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final data = await _channel.invokeMapMethod<String, dynamic>(op);
      if (op == 'enable' || op == 'disable') ubuntuSettingsRevision.value++;
      if (mounted) setState(() => state = data);
    } catch (error) {
      final code = error is PlatformException ? error.code : 'unavailable';
      if (mounted) setState(() => state = {...?state, 'error': code});
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _release() async {
    final l = context.l10n;
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l.ubuntuRelease),
        content: Text(l.ubuntuLose),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(MaterialLocalizations.of(context).cancelButtonLabel),
          ),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(l.ubuntuRelease)),
        ],
      ),
    );
    if (yes == true && mounted) await _call('release');
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final data = state;
    final available = data?['available'] == true;
    final active = data?['occupied'] == true;
    final enabled = data?['enabled'] != false;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final wait = zh
        ? '环境使用中，请等待任务结束或确认释放后再关闭。'
        : 'Wait for the task to finish or confirm release before disabling.';
    final reason = data?['error'] == 'busy' ? wait : data?['error'];
    return Scaffold(
      appBar: AppBar(
        title: Text(l.ubuntuTitle),
        actions: [
          IconButton(
            onPressed: busy ? null : () => _call('status'),
            icon: const Icon(Icons.refresh),
            tooltip: l.ubuntuRefresh,
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (data != null)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(available ? Icons.terminal : Icons.info_outline),
                title: Text(!available ? l.ubuntuUnavailable : enabled ? l.ubuntuReady : (zh ? '已关闭' : 'Disabled')),
                subtitle: Text(
                  available ? "Ubuntu ${data['ubuntu']} · Python ${data['python']}" : l.ubuntuRequirements,
                ),
              ),
            if (reason is String && reason.isNotEmpty)
              SelectableText(reason, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            if (available) ...[
              SwitchListTile(
                key: const Key('bunny.ubuntu.enabled'),
                contentPadding: EdgeInsets.zero,
                title: Text(zh ? '允许使用 Ubuntu' : 'Allow Ubuntu'),
                subtitle: Text(active ? wait : (zh ? '仅在获批执行时启动' : 'Starts only on approved execution')),
                value: enabled,
                onChanged: busy || active ? null : (value) => _call(value ? 'enable' : 'disable'),
              ),
              const Divider(),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(l.ubuntuDisk),
                trailing: Text("${((data?['bytes'] as num? ?? 0) / 1048576).toStringAsFixed(1)} MiB"),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(l.ubuntuRunning),
                trailing: Text(
                  data?['running'] == true
                      ? '1 / 1'
                      : active
                      ? l.ubuntuPending
                      : '0 / 1',
                ),
              ),
              OutlinedButton(onPressed: active && !busy ? _release : null, child: Text(l.ubuntuRelease)),
              TextButton(onPressed: active || busy ? null : () => _call('clear'), child: Text(l.ubuntuClear)),
            ],
            const SizedBox(height: 16),
            Text(l.ubuntuLimits),
            const SizedBox(height: 12),
            Text(l.ubuntuCache),
          ],
        ),
      ),
    );
  }
}

bool ubuntuCanRemember(String mode, Object? op) {
  if (!const {'auto', 'bypassPermissions'}.contains(mode)) return false;
  if (const {'read', 'glob', 'grep', 'python'}.contains(op)) return true;
  return mode == 'bypassPermissions' && const {'write', 'edit', 'unzip', 'bash', 'pip_install'}.contains(op);
}

// A mode by itself never grants Ubuntu access. Only the native broker
// can match the pending operation to a previously reviewed task grant.
Future<void> tryUbuntuGrant(String session, String id, String mode,
    bool Function() valid, Future<void> Function() submit) async {
  if (!valid()) return;
  final args = {'session': session, 'id': id, 'mode': mode};
  final result = await _channel.invokeMapMethod<String, dynamic>('automatic', args);
  if (result?['approved'] != true) return;
  try {
    if (!valid()) throw StateError('expired');
    await submit();
  } catch (_) {
    await _channel.invokeMethod<void>('revoke', args);
    rethrow;
  }
}

class UbuntuDispatch extends StatefulWidget {
  const UbuntuDispatch({
    super.key,
    required this.session,
    required this.id,
    required this.mode,
    required this.valid,
    required this.submit,
    required this.fallback,
  });
  final String session, id, mode;
  final bool Function() valid;
  final Future<void> Function() submit;
  final Widget fallback;
  @override
  State<UbuntuDispatch> createState() => _DispatchState();
}

class _DispatchState extends State<UbuntuDispatch> {
  bool waiting = true;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => run());
  }

  bool get visible =>
      mounted &&
      widget.valid() &&
      ModalRoute.of(context)?.isCurrent == true &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
  Future<void> run() async {
    if (!mounted) return;
    try {
      await tryUbuntuGrant(widget.session, widget.id, widget.mode, () => visible, widget.submit);
    } catch (_) {
      // A missing or expired grant always returns to the manual card.
    } finally {
      if (mounted) setState(() => waiting = false);
    }
  }

  @override
  Widget build(BuildContext context) => waiting ? const LinearProgressIndicator() : widget.fallback;
}
