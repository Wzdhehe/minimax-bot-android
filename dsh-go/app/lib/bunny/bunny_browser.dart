// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'bunny_diagnostics.dart' show bunnyLog;
import 'bunny_performance.dart' as perf;
import 'package:flutter/services.dart';

import '../l10n/l10n.dart';
import 'bunny_tasks.dart';

// This is the only retryable response. Native issued no grant.
class BunnyBrowserOccupied implements Exception {}

typedef BrowserReadyTurn = ({Object epoch, String? task, String? request});

class BunnyBrowser {
  static const mainOwner = 'bunny_main';
  static const channel = MethodChannel('minimax/bot-settings');
  static const _events = MethodChannel('minimax/browser-events');
  static final state = ValueNotifier<Map?>(null);
  // Also observable when there is no page yet. Never retain URLs in queue events.
  static final queue = ValueNotifier<Map?>(null);

  // Ignore revision and page progress. Readiness is a hint to reconsider
  // pending work, never a substitute for native lease or permission checks.
  static BrowserReadyTurn? get readyTurn {
    final event = queue.value;
    final epoch = event?['accountEpoch'];
    final id = event?['nextRequest'];
    final waiting = event?['waiting'];
    if (epoch == null || waiting is! List ||
        event?['task'] != null || event?['phase'] == 'paused' || event?['manual'] == true) {
      return null;
    }
    if (id == null && waiting.isEmpty) return (epoch: epoch, task: null, request: null);
    if (id is! String || id.isEmpty) return null;
    for (final item in waiting.whereType<Map>()) {
      final task = item['task'];
      if (item['request'] == id && task is String && task.isNotEmpty) return (epoch: epoch, task: task, request: id);
    }
    return null;
  }

  static bool _started = false;
  static int _revision = -1;
  // Retain only a bounded in-memory host summary, never URLs or page text.
  static final _closed = <String,({String host, String? failure})>{};
  static String? summary(String task) => _closed[task]?.host;
  @visibleForTesting
  static void acceptState(Map next) => _update(next);

  static void _update(Map? next) {
    final revision = next?['revision'];
    if (revision is! int || revision <= _revision) return;
    _revision = revision;
    final old=state.value;
    final epoch = next?['accountEpoch'];
    final changedAccount = queue.value?['accountEpoch'] != epoch;
    if (changedAccount) _closed.clear();
    queue.value = epoch == null ? null : {
      for (final key in ['accountEpoch', 'task', 'ownerTurn', 'ownerRequest', 'manual', 'handback',
        'revision', 'waiting', 'nextRequest', 'canCollapse', 'suspended', 'mounted', 'phase'])
        key: next?[key],
    };
    final prior=old?['task'];
    if (!changedAccount && prior is String && next?['task']!=prior) {
      final url=old?['committedUrl'] ?? old?['pendingUrl'];
      final host=url is String ? Uri.tryParse(url)?.host : old?['host'];
      _closed.remove(prior);
      final failure = old != null && old['failed'] == true ? old['phase'] : null;
      _closed[prior]=(host:host is String ? host : '',
        failure: const {'dns','address_blocked','redirect'}.contains(failure) ? failure as String : null);
      if (_closed.length>32) _closed.remove(_closed.keys.first);
    }
    state.value = next?['task'] is String ? next : null;
  }

  static Future<void> watch() async {
    if (_started || !Platform.isAndroid || !const bool.fromEnvironment('BUNNY_PREVIEW')) return;
    _started = true;
    _events.setMethodCallHandler((call) async {
      if (call.method == 'state') _update(call.arguments as Map?);
    });
    try {
      _update(await channel.invokeMapMethod('browserState'));
    } on PlatformException {
      _started = false;
    } on MissingPluginException {
      _started = false;
    }
  }

  static Future<void> cancelPending(String task, BunnyTaskCall call) async {
    if (state.value?['interactive'] != true || state.value?['task'] != task) return;
    if (task == mainOwner) {
      await call('browserMainCancel');
      return;
    }
    final result = await call('task', {'sessionId': task});
    final raw = result['task'];
    if (raw is! Map || raw['sessionId'] != task) throw StateError('task_changed');
    final request = BunnyTaskModel.fromMap(Map<String, dynamic>.from(raw)).pendingRequest;
    if (request == null ||
        request.kind != 'permission' ||
        request.status != 'pending' ||
        request.permissionAction != 'browser') {
      return;
    }
    await call('task/permission', {'requestId': request.requestId, 'decision': 'deny'});
  }

  static final _returning = <String>{};
  static Future<void> resume(String task, BunnyTaskCall call, bool zh) async {
    if (!_returning.add(task)) throw StateError('busy');
    final instance = state.value?['instance'];
    final host = state.value?['host'];
    final args = {'task': task, 'instance': ?instance, 'host': ?host};
    void checkPage({required bool requireManual}) {
      final page = state.value;
      if (page?['task'] != task || page?['instance'] != instance || page?['host'] != host ||
          (requireManual && page?['manual'] != true) || page?['failed'] == true || page?['phase'] == 'paused') {
        throw StateError('browser_changed');
      }
    }
    try {
      checkPage(requireManual: true);
      await cancelPending(task, call);
      checkPage(requireManual: true);
      await channel.invokeMethod('browserReturn', args);
      try {
        checkPage(requireManual: false);
        await call(task == mainOwner ? 'browserMainResume' : 'task/append', {
          'sessionId': task,
          'text': zh
              ? '我已交还浏览器，请先用 browser inspect 读取当前页面，再继续原任务，不要重复之前的操作。'
              : 'I handed the browser back. Use browser inspect before continuing. Do not repeat previous actions.',
          'requestId': 'ui-browser-${DateTime.now().microsecondsSinceEpoch}',
        });
      } catch (_) {
        await channel.invokeMethod('browserTake', args);
        rethrow;
      }
    } finally {
      _returning.remove(task);
    }
  }

  static Future<void> closeTask(String task, {int? instance}) async {
    if (state.value?['task'] == task) {
      await channel.invokeMethod('browserClose', {'task': task, 'instance': ?instance});
    }
  }

  static Future<bool> cancelWait(Map entry, String accountEpoch) async =>
      await channel.invokeMethod<bool>('browserCancelWait', {
        'accountEpoch': accountEpoch, 'task': entry['task'], 'turn': entry['turn'], 'id': entry['request'],
      }) == true;

  static Future<void> _awaitTurn(String task, String id, bool Function() valid) async {
    final initial = await channel.invokeMapMethod('browserState');
    _update(initial);
    final epoch = initial?['accountEpoch'];
    final ready = Completer<void>();
    void changed() {
      if (ready.isCompleted) return;
      final snapshot = queue.value;
      final pending = snapshot?['waiting'];
      if (epoch == null || snapshot?['accountEpoch'] != epoch || !valid() || pending is! List ||
          !pending.whereType<Map>().any((e) => e['task'] == task && e['request'] == id)) {
        ready.completeError(StateError('expired'));
      } else if (snapshot?['task'] == null && snapshot?['nextRequest'] == id &&
          snapshot?['phase'] != 'paused') {
        ready.complete();
      }
    }
    queue.addListener(changed);
    try {
      changed();
      await ready.future.timeout(const Duration(seconds: 60));
    } finally {
      queue.removeListener(changed);
    }
  }

  static Future<void> approve(
    String task,
    String id,
    String question,
    bool Function() valid,
    Future<void> Function() submit, {
    bool automatic = false,
  }) async {
    if (!valid()) throw StateError('expired');
    Future<dynamic> request() => channel.invokeMethod('browserApprove', {
      'task': task, 'id': id, 'question': question, if (automatic) 'automatic': true,
    });
    var response = await request();
    if (!automatic && response == 'queued') {
      try {
        await _awaitTurn(task, id, valid);
        if (!valid()) throw StateError('expired');
        response = await request();
      } catch (_) {
        await channel.invokeMethod('browserRevoke', {'id': id});
        rethrow;
      }
    }
    if (automatic && response == 'occupied') throw BunnyBrowserOccupied();
    if (response != true) throw StateError('browser_unavailable');
    try {
      if (!valid()) throw StateError('expired');
      await submit();
    } catch (_) {
      await channel.invokeMethod('browserRevoke', {'id': id});
      rethrow;
    }
  }
}

class BunnyBrowserCard extends StatefulWidget {
  const BunnyBrowserCard({super.key, required this.task, required this.call, this.full = false, this.compact = false});
  final String task;
  final BunnyTaskCall call;
  final bool full;
  final bool compact;
  @override
  State<BunnyBrowserCard> createState() => _BrowserCardState();
}

class _BrowserCardState extends State<BunnyBrowserCard> {
  @override
  void dispose() {
    bunnyLog.performance.signal(this, null);
    super.dispose();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    bunnyLog.performance.signal(this, ModalRoute.isCurrentOf(context) == false ||
        !TickerMode.valuesOf(context).enabled ? null : perf.Scene.browser);
  }

  bool busy = false;
  bool get zh => Localizations.localeOf(context).languageCode == 'zh';
  Future<void> command(String name) async {
    if (busy) return;
    setState(() => busy = true);
    final task = widget.task;
    final instance = BunnyBrowser.state.value?['instance'] as int?;
    final args = {'task': task, 'instance': ?instance};
    final call = widget.call;
    try {
      if (name == 'Navigate') {
        final address = await showDialog<String>(
          context: context,
          builder: (dialog) => AlertDialog(
            title: Text(zh ? '打开公开网页' : 'Open public page'),
            content: TextField(
              key: const ValueKey('bunny.browser.address'),
              autofocus: true,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              keyboardType: TextInputType.url,
              textInputAction: TextInputAction.go,
              decoration: const InputDecoration(hintText: 'https://example.org/'),
              onSubmitted: (value) => Navigator.pop(dialog, value.trim()),
            ),
          ),
        );
        if (!mounted || address == null || address.isEmpty || instance == null) return;
        final current = BunnyBrowser.state.value;
        if (current?['task'] != task || current?['manual'] != true || current?['instance'] != instance) return;
        final url = address.contains('://') ? address : 'https://$address';
        await BunnyBrowser.channel.invokeMethod('browserNavigate', {...args, 'url': url});
      } else if (name == 'Return') {
        await BunnyBrowser.resume(task, call, zh);
      } else if (name == 'Stop') {
        final l = lookupL10n(Localizations.localeOf(context));
        final yes = await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            title: Text(l.bunnyBrowserStopConfirm),
            actions: [
              TextButton(onPressed: () => Navigator.pop(c, false), child: Text(l.bunnyBrowserCancel)),
              FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(l.bunnyBrowserStop)),
            ],
          ),
        );
        if (yes != true || !mounted) return;
        if (BunnyBrowser.state.value?['instance']!=instance) return;
        await BunnyBrowser.closeTask(task,instance:instance);
        try {
          await call(task == BunnyBrowser.mainOwner ? 'browserMainStop' : 'task/stop', {'sessionId': task});
        } catch (_) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(
              zh ? '页面已关闭，尚未确认调研已停止' : 'Page closed. Research stop not confirmed.',
            )));
          }
          return;
        }
      } else if (name != 'Open') {
        if (name == 'Close') {
          try {
            if (BunnyBrowser.state.value?['manual']!=true) {
              await BunnyBrowser.channel.invokeMethod('browserTake', args);
            }
            await BunnyBrowser.cancelPending(task, call).timeout(const Duration(seconds: 3));
          } catch (_) {
            if (mounted) {
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:
                Text(zh ? '审批状态未同步，请检查会话' : 'Check the pending approval in the conversation.')));
            }
          } finally {
            await BunnyBrowser.closeTask(task,instance:instance);
          }
        } else {
          await BunnyBrowser.channel.invokeMethod('browser$name', args);
        }
        if (name == 'Take') {
          // Control is already revoked. A failed denial can be retried on return.
          try {
            await BunnyBrowser.cancelPending(task, call);
          } catch (_) {
            if (mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(content: Text(lookupL10n(Localizations.localeOf(context)).bunnyBrowserResumeError)),
              );
            }
          }
        }
      }
      if (!mounted) return;
      if (name == 'Take' || name == 'Open') {
        await Navigator.of(context).push<void>(
          MaterialPageRoute(
            builder: (_) => Scaffold(
              appBar: MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom < 340
                  ? null
                  : AppBar(title: const Text('Bunny')),
              body: SafeArea(
                child: BunnyBrowserCard(task: task, call: call, full: true),
              ),
            ),
          ),
        );
      } else if (widget.full && (name == 'Return' || name == 'Close' || name == 'Stop')) {
        Navigator.of(context).pop();
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(zh ? '操作未确认，请查看任务状态' : 'Action not confirmed. Check the task.')));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<Map?>(
    valueListenable: BunnyBrowser.state,
    builder: (context, state, _) {
      if (state == null || state['task'] != widget.task) {
        final host=BunnyBrowser.summary(widget.task);
        final closed = switch (BunnyBrowser._closed[widget.task]?.failure) {
          'dns' => zh ? '网页未打开 · 域名解析失败' : 'Page not opened · DNS lookup failed',
          'address_blocked' => zh ? '网页未打开 · 解析结果含受限地址，请检查 VPN 地址映射' : 'Restricted address · Check VPN mapping',
          'redirect' => zh ? '网页未打开 · 重定向受限' : 'Page not opened · Redirect blocked',
          _ => zh ? '浏览已结束' : 'Browser closed',
        };
        if (widget.full) return Center(child: Text(closed));
        if (host==null) return const SizedBox.shrink();
        return ListTile(dense:true,leading:const Icon(Icons.public_outlined),
          title:Text(closed),
          subtitle:host.isEmpty?null:Text(host,maxLines:1,overflow:TextOverflow.ellipsis));
      }
      final manual = state['manual'] == true;
      final full = widget.full;
      final colors = Theme.of(context).colorScheme;
      final l = lookupL10n(Localizations.localeOf(context));
      final phase = state['phase'];
      final detail = switch (phase) {
        'user_gesture_required' => zh ? '请手动点击视频播放' : 'Tap the video to play',
        'protected_page' => zh ? '敏感页面已转人工 · 不共享登录状态' : 'Private page · manual only, no shared login',
        'unsupported' => zh ? '暂不支持此网页格式' : 'Unsupported page format',
        'rate_limited' => zh ? '网站限流，请稍后重试' : 'Site rate limit. Try again later.',
        'timeout' => l.bunnyBrowserTimeout,
        'blank' => zh ? '没有可显示的正文，网站可能依赖脚本' : 'No visible content. This site may require scripts.',
        'partial' => zh ? '部分资源受限或未加载' : 'Some resources were blocked or unavailable',
        'dns' => zh ? '系统无法解析域名，请检查网络后重试' : 'DNS lookup failed. Check the connection and retry.',
        'address_blocked' => zh ? '解析结果含受限地址。如使用 VPN，请检查虚拟地址映射' : 'Restricted address. Check VPN address mapping.',
        'tls' => zh ? '无法建立安全连接' : 'Secure connection failed',
        'http' => zh ? '网站返回错误' : 'Site returned an HTTP error',
        'connect' => zh ? '无法直连网站' : 'Direct connection failed',
        'redirect' => zh ? '重定向受限' : 'Redirect blocked',
        'network' => l.bunnyBrowserNetwork,
        'blocked' => l.bunnyBrowserBlocked,
        'paused' || 'interrupted' => l.bunnyBrowserPaused,
        'loading' => l.bunnyBrowserLoading,
        _ => switch (state['action']) {
          'navigate' => l.bunnyBrowserNavigate,
          'inspect' || 'query' => l.bunnyBrowserInspect,
          'fill' => l.bunnyBrowserFill,
          'select' || 'select_option' => l.bunnyBrowserSelect,
          'click' => l.bunnyBrowserClick,
          'scroll' => l.bunnyBrowserScroll,
          'wait' => l.bunnyBrowserWait,
          'back' => l.bunnyBrowserBack,
          'forward' => l.bunnyBrowserHistoryForward,
          'reload' => l.bunnyBrowserReload,
          _ => '',
        },
      };
      final label = manual ? (zh ? '由你控制' : 'You control')
          : state['handback'] == true ? (zh ? '已交还，等待读取页面' : 'Returned, awaiting inspection')
          : (zh ? 'Bunny 浏览中' : 'Bunny browsing');
      final failed = state['failed'] == true || phase == 'failed';
      if (widget.compact && !full && !manual && state['canCollapse'] == true) {
        return ListTile(
          key: const Key('bunny.browser.compact'),
          leading: const Icon(Icons.language),
          title: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing: const Icon(Icons.fullscreen),
          onTap: busy ? null : () => command('Open'),
        );
      }
      final active = ModalRoute.isCurrentOf(context) != false;
      final page = failed ? Center(child: Padding(padding:const EdgeInsets.all(18),
        child:Text(detail,textAlign:TextAlign.center))) : IgnorePointer(
        ignoring: !full || !manual,
        child: active && Platform.isAndroid
            ? AndroidView(
                viewType: 'minimax/browser',
                creationParams: widget.task,
                creationParamsCodec: const StandardMessageCodec(),
                gestureRecognizers: full
                    ? {Factory<OneSequenceGestureRecognizer>(() => EagerGestureRecognizer())}
                    : null,
              )
            : const SizedBox.expand(),
      );
      return Card(
        elevation: 0,
        clipBehavior: Clip.antiAlias,
        margin: full ? EdgeInsets.zero : const EdgeInsets.symmetric(vertical: 10),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(full ? 0 : 20),
          side: BorderSide(color: colors.outlineVariant),
        ),
        color: colors.surfaceContainerLow,
        child: Column(
          mainAxisSize: full ? MainAxisSize.max : MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsetsDirectional.only(start: 14, top: 6, bottom: 6),
              child: Row(
                children: [
                  Icon(manual ? Icons.touch_app_outlined : Icons.language, color: colors.primary),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          [
                            label,
                            if (detail.isNotEmpty && !failed) detail,
                            if (state['step'] is String) state['step'],
                          ].join(' · '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                        Text(
                          state['pendingUrl'] is String
                              ? '${failed ? (zh ? "未打开" : "Failed") : (zh ? "正在打开" : "Opening")} · ${state['pendingUrl']}'
                              : (state['committedUrl'] ?? state['host'] ?? '') as String,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  if (!full)
                    IconButton(
                      tooltip: l.bunnyBrowserExpand,
                      onPressed: busy ? null : () => command('Open'),
                      icon: const Icon(Icons.fullscreen),
                    )
                  else
                    IconButton(
                      tooltip: l.bunnyBrowserMinimize,
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.fullscreen_exit),
                    ),
                  IconButton(
                    tooltip: zh ? '关闭浏览器' : 'Close browser',
                    onPressed: busy ? null : () => command('Close'),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ),
            if (phase == 'loading')
              LinearProgressIndicator(
                minHeight: 2,
                value: state['progress'] is int && state['progress'] > 0 ? state['progress'] / 100.0 : null,
              ),
            if (full) Expanded(child: page) else SizedBox(height: 220, child: page),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              child: Row(
                children: [
                  if (failed)
                    IconButton(
                      tooltip: l.bunnyBrowserRetry,
                      onPressed: busy ? null : () => command('Retry'),
                      icon: const Icon(Icons.refresh),
                    ),
                  if (full && manual) ...[
                    IconButton(
                      tooltip: zh ? '输入网址' : 'Enter address',
                      onPressed: busy ? null : () => command('Navigate'),
                      icon: const Icon(Icons.edit_location_alt_outlined),
                    ),
                    if (phase == 'loading')
                      IconButton(
                        tooltip: zh ? '停止加载' : 'Stop loading',
                        onPressed: busy ? null : () => command('StopLoading'),
                        icon: const Icon(Icons.cancel_outlined),
                      ),
                    IconButton(
                      tooltip: zh ? '网页后退' : 'Back a page',
                      onPressed: busy || state['back'] != true ? null : () => command('Back'),
                      icon: const Icon(Icons.arrow_back),
                    ),
                    IconButton(
                      tooltip: l.bunnyBrowserForward,
                      onPressed: busy || state['forward'] != true ? null : () => command('Forward'),
                      icon: const Icon(Icons.arrow_forward),
                    ),
                    IconButton(
                      tooltip: zh ? '刷新' : 'Reload',
                      onPressed: busy || failed ? null : () => command('Reload'),
                      icon: const Icon(Icons.refresh),
                    ),
                  ],
                  IconButton(
                    tooltip: l.bunnyBrowserStop,
                    onPressed: busy ? null : () => command('Stop'),
                    icon: Icon(Icons.stop_circle_outlined, color: colors.error),
                  ),
                  if (manual && !full)
                    TextButton(onPressed: busy ? null : () => command('Open'), child: Text(zh ? '继续操作' : 'Open')),
                  FilledButton.tonalIcon(
                    onPressed: busy ? null : () => command(manual ? 'Return' : 'Take'),
                    icon: Icon(manual ? Icons.play_arrow_rounded : Icons.open_in_full, size: 18),
                    label: Text(manual ? (zh ? '交还 Bunny 并继续' : 'Return to Bunny') : (zh ? '接管浏览器' : 'Take control')),
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    },
  );
}

/// Link labels come from the host snapshot, never from the model's description.
class BunnyBrowserTarget extends StatelessWidget {
  const BunnyBrowserTarget({super.key, required this.task, required this.question});
  final String task;
  final String question;
  @override
  Widget build(BuildContext context) {
    final ref = RegExp(r'^Browser · (?:点击同站链接|填写搜索框|选择选项|播放视频|暂停视频) (e[0-9]+_[0-9]+)').firstMatch(question)?.group(1);
    if (ref == null) return const SizedBox.shrink();
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return ValueListenableBuilder<Map?>(
      valueListenable: BunnyBrowser.state,
      builder: (context, state, _) => FutureBuilder<String?>(
        key: ValueKey((task, ref, state?['revision'])),
        future: BunnyBrowser.channel.invokeMethod<String>('browserTarget', {'task': task, 'ref': ref}),
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const SizedBox.shrink();
          final label = snapshot.data?.replaceAll(RegExp(r'[\x00-\x1f\u202a-\u202e\u2066-\u2069]'), ' ');
          return Text(
            label == null
                ? (zh ? '目标已失效，请拒绝后重新读取页面' : 'Target unavailable. Deny and inspect again.')
                : (zh ? '网页目标「$label」' : 'Page target “$label”'),
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
          );
        },
      ),
    );
  }
}

/// Only structured, current task requests can enter the automatic path.
/// A web label, screenshot or assistant message never enters this parser.
bool bunnyBrowserAutomatic(String mode, BunnyTaskRequest r, String question) {
  final now = DateTime.now().millisecondsSinceEpoch;
  if (!const {'auto', 'bypassPermissions'}.contains(mode) ||
      r.kind != 'permission' ||
      r.permissionAction != 'browser' ||
      r.status != 'pending' ||
      r.permissionRisk != 'high' ||
      r.permissionExpiresAtMs <= now ||
      r.expiresAtMs <= now ||
      r.requestId.isEmpty ||
      r.steps.length > 1 ||
      question != r.question ||
      (r.steps.isNotEmpty && r.steps.single.question != question)) {
    return false;
  }
  if (RegExp(r'sign[ _-]?in|login|captcha|password|token|auth|checkout|pay|bank|logout|delete|submit|send|purchase|支付|银行|登录|密码|验证码|删除|提交|发送|购买', caseSensitive: false).hasMatch(question)) return false;
  if (RegExp(r'^Browser · (?:后退|前进|重新加载)\n仅限当前网站的公开页面$').hasMatch(question)) return true;
  if (RegExp(r'^Browser · (?:(?:点击同站链接|播放视频|暂停视频) e\d{1,10}_\d{1,4}|(?:填写搜索框|选择选项) e\d{1,10}_\d{1,4}「[^「」\r\n]{1,100}」)$')
      .hasMatch(question)) {
    return true;
  }
  final url = RegExp(r'^Browser · (https://[a-zA-Z0-9.-]+(?:[/?][!-~]*)?)\n(?:允许此任务打开网页、读取可见内容并滚动|允许本会话在此站点阅读、滚动、点击、搜索、选择、导航和控制播放)？页面文字将发给任务模型。$')
      .firstMatch(question)
      ?.group(1);
  if (url == null || url.length > 320) return false;
  try {
    final uri = Uri.parse(url);
    return uri.userInfo.isEmpty &&
        !uri.hasFragment &&
        uri.host.contains('.') &&
        !RegExp(
          r'login|captcha|password|token|auth|checkout|pay|bank|logout|delete|submit|send|unsubscribe|confirm|purchase|支付|银行|登录|删除|提交|发送|购买',
          caseSensitive: false,
        ).hasMatch(Uri.decodeFull(url));
  } on FormatException {
    return false;
  }
}

class BunnyBrowserDispatch extends StatefulWidget {
  const BunnyBrowserDispatch({
    super.key,
    required this.request,
    required this.question,
    required this.mode,
    required this.valid,
    required this.resolve,
    required this.fallback,
  });
  final BunnyTaskRequest request;
  final String question, mode;
  final bool Function() valid;
  final Future<void> Function() resolve;
  final Widget fallback;
  @override
  State<BunnyBrowserDispatch> createState() => _BrowserDispatchState();
}

class _BrowserDispatchState extends State<BunnyBrowserDispatch> with WidgetsBindingObserver {
  static final _attempted = <String>{};
  bool scheduled = false, failed = false, dispatched = false;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) setState(() {});
  }

  bool get foreground =>
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed && ModalRoute.of(context)?.isCurrent == true;
  Future<void> dispatch(Duration _) async {
    scheduled = false;
    if (!mounted || !foreground || dispatched) return;
    final item = widget;
    final r = item.request;
    dispatched = true;
    if (!const {'auto', 'bypassPermissions'}.contains(item.mode)) {
      try {
        final prefs = await BunnyBrowser.channel.invokeMapMethod('browserSettings');
        if (prefs?['enabled'] != true || prefs?['publicAuto'] != true) throw StateError('manual');
      } catch (_) {
        if (mounted) setState(() => failed = true);
        return;
      }
    }
    bool valid() =>
        mounted &&
        foreground &&
        widget.request.requestId == r.requestId &&
        widget.request.sessionId == r.sessionId &&
        widget.question == item.question &&
        widget.mode == item.mode &&
        BunnyBrowser.state.value?['manual'] != true &&
        item.valid() &&
        bunnyBrowserAutomatic('auto', widget.request, item.question);
    if (!valid() || !_attempted.add(r.requestId)) {
      if (mounted) setState(() => failed = true);
      return;
    }
    if (_attempted.length > 512) _attempted.remove(_attempted.first);
    try {
      await BunnyBrowser.approve(r.sessionId, r.requestId, item.question, valid, item.resolve);
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (failed || !bunnyBrowserAutomatic('auto', widget.request, widget.question)) return widget.fallback;
    if (!dispatched && !scheduled && ModalRoute.isCurrentOf(context) == true) {
      scheduled = true;
      WidgetsBinding.instance.addPostFrameCallback(dispatch);
    }
    return const LinearProgressIndicator(minHeight: 2);
  }
}

class BunnyBrowserSettings extends StatefulWidget {
  const BunnyBrowserSettings({super.key});
  @override
  State<BunnyBrowserSettings> createState() => _BunnyBrowserSettingsState();
}

class _BunnyBrowserSettingsState extends State<BunnyBrowserSettings> {
  bool busy = false, failed = false, enabled = false, vision = false, publicAuto = false;

  @override
  void initState() {
    super.initState();
    update();
  }

  Future<void> update([String? key, bool? value]) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final result = await BunnyBrowser.channel.invokeMapMethod<String, bool>(
        key == null
            ? 'browserSettings'
            : key == 'clear'
            ? 'browserClear'
            : 'browserConfigure',
        {'key': key, 'value': value},
      );
      enabled = result!['enabled']!;
      publicAuto = result['publicAuto'] == true;
      vision = result['vision']!;
      failed = false;
      if (mounted && key == 'clear') {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.bunnyPrefDone)));
      }
    } catch (_) {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return Scaffold(
      appBar: AppBar(title: Text(l.bunnyNavBrowser)),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (busy) const LinearProgressIndicator(minHeight: 2),
                if (failed)
                  ListTile(
                    title: Text(l.bunnyNavUnavailable),
                    trailing: const Icon(Icons.refresh),
                    onTap: () => update(),
                  )
                else
                  Material(
                    color: Theme.of(context).colorScheme.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(18),
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      children: [
                        SwitchListTile.adaptive(
                          key: const Key('browser.enabled'),
                          value: enabled,
                          title: Text(l.bunnyNavBrowser),
                          subtitle: Text(enabled && !publicAuto
                              ? (Localizations.localeOf(context).languageCode == 'zh'
                                  ? '沿用原审批模式。关闭再开启后，公开浏览将自动批准。'
                                  : 'Using previous approval settings. Switch off and on to enable automatic public browsing.')
                              : Localizations.localeOf(context).languageCode == 'zh'
                              ? '开启后，Bunny 和任务可自动浏览公开网页。登录请接管，图像外发另行确认。'
                              : 'Enable automatic public browsing for Bunny and tasks. Take over for login. Image sharing requires confirmation.'),
                          onChanged: busy ? null : (v) => update('enabled', v),
                        ),
                        const Divider(height: 1, indent: 16, endIndent: 16),
                        SwitchListTile.adaptive(
                          key: const Key('browser.vision'),
                          value: enabled && vision,
                          title: Text(l.bunnyNavVision),
                          subtitle: Text(l.bunnyNavVisionHint),
                          onChanged: busy || !enabled ? null : (v) => update('vision', v),
                        ),
                        const Divider(height: 1, indent: 16, endIndent: 16),
                        ListTile(
                          title: Text(l.bunnyNavClear),
                          trailing: const Icon(Icons.delete_outline),
                          onTap: busy
                              ? null
                              : () async {
                                  final ok = await showDialog<bool>(
                                    context: context,
                                    builder: (c) => AlertDialog(
                                      title: Text(l.bunnyNavClear),
                                      content: Text(l.bunnyNavClearHint),
                                      actions: [
                                        TextButton(
                                          onPressed: () => Navigator.pop(c),
                                          child: Text(MaterialLocalizations.of(c).cancelButtonLabel),
                                        ),
                                        FilledButton(
                                          onPressed: () => Navigator.pop(c, true),
                                          child: Text(l.bunnyPrefClear),
                                        ),
                                      ],
                                    ),
                                  );
                                  if (ok == true && mounted) await update('clear');
                                },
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
