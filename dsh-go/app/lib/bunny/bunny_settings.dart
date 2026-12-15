// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import '../remote/secret_store.dart';
import 'bunny_theme.dart';

const bunnyPermissionModes = ['default', 'auto', 'bypassPermissions'];

String bunnyPermissionShort(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '自动' : 'Auto',
    'bypassPermissions' => zh ? '完全' : 'Full',
    _ => zh ? '询问' : 'Ask',
  };
}

String bunnyPermissionTitle(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '自动' : 'Auto',
    'bypassPermissions' => zh ? '完全访问' : 'Full access',
    _ => zh ? '询问' : 'Ask',
  };
}

String bunnyPermissionDescription(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '仅高风险时询问' : 'Ask only for high-risk actions',
    'bypassPermissions' => zh ? '不确认直接运行' : 'Run without confirmation',
    _ => zh ? '敏感操作需确认' : 'Confirm sensitive actions',
  };
}

IconData bunnyPermissionIcon(String mode) => switch (mode) {
  'auto' => Icons.shield_moon_outlined,
  'bypassPermissions' => Icons.gpp_maybe_outlined,
  _ => Icons.shield_outlined,
};

/// Local ASR key (encrypted [SecretStore]) and microphone visibility
/// (SharedPreferences). Never stores the key in plain preferences.
class BunnySettings {
  BunnySettings({SecretStore? store, Future<SharedPreferences> Function()? prefs})
    : _store = store ?? SecureSecretStore(),
      _prefs = prefs ?? SharedPreferences.getInstance;

  static const asrSecretKey = 'bunny_asr';
  static const micPrefsKey = 'bunny_asr_mic';
  final SecretStore _store;
  final Future<SharedPreferences> Function() _prefs;

  Future<String?> readAsrKey() async {
    try {
      final value = await _store.read(asrSecretKey);
      return value == null || value.trim().isEmpty ? null : value.trim();
    } catch (_) {
      return null;
    }
  }

  Future<void> writeAsrKey(String value) => _store.write(asrSecretKey, value);
  Future<void> clearAsrKey() => _store.delete(asrSecretKey);

  Future<bool> readShowMic() async {
    try {
      final prefs = await _prefs();
      return prefs.getBool(micPrefsKey) ?? true;
    } catch (_) {
      return true;
    }
  }

  Future<void> writeShowMic(bool value) async {
    final prefs = await _prefs();
    await prefs.setBool(micPrefsKey, value);
  }
}

class BunnyAsrException implements Exception {
  const BunnyAsrException();
}

/// MiniMax Speech-to-Text (`/v1/speech_to_text`, model `asr-1.0`). Errors are
/// generic: the key, request or provider body never appear in a message.
class BunnyAsr {
  BunnyAsr({http.Client? client}) : _client = client ?? http.Client();
  final http.Client _client;

  Future<String> transcribe({required String key, required Uint8List wav}) async {
    try {
      final request = http.MultipartRequest(
        'POST',
        Uri.parse('https://api.minimax.cn/v1/speech_to_text'),
      );
      request.headers['Authorization'] = 'Bearer $key';
      request.fields['model'] = 'asr-1.0';
      request.files.add(http.MultipartFile.fromBytes('file', wav, filename: 'speech.wav'));
      final streamed = await _client.send(request).timeout(const Duration(seconds: 90));
      final body = await streamed.stream.bytesToString().timeout(const Duration(seconds: 20));
      if (streamed.statusCode < 200 || streamed.statusCode >= 300) throw const BunnyAsrException();
      final text = _extract(jsonDecode(body));
      if (text == null || text.trim().isEmpty) throw const BunnyAsrException();
      return text.trim();
    } on BunnyAsrException {
      rethrow;
    } catch (_) {
      throw const BunnyAsrException();
    }
  }

  String? _extract(Object? value, [int depth = 0]) {
    if (depth > 4 || value is! Map) return null;
    final direct = value['text'];
    if (direct is String && direct.trim().isNotEmpty) return direct;
    for (final name in const ['result', 'data', 'audio', 'transcription']) {
      final found = _extract(value[name], depth + 1);
      if (found != null) return found;
    }
    return null;
  }

  void close() => _client.close();
}

class BunnySettingsPage extends StatefulWidget {
  const BunnySettingsPage({
    super.key,
    required this.settings,
    required this.permission,
    required this.onPermission,
  });

  final BunnySettings settings;
  final String permission;
  final Future<void> Function(String mode) onPermission;

  @override
  State<BunnySettingsPage> createState() => _BunnySettingsPageState();
}

class _BunnySettingsPageState extends State<BunnySettingsPage> {
  final _key = TextEditingController();
  bool _obscure = true;
  bool _showMic = true;
  bool _saved = false;
  bool _loaded = false;
  bool _working = false;
  late String _permission = widget.permission;

  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _key.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final key = await widget.settings.readAsrKey();
    final mic = await widget.settings.readShowMic();
    if (!mounted) return;
    setState(() {
      _key.text = key ?? '';
      _saved = key != null && key.isNotEmpty;
      _showMic = mic;
      _loaded = true;
    });
  }

  Future<void> _save() async {
    final value = _key.text.trim();
    if (value.isEmpty || value.length > 8192 || value.codeUnits.any((c) => c < 33 || c > 126)) {
      _notify(_label('请输入有效的 ASR Key', 'Enter a valid ASR key'));
      return;
    }
    setState(() => _working = true);
    try {
      await widget.settings.writeAsrKey(value);
      if (!mounted) return;
      setState(() {
        _saved = true;
        _working = false;
      });
      _notify(_label('已保存', 'Saved'));
    } catch (_) {
      if (mounted) setState(() => _working = false);
      _notify(_label('保存失败', 'Could not save'));
    }
  }

  Future<void> _clear() async {
    setState(() => _working = true);
    try {
      await widget.settings.clearAsrKey();
      if (!mounted) return;
      setState(() {
        _key.clear();
        _saved = false;
        _working = false;
      });
    } catch (_) {
      if (mounted) setState(() => _working = false);
      _notify(_label('操作失败', 'Could not clear'));
    }
  }

  Future<void> _toggleMic(bool value) async {
    setState(() => _showMic = value);
    try {
      await widget.settings.writeShowMic(value);
    } catch (_) {
      if (mounted) setState(() => _showMic = !value);
    }
  }

  void _notify(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(duration: const Duration(seconds: 2), content: Text(text)));
  }

  Future<void> _choosePermission() async {
    final result = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  _label('权限模式', 'Permission mode'),
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ),
            for (final mode in bunnyPermissionModes)
              ListTile(
                key: Key('bunny.permission.option.$mode'),
                leading: Icon(bunnyPermissionIcon(mode)),
                title: Text(bunnyPermissionTitle(context, mode)),
                subtitle: Text(bunnyPermissionDescription(context, mode)),
                trailing: _permission == mode ? const Icon(Icons.check_rounded) : null,
                onTap: () => Navigator.pop(context, mode),
              ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (result == null || !mounted || result == _permission) return;
    try {
      await widget.onPermission(result);
      if (mounted) setState(() => _permission = result);
    } catch (_) {
      _notify(_label('权限设置失败', 'Could not update permission'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(title: Text(_label('语音识别模型', 'Speech recognition'))),
        body: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 740),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
              children: [
                Text(
                  _label('语音识别', 'Speech to text'),
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                Text(
                  _label(
                    '配置 MiniMax ASR Key 后，对话框会显示麦克风按钮。Key 仅保存在本机加密存储中。',
                    'With a MiniMax ASR key, the composer shows a microphone. The key stays in encrypted storage on this device.',
                  ),
                  style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant, height: 1.45),
                ),
                const SizedBox(height: 14),
                TextField(
                  key: const Key('bunny.settings.asrKey'),
                  controller: _key,
                  enabled: !_working && _loaded,
                  obscureText: _obscure,
                  autocorrect: false,
                  enableSuggestions: false,
                  maxLength: 8192,
                  decoration: InputDecoration(
                    labelText: _label('ASR Key', 'ASR key'),
                    helperText: _saved ? _label('已保存', 'Saved') : _label('未配置', 'Not configured'),
                    counterText: '',
                    suffixIcon: IconButton(
                      tooltip: _obscure ? _label('显示 Key', 'Show key') : _label('隐藏 Key', 'Hide key'),
                      icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                      onPressed: () => setState(() => _obscure = !_obscure),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    FilledButton(
                      key: const Key('bunny.settings.saveKey'),
                      onPressed: _working || !_loaded ? null : _save,
                      child: Text(_label('保存', 'Save')),
                    ),
                    const SizedBox(width: 10),
                    TextButton(
                      key: const Key('bunny.settings.clearKey'),
                      onPressed: _working || !_loaded || !_saved ? null : _clear,
                      child: Text(_label('清除', 'Clear')),
                    ),
                  ],
                ),
                const Divider(height: 34),
                SwitchListTile(
                  key: const Key('bunny.settings.mic'),
                  contentPadding: EdgeInsets.zero,
                  title: Text(_label('显示麦克风按钮', 'Show microphone button')),
                  subtitle: Text(_label('关闭后即使配置了 Key 也不显示麦克风', 'Hides the microphone even when a key is set')),
                  value: _showMic,
                  onChanged: _working || !_loaded ? null : _toggleMic,
                ),
                const Divider(height: 30),
                ListTile(
                  key: const Key('bunny.settings.permission'),
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(bunnyPermissionIcon(_permission)),
                  title: Text(_label('权限模式', 'Permission mode')),
                  subtitle: Text(bunnyPermissionDescription(context, _permission)),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(bunnyPermissionTitle(context, _permission)),
                      const Icon(Icons.chevron_right),
                    ],
                  ),
                  onTap: _choosePermission,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
