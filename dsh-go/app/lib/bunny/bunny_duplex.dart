// SPDX-License-Identifier: AGPL-3.0-only
import 'bunny_theme.dart';
import 'bunny_duplex_agent.dart' as agent;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

typedef DuplexCall = Future<Map> Function(String, Map);

String _t(BuildContext context, String zh, String en) =>
    Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

String _requirement(BuildContext context) => _t(context,
    '需 Android 14 及以上、无障碍安全窗口截图能力和麦克风权限。',
    'Requires Android 14+, accessibility with secure window capture, and microphone access.');

class DuplexHost {
  static const _channel = MethodChannel('bunny/duplex');
  static Future<Map> call(String op, Map args) async => (await _channel.invokeMapMethod(op, args))!;
  static String? _attempt;
  static agent.BunnyDuplex? _active;
  static Future<bool> openIfSelected(agent.DuplexCall client) async {
    _channel.setMethodCallHandler((event) async {
      final data = Map<String, dynamic>.from(event.arguments as Map);
      final id = data['attempt'] as String;
      if (event.method == 'begin') {
        if (_active != null) return false;
        late final agent.BunnyDuplex session;
        session = agent.BunnyDuplex(call: client, native: (method, body) async {
          try {
            return Map<String,dynamic>.from(await call('dispatch', {
              'method':method, 'payload':body, 'attempt':id,
            }));
          } finally {
            if (method == 'emergencyStop' && identical(session,_active)) _active = null;
          }
        });
        _active = session;
        _attempt = id;
        try {
          await session.start(navigation: data['navigation'] == true);
          return true;
        } catch (_) {
          if (identical(session,_active)) _active = null;
          return false;
        }
      }
      final active = _active;
      if (active == null || id != _attempt) return false;
      if (event.method == 'end') {
        _active = null;
        await active.stop();
      } else {
        await active.forward(event.method, data);
      }
      return true;
    });
    try {
      return (await call('openIfSelected', const {}))['opened'] == true;
    } on MissingPluginException {
      return false;
    }
  }

  static Future<void> retire() async {
    try {
      await call('retire', const {});
    } on Exception {
      /* Detached host owns cleanup. */
    }
  }

  static Future<bool> browser(Uri url) => launchUrl(url, mode: LaunchMode.externalApplication);
}

class BunnyDuplexSettings extends StatefulWidget {
  const BunnyDuplexSettings({super.key, required this.general, this.call, this.link = DuplexHost.browser});
  final Widget general;
  final DuplexCall? call;
  final Future<bool> Function(Uri) link;
  @override
  State<BunnyDuplexSettings> createState() => _Modes();
}

class _Modes extends State<BunnyDuplexSettings> {
  Map state = const {};
  bool busy = true, failed = false;
  DuplexCall get call => widget.call ?? DuplexHost.call;
  bool get enabled => state['enabled'] == true;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([String op = 'read']) async {
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      state = await call(op, {'version': state['version']});
    } on Exception {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit() async {
    if (busy) return;
    setState(() => busy = true);
    final real = widget.call == null;
    try {
      if (real) await call('protect', const {});
      if (!mounted) return;
      final page = BunnySlideRoute<Map>.settings(
        builder: (_) => _Editor(initial: state, call: call, link: widget.link),
      );
      final next = await Navigator.push(context, page);
      if (next != null) state = next;
      await page.completed;
    } on Exception {
      failed = true;
    } finally {
      if (real) {
        try {
          await call('unprotect', const {});
        } on Exception {
          failed = true;
        }
      }
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget option(bool omni, String title, String subtitle) => ListTile(
      key: Key(omni ? 'duplex.omni' : 'duplex.general'),
      title: Text(title),
      subtitle: Text(subtitle),
      selected: enabled == omni,
      leading: Icon(enabled == omni ? Icons.radio_button_checked : Icons.radio_button_off),
      onTap: busy || failed || enabled == omni || (omni && state['supportsOmni'] == false)
          ? null
          : () {
              if (omni && state['hasKey'] != true) {
                edit();
              } else {
                load(omni ? 'enable' : 'general');
              }
            },
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(_t(context, '交互模式', 'Interaction mode'), style: Theme.of(context).textTheme.titleSmall),
        option(false, _t(context, '通用模式', 'General'), _t(context, '文字输入、按住说话', 'Type or hold to talk')),
        option(true, _t(context, '全双工模式', 'Full duplex'), _t(context, 'MiniCPM-o 5.5 · Omni 音视频', 'MiniCPM-o 5.5 · Omni audio and video')),
        Text(_requirement(context), key: const Key('duplex.requirement')),
        if (state['supportsOmni'] == false)
          Text(_t(context, '当前系统不支持全双工，请使用通用模式。', 'Duplex unavailable on this device. Use general mode.')),
        if (failed) TextButton(onPressed: busy ? null : () => load(), child: Text(_t(context, '请先结束悬浮窗会话或检查配置，点按重试', 'Close the overlay or check settings, then retry'))),
        if (state['hasKey'] == true)
          ListTile(
            key: const Key('duplex.edit'),
            title: Text(_t(context, 'MiniCPM-o 5.5 配置', 'MiniCPM-o 5.5 settings')),
            subtitle: Text(state['generateAudio'] == true ? _t(context, '文字与语音回复', 'Text and voice replies') : _t(context, '仅文字回复', 'Text replies only')),
            trailing: const Icon(Icons.chevron_right),
            onTap: busy ? null : edit,
          ),
        if (!enabled) widget.general,
      ],
    );
  }
}

class _Editor extends StatefulWidget {
  const _Editor({required this.initial, required this.call, required this.link});
  final Map initial;
  final DuplexCall call;
  final Future<bool> Function(Uri) link;
  @override
  State<_Editor> createState() => _EditorState();
}

class _EditorState extends State<_Editor> with WidgetsBindingObserver {
  final keyInput = TextEditingController();
  late bool generate = widget.initial['generateAudio'] == true;
  bool show = false, busy = false;
  String? error;
  bool get exists => widget.initial['hasKey'] == true;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (show && state != AppLifecycleState.resumed) setState(() => show = false);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    keyInput.clear();
    keyInput.dispose();
    super.dispose();
  }

  Future<void> write(bool delete) async {
    if (busy) return;
    final value = keyInput.text.trim();
    if (!delete && ((!exists && value.isEmpty) || value.length > 8192 || RegExp(r'\s').hasMatch(value))) {
      setState(() => error = _t(context, '请输入有效的 API Key', 'Enter a valid API Key'));
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      show = false;
      error = null;
    });
    try {
      final result = await widget.call(delete ? 'delete' : 'save', {
        'version': widget.initial['version'],
        if (!delete) 'generateAudio': generate,
        if (!delete && value.isNotEmpty) 'key': value,
      });
      if (mounted) Navigator.pop(context, result);
    } on Exception {
      if (mounted) {
        setState(() {
          busy = false;
          error = _t(context, '未更新。请检查账号，修改密钥前请先结束会话。', 'Not updated. Check the account and end the session before changing the key.');
        });
      }
    }
  }

  Widget link(String path, String label) => TextButton(
    key: Key('duplex.$path'),
    onPressed: busy
        ? null
        : () async {
            try {
              if (await widget.link(Uri.https('platform.modelbest.cn', '/console/$path'))) return;
            } on Exception {
              /* generic feedback only */
            }
            if (mounted) setState(() => error = _t(context, '无法打开系统浏览器', 'Cannot open the system browser'));
          },
    child: Text('$label ↗'),
  );
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(title: const Text('MiniCPM-o 5.5')),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(_t(context, '实时语音交流、屏幕感知与手机操作', 'Live conversation, screen awareness and phone actions')),
                Text(_requirement(context)),
                const SizedBox(height: 24),
                TextField(
                  controller: keyInput,
                  enabled: !busy,
                  obscureText: !show,
                  autocorrect: false,
                  enableSuggestions: false,
                  enableIMEPersonalizedLearning: false,
                  autofillHints: null,
                  keyboardType: TextInputType.visiblePassword,
                  decoration: InputDecoration(
                    labelText: 'API Key',
                    hintText: exists ? _t(context, '留空保留原密钥', 'Leave blank to keep your key') : null,
                    suffixIcon: IconButton(
                      key: const Key('duplex.show'),
                      tooltip: show ? _t(context, '隐藏密钥', 'Hide key') : _t(context, '显示密钥', 'Show key'),
                      onPressed: busy ? null : () => setState(() => show = !show),
                      icon: Icon(show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                    ),
                  ),
                ),
                Wrap(children: [link('keys', _t(context, '获取 API Key', 'Get API Key')), link('login', _t(context, '注册账号', 'Register'))]),
                SwitchListTile.adaptive(
                  key: const Key('duplex.generate'),
                  contentPadding: EdgeInsets.zero,
                  title: Text(_t(context, '生成语音回复', 'Generate voice replies')),
                  subtitle: Text(_t(context, '关闭时仅输出文字。下次建立会话生效。', 'Off for text only. Takes effect next session.')),
                  value: generate,
                  onChanged: busy ? null : (v) => setState(() => generate = v),
                ),
                const SizedBox(height: 12),
                Text(_t(context, '保存不会连接。持续连接可能产生费用，价格以官方为准。', 'Saving does not connect. Ongoing sessions may incur charges.')),
                if (error != null) Text(error!, style: TextStyle(color: theme.colorScheme.error)),
                const SizedBox(height: 16),
                FilledButton(
                  key: const Key('duplex.save'),
                  onPressed: busy || widget.initial['supportsOmni'] == false ? null : () => write(false),
                  child: Text(_t(context, '保存并启用', 'Save and enable')),
                ),
                TextButton(
                  key: const Key('duplex.cancel'),
                  onPressed: busy ? null : () => Navigator.pop(context),
                  child: Text(_t(context, '取消', 'Cancel')),
                ),
                if (exists)
                  TextButton(
                    key: const Key('duplex.delete'),
                    onPressed: busy ? null : () => write(true),
                    child: Text(_t(context, '删除密钥并恢复通用模式', 'Delete key and return to general mode'), style: TextStyle(color: theme.colorScheme.error)),
                  ),
                const SizedBox(height: 16),
                Text(
                  _t(context, '目前仅适配 MiniCPM-o 5.5，因其提供国内可用的全双工音视频接口。Bunny 与服务商无商业合作关系。\n\n当前音视频会话约消耗 0.45 积分/分钟。价格以平台实际规则为准。', 'MiniCPM-o 5.5 Omni only. Bunny is not affiliated with the provider. About 0.45 credits per minute. Provider pricing applies.'),
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
