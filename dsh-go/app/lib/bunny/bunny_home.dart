// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mbot_settings/mbot_settings.dart';

import '../bot/bot_providers.dart';
import '../launch/launch_state.dart';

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
          setState(() => data!['active'] = progress['active']);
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

  Future<void> _models() async {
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
              for (final role in ['assistant', 'task'])
                ListTile(
                  leading: Icon(role == 'assistant' ? Icons.chat_bubble_outline_rounded : Icons.work_outline_rounded),
                  title: Text(roleTitle(role)),
                  subtitle: Text(data?[role]?['modelId'] as String? ?? label('未选择', 'Not selected')),
                  trailing: const Icon(Icons.chevron_right),
                  enabled: models.isNotEmpty && !busy && !failed && data?['active'] == null,
                  onTap: () => Navigator.pop(context, role),
                ),
              const Divider(),
              ListTile(
                leading: const Icon(Icons.tune_rounded),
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
          children: [
            ListTile(title: Text(roleTitle(choice), style: Theme.of(context).textTheme.titleLarge)),
            for (final model in models)
              ListTile(
                title: Text(model['modelId'] as String),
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
    final rows = (data!['spaces'] as List).cast<BunnyData>();
    final id = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(title: Text(label('主会话', 'Main conversation')), onTap: () => Navigator.pop(context, '')),
            for (final row in rows)
              ListTile(title: Text(row['name'] as String), onTap: () => Navigator.pop(context, row['id'])),
            ListTile(
              leading: const Icon(Icons.add),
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

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final active = data?['active'];
    final selected = work ? 'task' : 'assistant';
    final ready = !busy && !failed && data != null;
    final rows = (data?['messages'] as List? ?? []).cast<BunnyData>().toList();
    if (pending != null) rows.add({'role': 'user', 'text': pending});
    if (active != null) rows.add({'role': 'assistant', 'text': active['partial']});
    final area = (data?['spaces'] as List? ?? []).where((row) => row['id'] == space).firstOrNull;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Bunny'),
        centerTitle: true,
        leading: IconButton(
          tooltip: label('空间', 'Spaces'),
          icon: const Icon(Icons.folder_open_rounded),
          onPressed: ready && active == null ? _space : null,
        ),
        actions: [
          IconButton(
            tooltip: label('模型设置', 'Models'),
            icon: const Icon(Icons.tune_rounded),
            onPressed: active == null ? _models : null,
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 740),
            child: Column(
              children: [
                if (busy) const LinearProgressIndicator(minHeight: 2),
                if (area != null)
                  ActionChip(
                    label: Text(area['name'] as String, overflow: TextOverflow.ellipsis),
                    onPressed: ready && active == null ? _space : null,
                  ),
                Expanded(
                  child: data == null && !failed
                      ? const SingleChildScrollView(child: MbotSkeleton())
                      : MbotPaneTransition(
                          identity: rows.isEmpty,
                          child: rows.isEmpty
                              ? Center(
                                  child: SingleChildScrollView(
                                    child: Column(
                                      children: [
                                        const Icon(Icons.cruelty_free_rounded, size: 68, color: Color(0xff9481ef)),
                                        const SizedBox(height: 20),
                                        Text(
                                          label('今天想做什么？', 'What’s on your mind?'),
                                          style: theme.textTheme.headlineSmall,
                                        ),
                                        const SizedBox(height: 12),
                                        if (ready && data?[selected] == null)
                                          TextButton(onPressed: _models, child: Text(label('设置模型', 'Set up models'))),
                                      ],
                                    ),
                                  ),
                                )
                              : ListView.builder(
                                  reverse: true,
                                  padding: const EdgeInsets.all(16),
                                  itemCount: rows.length,
                                  itemBuilder: (context, i) {
                                    final row = rows[rows.length - 1 - i];
                                    final user = row['role'] == 'user';
                                    return Align(
                                      alignment: user ? Alignment.centerRight : Alignment.centerLeft,
                                      child: Container(
                                        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .82),
                                        margin: const EdgeInsets.symmetric(vertical: 6),
                                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                                        decoration: BoxDecoration(
                                          borderRadius: BorderRadius.circular(20),
                                          color: user ? colors.primaryContainer : colors.surfaceContainerLow,
                                        ),
                                        child: row['text'] == ''
                                            ? const SizedBox.square(
                                                dimension: 18,
                                                child: CircularProgressIndicator(strokeWidth: 2),
                                              )
                                            : SelectableText(
                                                row['text'] as String,
                                                style: theme.textTheme.bodyLarge?.copyWith(height: 1.45),
                                              ),
                                      ),
                                    );
                                  },
                                ),
                        ),
                ),
                if (failed)
                  ListTile(
                    title: Text(label('连接中断，请核对消息后再发送', 'Check history before resending')),
                    trailing: TextButton(onPressed: busy ? null : () => _load(), child: Text(label('重连', 'Reconnect'))),
                  ),
                if (!failed && ['failed', 'unknown', 'aborted'].contains(data?['terminal']))
                  Text(
                    data?['terminal'] == 'aborted'
                        ? label('已停止', 'Stopped')
                        : label('回复未完成，请检查模型配置', 'Reply incomplete. Check model settings.'),
                  ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(14, 6, 14, 12),
                  child: Material(
                    color: colors.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(26),
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: Column(
                        children: [
                          TextField(
                            controller: draft,
                            enabled: !busy,
                            minLines: 1,
                            maxLines: 5,
                            maxLength: 16000,
                            decoration: InputDecoration(
                              border: InputBorder.none,
                              counterText: '',
                              contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                              hintText: work
                                  ? label('交给工作模型处理', 'Delegate to work model')
                                  : label('给 Bunny 发消息', 'Message Bunny'),
                            ),
                          ),
                          Row(
                            children: [
                              ChoiceChip(
                                label: Text(label('交办', 'Work')),
                                selected: work,
                                onSelected: ready && active == null ? (v) => setState(() => work = v) : null,
                              ),
                              Expanded(
                                child: TextButton(
                                  onPressed: active == null ? _models : null,
                                  child: Text(
                                    data?[selected]?['modelId'] as String? ?? roleTitle(selected),
                                    overflow: TextOverflow.ellipsis,
                                    maxLines: 1,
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
                                    onPressed: !ready || v.text.trim().isEmpty
                                        ? null
                                        : data?[selected] == null
                                        ? _models
                                        : () => _change('send', {
                                            'role': selected,
                                            'spaceId': space,
                                            'text': v.text.trim(),
                                          }),
                                    icon: const Icon(Icons.arrow_upward_rounded),
                                  ),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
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
