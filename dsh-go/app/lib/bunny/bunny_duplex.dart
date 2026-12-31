// SPDX-License-Identifier: AGPL-3.0-only
import 'bunny_duplex_agent.dart' as agent;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

typedef DuplexCall = Future<Map> Function(String, Map);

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
      final page = MaterialPageRoute<Map>(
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
      onTap: busy || failed || enabled == omni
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
        Text('交互模式', style: Theme.of(context).textTheme.titleSmall),
        option(false, '通用模式', '文字输入、按住说话'),
        option(true, '全双工模式', 'MiniCPM-o 5.5 · Omni 音视频'),
        if (failed) TextButton(onPressed: busy ? null : () => load(), child: const Text('请先结束悬浮窗会话或检查配置，点按重试')),
        if (state['hasKey'] == true)
          ListTile(
            key: const Key('duplex.edit'),
            title: const Text('MiniCPM-o 5.5 配置'),
            subtitle: Text(state['generateAudio'] == true ? '文字与语音回复' : '仅文字回复'),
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
      setState(() => error = '请输入有效的 API Key');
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
          error = '未更新。请检查账号，修改密钥前请先结束会话。';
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
            if (mounted) setState(() => error = '无法打开系统浏览器');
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
                const Text('实时语音交流、屏幕感知与手机操作'),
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
                    hintText: exists ? '留空保留原密钥' : null,
                    suffixIcon: IconButton(
                      key: const Key('duplex.show'),
                      tooltip: show ? '隐藏密钥' : '显示密钥',
                      onPressed: busy ? null : () => setState(() => show = !show),
                      icon: Icon(show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                    ),
                  ),
                ),
                Wrap(children: [link('keys', '获取 API Key'), link('login', '注册账号')]),
                SwitchListTile.adaptive(
                  key: const Key('duplex.generate'),
                  contentPadding: EdgeInsets.zero,
                  title: const Text('生成语音回复'),
                  subtitle: const Text('关闭时仅输出文字。下次建立会话生效。'),
                  value: generate,
                  onChanged: busy ? null : (v) => setState(() => generate = v),
                ),
                const SizedBox(height: 12),
                const Text('保存不会连接。持续连接可能产生费用，价格以官方为准。'),
                if (error != null) Text(error!, style: TextStyle(color: theme.colorScheme.error)),
                const SizedBox(height: 16),
                FilledButton(
                  key: const Key('duplex.save'),
                  onPressed: busy ? null : () => write(false),
                  child: const Text('保存并启用'),
                ),
                TextButton(
                  key: const Key('duplex.cancel'),
                  onPressed: busy ? null : () => Navigator.pop(context),
                  child: const Text('取消'),
                ),
                if (exists)
                  TextButton(
                    key: const Key('duplex.delete'),
                    onPressed: busy ? null : () => write(true),
                    child: Text('删除密钥并恢复通用模式', style: TextStyle(color: theme.colorScheme.error)),
                  ),
                const SizedBox(height: 16),
                Text(
                  '目前仅适配 MiniCPM-o 5.5，因其提供国内可用的全双工音视频接口。Bunny 与服务商无商业合作关系。\n\n当前音视频会话约消耗 0.45 积分/分钟。\n新用户注册赠送 100 积分，每日签到可领取 10 积分，具体以平台实际规则为准。',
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
