// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mbot_settings/mbot_settings.dart';

import '../bot/bot_providers.dart';
import '../launch/launch_state.dart';
import '../l10n/l10n.dart';
import 'bunny_art.dart';

typedef BunnyData = Map<String, dynamic>;

class BunnyClient {
  static const _native = MethodChannel('minimax/bot-runtime');
  final _http = HttpClient()..findProxy = (_) => 'DIRECT';
  Uri? _base;
  String? _auth;

  Future<void> connect() async {
    _base = null;
    _auth = null;
    await _native.invokeMethod<void>('start');
    // The previous run may still be draining after a provider edit.
    // Wait only on a read. Never replay a message, a probe or a write.
    var service = await _native.invokeMapMethod<String, dynamic>('descriptor');
    for (var i = 0; service == null && i < 100; i++) {
      final status = await _native.invokeMapMethod<String, dynamic>('status');
      if (!const {'stopping', 'starting', 'ready'}.contains(status?['phase'])) break;
      await Future<void>.delayed(const Duration(milliseconds: 250));
      service = await _native.invokeMapMethod<String, dynamic>('descriptor');
    }
    final url = service?['baseUrl'];
    final token = service?['token'];
    if (url is! String ||
        !RegExp(r'^http://127\.0\.0\.1:[0-9]{1,5}$').hasMatch(url) ||
        token is! String ||
        !RegExp(r'^[a-f0-9]{32,64}$').hasMatch(token)) {
      throw const FormatException();
    }
    _base = Uri.parse(url);
    _auth = 'Bearer $token';
  }

  Future<BunnyData> call(String action, [BunnyData? body]) async {
    final request = await _http
        .openUrl(body == null ? 'GET' : 'POST', _base!.resolve('/bunny/$action'))
        .timeout(const Duration(seconds: 10));
    request.followRedirects = false;
    request.headers.set('Authorization', _auth!);
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
    }
    final response = await request.close().timeout(const Duration(seconds: 25));
    final data = await utf8.decoder.bind(response).join().timeout(const Duration(seconds: 10));
    if (response.statusCode != 200) throw const FormatException();
    return jsonDecode(data) as BunnyData;
  }

  void close() => _http.close(force: true);
}

class BunnyHome extends StatefulWidget {
  const BunnyHome({super.key, this.client});
  final BunnyClient? client;
  @override
  State<BunnyHome> createState() => _BunnyHomeState();
}

class _BunnyHomeState extends State<BunnyHome> {
  late final client = widget.client ?? BunnyClient();
  final partial = ValueNotifier<String>('');
  final draft = TextEditingController();
  BunnyData? data;
  String? space, pending;
  bool busy = false, failed = false, work = false;
  Timer? timer;
  int generation = 0;
  String label(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) LaunchController.active.value?.ready(waitsForEngine: false);
    });
    _load();
  }

  @override
  void dispose() {
    timer?.cancel();
    generation++;
    client.close();
    partial.dispose();
    draft.dispose();
    super.dispose();
  }

  void _poll(int id) {
    timer?.cancel();
    timer = Timer(const Duration(milliseconds: 320), () async {
      try {
        final progress = await client.call('progress');
        if (!mounted || generation != id) return;
        if (progress['active'] == null) {
          await _load(reconnect: false);
        } else {
          if (progress['active']['id'] != data?['active']?['id']) {
            await _load(reconnect: false);
            return;
          }
          partial.value = progress['active']['partial'] as String;
          _poll(id);
        }
      } catch (_) {
        if (mounted && generation == id) setState(() => failed = true);
      }
    });
  }

  Future<void> _load({bool reconnect = true}) async {
    timer?.cancel();
    final id = ++generation;
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      if (reconnect) await client.connect();
      final state = await client.call('state');
      if (!mounted || id != generation) return;
      if (state['preview'] != true) throw const FormatException();
      setState(() {
        partial.value = state['active']?['partial'] as String? ?? '';
        data = state;
        pending = null;
      });
      if (state['active'] != null) _poll(id);
    } catch (_) {
      if (mounted && id == generation) setState(() => failed = true);
    } finally {
      if (mounted && id == generation) setState(() => busy = false);
    }
  }

  Future<void> _change(String action, BunnyData input) async {
    if (busy || failed) return;
    final id = ++generation;
    timer?.cancel();
    setState(() => busy = true);
    try {
      final result = await client.call(action, input);
      if (!mounted || generation != id) return;
      if (action == 'send') {
        partial.value = '';
        pending = input['text'];
        if (draft.text.trim() == input['text']) draft.clear();
        setState(() {
          data!['active'] = {'id': result['id'], 'partial': ''};
          data!['terminal'] = null;
          busy = false;
        });
        _poll(id);
      } else {
        if (action == 'space') space = result['id'] as String;
        await _load(reconnect: false);
      }
    } catch (_) {
      if (mounted && id == generation) {
        setState(() {
          failed = true;
          busy = false;
        });
      }
    }
  }

  Future<void> _providers() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MbotProviderSettingsPage(
          port: const NativeBotProviders(),
          allowDefault: false,
          testProvider: (provider, model) async {
            // Saving a provider retires the old endpoint. Resolve only when requested.
            final probe = BunnyClient();
            try {
              await probe.connect();
              if (!mounted) return {'ok': false};
              return await probe.call('test', {'providerId': provider, 'modelId': model});
            } finally {
              probe.close();
            }
          },
        ),
      ),
    );
    if (mounted) await _load();
  }

  String roleTitle(String role) => role == 'task' ? label('工作模型', 'Work model') : label('助手模型', 'Assistant model');

  Widget _badge(IconData icon) {
    final colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(color: colors.primaryContainer, borderRadius: BorderRadius.circular(14)),
      child: Padding(
        padding: const EdgeInsets.all(11),
        child: Icon(icon, color: colors.primary, size: 21),
      ),
    );
  }

  Widget _heading(String title) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 0, 20, 14),
    child: Align(
      alignment: Alignment.centerLeft,
      child: Text(title, style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
    ),
  );

  Future<void> _models() async {
    FocusManager.instance.primaryFocus?.unfocus();
    final models = (data?['models'] as List? ?? []).cast<BunnyData>();
    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              _heading(label('模型设置', 'Models')),
              for (final role in ['assistant', 'task'])
                ListTile(
                  leading: _badge(role == 'assistant' ? Icons.chat_bubble_outline_rounded : Icons.work_outline_rounded),
                  title: Text(roleTitle(role)),
                  subtitle: Text(
                    data?[role]?['modelId'] as String? ?? label('未选择', 'Not selected'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  enabled: models.isNotEmpty && !busy && !failed && data?['active'] == null,
                  onTap: () => Navigator.pop(context, role),
                ),
              const Divider(indent: 20, endIndent: 20, height: 24),
              ListTile(
                leading: _badge(Icons.dns_outlined),
                trailing: const Icon(Icons.chevron_right),
                title: Text(label('管理供应商', 'Manage providers')),
                onTap: () => Navigator.pop(context, 'providers'),
              ),
              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
    if (!mounted || choice == null) return;
    if (choice == 'providers') return _providers();
    final picked = await showModalBottomSheet<BunnyData>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 18),
          children: [
            _heading(roleTitle(choice)),
            for (final model in models)
              ListTile(
                leading: _badge(Icons.hub_outlined),
                title: Text(model['modelId'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
                subtitle: Text(model['name'] as String? ?? ''),
                trailing:
                    data?[choice]?['providerId'] == model['providerId'] && data?[choice]?['modelId'] == model['modelId']
                    ? const Icon(Icons.check_circle_rounded)
                    : null,
                onTap: () => Navigator.pop(context, model),
              ),
          ],
        ),
      ),
    );
    if (mounted && picked != null) {
      await _change('model', {'role': choice, 'providerId': picked['providerId'], 'modelId': picked['modelId']});
    }
  }

  Future<void> _space() async {
    FocusManager.instance.primaryFocus?.unfocus();
    final rows = (data!['spaces'] as List).cast<BunnyData>();
    final id = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 18),
          children: [
            _heading(label('空间', 'Spaces')),
            ListTile(
              leading: _badge(Icons.home_outlined),
              selected: space == null,
              trailing: space == null ? const Icon(Icons.check_rounded) : null,
              title: Text(label('主会话', 'Main conversation')),
              onTap: () => Navigator.pop(context, ''),
            ),
            for (final row in rows)
              ListTile(
                leading: _badge(Icons.folder_outlined),
                selected: row['id'] == space,
                trailing: row['id'] == space ? const Icon(Icons.check_rounded) : null,
                title: Text(row['name'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
                onTap: () => Navigator.pop(context, row['id']),
              ),
            ListTile(
              leading: _badge(Icons.add),
              title: Text(label('新建空间', 'New space')),
              onTap: () => Navigator.pop(context, '+'),
            ),
          ],
        ),
      ),
    );
    if (!mounted || id == null) return;
    if (id != '+') {
      setState(() => space = id.isEmpty ? null : id);
      return;
    }
    String name = '';
    final result = await showDialog<String>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          scrollable: true,
          icon: const Icon(Icons.create_new_folder_outlined),
          title: Text(label('新建空间', 'New space')),
          content: TextField(
            autofocus: true,
            maxLength: 80,
            onChanged: (v) => update(() => name = v.trim()),
            decoration: InputDecoration(hintText: label('空间名称', 'Space name')),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: Text(label('取消', 'Cancel'))),
            FilledButton(
              onPressed: name.isEmpty ? null : () => Navigator.pop(context, name),
              child: Text(label('创建', 'Create')),
            ),
          ],
        ),
      ),
    );
    if (mounted && result != null) await _change('space', {'name': result});
  }

  Widget _answer(BuildContext context, String text, {bool streaming = false}) {
    final colors = Theme.of(context).colorScheme;
    final copy = lookupL10n(Localizations.localeOf(context)).commonCopy;
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const BunnyArt(avatar: true),
              const SizedBox(width: 9),
              const Text('Bunny', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
              const Spacer(),
              if (!streaming && text.isNotEmpty)
                IconButton(
                  tooltip: copy,
                  icon: const Icon(Icons.copy_rounded, size: 17),
                  color: colors.onSurfaceVariant,
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: text));
                    if (!context.mounted) return;
                    ScaffoldMessenger.of(context)
                      ..hideCurrentSnackBar()
                      ..showSnackBar(
                        SnackBar(
                          duration: const Duration(seconds: 1),
                          content: Text(lookupL10n(Localizations.localeOf(context)).commonCopied),
                        ),
                      );
                  },
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (text.isEmpty)
            const MbotSkeleton(rows: 1)
          else
            SelectableText(text, style: TextStyle(fontSize: 16, height: 1.65, color: colors.onSurface)),
          if (streaming && text.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: SizedBox(
                width: 42,
                child: LinearProgressIndicator(
                  minHeight: 3,
                  borderRadius: BorderRadius.circular(3),
                  value: MediaQuery.disableAnimationsOf(context) ? 1 : null,
                ),
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final active = data?['active'];
    final selected = work ? 'task' : 'assistant';
    final ready = !busy && !failed && data != null;
    final rows = (data?['messages'] as List? ?? []).cast<BunnyData>().toList();
    if (pending != null) rows.add({'role': 'user', 'text': pending});
    final empty = rows.isEmpty && active == null;
    final area = (data?['spaces'] as List? ?? []).where((row) => row['id'] == space).firstOrNull;
    final model = data?[selected]?['modelId'] as String?;
    final compact = MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom < 420;
    final mutating = active != null || busy;
    final disabled = MediaQuery.disableAnimationsOf(context);
    final actionStyle = IconButton.styleFrom(
      backgroundColor: colors.surfaceContainerLow,
      side: BorderSide(color: colors.outlineVariant),
      foregroundColor: colors.onSurface,
    );
    return Scaffold(
      appBar: AppBar(
        centerTitle: true,
        leadingWidth: 66,
        leading: Center(
          child: IconButton(
            style: actionStyle,
            tooltip: label('空间', 'Spaces'),
            icon: const Icon(Icons.folder_open_rounded, size: 21),
            onPressed: ready && active == null ? _space : null,
          ),
        ),
        title: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Bunny',
              style: TextStyle(color: colors.onSurface, fontWeight: FontWeight.w800, fontSize: 20, letterSpacing: -.6),
            ),
            if (area != null)
              Text(
                area['name'] as String,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12, color: colors.primary, fontWeight: FontWeight.w600),
              ),
          ],
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 10),
            child: IconButton(
              tooltip: label('模型设置', 'Models'),
              style: actionStyle,
              icon: const Icon(Icons.tune_rounded, size: 21),
              onPressed: active == null ? _models : null,
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 740),
            child: Column(
              children: [
                if (busy && data != null) const LinearProgressIndicator(minHeight: 2),
                Expanded(
                  child: data == null && !failed
                      ? const SingleChildScrollView(child: MbotSkeleton(rows: 3))
                      : MbotPaneTransition(
                          identity: empty,
                          child: empty
                              ? Center(
                                  child: SingleChildScrollView(
                                    padding: const EdgeInsets.symmetric(horizontal: 20),
                                    child: Column(
                                      children: [
                                        if (!compact) const BunnyArt(),
                                        const SizedBox(height: 14),
                                        Text(
                                          work
                                              ? label('交给工作模型处理', 'Delegate to work model')
                                              : label('今天想做什么？', 'What’s on your mind?'),
                                          textAlign: TextAlign.center,
                                          style: theme.textTheme.headlineSmall?.copyWith(
                                            fontWeight: FontWeight.w700,
                                            letterSpacing: -.6,
                                          ),
                                        ),
                                        const SizedBox(height: 16),
                                        if (ready && model == null)
                                          FilledButton.tonalIcon(
                                            style: FilledButton.styleFrom(
                                              backgroundColor: colors.primaryContainer,
                                              foregroundColor: colors.primary,
                                            ),
                                            onPressed: _models,
                                            icon: const Icon(Icons.tune_rounded, size: 18),
                                            label: Text(label('设置模型', 'Set up models')),
                                          ),
                                      ],
                                    ),
                                  ),
                                )
                              : ListView.builder(
                                  reverse: true,
                                  keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 10),
                                  itemCount: rows.length + (active == null ? 0 : 1),
                                  itemBuilder: (context, i) {
                                    if (i == 0 && active != null) {
                                      return ValueListenableBuilder<String>(
                                        valueListenable: partial,
                                        builder: (context, text, _) => _answer(context, text, streaming: true),
                                      );
                                    }
                                    final row = rows[rows.length - 1 - i + (active == null ? 0 : 1)];
                                    if (row['role'] != 'user') return _answer(context, row['text'] as String);
                                    return Align(
                                      alignment: Alignment.centerRight,
                                      child: Container(
                                        constraints: BoxConstraints(
                                          maxWidth: (MediaQuery.sizeOf(context).width.clamp(0, 740) - 40) * .87,
                                        ),
                                        margin: const EdgeInsets.symmetric(vertical: 12),
                                        padding: const EdgeInsets.symmetric(horizontal: 17, vertical: 12),
                                        decoration: BoxDecoration(
                                          color: colors.primaryContainer,
                                          borderRadius: const BorderRadius.only(
                                            topLeft: Radius.circular(22),
                                            topRight: Radius.circular(22),
                                            bottomLeft: Radius.circular(22),
                                            bottomRight: Radius.circular(6),
                                          ),
                                        ),
                                        child: SelectableText(
                                          row['text'] as String,
                                          style: TextStyle(fontSize: 16, height: 1.5, color: colors.onPrimaryContainer),
                                        ),
                                      ),
                                    );
                                  },
                                ),
                        ),
                ),
                if (failed || ['failed', 'unknown', 'aborted'].contains(data?['terminal']))
                  ConstrainedBox(
                    constraints: BoxConstraints(maxHeight: compact ? 52 : 100),
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.symmetric(horizontal: 20),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              failed
                                  ? label('连接中断，请核对消息后再发送', 'Check history before resending')
                                  : data?['terminal'] == 'aborted'
                                  ? label('已停止', 'Stopped')
                                  : label('回复未完成，请检查模型配置', 'Reply incomplete. Check model settings.'),
                              style: TextStyle(fontSize: 13, color: failed ? colors.error : colors.onSurfaceVariant),
                            ),
                          ),
                          if (failed)
                            TextButton(onPressed: busy ? null : () => _load(), child: Text(label('重连', 'Reconnect'))),
                        ],
                      ),
                    ),
                  ),
                AnimatedContainer(
                  duration: disabled ? Duration.zero : const Duration(milliseconds: 180),
                  margin: EdgeInsets.fromLTRB(14, 8, 14, compact ? 6 : 16),
                  padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                  decoration: BoxDecoration(
                    color: colors.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(28),
                    border: Border.all(color: work ? colors.primary : colors.outlineVariant),
                    boxShadow: [
                      BoxShadow(
                        color: colors.shadow.withValues(alpha: .06),
                        blurRadius: 22,
                        offset: const Offset(0, 6),
                      ),
                    ],
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      TextField(
                        controller: draft,
                        enabled: !busy,
                        minLines: 1,
                        maxLines: compact ? 1 : 4,
                        maxLength: 16000,
                        decoration: InputDecoration(
                          filled: false,
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          disabledBorder: InputBorder.none,
                          counterText: '',
                          contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
                          hintMaxLines: 1,
                          hintStyle: TextStyle(color: colors.onSurfaceVariant, fontSize: 16),
                          hintText: work
                              ? label('交给工作模型处理', 'Delegate to work model')
                              : label('给 Bunny 发消息', 'Message Bunny'),
                        ),
                      ),
                      Row(
                        children: [
                          Semantics(
                            selected: work,
                            child: TextButton.icon(
                              style: TextButton.styleFrom(
                                backgroundColor: work ? colors.primaryContainer : colors.surfaceContainer,
                                foregroundColor: work ? colors.primary : colors.onSurfaceVariant,
                                padding: const EdgeInsets.symmetric(horizontal: 12),
                                minimumSize: const Size(0, 36),
                              ),
                              icon: Icon(work ? Icons.check_rounded : Icons.work_outline_rounded, size: 16),
                              label: Text(label('交办', 'Work'), maxLines: 1, overflow: TextOverflow.ellipsis),
                              onPressed: ready && !mutating ? () => setState(() => work = !work) : null,
                            ),
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: TextButton(
                              style: TextButton.styleFrom(
                                foregroundColor: colors.onSurfaceVariant,
                                padding: const EdgeInsets.symmetric(horizontal: 4),
                              ),
                              onPressed: active == null ? _models : null,
                              child: Row(
                                mainAxisAlignment: MainAxisAlignment.start,
                                children: [
                                  Flexible(
                                    child: Text(
                                      model ?? roleTitle(selected),
                                      style: const TextStyle(fontSize: 13),
                                      overflow: TextOverflow.ellipsis,
                                      maxLines: 1,
                                    ),
                                  ),
                                  const Icon(Icons.expand_more_rounded, size: 17),
                                ],
                              ),
                            ),
                          ),
                          if (active != null)
                            IconButton.filled(
                              tooltip: label('停止', 'Stop'),
                              onPressed: ready ? () => _change('stop', {'id': active['id']}) : null,
                              icon: const Icon(Icons.stop_rounded),
                            )
                          else
                            ValueListenableBuilder(
                              valueListenable: draft,
                              builder: (context, v, _) => IconButton.filled(
                                tooltip: label('发送', 'Send'),
                                style: IconButton.styleFrom(
                                  disabledBackgroundColor: colors.primaryContainer,
                                  disabledForegroundColor: colors.onPrimaryContainer.withValues(alpha: .5),
                                ),
                                onPressed: !ready || v.text.trim().isEmpty
                                    ? null
                                    : model == null
                                    ? _models
                                    : () =>
                                          _change('send', {'role': selected, 'spaceId': space, 'text': v.text.trim()}),
                                icon: const Icon(Icons.arrow_upward_rounded),
                              ),
                            ),
                        ],
                      ),
                    ],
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
