// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/l10n.dart';

class BunnyMmx {
  static const channel = MethodChannel('minimax/bot-settings');

  static Future<Map> state({bool compact = false}) async =>
      (await channel.invokeMethod<Map>('mmxState', compact ? {'compact': true} : null))!;

  static Future<bool> ready() async {
    try {
      return (await state(compact: true))['ready'] == true;
    } catch (_) {
      return false;
    }
  }

  static Future<String> transcribe(Uint8List wav) async =>
      (await channel.invokeMethod<String>('mmxMic', {'bytes': wav}))!;

  // The selected bytes travel to Main once, never via the guest's chat history.
  static Future<bool> approve(
    BuildContext context,
    String id,
    String question, {
    Future<PlatformFile?> Function()? pick,
    bool Function()? valid,
  }) async {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final messenger = ScaffoldMessenger.of(context);
    final data = <String, dynamic>{'id': id, 'question': question};
    var problem = zh ? '请在账号页授权 MMX，或在 MMX CLI 选择自备 Key。' : 'Authorize MMX under Accounts or select your own key in MMX CLI.';
    try {
      final source = await state(compact: true);
      if (source['ready'] != true) throw StateError('disabled');
      if (source['provider'] != null) data['provider'] = source['provider'];
      if (!context.mounted) return false;
      final image = question.startsWith('MMX · vision describe\n');
      if (image || question.startsWith('MMX · speech transcribe\n')) {
        problem = image
            ? (zh ? '请选择 10 MB 以内的 JPG、PNG、WebP 或 GIF。' : 'Choose a JPG, PNG, WebP or GIF up to 10 MiB.')
            : (zh ? '请选择 10 MB 以内的 WAV、MP3、M4A、FLAC 或 OGG。' : 'Choose a WAV, MP3, M4A, FLAC or OGG up to 10 MiB.');
        final picked = await (pick ?? FilePicker.pickFile)();
        if (picked == null || !context.mounted) return false;
        var ext = picked.name.split('.').last.toLowerCase();
        if (ext == 'jpg') ext = 'jpeg';
        if (!(image ? ['jpeg', 'png', 'webp', 'gif'] : ['wav', 'mp3', 'm4a', 'flac', 'ogg']).contains(ext)) {
          throw FormatException();
        }
        final bytes = BytesBuilder(copy: false);
        await for (final chunk in picked.readAsByteStream()) {
          if (bytes.length + chunk.length > 10485760) throw FormatException();
          bytes.add(chunk);
        }
        if (bytes.isEmpty) throw FormatException();
        data.addAll({'bytes': bytes.takeBytes(), 'extension': ext});
      }
      if (!context.mounted) return false;
      problem = zh ? '授权未生效，请检查设置或重新发起请求。' : 'Approval failed. Check settings or request again.';
      if(valid!=null && !valid()) return false;
      return await channel.invokeMethod<bool>('mmxApprove', data) == true;
    } catch (_) {
      if (messenger.mounted) messenger.showSnackBar(SnackBar(content: Text(problem)));
      return false;
    }
  }
}

class BunnyMmxPage extends StatefulWidget {
  const BunnyMmxPage({super.key});
  @override
  State<BunnyMmxPage> createState() => _MmxPageState();
}

class _MmxPageState extends State<BunnyMmxPage> with WidgetsBindingObserver {
  final voice = TextEditingController();
  Map? state;
  String? selected;
  bool busy = false, verified = false, dirty = false;
  String? message;
  Timer? timer;
  int index = 0;
  final statuses = <String, String>{};
  String tr(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  bool current = false;
  bool _stateDue = true;
  bool get _visible => current && (WidgetsBinding.instance.lifecycleState == null ||
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed);
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    current = ModalRoute.isCurrentOf(context) == true && TickerMode.valuesOf(context).enabled;
    _schedule();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _schedule();

  void _schedule() {
    timer?.cancel();
    timer = null;
    if (_visible && _stateDue && !busy && !dirty) {
      // Defer until the route has finished notifying its dependents.
      scheduleMicrotask(() {
        if (mounted && _visible && _stateDue && !busy && !dirty) unawaited(_load(reconcile: true));
      });
      return;
    }
    final jobs = state?['jobs'] as List?;
    if (!current || busy || dirty || jobs == null || jobs.isEmpty ||
        WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) {
      return;
    }
    timer = Timer(const Duration(seconds: 15), () {
      if (mounted && _visible && !busy && !dirty) _load(job: jobs[index++ % jobs.length] as String);
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    voice.dispose();
    super.dispose();
  }

  Future<void> _load({bool save = false, bool verify = false, bool reconcile = false, String? job}) async {
    if (busy) return;
    _stateDue = false;
    timer?.cancel();
    setState(() {
      busy = true;
      if (!reconcile) message = null;
      if (save || verify) verified = false;
    });
    try {
      if (job != null) {
        final status = await BunnyMmx.channel.invokeMethod<String>('mmxPoll', {'task': job, 'provider': state?['provider']});
        if (!mounted) return;
        statuses[job] = status ?? 'Unknown';
        if (status == 'Failed') message = tr('视频生成失败', 'Video generation failed');
      }
      if (job != null && !_visible) {
        _stateDue = true;
        return;
      }
      if (verify) await BunnyMmx.channel.invokeMethod('mmxVerify', {'provider': state?['provider']});
      final next = save
          ? (await BunnyMmx.channel.invokeMethod<Map>('mmxSave', {'provider': selected, 'voice': voice.text}))!
          : await BunnyMmx.state();
      if (!mounted) return;
      final switched = state?['provider'] != next['provider'];
      if (switched) {
        statuses.clear();
        verified = false;
      }
      state = next;
      selected = next['followAccount'] == true ? 'mmx-current'
          : next['ready'] == true ? next['provider'] as String : null;
      voice.text = next['voice'] as String;
      dirty = false;
      if (verify && !switched) verified = true;
      if (save) message = tr('设置已保存', 'Settings saved');
    } catch (_) {
      if (!mounted) return;
      if (job != null && !_visible) {
        _stateDue = true;
      } else if (verify || job != null) {
        try {
          final current = await BunnyMmx.state();
          if (mounted && current['provider'] != state?['provider']) {
            statuses.clear();
            verified = false;
            state = current;
            selected = current['followAccount'] == true ? 'mmx-current' : current['provider'] as String?;
          }
        } catch (_) {
          statuses.clear();
          verified = false;
          state = null;
        }
      }
      if (mounted) {
        message = verify
            ? tr('验证失败，请检查 Key、地区、套餐权限和网络。', 'Verification failed. Check key, region, plan and connection.')
            : tr('操作失败，请检查网络与供应商配置。', 'Check your network and provider settings.');
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
        _schedule();
      }
    }
  }

  Future<void> _file(Map file, String action) async {
    try {
      if (action == 'delete') {
        if (await showDialog<bool>(
              context: context,
              builder: (c) => AlertDialog(
                title: Text(tr('删除这份本地作品？', 'Delete this local file?')),
                actions: [
                  TextButton(onPressed: () => Navigator.pop(c, false), child: Text(tr('取消', 'Cancel'))),
                  TextButton(onPressed: () => Navigator.pop(c, true), child: Text(tr('删除', 'Delete'))),
                ],
              ),
            ) !=
            true) {
          return;
        }
        await BunnyMmx.channel.invokeMethod('mmxDelete', {'name': file['name']});
        if (mounted) await _load();
      } else {
        await const MethodChannel('dsh/files').invokeMethod(action, {'name': file['name'], 'path': file['path']});
        if (mounted && action == 'saveToDownloads') {
          setState(() {
            message = tr('已保存到下载目录', 'Saved to Downloads');
          });
        }
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          message = tr('无法操作此文件', 'File operation failed');
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final providers = (state?['providers'] as List? ?? []).whereType<Map>();
    final options = providers.where((p) => !p['id'].toString().startsWith('mmx-'));
    final linked = providers.any((p) => p['id'].toString().startsWith('mmx-'));
    final enabled = state?['ready'] == true && !dirty;
    final files = (state?['files'] as List? ?? []).whereType<Map>().toList();
    final jobs = state?['jobs'] as List? ?? [];
    return Scaffold(
      appBar: AppBar(
        title: Text(lookupL10n(Localizations.localeOf(context)).bunnyExecMmxTitle),
        actions: [
          IconButton(
            onPressed: busy || dirty ? null : () => _load(),
            tooltip: tr('刷新', 'Refresh'),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 40),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (state != null) ...[
              Text(tr('媒体与语音', 'Media and voice'), style: theme.textTheme.titleLarge),
              const SizedBox(height: 8),
              Text(
                tr('MMX CLI 和语音输入共用所选凭据。订阅登录不包含媒体授权。','MMX CLI and voice input share credentials. Media requires separate authorization.'),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<String>(
                key: ValueKey(selected),
                initialValue: selected ?? '',
                isExpanded: true,
                decoration: InputDecoration(
                  labelText: tr('凭据来源', 'Credential source'),
                  border: const OutlineInputBorder(),
                ),
                items: [
                  DropdownMenuItem(value: '', child: Text(tr('关闭 MMX CLI 和语音输入', 'Disable MMX CLI and voice input'))),
                  DropdownMenuItem(value: 'mmx-current', child: Text(tr('跟随当前账号', 'Follow current account'))),
                  for (final p in options)
                    DropdownMenuItem(
                      value: p['id'] as String,
                      child: Text("${p['name']} · ${p['host']}", overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: busy
                    ? null
                    : (id) => setState(() {
                        selected = id == '' ? null : id;
                        dirty = true;
                        timer?.cancel();
                        verified = false;
                        message = null;
                      }),
              ),
              if (selected == 'mmx-current' && !linked)
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text(
                    tr(
                      '请在设置 → MiniMax 账号中授权 MMX 与语音识别，或选择自备 Key。',
                      'Authorize MMX and transcription under MiniMax account, or select your own key.',
                    ),
                  ),
                ),
              const SizedBox(height: 16),
              TextField(
                controller: voice,
                enabled: !busy,
                onChanged: (_) {
                  if (!dirty) {
                    setState(() {
                      dirty = true;
                      timer?.cancel();
                    });
                  }
                },
                decoration: InputDecoration(labelText: tr('合成音色 ID', 'Voice ID'), border: const OutlineInputBorder()),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 12,
                children: [
                  FilledButton(
                    onPressed: busy ? null : () => _load(save: true),
                    child: Text(tr('保存设置', 'Save settings')),
                  ),
                  OutlinedButton(
                    onPressed: busy || !enabled ? null : () => _load(verify: true),
                    child: Text(selected == 'mmx-current' ? tr('验证授权', 'Verify authorization') : tr('验证 Key', 'Verify key')),
                  ),
                ],
              ),
              if (verified && enabled) Text(tr('凭据验证成功，各项能力取决于套餐权限。', 'Credentials verified. Features depend on your plan.')),
              if (enabled)
                Text(
                  tr(
                    '语音输入同样使用此凭据。',
                    'Voice input also uses these credentials.',
                  ),
                ),
            ],
            if (message != null) Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Text(message!)),
            const Divider(height: 36),
            Text(tr('媒体工具', 'Media tools'), style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            Text(
              tr(
                '在聊天中请 Bunny 生成图片、视频或语音。识图和转写时，点允许后再选择要发送的文件。每次调用都要确认，可能产生费用。',
                'Ask Bunny for an image, video or voice clip. For vision and transcription, choose a file after approving. Each call requires confirmation and may incur charges.',
              ),
            ),
            const SizedBox(height: 8),
            Text('image-01 · MiniMax-Hailuo-2.3 · speech-2.8-hd · asr-1.0 · VLM', style: theme.textTheme.bodySmall),
            const Divider(height: 36),
            Text(tr('我的作品', 'My creations'), style: theme.textTheme.titleMedium),
            if (files.isEmpty && jobs.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text(tr('生成的图片、视频和语音会显示在这里。', 'Your generated images, videos and audio appear here.')),
              ),
            for (final id in jobs)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.movie_outlined),
                title: Text(tr('视频生成中', 'Video pending')),
                subtitle: Text("$id · ${statuses[id] ?? 'submitted'}"),
                trailing: IconButton(
                  icon: const Icon(Icons.sync),
                  tooltip: tr('查询进度', 'Check progress'),
                  onPressed: busy || dirty ? null : () => _load(job: id as String),
                ),
              ),
            for (final file in files)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  file['name'].endsWith('.mp3')
                      ? Icons.audiotrack
                      : file['name'].endsWith('.mp4')
                      ? Icons.movie_outlined
                      : Icons.image_outlined,
                ),
                title: Text(file['name'], maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text("${(file['size'] / 1024).round()} KB"),
                onTap: () => _file(file, 'open'),
                trailing: PopupMenuButton<String>(
                  enabled: !dirty && !busy,
                  onSelected: (a) => _file(file, a),
                  itemBuilder: (_) => [
                    PopupMenuItem(value: 'saveToDownloads', child: Text(tr('保存到下载目录', 'Save to Downloads'))),
                    PopupMenuItem(value: 'delete', child: Text(tr('删除', 'Delete'))),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
