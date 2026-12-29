// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';

import 'package:flutter/material.dart';

/// Only for structured, actionable requests from the host. Never infer
/// permission from assistant prose, tool parameters or a quoted message.
bool automaticMmx(String mode, String action, String question) {
  if (action != 'mmx') return false;
  final lines = question.split('\n');
  if (lines.length != 3 ||
      lines[1].trim().isEmpty ||
      lines[1].length > 400 ||
      lines.last != '将发送至 MiniMax，可能计费。是否允许？')
    return false;
  return switch (lines.first) {
    'MMX · image generate' ||
    'MMX · speech synthesize' => mode == 'auto' || mode == 'bypassPermissions',
    'MMX · video generate' ||
    'MMX · vision describe' ||
    'MMX · speech transcribe' => mode == 'bypassPermissions',
    _ => false,
  };
}

// Attachment operations still require a visible, user-driven file picker.
bool automaticGeneration(String mode,String action,String question) =>
    automaticMmx(mode,action,question) && const {
      'MMX · image generate','MMX · speech synthesize','MMX · video generate',
    }.contains(question.split('\n').first);

/// The inbox and detail route can render the same request. Native grant
/// consumption and host-side claim remain authoritative across restarts.
class MmxDispatch extends StatefulWidget {
  const MmxDispatch({
    super.key,
    required this.id,
    required this.question,
    required this.mode,
    required this.approve,
    required this.resolve,
    required this.fallback,
  });
  final String id, question, mode;
  final Future<bool> Function(BuildContext, String, String) approve;
  final Future<void> Function(String) resolve;
  final Widget fallback;
  @override
  State<MmxDispatch> createState() => _DispatchState();
}

class _DispatchState extends State<MmxDispatch> with WidgetsBindingObserver {
  static final _attempted = LinkedHashSet<String>();
  static bool _busy = false;
  static final _failed = <String>{};
  static final _revision = ValueNotifier<int>(0);
  bool scheduled = false;
  bool foreground = true;

  @override
  void initState() {
    super.initState();
    _revision.addListener(refresh);
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    foreground = state == null || state == AppLifecycleState.resumed;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (mounted)
      setState(() => foreground = state == AppLifecycleState.resumed);
  }

  void refresh() => setState(() {});

  @override
  void dispose() {
    _revision.removeListener(refresh);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  bool current(MmxDispatch item) =>
      mounted &&
      widget.id == item.id &&
      widget.question == item.question &&
      widget.mode == item.mode;

  Future<void> dispatch(Duration _) async {
    scheduled = false;
    if (!mounted || !foreground || ModalRoute.of(context)?.isCurrent != true)
      return;
    final item = widget;
    if (item.id.isEmpty || !automaticMmx(item.mode, "mmx", item.question))
      return;
    if (_busy || !_attempted.add(item.id)) return;
    if (_attempted.length > 512) {
      final oldest = _attempted.first;
      _attempted.remove(oldest);
      _failed.remove(oldest);
    }
    _busy = true;
    try {
      final ok = await item.approve(context, item.id, item.question);
      if (mounted && current(item) && foreground && ModalRoute.of(context)?.isCurrent == true) {
        await widget.resolve(ok ? 'allow' : 'deny');
      } else {
        _failed.add(item.id);
      }
    } catch (_) {
      _failed.add(item.id);
      // An uncertain result must never trigger automatic retry.
    } finally {
      _busy = false;
      _revision.value++;
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.id.isEmpty ||
        !automaticMmx(widget.mode, 'mmx', widget.question) ||
        _failed.contains(widget.id)) {
      return widget.fallback;
    }
    if (ModalRoute.of(context)?.isCurrent == true &&
        foreground &&
        !scheduled &&
        !_busy &&
        !_attempted.contains(widget.id)) {
      scheduled = true;
      WidgetsBinding.instance.addPostFrameCallback(dispatch);
    }
    return const SizedBox.shrink();
  }
}
