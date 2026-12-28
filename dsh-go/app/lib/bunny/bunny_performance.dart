// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:developer' show Timeline;
import 'dart:ui' show FramePhase, FrameTiming;

import 'package:flutter/material.dart';

import 'bunny_frame_window.dart';

export 'bunny_frame_window.dart' show Scene, SceneBit;

class BunnyPerformance with WidgetsBindingObserver {
  BunnyPerformance({int Function()? clock}) : clock = clock ?? (() => Timeline.now);
  final int Function() clock;
  final revision = ValueNotifier(0);
  final _pages = <Object, int>{};
  final _signals = <Object, Scene>{};
  final _resources = <Map<String, Object>>[];
  final _life = <Map<String, Object>>[];
  int _epoch = 0;
  bool _keyboard = false;
  AppLifecycleState? _state;
  FrameWindow? _window;
  Timer? _end, _tick, _drain;
  Completer<void>? _delivery;
  Future<void> get settled => _delivery?.future ?? Future.value();
  void _finishDelivery() {
    _drain?.cancel();
    _drain = null;
    _delivery?.complete();
    _delivery = null;
  }

  double? _rate;
  DateTime? _started;
  bool get active => _end != null;
  bool get collecting => active || _drain != null;
  int get epoch => _epoch;
  int get count => _window?.count ?? 0;
  int get over => _window?.over ?? 0;
  int get budgeted => _window?.budgeted ?? 0;
  bool get _visible => _state == null || _state == AppLifecycleState.resumed;
  void Function()? _read;
  int _requests = 0;

  void page(Object owner, int tags) {
    if (tags == 0) {
      if (_pages.remove(owner) == null) return;
    } else {
      if (_pages[owner] == tags) return;
      _pages[owner] = tags;
    }
    _mark();
  }

  void signal(Object owner, Scene? tag) {
    if (tag == null) {
      if (_signals.remove(owner) == null) return;
    } else {
      if (_signals[owner] == tag) return;
      _signals[owner] = tag;
    }
    _mark();
  }

  void _mark() {
    if (!active) return;
    int mask = _pages.isEmpty ? Scene.unknown.bit : _pages.values.last;
    for (final s in _signals.values) {
      mask |= s.bit;
    }
    if (_keyboard) mask |= Scene.keyboard.bit;
    if (!_visible) mask |= Scene.background.bit;
    if (mask == Scene.mainChat.bit || mask == Scene.taskChat.bit) mask |= Scene.idle.bit;
    _window!.mark(clock(), mask, _rate);
  }

  void _display() {
    final view = WidgetsBinding.instance.platformDispatcher.implicitView;
    _keyboard = (view?.viewInsets.bottom ?? 0) > 0;
    try {
      _rate = displayHz(view?.display.refreshRate);
    } catch (_) {
      // A view can outlive its display during detach/reconfiguration.
      _rate = null;
    }
    _mark();
  }

  @override
  void didChangeMetrics() => _display();
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final wasVisible = _visible;
    _state = state;
    if (!active) return;
    if (clock() >= _window!.deadline) {
      stop();
      return;
    }
    if (_life.length >= 64) _life.removeAt(0);
    _life.add({'offsetUs': clock() - _window!.start, 'state': state.name});
    _display();
    if (wasVisible != _visible) _poll();
  }

  void _poll() {
    _tick?.cancel();
    if (_visible && active) {
      _tick = Timer.periodic(const Duration(seconds: 10), (_) {
        if (clock() >= _window!.deadline) {
          stop();
          return;
        }
        _display();
        _sample();
      });
    }
  }

  void _sample() {
    if (_visible && _requests < 8) {
      _requests++;
      _read?.call();
    }
  }

  void start(void Function() read, {int seconds = 60}) {
    if (active) return;
    _finishDelivery();
    _epoch++;
    _resources.clear();
    _life.clear();
    _requests = 0;
    final duration = Duration(seconds: seconds.clamp(1, 60));
    final now = clock();
    _window = FrameWindow(now, now + duration.inMicroseconds);
    _started = DateTime.now().toUtc();
    _read = read;
    _end = Timer(duration, stop);
    final binding = WidgetsBinding.instance;
    binding.addObserver(this);
    _state = binding.lifecycleState;
    _life.add({'offsetUs': 0, 'state': _state?.name ?? 'unknown'});
    _display();
    _sample();
    _poll();
    revision.value++;
  }

  void stop({bool disposing = false}) {
    if (active) {
      final w = _window!;
      w.stopped = clock().clamp(w.start, w.deadline);
      _end!.cancel();
      _end = null;
      _tick?.cancel();
      _tick = null;
      WidgetsBinding.instance.removeObserver(this);
      if (!disposing) {
        _sample();
        _delivery = Completer<void>();
        _drain = Timer(const Duration(milliseconds: 1300), () {
          _finishDelivery();
          revision.value++;
        });
        revision.value++;
      }
      _read = null;
    }
    if (disposing) {
      _finishDelivery();
      _epoch++;
    }
  }

  void timing(List<FrameTiming> batch) {
    if (!collecting || batch.isEmpty) return;
    final t = clock();
    final w = _window!;
    if (active) _display();
    for (final f in batch) {
      w.add(
        f.timestampInMicroseconds(FramePhase.buildStart),
        f.buildDuration.inMicroseconds,
        f.rasterDuration.inMicroseconds,
        f.totalSpan.inMicroseconds,
      );
    }
    final cost = clock() - t;
    w.batches++;
    w.callbackUs += cost;
    if (cost > w.maxCallbackUs) w.maxCallbackUs = cost;
  }

  // Never copy arbitrary channel values, nested objects or identifiers.
  void resource(int generation, int at, Map<String, Object> row) {
    final w = _window;
    if (w == null ||
        generation != _epoch ||
        at < w.start ||
        at > (w.stopped ?? w.deadline) + 100000 ||
        _resources.length >= 12) {
      return;
    }
    final out = <String, Object>{'offsetUs': at - w.start};
    for (final key in const [
      'rssBytes',
      'cpuMs',
      'uptimeMs',
      'javaUsedBytes',
      'javaLimitBytes',
      'nativeAllocatedBytes',
      'javaThreadsEstimate',
      'systemAvailBytes',
      'processImportance',
      'visibleOtherUidPeers',
      'noticePolls',
      'batteryPercent',
      'batteryDeciC',
      'thermalStatus',
      'requests',
    ]) {
      if (row[key] is int) out[key] = row[key]!;
    }
    for (final key in const [
      'systemLowMemory',
      'nodeProcessObserved',
      'botForegroundService',
      'dshRuntimeWakeLockHeld',
      'charging',
      'powerSave',
    ]) {
      if (row[key] is bool) out[key] = row[key]!;
    }
    if (_resources.isNotEmpty) {
      final last = _resources.last;
      int? delta(String key) => out[key] is int && last[key] is int ? (out[key] as int) - (last[key] as int) : null;
      final dt = delta('uptimeMs'), cpu = delta('cpuMs');
      if (dt != null && dt >= 500 && cpu != null && cpu >= 0) {
        out['cpuWindowMs'] = dt;
        out['cpuOneCorePercent'] = (cpu * 10000 / dt).round() / 100;
      }
      final change = delta('batteryPercent');
      if (change != null) out['deviceBatteryDeltaPoints'] = change;
    }
    _resources.add(out);
  }

  Map<String, Object> snapshot() {
    final w = _window;
    if (w == null) return {'schemaVersion': 1, 'state': 'off'};
    return {
      'schemaVersion': 1,
      'state': active
          ? 'sampling'
          : collecting
          ? 'draining'
          : 'stopped',
      'window': {
        'startedUtc': _started!.toIso8601String(),
        'elapsedUs': (w.stopped ?? clock().clamp(w.start, w.deadline)) - w.start,
        'capacity': FrameWindow.capacity,
        'discarded': w.discarded,
      },
      'display': {'source': 'FlutterView.display.refreshRate', 'lastHz': _rate ?? 'UNKNOWN', 'changes': w.changes},
      'sceneTimeline': w.timeline(),
      'lifecycle': _life.toList(),
      'resources': _resources.toList(),
      'thermal': {'scope': 'device', 'temperatureUnit': '0.1 C'},
      'runtime': {
        'cpuScope': 'UI process, 100% = one core',
        'node': 'see runtimeTrace',
        'webView': 'UNKNOWN',
        'guest': 'UNKNOWN',
        'wakeLocks': 'dshRuntimeWakeLockHeld only, others UNKNOWN',
      },
      'warnings': [
        'stage overruns are not lost frames',
        'device battery is not per-app energy',
        if (w.count == 0) 'no matching frame timestamps',
        if (w.missingMarks > 0) 'scene history evicted',
        if (_resources.every((v) => v['cpuMs'] == null)) 'Android counters unavailable',
        if (collecting) 'partial window',
      ],
      'samplingOverhead': {
        'batches': w.batches,
        'callbackUs': w.callbackUs,
        'maxCallbackUs': w.maxCallbackUs,
        'resourceRequests': _requests,
        'unknownAssociations': w.missingMarks,
        'invalidFrames': w.invalid,
      },
      '_start': w.start,
      '_rows': w.snapshot(),
    };
  }
}

// A page never subscribes to individual pixels. Only transitions enter the timeline.
class PerformancePage extends StatefulWidget {
  const PerformancePage(this.performance, this.tags, {required this.child, super.key});
  final BunnyPerformance performance;
  final int tags;
  final Widget child;
  @override
  State<PerformancePage> createState() => _PerformancePageState();
}

class _PerformancePageState extends State<PerformancePage> {
  Scene? motion;
  Animation<double>? routeAnimation;
  final transition = Object();
  final direction = Object();
  final secondary = Object();
  final detailDirection = Object();
  final detail = Object();
  final gesture = Object();
  NavigatorState? navigator;
  Animation<double>? cover;
  bool get settings => widget.tags & Scene.settings.bit != 0;

  // A predictive back drag can change controller.value while its status
  // still reads "forward". Use the navigator's gesture flag for direction.
  void _motion(AnimationStatus status, Object owner, Object directionOwner) {
    final moving = status.isAnimating;
    final dragging = navigator?.userGestureInProgress == true;
    final returning = dragging || status == AnimationStatus.reverse;
    widget.performance.signal(owner, moving ? Scene.transition : null);
    widget.performance.signal(directionOwner,
        !moving ? null : returning ? Scene.returning : Scene.opening);
    widget.performance.signal(gesture, moving && dragging ? Scene.backGesture : null);
  }

  void covered(AnimationStatus status) {
    widget.performance.signal(detail, status.isAnimating ? Scene.settingsDetail : null);
    _motion(status, secondary, detailDirection);
  }

  void changed(AnimationStatus status) => _motion(status, transition, direction);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final route = ModalRoute.of(context);
    navigator = route?.navigator;
    final next = route?.animation;
    final nextCover = settings ? route?.secondaryAnimation : null;
    if (cover != nextCover) {
      cover?.removeStatusListener(covered);
      cover = nextCover;
      cover?.addStatusListener(covered);
      covered(cover?.status ?? AnimationStatus.dismissed);
    }
    if (next == routeAnimation) return;
    routeAnimation?.removeStatusListener(changed);
    routeAnimation = next;
    next?.addStatusListener(changed);
    changed(next?.status ?? AnimationStatus.completed);
  }

  bool current = false;
  bool scroll(ScrollNotification n) {
    if (!current || n.depth != 0 || n.metrics.axis != Axis.vertical) return false;
    if (n is ScrollStartNotification && n.dragDetails != null) {
      motion = Scene.scroll;
    } else if (n is ScrollEndNotification) {
      motion = null;
    } else if (n is ScrollUpdateNotification &&
        n.dragDetails == null &&
        motion == Scene.scroll &&
        (n.scrollDelta ?? 0).abs() >= 1200 / (widget.performance._rate ?? 60)) {
      motion = Scene.fling;
    } else {
      return false;
    }
    widget.performance.signal(this, motion);
    return false;
  }

  @override
  Widget build(BuildContext context) {
    current = ModalRoute.isCurrentOf(context) ?? true;
    if (!current) {
      motion = null;
      widget.performance.signal(this, null);
    }
    // isCurrent flips at the start of pop. Keep the outgoing scene until
    // its final frame and label otherwise uninstrumented settings subpages.
    final popping = routeAnimation?.status == AnimationStatus.reverse;
    widget.performance.page(this, current || popping ? widget.tags : settings ? Scene.settingsDetail.bit : 0);
    return NotificationListener<ScrollNotification>(onNotification: scroll, child: widget.child);
  }

  @override
  void dispose() {
    widget.performance.signal(this, null);
    widget.performance.page(this, 0);
    routeAnimation?.removeStatusListener(changed);
    cover?.removeStatusListener(covered);
    widget.performance.signal(gesture, null);
    widget.performance.signal(detail, null);
    widget.performance.signal(secondary, null);
    widget.performance.signal(detailDirection, null);
    widget.performance.signal(direction, null);
    widget.performance.signal(transition, null);
    super.dispose();
  }
}

class PerformanceTile extends StatelessWidget {
  const PerformanceTile(this.performance, this.read, {required this.zh, super.key});
  final BunnyPerformance performance;
  final void Function() read;
  final bool zh;
  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
    valueListenable: performance.revision,
    builder: (context, _, child) {
      final p = performance;
      return ListTile(
        key: const Key('bunny.performance'),
        leading: const Icon(Icons.speed_outlined),
        title: Text(p.active ? (zh ? '停止性能采样' : 'Stop sampling') : (zh ? '性能采样 · 60 秒' : 'Sample performance · 60s')),
        subtitle: Text(
          p.active
              ? (zh ? '返回聊天并滑动，自动结束' : 'Scroll in chat. Stops automatically.')
              : p.collecting
              ? (zh ? '正在汇总帧数据…' : 'Finishing…')
              : p.count == 0
              ? (zh ? '仅本机记录，随诊断日志导出' : 'Local only · included in diagnostics')
              : p.budgeted == 0
              ? (zh ? '共 ${p.count} 帧 · 刷新率未知' : '${p.count} frames · refresh rate unknown')
              : (zh
                    ? '共 ${p.count} 帧 · ${p.over}/${p.budgeted} 超预算'
                    : '${p.count} frames · ${p.over}/${p.budgeted} over budget'),
        ),
        onTap: () {
          if (p.active) {
            p.stop();
          } else {
            p.start(read);
          }
        },
      );
    },
  );
}
