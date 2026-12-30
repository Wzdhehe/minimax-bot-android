// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'bunny_tasks.dart';
import 'bunny_diagnostics.dart';

import 'package:flutter/material.dart';

import '../l10n/l10n.dart';

typedef ApprovalEntry = ({String id, int expires, Widget child});
typedef ApprovalMap = Map<String, dynamic>;
typedef ApprovalCall = Future<ApprovalMap> Function(String, ApprovalMap);

typedef ApprovalKey = (String, String);

/// Both routes share a request latch. Only IDs are retained, never parameters.
class ApprovalLedger extends ChangeNotifier {
  ApprovalLedger({this.submitLimit = const Duration(seconds: 10), this.readLimit = const Duration(seconds: 5)});
  final Duration submitLimit, readLimit;
  void _close(ApprovalKey key, ApprovalMap receipt) {
    final tag = receipt['approval'];
    if (tag is int && tag >= 0 && tag <= 0xffffffff) {
      final elapsed = Stopwatch()..start();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        bunnyLog.record('approvalFrame', 'ok', approval: tag, ms: elapsed.elapsedMilliseconds);
      });
    }
    _closed.add(key);
    if (_closed.length > 512) _closed.remove(_closed.first);
  }

  static final shared = ApprovalLedger();
  // Both routes follow the active profile. Capture the key before awaiting
  // so an old receipt never changes the new profile's latch.
  String _scope = '';
  void bindScope(String scope) => _scope = scope;
  ApprovalKey keyFor(String id) => (_scope, id);
  final _inflight = <ApprovalKey>{}, _closed = <ApprovalKey>{}, _unknown = <ApprovalKey, ApprovalMap>{};
  bool closed(String id) => _closed.contains(keyFor(id));
  bool busy(String id) => _inflight.contains(keyFor(id));
  bool uncertain(String id) => _unknown.containsKey(keyFor(id));
  Future<void> refresh(ApprovalCall call, String id) async {
    final key = keyFor(id);
    final owner = _unknown[key];
    if (owner == null || !_inflight.add(key)) return;
    notifyListeners();
    try {
      final reply = await call('permission', {'op': 'receipt', ...owner}).timeout(readLimit);
      if (reply['requestId'] != id) return;
      if (reply['accepted'] == true || reply['outcome'] == 'expired') {
        _close(key, reply);
      } else if (reply['outcome'] != 'pending') {
        return;
      }
      _unknown.remove(key);
    } catch (_) {
      // Keep the latch until the host confirms a terminal or pending state.
    } finally {
      _inflight.remove(key);
      notifyListeners();
    }
  }

  Future<ApprovalMap> decide(ApprovalCall call, String action, ApprovalMap body, ApprovalMap owner) async {
    final id = owner['requestId'] as String;
    final key = keyFor(id);
    if (closed(id) || !_inflight.add(key)) throw StateError('permission_closed');
    notifyListeners();
    try {
      ApprovalMap reply;
      try {
        if (uncertain(id)) throw StateError('receipt_only');
        reply = await call(action, body).timeout(submitLimit);
        if (action == 'send' && (reply['accepted'] != true || reply['requestId'] != id))
          throw StateError('missing_receipt');
        if (action == 'task/permission' && (reply['requestId'] != id || reply['status'] != 'answered'))
          throw StateError('missing_receipt');
      } catch (_) {
        _unknown[key] = owner;
        if (key != keyFor(id)) throw StateError('stale_approval');
        reply = await call('permission', {'op': 'receipt', ...owner}).timeout(readLimit);
        if (reply['requestId'] != id) throw StateError('missing_receipt');
        if (reply['outcome'] == 'pending') {
          _unknown.remove(key);
          throw StateError('approval_pending');
        }
        if (reply['accepted'] != true && reply['outcome'] != 'expired') throw StateError('missing_receipt');
      }
      _unknown.remove(key);
      _close(key, reply);
      // Expiry has no decision. Reconcile without starting an approved turn.
      if (reply['outcome'] == 'expired') return reply;
      final wanted = body['decision'] ?? body['permission']?['decision'];
      if (reply['decision'] != wanted) throw StateError('permission_changed');
      return reply;
    } finally {
      _inflight.remove(key);
      notifyListeners();
    }
  }
}

String approvalPreview(String raw, {bool zh = true}) {
  String lines(Object? value, int depth) {
    if (depth > 6) return '…';
    if (value is List) return value.map((v) => lines(v, depth + 1)).join('\n');
    if (value is Map)
      return value.entries
          .where((e) => !RegExp(r'(^id$|_id$|^version$|^digest$|^schemaVersion$)').hasMatch(e.key.toString()))
          .map((e) {
            final key = e.key.toString();
            if (RegExp('password|secret|cookie|authorization|token|api.key', caseSensitive: false).hasMatch(key))
              return '•••';
            const keys = {
              'name': '名称',
              'goal': '目标',
              'summary': '摘要',
              'sections': '章节',
              'heading': '标题',
              'content': '内容',
              'revision': '修订版',
              'end_turn': '完成后结束',
            };
            return (zh ? keys[key] ?? key : key) + ' · ' + lines(e.value, depth + 1);
          })
          .join('\n');
    return value?.toString() ?? '';
  }

  return raw
      .split('\n')
      .map((line) {
        final value = line.trim();
        final start = value.indexOf(RegExp(r'\{|\[\s*["{]'));
        if (start < 0) return line;
        final prefix = value.substring(0, start);
        try {
          return prefix + lines(jsonDecode(value.substring(start)), 0);
        } catch (_) {
          return prefix + '…';
        }
      })
      .join('\n')
      .replaceAll(RegExp(r'(?:[a-z]+_)?[a-fA-F0-9]{8}-[a-fA-F0-9-]{27,}|(?:mvs_|perm_)?[a-fA-F0-9]{32,}'), '…')
      .replaceAll(r'\n', '\n')
      .replaceAll(r'\"', '"')
      .trim();
}

class BunnyApprovalQueue extends StatefulWidget {
  const BunnyApprovalQueue(this.entries, {required this.composer, required this.call, this.onReconciled, this.publicBrowserIds = const {}, this.backgroundOnly = false, this.questions = const {}, super.key});
  final List<ApprovalEntry> entries;
  final Set<String> publicBrowserIds;
  final bool backgroundOnly;
  final Set<String> questions;
  final Widget composer;
  final ApprovalCall call;
  final VoidCallback? onReconciled;
  @override
  State<BunnyApprovalQueue> createState() => _QueueState();
}

class _QueueState extends State<BunnyApprovalQueue> with WidgetsBindingObserver {
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) {
      setState(() {});
      _deadline = null; // Re-evaluate wall time on resume.
      schedule();
    }
  }

  String? selected;
  bool mini = false;
  Timer? timer;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    mini = widget.backgroundOnly && widget.publicBrowserIds.isEmpty;
    schedule();
  }

  @override
  void didUpdateWidget(BunnyApprovalQueue old) {
    super.didUpdateWidget(old);
    if (widget.entries.isEmpty || widget.publicBrowserIds.difference(old.publicBrowserIds).isNotEmpty) {
      mini = false;
      selected = null;
    } else if (old.backgroundOnly != widget.backgroundOnly || old.entries.isEmpty) {
      mini = widget.backgroundOnly && widget.publicBrowserIds.isEmpty;
      selected = null;
    }
    schedule();
  }

  int? _deadline;

  void schedule() {
    final now = DateTime.now().millisecondsSinceEpoch;
    int? next;
    for (final entry in widget.entries) {
      if (entry.expires > now && (next == null || entry.expires < next)) next = entry.expires;
    }
    if (next == _deadline && timer?.isActive == true) return;
    timer?.cancel();
    timer = null;
    _deadline = next;
    if (next == null) return;
    timer = Timer(Duration(milliseconds: next - now), () {
      if (mounted) {
        setState(() {});
        schedule();
      }
    });
  }

  @override
  void dispose() {
    timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: ApprovalLedger.shared,
    builder: (context, _) {
      final l = lookupL10n(Localizations.localeOf(context));
      final seen = <String>{};
      final now = DateTime.now().millisecondsSinceEpoch;
      final items = widget.entries
          .where((e) => e.id.isNotEmpty && seen.add(e.id) && !ApprovalLedger.shared.closed(e.id) &&
              ((widget.questions.contains(e.id) && e.expires == 0) || e.expires > now || ApprovalLedger.shared.busy(e.id) || ApprovalLedger.shared.uncertain(e.id)))
          .toList();
      if (items.isEmpty) {
        // Keep the composer at the same depth and slot as a folded question.
        return widget.backgroundOnly
            ? Column(mainAxisSize: MainAxisSize.min, children: [const SizedBox.shrink(), widget.composer])
            : widget.composer;
      }
      // The dispatch widget must be mounted even when an older manual card was minimized.
      final current = items.where((e) => e.id == selected).firstOrNull ??
          items.where((e) => widget.publicBrowserIds.contains(e.id) &&
              !ApprovalLedger.shared.busy(e.id) && !ApprovalLedger.shared.uncertain(e.id)).firstOrNull ??
          items.first;
      final title = widget.backgroundOnly || widget.questions.contains(current.id)
          ? '${Localizations.localeOf(context).languageCode == 'zh' ? '任务待处理' : 'Pending tasks'} · ${items.length}'
          : l.bunnyApprovalTitle + ' · ' + items.length.toString();
      // A user opened a specific background request. On expiry/removal,
      // never substitute another actionable card under the same pointer.
      if (mini || (widget.backgroundOnly && selected != null && current.id != selected))
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextButton.icon(
              key: const Key('bunny.approvals.restore'),
              onPressed: () => setState(() {
                mini = false;
                selected = current.id;
              }),
              icon: const Icon(Icons.shield_outlined),
              label: Text(title),
            ),
            widget.composer,
          ],
        );
      return Material(
        elevation: 6,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                const SizedBox(width: 16),
                Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis)),
                if (items.length > 1)
                  IconButton(
                    tooltip: l.bunnyApprovalNext,
                    onPressed: () => setState(() => selected = items[(items.indexOf(current) + 1) % items.length].id),
                    icon: const Icon(Icons.skip_next),
                  ),
                IconButton(
                  key: const Key('bunny.approvals.minimize'),
                  tooltip: l.bunnyApprovalMinimize,
                  onPressed: () => setState(() => mini = true),
                  icon: const Icon(Icons.expand_more),
                ),
              ],
            ),
            if (ApprovalLedger.shared.uncertain(current.id) && ApprovalLedger.shared.busy(current.id))
              Padding(padding: const EdgeInsets.all(12), child: Text(l.bunnyApprovalSubmitting))
            else if (ApprovalLedger.shared.uncertain(current.id))
              TextButton.icon(
                key: const Key('bunny.approvals.receipt'),
                icon: const Icon(Icons.refresh),
                label: Text(l.bunnyApprovalUnknown),
                onPressed: ApprovalLedger.shared.busy(current.id)
                    ? null
                    : () async {
                        await ApprovalLedger.shared.refresh(widget.call, current.id);
                        if (mounted && !ApprovalLedger.shared.uncertain(current.id)) widget.onReconciled?.call();
                      },
              )
            else
              KeyedSubtree(key: ValueKey(current.id), child: widget.questions.contains(current.id)
                  ? ConstrainedBox(
                      constraints: BoxConstraints(maxHeight: (MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom) * .42),
                      child: SingleChildScrollView(child: current.child),
                    )
                  : current.child),
          ],
        ),
      );
    },
  );
}

class ApprovalBody extends StatefulWidget {
  const ApprovalBody({
    required this.id,
    required this.source,
    required this.question,
    required this.high,
    required this.submit,
    required this.buttonKey,
    this.error,
    this.target,
    super.key,
  });
  final String id, source, question;
  final bool high;
  final Future<void> Function(String) submit;
  final Key Function(String) buttonKey;
  final String? error;
  final Widget? target;
  @override
  State<ApprovalBody> createState() => _BodyState();
}

class _BodyState extends State<ApprovalBody> {
  bool submitting = false, failed = false;
  Future<void> send(String choice) async {
    if (submitting || ApprovalLedger.shared.busy(widget.id) || ApprovalLedger.shared.closed(widget.id)) return;
    setState(() {
      submitting = true;
      failed = false;
    });
    try {
      await widget.submit(choice);
    } catch (_) {
      failed = true;
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final busy = submitting || ApprovalLedger.shared.busy(widget.id);
    final media = MediaQuery.of(context);
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final text = approvalPreview(
      widget.question,
      zh: zh,
    ).replaceFirst(RegExp('^创建事项'), l.bunnyApprovalCreate).replaceFirst(RegExp('^更新事项简报'), l.bunnyApprovalBrief);
    final unknown = ApprovalLedger.shared.uncertain(widget.id);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: ((media.size.height - media.viewInsets.bottom) * .32).clamp(48, 300).toDouble(),
            ),
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(approvalPreview(widget.source), maxLines: 1, overflow: TextOverflow.ellipsis),
                      ),
                      Text(
                        widget.high ? l.bunnyApprovalHigh : l.bunnyApprovalNormal,
                        style: TextStyle(color: widget.high ? Theme.of(context).colorScheme.error : null),
                      ),
                    ],
                  ),
                  if (widget.target != null) ...[
                    widget.target!,
                    Text(zh ? '本次网页操作需单独确认，请核对目标网站和操作范围。' :
                        'This browser action needs separate consent. Check the site and scope.'),
                  ],
                  Text(text.isEmpty ? l.bunnyApprovalHidden : text),
                  if (widget.error != null || failed || unknown)
                    Text(
                      unknown ? l.bunnyApprovalUnknown : widget.error ?? l.bunnyApprovalPending,
                      key: Key('bunny.task.request.error.' + widget.id),
                    ),
                ],
              ),
            ),
          ),
          if (busy)
            Padding(
              key: const Key('bunny.approval.submitting'),
              padding: const EdgeInsets.all(12),
              child: Text(l.bunnyApprovalSubmitting),
            )
          else
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: widget.buttonKey('deny'),
                    onPressed: () => send('deny'),
                    child: Text(l.bunnyApprovalDeny),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    key: widget.buttonKey('allow'),
                    onPressed: text.isEmpty || text == '…' ? null : () => send('allow'),
                    child: Text(l.bunnyApprovalAllow),
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

int approvalDeadline(Map ask) {
  final end = ask['expiresAt'];
  final inner = ask['permission']?['expiresAt'];
  if (inner is! int) return 0;
  return end is int && end < inner ? end : inner;
}

int taskDeadline(BunnyTaskRequest r) =>
    r.permissionExpiresAtMs > 0 && r.permissionExpiresAtMs < r.expiresAtMs ? r.permissionExpiresAtMs : r.expiresAtMs;

Future<void> decideTaskPermission(ApprovalCall call, BunnyTaskRequest request, String decision,{String? automaticMode}) async {
  final body = {'requestId': request.requestId, 'decision': decision};
  if (request.version == null) {
    // Old unversioned cards have no receipt route. Preserve explicit rejections.
    final reply = await call('task/permission', body).timeout(const Duration(seconds: 10));
    if (reply['requestId'] != request.requestId || reply['decision'] != decision || reply['status'] != 'answered') {
      throw StateError('missing_receipt');
    }
    return;
  }
  final owner = {'sessionId': request.sessionId, 'requestId': request.requestId};
  final receipt = await ApprovalLedger.shared.decide(call, 'task/permission', {
    ...body, ...owner, 'version': request.version, 'automaticMode': ?automaticMode,
  }, owner);
  if (automaticMode != null && receipt['outcome'] == 'expired') throw StateError('permission_expired');
}

class ApprovalHistory extends StatelessWidget {
  const ApprovalHistory(this.ask, {super.key});
  final Map ask;
  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final p = ask['permission'] as Map;
    final label = switch (p['outcome']) {
      'expired' => zh ? '已过期' : 'Expired',
      'executed' => zh ? '已执行' : 'Executed',
      'queue_expired' => zh ? '已批准，但排队超时未执行，请重新申请' : 'Approved but not run. Queue timed out. Request again.',
      'queue_cancelled' => zh ? '已批准，但排队已取消，未执行' : 'Approved but not run. Queue cancelled.',
      'failed' => zh ? '执行失败' : 'Execution failed',
      'needs_review' => zh ? '结果待核对' : 'Check result',
      'denied' => zh ? '已拒绝' : 'Denied',
      'claimed' => l.bunnyApprovalAccepted,
      _ =>
        ask['status'] == 'pending' && approvalDeadline(ask) > DateTime.now().millisecondsSinceEpoch
            ? l.bunnyApprovalTitle
            : zh
            ? '已失效'
            : 'Closed',
    };
    final steps = ask['steps'];
    final question = steps is List && steps.isNotEmpty && steps.first is Map ? steps.first['question'] : null;
    return Text(
      [label,
        if (ask['followup'] == 'cancelled') zh ? '后续已取消' : 'Follow-up cancelled',
        if (ask['followup'] == 'failed' && p['outcome'] == 'executed')
          zh ? '后续回复失败，请先核对结果，勿重复执行' : 'Reply failed. Check result before retrying',
        if (question is String) approvalPreview(question, zh: zh).split('\n').first].join(' · '),
      maxLines: 2,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(context).textTheme.bodySmall,
    );
  }
}
