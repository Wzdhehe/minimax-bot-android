// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'bunny_tasks.dart';

class BunnyBrowser {
  static const channel = MethodChannel('minimax/bot-settings');
  static const _events = MethodChannel('minimax/browser-events');
  static final state = ValueNotifier<Map?>(null);
  static bool _started = false;
  static int _revision = -1;

  static void _update(Map? next) {
    final revision = next?['revision'];
    if (revision is! int || revision < _revision) return;
    _revision = revision;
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

  static Future<void> approve(
    String task,
    String id,
    String question,
    bool Function() valid,
    Future<void> Function() submit,
  ) async {
    if (!valid()) throw StateError('expired');
    await channel.invokeMethod('browserApprove', {'task': task, 'id': id, 'question': question});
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
  const BunnyBrowserCard({super.key, required this.task, required this.call, this.full = false});
  final String task;
  final BunnyTaskCall call;
  final bool full;
  @override
  State<BunnyBrowserCard> createState() => _BrowserCardState();
}

class _BrowserCardState extends State<BunnyBrowserCard> {
  bool busy = false;
  bool get zh => Localizations.localeOf(context).languageCode == 'zh';
  Future<void> command(String name) async {
    if (busy) return;
    setState(() => busy = true);
    final task = widget.task;
    final args = {'task': task};
    final call = widget.call;
    try {
      if (name != 'Open') await BunnyBrowser.channel.invokeMethod('browser$name', args);
      if (name == 'Return') {
        try {
          await call('task/append', {
            'sessionId': task,
            'text': zh ? '我已交还浏览器，请先用 browser inspect 读取当前页面，再继续原任务，不要重复之前的操作。' : 'I handed the browser back. Inspect the current page with browser inspect before continuing the task. Do not repeat previous actions.',
            'requestId': 'ui-browser-${DateTime.now().microsecondsSinceEpoch}',
          });
        } catch (_) {
          await BunnyBrowser.channel.invokeMethod('browserTake', args);
          rethrow;
        }
      }
      if (!mounted) return;
      if (name == 'Take' || name == 'Open') {
        await Navigator.of(context).push<void>(
          MaterialPageRoute(
            builder: (_) => Scaffold(
              appBar: AppBar(title: const Text('Bunny')),
              body: SafeArea(
                child: BunnyBrowserCard(task: task, call: call, full: true),
              ),
            ),
          ),
        );
      } else if (widget.full && (name == 'Return' || name == 'Close')) {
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
        return widget.full ? Center(child: Text(zh ? '浏览已结束' : 'Browser closed')) : const SizedBox.shrink();
      }
      final manual = state['manual'] == true;
      final full = widget.full;
      final colors = Theme.of(context).colorScheme;
      final label = manual ? (zh ? '由你控制' : 'You control') : (zh ? 'Bunny 浏览中' : 'Bunny browsing');
      final failed = state['phase'] == 'failed';
      final active = ModalRoute.isCurrentOf(context) != false;
      final page = IgnorePointer(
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
                          failed ? (zh ? '网页加载受限' : 'Page unavailable') : label,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                        Text(
                          state['host'] as String? ?? '',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  if (full) ...[
                    IconButton(
                      tooltip: zh ? '网页后退' : 'Back a page',
                      onPressed: busy ? null : () => command('Back'),
                      icon: const Icon(Icons.arrow_back),
                    ),
                    IconButton(
                      tooltip: zh ? '刷新' : 'Reload',
                      onPressed: busy ? null : () => command('Reload'),
                      icon: const Icon(Icons.refresh),
                    ),
                  ],
                  IconButton(
                    tooltip: zh ? '关闭浏览器' : 'Close browser',
                    onPressed: busy ? null : () => command('Close'),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ),
            if (state['phase'] == 'loading') const LinearProgressIndicator(minHeight: 2),
            if (full) Expanded(child: page) else SizedBox(height: 220, child: page),
            Padding(
              padding: const EdgeInsets.all(8),
              child: Wrap(
                spacing: 8,
                children: [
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
    final ref = RegExp(r'^Browser · (?:点击同站链接|填写搜索框) (e[0-9]+_[0-9]+)').firstMatch(question)?.group(1);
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
